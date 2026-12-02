"""Build optional study display layers using bounded parallel GDAL workers.

Numeric routing data is published first. Stripes share local edge samples only;
no terrain is downloaded here. Contours are clipped to disjoint stripe extents.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import threading
import zlib


def worker_count(environment=None):
    environment = os.environ if environment is None else environment
    try:
        count = int(environment.get('ROUTING_DISPLAY_WORKERS', '8'))
    except (TypeError, ValueError):
        raise ValueError('ROUTING_DISPLAY_WORKERS must be an integer from 2 to 32')
    if not 2 <= count <= 32:
        raise ValueError('ROUTING_DISPLAY_WORKERS must be an integer from 2 to 32')
    return count


def run(*args):
    return subprocess.run(list(map(str, args)), check=True, capture_output=True, text=True,
                          env={**os.environ, 'GDAL_CACHEMAX': '64', 'GDAL_NUM_THREADS': '1'}).stdout


def partitions(height, workers):
    count = min(workers, max(1, (height - 1) // 128))
    return [(i * (height - 1) // count, (i + 1) * (height - 1) // count) for i in range(count)]


def proof(file):
    digest = hashlib.sha256()
    with file.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return {'bytes': file.stat().st_size, 'sha256': digest.hexdigest()}


def write_shadow_png(raw, target, width, height):
    """Streaming RGBA: black shadows, transparent white/nodata. Bounded RAM."""
    def chunk(stream, kind, data):
        stream.write(struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data)))
    palette = [bytes((0, 0, 0, 0 if value == 0 else 255 - value)) for value in range(256)]
    with raw.open('rb') as source, target.open('wb') as output:
        output.write(b'\x89PNG\r\n\x1a\n')
        chunk(output, b'IHDR', struct.pack('!2I5B', width, height, 8, 6, 0, 0, 0))
        compressor = zlib.compressobj(4)
        for _ in range(height):
            row = source.read(width)
            if len(row) != width:
                raise ValueError('Incomplete hillshade raster')
            data = compressor.compress(b'\0' + b''.join(palette[value] for value in row))
            if data:
                chunk(output, b'IDAT', data)
        chunk(output, b'IDAT', compressor.flush())
        chunk(output, b'IEND', b'')


def build(case, directory, on_update=lambda *args: None):
    """Publish each independent product atomically; failures leave routing ready."""
    workers = worker_count()
    contour_workers = max(1, workers * 3 // 4)
    shade_workers = workers - contour_workers
    grid = case['grid']; width, height = grid['width'], grid['height']; gt = grid['transform']
    dem = directory / 'display-dem.tif'
    if dem.is_symlink() or not dem.is_file():
        raise ValueError('Retained display DEM is unavailable; retry terrain preparation')
    if case.get('display',{}).get('source') and proof(dem)!=case['display']['source']:
        raise ValueError('Retained display DEM checksum mismatch')
    info=json.loads(run('gdalinfo','-json',dem))
    if info.get('size')!=[width,height] or info.get('geoTransform')!=gt:
        raise ValueError('Retained display DEM differs from the routing grid')
    lock = threading.Lock()
    def update(kind, **value):
        with lock:
            case.setdefault('display', {})[kind] = {**case['display'].get(kind, {}), **value}
            on_update(kind, case)
    def contours(tmp):
        rows = partitions(height, contour_workers)
        update('contours', state='building', completed=0, total=len(rows), workers=len(rows), stage='Tracing contours')
        def stripe(index, start, end):
            crop = tmp / f'contour-{index}.vrt'; gpkg = tmp / f'contour-{index}.gpkg'; out = tmp / f'contour-{index}.jsonl'
            run('gdal_translate', '-q', '-of', 'VRT', '-srcwin', 0, start, width, end-start+1, dem, crop)
            run('gdal_contour', '-q', '-i', case['contourIntervalMetres'], '-a', 'elevation', crop, gpkg)
            top = gt[3] if start == 0 else gt[3] + gt[5] * (start + .5)
            bottom = gt[3] + gt[5] * (height if end == height-1 else end + .5)
            run('ogr2ogr', '-f', 'GeoJSONSeq', '-clipsrc', gt[0], bottom, gt[0]+gt[1]*width, top,
                '-t_srs', 'EPSG:4326', '-lco', 'RS=NO', '-lco', 'COORDINATE_PRECISION=7', out, gpkg)
            return out
        completed = []
        with ThreadPoolExecutor(max_workers=contour_workers) as pool:
            futures = [pool.submit(stripe, i, *row) for i, row in enumerate(rows)]
            for future in as_completed(futures):
                completed.append(future.result())
                update('contours', completed=len(completed))
        source = tmp / 'contours.ndjson'
        with source.open('w') as output:
            for file in sorted(completed):
                with file.open() as lines:
                    for line in lines:
                        feature = json.loads(line); elevation = feature['properties']['elevation']
                        feature['properties'] = {'elevation': elevation}
                        feature['tippecanoe'] = {'minzoom': next(level['minZoom'] for level in case['contourLevels'] if math.isclose(elevation % level['intervalMetres'], 0, abs_tol=1e-6))}
                        output.write(json.dumps(feature, separators=(',', ':'))+'\n')
        update('contours', workers=contour_workers, stage='Tiling contours')
        target = tmp / 'contours.mbtiles'
        subprocess.run(['tippecanoe', '-q', '-t', str(tmp), '-o', str(target), '-l', 'contours', '-Z', str(case['contourMinZoom']), '-z', str(case['contourMaxZoom']),
                        '--no-feature-limit', '--no-tile-size-limit', '--simplify-only-low-zooms', str(source)],
                       env={**os.environ, 'TIPPECANOE_MAX_THREADS': str(contour_workers)}, check=True, capture_output=True)
        os.replace(target, directory / target.name)
        with lock:
            case['files'][target.name] = proof(directory / target.name)
        update('contours', state='ready', workers=0, stage='Ready')
    def shade(tmp):
        rows = partitions(height, shade_workers)
        update('hillshade', state='building', completed=0, total=len(rows), workers=len(rows), stage='Shading terrain')
        scale = 1 / math.cos(math.radians((case['bounds'][1] + case['bounds'][3]) / 2))
        def stripe(index, start, boundary):
            end = boundary if boundary < height-1 else height
            top, bottom = max(0, start-1), min(height, end+1)
            crop = tmp / f'shade-{index}.vrt'; shaded = tmp / f'shaded-{index}.tif'; core = tmp / f'core-{index}.tif'
            run('gdal_translate', '-q', '-of', 'VRT', '-srcwin', 0, top, width, bottom-top, dem, crop)
            run('gdaldem', 'hillshade', crop, shaded, '-q', '-compute_edges', '-multidirectional', '-s', 1, '-z', scale)
            run('gdal_translate', '-q', '-srcwin', 0, start-top, width, end-start, shaded, core)
            return core
        completed = []
        with ThreadPoolExecutor(max_workers=shade_workers) as pool:
            for future in as_completed([pool.submit(stripe, i, *row) for i, row in enumerate(rows)]):
                completed.append(future.result()); update('hillshade', completed=len(completed))
        joined = tmp / 'shade.vrt'; raw = tmp / 'shade.bin'; png = tmp / 'hillshade.png'
        run('gdalbuildvrt', '-q', joined, *sorted(completed))
        run('gdal_translate', '-q', '-of', 'ENVI', '-ot', 'Byte', joined, raw)
        update('hillshade', workers=1, stage='Encoding transparent shadows')
        write_shadow_png(raw, png, width, height)
        os.replace(png, directory / png.name)
        with lock:
            case['files'][png.name] = proof(directory / png.name)
        update('hillshade', state='ready', workers=0, stage='Ready')
    case.setdefault('display',{})['workerLimit'] = workers
    with tempfile.TemporaryDirectory(prefix='study-display-', dir=directory) as folder, ThreadPoolExecutor(max_workers=2) as pool:
        tmp = Path(folder)
        tasks = {pool.submit(fn, tmp): kind for kind, fn in [('contours', contours), ('hillshade', shade)] if case['display'].get(kind, {}).get('state') != 'ready'}
        for future in as_completed(tasks):
            try:
                future.result()
            except Exception as error:
                update(tasks[future], state='error', workers=0, stage='Display preparation failed',
                       message=str(error).replace(str(directory), '[study data]')[-600:])
    if all(case['display'].get(kind, {}).get('state') == 'ready' for kind in ('contours', 'hillshade')):
        dem.unlink(missing_ok=True)
    return case
