#!/usr/bin/env python3
"""Prepare private studies using the shared, bounded dem_arcgis acquisition client.

No HTTP transport is implemented here. Service exports stay survey-locked and
on their original export lattice until the existing review-pack reprojection.
"""
import argparse
import array
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
import copy
import datetime
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import threading
sys.path.insert(0, str(Path(__file__).resolve().parent))
import route_display
import dem_canada
import dem_mapterhorn
from study_source_pool import pool_for_environment, chunk_provenance, source_acquired_at
import time
import uuid
import xml.etree.ElementTree as ET

try:
    from osgeo import gdal, osr
except ImportError:
    gdal = None  # CLI-only developer installations remain supported.


def sibling(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


terrain = sibling('add-endpoint-review')
recording_tools = sibling('add-recording-review')
water_tools = sibling('fetch-route-water')
MAX_CELLS = terrain.LIMITS['maxCells']
MIB = 1024**2
MAX_DOWNLOAD = terrain.LIMITS['maxDownloadBytes']
MIN_FREE = 5 * 1024**3
MAX_RETAINED = 20 * 1024**3
# The upload API limits new files to decimal 25 MB. Keep the historical
# reader bound for rebuilding and resizing previously stored recordings.
MAX_GPX_BYTES = 25 * MIB
CHUNK_SIDE = 512
CHUNK_ATTEMPTS = 20
def download_workers(environment=None):
    environment = os.environ if environment is None else environment
    try:
        workers = int(environment.get('RELIEF_DOWNLOAD_CONCURRENCY', '32'))
    except (ValueError, TypeError) as error:
        raise ValueError('RELIEF_DOWNLOAD_CONCURRENCY must be an integer from 1 to 64') from error
    if not 1 <= workers <= 64:
        raise ValueError('RELIEF_DOWNLOAD_CONCURRENCY must be an integer from 1 to 64')
    return workers


DOWNLOAD_WORKERS = download_workers()
CHUNK_BYTES = 2 * MIB
DISCOVERY_BYTES = 16 * MIB
MAX_CANDIDATES = 3
MERCATOR_LIMIT = 85.0511287798066


def atomic_json(path, value):
    temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        terrain.write_json(temporary, value)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, allow_nan=False, separators=(',', ':')).encode()).hexdigest()


def validate_request(request):
    if not isinstance(request, dict) or request.get('kind') not in ('recording', 'endpoints'):
        raise ValueError('Provide a GPX recording or start and end coordinates')
    if request.get('demSource','auto') not in ('auto','mapterhorn','nsw-5m','nsw-lidar'):
        raise ValueError('Choose Automatic, Mapterhorn, NSW 5 m, or NSW LiDAR terrain')
    if not isinstance(request.get('id'), str) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,79}', request['id']):
        raise ValueError('Invalid study id')
    if not isinstance(request.get('title'), str) or not request['title'].strip() or len(request['title']) > 160:
        raise ValueError('Give the study a name of up to 160 characters')
    margin = request.get('marginMetres', 500)
    if type(margin) is not int or not 100 <= margin <= 2000:
        raise ValueError('Terrain margin must be 100–2,000 metres')
    if request.get('bounds') is not None:
        terrain.validate_terrain_case({'id':request['id'],'title':request['title'],'bounds':request['bounds']})
    if request.get('requestedBounds') is not None:
        terrain.validate_terrain_case({'id':request['id'],'title':request['title'],'bounds':request['requestedBounds']})
    if 'refreshSources' in request and (request.get('mode')!='coverage' or type(request['refreshSources']) is not bool):
        raise ValueError('Refresh sources is available only for a prepared study')
    if request.get('mode') == 'coverage':
        terrain.validate_terrain_case({'id':request.get('targetCaseId'), 'title':request['title'], 'bounds':request.get('bounds')})
        if not isinstance(request.get('sourceIdentity'),str) or not re.fullmatch(r'[a-f0-9]{64}',request['sourceIdentity']):
            raise ValueError('Coverage requires the original route identity')
        ranges,points = request.get('ranges'),request.get('requiredPoints')
        if (not isinstance(ranges,list) or len(ranges)>50 or not isinstance(points,list) or len(points)>1100
                or any(not valid_point(p) for p in points)):
            raise ValueError('Invalid coverage ranges or coordinates')
        if request['kind']=='recording' and not ranges or request['kind']=='endpoints' and (ranges or len(points)<2):
            raise ValueError('Coverage requires selected recording ranges or endpoints')
        for selection in ranges:
            if (not isinstance(selection,dict) or set(selection)!={'start','end'}
                    or type(selection['start']) is not int or type(selection['end']) is not int
                    or not 0 <= selection['start'] < selection['end'] < 200000):
                raise ValueError('Invalid original recording range')
        return request
    if 'mode' in request:
        raise ValueError('Unknown study preparation mode')
    if request['kind'] == 'endpoints':
        endpoints = request.get('endpoints')
        if not isinstance(endpoints, dict) or set(endpoints) != {'start', 'end'}:
            raise ValueError('Provide exactly start and end coordinates')
        for p in endpoints.values():
            if (not isinstance(p, list) or len(p) != 2 or
                    any(type(n) not in (int, float) or not math.isfinite(n) for n in p) or
                    not -180 <= p[0] <= 180 or not -MERCATOR_LIMIT < p[1] < MERCATOR_LIMIT):
                raise ValueError('Invalid endpoint coordinates')
        if endpoints['start'] == endpoints['end']:
            raise ValueError('Choose different start and end coordinates')
    elif 'endpoints' in request:
        raise ValueError('A GPX study cannot also declare endpoints')
    if 'waypoints' in request and (request['kind']!='endpoints' or not isinstance(request['waypoints'],list)
            or len(request['waypoints'])>20 or any(not valid_point(p) for p in request['waypoints'])):
        raise ValueError('Use up to 20 valid intermediate route points')
    return request


def valid_point(p):
    return (isinstance(p,list) and len(p)==2 and all(type(n) in (int,float) and math.isfinite(n) for n in p)
            and -180<=p[0]<=180 and -MERCATOR_LIMIT<p[1]<MERCATOR_LIMIT)


def coverage_inputs(request,job_dir,base_pack,studies_dir):
    snapshot_file = job_dir/'input-case.json'
    if snapshot_file.is_symlink() or snapshot_file.stat().st_size>4*MIB:
        raise ValueError('Invalid original case snapshot')
    snapshot = json.loads(snapshot_file.read_text())
    original = snapshot['case']
    directory = Path(snapshot['directory'])
    roots = [base_pack.resolve(),*([studies_dir.resolve()] if studies_dir else [])]
    if (not directory.is_absolute() or directory.resolve()!=directory
            or not any(directory.is_relative_to(root) for root in roots)):
        raise ValueError('Original case assets must be in the private review pack or study storage')
    terrain.validate_terrain_case(original)
    if original['id']!=request['targetCaseId'] or original.get('kind','recording')!=request['kind']:
        raise ValueError('Coverage does not match its original case')
    spec = {'id':original['id'],'title':original['title'],'bounds':request['bounds']}
    if not contains(spec['bounds'],original['bounds']):
        raise ValueError('Expanded coverage must preserve the original terrain extent')
    points = copy.deepcopy(request['requiredPoints'])
    full = None
    if request['kind']=='recording':
        proof = original['files']['full-route.json']
        verify_asset(directory,'full-route.json',proof)
        identity = original.get('recorded',{}).get('sourceSha256') or proof['sha256']
        if identity!=request['sourceIdentity']:
            raise ValueError('Original recording identity changed')
        full = json.loads((directory/'full-route.json').read_text())
        if len(full['points'])!=original['fullPointCount']:
            raise ValueError('Original recording length changed')
        indices = set()
        for selection in request['ranges']:
            if selection['end']>=len(full['points']):
                raise ValueError('Coverage range is outside the original recording')
            indices.update(range(selection['start'],selection['end']+1))
        points.extend(full['points'][i][:2] for i in sorted(indices))
    else:
        # The server verifies its JSON-based identity at publication; keep the
        # original endpoints byte-for-byte rather than reserialising its hash.
        points.extend(original['endpoints'][key] for key in ('start','end'))
    if any(not valid_point(p) or not contains(spec['bounds'],[*p,*p]) for p in points):
        raise ValueError('Coverage bounds do not contain all requested route coordinates')
    if request.get('requestedBounds') is not None:
        assert_inside(request['requestedBounds'], request['requiredPoints'] + ([full['points'][i][:2] for i in sorted(indices)] if full else []))
    return original,directory,spec,full,points


def read_gpx(path):
    if path.is_symlink() or path.stat().st_size > MAX_GPX_BYTES:
        raise ValueError('Provide a GPX file smaller than 25 MiB')
    text = path.read_text(encoding='utf-8-sig')
    if '<!DOCTYPE' in text.upper() or '<!ENTITY' in text.upper():
        raise ValueError('GPX must not contain a document type or entity declarations')
    try:
        root = ET.fromstring(text)
    except ET.ParseError as error:
        raise ValueError('Invalid GPX XML: ' + str(error)) from error
    if root.tag.split('}')[-1] != 'gpx':
        raise ValueError('Choose a GPX file')
    segments = [node.findall('{*}trkpt') for node in root.findall('.//{*}trkseg')]
    if not any(segments):
        segments = [node.findall('{*}rtept') for node in root.findall('.//{*}rte')]
    points, gaps, length = [], [], 0.0
    for nodes in segments:
        for i, node in enumerate(nodes):
            try:
                point = [float(node.attrib['lon']), float(node.attrib['lat'])]
            except (KeyError, ValueError) as error:
                raise ValueError('Invalid GPX coordinates') from error
            if not all(math.isfinite(n) for n in point) or not -180 <= point[0] <= 180 or not -MERCATOR_LIMIT < point[1] < MERCATOR_LIMIT:
                raise ValueError('Invalid GPX coordinates')
            elevation = node.findtext('{*}ele')
            if elevation is not None:
                try:
                    elevation = float(elevation)
                    if not math.isfinite(elevation):
                        raise ValueError()
                except ValueError as error:
                    raise ValueError('Invalid GPX elevation') from error
                point.append(elevation)
            if points and i == 0:
                gaps.append({'afterIndex': len(points)-1, 'reason': 'GPX segment boundary'})
            if points:
                a = points[-1]
                h = (math.sin(math.radians(point[1]-a[1])/2)**2 + math.cos(math.radians(a[1])) *
                     math.cos(math.radians(point[1])) * math.sin(math.radians(point[0]-a[0])/2)**2)
                length += 2*6371008.8*math.asin(min(1, math.sqrt(h)))
                if length > terrain.LIMITS['maxRouteMetres']:
                    raise ValueError(f'A study supports a GPX of up to {terrain.LIMITS["maxRouteMetres"]/1000:g} km, including segment transfers')
            points.append(point)
            if len(points) > 200000:
                raise ValueError('A study supports up to 200,000 original GPX points')
    if len(points) < 2:
        raise ValueError('GPX needs at least two track or route points')
    # Only explicit segment boundaries are gaps; a sparse export is not proof
    # of missing recording, timing, track visibility or an off-trail interval.
    return {'points': points, 'gaps': gaps}


