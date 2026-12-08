"""Read fine ground elevation only around an existing route, not its study rectangle."""
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
import base64
import gzip
import importlib.util
import json
import math
from pathlib import Path
import shutil
import sys
import threading
import tempfile

import dem_arcgis
from study_source_pool import pool_for_environment

# Squares are fixed across requests so rerouted neighbours can reuse source chunks.
SIDE = 512  # projected metres, not ground metres
TILE_PIXELS = 600 ** 2
QLD_CATALOGUE_BYTES = 16 * dem_arcgis.MIB
QLD_TILE_BYTES = 4 * dem_arcgis.MIB
CANADA_TILE_BYTES = 6 * dem_arcgis.MIB
PADDING = 6  # overlap for interpolation at block seams, in projected metres
NODATA = -9999


class CorridorLimit(ValueError):
    pass


def segment_hits_box(a, b, left, bottom, right, top):
    """Slab intersection (including tangencies)."""
    lo, hi = 0., 1.
    for start, end, lower, upper in ((a[0], b[0], left, right), (a[1], b[1], bottom, top)):
        delta = end - start
        if not delta:
            if not lower <= start <= upper:
                return False
            continue
        a0, a1 = sorted(((lower - start) / delta, (upper - start) / delta))
        lo, hi = max(lo, a0), min(hi, a1)
        if lo > hi:
            return False
    return True


def project(p):
    return dem_arcgis._mercator([*p, *p])[:2]


def corridor_blocks(points, width_metres):
    projected = list(map(project, points))
    result = set()
    for a, b, p, q in zip(projected, projected[1:], points, points[1:]):
        # A conservative constant scale per line segment, without treating
        # degrees or EPSG:3857 metres as ground distance.
        pad = width_metres / math.cos(math.radians(max(abs(p[1]), abs(q[1]))))
        min_x, max_x = sorted((a[0], b[0]))
        for x in range(math.floor((min_x - pad) / SIDE), math.floor((max_x + pad) / SIDE) + 1):
            # Only inspect rows touched by the segment in this padded column,
            # rather than looping over every cell in a diagonal route's bbox.
            dx = b[0] - a[0]
            if dx:
                t = sorted(((x*SIDE-pad-a[0])/dx, ((x+1)*SIDE+pad-a[0])/dx))
                y0, y1 = sorted(a[1]+(b[1]-a[1])*min(1,max(0,t0)) for t0 in t)
            else:
                y0, y1 = sorted((a[1], b[1]))
            for y in range(math.floor((y0 - pad) / SIDE), math.floor((y1 + pad) / SIDE) + 1):
                if (x, y) in result or not segment_hits_box(a, b, x * SIDE - pad, y * SIDE - pad,
                                                           (x + 1) * SIDE + pad, (y + 1) * SIDE + pad):
                    continue
                result.add((x, y))
    return sorted(result)


def projected_box(block, pad=0):
    x, y = block
    return [x * SIDE - pad, y * SIDE - pad, (x + 1) * SIDE + pad, (y + 1) * SIDE + pad]


def overall_box(bounds):
    return [min(b[0] for b in bounds), min(b[1] for b in bounds),
            max(b[2] for b in bounds), max(b[3] for b in bounds)]


def survey_bounds(survey):
    rings = (survey.get('footprint') or {}).get('rings')
    if not rings:
        return None
    points = [p for ring in rings for p in ring if len(p) >= 2 and all(math.isfinite(x) for x in p[:2])]
    if not points:
        return None
    return [min(p[0] for p in points), min(p[1] for p in points),
            max(p[0] for p in points), max(p[1] for p in points)]


def overlaps(a, b):
    return a[0] <= b[2] and a[2] >= b[0] and a[1] <= b[3] and a[3] >= b[1]


def qld_candidates(bounds, surveys, covers):
    checked = [s for s, extent in surveys if extent is None or overlaps(bounds, extent)]
    checked.sort(key=lambda s: (not covers(s.get('footprint'), bounds), s['native_spacing_metres'],
                                -(s.get('year') or 0), s['raster_id']))
    return checked[:3]


