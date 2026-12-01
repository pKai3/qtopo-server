"""Bounded, explicit-survey downloads from public Australian terrain services.

These services export resampled grids in EPSG:3857. They do not return an
unchanged window of the original survey raster, even when spacings agree.
"""
import datetime as dt
import hashlib
import io
import json
import math
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

MIB = 1024 * 1024
MAX_RESPONSE_BYTES = 10 * MIB
QLD_URL = 'https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer'
NSW_URL = 'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer'
QLD_LICENCE_URL = 'https://qldspatial.information.qld.gov.au/catalogue/custom/viewMetadataDetails.page?uuid=%7BE556D555-5CBB-4B1B-A2A7-EC50D184CE9E%7D'
RADIUS = 6378137.0
MERCATOR_LATITUDE_LIMIT = 85.0511287798066


class ArcGISError(RuntimeError):
    pass


def _positive_int(value, name):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ArcGISError(f'{name} must be a positive integer.')
    return value


def _bbox(values):
    try:
        west, south, east, north = map(float, values)
    except (TypeError, ValueError) as error:
        raise ArcGISError('Use four bounding-box coordinates: WEST SOUTH EAST NORTH.') from error
    if not all(math.isfinite(v) for v in (west, south, east, north)):
        raise ArcGISError('Bounding-box coordinates must be finite.')
    if not (-180 <= west < east <= 180 and
            -MERCATOR_LATITUDE_LIMIT <= south < north <= MERCATOR_LATITUDE_LIMIT):
        raise ArcGISError('Bounds must have west < east and south < north, within the EPSG:3857 longitude/latitude limits.')
    return [west, south, east, north]


class _HTTPBudget:
    """Count metadata and raster bodies; never read beyond either byte limit."""
    def __init__(self, limit):
        self.limit = _positive_int(limit, 'max_download_bytes')
        self.downloaded = 0
        self.requests = []

    def on_progress(self, record):
        """Optional streaming byte observer; transport limits remain enforced here."""
        pass

    def get(self, url, params, destination=None):
        url = url + '?' + urllib.parse.urlencode(params)
        limit = min(MAX_RESPONSE_BYTES, self.limit - self.downloaded)
        if limit <= 0:
            raise ArcGISError('Download budget exhausted; request a smaller area or increase the total budget.')
        request = urllib.request.Request(url, headers={'Accept-Encoding': 'identity', 'User-Agent': 'qtopo-dem-region/1'})
        record = {'url': url, 'body_bytes': 0, 'complete': False}
        self.requests.append(record)
        sink = io.BytesIO() if destination is None else Path(destination).open('wb')
        try:
            with urllib.request.urlopen(request, timeout=45) as response:
                if response.status != 200:
                    raise ArcGISError(f'Terrain service returned HTTP {response.status}.')
                if response.headers.get('Content-Encoding', 'identity').lower() != 'identity':
                    raise ArcGISError('Terrain service returned an unexpected content encoding.')
                length = response.headers.get('Content-Length')
                if length is not None:
                    try:
                        length = int(length)
                    except ValueError as error:
                        raise ArcGISError('Terrain service returned an invalid Content-Length.') from error
                    if length < 0 or length > limit:
                        raise ArcGISError('Response exceeds the remaining download budget or 10 MiB request limit; request a smaller area.')
                record.update(resolved_url=response.geturl(), content_length=length)
                self.on_progress(record)
                deadline = time.monotonic() + 45
                while True:
                    received = record['body_bytes']
                    if length is not None and received == length:
                        break
                    remaining = limit - received
                    if remaining == 0:
                        raise ArcGISError('Unbounded response reached the download limit; refusing a possibly truncated result.')
                    if time.monotonic() > deadline:
                        raise ArcGISError('Terrain service response timed out.')
                    wanted = min(65536, remaining, length - received if length is not None else remaining)
                    chunk = response.read1(wanted)
                    if not chunk:
                        if length is not None and received != length:
                            raise ArcGISError('Terrain response ended before its declared length.')
                        break
                    sink.write(chunk)
                    record['body_bytes'] += len(chunk)
                    self.downloaded += len(chunk)
                    self.on_progress(record)
                record['complete'] = True
            return sink.getvalue() if destination is None else record
        except urllib.error.HTTPError as error:
            error.close()
            raise ArcGISError(f'Terrain request failed with HTTP {error.code}.') from error
        except OSError as error:
            raise ArcGISError(f'Terrain request failed: {error}') from error
        finally:
            sink.close()

    def json(self, url, params):
        try:
            result = json.loads(self.get(url, {'f': 'json', **params}))
        except (ValueError, UnicodeError) as error:
            raise ArcGISError('Terrain service did not return valid JSON metadata.') from error
        if not isinstance(result, dict):
            raise ArcGISError('Terrain service returned unexpected metadata.')
        if result.get('error'):
            raise ArcGISError(f'Terrain service error: {result["error"]}')
        if result.get('exceededTransferLimit'):
            raise ArcGISError('Survey catalogue was truncated; request a smaller area.')
        return result


