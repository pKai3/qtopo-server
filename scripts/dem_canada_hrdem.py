"""Native bare-earth Canadian HRDEM mosaic windows, not a 30 m fallback.

Discovery footprints describe whole COG tiles, not the actual LiDAR coverage.
Inspect real pixels before claiming coverage. Reuse the pinned range gateway
used for MRDEM: GDAL can never download a whole upstream TIFF.
"""
import datetime as dt
import json
import math
from pathlib import Path
import re
import shutil
import tempfile
import urllib.error
import urllib.parse
import urllib.request

import dem_arcgis
from dem_canada import (
    CanadaDEMError, RangeReader, gateway, _json, _run, _sha,
    MAX_METADATA_BYTES, MIB,
)

SOURCE_ID = 'canada-hrdem'
CATALOG_URL = 'https://open.canada.ca/data/en/dataset/0fe65119-e96e-4a57-8bfe-9d9245fba06b'
STAC_URL = 'https://datacube.services.geo.ca/stac/api/search'
ASSET_HOST = 'https://canelevation-dem.s3.ca-central-1.amazonaws.com'
NODATA = -32767
MAX_ASSETS = 8


class HrdemError(CanadaDEMError):
    pass


class HrdemNoCoverage(HrdemError):
    pass


def _assets(document, spacing):
    """Verify the official collection and asset contracts. Never follow links."""
    collection = f'hrdem-mosaic-{spacing}m'
    try:
        records = document['features']
        if (document.get('type') != 'FeatureCollection' or not isinstance(records, list)
                or len(records) > MAX_ASSETS
                or document.get('numberMatched', len(records)) != len(records)
                or any(link.get('rel') == 'next' for link in document.get('links', ()))):
            raise HrdemError('Incomplete or excessive Canadian HRDEM catalogue results')
        result, ids = [], set()
        for item in records:
            asset, item_id, props = item['assets']['dtm'], item['id'], item['properties']
            if (not isinstance(item_id, str)
                    or not re.fullmatch(rf'[0-9]+_[0-9]+-mosaic-{spacing}m', item_id)
                    or item_id in ids
                    or item['collection'] != collection
                    or props.get('proj:epsg') != 3979
                    or asset['href'] != f'{ASSET_HOST}/{collection}/{item_id}-dtm.tif'
                    or asset.get('data_type') != 'float32'
                    or asset.get('nodata') != NODATA):
                raise HrdemError('Unexpected Canadian HRDEM bare-earth asset; refused by source checks')
            ids.add(item_id)
            result.append({'id': item_id, 'url': asset['href'], 'updated': props.get('updated')})
        return sorted(result, key=lambda item: item['id'])
    except (AttributeError, KeyError, TypeError) as error:
        raise HrdemError('Invalid Canadian HRDEM catalogue response') from error


class _Reader(RangeReader):
    def discover(self, bounds, spacing):
        limit = min(MAX_METADATA_BYTES, self.limit-self.downloaded)
        if limit <= 0:
            raise HrdemError('Canadian HRDEM download byte budget exhausted')
        query = urllib.parse.urlencode({'collections': f'hrdem-mosaic-{spacing}m',
                                       'bbox': ','.join(map(str, bounds)),
                                       'limit': MAX_ASSETS})
        url = STAC_URL + '?' + query
        record = {'kind': 'metadata', 'url': url, 'body_bytes': 0, 'complete': False}
        self.requests.append(record)
        with self.reserve(limit, 'Canadian HRDEM catalogue'):
            self.check_cancel()
            self.guard(limit)
            try:
                with self.opener(urllib.request.Request(url, headers={'Accept-Encoding': 'identity'}), timeout=45) as response:
                    if (response.status != 200 or response.geturl() != url):
                        raise HrdemError('Canadian HRDEM catalogue request failed')
                    result = _assets(json.loads(self._body(response, limit, record)), spacing)
            except (OSError, json.JSONDecodeError) as error:
                raise HrdemError('Canadian HRDEM catalogue could not be read') from error
        record['complete'] = True
        return result


def _extent(bounds, check_cancel):
    west, south, east, north = bounds
    points = [(west + (east-west)*i/20, lat) for i in range(21) for lat in (south, north)]
    points += [(lon, south + (north-south)*i/20) for i in range(21) for lon in (west, east)]
    raw = _run(['gdaltransform', '-s_srs', 'EPSG:4326', '-t_srs', 'EPSG:3979'],
               input_text=''.join(f'{x} {y}\n' for x, y in points), check_cancel=check_cancel)
    xy = [tuple(map(float, line.split()[:2])) for line in raw.splitlines()]
    if len(xy) != len(points) or any(len(pair) != 2 or not all(map(math.isfinite, pair)) for pair in xy):
        raise HrdemError('Invalid projected HRDEM bounds')
    return [min(p[0] for p in xy), min(p[1] for p in xy), max(p[0] for p in xy), max(p[1] for p in xy)]