def assert_inside(bounds, points):
    w,s,e,n=bounds
    if any(not (w < p[0] < e and s < p[1] < n) for p in points):
        raise ValueError('Terrain box must contain every required route point with room at its edges')


def describe_request(job_dir):
    request=validate_request(json.loads((job_dir/'request.json').read_text()))
    full=read_gpx(job_dir/'original.gpx') if request['kind']=='recording' else None
    spec=study_spec(request,full)
    result={key:request[key] for key in ('title','kind','endpoints','waypoints','marginMetres','bounds','demSource') if key in request}
    result['planningBounds']=spec['bounds']
    if full:result['recording']=full
    selection=job_dir/'terrain/selection.json'
    if selection.is_file():
        try:result['nativeSpacingMetres']=json.loads(selection.read_text()).get('selection',{}).get('spacing')
        except (ValueError,OSError):pass
    return result


def study_spec(request, full=None):
    validate_request(request)
    points = full['points'] if full else [request['endpoints']['start'], *request.get('waypoints',[]), request['endpoints']['end']]
    west, south = min(p[0] for p in points), min(p[1] for p in points)
    east, north = max(p[0] for p in points), max(p[1] for p in points)
    margin = request.get('marginMetres', 500)
    dy = margin / 111195
    dx = dy / math.cos(math.radians((south+north)/2))
    bounds = request.get('bounds') or [west-dx, south-dy, east+dx, north+dy]
    assert_inside(bounds,points)
    spec = {'id': request['id'], 'title': request['title'], 'bounds': bounds}
    if full:
        spec.update(suggestedSegments=[{'id': 'whole-route', 'name': 'Full GPX', 'start': 0, 'end': len(points)-1}])
    else:
        spec['endpoints'] = request['endpoints']
    terrain.validate_terrain_case(spec)
    return spec


def contains(outer, inner):
    return outer[0] <= inner[0] and outer[1] <= inner[1] and outer[2] >= inner[2] and outer[3] >= inner[3]


def mercator(point):
    return [6378137 * math.radians(point[0]), 6378137 * math.asinh(math.tan(math.radians(point[1])))]


def geographic(point):
    return [math.degrees(point[0]/6378137), math.degrees(math.atan(math.sinh(point[1]/6378137)))]


def checked_grid(size, gt):
    if (not isinstance(size, (list, tuple)) or len(size) != 2 or
            any(type(n) is not int or n < 1 for n in size) or math.prod(size) > MAX_CELLS or
            not isinstance(gt, (list, tuple)) or len(gt) != 6 or
            any(type(n) not in (int, float) or not math.isfinite(n) for n in gt) or
            gt[1] <= 0 or gt[5] >= 0 or gt[2] != 0 or gt[4] != 0):
        raise ValueError('Invalid or oversized north-up terrain grid')
    return size[0], size[1]


def verify_asset(directory, name, proof):
    file = directory/name
    if (file.is_symlink() or not file.is_file() or not isinstance(proof, dict) or
            type(proof.get('bytes')) is not int or file.stat().st_size != proof['bytes'] or
            terrain.sha(file) != proof.get('sha256')):
        raise ValueError('Existing terrain checksum mismatch: ' + name)


def existing_cases(base_pack, studies_dir):
    manifest = json.loads((base_pack / 'manifest.json').read_text())
    cases = [(c, base_pack / c['id']) for c in manifest['cases']]
    if studies_dir:
        for file in sorted(studies_dir.glob('study-*/output/case.json')):
            try:
                if file.is_symlink() or file.stat().st_size > 4*MIB:
                    continue
                c = json.loads(file.read_text())
                cases.append((c, file.parent / c['id']))
            except (OSError, ValueError, KeyError, TypeError):
                continue  # One damaged private study must not hide other donors.
    valid = []
    for case, directory in cases:
        try:
            terrain.validate_terrain_case(case)
            spacing = case['source']['nativeSpacingMetres']
            if type(spacing) not in (int, float) or not math.isfinite(spacing) or spacing <= 0 or directory.is_symlink():
                continue
            valid.append((case, directory))
        except (KeyError, ValueError, TypeError):
            continue
    return sorted(valid, key=lambda pair: pair[0]['source']['nativeSpacingMetres'])


def supported_points(case, directory, points):
    grid = case['grid']; gt = grid['transform']
    width, height = checked_grid([grid['width'], grid['height']], gt)
    if grid.get('crs') != 'EPSG:3857' or grid.get('encoding') != 'float32-le' or grid.get('nodata') != -9999:
        raise ValueError('Unsupported existing terrain encoding')
    verify_asset(directory, 'elevation.f32', case['files']['elevation.f32'])
    if (directory/'elevation.f32').stat().st_size != width*height*4:
        raise ValueError('Existing terrain dimensions do not match its numeric file')
    values = array.array('f')
    with (directory/'elevation.f32').open('rb') as stream:
        values.fromfile(stream, width*height)
    if sys.byteorder != 'little':
        values.byteswap()
    terrain.validate_dem_texture(values, width, height, grid['nodata'])
    for p in points:
        x, y = mercator(p)
        col, row = math.floor((x-gt[0])/gt[1]-.5), math.floor((y-gt[3])/gt[5]-.5)
        if not 0 <= col < width-1 or not 0 <= row < height-1:
            return False
        if any(not math.isfinite(values[r*width+c]) or values[r*width+c] == grid['nodata']
               for r in (row, row+1) for c in (col, col+1)):
            return False
    return True


def copy_asset(source, target):
    try:
        os.link(source, target)
    except OSError:
        shutil.copy2(source, target)


def add_recording(case, spec, full, stage):
    directory = stage / spec['id']
    terrain.write_json(directory / 'full-route.json', full)
    parts, start = [], 0
    for gap in full['gaps']:
        parts.append(full['points'][start:gap['afterIndex']+1]); start = gap['afterIndex']+1
    parts.append(full['points'][start:])
    terrain.write_json(directory / 'recorded.geojson', {'type': 'Feature', 'properties': {'name': spec['title']},
        'geometry': {'type': 'MultiLineString', 'coordinates': [part for part in parts if len(part) >= 2]}})
    for name in ('full-route.json', 'recorded.geojson'):
        case['files'][name] = {'bytes': (directory/name).stat().st_size, 'sha256': terrain.sha(directory/name)}
    return {**case, **recording_tools.recording_metadata(spec, full)}


def reuse_terrain(case, directory, spec, stage):
    keys = ('bounds', 'grid', 'source', 'contourIntervalMetres', 'contourMinZoom', 'contourMaxZoom',
            'contourLevels', 'elevationRange', 'validFraction', 'water', 'waterCoverage', 'glaciers', 'display')
    result = {**{key: copy.deepcopy(case[key]) for key in keys if key in case},
              'id': spec['id'], 'title': spec['title'], 'files': {}}
    names = ('elevation.f32', *[name for name in ('hillshade.png','contours.mbtiles') if name in case['files']],
             *(['water.geojson'] if case.get('water') else []), *(['glaciers.geojson'] if case.get('glaciers') else []))
    for name in names:
        verify_asset(directory, name, case['files'][name])
    destination = stage / spec['id']; destination.mkdir()
    for name in names:
        copy_asset(directory/name, destination/name)
        result['files'][name] = copy.deepcopy(case['files'][name])
    if any(name not in result['files'] for name in ('hillshade.png','contours.mbtiles')):
        display_dem=directory/'display-dem.tif'
        if not display_dem.is_file() or display_dem.is_symlink():raise ValueError('Prepared numeric terrain is missing its retained display DEM')
        copy_asset(display_dem,destination/'display-dem.tif')
        display=result.setdefault('display',{})
        display['source']=route_display.proof(destination/'display-dem.tif')
        for kind,name in [('hillshade','hillshade.png'),('contours','contours.mbtiles')]:
            display[kind]={'state':'ready' if name in result['files'] else 'queued'}
    return result


def reuse_case(case, directory, spec, full, stage):
    result = reuse_terrain(case,directory,spec,stage)
    if full:
        return add_recording(result, spec, full, stage)
    return {**result, 'kind': 'endpoints', 'endpoints': spec['endpoints']}


def preserve_recording(original,directory,prepared,stage):
    # Coverage changes assets, never GPX indexing, suggested sections, route
    # identity or the browser's review key. Copy the original bytes untouched.
    result = {**copy.deepcopy(original),**prepared}
    for kind in ('water','waterCoverage','glaciers'):
        if kind not in prepared:result.pop(kind,None)
    result.pop('assetRevision',None)
    replaced = {'elevation.f32','hillshade.png','contours.mbtiles','water.geojson','glaciers.geojson'}
    for name,proof in original['files'].items():
        if name in replaced:
            continue
        if Path(name).name!=name:
            raise ValueError('Invalid original asset name')
        verify_asset(directory,name,proof)
        copy_asset(directory/name,stage/original['id']/name)
        result['files'][name] = copy.deepcopy(proof)
    return result


