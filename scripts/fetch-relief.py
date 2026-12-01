#!/usr/bin/env python3
"""One bounded, resumable DEM tile acquisition; never called on a render thread."""
import argparse
import contextlib
import hashlib
import fcntl
import importlib.util
import json
import math
import os
import secrets
from pathlib import Path
import time

import numpy as np
from osgeo import gdal
import dem_arcgis as arc

spec = importlib.util.spec_from_file_location('prepare_relief', Path(__file__).with_name('prepare-relief.py'))
relief = importlib.util.module_from_spec(spec); spec.loader.exec_module(relief)
QLD_DISPLAY_URL = 'https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/QldDem/ImageServer'
VERSION = 1
HALO = 2
SIZE = 256 + 2*HALO
MAX_EXPORT_ATTEMPTS = 16


def read_values(data):
    band=data.GetRasterBand(1); values=band.ReadAsArray()
    valid=np.isfinite(values)&(values!=-9999)&(band.GetMaskBand().ReadAsArray()>0)
    samples=values[valid]
    collapsed=bool(samples.size and np.ptp(samples)>100 and np.mean((samples==samples.min())|(samples==samples.max()))>.5)
    return values,valid,collapsed


def plan_tile(z, x, y):
    cell = 2*relief.HALF / 2**z / 256
    left, top = -relief.HALF+x*256*cell, relief.HALF-y*256*cell
    return {'size': [SIZE, SIZE], 'spacing': [cell, cell],
            'bounds': [left-HALO*cell, top-(256+HALO)*cell, left+(256+HALO)*cell, top+HALO*cell]}


def choose_surveys(features):
    candidates = []
    for feature in features:
        try: candidate = arc._candidate(feature.get('attributes', {}))
        except arc.ArcGISError: continue
        # A fine display grid cannot turn coarse SRTM or a DSM into a LiDAR DTM.
        if candidate['attributes'].get('is_public') == 1 and candidate['native_spacing_metres'] <= 5:
            candidates.append(candidate)
    return sorted(candidates, key=lambda s: (s['native_spacing_metres'], -(s['year'] or 0), s['raster_id']))[:3]


def directory_bytes(root):
    total=0
    for p in root.rglob('*'):
        try:
            if p.is_file() and not p.is_symlink():total+=p.stat().st_size
        except FileNotFoundError:pass  # A concurrent atomic publication moved its temporary file.
    return total


def retained_usage(args):
    # The server's shared cleaner accounts for the whole cache once. Walking it
    # from every parallel worker makes preparation slower as coverage grows.
    return {} if getattr(args,'managed_cache',False) else {'retainedBytes':directory_bytes(args.root)}


@contextlib.contextmanager
def locked(file):
    file.parent.mkdir(parents=True,exist_ok=True)
    with file.open('a') as stream:
        started=time.monotonic();deadline=started+30
        while True:
            try:fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB);break
            except BlockingIOError:
                if time.monotonic()>deadline:raise RuntimeError('Timed out waiting for shared DEM block')
                time.sleep(.05)
        try:yield time.monotonic()-started
        finally:fcntl.flock(stream,fcntl.LOCK_UN)


def fetch_tile(args,http=None):
    with locked(args.root/'locks'/f'{args.provider}-{args.z}-{args.x}-{args.y}.lock'):
        return fetch_locked(args,http)


