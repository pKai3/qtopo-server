"""Bounded Mapterhorn Terrarium tile acquisition for numeric routing grids.

Retain the encoded tiles and checksums, decode metres, then crop on their
original Web Mercator lattice. Tile spacing is not native survey resolution.
"""
import array
from concurrent.futures import ThreadPoolExecutor, ProcessPoolExecutor, as_completed, wait, FIRST_COMPLETED
from contextlib import contextmanager, nullcontext
import datetime as dt
import hashlib
import json
import math
import multiprocessing
import os
from pathlib import Path
import threading
import time
import urllib.error

import dem_arcgis
from study_source_pool import pool_for_environment, source_acquired_at

SOURCE_ID = 'mapterhorn'
TILES = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'
ATTRIBUTION_URL = 'https://mapterhorn.com/attribution'
TILE_SIZE = 512
MAX_ZOOM = 15
MAX_TILES = 256
TILE_BYTES = 2 * 1024 ** 2
NODATA = -32768.0
WORLD = 2 * math.pi * dem_arcgis.RADIUS


def worker_counts(environment=None):
    environment = os.environ if environment is None else environment
    result = []
    for name, default, maximum in [('MAPTERHORN_DOWNLOAD_WORKERS', 8, 32),
                                    ('MAPTERHORN_DECODE_WORKERS', 4, 4)]:
        try:
            count = int(environment.get(name, default))
            if not 1 <= count <= maximum:
                raise ValueError()
        except (ValueError, TypeError) as error:
            raise ValueError(f'{name} must be an integer from 1 to {maximum}') from error
        result.append(count)
    return tuple(result)


class DownloadBudget:
    """Reserve bounded requests before starting them; settle to actual bytes.

    Each thread owns its HTTP client. Reservations prevent simultaneous reads
    from overspending the shared limit, including failed higher-zoom attempts.
    """
    def __init__(self, limit):
        self.limit = dem_arcgis._positive_int(limit, 'max_download_bytes')
        self.downloaded = self.settled = self.reserved = 0
        self.condition = threading.Condition()

    @contextmanager
    def request(self, reserve, on_bytes, report):
        with self.condition:
            while self.reserved and self.limit-self.settled-self.reserved < TILE_BYTES:
                self.condition.wait()
            allowance = min(TILE_BYTES, self.limit-self.settled-self.reserved)
            if allowance <= 0:
                raise ValueError('Mapterhorn download budget exhausted; checked tiles are retained for retry')
            self.reserved += allowance
        owner = self
        class Request(dem_arcgis._HTTPBudget):
            observed = 0
            def on_progress(self, record):
                delta = self.downloaded-self.observed
                self.observed = self.downloaded
                with owner.condition:
                    owner.downloaded += delta
                if delta and on_bytes:
                    on_bytes(delta)
                report()
        http = Request(allowance)
        try:
            with reserve(allowance, 'Mapterhorn elevation tile'):
                yield http
        except dem_arcgis.ArcGISError as error:
            if isinstance(error.__cause__, urllib.error.HTTPError):
                raise error.__cause__
            raise
        finally:
            with self.condition:
                self.settled += http.downloaded
                self.reserved -= allowance
                self.condition.notify_all()


def decode_tile(job):
    """A process owns its GDAL datasets and publishes one complete numeric tile."""
    from osgeo import gdal, osr
    gdal.UseExceptions()
    gdal.SetCacheMax(32 * 1024**2)
    gdal.SetConfigOption('GDAL_NUM_THREADS', '1')
    x, y, encoded, spacing = job
    encoded = Path(encoded)
    output = encoded.with_suffix('.tif')
    shared_pool=pool_for_environment()
    identity={'kind':'mapterhorn-decoded-v1','sourceSha256':sha(encoded),'x':x,'y':y,'spacing':spacing}
    if shared_pool and shared_pool.checkout(identity,output):
        return str(output)
    temporary = encoded.with_suffix('.part.tif')
    image = tile = None
    try:
        image = gdal.Open(str(encoded))
        if image is None or image.RasterXSize != TILE_SIZE or image.RasterYSize != TILE_SIZE or image.RasterCount not in (3, 4):
            raise ValueError('Mapterhorn response is not a 512 × 512 RGB elevation tile')
        bands = [image.GetRasterBand(i).ReadRaster(buf_type=gdal.GDT_Byte) for i in range(1, image.RasterCount+1)]
        values = decode_bands(*bands)
        srs = osr.SpatialReference(); srs.ImportFromEPSG(3857)
        tile = gdal.GetDriverByName('GTiff').Create(str(temporary), TILE_SIZE, TILE_SIZE, 1, gdal.GDT_Float32, options=['COMPRESS=DEFLATE'])
        tile.SetProjection(srs.ExportToWkt())
        tile.SetGeoTransform([-WORLD/2+x*TILE_SIZE*spacing, spacing, 0, WORLD/2-y*TILE_SIZE*spacing, 0, -spacing])
        tile.GetRasterBand(1).SetNoDataValue(NODATA)
        tile.GetRasterBand(1).WriteRaster(0, 0, TILE_SIZE, TILE_SIZE, values.tobytes(), buf_type=gdal.GDT_Float32)
        tile = image = None
        temporary.replace(output)
        if shared_pool:
            shared_pool.publish(identity,output)
        return str(output)
    finally:
        tile = image = None
        temporary.unlink(missing_ok=True)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def tile_chunks(selection,state='queued'):
    count=2**selection['zoom']
    latitude=lambda y:math.degrees(math.atan(math.sinh(math.pi*(1-2*y/count))))
    return [{'id':index,'bounds':[x/count*360-180,latitude(y+1),(x+1)/count*360-180,latitude(y)],'state':state}
            for index,(x,y) in enumerate(selection['tiles'])]