def _spatial_query(bbox):
    west, south, east, north = bbox
    return {
        'geometry': json.dumps({'xmin': west, 'ymin': south, 'xmax': east, 'ymax': north,
                                'spatialReference': {'wkid': 4326}}),
        'geometryType': 'esriGeometryEnvelope', 'inSR': 4326,
        'spatialRel': 'esriSpatialRelIntersects', 'returnGeometry': 'false',
    }


def _candidate(attributes):
    a = {key.lower(): value for key, value in attributes.items()}
    try:
        spacing = float(a['res_value'])
        eligible = (not isinstance(a['res_value'], bool) and
                    a['category'] == 1 and a['product_type'] in (8, 13) and a['res_type'] == 1
                    and math.isfinite(spacing) and spacing > 0)
        if not eligible or re.search(r'\b(dsm|canopy|bathymetr\w*|surface model)\b', a.get('title', ''), re.I):
            raise ValueError('Not a ground elevation survey')
        raster_id = _positive_int(a['objectid'], 'raster_id')
    except (KeyError, TypeError, ValueError) as error:
        raise ArcGISError('Selected raster must be a primary DEM/DTM with a real ground-spacing value; surface, canopy and bathymetry products are excluded.') from error
    return {'raster_id': raster_id, 'title': a.get('title'), 'year': a.get('year'),
            'product_type': a['product_type'], 'native_spacing_metres': spacing,
            'metadata_url': a.get('metalink'), 'attributes': a}


def list_qld_surveys(bbox, max_download_bytes=64 * MIB, include_geometry=False):
    """Return intersecting eligible surveys, without claiming complete coverage."""
    bbox = _bbox(bbox)
    http = _HTTPBudget(max_download_bytes)
    query = {**_spatial_query(bbox), 'where': 'category = 1 AND product_type IN (8,13) AND res_type = 1',
             **({'returnGeometry':'true','outSR':4326} if include_geometry else {})}
    result = http.json(QLD_URL + '/query', {**query, 'returnIdsOnly': 'true'})
    ids = result.get('objectIds')
    if not isinstance(ids, list):
        raise ArcGISError('Survey service did not return a complete, unique raster-ID list.')
    for raster_id in ids:
        _positive_int(raster_id, 'Catalogue raster_id')
    if len(ids) != len(set(ids)):
        raise ArcGISError('Survey service did not return a complete, unique raster-ID list.')
    if len(ids) > 1000:
        raise ArcGISError('Too many intersecting surveys; request a smaller area.')
    surveys = []
    for start in range(0, len(ids), 20):
        group = ids[start:start + 20]
        result = http.json(QLD_URL + '/query', {**query, 'objectIds': ','.join(map(str, group)), 'outFields': '*'})
        found = {}
        for feature in result.get('features', []):
            survey = _candidate(feature.get('attributes', {}))
            if include_geometry:survey['footprint'] = feature.get('geometry')
            if survey['raster_id'] in found:
                raise ArcGISError('Survey catalogue returned duplicate records.')
            found[survey['raster_id']] = survey
        if set(found) != set(group):
            raise ArcGISError('Survey catalogue changed or was truncated; retry discovery.')
        surveys.extend(found.values())
    return sorted(surveys, key=lambda s: (s['native_spacing_metres'], -(s['year'] or 0), s['raster_id']))