def fetch_locked(args, http=None):
    began=time.monotonic();timings={'metadataSeconds':0,'exportSeconds':0,'retryDelaySeconds':0,'sharedWaitSeconds':0}
    root = args.root.resolve(); root.mkdir(parents=True, exist_ok=True)
    if getattr(args,'stage','all')=='render':return render_downloaded(args,root,began)
    before = 0 if getattr(args,'managed_cache',False) else directory_bytes(root)
    def guard(extra=0):
        relief.space(root, args.min_free_bytes, extra)
        if before + args.max_download_bytes + extra > args.max_retained_bytes:
            raise RuntimeError('retained-limit')
    guard(4*1024**2)
    http = http or arc._HTTPBudget(args.max_download_bytes)
    block = getattr(args,'block',False)
    mosaic = args.provider == 'qld' and getattr(args, 'qld_source', 'survey') == 'mosaic'
    service_url = (QLD_DISPLAY_URL if mosaic else arc.QLD_URL) if args.provider == 'qld' else arc.NSW_URL
    cache = root / 'metadata'; cache.mkdir(exist_ok=True)
    def metadata(key, url, params):
        target = cache / (key + '.json')
        with locked(cache/(key+'.lock')) as waited:
            timings['sharedWaitSeconds']+=waited
            if target.exists() and time.time()-target.stat().st_mtime < 86400:
                return json.loads(target.read_text())
            guard()
            started=time.monotonic()
            try:value = http.json(url, params)
            finally:timings['metadataSeconds']+=time.monotonic()-started
            relief.atomic_json(target, value)
            return value
    service = metadata(args.provider+('-mosaic-service' if mosaic else '-service'), service_url, {})
    arc._service_crs(service)
    if service.get('pixelType') != 'F32' or service.get('bandCount') != 1:
        raise ValueError('Expected a numeric single-band elevation service')
    unit = service.get('heightModelInfo', {}).get('heightUnit')
    # QLD omits heightModelInfo. Metre heights are the explicit contract for
    # its configured public ground DEM products; keep that distinction in
    # provenance, and reject conflicting units. NSW declares its height unit.
    if (unit is not None and unit != 'meter') or (args.provider == 'nsw' and unit != 'meter'):
        raise ValueError('Elevation service does not match the metre-height source contract')
    plan = plan_tile(args.z, args.x, args.y)
    bbox = arc._geographic(plan['bounds'])
    if args.provider == 'qld' and not mosaic:
        # Cache discovery for an ancestor tile plus a small geographic halo.
        # Selection is still checked by the returned pixel masks, never inferred
        # as full coverage merely because a survey footprint intersects.
        level = min(10, args.z); shift = args.z-level
        ancestor = plan_tile(level, args.x >> shift, args.y >> shift)
        query = {**arc._spatial_query(arc._geographic(ancestor['bounds'])),
                 'where': 'category = 1 AND product_type IN (8,13) AND res_type = 1 AND is_public = 1 AND res_value <= 5',
                 'outFields': '*', 'returnGeometry': 'true', 'outSR': '4326'}
        catalogue = metadata(f'qld-{level}-{args.x >> shift}-{args.y >> shift}', service_url+'/query', query)
        # Filter the larger catalogue to this tile's footprint before choosing
        # the three finest/newest surveys. Geometry envelopes are conservative;
        # holes and overlaps are resolved using numeric validity masks below.
        features = []
        for feature in catalogue.get('features', []):
            points = [p for ring in feature.get('geometry', {}).get('rings', []) for p in ring]
            if not points: continue
            w,s,e,n = min(p[0] for p in points), min(p[1] for p in points), max(p[0] for p in points), max(p[1] for p in points)
            if w < bbox[2] and e > bbox[0] and s < bbox[3] and n > bbox[1]: features.append(feature)
        surveys = choose_surveys(features)
    elif not mosaic:
        surveys = [{'raster_id': None, 'title': 'NSW 5 m elevation', 'native_spacing_metres': 5, 'metadata_url': arc.NSW_URL}]
    else:
        surveys = [{'raster_id':None,'title':'Queensland ground elevation mosaic',
                    'native_spacing_metres':None,'metadata_url':QLD_DISPLAY_URL,
                    'native_spacing_note':'Publisher mosaic: 0.5/1 m LiDAR where available; 30 m SRTM and coastal bathymetry elsewhere. Display spacing is not source resolution.'}]
    target = root / ('blocks' if block else 'sources') / args.provider / str(args.z) / str(args.x) / str(args.y)
    target.mkdir(parents=True, exist_ok=True)
    def numeric_export(name, survey, export_plan, native=False):
        raster_id = survey['raster_id']
        # NSW's advertised 5 m Web Mercator grid is not the original DEM grid.
        # Nearest-neighbour export introduces repeated rows/columns during the
        # service's reprojection, which hillshade exposes as a rectangular grid.
        nearest = native and args.provider == 'qld'
        sampling = ('aligned-native-service-grid' if nearest else
                    'aligned-service-grid-bilinear' if native else 'display-resample')
        record_file = target / (name+'.json')
        params = {'f':'image', 'bbox':','.join(map(str,export_plan['bounds'])), 'bboxSR':3857, 'imageSR':3857,
                  'size':','.join(map(str,export_plan['size'])), 'adjustAspectRatio':'false',
                  'format':'tiff', 'compression':'LZ77', 'pixelType':'F32', 'noData':-9999,
                  'interpolation':'RSP_NearestNeighbor' if nearest else 'RSP_BilinearInterpolation',
                  'renderingRule':json.dumps({'rasterFunction':'None'})}
        if raster_id is not None: params['mosaicRule'] = json.dumps({'mosaicMethod':'esriMosaicLockRaster','lockRasterIds':[raster_id]})
        saved = json.loads(record_file.read_text()) if record_file.exists() else None
        digest = saved.get('sha256','') if isinstance(saved,dict) else ''
        raster = target / (name+'-'+digest+'.tif') if len(digest)==64 and all(c in '0123456789abcdef' for c in digest) else None
        reusable = (saved and raster is not None and raster.exists() and digest == relief.sha(raster)
                    and saved.get('parameters') == params and saved.get('service') == service_url
                    and time.time()-saved.get('fetchedAt',0) < 7*86400)
        if reusable:
            data=gdal.Open(str(raster)); arc._checked_raster(gdal.Info(data,format='json'),export_plan)
            # Previous versions retained broken exports before checking values.
            # Never let that local response poison every later retry.
            if not read_values(data)[2]: return data,{**saved,'file':str(raster.relative_to(root))}
            data=None
        attempts = MAX_EXPORT_ATTEMPTS if args.provider == 'qld' else 1
        for attempt in range(attempts):
            guard()
            temporary = target / (name+'.tif.tmp')
            # A rejected response must also bypass any intermediary URL cache.
            # The nonce is not an elevation parameter and is excluded from the
            # reusable grid identity; preserve the exact request in provenance.
            request_params={**params,'_qtopo_retry':secrets.token_hex(12)} if attempt or reusable else params
            started=time.monotonic()
            try:http.get(service_url+'/exportImage', request_params, temporary)
            finally:timings['exportSeconds']+=time.monotonic()-started
            data = gdal.Open(str(temporary))
            arc._checked_raster(gdal.Info(data,format='json'),export_plan)
            if data.GetMetadataItem('COMPRESSION','IMAGE_STRUCTURE') not in ('LZW','DEFLATE'):
                raise ValueError('Elevation export did not use the required lossless TIFF compression')
            collapsed = read_values(data)[2]
            data = None
            digest = relief.sha(temporary); raster = target / (name+'-'+digest+'.tif')
            os.replace(temporary,raster)
            saved = {'sha256':digest,'parameters':params,'requestParameters':request_params,'fetchedAt':time.time(),'survey':survey,
                     'service':service_url,'copyright':service.get('copyrightText'),
                     'licence':'CC BY-NC 4.0; individual survey terms may differ' if args.provider=='qld' and not mosaic else 'Publisher service terms; exact licence not verified',
                     'licenceMetadataUrl':arc.QLD_LICENCE_URL if args.provider=='qld' and not mosaic else service_url,
                     'verticalUnits':'metres',
                     'verticalUnitsEvidence':'service heightModelInfo.heightUnit' if unit else 'Configured QLD ground elevation metre-height contract (service omits heightModelInfo)',
                     'exportSpacingProjectedMetres':export_plan['spacing'],
                     'sampling':sampling,
                     'validation':'rejected-collapsed-extrema' if collapsed else 'numeric-grid-and-values-checked',
                     'processing':('Nearest-neighbour numeric export on the survey service native grid; original survey CRS may differ; nodata remains masked.' if nearest else
                                   'Bilinear numeric export on the published NSW 5 projected-metre service grid, not original native survey pixels; nodata remains masked.' if native else
                                   'Bilinear numeric service export at display resolution, not native survey pixels; nodata remains masked.')}
            # Preserve rejected source bytes for diagnosis, but only promote a
            # validated export to the reusable pointer. Attempts and transferred
            # bytes remain bounded by both this loop and the worker job budget.
            relief.atomic_json(raster.with_suffix('.json'),saved)
            if collapsed:
                if attempt+1 == attempts:
                    raise ValueError('Elevation export collapsed to extreme values after bounded fresh downloads; refusing false relief')
                time.sleep(.1);timings['retryDelaySeconds']+=.1
                continue
            relief.atomic_json(record_file,saved)
            data = gdal.Open(str(raster))
            return data,{**saved,'file':str(raster.relative_to(root))}

    if block:
        return prepare_block(args,root,target,plan,surveys,service,mosaic,metadata,numeric_export,http,timings,began)

    elevation = np.full((SIZE,SIZE),np.nan,dtype='float32')
    source_records = []
    for survey in surveys:
        if np.isfinite(elevation).all():break
        name='qld-ground-mosaic' if mosaic else str(survey['raster_id']) if args.provider=='qld' else 'nsw-5m'
        data,saved=numeric_export(name,survey,plan)
        values,valid,collapsed=read_values(data)
        if collapsed:raise ValueError('Elevation export collapsed to extreme values; refusing false relief')
        use=valid&~np.isfinite(elevation);elevation[use]=values[use]
        source_records.append({**saved,'usedPixels':int(use.sum())});data=None

    valid = np.isfinite(elevation)
    result = {'format':VERSION, 'provider':args.provider, 'tile':[args.z,args.x,args.y],
              'downloadedBytes':http.downloaded, 'sources':source_records, 'bounds':bbox,
              'validPixels':int(valid[HALO:-HALO,HALO:-HALO].sum()), 'state':'ready' if valid.any() else 'empty'}
    if valid.any():
        # Directly shade this globally aligned grid, retaining the halo until
        # after the derivative. Never transform missing cells into zero height.
        dem = gdal.GetDriverByName('MEM').Create('',SIZE,SIZE,1,gdal.GDT_Float32)
        dem.SetProjection('EPSG:3857')
        dem.SetGeoTransform([plan['bounds'][0],plan['spacing'][0],0,plan['bounds'][3],0,-plan['spacing'][1]])
        dem.GetRasterBand(1).SetNoDataValue(float('nan')); dem.GetRasterBand(1).WriteArray(elevation)
        zfactor = 1/math.cos(math.radians((bbox[1]+bbox[3])/2))
        hill = gdal.DEMProcessing('',dem,'hillshade',format='MEM',scale=1,zFactor=zfactor,multiDirectional=True,computeEdges=False).ReadAsArray()
        complete = valid.copy()
        for dy in (-1,0,1):
            for dx in (-1,0,1): complete &= np.roll(np.roll(valid,dy,axis=0),dx,axis=1)
        rgba = np.zeros((256,256,4),dtype='uint8')
        alpha = np.where(complete & (hill>0),np.clip((181.0-hill)*0.55,0,90),0).astype('uint8')
        rgba[:,:,3] = alpha[HALO:-HALO,HALO:-HALO]
        output = target/'hillshade.png'; output.write_bytes(relief.png(rgba))
        result.update(png=str(output.relative_to(root)), sha256=relief.sha(output), zfactor=zfactor)
    result.update(retained_usage(args))
    relief.atomic_json(target/'result.json',result)
    return result