def _grid(extent, metres):
    return [(math.floor(extent[0]/metres)-1)*metres, (math.floor(extent[1]/metres)-1)*metres,
            (math.ceil(extent[2]/metres)+1)*metres, (math.ceil(extent[3]/metres)+1)*metres]


def _checked_grid(info, spacing):
    bands, gt, size = info.get('bands', ()), info.get('geoTransform', ()), info.get('size', ())
    if (len(bands) != 1 or bands[0].get('type') != 'Float32' or bands[0].get('noDataValue') != NODATA
            or bands[0].get('scale', 1) != 1 or bands[0].get('offset', 0) != 0
            or len(size) != 2 or any(type(n) is not int or n < 1 for n in size)
            or len(gt) != 6 or not all(isinstance(n, (int, float)) and math.isfinite(n) for n in gt)
            or [gt[1], gt[2], gt[4], gt[5]] != [spacing, 0, 0, -spacing]
            or any(n % spacing != 0 for n in (gt[0], gt[3]))
            or not re.search(r'(?:ID|AUTHORITY)\[\s*"EPSG"\s*,\s*"?3979"?\s*\]', info.get('coordinateSystem', {}).get('wkt', ''))):
        raise HrdemError(f'Canadian HRDEM is not an aligned {spacing} m EPSG:3979 Float32 DTM')
    return size, gt


def _window(grid, info, spacing):
    size, gt = _checked_grid(info, spacing)
    left, bottom, right, top = grid
    x0, y0 = max(0, int((left-gt[0])/spacing)), max(0, int((gt[3]-top)/spacing))
    x1, y1 = min(size[0], int((right-gt[0])/spacing)), min(size[1], int((gt[3]-bottom)/spacing))
    if x1 > x0 and y1 > y0:
        return [x0, y0, x1-x0, y1-y0]
    return None


def _measure(raster, width, height, stage, check_cancel):
    dem, mask = stage/'cells.bin', stage/'mask.bin'
    for file, band in ((dem, '1'), (mask, 'mask')):
        _run(['gdal_translate', '-q', '-of', 'ENVI', '-b', band, str(raster), str(file)],
             check_cancel=check_cancel)
    order = re.search(r'byte order\s*=\s*([01])', dem.with_suffix('.hdr').read_text())
    if not order:
        raise HrdemError('Numeric Canadian crop has no byte order')
    check_cancel()
    try:
        return dem_arcgis._measure_cells(dem, mask, width*height, '<' if order[1] == '0' else '>')
    except dem_arcgis.ArcGISError as error:
        if str(error).startswith('Selected survey has no valid elevation cells'):
            raise HrdemNoCoverage('No valid high-resolution Canadian terrain pixels in this window') from error
        raise HrdemError(str(error)) from error


def _crop(reader, bounds, extent, spacing, stage, max_pixels):
    tiles = reader.discover(bounds, spacing)
    if not tiles:
        raise HrdemNoCoverage(f'No {spacing} m HRDEM tile covers this window')
    grid = _grid(extent, spacing)
    left, bottom, right, top = grid
    width, height = (right-left)//spacing, (top-bottom)//spacing
    if width*height > max_pixels:
        raise HrdemError(f'Native {spacing} m HRDEM window exceeds the terrain cell budget')
    reader.guard(width*height*12)
    files, versions = [], []
    for item in tiles:
        try:
            reader.pin(item['url'])
        except (OSError, CanadaDEMError) as error:
            raise HrdemError('Could not pin the official HRDEM raster version') from error
        with gateway(reader) as (url, errors):
            info = json.loads(_run(['gdalinfo','-json',url], check_cancel=reader.check_cancel, errors=errors))
            window = _window(grid, info, spacing)
            if window is None:
                continue
            source_size, gt = _checked_grid(info, spacing)
            col, row, w, h = window
            crop = stage / (item['id'] + '.tif')
            _run(['gdal_translate','-q','-ovr','NONE','-srcwin',*map(str,window),
                  '-co','TILED=YES','-co','COMPRESS=DEFLATE','-co','PREDICTOR=3',url,str(crop)],
                 check_cancel=reader.check_cancel, errors=errors)
            native_size, native_gt = _checked_grid(json.loads(_run(['gdalinfo', '-json', str(crop)],
                                                                   check_cancel=reader.check_cancel)), spacing)
            if native_size != [w, h] or native_gt != [gt[0]+col*spacing, spacing, 0, gt[3]-row*spacing, 0, -spacing]:
                raise HrdemError('Pinned HRDEM extraction changed the checked native grid')
            files.append(str(crop))
            versions.append({**item, **reader.version})
    if not files:
        raise HrdemNoCoverage(f'No {spacing} m HRDEM pixels intersect this window')
    raster, vrt = stage/'elevation.tif', stage/'window.vrt'
    _run(['gdalbuildvrt','-q','-te',*map(str,grid),'-resolution','user','-tr',str(spacing),str(spacing),
          '-srcnodata',str(NODATA),'-vrtnodata',str(NODATA),str(vrt),*files], check_cancel=reader.check_cancel)
    _run(['gdal_translate','-q','-co','TILED=YES','-co','COMPRESS=DEFLATE','-co','PREDICTOR=3',
          str(vrt),str(raster)], check_cancel=reader.check_cancel)
    info = json.loads(_run(['gdalinfo','-json',str(raster)], check_cancel=reader.check_cancel))
    size, transform = _checked_grid(info, spacing)
    if size != [width, height] or transform != [left, spacing, 0, top, 0, -spacing]:
        raise HrdemError('The merged HRDEM window grid differs from the requested crop')
    coverage = _measure(raster, width, height, stage, reader.check_cancel)
    return raster, versions, {'file':'elevation.tif','size':size,'pixels':width*height,'crs':info['coordinateSystem'],
               'geotransform':transform,'pixel_spacing_source_crs_units':[spacing,spacing],'bounds_source_crs':grid,
               'resampling':'none','band_type':'Float32','nodata':NODATA,**coverage,
               'file_bytes':raster.stat().st_size,'sha256':_sha(raster)}


