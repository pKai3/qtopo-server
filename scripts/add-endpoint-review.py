#!/usr/bin/env python3
"""Append a coordinate-only case to a private terrain review pack.

Uses a previously downloaded, checksummed numeric DEM and explicit provenance.
Never downloads, fabricates a recording, modifies inputs or overwrites a pack.
"""
import argparse
import array
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

LIMITS = json.loads((Path(__file__).resolve().parents[1] / 'tools/route-review/limits.json').read_text())
MAX_CELLS = LIMITS['maxCells']


def run(*args):
    return subprocess.run(list(map(str, args)), check=True, capture_output=True, text=True).stdout


def sha(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n')


def validate_dem_texture(values, width, height, nodata=-9999, source_statistics=None):
    """Reject repeated extreme-value placeholders before expensive contouring.

    Some image services return valid Float32 TIFFs containing a two-colour
    checkerboard scaled to the survey statistics. Sampling is bounded to 81
    windows of at most 64 by 64 values; this is a guard, not complete DEM QA.
    A flat, continuous slope, single cliff, or nodata boundary is not a repeat.
    """
    if len(values) != width * height or width < 1 or height < 1:
        raise ValueError('Invalid numeric grid dimensions')
    known = (isinstance(source_statistics, (list, tuple)) and len(source_statistics) >= 2
             and all(isinstance(v, (int, float)) and math.isfinite(v) for v in source_statistics[:2])
             and source_statistics[1] > source_statistics[0])
    side_x, side_y = min(width, 256), min(height, 256)
    starts = lambda length, side: sorted({round((length-side)*i/8) for i in range(9)})
    # An odd stride cannot alias a one-pixel checkerboard into one flat value.
    stride = lambda side: math.ceil(side/64) | 1
    for top in starts(height, side_y):
        for left in starts(width, side_x):
            xs = range(left, left+side_x, stride(side_x))
            ys = range(top, top+side_y, stride(side_y))
            rows = [[values[y*width+x] for x in xs] for y in ys]
            valid = [v for row in rows for v in row if math.isfinite(v) and v != nodata]
            if len(valid) < 64:
                continue
            low, high = source_statistics[:2] if known else (min(valid), max(valid))
            span = high-low
            if span < (1 if known else 100):
                continue
            tolerance = max(1e-4, span*1e-6)
            classify = lambda v: (-2 if not math.isfinite(v) or v == nodata else
                                  0 if abs(v-low) <= tolerance else 1 if abs(v-high) <= tolerance else -1)
            labels = [[classify(v) for v in row] for row in rows]
            lows = sum(row.count(0) for row in labels)
            highs = sum(row.count(1) for row in labels)
            if min(lows, highs) < len(valid)*.2 or lows+highs < len(valid)*.75:
                continue
            repeated, eligible = 0, 0
            for line in [*labels, *zip(*labels)]:
                # Intermediate interpolation values can lie between plateaus,
                # but nodata must break a run rather than join separate areas.
                runs, longest, last = 0, 0, None
                for v in line:
                    if v == -2:
                        runs, last = 0, None
                        continue
                    if v < 0:
                        continue
                    if last is not None and v != last:
                        runs += 1
                        longest = max(longest, runs)
                    last = v
                eligible += 1
                repeated += longest >= 2
            if repeated >= max(4, eligible*.2):
                raise ValueError(f'Suspicious DEM checkerboard: repeated alternating elevation extremes '
                                 f'near pixel ({left}, {top}). Reject or re-export the source; do not contour this grid.')


def validate_terrain_case(value):
    if not isinstance(value, dict) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,79}', value.get('id', '')):
        raise ValueError('Use a simple case id')
    if not isinstance(value.get('title'), str) or not 1 <= len(value['title']) <= 160:
        raise ValueError('Case title is required')
    bounds = value.get('bounds')
    if not isinstance(bounds, list) or len(bounds) != 4 or any(type(v) not in (int, float) or not math.isfinite(v) for v in bounds):
        raise ValueError('Explicit geographic planning bounds are required')
    w, s, e, n = bounds
    if not -180 <= w < e <= 180 or not -85.051129 < s < n < 85.051129:
        raise ValueError('Invalid planning bounds')
    interval = value.get('contourIntervalMetres', 10)
    if type(interval) not in (int, float) or not math.isfinite(interval) or not 1 <= interval <= 100:
        raise ValueError('Invalid contour interval')
    return value