def split_plan(plan,service):
    # Local block assembly may exceed one export. Every network window stays
    # within publisher dimensions and below the 10 MiB response limit.
    width=min(1280,int(service['maxImageWidth']));height=min(1280,int(service['maxImageHeight']))
    if width<1 or height<1:raise ValueError('Invalid export dimensions')
    dx,dy=plan['spacing'];left,bottom,right,top=plan['bounds'];w,h=plan['size']
    for row in range(0,h,height):
        for col in range(0,w,width):
            rw,rh=min(width,w-col),min(height,h-row)
            yield {'size':[rw,rh],'spacing':[dx,dy],
                   'bounds':[left+col*dx,top-(row+rh)*dy,left+(col+rw)*dx,top-row*dy]}


def warp_grid(data,plan,mask=False):
    return gdal.Warp('',data,format='MEM',dstSRS='EPSG:3857',outputBounds=plan['bounds'],
                     width=plan['size'][0],height=plan['size'][1],resampleAlg='min' if mask else 'bilinear',
                     outputType=gdal.GDT_Byte if mask else gdal.GDT_Float32,
                     dstNodata=0 if mask else float('nan'),multithread=False)


def prepare_block(args,root,target,plan,surveys,service,mosaic,metadata,numeric_export,http,timings,began):
    native=args.provider=='qld' and not mosaic and args.z==15
    service_grid=native or (args.provider=='nsw' and args.z==13)
    display={'bounds':plan['bounds'],'size':[n*4 for n in plan['size']], 'spacing':[v/4 for v in plan['spacing']]}
    datasets=[];source_records=[];keep=[];covered=np.zeros(tuple(reversed(display['size'])),dtype=bool)
    for survey in surveys:
        name='qld-ground-mosaic' if mosaic else str(survey['raster_id']) if args.provider=='qld' else 'nsw-5m'
        export_plan=display
        if service_grid:
            info=metadata('qld-survey-'+name,arc.QLD_URL+'/'+name+'/info',{}) if args.provider=='qld' else service
            # Plan a bounded local mosaic, then split against the actual service
            # dimensions. Never silently lower the source sample resolution.
            export_plan=arc._grid_plan(arc._geographic(plan['bounds']),info,
                                      {**service,'maxImageWidth':8192,'maxImageHeight':8192},8*1024**2)
        pieces=[];masks=[]
        for i,piece_plan in enumerate(split_plan(export_plan,service)):
            suffix='-native-' if native else '-service-' if service_grid else '-display-'
            data,saved=numeric_export(name+suffix+str(i),survey,piece_plan,service_grid)
            values,valid,collapsed=read_values(data)
            mask=gdal.GetDriverByName('MEM').Create('',data.RasterXSize,data.RasterYSize,1,gdal.GDT_Byte)
            mask.SetProjection(data.GetProjection());mask.SetGeoTransform(data.GetGeoTransform())
            mask.GetRasterBand(1).WriteArray(valid.astype('uint8'))
            pieces.append(data);masks.append(mask);keep.extend([data,mask])
            source_records.append({**saved,'validPixels':int(valid.sum())})
        if pieces:
            dem,mask=gdal.BuildVRT('',pieces),gdal.BuildVRT('',masks)
            datasets.append((dem,mask))
            covered|=(warp_grid(mask,display,True).ReadAsArray()>0)&np.isfinite(warp_grid(dem,display).ReadAsArray())
            if covered.all():break
    if getattr(args,'stage','all')=='download':
        timings['totalSeconds']=time.monotonic()-began
        timings['localPreparationSeconds']=max(0,timings['totalSeconds']-sum(timings[k] for k in ['metadataSeconds','exportSeconds','retryDelaySeconds','sharedWaitSeconds']))
        result={'format':2,'state':'downloaded','provider':args.provider,'block':[args.z,args.x,args.y],
                'sources':source_records,'downloadedBytes':http.downloaded,'nativeGrid':native,'timings':timings}
        relief.atomic_json(target/'download.json',result)
        return result
    return render_block(args,root,target,datasets,source_records,native,http.downloaded,timings,began)


