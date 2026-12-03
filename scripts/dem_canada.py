"""Bounded native-window acquisition of Canada's MRDEM30 DTM COG.

GDAL sees only a local gateway. Every upstream raster GET must be a verified,
version-pinned 206 byte range; a 200 national-file response is never consumed.
"""
from contextlib import contextmanager, nullcontext
import datetime as dt
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request

import dem_arcgis
from study_source_pool import pool_for_environment

MIB = 1024 ** 2
MAX_RANGE_BYTES = 10 * MIB
MAX_METADATA_BYTES = MIB
STAC_URL = 'https://datacube.services.geo.ca/stac/api/search?collections=mrdem-30&limit=1'
DTM_URL = 'https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.tif'
CATALOG_URL = 'https://open.canada.ca/data/en/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da'
WESTERN_CANADA_BOUNDS = [-139, 48, -110, 60]
SOURCE_ID = 'canada-mrdem-30'
ATTRIBUTION = ('Natural Resources Canada. This product was in part produced using Copernicus WorldDEM-30 '
               '© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS '
               'by the European Union and ESA; all rights reserved. The organisations in charge of the '
               'Copernicus program by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30.')


class CanadaDEMError(ValueError):
    pass


def supports(bounds):
    west, south, east, north = dem_arcgis._bbox(bounds)
    return WESTERN_CANADA_BOUNDS[0] <= west < east <= WESTERN_CANADA_BOUNDS[2] and WESTERN_CANADA_BOUNDS[1] <= south < north <= WESTERN_CANADA_BOUNDS[3]


def review_bounds(bounds):
    """Conservatively cover the later 30 m ground Web Mercator warp grid."""
    west,south,east,north=dem_arcgis._bbox(bounds)
    left,bottom,right,top=dem_arcgis._mercator(bounds)
    spacing=30/math.cos(math.radians((south+north)/2))
    return dem_arcgis._geographic([(math.floor(left/spacing)-1)*spacing,(math.floor(bottom/spacing)-1)*spacing,
                                  (math.ceil(right/spacing)+1)*spacing,(math.ceil(top/spacing)+1)*spacing])


def _sha(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for data in iter(lambda: stream.read(MIB), b''):
            digest.update(data)
    return digest.hexdigest()


def _json(path, value):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, indent=2, allow_nan=False) + '\n')
    temporary.replace(path)