def plan(bounds, max_pixels=250_000_000, max_zoom=MAX_ZOOM):
    bounds = dem_arcgis._bbox(bounds)
    left, bottom, right, top = dem_arcgis._mercator(bounds)
    for zoom in range(max_zoom, -1, -1):
        spacing = WORLD / (TILE_SIZE * 2 ** zoom)
        # One-pixel halo covers the later rounded routing-grid reprojection.
        x0 = max(0, math.floor((left + WORLD / 2) / spacing) - 2)
        y0 = max(0, math.floor((WORLD / 2 - top) / spacing) - 2)
        x1 = min(TILE_SIZE * 2 ** zoom, math.ceil((right + WORLD / 2) / spacing) + 2)
        y1 = min(TILE_SIZE * 2 ** zoom, math.ceil((WORLD / 2 - bottom) / spacing) + 2)
        columns = range(x0 // TILE_SIZE, (x1 - 1) // TILE_SIZE + 1)
        rows = range(y0 // TILE_SIZE, (y1 - 1) // TILE_SIZE + 1)
        if len(columns)*len(rows) <= MAX_TILES and (x1-x0)*(y1-y0) <= max_pixels:
            tiles = [(x, y) for y in rows for x in columns]
            return {'zoom': zoom, 'tiles': tiles, 'window': [x0,y0,x1,y1], 'spacing': spacing,
                    'groundSpacing': spacing * math.cos(math.radians((bounds[1]+bounds[3])/2)),
                    'bounds': bounds}
    raise ValueError('Mapterhorn area exceeds the routing grid limit')


def decode_bands(red, green, blue, alpha=None):
    if len(red) != TILE_SIZE ** 2 or len(green) != len(red) or len(blue) != len(red) or alpha is not None and len(alpha) != len(red):
        raise ValueError('Mapterhorn tiles must contain 512 × 512 elevation pixels')
    values = array.array('f')
    for i, (r,g,b) in enumerate(zip(red,green,blue)):
        height = r * 256 + g + b / 256 - 32768
        if alpha is not None and alpha[i] == 0 or height == NODATA:
            height = NODATA
        elif not -12000 <= height <= 10000:
            raise ValueError('Mapterhorn tile contains an invalid terrain height')
        values.append(height)
    return values


def fetch_region(bounds, directory, *, max_download_bytes, max_pixels=250_000_000,
                 progress=None, guard=None, reserve=None, on_bytes=None):
    from osgeo import gdal
    gdal.UseExceptions()
    directory=Path(directory); directory.mkdir(parents=True,exist_ok=True)
    progress=progress or (lambda *args,**kwargs:None)
    guard=guard or (lambda *_:None)
    reserve=reserve or (lambda *_:nullcontext())
    download_workers, decode_workers = worker_counts()
    selection=plan(bounds,max_pixels)
    identity={'bounds':selection['bounds'],'maxZoom':selection['zoom'],'encoding':'terrarium','tileSize':TILE_SIZE}
    metadata_file=directory/'metadata.json'
    if metadata_file.is_file():
        old=json.loads(metadata_file.read_text())
        if old.get('request')!=identity or old.get('source',{}).get('id')!=SOURCE_ID:
            raise ValueError('Retained Mapterhorn terrain belongs to another request')
        if (directory/'elevation.tif').is_file() and sha(directory/'elevation.tif')==old['crop']['sha256']:
            cached=tile_chunks(plan(bounds,max_pixels,max_zoom=old['zoom']),'ready')
            progress('download','Reusing checked Mapterhorn elevation tiles…',completed=len(cached),total=len(cached),reused=len(cached),activeDownloads=0,downloadWorkers=download_workers,unit='tiles',chunks=cached)
            return old
    tiles_dir=directory/'tiles'; tiles_dir.mkdir(exist_ok=True)
    shared_pool=pool_for_environment()
    budget=DownloadBudget(max_download_bytes)
    reused=0
    chunks=[];last_report=0
    report_lock=threading.RLock()
    stopped=threading.Event()
    def report(force=False,message='Downloading Mapterhorn elevation tiles…'):
        nonlocal last_report
        with report_lock:
            if not force and time.monotonic()-last_report<.25:return
            last_report=time.monotonic()
            progress('download',message,completed=sum(chunk['state']=='ready' for chunk in chunks),total=len(chunks),
                     downloadedBytes=budget.downloaded,reused=reused,activeDownloads=sum(chunk['state']=='downloading' for chunk in chunks),
                     downloadWorkers=download_workers,unit='tiles',chunks=[dict(chunk) for chunk in chunks])
    def acquire(zoom,x,y,index):
        nonlocal reused
        url=TILES.format(z=zoom,x=x,y=y)
        encoded=tiles_dir/f'{zoom}-{x}-{y}.webp'; proof_file=encoded.with_suffix('.json')
        valid=False
        if encoded.is_file() and proof_file.is_file():
            proof=json.loads(proof_file.read_text())
            valid=encoded.stat().st_size<=TILE_BYTES and proof.get('url')==url and proof.get('sha256')==sha(encoded) and proof.get('bytes')==encoded.stat().st_size
        shared_record=shared_pool.describe({'kind':'mapterhorn-tile','url':url}) if not valid and shared_pool else None
        if not valid and shared_record and shared_pool.checkout({'kind':'mapterhorn-tile','url':url},encoded,expected_record=shared_record):
            if encoded.stat().st_size>TILE_BYTES:
                raise ValueError('Shared Mapterhorn tile exceeds its byte limit')
            proof={'url':url,'sha256':sha(encoded),'bytes':encoded.stat().st_size,
                   'retrievedAt':dt.datetime.now(dt.timezone.utc).isoformat()}
            proof['sourceModifiedAt']=shared_record['createdAt'] if shared_record['sha256']==proof['sha256'] else 0
            proof_file.write_text(json.dumps(proof)+'\n');valid=True
        if valid:
            with report_lock:reused+=1
        else:
            if stopped.is_set():return None
            temporary=encoded.with_suffix('.part')
            try:
                # Include all concurrent temporary bodies in the disk guard.
                guard(download_workers*TILE_BYTES)
                with budget.request(reserve,on_bytes,report) as http:
                    if stopped.is_set():return None
                    with report_lock:
                        chunks[index]['state']='downloading';report(True)
                    http.get(url,{},temporary)
                if temporary.stat().st_size>TILE_BYTES:raise ValueError('Mapterhorn tile exceeds its byte limit')
                temporary.replace(encoded)
                proof={'url':url,'sha256':sha(encoded),'bytes':encoded.stat().st_size,
                       'retrievedAt':dt.datetime.now(dt.timezone.utc).isoformat()}
                proof_file.write_text(json.dumps(proof)+'\n')
            finally:temporary.unlink(missing_ok=True)
        with report_lock:
            chunks[index]['state']='ready';report(True)
        return x,y,encoded,proof
    # High zooms are sparse. Drain every in-flight request before switching
    # grids; a concurrent service failure must never be mistaken for absence.
    while True:
        zoom,spacing=selection['zoom'],selection['spacing']
        chunks=tile_chunks(selection);stopped.clear();report(True)
        acquired=[None]*len(selection['tiles']);errors=[]
        def download(index,x,y):
            if stopped.is_set():return None
            try:return acquire(zoom,x,y,index)
            except Exception as error:
                stopped.set()
                with report_lock:
                    chunks[index]['state']='unavailable' if isinstance(error,urllib.error.HTTPError) and error.code==404 else 'error'
                    report(True)
                raise
        with ThreadPoolExecutor(max_workers=download_workers) as pool:
            futures={pool.submit(download,index,x,y):index for index,(x,y) in enumerate(selection['tiles'])}
            for future in as_completed(futures):
                try:acquired[futures[future]]=future.result()
                except Exception as error:errors.append(error)
        if not errors:break
        failure=next((error for error in errors if not isinstance(error,urllib.error.HTTPError) or error.code!=404),None)
        if failure is not None:raise failure
        if zoom==0:raise errors[0]
        selection=plan(bounds,max_pixels,max_zoom=zoom-1)
    native_spacing=round(selection['groundSpacing'],6)
    proofs=[proof for x,y,encoded,proof in acquired]
    jobs=[(x,y,str(encoded),spacing) for x,y,encoded,proof in acquired]
    decode_workers=min(decode_workers,len(jobs))
    decoded=[None]*len(jobs)
    completed=0
    def decoding_progress():
        progress('processing','Decoding Mapterhorn elevation tiles…',completed=completed,total=len(jobs),
                 processingWorkers=decode_workers,unit='tiles',downloadedBytes=budget.downloaded,
                 activeDownloads=0,downloadWorkers=download_workers)
    guard(decode_workers*(TILE_SIZE**2*4+TILE_BYTES))
    decoding_progress()
    if decode_workers==1:
        for index,job in enumerate(jobs):
            guard(TILE_SIZE**2*4+TILE_BYTES)
            decoded[index]=decode_tile(job);completed+=1;decoding_progress()
    else:
        # Spawn rather than fork GDAL state. Processes also bypass the Python
        # GIL during the per-pixel Terrarium validation and conversion loop.
        with ProcessPoolExecutor(max_workers=decode_workers,mp_context=multiprocessing.get_context('spawn')) as pool:
            futures={}
            next_job=0
            try:
                while next_job<len(jobs) or futures:
                    while next_job<len(jobs) and len(futures)<decode_workers:
                        guard(decode_workers*(TILE_SIZE**2*4+TILE_BYTES))
                        futures[pool.submit(decode_tile,jobs[next_job])]=next_job
                        next_job+=1
                    done,_=wait(futures,return_when=FIRST_COMPLETED)
                    for future in done:
                        decoded[futures.pop(future)]=future.result();completed+=1
                        decoding_progress()
            except Exception:
                for future in futures:future.cancel()
                raise
    if shared_pool:
        for x,y,encoded,proof in acquired:
            shared_pool.publish({'kind':'mapterhorn-tile','url':proof['url']},encoded,proof['sha256'],acquired_at=source_acquired_at(proof))
    progress('processing','Assembling Mapterhorn elevation grid…',completed=completed,total=len(jobs),
             processingWorkers=1,unit='tiles',activeDownloads=0,downloadWorkers=download_workers)
    vrt=gdal.BuildVRT(str(directory/'tiles.vrt'),decoded)
    x0,y0,x1,y1=selection['window']
    guard((x1-x0)*(y1-y0)*4)
    result=gdal.Translate(str(directory/'elevation.part.tif'),vrt,format='GTiff',
        projWin=[-WORLD/2+x0*spacing,WORLD/2-y0*spacing,-WORLD/2+x1*spacing,WORLD/2-y1*spacing],
        outputType=gdal.GDT_Float32,creationOptions=['COMPRESS=DEFLATE'])
    crop={'size':[result.RasterXSize,result.RasterYSize],'geotransform':list(result.GetGeoTransform()),'nodata':NODATA}
    result=None;vrt=None
    (directory/'elevation.part.tif').replace(directory/'elevation.tif')
    crop['sha256']=sha(directory/'elevation.tif')
    source={'id':SOURCE_ID,'description':'Mapterhorn elevation tiles','url':'https://tiles.mapterhorn.com/tilejson.json',
            'official_metadata_url':'https://mapterhorn.com/data-access/','nominal_grid_spacing_metres':native_spacing,
            'resolution_kind':'tile-grid','licence':'Source-specific open-data licences; see Mapterhorn attribution',
            'attribution':'Mapterhorn and contributors — '+ATTRIBUTION_URL,
            'resolution_note':f'{native_spacing:g} m tile grid at the area centre (zoom {zoom}); underlying DEM resolution varies: 30 m globally, finer where contributed. This is resampled elevation, not a claim of native survey resolution or uniform bare-earth coverage.',
            'coverage_note':'Decoded Terrarium heights in metres; transparent and -32768 pixels remain nodata. Source-specific vertical datums may differ.'}
    meta={'request':identity,'source':source,'crop':crop,'zoom':zoom,'tiles':proofs,
          'download':{'body_bytes':budget.downloaded,'maximum_bytes':max_download_bytes,'reused_tiles':reused,'workers':download_workers},
          'processing':{'decode_workers':decode_workers,'assembly_workers':1}}
    temporary=metadata_file.with_suffix('.tmp');temporary.write_text(json.dumps(meta,indent=2)+'\n');temporary.replace(metadata_file)
    report(True,'Mapterhorn numeric elevation is ready')
    return meta