def _mercator(bbox):
    west, south, east, north = bbox
    return [RADIUS * math.radians(west), RADIUS * math.asinh(math.tan(math.radians(south))),
            RADIUS * math.radians(east), RADIUS * math.asinh(math.tan(math.radians(north)))]


def _geographic(bounds):
    left, bottom, right, top = bounds
    return [math.degrees(left / RADIUS), math.degrees(math.atan(math.sinh(bottom / RADIUS))),
            math.degrees(right / RADIUS), math.degrees(math.atan(math.sinh(top / RADIUS)))]


def _service_crs(info):
    sr = info.get('spatialReference') or info.get('extent', {}).get('spatialReference', {})
    if sr.get('latestWkid', sr.get('wkid')) not in (3857, 102100):
        raise ArcGISError('Terrain service no longer uses the expected EPSG:3857 grid.')


def _grid_plan(bbox, raster_info, service, max_pixels):
    try:
        dx, dy = float(raster_info['pixelSizeX']), float(raster_info['pixelSizeY'])
        extent = raster_info['extent']
        origin = raster_info.get('origin', {'x': extent['xmin'], 'y': extent['ymax']})
        ox, oy = float(origin['x']), float(origin['y'])
        if not all(math.isfinite(v) for v in (dx, dy, ox, oy)) or dx <= 0 or dy <= 0:
            raise ValueError('Invalid pixel spacing')
        width_limit, height_limit = int(service['maxImageWidth']), int(service['maxImageHeight'])
        if width_limit <= 0 or height_limit <= 0:
            raise ValueError('Invalid service limit')
    except (KeyError, TypeError, ValueError, OverflowError) as error:
        raise ArcGISError('Terrain service has no usable grid spacing, origin or image-size limits.') from error
    _service_crs(raster_info)
    left, bottom, right, top = _mercator(bbox)
    first_col, last_col = math.floor((left - ox) / dx), math.ceil((right - ox) / dx)
    first_row, last_row = math.floor((oy - top) / dy), math.ceil((oy - bottom) / dy)
    width, height = last_col - first_col, last_row - first_row
    if width <= 0 or height <= 0 or width > width_limit or height > height_limit or width * height > max_pixels:
        raise ArcGISError(f'Region requires {width} × {height} pixels; service limit is {width_limit} × {height_limit}, pixel budget is {max_pixels}. Request a smaller area; resolution will not be reduced automatically.')
    return {'size': [width, height], 'spacing': [dx, dy],
            'bounds': [ox + first_col * dx, oy - last_row * dy, ox + last_col * dx, oy - first_row * dy]}