class RangeReader:
    def __init__(self, directory, max_download_bytes, *, reserve=None, on_bytes=None, guard=None, check_cancel=None, opener=None, reuse_dirs=()):
        self.directory = Path(directory)
        self.limit = dem_arcgis._positive_int(max_download_bytes, 'max_download_bytes')
        self.reserve = reserve or (lambda *_: nullcontext())
        self.on_bytes = on_bytes or (lambda _: None)
        self.guard = guard or (lambda *_: None)
        self.check_cancel = check_cancel or (lambda: None)
        self.opener = opener or urllib.request.urlopen
        self.reuse_dirs = [Path(p) for p in reuse_dirs]
        self.downloaded, self.requests, self.reused_bytes = 0, [], 0
        self.lock = threading.RLock()
        self.version = None
        self.source_pool = pool_for_environment()

    def _body(self, response, limit, record):
        length = response.headers.get('Content-Length')
        if length is not None:
            try: length = int(length)
            except ValueError as error: raise CanadaDEMError('Invalid terrain Content-Length') from error
            if not 0 <= length <= limit: raise CanadaDEMError('Terrain response exceeds its bounded byte allowance')
        if response.headers.get('Content-Encoding', 'identity').lower() != 'identity':
            raise CanadaDEMError('Terrain response must use identity content encoding')
        data, deadline = io.BytesIO(), time.monotonic() + 45
        while length is None or record['body_bytes'] < length:
            self.check_cancel()
            if time.monotonic() > deadline: raise CanadaDEMError('Terrain range response timed out')
            remaining = min(limit-record['body_bytes'], self.limit-self.downloaded)
            if remaining <= 0: raise CanadaDEMError('Terrain download byte budget exhausted')
            chunk = response.read1(min(65536, remaining, length-record['body_bytes'] if length is not None else remaining))
            if not chunk:
                if length is not None and record['body_bytes'] != length: raise CanadaDEMError('Truncated terrain response')
                break
            data.write(chunk); record['body_bytes'] += len(chunk); self.downloaded += len(chunk); self.on_bytes(len(chunk))
        return data.getvalue()

    def metadata(self):
        with self.lock, self.reserve(MAX_METADATA_BYTES, 'MRDEM STAC discovery'):
            self.check_cancel(); self.guard(MAX_METADATA_BYTES)
            record = {'kind': 'metadata', 'url': STAC_URL, 'body_bytes': 0, 'complete': False}; self.requests.append(record)
            try:
                with self.opener(urllib.request.Request(STAC_URL, headers={'Accept-Encoding': 'identity'}), timeout=45) as response:
                    if response.status != 200: raise CanadaDEMError('MRDEM catalogue request failed')
                    value = json.loads(self._body(response, min(MAX_METADATA_BYTES, self.limit-self.downloaded), record))
                item = value['features'][0]; asset = item['assets']['dtm']; properties = item['properties']
                if (item.get('collection', properties.get('collection')) != 'mrdem-30' or asset['href'] != DTM_URL
                        or asset.get('data_type') != 'float32' or asset.get('nodata') != -32767
                        or properties.get('proj:epsg') != 3979):
                    raise CanadaDEMError('MRDEM DTM catalogue contract changed; refusing a different elevation product')
                record['complete'] = True
                return item
            except (KeyError, IndexError, TypeError, json.JSONDecodeError) as error:
                raise CanadaDEMError('MRDEM catalogue did not identify the expected 30 m DTM') from error

    def pin(self, url=DTM_URL):
        self.check_cancel()
        request = urllib.request.Request(url, method='HEAD', headers={'Accept-Encoding': 'identity'})
        with self.opener(request, timeout=45) as response:
            etag, length = response.headers.get('ETag'), response.headers.get('Content-Length')
            if response.status != 200 or response.headers.get('Accept-Ranges', '').lower() != 'bytes':
                raise CanadaDEMError('MRDEM source does not advertise HTTP byte ranges')
            if not etag or etag.startswith('W/') or not re.fullmatch(r'"[^"\r\n]+"', etag):
                raise CanadaDEMError('MRDEM source has no strong ETag for a consistent crop')
            try: length = int(length)
            except (ValueError, TypeError) as error: raise CanadaDEMError('MRDEM source has no valid byte length') from error
            if length <= 0: raise CanadaDEMError('MRDEM source is empty')
            self.version = {'url': url, 'etag': etag, 'bytes': length, 'last_modified': response.headers.get('Last-Modified')}
        self.key = hashlib.sha256(json.dumps(self.version, sort_keys=True).encode()).hexdigest()
        return self.version

    def read(self, start, end):
        with self.lock:
            self.check_cancel()
            if not self.version or type(start) is not int or type(end) is not int or not 0 <= start <= end < self.version['bytes']:
                raise CanadaDEMError('Invalid MRDEM byte range')
            size = end-start+1
            if size > MAX_RANGE_BYTES: raise CanadaDEMError('MRDEM byte range exceeds 10 MiB; use a smaller terrain window')
            relative = Path(self.key)/f'{start}-{end}.bin'
            file = self.directory/relative
            identity={'kind':'mrdem-range-v1','version':self.version,'start':start,'end':end}
            for root in [self.directory, *self.reuse_dirs]:
                candidate = root/relative
                try:
                    proof = json.loads(candidate.with_suffix('.json').read_text())
                    if candidate.is_symlink() or candidate.stat().st_size != size or proof.get('sha256') != _sha(candidate): continue
                    self.reused_bytes += size
                    if candidate != file:
                        self.guard(size); file.parent.mkdir(parents=True, exist_ok=True)
                        try: os.link(candidate, file)
                        except OSError: shutil.copyfile(candidate, file)
                        _json(file.with_suffix('.json'), proof)
                    if self.source_pool:
                        self.source_pool.publish(identity,file,proof['sha256'])
                    return file.read_bytes()
                except (OSError, ValueError): pass
            if self.source_pool and self.source_pool.checkout(identity,file):
                data=file.read_bytes()
                if len(data)!=size:
                    raise CanadaDEMError('Shared MRDEM range has the wrong byte length')
                _json(file.with_suffix('.json'), {'sha256':hashlib.sha256(data).hexdigest(),'bytes':size})
                self.reused_bytes+=size
                return data
            if size > self.limit-self.downloaded: raise CanadaDEMError('MRDEM download byte budget exhausted')
            self.guard(size)
            record = {'kind': 'range', 'start': start, 'end': end, 'body_bytes': 0, 'complete': False}; self.requests.append(record)
            with self.reserve(size, f'MRDEM bytes {start}-{end}'):
                headers = {'Range': f'bytes={start}-{end}', 'If-Match': self.version['etag'], 'Accept-Encoding': 'identity'}
                try:
                    with self.opener(urllib.request.Request(self.version['url'], headers=headers), timeout=45) as response:
                        expected = f'bytes {start}-{end}/{self.version["bytes"]}'
                        # Check all framing before reading one byte of the 83 GB object.
                        if response.status != 206 or response.headers.get('Content-Range') != expected or response.headers.get('Content-Length') != str(size):
                            raise CanadaDEMError('MRDEM server did not honour the exact bounded byte range; full downloads are forbidden')
                        if response.headers.get('ETag') != self.version['etag']:
                            raise CanadaDEMError('MRDEM version changed during acquisition; retry without mixing versions')
                        data = self._body(response, size, record)
                except urllib.error.HTTPError as error:
                    error.close(); raise CanadaDEMError(f'MRDEM range request failed with HTTP {error.code}; no full download fallback') from error
            file.parent.mkdir(parents=True, exist_ok=True)
            temporary = file.with_suffix('.tmp'); temporary.write_bytes(data); temporary.replace(file)
            _json(file.with_suffix('.json'), {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': size})
            if self.source_pool:
                self.source_pool.publish(identity,file,hashlib.sha256(data).hexdigest())
            record['complete'] = True
            return data


@contextmanager
def gateway(reader):
    errors = []
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_): pass
        def do_HEAD(self):
            if self.path != '/asset.tif': self.send_error(404); return
            self.send_response(200); self.send_header('Content-Length', str(reader.version['bytes'])); self.send_header('Accept-Ranges', 'bytes'); self.end_headers()
        def do_GET(self):
            if self.path != '/asset.tif': self.send_error(404); return
            match = re.fullmatch(r'bytes=(\d+)-(\d+)', self.headers.get('Range', ''))
            if not match: self.send_error(416); return
            start, end = map(int, match.groups())
            try:
                data = reader.read(start, end)
                self.send_response(206); self.send_header('Content-Type', 'image/tiff'); self.send_header('Content-Length', str(len(data)))
                self.send_header('Content-Range', f'bytes {start}-{end}/{reader.version["bytes"]}'); self.end_headers(); self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError): pass
            except Exception as error:
                errors.append(error); self.send_error(502)
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler); server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    try: yield f'/vsicurl/http://127.0.0.1:{server.server_port}/asset.tif', errors
    finally: server.shutdown(); server.server_close(); thread.join(timeout=2)


