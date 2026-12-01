#!/usr/bin/env python3
"""Prepare retained, transparent hillshade from bounded local numeric DEMs.

No network access. Input JSON: provider, attribution, sources (file, sha256,
verticalUnits='metres', provenance JSON filename). Paths are relative to input.
A publication replaces that provider's coverage; include every desired source.
"""
import argparse
import contextlib
import fcntl
import hashlib
import html
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import zlib
import struct

from osgeo import gdal, osr
import numpy as np

gdal.UseExceptions()
gdal.SetCacheMax(64 * 1024**2)
os.environ['GDAL_NUM_THREADS'] = '1'
R = 6378137
HALF = math.pi * R
TILE = 256
HALO = 2
RECIPE = 'multidirectional-alpha-v1'


def sha(file):
    h = hashlib.sha256()
    with Path(file).open('rb') as stream:
        for block in iter(lambda: stream.read(1024**2), b''):
            h.update(block)
    return h.hexdigest()


def atomic_json(file, value):
    temporary = file.with_suffix('.json.tmp')
    with temporary.open('w') as stream:
        json.dump(value, stream, sort_keys=True, indent=2)
        stream.write('\n'); stream.flush(); os.fsync(stream.fileno())
    os.replace(temporary, file)


def space(root, floor, needed=0):
    if shutil.disk_usage(root).free < floor + needed:
        raise RuntimeError('Free-space floor reached; previous publication and source data retained')


def png(rgba):
    h, w, _ = rgba.shape
    def chunk(tag, data):
        return struct.pack('!I', len(data)) + tag + data + struct.pack('!I', zlib.crc32(tag + data))
    scanlines = b''.join(b'\0' + row.tobytes() for row in rgba)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!2I5B', w, h, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(scanlines, 6)) + chunk(b'IEND', b''))


def lonlat(x, y):
    return [math.degrees(x / R), math.degrees(math.atan(math.sinh(y / R)))]


def tile_range(bounds, zoom):
    left, bottom, right, top = bounds
    step = 2 * HALF / 2**zoom
    return (max(0, math.floor((left + HALF) / step)), min(2**zoom - 1, math.ceil((right + HALF) / step) - 1),
            max(0, math.floor((HALF - top) / step)), min(2**zoom - 1, math.ceil((HALF - bottom) / step) - 1))


def shade_tile(dem, z, x, y, zfactor):
    step = 2 * HALF / 2**z
    cell = step / TILE
    left, top = -HALF + x * step, HALF - y * step
    # All tiles sample one global pixel grid with a derivative + resampling halo.
    # Shading happens AFTER resampling elevation at each zoom (no blurry baked
    # low-zoom imagery). No edge interpolation or invented sea-level samples.
    warped = gdal.Warp('', dem, format='MEM', dstSRS='EPSG:3857',
                       outputBounds=[left-HALO*cell, top-step-HALO*cell, left+step+HALO*cell, top+HALO*cell],
                       width=TILE+2*HALO, height=TILE+2*HALO, resampleAlg='bilinear',
                       outputType=gdal.GDT_Float32, dstNodata=float('nan'), multithread=False)
    values = warped.ReadAsArray()
    # Require neighbours to be real data. GDAL's default hillshade nodata rule
    # then leaves a transparent ring around holes/coverage boundaries.
    valid = np.isfinite(values)
    complete = valid.copy()
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            complete &= np.roll(np.roll(valid, dy, axis=0), dx, axis=1)
    hill = gdal.DEMProcessing('', warped, 'hillshade', format='MEM', scale=1,
                              zFactor=zfactor, multiDirectional=True, computeEdges=False).ReadAsArray()
    alpha = np.where(complete & (hill > 0), np.clip((181.0 - hill) * 0.55, 0, 90), 0).astype('uint8')
    rgba = np.zeros((TILE, TILE, 4), dtype='uint8')
    rgba[:, :, 3] = alpha[HALO:-HALO, HALO:-HALO]
    return rgba


def inspect(file, source):
    dem = gdal.Open(str(file), gdal.GA_ReadOnly)
    if not dem or dem.RasterCount != 1:
        raise ValueError('Expected a single-band numeric DEM')
    crs = osr.SpatialReference(wkt=dem.GetProjection())
    crs.AutoIdentifyEPSG()
    gt = dem.GetGeoTransform()
    band = dem.GetRasterBand(1)
    if crs.GetAuthorityCode(None) != '3857' or gt[1] <= 0 or gt[5] >= 0 or gt[2] != 0 or gt[4] != 0:
        raise ValueError('Expected an unrotated EPSG:3857 DEM; explicitly reproject other CRSs first')
    if source.get('verticalUnits') != 'metres' or band.GetUnitType().lower() not in ('', 'm', 'metre', 'metres', 'meter', 'meters'):
        raise ValueError('Elevation must be explicitly verified as metres')
    if band.GetScale() not in (None, 1) or band.GetOffset() not in (None, 0) or band.DataType not in (gdal.GDT_Int16, gdal.GDT_Int32, gdal.GDT_Float32, gdal.GDT_Float64):
        raise ValueError('Expected unscaled numeric elevations, not encoded or rendered imagery')
    width, height = dem.RasterXSize, dem.RasterYSize
    bounds = [gt[0], gt[3]+gt[5]*height, gt[0]+gt[1]*width, gt[3]]
    if not all(math.isfinite(v) and abs(v) <= HALF for v in bounds):
        raise ValueError('DEM outside Web Mercator world')
    return dem, bounds, width*height


