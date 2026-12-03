"""Bounded Mapterhorn Terrarium tile acquisition for numeric routing grids.

Retain the encoded tiles and checksums, decode metres, then crop on their
original Web Mercator lattice. Tile spacing is not native survey resolution.
"""
import array
import datetime as dt
import hashlib
import json
import math
from pathlib import Path
import sys
import time
import urllib.error

import dem_arcgis

SOURCE_ID = 'mapterhorn'
TILES = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'
ATTRIBUTION_URL = 'https://mapterhorn.com/attribution'
TILE_SIZE = 512
MAX_ZOOM = 15
MAX_TILES = 256
TILE_BYTES = 2 * 1024 ** 2
NODATA = -32768.0
WORLD = 2 * math.pi * dem_arcgis.RADIUS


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
    from contextlib import nullcontext
    from osgeo import gdal, osr
    gdal.UseExceptions()
    directory=Path(directory); directory.mkdir(parents=True,exist_ok=True)
    progress=progress or (lambda *args,**kwargs:None)
    guard=guard or (lambda *_:None)
    reserve=reserve or (lambda *_:nullcontext())
    selection=plan(bounds,max_pixels)
    identity={'bounds':selection['bounds'],'maxZoom':selection['zoom'],'encoding':'terrarium','tileSize':TILE_SIZE}
    metadata_file=directory/'metadata.json'
    if metadata_file.is_file():
        old=json.loads(metadata_file.read_text())
        if old.get('request')!=identity or old.get('source',{}).get('id')!=SOURCE_ID:
            raise ValueError('Retained Mapterhorn terrain belongs to another request')
        if (directory/'elevation.tif').is_file() and sha(directory/'elevation.tif')==old['crop']['sha256']:
            cached=tile_chunks(plan(bounds,max_pixels,max_zoom=old['zoom']),'ready')
            progress('download','Reusing checked Mapterhorn elevation tiles…',completed=len(cached),total=len(cached),reused=len(cached),activeDownloads=0,downloadWorkers=1,unit='tiles',chunks=cached)
            return old
    tiles_dir=directory/'tiles'; tiles_dir.mkdir(exist_ok=True)
    class Budget(dem_arcgis._HTTPBudget):
        observed=0
        def get(self, url, params, destination=None):
            total_limit=self.limit
            self.limit=min(total_limit,self.downloaded+TILE_BYTES)
            try:return super().get(url,params,destination)
            except dem_arcgis.ArcGISError as error:
                if isinstance(error.__cause__,urllib.error.HTTPError):raise error.__cause__
                raise
            finally:self.limit=total_limit
        def on_progress(self, record):
            delta=self.downloaded-self.observed;self.observed=self.downloaded
            if delta and on_bytes:on_bytes(delta)
            report()
    budget=Budget(max_download_bytes)
    srs=osr.SpatialReference(); srs.ImportFromEPSG(3857)
    reused=0
    chunks=[];last_report=0
    def report(force=False,message='Downloading Mapterhorn elevation tiles…'):
        nonlocal last_report
        if not force and time.monotonic()-last_report<.25:return
        last_report=time.monotonic()
        progress('download',message,completed=sum(chunk['state']=='ready' for chunk in chunks),total=len(chunks),
                 downloadedBytes=budget.downloaded,reused=reused,activeDownloads=sum(chunk['state']=='downloading' for chunk in chunks),
                 downloadWorkers=1,unit='tiles',chunks=[dict(chunk) for chunk in chunks])
    def acquire(zoom,x,y,index):
        nonlocal reused
        url=TILES.format(z=zoom,x=x,y=y)
        encoded=tiles_dir/f'{zoom}-{x}-{y}.webp'; proof_file=encoded.with_suffix('.json')
        valid=False
        if encoded.is_file() and proof_file.is_file():
            proof=json.loads(proof_file.read_text())
            valid=encoded.stat().st_size<=TILE_BYTES and proof.get('url')==url and proof.get('sha256')==sha(encoded) and proof.get('bytes')==encoded.stat().st_size
        if valid:
            reused+=1
        else:
            chunks[index]['state']='downloading';report(True)
            guard(TILE_BYTES)
            temporary=encoded.with_suffix('.part')
            try:
                with reserve(TILE_BYTES,'Mapterhorn elevation tile'):
                    budget.get(url,{},temporary)
                if temporary.stat().st_size>TILE_BYTES:raise ValueError('Mapterhorn tile exceeds its byte limit')
                temporary.replace(encoded)
                proof={'url':url,'sha256':sha(encoded),'bytes':encoded.stat().st_size,
                       'retrievedAt':dt.datetime.now(dt.timezone.utc).isoformat()}
                proof_file.write_text(json.dumps(proof)+'\n')
            finally:temporary.unlink(missing_ok=True)
        return encoded,proof
    # High zooms are sparse. Choose a complete common grid, only treating an
    # explicit 404 as absent coverage; service failures must not downgrade it.
    while True:
        acquired=[]
        zoom,spacing=selection['zoom'],selection['spacing']
        chunks=tile_chunks(selection);report(True)
        try:
            for index,(x,y) in enumerate(selection['tiles']):
                encoded,proof=acquire(zoom,x,y,index)
                acquired.append((x,y,encoded,proof))
                chunks[index]['state']='ready';report(True)
            break
        except urllib.error.HTTPError as error:
            chunks[index]['state']='unavailable' if error.code==404 else 'error';report(True)
            if error.code!=404 or zoom==0:raise
            selection=plan(bounds,max_pixels,max_zoom=zoom-1)
        except Exception:
            chunks[index]['state']='error';report(True);raise
    native_spacing=round(selection['groundSpacing'],6)
    decoded=[]; proofs=[]
    for x,y,encoded,proof in acquired:
        image=gdal.Open(str(encoded))
        if image is None or image.RasterXSize!=TILE_SIZE or image.RasterYSize!=TILE_SIZE or image.RasterCount not in (3,4):
            raise ValueError('Mapterhorn response is not a 512 × 512 RGB elevation tile')
        bands=[image.GetRasterBand(i).ReadRaster(buf_type=gdal.GDT_Byte) for i in range(1,image.RasterCount+1)]
        values=decode_bands(*bands)
        guard(len(values)*4+TILE_BYTES)
        output=tiles_dir/f'{zoom}-{x}-{y}.tif'
        tile=gdal.GetDriverByName('GTiff').Create(str(output),TILE_SIZE,TILE_SIZE,1,gdal.GDT_Float32,options=['COMPRESS=DEFLATE'])
        tile.SetProjection(srs.ExportToWkt())
        tile.SetGeoTransform([-WORLD/2+x*TILE_SIZE*spacing,spacing,0,WORLD/2-y*TILE_SIZE*spacing,0,-spacing])
        tile.GetRasterBand(1).SetNoDataValue(NODATA)
        tile.GetRasterBand(1).WriteRaster(0,0,TILE_SIZE,TILE_SIZE,values.tobytes(),buf_type=gdal.GDT_Float32)
        tile=None; image=None; decoded.append(str(output)); proofs.append(proof)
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
          'download':{'body_bytes':budget.downloaded,'maximum_bytes':max_download_bytes,'reused_tiles':reused}}
    temporary=metadata_file.with_suffix('.tmp');temporary.write_text(json.dumps(meta,indent=2)+'\n');temporary.replace(metadata_file)
    report(True,'Mapterhorn numeric elevation is ready')
    return meta