class DownloadLedger:
    """Persist actual bodies, including discovery/failed reads, across retries.

    Reserve each call's worst case before it starts. A killed call retains that
    charge on restart because bytes read since its last checkpoint are unknown.
    Normal failures settle to measured bytes, freeing the unused reservation.
    """
    def __init__(self, path, identity, limit=MAX_DOWNLOAD, on_change=None):
        self.path, self.limit = path, limit
        self.on_change = on_change or (lambda: None)
        self.lock, self.local = threading.RLock(), threading.local()
        self.data = {'version': 1, 'identity': identity, 'limit': limit, 'attempts': []}
        if path.exists():
            self.data = json.loads(path.read_text())
            if (self.data.get('version') != 1 or self.data.get('identity') != identity or
                    type(self.data.get('limit')) is not int or not 0 < self.data['limit'] <= limit or not isinstance(self.data.get('attempts'), list)):
                raise ValueError('Saved download budget does not match this study')
            for a in self.data['attempts']:
                if (a.get('state') not in ('active', 'finished', 'interrupted') or
                        type(a.get('limit')) is not int or type(a.get('bodyBytes')) is not int or
                        not 0 <= a['bodyBytes'] <= a['limit'] <= limit):
                    raise ValueError('Invalid saved download budget')
                if a['state'] == 'active':
                    a['state'] = 'interrupted'
            self.data['limit'] = limit
        self.save()

    def save(self):
        atomic_json(self.path, self.data)

    @property
    def downloaded(self):
        with self.lock:
            return sum(a['bodyBytes'] for a in self.data['attempts'])

    @property
    def charged(self):
        return sum(a['bodyBytes'] if a['state'] == 'finished' else a['limit'] for a in self.data['attempts'])

    @contextmanager
    def reserve(self, limit, label):
        with self.lock:
            if self.charged + limit > self.limit:
                raise ValueError(f'The {self.limit/1024**3:g} GiB study download budget is exhausted; checked chunks are retained for retry.')
            attempt = {'label': label, 'limit': limit, 'bodyBytes': 0, 'state': 'active'}
            self.data['attempts'].append(attempt); self.save()
        self.local.attempt = attempt
        try:
            yield attempt
        finally:
            with self.lock:
                attempt['state'] = 'finished'; self.save()
            self.local.attempt = None

    def observe(self, count):
        with self.lock:
            attempt = getattr(self.local, 'attempt', None)
            if attempt is None or type(count) is not int or count < 0 or attempt['bodyBytes']+count > attempt['limit']:
                raise ValueError('Shared terrain client returned inconsistent byte accounting')
            attempt['bodyBytes'] += count; self.save()
        self.on_change()

    def meter(self, arc):
        # Requests, timeouts, decoding and byte bounds remain in the shared
        # client. Its current API exposes only the mosaic exporter; after a
        # corrupt QLD response, select the documented single-raster resource
        # through that same transport, preserving the selected survey/grid.
        base = getattr(arc, '_HTTPBudget', None)
        if base is None or not callable(getattr(base, 'get', None)):
            raise ValueError('The shared terrain client lacks download accounting support')
        ledger = self
        metadata_cache, metadata_lock = {}, threading.Lock()
        class MeteredBudget(base):
            def json(self, url, params):
                # Metadata is immutable for this bounded study run. Retain the
                # exact query (including its bounds); never reuse pixel bodies.
                key = (url, json.dumps(params, sort_keys=True))
                with metadata_lock:
                    cached = metadata_cache.get(key)
                if cached is not None:
                    return copy.deepcopy(cached)
                value = super().json(url, params)
                with metadata_lock:
                    metadata_cache[key] = copy.deepcopy(value)
                return value

            def on_progress(self, record):
                accounted = getattr(self, '_accounted', 0)
                count = self.downloaded - accounted
                self._accounted = self.downloaded
                if count:
                    ledger.observe(count)

            def get(self, *args, **kwargs):
                override = getattr(ledger.local,'resource',None)
                if (override is not None and len(args)>=2 and
                        args[0]==getattr(arc,'QLD_URL','')+'/exportImage'):
                    url,params,*remaining = args
                    rule=json.loads(params.get('mosaicRule','{}'))
                    if rule.get('lockRasterIds')!=[override['rasterId']]:
                        raise ValueError('Raster-resource retry must keep the selected survey')
                    params={k:v for k,v in params.items() if k not in ('mosaicRule','renderingRule')}
                    params['_qtopoRequest']=uuid.uuid4().hex
                    url=arc.QLD_URL+f'/{override["rasterId"]}/image'
                    override.update(url=url,parameters=params)
                    args=(url,params,*remaining)
                self._accounted = self.downloaded
                try:
                    return super().get(*args, **kwargs)
                finally:
                    self.on_progress(None)
        arc._HTTPBudget = MeteredBudget

    @contextmanager
    def raster_resource(self,raster_id):
        override={'rasterId':raster_id} if raster_id is not None else None
        self.local.resource=override
        try:
            yield override
        finally:
            self.local.resource=None


def read_numeric_raster(path, expected=None):
    data = gdal.Open(str(path)) if gdal else None
    info = gdal.Info(data,format='json') if data else json.loads(terrain.run('gdalinfo', '-json', path))
    width, height = checked_grid(info.get('size'), info.get('geoTransform'))
    if (len(info.get('bands', [])) != 1 or info['bands'][0].get('type') != 'Float32' or
            info['bands'][0].get('noDataValue') != -9999 or
            not re.search(r'(?:ID|AUTHORITY)\[\s*"EPSG"\s*,\s*"?3857"?\s*\]', info.get('coordinateSystem', {}).get('wkt', ''))):
        raise ValueError('Terrain must be a Float32 EPSG:3857 grid with explicit nodata')
    if expected and (expected.get('size') != [width, height] or
                     len(expected.get('geotransform', [])) != 6 or
                     any(not math.isclose(a, b, rel_tol=0, abs_tol=1e-6)
                         for a, b in zip(info['geoTransform'], expected['geotransform']))):
        raise ValueError('Terrain grid does not match its provenance')
    if data:
        # Docker already includes GDAL's bindings. Avoid starting two GDAL
        # processes and writing an intermediate raster for every checked chunk.
        raw=data.GetRasterBand(1).ReadRaster(buf_type=gdal.GDT_Float32)
        if raw is None or len(raw)!=width*height*4:
            raise ValueError('Invalid decoded Float32 grid')
        values=array.array('f',raw)
        data=None
    else:
        values = read_numeric_cli(path,width,height)
    if any(not math.isfinite(v) for v in values):
        raise ValueError('Terrain contains non-finite elevation values')
    return values, info


def read_numeric_cli(path,width,height):
    with tempfile.TemporaryDirectory(prefix='.study-numeric-', dir=path.parent) as tmp:
        raw = Path(tmp)/'grid.bin'
        terrain.run('gdal_translate', '-q', '-ot', 'Float32', '-of', 'ENVI', path, raw)
        header = {k.strip(): v.strip() for k,v in (line.split('=',1) for line in raw.with_suffix('.hdr').read_text().splitlines() if '=' in line)}
        if (header.get('header offset') != '0' or header.get('data type') != '4' or header.get('bands') != '1' or
                header.get('byte order') not in ('0', '1') or raw.stat().st_size != width*height*4):
            raise ValueError('Invalid decoded Float32 grid')
        values = array.array('f', raw.read_bytes())
        if (sys.byteorder == 'little') != (header['byte order'] == '0'):
            values.byteswap()
    return values


def checked_chunk(target, bbox, provider, raster_id, spacing):
    if target.is_symlink() or (target/'metadata.json').is_symlink():
        raise ValueError('Unexpected terrain chunk link')
    meta = json.loads((target/'metadata.json').read_text())
    source, crop = meta['source'], meta['crop']
    if (meta.get('request', {}).get('bbox_epsg4326') != bbox or source.get('id') != provider or
            source.get('native_spacing_metres') != spacing or
            (provider == 'qld' and source.get('survey', {}).get('raster_id') != raster_id) or
            crop.get('nodata') != -9999 or crop.get('band_type') != 'Float32' or
            (target/'elevation.tif').is_symlink() or terrain.sha(target/'elevation.tif') != crop.get('sha256')):
        raise ValueError('Saved terrain chunk does not match its request, selected source or checksum')
    values, info = read_numeric_raster(target/'elevation.tif', crop)
    statistics = source.get('service_raster_info', {}).get('statistics') or []
    terrain.validate_dem_texture(values, *info['size'], -9999, statistics[0] if statistics else None)
    if statistics and len(statistics[0])>=2:
        low,high=array.array('f',statistics[0][:2])
        lows,highs=values.count(low),values.count(high)
        if high-low>100 and min(lows,highs)>8 and lows+highs>len(values)*.001:
            # A tiny probe can show one transition of a large checkerboard;
            # repeated survey-wide extrema still prove it is not usable data.
            raise ValueError('Suspicious DEM checkerboard: repeated survey-wide elevation extrema')
        if low>0 and values.count(0)>8:
            raise ValueError('Suspicious DEM zero padding below the selected survey minimum')
    return meta


def chunk_identity(bbox, provider, raster_id, spacing):
    # A sub-millimetre tolerance only absorbs degree/Mercator roundoff; it
    # cannot turn a neighbouring pixel or another survey into a cache hit.
    return (provider,raster_id,spacing,*(round(v,9) for v in bbox))


def shared_chunk_identity(bbox, provider, raster_id, spacing):
    return {'kind':'arcgis-survey-chunk-v1','grid':list(chunk_identity(bbox,provider,raster_id,spacing))}