def prepare_tools():
    spec = importlib.util.spec_from_file_location('qtopo_stream_source', Path(__file__).with_name('prepare-route-study.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def qld_sample(bounds, directory, surveys, tools, pool, ledger):
    candidates = qld_candidates(bounds, surveys, tools.footprint_covers)
    if not candidates:
        return None, 'no-coverage'
    errors = False
    for ix, survey in enumerate(candidates):
        raster_id, spacing = survey['raster_id'], survey['native_spacing_metres']
        target = directory / str(ix)
        selection = {'provider': 'qld', 'rasterId': raster_id, 'spacing': spacing}
        if pool:
            try:
                reused = tools.reuse_shared_chunk(pool, target, bounds, selection)
                if reused:
                    return (target / 'elevation.tif', spacing, f'qld-{raster_id}', survey.get('title')), None
            except (OSError, ValueError, KeyError):
                shutil.rmtree(target, ignore_errors=True)
        try:
            with reserve_download(ledger, QLD_TILE_BYTES, 'Queensland LiDAR terrain'):
                dem_arcgis.fetch_arcgis_region('qld', bounds, target, raster_id=raster_id,
                                              max_download_bytes=QLD_TILE_BYTES, max_pixels=TILE_PIXELS)
            meta = tools.checked_chunk(target, bounds, 'qld', raster_id, spacing)
            if pool:
                try:
                    tools.share_chunk(pool, meta, target, bounds, selection)
                except (OSError, ValueError, KeyError):
                    pass  # verified terrain is still usable if the unpinned cache is full
            return (target / 'elevation.tif', spacing, f'qld-{raster_id}', survey.get('title')), None
        except CorridorLimit:
            raise
        except (ValueError, dem_arcgis.ArcGISError) as error:
            if not any(msg in str(error) for msg in ('does not intersect the region', 'has no valid elevation cells')):
                errors = True
    return None, 'unavailable' if errors else 'no-coverage'


def reserve_download(ledger, limit, label):
    from contextlib import contextmanager
    @contextmanager
    def reservation():
        try:
            with ledger.reserve(limit, label):
                yield
        except ValueError as error:
            if 'study download budget is exhausted' in str(error):
                raise CorridorLimit(str(error)) from error
            raise
    return reservation()


def canadian_sample(bounds, tile, directory, ledger):
    import dem_canada_hrdem
    from osgeo import gdal

    try:
        meta = dem_canada_hrdem.fetch_hrdem_region(bounds, directory,
                                                   max_download_bytes=CANADA_TILE_BYTES, max_pixels=TILE_PIXELS,
                                                   reserve=lambda n,label: reserve_download(ledger,n,label), on_bytes=ledger.observe)
    except dem_canada_hrdem.HrdemNoCoverage:
        return None, 'no-coverage'
    except dem_canada_hrdem.HrdemError:
        return None, 'unavailable'
    spacing = float(meta['source']['native_spacing_metres'])
    ground_scale = math.cos(math.radians((bounds[1] + bounds[3]) / 2))
    target = directory / 'aligned-3857.tif'
    # Keep the output at the actual reported source spacing on the ground.
    pixels = math.ceil((tile[2] - tile[0]) * ground_scale / spacing)
    if not 2 <= pixels or pixels * pixels > TILE_PIXELS:
        raise CorridorLimit('Canadian review grid exceeds its per-tile limit')
    ds = gdal.Warp(str(target), str(directory / 'elevation.tif'), dstSRS='EPSG:3857',
                   outputBounds=tile, width=pixels, height=pixels, resampleAlg='near', dstNodata=NODATA,
                   outputType=gdal.GDT_Float32, format='GTiff')
    if not ds:
        raise ValueError('Could not align HRDEM ground terrain')
    ds = None
    return (target, spacing, 'canada-hrdem', 'NRCan HRDEM'), None


def aligned_elvis(tile, directory, tools):
    from osgeo import gdal
    dem, _, _, spacing = tools.open_nsw_lidar()
    lat = sum(dem_arcgis._geographic(tile)[1::2]) / 2
    pixels = math.ceil((tile[2]-tile[0])*math.cos(math.radians(lat))/spacing)
    if not 2 <= pixels or pixels*pixels > TILE_PIXELS:
        raise CorridorLimit('ELVIS review grid exceeds its per-tile limit')
    target = directory / 'aligned-3857.tif'
    raster = gdal.Warp(str(target), dem, dstSRS='EPSG:3857', outputBounds=tile,
                       width=pixels, height=pixels, resampleAlg='near', dstNodata=NODATA,
                       outputType=gdal.GDT_Float32, format='GTiff')
    if not raster:
        return None, 'unavailable'
    raster = None
    return (target, spacing, 'nsw-lidar', 'NSW ELVIS LiDAR DEM'), None


def rectangle(bounds):
    from osgeo import ogr
    w,s,e,n=bounds
    ring=ogr.Geometry(ogr.wkbLinearRing)
    for x,y in ((w,s),(e,s),(e,n),(w,n),(w,s)):ring.AddPoint_2D(x,y)
    result=ogr.Geometry(ogr.wkbPolygon)
    result.AddGeometry(ring)
    return result


def spatial_ref(epsg):
    from osgeo import osr
    ref=osr.SpatialReference()
    ref.ImportFromEPSG(epsg)
    ref.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return ref


def elvis_footprint(to_crs):
    from osgeo import osr
    dem, _, _, spacing=prepare_tools().open_nsw_lidar()
    gt=dem.GetGeoTransform()
    native=[gt[0],gt[3]+dem.RasterYSize*gt[5],gt[0]+dem.RasterXSize*gt[1],gt[3]]
    ref=dem.GetSpatialRef()
    ref.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    footprint=rectangle(native)
    footprint.Segmentize(max(native[2]-native[0],native[3]-native[1])/32)
    footprint.Transform(osr.CoordinateTransformation(ref,to_crs))
    return footprint,spacing


def preview(request):
    from osgeo import ogr, osr
    points=request['points']
    blocks=corridor_blocks(points,request['widthMetres'])
    mercator=spatial_ref(3857)
    to_geo=osr.CoordinateTransformation(mercator,spatial_ref(4326))
    line=ogr.Geometry(ogr.wkbLineString)
    # The offset is in ground metres: buffer in a local metric projection.
    # The download grid itself remains the exact set of provider blocks.
    local=osr.SpatialReference()
    mid=points[len(points)//2]
    local.ImportFromProj4(f'+proj=aeqd +lat_0={mid[1]} +lon_0={mid[0]} +datum=WGS84 +units=m')
    local.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    to_local=osr.CoordinateTransformation(spatial_ref(4326),local)
    for point in points:
        x,y,_=to_local.TransformPoint(*point)
        line.AddPoint_2D(x,y)
    corridor=line.Simplify(0.25).Buffer(request['widthMetres'],8)
    corridor.Transform(osr.CoordinateTransformation(local,spatial_ref(4326)))
    boxes=[projected_box(block) for block in blocks]
    chunks=[{'id':i,'bounds':dem_arcgis._geographic(box),'state':'queued'} for i,box in enumerate(boxes)]
    region=dem_arcgis._geographic(overall_box(boxes))
    result={'provider':request['provider'],'chunks':chunks,'bounds':region,'corridor':json.loads(corridor.ExportToJson())}
    if request['provider']=='nsw-lidar':
        try:
            footprint,spacing=elvis_footprint(mercator)
        except (ValueError, RuntimeError) as error:
            for chunk in chunks:chunk['state']='unavailable'
            return {**result,'unavailable':True,'coverageNote':str(error)+'.'}
        for chunk,box in zip(chunks,boxes):
            tile=rectangle(box)
            chunk['state']='covered' if footprint.Contains(tile) else 'partial' if footprint.Intersects(tile) else 'unavailable'
        coverage=footprint.Intersection(rectangle(overall_box(boxes)))
        coverage.Transform(to_geo)
        result.update(coverage=[] if coverage.IsEmpty() or coverage.GetArea()<=0 else [json.loads(coverage.ExportToJson())],
                      spacingMetres=spacing, coverageNote='Installed survey footprint; gaps in elevation cells are checked during validation.')
    return result


def encode_tile(bounds, details, tools):
    file, spacing, source_id, title = details
    values, info = tools.read_numeric_raster(file)
    width, height = info['size']
    if len(values) != width * height or len(values) > TILE_PIXELS:
        raise CorridorLimit('Tile exceeds the decoded terrain limit')
    if all(v == NODATA for v in values):
        return None
    if sys.byteorder != 'little':
        values.byteswap()
    compressed = gzip.compress(values.tobytes(), compresslevel=3, mtime=0)
    return {'bounds': bounds,
            'grid': {'width': width, 'height': height, 'transform': info['geoTransform'],
                     'nodata': NODATA, 'encoding': 'float32-le'},
            'source': {'id': source_id, 'spacingMetres': spacing, 'title': title},
            'compression': 'gzip', 'data': base64.b64encode(compressed).decode('ascii')}


def run(request, progress=lambda update: None, on_tile=None):
    blocks = corridor_blocks(request['points'], request['widthMetres'])
    provider = request['provider']
    if provider not in ('qld', 'canada', 'nsw-lidar'):
        raise ValueError('Unexpected terrain provider')
    coverage = [dem_arcgis._geographic(projected_box(block)) for block in blocks]
    for start in range(0, len(coverage), 128):
        progress({'type': 'plan', 'append': start>0, 'total': len(coverage),
                  'chunks': [{'id': i, 'bounds': coverage[i], 'state': 'queued'}
                             for i in range(start,min(start+128,len(coverage)))]})
    def update(i, state):
        progress({'type': 'chunk', 'id': i, 'state': state})
    result = {'crs': 'EPSG:3857', 'widthMetres': request['widthMetres'], 'tiles': [], 'missing': []}
    tools = prepare_tools()
    pool = pool_for_environment()
    surveys = []
    skip=set()
    if provider=='nsw-lidar':
        try:
            footprint,_=elvis_footprint(spatial_ref(3857))
            skip={i for i, block in enumerate(blocks) if not footprint.Intersects(rectangle(projected_box(block)))}
        except (ValueError,RuntimeError):
            result['missing']=[{'bounds':bbox,'reason':'unavailable'} for bbox in coverage]
            for i in range(len(coverage)):update(i,'error')
            return result
    with tempfile.TemporaryDirectory(prefix='qtopo-route-corridor-') as temp:
        ledger = tools.DownloadLedger(Path(temp)/'download-budget.json','route-corridor')
        original_budget = dem_arcgis._HTTPBudget
        try:
            ledger.meter(dem_arcgis)
            if provider == 'qld':
                try:
                    with reserve_download(ledger, QLD_CATALOGUE_BYTES, 'QLD survey discovery'):
                        surveys = dem_arcgis.list_qld_surveys(overall_box(coverage), include_geometry=True,
                                                             max_download_bytes=QLD_CATALOGUE_BYTES)
                    surveys = [(s, survey_bounds(s)) for s in surveys if s.get('attributes', {}).get('is_public') == 1
                               and s['native_spacing_metres'] == 1]
                except (dem_arcgis.ArcGISError, ValueError) as error:
                    if isinstance(error,CorridorLimit):raise
                    result['missing'] = [{'bounds': bbox, 'reason': 'unavailable'} for bbox in coverage]
                    for i in range(len(coverage)):update(i,'error')
                    return result
            return fetch_blocks(request, provider, coverage, blocks, surveys, tools, pool, temp, ledger, update, result,on_tile,skip)
        finally:
            dem_arcgis._HTTPBudget = original_budget


def fetch_blocks(request, provider, coverage, blocks, surveys, tools, pool, temp, ledger, update, result,on_tile,skip):
    exhausted = threading.Event()
    def fetch_block(item):
        if exhausted.is_set():return None,None
        i, block = item
        bbox = coverage[i]
        if i in skip:
            update(i,'unavailable')
            return None,{'bounds':bbox,'reason':'no-coverage'}
        tile = projected_box(block, PADDING)
        padded_bounds = dem_arcgis._geographic(tile)
        directory = Path(temp) / str(i)
        directory.mkdir()
        update(i, 'downloading')
        try:
            details, reason = (qld_sample(padded_bounds, directory, surveys, tools, pool, ledger) if provider == 'qld'
                               else canadian_sample(padded_bounds, tile, directory, ledger) if provider == 'canada'
                               else aligned_elvis(tile, directory, tools))
            encoded = encode_tile(bbox, details, tools) if details else None
            update(i, 'ready' if encoded else 'error' if reason == 'unavailable' else 'unavailable')
            return encoded, {'bounds': bbox, 'reason': reason or 'no-coverage'} if not encoded else None
        except CorridorLimit:
            exhausted.set();raise
        except (OSError, ValueError, RuntimeError):
            update(i, 'error')
            return None, {'bounds': bbox, 'reason': 'unavailable'}
        finally:
            shutil.rmtree(directory, ignore_errors=True)

    with ThreadPoolExecutor(max_workers=tools.DOWNLOAD_WORKERS) as workers:
        items=iter(enumerate(blocks))
        pending={workers.submit(fetch_block,pair) for _,pair in zip(range(tools.DOWNLOAD_WORKERS),items)}
        try:
            while pending:
                complete,pending=wait(pending,return_when=FIRST_COMPLETED)
                for future in complete:
                    tile,missing=future.result()
                    if missing:result['missing'].append(missing)
                    if tile:
                        if on_tile:on_tile(tile)
                        else:result['tiles'].append(tile)
                    pair=next(items,None)
                    if pair is not None:pending.add(workers.submit(fetch_block,pair))
        finally:
            exhausted.set()
    result['downloadedBytes']=ledger.downloaded
    return result


if __name__ == '__main__':
    try:
        def report(update):
            print(json.dumps(update, allow_nan=False, separators=(',', ':')), file=sys.stderr, flush=True)
        request=json.load(sys.stdin)
        streaming=request.pop('streamTiles',False)
        def emit(event):
            print(json.dumps(event, allow_nan=False, separators=(',', ':')), flush=True)
        if request.pop('preview',False):
            emit(preview(request))
            sys.exit(0)
        result=run(request, report, (lambda tile:emit({'type':'tile','tile':tile})) if streaming else None)
        emit({'type':'result','result':result} if streaming else result)
    except CorridorLimit as error:
        print(json.dumps({'code':'corridor-limit','message':str(error)}),flush=True)
        sys.exit(1)