def _gdal(arguments):
    try:
        result = subprocess.run(arguments, capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ArcGISError(f'GDAL could not finish: {error}') from error
    if result.returncode:
        raise ArcGISError(f'{Path(arguments[0]).name} failed: {result.stderr.strip()[-2000:]}')
    return result.stdout


def _checked_raster(info, plan):
    if info.get('size') != plan['size']:
        raise ArcGISError('Export dimensions differ from the requested grid; refusing a resized result.')
    bands = info.get('bands', [])
    if len(bands) != 1 or bands[0].get('type') != 'Float32':
        raise ArcGISError('Export must contain exactly one Float32 terrain band.')
    wkt = info.get('coordinateSystem', {}).get('wkt', '')
    if not re.search(r'(?:ID|AUTHORITY)\[\s*"EPSG"\s*,\s*"?3857"?\s*\]', wkt):
        raise ArcGISError('Export is missing the expected EPSG:3857 CRS.')
    transform = info.get('geoTransform', [])
    left, _bottom, _right, top = plan['bounds']
    expected = [left, plan['spacing'][0], 0, top, 0, -plan['spacing'][1]]
    if len(transform) != 6 or any(not isinstance(a, (int, float)) or not math.isfinite(a) or
                                  not math.isclose(a, b, rel_tol=0, abs_tol=1e-6)
                                  for a, b in zip(transform, expected)):
        raise ArcGISError('Export bounds or spacing differ from the requested grid.')
    if bands[0].get('noDataValue') != -9999:
        raise ArcGISError('Export did not preserve the requested nodata value (-9999).')


def _measure_cells(raw, mask, pixels, byte_order):
    if raw.stat().st_size != pixels * 4 or mask.stat().st_size != pixels:
        raise ArcGISError('Decoded terrain or validity-mask dimensions do not match the raster.')
    valid, minimum, maximum = 0, math.inf, -math.inf
    with raw.open('rb') as values, mask.open('rb') as flags:
        for chunk in iter(lambda: flags.read(65536), b''):
            for flag, (value,) in zip(chunk, struct.iter_unpack(byte_order + 'f', values.read(4 * len(chunk)))):
                if flag:
                    if not math.isfinite(value):
                        raise ArcGISError('Terrain contains a non-finite value in a valid cell.')
                    valid += 1
                    minimum, maximum = min(minimum, value), max(maximum, value)
    if not valid:
        raise ArcGISError('Selected survey has no valid elevation cells in this region; no fallback was used.')
    return {'valid_pixels': valid, 'nodata_pixels': pixels - valid, 'valid_fraction': valid / pixels,
            'minimum': minimum, 'maximum': maximum}


def fetch_arcgis_region(source, bbox, output, max_download_bytes=64 * MIB, max_pixels=4_000_000, raster_id=None):
    """Publish elevation.tif and metadata.json only after all checks pass."""
    bbox = _bbox(bbox)
    _positive_int(max_pixels, 'max_pixels')
    http = _HTTPBudget(max_download_bytes)
    if source not in ('qld', 'nsw-5m'):
        raise ArcGISError('Source must be qld or nsw-5m.')
    if source == 'qld':
        _positive_int(raster_id, 'QLD raster_id (select a survey explicitly)')
    elif raster_id is not None:
        raise ArcGISError('raster_id is only supported for QLD survey selection.')
    output = Path(output).absolute()
    if output.is_symlink() or (output.exists() and (not output.is_dir() or any(output.iterdir()))):
        raise ArcGISError('Output must be a new or empty directory; existing files will not be overwritten.')
    tools = {name: shutil.which(name) for name in ('gdalinfo', 'gdal_translate')}
    if not all(tools.values()):
        raise ArcGISError('gdalinfo and gdal_translate must already be installed and available on PATH.')
    base = QLD_URL if source == 'qld' else NSW_URL
    service = http.json(base, {})
    _service_crs(service)
    if service.get('pixelType') != 'F32' or service.get('bandCount') != 1:
        raise ArcGISError('Source is no longer a single-band floating-point terrain service.')
    source_metadata = {'id': source, 'url': base, 'description': service.get('serviceDescription'),
                       'copyright': service.get('copyrightText')}
    mosaic = None
    if source == 'qld':
        result = http.json(base + '/query', {**_spatial_query(bbox), 'where': 'category = 1',
                                            'objectIds': raster_id, 'outFields': '*'})
        features = result.get('features', [])
        if len(features) != 1:
            raise ArcGISError('Selected survey does not intersect the region or its record is no longer available.')
        survey = _candidate(features[0].get('attributes', {}))
        if survey['raster_id'] != raster_id:
            raise ArcGISError('Service returned a different survey from the selected raster_id.')
        raster_info = http.json(base + f'/{raster_id}/info', {})
        if raster_info.get('pixelType') != 'F32' or raster_info.get('bandCount') != 1:
            raise ArcGISError('Selected survey is not a single-band floating-point raster.')
        source_metadata.update(survey=survey, native_spacing_metres=survey['native_spacing_metres'],
                               service_raster_info=raster_info,
                               licence='CC BY-NC 4.0 (public service; individual source terms may differ)',
                               licence_metadata_url=QLD_LICENCE_URL,
                               licence_note='QSpatial currently places this service under CC BY-NC 4.0 while reviewing source licences. Preserve service copyright/credits and the acknowledgement specified in its metadata.')
        mosaic = {'mosaicMethod': 'esriMosaicLockRaster', 'lockRasterIds': [raster_id]}
    else:
        raster_info = service
        source_metadata.update(native_spacing_metres=5,
                               native_spacing_note='Documented nominal 5 m post spacing from stereo imagery; this is not the finer 1–2 m ELVIS LiDAR product.',
                               licence='Exact service licence not yet verified; retain DFSI attribution and consult the publisher.',
                               licence_metadata_url='https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer')
    plan = _grid_plan(bbox, raster_info, service, max_pixels)
    params = {'f': 'image', 'bbox': ','.join(map(str, plan['bounds'])), 'bboxSR': 3857, 'imageSR': 3857,
              'size': ','.join(map(str, plan['size'])), 'adjustAspectRatio': 'false',
              'format': 'tiff', 'compression': 'LZ77', 'pixelType': 'F32', 'noData': -9999, 'interpolation': 'RSP_NearestNeighbor',
              'renderingRule': json.dumps({'rasterFunction': 'None'})}
    if mosaic:
        params['mosaicRule'] = json.dumps(mosaic)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.dem-arcgis-', dir=output.parent) as temporary:
        stage = Path(temporary)
        raster, raw, mask = stage / 'elevation.tif', stage / 'values.bin', stage / 'mask.bin'
        http.get(base + '/exportImage', params, raster)
        with raster.open('rb') as stream:
            if stream.read(4) not in (b'II*\x00', b'MM\x00*', b'II+\x00', b'MM\x00+'):
                raise ArcGISError('Export response is not a TIFF terrain raster.')
        try:
            info = json.loads(_gdal([tools['gdalinfo'], '-json', str(raster)]))
        except ValueError as error:
            raise ArcGISError('GDAL returned invalid raster metadata.') from error
        _checked_raster(info, plan)
        _gdal([tools['gdal_translate'], '-q', '-b', '1', '-ot', 'Float32', '-of', 'ENVI', str(raster), str(raw)])
        _gdal([tools['gdal_translate'], '-q', '-b', 'mask', '-ot', 'Byte', '-of', 'ENVI', str(raster), str(mask)])
        header = raw.with_suffix('.hdr').read_text()
        order = re.search(r'byte order\s*=\s*([01])', header)
        if not order:
            raise ArcGISError('Decoded terrain has no declared byte order.')
        width, height = plan['size']
        coverage = _measure_cells(raw, mask, width * height, '<' if order[1] == '0' else '>')
        transform = info['geoTransform']
        actual_bounds = [transform[0], transform[3] + height * transform[5],
                         transform[0] + width * transform[1], transform[3]]
        digest = hashlib.sha256()
        with raster.open('rb') as stream:
            for chunk in iter(lambda: stream.read(MIB), b''):
                digest.update(chunk)
        metadata = {
            'created_at': dt.datetime.now(dt.timezone.utc).isoformat(), 'source': source_metadata,
            'request': {'bbox_epsg4326': bbox, 'max_download_bytes': max_download_bytes, 'max_pixels': max_pixels,
                        'export_parameters': params},
            'processing': 'Nearest-neighbour export of the selected service raster to an outward-aligned EPSG:3857 grid. This is a service export, not the original native survey grid. Web Mercator metres are not ground metres.',
            'crop': {'file': 'elevation.tif', 'size': plan['size'], 'pixels': width * height,
                     'crs': info['coordinateSystem'], 'geotransform': info['geoTransform'],
                     'bounds_source_crs': actual_bounds, 'bounds_epsg4326': _geographic(actual_bounds),
                     'pixel_spacing_source_crs_units': [transform[1], -transform[5]], 'resampling': 'nearest',
                     'band_type': 'Float32', 'nodata': -9999, **coverage,
                     'file_bytes': raster.stat().st_size, 'sha256': digest.hexdigest()},
            'download': {'body_bytes': http.downloaded, 'max_response_bytes': MAX_RESPONSE_BYTES, 'requests': http.requests},
        }
        (stage / 'metadata.json').write_text(json.dumps(metadata, indent=2, allow_nan=False) + '\n')
        for child in stage.iterdir():
            if child.name not in ('elevation.tif', 'metadata.json'):
                child.unlink()
        if output.exists():
            output.rmdir()
        stage.rename(output)
    return metadata