def reuse_shared_chunk(pool, target, bbox, selection):
    identity=shared_chunk_identity(bbox,selection['provider'],selection['rasterId'],selection['spacing'])
    record=pool.describe(identity)
    if not record or not isinstance(record.get('metadata'),dict):
        return None
    with tempfile.TemporaryDirectory(prefix='.shared-chunk-',dir=target.parent) as temporary:
        stage=Path(temporary)
        if not pool.checkout(identity,stage/'elevation.tif',expected_record=record):
            return None
        meta=copy.deepcopy(record['metadata'])
        atomic_json(stage/'metadata.json',meta)
        checked=checked_chunk(stage,bbox,selection['provider'],selection['rasterId'],selection['spacing'])
        stage.rename(target)
    return checked,target,True


def share_chunk(pool, meta, target, bbox, selection):
    if pool:
        pool.publish(shared_chunk_identity(bbox,selection['provider'],selection['rasterId'],selection['spacing']),
                     target/'elevation.tif',meta['crop']['sha256'],metadata=chunk_provenance(meta),acquired_at=source_acquired_at(meta))


def retained_chunks(directories):
    entries=[]
    for directory in directories:
        folder=directory/'chunks'
        if not folder.is_dir() or folder.is_symlink():
            continue
        for target in sorted(folder.iterdir()):
            if not re.fullmatch(r'(?:\d+|probe(?:-[a-z0-9-]+)?)',target.name) or target.is_symlink():
                continue
            try:
                file=target/'metadata.json'
                if file.is_symlink() or file.stat().st_size>2*MIB:
                    continue
                meta=json.loads(file.read_text()); source=meta['source']; bbox=meta['request']['bbox_epsg4326']
                if len(bbox)!=4 or not all(type(v) in (int,float) and math.isfinite(v) for v in bbox):
                    continue
                checked_grid(meta['crop']['size'],meta['crop']['geotransform'])
                key=chunk_identity(bbox,source['id'],source.get('survey',{}).get('raster_id'),source['native_spacing_metres'])
                entries.append((key,target,meta))
            except (ValueError,KeyError,TypeError,OSError):
                continue
    return entries


def reuse_chunk(entry, target, bbox, selection):
    key,source,meta=entry
    expected=chunk_identity(bbox,selection['provider'],selection['rasterId'],selection['spacing'])
    if key!=expected:
        return None
    checked=checked_chunk(source,meta['request']['bbox_epsg4326'],*expected[:3])
    temporary=target.parent/('.reuse-'+target.name+'-'+uuid.uuid4().hex)
    temporary.mkdir()
    try:
        # Chunks are immutable. Hard links retain their verified bytes without
        # another download or duplicate disk space when a study is extended.
        os.link(source/'elevation.tif',temporary/'elevation.tif')
        checked=copy.deepcopy(checked);checked['request']['bbox_epsg4326']=bbox
        atomic_json(temporary/'metadata.json',checked)
        temporary.rename(target)
    finally:
        if temporary.exists():
            shutil.rmtree(temporary)
    return checked,target,True


def chunk_jobs(bounds, gt):
    """Partition the actual service lattice, not an assumed ground-metre grid."""
    left, bottom = mercator(bounds[:2]); right, top = mercator(bounds[2:])
    first_col, last_col = math.floor((left-gt[0])/gt[1]), math.ceil((right-gt[0])/gt[1])
    first_row, last_row = math.floor((top-gt[3])/gt[5]), math.ceil((bottom-gt[3])/gt[5])
    width, height = last_col-first_col, last_row-first_row
    # Full source windows avoid the service's padded partial-edge responses.
    # The review preparer clips the joined source back to the planning bounds.
    if width*height > MAX_CELLS:
        raise ValueError(f'Terrain including the margin needs {width*height/1e6:.1f} million cells ({width:,} × {height:,}); the limit is {MAX_CELLS/1e6:g} million. Edit the points or terrain margin to reduce the area; source resolution is preserved.')
    jobs = []
    # Adjacent full-size windows never overlap. Download past the boundary,
    # then copy only the requested cells into the assembled DEM.
    # Anchor whole windows to the retained lattice, not the current bounding
    # box. Moving any side of the box must not shift every cached window.
    rows = range(math.floor(first_row/CHUNK_SIDE)*CHUNK_SIDE,last_row,CHUNK_SIDE)
    cols = range(math.floor(first_col/CHUNK_SIDE)*CHUNK_SIDE,last_col,CHUNK_SIDE)
    for row in rows:
        for col in cols:
            x1, x2 = gt[0]+col*gt[1], gt[0]+(col+CHUNK_SIDE)*gt[1]
            y1, y2 = gt[3]+(row+CHUNK_SIDE)*gt[5], gt[3]+row*gt[5]
            # Request inside each boundary cell. The shared client rounds
            # outward to these exact cells; degree/Mercator roundoff must not
            # add an overlapping 513th row (the service can return it as zero).
            inset_x,inset_y=gt[1]*.1,-gt[5]*.1
            jobs.append((len(jobs), [*geographic([x1+inset_x,y1+inset_y]), *geographic([x2-inset_x,y2-inset_y])]))
    # The transfer budget covers full native windows and retries. Retries are
    # charged as they occur rather than reserving three 10 MiB bodies per tile.
    if len(jobs)*(CHUNK_SIDE**2*4+256*1024) > MAX_DOWNLOAD-DISCOVERY_BYTES:
        raise ValueError(f'The bounded terrain-download plan exceeds {MAX_DOWNLOAD/1024**3:g} GiB')
    return jobs


def aligned_probe_bounds(meta,bbox):
    """Use authoritative lattice metadata even if its first pixel export failed."""
    info=meta.get('source',{}).get('service_raster_info',{})
    origin=info.get('origin'); dx,dy=info.get('pixelSizeX'),info.get('pixelSizeY')
    if not origin or not all(type(v) in (int,float) and math.isfinite(v) for v in (origin.get('x'),origin.get('y'),dx,dy)) or min(dx,dy)<=0:
        return bbox
    x,y=mercator([(bbox[0]+bbox[2])/2,(bbox[1]+bbox[3])/2])
    col=math.floor((x-origin['x'])/dx)-128;row=math.floor((origin['y']-y)/dy)-128
    left=origin['x']+col*dx;top=origin['y']-row*dy
    return [*geographic([left+.1*dx,top-255.9*dy]),*geographic([left+255.9*dx,top-.1*dy])]


def joined_grid(records, bounds=None):
    first = records[0][1]['crop']; base = first['geotransform']
    checked_grid(first['size'], base)
    boxes = []
    for _, meta, _ in records:
        crop, gt = meta['crop'], meta['crop']['geotransform']
        w, h = checked_grid(crop['size'], gt)
        if not all(math.isclose(gt[i], base[i], rel_tol=0, abs_tol=1e-9) for i in (1,2,4,5)):
            raise ValueError('Terrain chunks have different pixel spacing; refusing to resample a join')
        col, row = (gt[0]-base[0])/base[1], (gt[3]-base[3])/base[5]
        if abs(col-round(col)) > 1e-5 or abs(row-round(row)) > 1e-5:
            raise ValueError('Terrain chunks are not aligned to one source lattice')
        boxes.append((round(col), round(row), w, h))
    left, top = min(b[0] for b in boxes), min(b[1] for b in boxes)
    width = max(c+w for c,r,w,h in boxes)-left
    height = max(r+h for c,r,w,h in boxes)-top
    if bounds:
        # Allocate the exact requested lattice extent, not the padded union.
        # Missing survey edges remain nodata; outside edge cells are discarded.
        x1,y1=mercator(bounds[:2]); x2,y2=mercator(bounds[2:])
        left=math.floor((x1-base[0])/base[1]+1e-7)
        top=math.floor((y2-base[3])/base[5]+1e-7)
        right=math.ceil((x2-base[0])/base[1]-1e-7)
        bottom=math.ceil((y1-base[3])/base[5]-1e-7)
        width,height=right-left,bottom-top
    gt = [base[0]+left*base[1],base[1],0,base[3]+top*base[5],0,base[5]]
    checked_grid([width,height],gt)
    return width, height, gt, [(c-left,r-top,w,h) for c,r,w,h in boxes]


def mosaic_chunks(records, directory, bounds=None):
    """Copy Float32 cells exactly; detect conflicting overlaps and keep nodata."""
    if not records:
        raise ValueError('No usable elevation chunks cover the requested region')
    width, height, gt, boxes = joined_grid(records,bounds)
    merged = array.array('f', [-9999]) * (width*height)
    previous = []
    for (_, meta, target), (col,row,w,h) in zip(records, boxes):
        values, _ = read_numeric_raster(target/'elevation.tif', meta['crop'])
        # Retain conflict checks for older cached chunks. New plans have no
        # overlap, so assembly consists only of row copies and edge cropping.
        for pc,pr,pw,ph in previous:
            for y in range(max(0,row,pr), min(height,row+h,pr+ph)):
                for x in range(max(0,col,pc), min(width,col+w,pc+pw)):
                    new = (y-row)*w+x-col; old = merged[y*width+x]
                    if old != -9999:
                        if values[new] != -9999 and values[new] != old:
                            raise ValueError('Overlapping terrain chunks disagree; refusing an invented seam')
                        values[new] = old
        left,right=max(0,col),min(width,col+w)
        for y in range(max(0,row),min(height,row+h)):
            if right<=left: break
            start=y*width+left; source=(y-row)*w+left-col
            merged[start:start+right-left] = values[source:source+right-left]
        previous.append((col,row,w,h))
    terrain.validate_dem_texture(merged, width, height)
    with tempfile.TemporaryDirectory(prefix='.study-mosaic-', dir=directory) as tmp:
        raw = Path(tmp)/'grid.bin'
        with raw.open('wb') as stream:
            merged.tofile(stream)
        del merged
        raw.with_suffix('.hdr').write_text(f'ENVI\nsamples = {width}\nlines = {height}\nbands = 1\nheader offset = 0\ndata type = 4\ninterleave = bsq\nbyte order = {0 if sys.byteorder == "little" else 1}\n')
        output = directory/'elevation.tif'
        terrain.run('gdal_translate', '-q', '-of', 'GTiff', '-a_srs', 'EPSG:3857', '-a_nodata', '-9999',
                    '-a_ullr', gt[0],gt[3],gt[0]+width*gt[1],gt[3]+height*gt[5], '-co', 'COMPRESS=DEFLATE', raw, output)
    return {'sha256': terrain.sha(output), 'size': [width,height], 'geotransform': gt,
            'nodata': -9999, 'band_type': 'Float32'}