def render_downloaded(args,root,began):
    target=root/'blocks'/args.provider/str(args.z)/str(args.x)/str(args.y)
    saved=json.loads((target/'download.json').read_text())
    if saved.get('provider')!=args.provider or saved.get('block')!=[args.z,args.x,args.y] or saved.get('state')!='downloaded':
        raise ValueError('Wrong prepared elevation block')
    groups={};keep=[]
    for source in saved['sources']:
        file=(root/source['file']).resolve()
        if not file.is_relative_to(target.resolve()) or relief.sha(file)!=source['sha256']:
            raise ValueError('Prepared elevation checksum or path mismatch')
        data=gdal.Open(str(file));values,valid,collapsed=read_values(data)
        if collapsed:raise ValueError('Prepared elevation collapsed to extreme values')
        mask=gdal.GetDriverByName('MEM').Create('',data.RasterXSize,data.RasterYSize,1,gdal.GDT_Byte)
        mask.SetProjection(data.GetProjection());mask.SetGeoTransform(data.GetGeoTransform());mask.GetRasterBand(1).WriteArray(valid.astype('uint8'))
        group=groups.setdefault(source['survey']['raster_id'],([],[]));group[0].append(data);group[1].append(mask);keep.extend([data,mask])
    datasets=[(gdal.BuildVRT('',dems),gdal.BuildVRT('',masks)) for dems,masks in groups.values()]
    timings={'metadataSeconds':0,'exportSeconds':0,'retryDelaySeconds':0,'sharedWaitSeconds':0}
    result=render_block(args,root,target,datasets,saved['sources'],saved['nativeGrid'],saved['downloadedBytes'],timings,began)
    result['transferredBytes']=0
    for key,value in saved['timings'].items():result['timings'][key]=round(result['timings'].get(key,0)+value,4)
    relief.atomic_json(target/'result.json',result)
    return result