def validate_case(value):
    validate_terrain_case(value)
    for key in ('start', 'end'):
        p = value.get('endpoints', {}).get(key)
        if (not isinstance(p, list) or len(p) != 2 or any(type(v) not in (int, float) or not math.isfinite(v) for v in p)
                or abs(p[0]) > 180 or abs(p[1]) >= 85.051129):
            raise ValueError('Endpoints must be [longitude, latitude]')
    if value['endpoints']['start'] == value['endpoints']['end']:
        raise ValueError('Endpoints must be different')
    w, s, e, n = value['bounds']
    if any(not (w < p[0] < e and s < p[1] < n) for p in value['endpoints'].values()):
        raise ValueError('Both endpoints need terrain margin inside the planning bounds')
    return value


def migration_history(previous, earlier=()):
    ids = [previous['datasetId'], *previous.get('compatibleDatasetIds', [])]
    case_ids = dict(previous.get('previousCaseIds', {}))
    case_ids[previous['datasetId']] = [c['id'] for c in previous['cases']]
    suggestions = dict(previous.get('previousSuggestions', {}))
    for dataset_id, cases in suggestions.items():
        case_ids.setdefault(dataset_id, list(cases))
    current = {c['id']: c for c in previous['cases']}
    for old in earlier:
        if old['datasetId'] not in ids:
            raise ValueError('Earlier pack is not a verified compatible dataset')
        for case in old['cases']:
            now = current.get(case['id'])
            if not now or not case.get('recorded', {}).get('sourceSha256') or case['recorded']['sourceSha256'] != now.get('recorded', {}).get('sourceSha256'):
                raise ValueError('Earlier recording identity does not match the prior pack')
        case_ids[old['datasetId']] = [c['id'] for c in old['cases']]
    suggestions[previous['datasetId']] = {c['id']: c.get('suggestedSegments', []) for c in previous['cases']}
    return ids, case_ids, suggestions