def prepare(args):
    spec = json.loads(args.input.read_text())
    provider = spec.get('provider')
    attribution = spec.get('attribution')
    sources = spec.get('sources')
    if provider not in ('qld', 'nsw') or not isinstance(attribution, str) or not attribution.strip() or len(attribution) > 2000:
        raise ValueError('Input needs qld/nsw provider and source attribution/licence')
    if not isinstance(sources, list) or not 1 <= len(sources) <= 32:
        raise ValueError('Supply 1–32 bounded DEM sources in publication order')
    root = args.data_dir.resolve() / provider
    root.mkdir(parents=True, exist_ok=True)
    for name in ('sources', 'published'):
        (root / name).mkdir(exist_ok=True)
    # One publisher, bounded resources, complete outputs before atomic switch.
    with (root / 'prepare.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with tempfile.TemporaryDirectory(prefix='.preparing-', dir=root) as temporary, contextlib.ExitStack() as cleanup:
            tmp = Path(temporary)
            records, normalized, bounds_list, pixels = [], [], [], 0
            for index, source in enumerate(sources):
                file = (args.input.parent / source['file']).resolve()
                checksum = sha(file)
                if source.get('sha256') != checksum:
                    raise ValueError('DEM checksum does not match input provenance')
                provenance_path = (args.input.parent / source['provenance']).resolve()
                if provenance_path.stat().st_size > 1024**2:
                    raise ValueError('Provenance exceeds 1 MiB')
                provenance = json.loads(provenance_path.read_text())
                if provenance.get('crop', {}).get('sha256', checksum) != checksum:
                    raise ValueError('DEM checksum does not match recorded crop')
                dem, bounds, count = inspect(file, source)
                pixels += count
                if pixels > args.max_pixels:
                    raise ValueError('DEM pixel budget exceeded')
                space(root, args.min_free_bytes, file.stat().st_size + count*12)
                retained = root / 'sources' / checksum
                retained.mkdir(exist_ok=True)
                if not (retained / 'elevation.tif').exists():
                    shutil.copyfile(file, retained / 'elevation.tif.tmp')
                    os.replace(retained / 'elevation.tif.tmp', retained / 'elevation.tif')
                elif sha(retained / 'elevation.tif') != checksum:
                    raise ValueError('Retained source checksum mismatch; original preserved')
                provenance_hash = hashlib.sha256(json.dumps(provenance, sort_keys=True).encode()).hexdigest()
                record_file = retained / f'{provenance_hash}.json'
                if not record_file.exists(): atomic_json(record_file, provenance)
                clean_file = tmp / f'{index}.tif'
                clean = gdal.GetDriverByName('GTiff').Create(str(clean_file), dem.RasterXSize, dem.RasterYSize, 1,
                    gdal.GDT_Float32, options=['TILED=YES', 'COMPRESS=DEFLATE'])
                clean.SetProjection(dem.GetProjection()); clean.SetGeoTransform(dem.GetGeoTransform())
                target = clean.GetRasterBand(1); target.SetNoDataValue(float('nan')); target.SetUnitType('m')
                band = dem.GetRasterBand(1); nd = band.GetNoDataValue()
                valid_pixels = 0
                for y in range(0, dem.RasterYSize, 256):
                    rows = min(256, dem.RasterYSize-y)
                    for x in range(0, dem.RasterXSize, 512):
                        columns = min(512, dem.RasterXSize-x)
                        values = band.ReadAsArray(x, y, columns, rows).astype('float32')
                        valid = np.isfinite(values) & (band.GetMaskBand().ReadAsArray(x, y, columns, rows) > 0)
                        if nd is not None: valid &= values != nd
                        valid_pixels += int(np.count_nonzero(valid))
                        values[~valid] = np.nan
                        target.WriteArray(values, x, y)
                clean.FlushCache(); target = clean = band = dem = None
                if not valid_pixels: raise ValueError('DEM has no valid elevation samples')
                normalized.append(str(clean_file)); bounds_list.append(bounds)
                records.append({'sha256': checksum, 'provenance': f'sources/{checksum}/{provenance_hash}.json', 'verticalUnits': 'metres'})
            bounds = [min(b[0] for b in bounds_list), min(b[1] for b in bounds_list), max(b[2] for b in bounds_list), max(b[3] for b in bounds_list)]
            west, south = lonlat(*bounds[:2]); east, north = lonlat(*bounds[2:])
            if north-south > 2 or east-west > 2:
                raise ValueError('Bounded preparation requires at most 2 degrees in each direction')
            candidates = set()
            for z in range(args.min_zoom, args.max_zoom+1):
                for b in bounds_list:
                    x0, x1, y0, y1 = tile_range(b, z)
                    if (x1-x0+1)*(y1-y0+1) > args.max_tiles:
                        raise ValueError('Tile budget exceeded')
                    candidates.update((z, x, y) for x in range(x0, x1+1) for y in range(y0, y1+1))
                    if len(candidates) > args.max_tiles: raise ValueError('Tile budget exceeded')
            space(root, args.min_free_bytes, len(candidates)*TILE*TILE*4)
            mosaic = gdal.BuildVRT(str(tmp / 'mosaic.vrt'), normalized, resolution='highest', srcNodata='nan', VRTNodata='nan')
            mosaic.FlushCache()
            # Explicitly compensate projected metres versus ground metres.
            zfactor = 1 / math.cos(math.radians((south+north)/2))
            output = tmp / 'relief.mbtiles'
            db = sqlite3.connect(output)
            cleanup.callback(db.close)
            db.executescript('CREATE TABLE metadata (name TEXT PRIMARY KEY, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB, tile_sha256 TEXT, PRIMARY KEY(zoom_level,tile_column,tile_row));')
            metadata = {'format': 'png', 'qtopo_relief': '1', 'type': 'overlay', 'version': '1', 'name': 'QTopo relief',
                        'minzoom': str(args.min_zoom), 'maxzoom': str(args.max_zoom), 'bounds': ','.join(map(str, [west, south, east, north])),
                        'attribution': html.escape(attribution),
                        'qtopo_recipe': json.dumps({'recipe': RECIPE, 'sources': records, 'zfactor': zfactor, 'gdal': gdal.VersionInfo()}, sort_keys=True)}
            db.executemany('INSERT INTO metadata VALUES (?, ?)', metadata.items())
            written = 0
            for index, (z, x, y) in enumerate(sorted(candidates)):
                if index % 32 == 0:
                    space(root, args.min_free_bytes, 8*1024**2)
                    print(f'Preparing relief {index}/{len(candidates)}', flush=True)
                rgba = shade_tile(mosaic, z, x, y, zfactor)
                if not np.any(rgba[:, :, 3]): continue
                data = png(rgba)
                db.execute('INSERT INTO tiles VALUES (?, ?, ?, ?, ?)', (z, x, 2**z-1-y, data, hashlib.sha256(data).hexdigest()))
                written += 1
            db.commit()
            if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok': raise ValueError('Relief database failed validation')
            db.close(); mosaic = None
            revision = sha(output)
            manifest = {'format': 1, 'provider': provider, 'revision': revision, 'file': f'published/{revision}.mbtiles',
                        'bounds': [west, south, east, north], 'minzoom': args.min_zoom, 'maxzoom': args.max_zoom,
                        'attribution': metadata['attribution'], 'tiles': written, 'sources': records,
                        'processing': {'recipe': RECIPE, 'gdal': gdal.VersionInfo('--version'), 'zfactor': zfactor,
                                       'crs': 'EPSG:3857', 'haloPixels': HALO, 'nodata': 'transparent'}}
            # Keep earlier publications for in-flight renders and rollback.
            final = root / manifest['file']
            if not final.exists():
                with output.open('rb') as stream: os.fsync(stream.fileno())
                os.replace(output, final)
            elif sha(final) != revision:
                raise ValueError('Existing immutable publication is damaged; original preserved')
            atomic_json(root / 'published' / f'{revision}.json', manifest)
            atomic_json(root / 'current.json', manifest)
            print(f'Ready: {written} tiles, {revision}', flush=True)
            return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', type=Path, required=True)
    parser.add_argument('--data-dir', type=Path, default=Path(os.environ.get('RELIEF_DIR', str(Path(os.environ.get('DATA_DIR', '/data')) / 'relief'))))
    parser.add_argument('--min-zoom', type=int, default=10)
    parser.add_argument('--max-zoom', type=int, default=17)
    parser.add_argument('--max-pixels', type=int, default=50_000_000)
    parser.add_argument('--max-tiles', type=int, default=20_000)
    parser.add_argument('--min-free-bytes', type=int, default=int(float(os.environ.get('CACHE_MIN_FREE_GIB', '5'))*1024**3))
    args = parser.parse_args()
    if not 0 <= args.min_zoom <= args.max_zoom <= 18 or args.max_pixels < 1 or args.max_tiles < 1 or args.min_free_bytes < 0:
        parser.error('Invalid zoom, pixel, tile or free-space budget')
    with contextlib.suppress(OSError): os.nice(10)
    prepare(args)


if __name__ == '__main__': main()