def fetch_hrdem_region(bounds, output, *, spacing=None, max_download_bytes=256*MIB, max_pixels=16_000_000,
                       reserve=None, on_bytes=None, guard=None, check_cancel=None, reuse_dirs=(), opener=None):
    """Use the finest nonempty native NRCan DTM window, without resampling.

    Partial coverage stays partial. Only an honest absence can try 2 m in
    automatic mode; an upstream, validation or byte budget error is not a
    reason to downgrade. Set spacing=2 to explicitly request the 2 m product.
    """
    bounds = dem_arcgis._bbox(bounds)
    if spacing is not None and (type(spacing) is not int or spacing not in (1, 2)):
        raise HrdemError('Choose native HRDEM spacing of 1 or 2 metres')
    dem_arcgis._positive_int(max_pixels, 'max_pixels')
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    if output.is_symlink():
        raise HrdemError('Terrain output must not be a symlink')
    for tool in ('gdalinfo','gdaltransform','gdal_translate','gdalbuildvrt'):
        if not shutil.which(tool):
            raise HrdemError(f'{tool} is required for Canadian HRDEM')
    reader = _Reader(output/'ranges', max_download_bytes, reserve=reserve, on_bytes=on_bytes,
                     guard=guard, check_cancel=check_cancel, opener=opener,
                     reuse_dirs=[Path(path)/'ranges' for path in reuse_dirs])
    tries = []
    try:
        extent = _extent(bounds, reader.check_cancel)
        for metres in ((1, 2) if spacing is None else (spacing,)):
            with tempfile.TemporaryDirectory(prefix='.hrdem-', dir=output) as temporary:
                try:
                    raster, versions, crop = _crop(reader, bounds, extent, metres, Path(temporary), max_pixels)
                except HrdemNoCoverage as error:
                    tries.append({'spacing_metres':metres,'result':'no coverage','reason':str(error)})
                    continue
                source = {'id':SOURCE_ID,'url':CATALOG_URL,'official_metadata_url':CATALOG_URL,
                          'native_spacing_metres':metres,'nominal_grid_spacing_metres':metres,
                          'description':f'NRCan HRDEM Mosaic {metres} m bare-earth terrain',
                          'attribution':'Natural Resources Canada','licence':'Open Government Licence – Canada',
                          'licence_metadata_url':'https://open.canada.ca/en/open-government-licence-canada',
                          'product':'DTM','native_crs':'EPSG:3979','vertical_units':'metres',
                          'vertical_datum':'CGVD2013 (EPSG:6647)','assets':versions,
                          'resolution_note':'Native HRDEM DTM cells, no overview and no resampling. Coverage is based on valid raster cells, not the STAC tile outline.'}
                tries.append({'spacing_metres':metres,'result':'partial' if crop['nodata_pixels'] else 'available'})
                meta = {'created_at':dt.datetime.now(dt.timezone.utc).isoformat(),'source':source,
                        'request':{'bbox_epsg4326':bounds,'requested_spacing_metres':spacing,
                                   'max_download_bytes':max_download_bytes,'max_pixels':max_pixels},
                        'crop':crop,'download':{'body_bytes':reader.downloaded,'reused_range_bytes':reader.reused_bytes,
                                                'requests':reader.requests,'attempts':tries}}
                reader.check_cancel()
                raster.replace(output/'elevation.tif')
                _json(output/'metadata.json',meta)
                return meta
        raise HrdemNoCoverage('No bare-earth Canadian HRDEM cells at the requested resolution in this window')
    except HrdemError:
        raise
    except (CanadaDEMError, OSError, json.JSONDecodeError) as error:
        raise HrdemError(str(error)) from error
    finally:
        _json(output/'download-report.json',{'body_bytes':reader.downloaded,'reused_range_bytes':reader.reused_bytes,
                                            'requests':reader.requests,'attempts':tries})