def prepare_terrain(spec, terrain, destination, required_points, *, defer_display=False):
    meta = json.loads((terrain / 'metadata.json').read_text())
    tif = terrain / 'elevation.tif'
    if sha(tif) != meta['crop']['sha256']:
        raise ValueError('Source DEM checksum mismatch')
    info = json.loads(run('gdalinfo', '-json', tif))
    if (info['size'] != meta['crop']['size'] or len(info['bands']) != 1
            or info['bands'][0]['type'] not in ('Float32', 'Float64')
            or not info.get('coordinateSystem', {}).get('wkt')
            or len(info.get('geoTransform', [])) != 6
            or any(not math.isclose(a, b, abs_tol=1e-7) for a, b in zip(info['geoTransform'], meta['crop']['geotransform']))):
        raise ValueError('Source numeric grid does not match its provenance')
    source = meta['source']
    spacing = source.get('nominal_grid_spacing_metres')
    if type(spacing) not in (int, float) or not math.isfinite(spacing) or spacing <= 0:
        raise ValueError('Source must declare its actual nominal grid spacing')
    for key in ('description', 'url', 'official_metadata_url', 'licence', 'attribution'):
        if not isinstance(source.get(key), str) or not source[key].strip():
            raise ValueError(f'Source provenance is missing {key}')
    w, s, e, n = spec['bounds']
    scale = 1 / math.cos(math.radians((s + n) / 2))
    projected_spacing = spacing * scale
    mercator = lambda lon, lat: (6378137 * math.radians(lon), 6378137 * math.asinh(math.tan(math.radians(lat))))
    x1, y1 = mercator(w, s)
    x2, y2 = mercator(e, n)
    estimated = (math.ceil((x2 - x1) / projected_spacing) + 2) * (math.ceil((y2 - y1) / projected_spacing) + 2)
    if estimated > MAX_CELLS:
        raise ValueError(f'Planning bounds exceed the {MAX_CELLS/1e6:g} million review-cell limit; use a smaller area')
    case_dir = destination / spec['id']
    case_dir.mkdir()
    interval = spec.get('contourIntervalMetres', 10)
    levels = ([{'minZoom':12,'intervalMetres':50},{'minZoom':14,'intervalMetres':10},{'minZoom':15,'intervalMetres':interval}]
              if interval <= 2 else [{'minZoom':10,'intervalMetres':interval*5},{'minZoom':12,'intervalMetres':interval}])
    minzoom,maxzoom=levels[0]['minZoom'],18 if interval<=2 else 16
    with tempfile.TemporaryDirectory(prefix='endpoint-terrain-') as tmp:
        tmp = Path(tmp)
        warped = tmp / 'terrain.tif'
        run('gdalwarp', '-q', '-t_srs', 'EPSG:3857', '-te_srs', 'EPSG:4326', '-te', w, s, e, n,
            '-tr', projected_spacing, projected_spacing, '-tap', '-r', 'bilinear', '-ot', 'Float32',
            '-dstnodata', '-9999', '-co', 'COMPRESS=DEFLATE', tif, warped)
        out_info = json.loads(run('gdalinfo', '-json', warped))
        width, height = out_info['size']
        if width * height > MAX_CELLS:
            raise ValueError('Reprojected terrain exceeds the review-cell limit')
        gt = out_info['geoTransform']
        raw = tmp / 'elevation.bin'
        run('gdal_translate', '-q', '-of', 'ENVI', '-ot', 'Float32', warped, raw)
        header = dict(line.split('=', 1) for line in raw.with_suffix('.hdr').read_text().splitlines() if '=' in line)
        header = {k.strip(): v.strip() for k, v in header.items()}
        if int(header['header offset']) != 0 or int(header['data type']) != 4 or int(header['bands']) != 1:
            raise ValueError('Unexpected raw elevation encoding')
        values = array.array('f')
        if raw.stat().st_size != width * height * 4:
            raise ValueError('Invalid numeric review grid size')
        with raw.open('rb') as stream:
            values.fromfile(stream, width * height)
        if (sys.byteorder == 'little') != (int(header['byte order']) == 0):
            values.byteswap()
        if len(values) != width * height or len(values) > MAX_CELLS or any(not math.isfinite(v) for v in values):
            raise ValueError('Invalid numeric review grid')
        valid_count=0
        elevation_range=[math.inf,-math.inf]
        for value in values:
            if value==-9999:continue
            valid_count+=1
            if value<elevation_range[0]:elevation_range[0]=value
            if value>elevation_range[1]:elevation_range[1]=value
        if not valid_count:
            raise ValueError('No usable terrain in the requested area')
        statistics = source.get('service_raster_info', {}).get('statistics') or []
        validate_dem_texture(values, width, height, -9999, statistics[0] if statistics else None)
        for name, p in required_points:
            x, y = mercator(*p[:2])
            col, row = (x-gt[0])/gt[1]-.5, (y-gt[3])/gt[5]-.5
            left, top = math.floor(col), math.floor(row)
            if not (0 <= left < width-1 and 0 <= top < height-1) or any(values[r*width+c] == -9999 for r in [top,top+1] for c in [left,left+1]):
                raise ValueError(f'{name} does not have valid DEM interpolation support')
        if sys.byteorder != 'little':
            values.byteswap()
        with (case_dir / 'elevation.f32').open('wb') as stream:
            values.tofile(stream)
        del values
        if defer_display:
            shutil.copyfile(warped, case_dir / 'display-dem.tif')
        else:
            print(f"{spec['title']}: {width} × {height} review cells, {spacing:g} m source; preparing {interval:g} m contours…", flush=True)
            run('gdal_contour', '-q', '-i', interval, '-a', 'elevation', warped, tmp / 'contours.gpkg')
            run('ogr2ogr', '-f', 'GeoJSONSeq', '-t_srs', 'EPSG:4326', '-lco', 'RS=NO', '-lco', 'COORDINATE_PRECISION=7', tmp / 'contours.geojsonl', tmp / 'contours.gpkg')
            count=0
            with (tmp / 'contours.ndjson').open('w') as stream, (tmp / 'contours.geojsonl').open() as contours:
                for line in contours:
                    contour=json.loads(line)
                    elevation = contour['properties']['elevation']
                    contour['properties'] = {'elevation': elevation}
                    contour['tippecanoe'] = {'minzoom': next(level['minZoom'] for level in levels if elevation % level['intervalMetres'] == 0)}
                    stream.write(json.dumps(contour, separators=(',', ':')) + '\n')
                    count+=1
            print(f"{spec['title']}: tiling {count:,} contour lines with 8 workers (z{minzoom}–{maxzoom})…",flush=True)
            try:
                subprocess.run(['tippecanoe', '-q', '-t', str(tmp), '-o', str(case_dir / 'contours.mbtiles'), '-l', 'contours', '-Z', str(minzoom), '-z', str(maxzoom),
                                '--no-feature-limit', '--no-tile-size-limit', '--simplify-only-low-zooms', str(tmp / 'contours.ndjson')],
                               env=dict(os.environ, TIPPECANOE_MAX_THREADS='8'), check=True, capture_output=True)
            except subprocess.CalledProcessError as error:
                print(error.stderr.decode(errors='replace'), file=sys.stderr, flush=True)
                raise ValueError('Contour tiling failed; downloaded source data is saved for retry') from error
            run('gdaldem', 'hillshade', warped, tmp / 'shade.tif', '-q', '-compute_edges', '-multidirectional', '-s', '1', '-z', scale)
            run('gdal_translate', '-q', '-of', 'PNG', '-ot', 'Byte', '-scale', '0', '255', '125', '255', tmp / 'shade.tif', case_dir / 'hillshade.png')
            for aux in case_dir.glob('*.aux.xml'):
                aux.unlink()
    inverse = lambda x, y: [math.degrees(x / 6378137), math.degrees(math.atan(math.sinh(y / 6378137)))]
    west, south = inverse(gt[0], gt[3] + gt[5] * height)
    east, north = inverse(gt[0] + gt[1] * width, gt[3])
    files = {name: {'bytes': (case_dir / name).stat().st_size, 'sha256': sha(case_dir / name)}
             for name in (['elevation.f32'] if defer_display else ['elevation.f32', 'hillshade.png', 'contours.mbtiles'])}
    return {'id': spec['id'], 'title': spec['title'],
            **({'display': {'contours': {'state': 'queued'}, 'hillshade': {'state': 'queued'}, 'source': {'bytes': (case_dir/'display-dem.tif').stat().st_size, 'sha256': sha(case_dir/'display-dem.tif')}}} if defer_display else {}),
            'bounds': [west, south, east, north], 'contourIntervalMetres': interval, 'contourMinZoom': minzoom, 'contourMaxZoom': maxzoom,
            'contourLevels': levels,
            'grid': {'width': width, 'height': height, 'transform': gt, 'crs': 'EPSG:3857', 'nodata': -9999, 'encoding': 'float32-le'},
            'elevationRange': elevation_range, 'validFraction': valid_count / (width * height), 'files': files,
            'source': {'title': source['description'], 'nativeSpacingMetres': spacing, 'url': source['url'],
                       'metadataUrl': source['official_metadata_url'], 'copyright': source['attribution'], 'licence': source['licence'],
                       'demSha256': meta['crop']['sha256'], 'resolutionNote': source.get('resolution_note', ''),
                       **({'id':'mapterhorn','resolutionKind':'tile-grid','tileZoom':meta['zoom']}
                          if source.get('id')=='mapterhorn' else {}),
                       **({'id':source['id'],'product':source['product'],'nativeCRS':source['native_crs'],
                           'verticalDatum':source['vertical_datum'],'verticalUnits':source['vertical_units'],
                           'sourceVersion':source['version'],'nativeNoData':meta['crop']['nodata'],
                           'nativeWindow':meta['request']['native_window'],'licenceUrl':source['licence_metadata_url']}
                          if source.get('id')=='canada-mrdem-30' else {}),
                       **({'id':source['id']} if source.get('id') in ('nsw-5m','nsw-lidar') else {}),
                       'processing': ('Decoded Mapterhorn tiles retained separately. ' if source.get('id')=='mapterhorn' else f'Original {spacing:g} m source crop retained separately. ') + f'Bilinear reprojection to EPSG:3857 at approximately {spacing:g} ground metres per cell; no added terrain detail. Missing cells remain nodata. ' + source.get('coverage_note', '')}}