def footprint_covers(geometry, bounds):
    """Conservative containment of a rectangular crop in an Esri footprint.

    Even/odd rings preserve holes and disjoint parts. A boundary passing through
    the crop rejects containment even when all four corners are inside.
    """
    rings=geometry.get('rings',[]) if isinstance(geometry,dict) else []
    if not rings or any(not isinstance(ring,list) or len(ring)<4 or ring[0]!=ring[-1]
                        or any(not isinstance(p,list) or len(p)<2 or not all(type(n) in (int,float) and math.isfinite(n) for n in p[:2]) for p in ring) for ring in rings):return False
    w,s,e,n=bounds
    def inside(x,y):
        result=False
        for ring in rings:
            for a,b in zip(ring,ring[1:]):
                if (a[1]>y)!=(b[1]>y) and x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]:result=not result
        return result
    if not all(inside(x,y) for x,y in [(w,s),(w,n),(e,s),(e,n)]):return False
    for ring in rings:
        for a,b in zip(ring,ring[1:]):
            # Slab intersection: any footprint edge entering the rectangle
            # means a hole, gap or inset can lie between otherwise valid corners.
            lo,hi=0.,1.
            for origin,delta,low,high in [(a[0],b[0]-a[0],w,e),(a[1],b[1]-a[1],s,n)]:
                if delta==0:
                    if not low<origin<high:lo,hi=1.,0.;break
                else:
                    t0,t1=sorted(((low-origin)/delta,(high-origin)/delta));lo=max(lo,t0);hi=min(hi,t1)
            if lo<hi:return False
    return True


def fetch_canadian_region(spec, directory, progress, guard, points, reuse_dirs=()):
    """Retain native Canadian windows before the common review reprojection."""
    bounds=spec['bounds']; directory.mkdir(parents=True,exist_ok=True)
    # One native COG window is acquired. Its HTTP byte ranges are storage
    # offsets, not independent geographic chunks, so show the actual window.
    chunks=[{'id':0,'bounds':list(bounds),'state':'queued'}]
    metadata_file=directory/'metadata.json'
    if metadata_file.is_file():
        meta=json.loads(metadata_file.read_text())
        if meta.get('request',{}).get('bbox_epsg4326')!=bounds or meta.get('source',{}).get('id')!=dem_canada.SOURCE_ID:
            raise ValueError('Retained Canadian terrain belongs to another request')
        raster=directory/'elevation.tif'
        if not raster.is_symlink() and raster.is_file() and terrain.sha(raster)==meta.get('crop',{}).get('sha256'):
            info=json.loads(terrain.run('gdalinfo','-json',raster)); dem_canada._checked_info(info)
            if info['size']==meta['crop']['size'] and info['geoTransform']==meta['crop']['geotransform']:
                chunks[0]['state']='ready'
                progress('download','Reusing checked 30 m Canadian terrain…',downloadedBytes=meta.get('download',{}).get('body_bytes',0),completed=1,total=1,reused=1,activeDownloads=0,downloadWorkers=1,unit='chunks',chunks=chunks)
                return 30
        for name in ('elevation.tif','metadata.json'):
            path=directory/name
            if path.exists(): path.rename(directory/(name+'.rejected-'+uuid.uuid4().hex))
    report_lock=threading.RLock(); last_report=0
    def report(force=False):
        nonlocal last_report
        with report_lock:
            if not force and time.monotonic()-last_report<.25:return
            last_report=time.monotonic()
            progress('download','Downloading bounded 30 m Canadian terrain windows…',downloadedBytes=ledger.downloaded,
                     completed=int(chunks[0]['state']=='ready'),total=1,reused=0,activeDownloads=int(chunks[0]['state']=='downloading'),downloadWorkers=1,
                     unit='chunks',chunks=[dict(chunk) for chunk in chunks])
    ledger=DownloadLedger(directory/'download-budget.json',fingerprint(bounds),on_change=report)
    remaining=MAX_DOWNLOAD-ledger.charged
    if remaining<=0:raise ValueError('The study download budget is exhausted; retained Canadian ranges remain available for retry')
    atomic_json(directory/'selection.json',{'bounds':bounds,'routeAnchorIdentity':fingerprint([p[:2] for p in points]),
                'selection':{'provider':dem_canada.SOURCE_ID,'rasterId':None,'spacing':30}})
    report(True)
    chunks[0]['state']='downloading';report(True)
    try:
        meta=dem_canada.fetch_mrdem_region(bounds,directory,max_download_bytes=remaining,max_pixels=MAX_CELLS,
                                         reserve=ledger.reserve,on_bytes=ledger.observe,guard=guard,reuse_dirs=reuse_dirs)
    except Exception:
        chunks[0]['state']='error';report(True);raise
    meta['download'].update(body_bytes=ledger.downloaded,budget_charged_bytes=ledger.charged,maximum_bytes=MAX_DOWNLOAD)
    atomic_json(metadata_file,meta)
    chunks[0]['state']='ready'
    progress('download','Checked 30 m Canadian terrain is ready for reprojection',downloadedBytes=ledger.downloaded,
             completed=1,total=1,reused=0,activeDownloads=0,downloadWorkers=1,unit='chunks',chunks=chunks)
    return 30


def selected_dem_source(spec,fetcher_dir):
    """Resolve Auto before acquisition; service failures never change source."""
    if spec.get('demSource')=='mapterhorn':return 'mapterhorn'
    if spec.get('demSource') in ('nsw-5m','nsw-lidar'):
        if not contains(water_tools.NSW_BOUNDS,spec['bounds']):
            raise ValueError('The selected terrain area is outside the NSW DEM region')
        return spec['demSource']
    if dem_canada.supports(spec['bounds']):return 'regional'
    if (fetcher_dir and (Path(fetcher_dir)/'dem_arcgis.py').is_file() and
            any(contains(region,spec['bounds']) for region in (water_tools.QLD_BOUNDS,water_tools.NSW_BOUNDS))):
        return 'regional'
    return 'mapterhorn'


def open_nsw_lidar():
    # Operator-provisioned ELVIS terrain; never open arbitrary URLs or uploads.
    configured=os.getenv('NSW_ROUTING_LIDAR_TIF')
    if not configured or gdal is None:
        raise ValueError('NSW LiDAR requires a locally provisioned ELVIS DEM GeoTIFF')
    extracted=os.getenv('NSW_ROUTING_LIDAR_EXTRACTED','')
    try:
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}',extracted):raise ValueError
        datetime.date.fromisoformat(extracted)
    except ValueError as error:
        raise ValueError('Set NSW_ROUTING_LIDAR_EXTRACTED to the official data extraction date (YYYY-MM-DD)') from error
    path=Path(configured)
    if not path.is_absolute() or path.suffix.lower() not in ('.tif','.tiff') or not path.is_file():
        raise ValueError('The configured NSW LiDAR GeoTIFF is unavailable')
    dem=gdal.OpenEx(str(path),gdal.OF_RASTER|gdal.OF_READONLY,allowed_drivers=['GTiff'])
    if not dem or dem.RasterCount!=1:
        raise ValueError('NSW LiDAR must contain one numeric elevation band')
    crs=dem.GetSpatialRef()
    if not crs:
        raise ValueError('NSW LiDAR requires a declared MGA projection')
    crs.AutoIdentifyEPSG()
    if crs.GetAuthorityCode(None) not in ('28354','28355','28356','7854','7855','7856'):
        raise ValueError('NSW LiDAR must be in GDA94 or GDA2020 MGA zones 54–56')
    gt=dem.GetGeoTransform()
    spacing=next((v for v in (1,2) if math.isclose(gt[1],v,abs_tol=1e-6) and math.isclose(gt[5],-v,abs_tol=1e-6)),None)
    if not spacing or gt[2]!=0 or gt[4]!=0:
        raise ValueError('NSW LiDAR needs a north-up native 1 m or 2 m grid; do not upsample the 5 m DEM')
    return dem,path,extracted,spacing


def fetch_nsw_lidar(spec,directory,progress,guard):
    dem,path,extracted,spacing=open_nsw_lidar()
    gt=dem.GetGeoTransform()
    crs=dem.GetSpatialRef()
    geographic=osr.SpatialReference()
    geographic.ImportFromEPSG(4326)
    for ref in (geographic,crs):ref.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    project=osr.CoordinateTransformation(geographic,crs)
    w,s,e,n=spec['bounds']
    edge=[]
    for i in range(17):
        x=w+(e-w)*i/16;y=s+(n-s)*i/16
        edge.extend(((x,s),(x,n),(w,y),(e,y)))
    xy=[project.TransformPoint(*p)[:2] for p in edge]
    cols=[(x-gt[0])/gt[1] for x,_ in xy];rows=[(y-gt[3])/gt[5] for _,y in xy]
    left,right=math.floor(min(cols)),math.ceil(max(cols))
    top,bottom=math.floor(min(rows)),math.ceil(max(rows))
    if left<0 or top<0 or right>dem.RasterXSize or bottom>dem.RasterYSize:
        raise ValueError('The provisioned NSW LiDAR does not cover the whole terrain box. Shrink it or choose NSW 5 m.')
    left,top=max(0,left-3),max(0,top-3)
    right,bottom=min(dem.RasterXSize,right+3),min(dem.RasterYSize,bottom+3)
    width,height=right-left,bottom-top
    if width<=0 or height<=0 or width*height>MAX_CELLS:
        raise ValueError('The NSW LiDAR crop exceeds the review-cell limit; shrink the terrain box.')
    guard(width*height*8)
    directory.mkdir(exist_ok=True)
    progress('preparation',f'Cropping the local NSW {spacing} m LiDAR DEM…',downloadedBytes=0)
    with tempfile.TemporaryDirectory(prefix='.nsw-lidar-',dir=directory) as tmp:
        crop=Path(tmp)/'elevation.tif'
        terrain.run('gdal_translate','-q','-srcwin',left,top,width,height,'-ot','Float32',
                    '-co','COMPRESS=DEFLATE',path,crop)
        info=json.loads(terrain.run('gdalinfo','-json',crop))
        output=directory/'elevation.tif'
        crop.replace(output)
    product='https://www.data.nsw.gov.au/data/dataset/nsw-foundation-spatial-data-framework-elevation-and-depth-digital-elevation-model'
    atomic_json(directory/'metadata.json', {
        'source':{'id':'nsw-lidar','description':f'NSW Spatial Services LiDAR DEM · {spacing} m',
                  'url':'https://elevation.fsdf.org.au/','official_metadata_url':product,
                  'licence':'CC BY 3.0 AU','attribution':f'© Spatial Services {extracted}',
                  'nominal_grid_spacing_metres':spacing,
                  'resolution_note':f'Native {spacing} m local ELVIS LiDAR GeoTIFF. No 5 m upsampling or fallback.'},
        'crop':{'sha256':terrain.sha(output),'size':info['size'],'geotransform':info['geoTransform'],
                'nodata':info['bands'][0].get('noDataValue'),'band_type':'Float32'},
        'download':{'body_bytes':0}})
    return spacing


