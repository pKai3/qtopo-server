"""Read fine ground elevation only around an existing route, not its study rectangle."""
from concurrent.futures import ThreadPoolExecutor
import base64
import gzip
import importlib.util
import json
import math
from pathlib import Path
import shutil
import sys
import tempfile

import dem_arcgis
from study_source_pool import pool_for_environment

# Squares are fixed across requests so rerouted neighbours can reuse source chunks.
SIDE = 512  # projected metres, not ground metres
HARD_BLOCKS = 64
TILE_PIXELS = 600 ** 2
HARD_PIXELS = 18_000_000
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
        min_y, max_y = sorted((a[1], b[1]))
        for x in range(math.floor((min_x - pad) / SIDE), math.floor((max_x + pad) / SIDE) + 1):
            for y in range(math.floor((min_y - pad) / SIDE), math.floor((max_y + pad) / SIDE) + 1):
                if (x, y) in result or not segment_hits_box(a, b, x * SIDE - pad, y * SIDE - pad,
                                                           (x + 1) * SIDE + pad, (y + 1) * SIDE + pad):
                    continue
                result.add((x, y))
                if len(result) > HARD_BLOCKS:
                    raise CorridorLimit('Too many terrain blocks')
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


def qld_sample(bounds, directory, surveys, tools, pool):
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
            dem_arcgis.fetch_arcgis_region('qld', bounds, target, raster_id=raster_id,
                                          max_download_bytes=QLD_TILE_BYTES, max_pixels=TILE_PIXELS)
            meta = tools.checked_chunk(target, bounds, 'qld', raster_id, spacing)
            if pool:
                try:
                    tools.share_chunk(pool, meta, target, bounds, selection)
                except (OSError, ValueError, KeyError):
                    pass  # verified terrain is still usable if the unpinned cache is full
            return (target / 'elevation.tif', spacing, f'qld-{raster_id}', survey.get('title')), None
        except (ValueError, dem_arcgis.ArcGISError) as error:
            if not any(msg in str(error) for msg in ('does not intersect the region', 'has no valid elevation cells')):
                errors = True
    return None, 'unavailable' if errors else 'no-coverage'


def canadian_sample(bounds, tile, directory):
    import dem_canada_hrdem
    from osgeo import gdal

    try:
        meta = dem_canada_hrdem.fetch_hrdem_region(bounds, directory,
                                                   max_download_bytes=CANADA_TILE_BYTES, max_pixels=TILE_PIXELS)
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


def run(request, progress=lambda update: None):
    blocks = corridor_blocks(request['points'], request['widthMetres'])
    provider = request['provider']
    if provider not in ('qld', 'canada'):
        raise ValueError('Unexpected terrain provider')
    coverage = [dem_arcgis._geographic(projected_box(block)) for block in blocks]
    progress({'type': 'plan', 'chunks': [{'id': i, 'bounds': bbox, 'state': 'queued'}
                                         for i, bbox in enumerate(coverage)]})
    def update(i, state):
        progress({'type': 'chunk', 'id': i, 'state': state})
    result = {'crs': 'EPSG:3857', 'widthMetres': request['widthMetres'], 'tiles': [], 'missing': []}
    tools = prepare_tools()
    pool = pool_for_environment()
    surveys = []
    if provider == 'qld':
        try:
            surveys = dem_arcgis.list_qld_surveys(overall_box(coverage), include_geometry=True,
                                                  max_download_bytes=QLD_CATALOGUE_BYTES)
            # Same public, bare-earth criterion as the native routing workflow.
            surveys = [(s, survey_bounds(s)) for s in surveys if s.get('attributes', {}).get('is_public') == 1
                       and s['native_spacing_metres'] == 1]
        except (dem_arcgis.ArcGISError, ValueError):
            result['missing'] = [{'bounds': bbox, 'reason': 'unavailable'} for bbox in coverage]
            for i in range(len(coverage)):
                update(i, 'error')
            return result

    with tempfile.TemporaryDirectory(prefix='qtopo-route-corridor-') as temp:
        def fetch_block(item):
            i, block = item
            bbox = coverage[i]
            tile = projected_box(block, PADDING)
            padded_bounds = dem_arcgis._geographic(tile)
            directory = Path(temp) / str(i)
            directory.mkdir()
            update(i, 'downloading')
            try:
                details, reason = (qld_sample(padded_bounds, directory, surveys, tools, pool) if provider == 'qld'
                                   else canadian_sample(padded_bounds, tile, directory))
                encoded = encode_tile(bbox, details, tools) if details else None
                update(i, 'ready' if encoded else 'error' if reason == 'unavailable' else 'unavailable')
                return encoded, {'bounds': bbox, 'reason': reason or 'no-coverage'} if not encoded else None
            except CorridorLimit:
                raise
            except (OSError, ValueError, RuntimeError):
                update(i, 'error')
                return None, {'bounds': bbox, 'reason': 'unavailable'}
            finally:
                shutil.rmtree(directory, ignore_errors=True)

        pixels = 0
        with ThreadPoolExecutor(max_workers=3 if provider == 'qld' else 2) as workers:
            for tile, missing in workers.map(fetch_block, enumerate(blocks)):
                if missing:
                    result['missing'].append(missing)
                if tile:
                    pixels += tile['grid']['width'] * tile['grid']['height']
                    if pixels > HARD_PIXELS:
                        raise CorridorLimit('Decoded corridor exceeds terrain memory limit')
                    result['tiles'].append(tile)
    return result


if __name__ == '__main__':
    try:
        def report(update):
            print(json.dumps(update, allow_nan=False, separators=(',', ':')), file=sys.stderr, flush=True)
        print(json.dumps(run(json.load(sys.stdin), report), allow_nan=False, separators=(',', ':')))
    except CorridorLimit:
        print('{"code":"corridor-limit"}')
        sys.exit(1)