def render_block(args,root,target,datasets,source_records,native,downloaded,timings,began):
    rendered=[]
    order=[(z,x,y) for z in range(max(12,args.z),args.z+3)
           for x in range(args.x*2**(z-args.z),(args.x+1)*2**(z-args.z))
           for y in range(args.y*2**(z-args.z),(args.y+1)*2**(z-args.z))]
    focus=[tuple(t) for t in json.loads(getattr(args,'focus','[]'))]
    wanted=set(focus)
    order.sort(key=lambda t:(0 if t in wanted else 1, 0 if focus and t[0]==focus[-1][0] else 1, t))
    for z,x,y in order:
        tile_plan=plan_tile(z,x,y);elevation=np.full((SIZE,SIZE),np.nan,dtype='float32')
        for dem,mask in datasets:
            warped=warp_grid(dem,tile_plan);values=warped.ReadAsArray()
            valid=np.isfinite(values)&(warp_grid(mask,tile_plan,True).ReadAsArray()>0)
            use=valid&~np.isfinite(elevation);elevation[use]=values[use]
            if np.isfinite(elevation).all():break
        valid=np.isfinite(elevation);pixels=int(valid[HALO:-HALO,HALO:-HALO].sum())
        tile={'tile':[z,x,y],'validPixels':pixels,'state':'ready' if pixels else 'empty'}
        if pixels:
            dem=gdal.GetDriverByName('MEM').Create('',SIZE,SIZE,1,gdal.GDT_Float32)
            dem.SetProjection('EPSG:3857');dem.SetGeoTransform([tile_plan['bounds'][0],tile_plan['spacing'][0],0,tile_plan['bounds'][3],0,-tile_plan['spacing'][1]])
            dem.GetRasterBand(1).SetNoDataValue(float('nan'));dem.GetRasterBand(1).WriteArray(elevation)
            bbox=arc._geographic(tile_plan['bounds']);zfactor=1/math.cos(math.radians((bbox[1]+bbox[3])/2))
            hill=gdal.DEMProcessing('',dem,'hillshade',format='MEM',scale=1,zFactor=zfactor,multiDirectional=True,computeEdges=False).ReadAsArray()
            complete=valid.copy()
            for dy in (-1,0,1):
                for dx in (-1,0,1):complete&=np.roll(np.roll(valid,dy,axis=0),dx,axis=1)
            rgba=np.zeros((256,256,4),dtype='uint8')
            rgba[:,:,3]=np.where(complete&(hill>0),np.clip((181.0-hill)*.55,0,90),0).astype('uint8')[HALO:-HALO,HALO:-HALO]
            output=target/f'{z}-{x}-{y}.png';output.write_bytes(relief.png(rgba))
            tile.update(png=str(output.relative_to(root)),sha256=relief.sha(output))
        rendered.append(tile)
        if getattr(args,'progress',None) and (len(rendered)==1 or len(rendered)%4==0):
            relief.atomic_json(args.progress,{'tiles':rendered})
    rendered.sort(key=lambda t:tuple(t['tile']))
    result={'format':2,'state':'ready' if any(t['state']=='ready' for t in rendered) else 'empty',
            'provider':args.provider,'block':[args.z,args.x,args.y],'tiles':rendered,'sources':source_records,
            'downloadedBytes':downloaded,**retained_usage(args),'nativeGrid':native}
    timings['totalSeconds']=time.monotonic()-began
    timings['localPreparationSeconds']=max(0,timings['totalSeconds']-sum(timings[k] for k in ['metadataSeconds','exportSeconds','retryDelaySeconds','sharedWaitSeconds']))
    result['timings']={k:round(v,4) for k,v in timings.items()}
    relief.atomic_json(target/'result.json',result)
    return result


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--provider',choices=['qld','nsw'],required=True)
    p.add_argument('--block',action='store_true')
    p.add_argument('--progress',type=Path)
    p.add_argument('--focus',default='[]')
    p.add_argument('--stage',choices=['all','download','render'],default='all')
    p.add_argument('--managed-cache',action='store_true',help='Server owns shared cache accounting and eviction')
    p.add_argument('--qld-source',choices=['survey','mosaic'],default='survey')
    for key in ('z','x','y'): p.add_argument('--'+key,type=int,required=True)
    p.add_argument('--root',type=Path,required=True)
    p.add_argument('--result',type=Path,required=True)
    p.add_argument('--max-download-bytes',type=int,default=32*1024**2)
    p.add_argument('--max-retained-bytes',type=int,default=8*1024**3)
    p.add_argument('--min-free-bytes',type=int,default=5*1024**3)
    args=p.parse_args()
    if args.block and not 10<=args.z<=(15 if args.provider=='qld' else 13): p.error('Invalid block zoom')
    if not (10 if args.block else 12)<=args.z<=17 or not 0<=args.x<2**args.z or not 0<=args.y<2**args.z: p.error('Invalid terrain tile')
    with contextlib.suppress(OSError): os.nice(10)
    http=arc._HTTPBudget(args.max_download_bytes)
    try: result=fetch_tile(args,http)
    except Exception as error:
        result={'format':1,'state':'error','message':str(error)[:1000],'downloadedBytes':http.downloaded,**retained_usage(args)}
    relief.atomic_json(args.result,result)
    if result['state']=='error': raise SystemExit(1)


if __name__=='__main__': main()