def fetch_region(spec, directory, fetcher_dir, progress, guard, points, reuse_dirs=(), *, pinned_water=None):
    resolved=selected_dem_source(spec,fetcher_dir)
    if resolved=='nsw-lidar':
        return fetch_nsw_lidar(spec,directory,progress,guard)
    if resolved=='mapterhorn':
        if spec.get('demSource','auto')=='auto':
            progress('discovery','Using Mapterhorn: no configured regional elevation source covers this area.')
        if dem_canada.supports(spec['bounds']):
            water_tools.preflight_canadian_water(dem_canada.review_bounds(spec['bounds']),directory.parent/'water',progress,guard,
                **({'pinned':pinned_water} if pinned_water else {}))
        ledger=DownloadLedger(directory/'download-budget.json',fingerprint({'bounds':spec['bounds'],'source':'mapterhorn'}))
        remaining=MAX_DOWNLOAD-ledger.charged
        if remaining<=0:raise ValueError('The study download budget is exhausted')
        meta=dem_mapterhorn.fetch_region(spec['bounds'],directory,max_download_bytes=remaining,max_pixels=MAX_CELLS,
                                       progress=progress,guard=guard,reserve=ledger.reserve,on_bytes=ledger.observe)
        meta['download'].update(body_bytes=ledger.downloaded,budget_charged_bytes=ledger.charged,maximum_bytes=MAX_DOWNLOAD)
        atomic_json(directory/'metadata.json',meta)
        return meta['source']['nominal_grid_spacing_metres']
    if dem_canada.supports(spec['bounds']):
        # Reject incomplete basemap-water coverage before any large DEM read.
        # The completed barrier cache also serves the later rounded review grid.
        water_tools.preflight_canadian_water(dem_canada.review_bounds(spec['bounds']),directory.parent/'water',progress,guard,
                **({'pinned':pinned_water} if pinned_water else {}))
        return fetch_canadian_region(spec,directory,progress,guard,points,reuse_dirs)
    if not fetcher_dir or not (fetcher_dir / 'dem_arcgis.py').is_file():
        raise ValueError('The shared terrain fetcher is not configured for this viewer')
    module_spec = importlib.util.spec_from_file_location('study_dem_acquisition', fetcher_dir/'dem_arcgis.py')
    arc = importlib.util.module_from_spec(module_spec); module_spec.loader.exec_module(arc)
    bounds = spec['bounds']
    report_lock = threading.RLock()
    transfer = {'completed':0,'total':0,'activeDownloads':0,'downloadWorkers':DOWNLOAD_WORKERS,'reused':0,'retries':0,'missingChunks':0}
    chunk_states = []
    phase, message, last_report = 'discovery', 'Finding public ground-elevation surveys…', 0
    def report(force=False):
        nonlocal last_report
        with report_lock:
            if not force and time.monotonic()-last_report < .25:
                return
            last_report=time.monotonic()
            detail = (f'Downloading terrain · {transfer["completed"]}/{transfer["total"]} chunks checked'
                      if phase=='download' else message)
            progress(phase,detail,**transfer,downloadedBytes=ledger.downloaded,chunks=[dict(c) for c in chunk_states])
    ledger = DownloadLedger(directory/'download-budget.json', fingerprint(bounds), on_change=report)
    preferred_resource = threading.Event()
    ledger.meter(arc)
    chunks = directory/'chunks'; chunks.mkdir(exist_ok=True)
    retained=retained_chunks([directory,*reuse_dirs])
    retained_by_key={key:(key,target,meta) for key,target,meta in retained}

    class NoCoverage(ValueError):
        pass

    def fetch_one(label, bbox, selection, on_download=lambda:None):
        provider, raster_id, spacing = selection['provider'], selection['rasterId'], selection['spacing']
        shared_pool=pool_for_environment()
        target = chunks/str(label)
        is_probe=str(label).startswith('probe')
        if target.exists():
            try:
                meta=checked_chunk(target,bbox,provider,raster_id,spacing)
                share_chunk(shared_pool,meta,target,bbox,selection)
                return meta,target,True
            except (ValueError, KeyError, OSError):
                if is_probe and (target/'metadata.json').is_file():
                    bbox=aligned_probe_bounds(json.loads((target/'metadata.json').read_text()),bbox)
                target.rename(chunks/('rejected-'+str(label)+'-'+uuid.uuid4().hex))
        entry=retained_by_key.get(chunk_identity(bbox,provider,raster_id,spacing))
        if entry and entry[1]!=target:
            try:
                result=reuse_chunk(entry,target,bbox,selection)
                if result:
                    share_chunk(shared_pool,result[0],target,bbox,selection)
                return result
            except (ValueError,KeyError,OSError):
                pass  # A corrupt retained file is never trusted or published.
        if shared_pool:
            result=reuse_shared_chunk(shared_pool,target,bbox,selection)
            if result:
                return result
        on_download()
        last,resource_retry = None,preferred_resource.is_set()
        for attempt in range(CHUNK_ATTEMPTS):
            guard(8*MIB)
            attempt_dir = chunks/('.attempt-'+str(label)+'-'+uuid.uuid4().hex)
            meta=None
            try:
                with ledger.reserve(CHUNK_BYTES, f'{label} attempt {attempt+1}'):
                    with ledger.raster_resource(raster_id if resource_retry else None) as override:
                        meta=arc.fetch_arcgis_region(provider,bbox,attempt_dir,max_download_bytes=CHUNK_BYTES,
                                                    max_pixels=(CHUNK_SIDE+4)**2,raster_id=raster_id)
                    if override and override.get('url'):
                        meta['request']['export_parameters']=override['parameters']
                        meta['request']['raster_resource_retry']={'url':override['url'],'rasterId':raster_id,
                            'reason':'Rejected mosaic-service elevation placeholder; same survey and native export grid'}
                        atomic_json(attempt_dir/'metadata.json',meta)
                meta = checked_chunk(attempt_dir,bbox,provider,raster_id,spacing)
                attempt_dir.rename(target)
                share_chunk(shared_pool,meta,target,bbox,selection)
                return meta,target,False
            except Exception as error:
                last = error
                # A missing survey cannot be repaired by repeating the same
                # catalogue query. Try the next candidate immediately.
                if ('does not intersect the region' in str(error) or
                        'has no valid elevation cells in this region' in str(error)):
                    # These are explicit no-coverage responses, not failed
                    # downloads or rejected pixels. Never turn corrupt data,
                    # timeouts, or other service errors into missing terrain.
                    raise NoCoverage(str(error)) from error
                if 'different survey' in str(error):
                    raise ValueError(str(error)) from error
                with report_lock:
                    transfer['retries'] += 1
                report(True)
                # A bad but fully downloaded raster stays available for audit.
                # The next call has a new output directory; no fallback values.
                if provider=='qld' and ('checkerboard' in str(error) or 'zero padding' in str(error)):
                    resource_retry=True
                    preferred_resource.set()
                    if is_probe and meta:
                        bbox=aligned_probe_bounds(meta,bbox)
                if attempt < CHUNK_ATTEMPTS-1:
                    time.sleep(.25)
        raise ValueError(f'Terrain chunk {label} failed after {CHUNK_ATTEMPTS} bounded attempts: {last}')

    selection_file = directory/'selection.json'
    anchor_identity=fingerprint([p[:2] for p in points])
    if selection_file.exists() and json.loads(selection_file.read_text()).get('routeAnchorIdentity')!=anchor_identity:
        # Older selections checked only the first anchor. Reconsider the
        # catalogue once; all already downloaded, matching chunks stay reusable.
        selection_file.rename(directory/('selection-previous-'+uuid.uuid4().hex+'.json'))
    if selection_file.exists():
        saved = json.loads(selection_file.read_text())
        if saved.get('bounds') != bounds:
            raise ValueError('Saved survey selection belongs to different study bounds')
        selection, probe_bbox = saved['selection'],saved['probeBounds']
        phase,message='probe','Checking a sample of the selected elevation survey…'; report(True)
        if saved.get('preferRasterResource'):preferred_resource.set()
        probe,_,_ = fetch_one(saved.get('probeLabel','probe'),probe_bbox,selection)
        if probe['request']['bbox_epsg4326']!=probe_bbox:
            saved['probeBounds']=probe['request']['bbox_epsg4326'];atomic_json(selection_file,saved)
    else:
        candidates = []
        if resolved!='nsw-5m' and contains([138,-29.5,155,-9],bounds):
            report(True)
            with ledger.reserve(DISCOVERY_BYTES,'survey discovery'):
                surveys = arc.list_qld_surveys(bounds,max_download_bytes=DISCOVERY_BYTES,include_geometry=True)
            # Prefer a survey covering both endpoints and the route's interior,
            # before optional margin coverage or capture date. A bounded sample
            # ranks long GPXs; every original required point is checked against
            # the actual numeric DEM before publication.
            anchors=[points[round((len(points)-1)*i/max(1,min(len(points),64)-1))] for i in range(min(len(points),64))]
            def coverage(survey):
                geometry=survey.get('footprint')
                return sum(footprint_covers(geometry,[p[0]-1e-8,p[1]-1e-8,p[0]+1e-8,p[1]+1e-8]) for p in anchors)
            surveys.sort(key=lambda survey:(-coverage(survey),not footprint_covers(survey.get('footprint'),bounds)))
            candidates = [{'provider':'qld','rasterId':s['raster_id'],'spacing':s['native_spacing_metres'],'coversBounds':footprint_covers(s.get('footprint'),bounds),'coveredAnchors':coverage(s)}
                          for s in surveys if s['native_spacing_metres'] == 1 and s['attributes'].get('is_public') == 1][:MAX_CANDIDATES]
        if not candidates and contains([140.9,-37.6,154,-28.15],bounds):
            candidates = [{'provider':'nsw-5m','rasterId':None,'spacing':5}]
        if not candidates:
            raise ValueError('No connected public terrain source covers this area. Automatic downloads support QLD 1 m and NSW 5 m; prepared BC terrain can be reused.')
        # Small checked probe at an actual route anchor selects a usable source
        # and exposes its exact export spacing before the large-area plan.
        x,y = mercator(points[0]); radius = 32/math.cos(math.radians(points[0][1]))
        probe_bbox = [*geographic([x-radius,y-radius]),*geographic([x+radius,y+radius])]
        failures = []
        for selection in candidates:
            try:
                phase,message='probe','Downloading and checking an elevation sample…'; report(True)
                probe_label = 'probe-'+str(selection['rasterId'] or selection['provider'])
                previous=next((meta for key,target,meta in retained if target.name.startswith('probe') and key[:3]==(selection['provider'],selection['rasterId'],selection['spacing'])),None)
                if previous:
                    probe_bbox=previous['request']['bbox_epsg4326']
                probe,_,_ = fetch_one(probe_label,probe_bbox,selection)
                probe_bbox=probe['request']['bbox_epsg4326']
                extent = probe['source'].get('service_raster_info',{}).get('extent')
                if extent:
                    required = [mercator(p) for p in points]
                    if any(not extent['xmin'] <= p[0] <= extent['xmax'] or not extent['ymin'] <= p[1] <= extent['ymax'] for p in required):
                        raise ValueError('Selected survey extent does not cover the full route')
                atomic_json(selection_file, {'bounds':bounds,'selection':selection,'probeBounds':probe_bbox,'routeAnchorIdentity':anchor_identity,
                                            'probeLabel':probe_label,
                                            'candidates':candidates,'rejectedCandidates':failures,'preferRasterResource':preferred_resource.is_set()})
                break
            except ValueError as error:
                failures.append({'source':selection,'message':str(error)})
        else:
            raise ValueError('No usable survey among the bounded source candidates: ' + '; '.join(f['message'] for f in failures))
    saved=json.loads(selection_file.read_text())
    plan_grid=saved.get('planGrid')
    if plan_grid is None:
        probe_grid=probe['crop']['geotransform']
        left,_=mercator(bounds[:2]);_,top=mercator(bounds[2:])
        plan_grid=[*probe_grid]
        plan_grid[0]+=math.floor((left-probe_grid[0])/probe_grid[1])*probe_grid[1]
        plan_grid[3]+=math.floor((top-probe_grid[3])/probe_grid[5])*probe_grid[5]
        for key,target,meta in retained:
            gt=meta['crop']['geotransform']
            if target.name.isdigit() and key[:3]==(selection['provider'],selection['rasterId'],selection['spacing']) and meta['crop']['size']==[CHUNK_SIDE,CHUNK_SIDE]:
                if all(math.isclose(gt[i],probe_grid[i],rel_tol=0,abs_tol=1e-9) for i in (1,2,4,5)) and all(abs((gt[i]-probe_grid[i])/probe_grid[d]-round((gt[i]-probe_grid[i])/probe_grid[d]))<1e-5 for i,d in ((0,1),(3,5))):
                    plan_grid=gt;break
        saved['planGrid']=plan_grid;atomic_json(selection_file,saved)
    jobs = chunk_jobs(bounds,plan_grid)
    completed, reused, records, missing = 0, 0, [], []
    chunk_states=[{'id':index,'bounds':bbox,'state':'queued'} for index,bbox in jobs]
    phase='download'; transfer['total']=len(jobs); report(True)
    def download(index,bbox):
        active=False
        def downloading():
            nonlocal active
            active=True
            with report_lock:
                transfer['activeDownloads'] += 1; chunk_states[index]['state']='downloading'
            report(True)
        try:
            result=fetch_one(index,bbox,selection,downloading)
            with report_lock: chunk_states[index]['state']='ready'
            return result
        except NoCoverage as error:
            with report_lock:
                chunk_states[index]['state']='unavailable'; transfer['missingChunks']+=1
                missing.append({'bounds':bbox,'reason':str(error)})
            return None,None,False
        except Exception:
            with report_lock: chunk_states[index]['state']='error'
            raise
        finally:
            if active:
                with report_lock: transfer['activeDownloads'] -= 1
            report(True)
    with ThreadPoolExecutor(max_workers=DOWNLOAD_WORKERS) as pool:
        futures = {pool.submit(download,index,bbox):index for index,bbox in jobs}
        try:
            for future in as_completed(futures):
                meta,target,was_reused = future.result()
                if meta is not None:records.append((futures[future],meta,target))
                completed += 1; reused += int(was_reused)
                with report_lock: transfer.update(completed=completed,reused=reused)
                report(True)
        except Exception:
            for future in futures: future.cancel()
            raise
    records.sort(key=lambda row: row[0])
    assembled_width,assembled_height,_,_ = joined_grid(records,bounds)
    guard(assembled_width*assembled_height*8)
    progress('preparation','Assembling elevation…',completed=0,total=0,activeDownloads=0,downloadedBytes=ledger.downloaded)
    crop = mosaic_chunks(records,directory,bounds)
    source = copy.deepcopy(probe['source'])
    spacing = selection['spacing']
    source.update(nominal_grid_spacing_metres=spacing,
                  official_metadata_url=source.get('survey',{}).get('metadata_url') or source['url'],
                  attribution=source.get('copyright') or ('© State of Queensland' if selection['provider']=='qld' else '© State of New South Wales (Spatial Services)'),
                  description=source.get('survey',{}).get('title') or source.get('description') or 'NSW 5 m elevation',
                  resolution_note=f'Nominal {spacing:g} m source. Checked nearest-neighbour EPSG:3857 service exports joined without resampling; service exports are not the original survey grid. Web Mercator spacing differs from ground metres.')
    if missing:
        source['coverage_note']=f'{len(missing)} source windows had no coverage in the selected survey. Missing terrain remains nodata and cannot be routed across; all requested route points must have valid DEM support.'
    atomic_json(directory/'metadata.json', {'source':source,'crop':crop,
                'download':{'body_bytes':ledger.downloaded,'budget_charged_bytes':ledger.charged,'maximum_bytes':MAX_DOWNLOAD,
                            'unavailable':missing,'chunks':[str(target.relative_to(directory)) for _,_,target in records]}})
    return spacing