def prepare_endpoint(spec, terrain, destination, **options):
    return {**prepare_terrain(spec, terrain, destination, spec['endpoints'].items(), **options),
            'kind': 'endpoints', 'endpoints': spec['endpoints']}


def append_case(previous_pack, compatible_packs, output, case_id, prepare):
    previous = json.loads((previous_pack / 'manifest.json').read_text())
    earlier = [json.loads((path / 'manifest.json').read_text()) for path in compatible_packs]
    compatible, case_ids, suggestions = migration_history(previous, earlier)
    if previous.get('version') != 2 or any(c['id'] == case_id for c in previous['cases']):
        raise ValueError('Use a version 2 pack and a new case id')
    if output.exists():
        raise ValueError('Output already exists; existing packs are never overwritten')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.terrain-review-', dir=output.parent) as tmp:
        staging = Path(tmp) / 'pack'
        staging.mkdir()
        for case in previous['cases']:
            if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,79}', case['id']):
                raise ValueError('Invalid prior case id')
            source = previous_pack / case['id']
            for name, proof in case['files'].items():
                if Path(name).name != name or (source / name).stat().st_size != proof['bytes'] or sha(source / name) != proof['sha256']:
                    raise ValueError('Prior pack checksum mismatch')
            shutil.copytree(source, staging / case['id'])
        cases = [*previous['cases'], prepare(staging)]
        fingerprint = hashlib.sha256(json.dumps({'version': 2, 'cases': cases}, sort_keys=True).encode()).hexdigest()
        write_json(staging / 'manifest.json', {'version': 2, 'datasetId': fingerprint, 'cases': cases,
                   'compatibleDatasetIds': compatible, 'previousCaseIds': case_ids, 'previousSuggestions': suggestions})
        staging.rename(output)
    print(f'Ready: {output}', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--previous-pack', type=Path, required=True)
    parser.add_argument('--compatible-pack', type=Path, action='append', default=[], help='Optional older compatible pack to verify case identities when older manifests predate migration history')
    parser.add_argument('--terrain', type=Path, required=True, help='Checksummed elevation.tif and metadata.json from bounded regional downloader')
    parser.add_argument('--case', dest='case_file', type=Path, required=True, help='Private JSON: id, title, endpoints, planning bounds, contourIntervalMetres')
    parser.add_argument('--output', type=Path, required=True, help='New output pack directory')
    args = parser.parse_args()
    spec = validate_case(json.loads(args.case_file.read_text()))
    append_case(args.previous_pack, args.compatible_pack, args.output, spec['id'],
                lambda destination: prepare_endpoint(spec, args.terrain, destination))


if __name__ == '__main__':
    main()