def _run(arguments, *, input_text=None, check_cancel=lambda: None, errors=()):
    env = {**os.environ, 'GDAL_DISABLE_READDIR_ON_OPEN': 'EMPTY_DIR' if any(str(arg).startswith('/vsicurl/') for arg in arguments) else 'FALSE', 'GDAL_PAM_ENABLED': 'NO', 'GDAL_HTTP_MAX_RETRY': '0',
           'GDAL_HTTP_MULTIRANGE': 'SERIAL', 'CPL_VSIL_CURL_CHUNK_SIZE': '65536', 'CPL_VSIL_CURL_CACHE_SIZE': '8388608',
           'GDAL_CACHEMAX': '64', 'NO_PROXY': '127.0.0.1,localhost'}
    process = subprocess.Popen(arguments, stdin=subprocess.PIPE if input_text is not None else subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    deadline = time.monotonic()+300
    try:
        while True:
            check_cancel()
            if errors: raise CanadaDEMError(str(errors[0]))
            if time.monotonic()>deadline: raise CanadaDEMError('Bounded MRDEM window processing timed out')
            try:
                output, error = process.communicate(input=input_text, timeout=.25)
                break
            except subprocess.TimeoutExpired: input_text=None
        if errors: raise CanadaDEMError(str(errors[0]))
        if process.returncode: raise CanadaDEMError(f'{Path(arguments[0]).name} failed ({process.returncode}): {error.strip()[-1500:]}')
        return output
    finally:
        if process.poll() is None:
            process.kill(); process.communicate()


def _checked_info(info):
    bands, gt = info.get('bands', []), info.get('geoTransform', [])
    if (len(bands)!=1 or bands[0].get('type')!='Float32' or bands[0].get('noDataValue')!=-32767
            or len(gt)!=6 or any(not isinstance(n,(int,float)) or not math.isfinite(n) for n in gt)
            or gt[1:] != [30,0,gt[3],0,-30]
            or not re.search(r'(?:ID|AUTHORITY)\[\s*"EPSG"\s*,\s*"?3979"?\s*\]',info.get('coordinateSystem',{}).get('wkt',''))):
        raise CanadaDEMError('MRDEM is not the expected native 30 m EPSG:3979 Float32 DTM with NoData −32767')
    return gt


def native_window(bounds, info, *, check_cancel=lambda: None):
    gt = _checked_info(info)
    west,south,east,north = bounds
    points = [(west+(east-west)*i/20, lat) for i in range(21) for lat in (south,north)] + [(lon,south+(north-south)*i/20) for i in range(21) for lon in (west,east)]
    text = _run(['gdaltransform','-s_srs','EPSG:4326','-t_srs','EPSG:3979'],input_text=''.join(f'{x} {y}\n' for x,y in points),check_cancel=check_cancel)
    transformed = [list(map(float,line.split()[:2])) for line in text.strip().splitlines()]
    if len(transformed)!=len(points) or not all(math.isfinite(n) for p in transformed for n in p): raise CanadaDEMError('Invalid projected terrain bounds')
    col=max(0,math.floor((min(p[0] for p in transformed)-gt[0])/30)-1)
    row=max(0,math.floor((gt[3]-max(p[1] for p in transformed))/30)-1)
    right=min(info['size'][0],math.ceil((max(p[0] for p in transformed)-gt[0])/30)+1)
    bottom=min(info['size'][1],math.ceil((gt[3]-min(p[1] for p in transformed))/30)+1)
    if col>=right or row>=bottom: raise CanadaDEMError('Requested area is outside MRDEM coverage')
    return [col,row,right-col,bottom-row]


def fetch_mrdem_region(bounds, output, *, max_download_bytes=512*MIB, max_pixels=250000000, reserve=None, on_bytes=None, guard=None, check_cancel=None, reuse_dirs=()):
    bounds = dem_arcgis._bbox(bounds)
    if not supports(bounds): raise CanadaDEMError('Automatic MRDEM currently supports western Canadian study bounds')
    dem_arcgis._positive_int(max_pixels, 'max_pixels')
    output=Path(output); output.mkdir(parents=True,exist_ok=True)
    if output.is_symlink(): raise CanadaDEMError('Terrain output must not be a symlink')
    for tool in ('gdalinfo','gdaltransform','gdal_translate'):
        if not shutil.which(tool): raise CanadaDEMError(f'{tool} is required for bounded MRDEM extraction')
    reader=RangeReader(output/'ranges',max_download_bytes,reserve=reserve,on_bytes=on_bytes,guard=guard,check_cancel=check_cancel,reuse_dirs=[Path(p)/'ranges' for p in reuse_dirs])
    try:
        item=reader.metadata(); reader.pin()
        with gateway(reader) as (url,errors), tempfile.TemporaryDirectory(prefix='.mrdem-window-',dir=output) as temporary:
            stage=Path(temporary)
            info=json.loads(_run(['gdalinfo','-json',url],check_cancel=reader.check_cancel,errors=errors)); _checked_info(info)
            window=native_window(bounds,info,check_cancel=reader.check_cancel); col,row,width,height=window
            if width*height>max_pixels: raise CanadaDEMError('Native 30 m terrain window exceeds the study cell budget')
            reader.guard(width*height*10)
            raster=stage/'elevation.tif'
            _run(['gdal_translate','-q','-ovr','NONE','-srcwin',*map(str,window),'-co','TILED=YES','-co','COMPRESS=DEFLATE','-co','PREDICTOR=3',url,str(raster)],check_cancel=reader.check_cancel,errors=errors)
            crop_info=json.loads(_run(['gdalinfo','-json',str(raster)],check_cancel=reader.check_cancel)); gt=_checked_info(crop_info)
            expected=[info['geoTransform'][0]+col*30,30,0,info['geoTransform'][3]-row*30,0,-30]
            if crop_info['size']!=[width,height] or gt!=expected: raise CanadaDEMError('Native MRDEM window grid changed during extraction')
            raw,mask=stage/'values.bin',stage/'mask.bin'
            _run(['gdal_translate','-q','-of','ENVI','-ot','Float32',str(raster),str(raw)],check_cancel=reader.check_cancel)
            _run(['gdal_translate','-q','-of','ENVI','-b','mask','-ot','Byte',str(raster),str(mask)],check_cancel=reader.check_cancel)
            order=re.search(r'byte order\s*=\s*([01])',raw.with_suffix('.hdr').read_text())
            if not order: raise CanadaDEMError('Numeric crop has no byte order')
            coverage=dem_arcgis._measure_cells(raw,mask,width*height,'<' if order[1]=='0' else '>')
            reader.check_cancel()
            source={'id':SOURCE_ID,'url':DTM_URL,'official_metadata_url':CATALOG_URL,'native_spacing_metres':30,'nominal_grid_spacing_metres':30,
                    'description':'NRCan MRDEM30 digital terrain model','attribution':ATTRIBUTION,'licence':'Open Government Licence – Canada',
                    'licence_metadata_url':'https://open.canada.ca/en/open-government-licence-canada','product':'DTM','native_crs':'EPSG:3979',
                    'vertical_datum':'CGVD2013 (EPSG:6647)','vertical_units':'metres','version':reader.version,'stac':{'id':item['id'],'datetime':item['properties'].get('datetime'),'updated':item['properties'].get('updated')},
                    'resolution_note':'Original 30 m EPSG:3979 DTM cells extracted by bounded, ETag-pinned HTTP ranges without resampling. CGVD2013 orthometric heights in metres. MRDEM blends downsampled lidar and modelled Copernicus terrain; 30 m grid spacing does not imply lidar detail or vertical accuracy.'}
            metadata={'created_at':dt.datetime.now(dt.timezone.utc).isoformat(),'source':source,'request':{'bbox_epsg4326':bounds,'native_window':window,'max_download_bytes':max_download_bytes,'max_pixels':max_pixels},
                      'processing':'Native DTM pixel window, no overview and no resampling; source NoData retained.',
                      'crop':{'file':'elevation.tif','size':[width,height],'pixels':width*height,'crs':crop_info['coordinateSystem'],'geotransform':gt,'pixel_spacing_source_crs_units':[30,30],
                              'bounds_source_crs':[gt[0],gt[3]-height*30,gt[0]+width*30,gt[3]],'resampling':'none','band_type':'Float32','nodata':-32767,**coverage,'file_bytes':raster.stat().st_size,'sha256':_sha(raster)},
                      'download':{'body_bytes':reader.downloaded,'reused_range_bytes':reader.reused_bytes,'max_response_bytes':MAX_RANGE_BYTES,'requests':reader.requests}}
            raster.replace(output/'elevation.tif'); _json(output/'metadata.json',metadata)
            return metadata
    finally:
        _json(output/'download-report.json',{'body_bytes':reader.downloaded,'reused_range_bytes':reader.reused_bytes,'version':reader.version,'requests':reader.requests})