def storage_guard(job_dir, studies_dir):
    def limit(name, default, minimum):
        value = os.getenv(name,str(default))
        if not re.fullmatch(r'\d+',value) or int(value) < minimum:
            raise ValueError('Invalid study storage limit: ' + name)
        return int(value)
    min_free = limit('REVIEW_STUDIES_MIN_FREE_BYTES',MIN_FREE,0)
    max_retained = limit('REVIEW_STUDIES_MAX_BYTES',MAX_RETAINED,1)
    root = studies_dir or job_dir
    lock = threading.Lock()
    estimated_used = None
    checked_at = 0
    def retained_bytes():
        used = 0; seen = set(); pending = [root]
        while pending:
            directory = pending.pop()
            try:
                with os.scandir(directory) as entries:
                    for entry in entries:
                        try:
                            if entry.is_symlink():
                                raise ValueError('Study storage contains an unexpected link')
                            if entry.is_dir(follow_symlinks=False):
                                pending.append(entry.path)
                            elif entry.is_file(follow_symlinks=False):
                                info = entry.stat(follow_symlinks=False)
                                identity = (info.st_dev,info.st_ino)
                                if identity not in seen:
                                    seen.add(identity); used += info.st_size
                        except FileNotFoundError:
                            pass  # Another chunk was atomically published.
            except FileNotFoundError:
                pass
        return used
    def guard(extra=0):
        nonlocal estimated_used, checked_at
        with lock:
            if shutil.disk_usage(job_dir).free-extra < min_free:
                raise ValueError(f'Terrain preparation needs at least {min_free/1024**3:g} GiB free on the study disk')
            # Charge every requested allowance between scans, even if earlier
            # work wrote less or nothing. This conservatively bounds our own
            # writes without rescanning every retained study for every tile.
            # Full checks, elapsed intervals and a possible limit hit always
            # refresh the real size; an estimate alone never rejects work.
            if (estimated_used is None or extra==0 or time.monotonic()-checked_at>=5 or
                    estimated_used+extra>max_retained):
                estimated_used = retained_bytes(); checked_at = time.monotonic()
            if estimated_used+extra > max_retained:
                raise ValueError('The retained study-data limit has been reached')
            estimated_used += extra
    return guard


def finish_display(result, output, progress):
    if result.get('display') and any(result['display'].get(kind, {}).get('state') != 'ready' for kind in ('contours', 'hillshade')):
        # Publication contains checked DEM/water now. The server registers it
        # while these independent display products are still being built.
        progress('display', 'Routing ready · preparing display layers in the background', routingReady=True)
        def update(kind, value):
            atomic_json(output/'case.json', value)
            progress('display', 'Routing ready · preparing display layers in the background', routingReady=True, display=value['display'])
        route_display.build(result, output/result['id'], update)
        atomic_json(output/'case.json', result)
    progress('ready', 'Routing ready', routingReady=True, display=result.get('display', {}))
    return result


def _prepare(job_dir, base_pack, studies_dir=None, fetcher_dir=None):
    request_bytes=(job_dir/'request.json').read_bytes()
    request = validate_request(json.loads(request_bytes))
    request_file_sha=hashlib.sha256(request_bytes).hexdigest()
    counters = {}
    progress_lock = threading.RLock()
    last_phase = None
    def progress(phase,message,**extra):
        nonlocal last_phase
        with progress_lock:
            if phase!=last_phase:
                counters.clear(); last_phase=phase
            counters.update(extra)
            atomic_json(job_dir/'progress.json', {'state':'ready' if phase=='ready' else 'running','phase':phase,'message':message,**counters})
            if extra.get('activeDownloads',0)==0 or phase not in ('download','water'):
                print(message,flush=True)
    guard = storage_guard(job_dir,studies_dir)
    guard()
    progress('planning','Reading study and checking downloaded terrain…')
    coverage = request.get('mode')=='coverage'
    refresh_sources = request.get('refreshSources') is True
    pinned_water = None
    if coverage:
        original,original_dir,spec,full,points = coverage_inputs(request,job_dir,base_pack,studies_dir)
        if refresh_sources:
            if spec['bounds']!=original['bounds']:
                raise ValueError('Refreshing basemap tiles does not change the prepared extent')
            if water_tools.checked_unavailable_water(original):
                raise ValueError('No mapped-water source is configured for this study')
        elif dem_canada.supports(spec['bounds']):
            # Only the retained raw inputs proven by this active study may
            # bypass the general vector refresh clock.
            owner_cache=(original_dir.parent.parent/'water'
                if studies_dir and original_dir.is_relative_to(studies_dir.resolve())
                and original_dir.parent.name=='output' else None)
            pinned_water=water_tools.study_pinned_water(original,owner_cache)
    else:
        full = read_gpx(job_dir/'original.gpx') if request['kind']=='recording' else None
        spec = study_spec(request,full)
        if full:
            spec['sourceSha256'] = terrain.sha(job_dir/'original.gpx')
            recording_tools.validate_recording_case(spec,full)
        else:
            terrain.validate_case(spec)
        points = full['points'] if full else [spec['endpoints']['start'], *request.get('waypoints',[]), spec['endpoints']['end']]
    spec['demSource']=request.get('demSource','auto')
    identity = fingerprint({'request':request,'gpxSha256':spec.get('sourceSha256')})
    output = job_dir/'output'
    if output.exists():
        # Recover a process interrupted just after atomic publication. Never
        # overwrite existing output or accept one for changed GPX/coordinates.
        result = json.loads((output/'case.json').read_text())
        if result.get('studyRequestSha256') != identity or result.get('id') != spec['id']:
            raise ValueError('This study already has output for different inputs')
        for name,proof in result['files'].items():
            if Path(name).name != name:
                raise ValueError('Invalid prepared asset name')
            verify_asset(output/spec['id'],name,proof)
        if not water_tools.checked_unavailable_water(result) and (not result.get('water') or not contains(result['water'].get('coverageBounds',[]),result['bounds'])):
            raise ValueError('Completed preparation is missing checked water coverage')
        if (dem_canada.supports(result['bounds']) and
                not water_tools.checked_canadian_water(result['water'],result['bounds'])):
            raise ValueError('This completed Canadian study lacks verified water coverage. Create a new study to reuse its terrain and refresh mapped water.')
        result['studyInputFiles']={'request':request_file_sha,**({'gpx':spec['sourceSha256']} if full and not coverage else {})}
        atomic_json(output/'case.json',result)
        return finish_display(result,output,progress)
    stage = job_dir/'preparing'
    if stage.exists():
        if stage.is_symlink():
            raise ValueError('Unexpected preparation-directory link')
        shutil.rmtree(stage)
    stage.mkdir()
    donors = [] if refresh_sources else existing_cases(base_pack,studies_dir)
    if coverage:
        donors.insert(0,(original,original_dir))
    resolved_source=selected_dem_source(spec,fetcher_dir)
    # Under Auto retain an available regional donor before the global fallback.
    if spec['demSource']=='auto':donors.sort(key=lambda donor:donor[0].get('source',{}).get('id')=='mapterhorn')
    for case,directory in donors:
        donor_source=case.get('source',{}).get('id')
        mapterhorn=donor_source=='mapterhorn'
        if not refresh_sources and ((spec['demSource']=='mapterhorn' and not mapterhorn) or
                                    (spec['demSource']=='nsw-5m' and donor_source!='nsw-5m') or
                                    spec['demSource']=='nsw-lidar' or
                                    donor_source=='nsw-lidar' or
                                    (mapterhorn and resolved_source!='mapterhorn')):
            continue
        if contains(case['bounds'],spec['bounds']):
            try:
                if not supported_points(case,directory,points):
                    continue
                for name in (*[name for name in ('hillshade.png','contours.mbtiles') if name in case['files']],
                             *(['water.geojson'] if case.get('water') else []),*(['glaciers.geojson'] if case.get('glaciers') else [])):
                    verify_asset(directory,name,case['files'][name])
                if any(name not in case['files'] for name in ('hillshade.png','contours.mbtiles')) and not (directory/'display-dem.tif').is_file():
                    raise ValueError('Prepared display source is unavailable')
            except (KeyError,ValueError,OSError) as error:
                progress('planning','Skipping unusable prepared terrain: '+str(error))
                continue
            progress('preparation',f'Reusing downloaded {case["source"]["nativeSpacingMetres"]:g} m terrain…',downloadedBytes=0)
            result = reuse_terrain(case,directory,spec,stage) if coverage else reuse_case(case,directory,spec,full,stage)
            break
    else:
        if refresh_sources:
            raise ValueError('The existing numeric terrain could not be verified; mapped water was not refreshed')
        target = job_dir/'terrain'; target.mkdir(exist_ok=True)
        reusable=[original_dir.parent.parent/'terrain'] if coverage and original_dir.parent.name=='output' else []
        spacing = fetch_region(spec,target,fetcher_dir,progress,guard,points,reuse_dirs=reusable,
            **({'pinned_water':pinned_water} if pinned_water else {}))
        spec['contourIntervalMetres'] = 1 if spacing <= 1 else 2 if spec['demSource']=='nsw-lidar' else 5 if spacing <= 5 else 20
        progress('preparation','Preparing the numeric routing grid…')
        if coverage:
            result = terrain.prepare_terrain(spec,target,stage,enumerate(points),defer_display=True)
        elif not full and request.get('waypoints'):
            required=[('Start',points[0]),*((f'Waypoint {i}',p) for i,p in enumerate(points[1:-1],1)),('End',points[-1])]
            result={**terrain.prepare_terrain(spec,target,stage,required,defer_display=True),'kind':'endpoints','endpoints':spec['endpoints']}
        else:
            result = recording_tools.prepare_recording(spec,target,stage,full,defer_display=True) if full else terrain.prepare_endpoint(spec,target,stage,defer_display=True)
    if coverage:
        result = preserve_recording(original,original_dir,result,stage)
        result['kind'] = request['kind']
    else:
        result['userStudy'] = True
        if request.get('waypoints'):
            result['initialWaypoints'] = copy.deepcopy(request['waypoints'])
    result.update(planningBounds=spec['bounds'],marginMetres=request.get('marginMetres',500),studyRequestSha256=identity,
                  studyInputFiles={'request':request_file_sha,**({'gpx':spec['sourceSha256']} if full and not coverage else {})})
    if refresh_sources:
        result['planningBounds']=copy.deepcopy(original.get('planningBounds',original['bounds']))
        if 'marginMetres' in original:result['marginMetres']=original['marginMetres']
    if spec['demSource']!='auto' or result.get('source',{}).get('id')=='mapterhorn':result['demSource']=spec['demSource']
    else:result.pop('demSource',None)
    if 'requestedBounds' in request:
        if request['requestedBounds'] is None:result.pop('requestedBounds',None)
        else:result['requestedBounds']=request['requestedBounds']
    elif not coverage and request.get('bounds') is not None:
        result['requestedBounds']=request['bounds']
    if full and not coverage:
        result['recorded']['gapPolicy'] = 'Explicit GPX segment boundaries only; point spacing does not imply a missing recording.'
    result = water_tools.ensure_water(result,stage/spec['id'],job_dir/'water',progress,guard,
        **({'refresh':True} if refresh_sources else {'pinned':pinned_water} if pinned_water else {}))
    result = water_tools.ensure_glaciers(result,stage/spec['id'],job_dir/'water',progress,guard,
        **({'refresh':True} if refresh_sources else {}))
    terrain.write_json(stage/'case.json',result)
    guard()
    stage.rename(output)
    return finish_display(result,output,progress)


def prepare(job_dir, base_pack, studies_dir=None, fetcher_dir=None):
    try:
        return _prepare(job_dir,base_pack,studies_dir,fetcher_dir)
    except Exception as error:
        try:
            previous=json.loads((job_dir/'progress.json').read_text())
        except (OSError,ValueError):
            previous={'phase':'error'}
        atomic_json(job_dir/'progress.json',{**previous,'state':'error','message':str(error),'activeDownloads':0})
        raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--job-dir',type=Path,required=True)
    parser.add_argument('--base-pack',type=Path)
    parser.add_argument('--describe',action='store_true')
    parser.add_argument('--studies-dir',type=Path)
    parser.add_argument('--fetcher-dir',type=Path)
    args = parser.parse_args()
    try:
        if args.describe:
            print(json.dumps(describe_request(args.job_dir),allow_nan=False))
        else:
            if args.base_pack is None:parser.error('--base-pack is required for preparation')
            prepare(args.job_dir,args.base_pack,args.studies_dir,args.fetcher_dir)
    except Exception as error:
        print(str(error),file=sys.stderr,flush=True)
        raise SystemExit(1)
