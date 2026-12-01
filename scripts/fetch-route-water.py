#!/usr/bin/env python3
"""Bounded official water-polygon acquisition for private terrain studies.

ensure_water(case, case_dir, cache_dir, progress=None, guard=None) returns a new
case and atomically replaces water.geojson only after complete-query and GEOS
checks pass. progress uses (phase, message, **counters); guard(extra_bytes) is
called before downloads and preparation. Failed/partial queries never become
empty water. Raw responses, checksums, exact IDs and counts remain in cache.

Official map services expose full Polygon/MultiPolygon geometries, including
islands. No stream buffering, geometry repair, simplification or raster masks.
"""
import argparse
import copy
from concurrent.futures import ThreadPoolExecutor, as_completed
import threading
import datetime as dt
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

_SPEC = importlib.util.spec_from_file_location('water_review', Path(__file__).with_name('add-review-water.py'))
water_review = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(water_review)
common = water_review.common
MIB = 1024**2
MAX_DOWNLOAD_BYTES = 128*MIB
MAX_RESPONSE_BYTES = 16*MIB
MAX_CACHE_BYTES = 512*MIB
MAX_REQUESTS = 250
MAX_SOURCE_FEATURES = 10000
MAX_SOURCE_VERTICES = 2_000_000
MAX_OUTPUT_VERTICES = 500_000  # matches the browser's exact vector barrier limit
RETRIES = 3
BATCH_SIZE = 25
CACHE_VERSION = 1
DOWNLOAD_WORKERS = 5

QLD = 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/InlandWaters/WaterCoursesAndBodies/MapServer'
NSW = 'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Hydrography/MapServer'
BC = 'https://delivery.maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_basemapping/MapServer'
PROVIDERS = {
    'qld': {'url':QLD, 'title':'Queensland mapped water areas',
            'layers':[(26,'Pondage area'),(27,'Lake'),(28,'Reservoir'),(31,'Canal area'),(34,'Watercourse area')],
            'metadataUrl':'https://www.data.qld.gov.au/dataset/hydrographic-features-queensland-series',
            'licence':'Creative Commons Attribution 4.0', 'copyright':'© State of Queensland',
            'limitations':'Generalised topographic water areas, generally greater than 625 m². Small waterbody points and linear streams have no area geometry and are not converted to barriers. Swamps and inundation areas are not classified as open water here.'},
    'nsw': {'url':NSW, 'title':'NSW Hydrography mapped water areas', 'layers':[(10,'HydroArea')],
            'metadataUrl':'https://www.data.nsw.gov.au/data/dataset/nsw-hydrography',
            'licence':'Creative Commons Attribution', 'copyright':'© NSW Spatial Services; source layer credits retained',
            'limitations':'Mapped inland waterbody and watercourse areas. Linear streams, wetlands, flood extent and marine waters are not inferred or buffered into barriers.'},
    'bc': {'url':BC, 'title':'BC Freshwater Atlas — lakes, rivers and manmade waterbodies',
           'layers':[(20,'Freshwater Atlas - Lakes'),(17,'Freshwater Atlas - Rivers'),(30,'Freshwater Atlas - Manmade Waterbodies')],
           'metadataUrl':'https://catalogue.data.gov.bc.ca/dataset/freshwater-atlas-lakes',
           'licence':'Open Government Licence - British Columbia', 'copyright':'Province of British Columbia — Freshwater Atlas',
           'limitations':'Freshwater Atlas lake, river and manmade-waterbody polygons. Marine waters, glaciers, wetlands and streams represented only as lines are outside these water-area layers.'},
}
LIMITATIONS = 'A complete query verifies the selected published layers, not complete hydrological coverage or present water levels. No mapped polygon does not mean dry terrain. '


class WaterError(ValueError):
    pass


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def atomic_json(path,value):
    temp = path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    try:
        common.write_json(temp,value)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def valid_bounds(bounds):
    if (not isinstance(bounds,list) or len(bounds)!=4 or
            any(type(v) not in (int,float) or not math.isfinite(v) for v in bounds) or
            not -180<=bounds[0]<bounds[2]<=180 or not -85.05112878<bounds[1]<bounds[3]<85.05112878):
        raise WaterError('Water acquisition needs finite west/south/east/north bounds')
    return bounds


def contains(outer,inner):
    return outer[0]<=inner[0] and outer[1]<=inner[1] and outer[2]>=inner[2] and outer[3]>=inner[3]


def provider_for(case):
    bounds = valid_bounds(case['bounds'])
    source_url = case.get('source',{}).get('url','').lower()
    if contains([-140,48,-114,60.2],bounds):
        return 'bc'
    if 'nsw.gov.au' in source_url and contains([140.9,-37.6,154,-28.15],bounds):
        return 'nsw'
    if contains([138,-29.5,155,-9],bounds):
        return 'qld'
    if contains([140.9,-37.6,154,-28.15],bounds):
        return 'nsw'
    raise WaterError('No automatic water-polygon provider is configured for this study area')


def validate_collection(collection, max_vertices=MAX_SOURCE_VERTICES):
    if (not isinstance(collection,dict) or collection.get('type')!='FeatureCollection' or
            not isinstance(collection.get('features'),list) or len(collection['features'])>MAX_SOURCE_FEATURES):
        raise WaterError('Invalid or oversized water FeatureCollection')
    vertices = 0
    for feature in collection['features']:
        geometry = feature.get('geometry') if isinstance(feature,dict) else None
        if not isinstance(feature,dict) or feature.get('type')!='Feature' or not isinstance(geometry,dict) or geometry.get('type') not in ('Polygon','MultiPolygon'):
            raise WaterError('Water barriers must contain complete polygon geometry')
        parts = [geometry.get('coordinates')] if geometry['type']=='Polygon' else geometry.get('coordinates')
        if not isinstance(parts,list) or not parts:
            raise WaterError('Empty water geometry')
        for rings in parts:
            if not isinstance(rings,list) or not rings:
                raise WaterError('Empty water polygon')
            for ring in rings:
                if not isinstance(ring,list) or len(ring)<4:
                    raise WaterError('Water ring must be closed and have at least four coordinates')
                for p in ring:
                    if (not isinstance(p,list) or len(p)!=2 or any(type(v) not in (int,float) or not math.isfinite(v) for v in p)
                            or abs(p[0])>180 or abs(p[1])>=85.05112878):
                        raise WaterError('Invalid water polygon coordinates')
                if ring[0]!=ring[-1] or any(abs(a[0]-b[0])>180 for a,b in zip(ring,ring[1:])):
                    raise WaterError('Open or antimeridian-crossing water ring')
                vertices += len(ring)
                if vertices>max_vertices:
                    raise WaterError('Mapped water exceeds the bounded local vertex limit')
    return vertices


def default_guard(cache_dir):
    def guard(extra=0):
        if shutil.disk_usage(cache_dir).free-extra<512*MIB:
            raise WaterError('Water acquisition needs more free disk space')
        used=0
        for p in cache_dir.rglob('*'):
            try:
                if p.is_symlink():
                    raise WaterError('Unexpected water-cache link')
                if p.is_file():
                    used += p.stat().st_size
            except FileNotFoundError:
                continue
        if used+extra>MAX_CACHE_BYTES:
            raise WaterError('The bounded water-cache storage limit has been reached')
    return guard


class RegionalClient:
    """Persist bounded response bodies, counting failed reads as well as success."""
    def __init__(self,directory,guard,progress):
        self.directory,self.guard,self.progress = directory,guard,progress
        self.downloaded,self.requests,self.started = 0,[],time.monotonic()
        self.lock=threading.RLock(); self.reserved=0; self.active=0; self.completed=0; self.total=0; self.last_report=0

    def _save(self):
        atomic_json(self.directory/'requests.json',{'downloadedBytes':self.downloaded,'requests':self.requests})

    def report(self,force=False):
        with self.lock:
            if not force and time.monotonic()-self.last_report<.25: return
            self.last_report=time.monotonic()
            self.progress('water',f'Downloading water · {self.completed}/{self.total} layers checked',
                          completed=self.completed,total=self.total,activeDownloads=self.active,
                          downloadWorkers=DOWNLOAD_WORKERS,downloadedBytes=self.downloaded)

    def get(self,url,params):
        last=None
        for attempt in range(RETRIES):
            with self.lock:
                if len(self.requests)>=MAX_REQUESTS or time.monotonic()-self.started>600:
                    raise WaterError('Water query exceeded its bounded request/time limit')
                remaining=min(MAX_RESPONSE_BYTES,MAX_DOWNLOAD_BYTES-self.downloaded-self.reserved)
                if remaining<=0:
                    raise WaterError('Water query exceeded its 128 MiB download limit')
                self.guard(remaining+self.reserved)
                complete_url=url+'?'+urllib.parse.urlencode({**params,'_qtopoRequest':uuid.uuid4().hex})
                record={'url':complete_url,'retrievedAt':now(),'bytes':0,'complete':False,
                        'file':f'response-{len(self.requests):04d}.json'}
                self.requests.append(record); self.reserved+=remaining; self.active+=1
            self.report(True)
            path=self.directory/record['file']
            request=urllib.request.Request(complete_url,headers={'Accept-Encoding':'identity','User-Agent':'qtopo-route-water/1','Cache-Control':'no-cache'})
            try:
                with urllib.request.urlopen(request,timeout=30) as response,path.open('wb') as stream:
                    if response.status!=200 or response.headers.get('Content-Encoding','identity').lower()!='identity':
                        raise WaterError('Water service returned an unsupported response')
                    length=response.headers.get('Content-Length')
                    if length is not None:
                        if not re.fullmatch(r'\d+',length) or int(length)>remaining:
                            raise WaterError('Water response exceeds the bounded response size')
                        length=int(length)
                    deadline=time.monotonic()+45
                    while length is None or record['bytes']<length:
                        if time.monotonic()>deadline:
                            raise TimeoutError('Water response deadline exceeded')
                        available=remaining-record['bytes']
                        if available<=0:
                            raise WaterError('Water response reached its limit without a verified end')
                        data=response.read(min(65536,available,length-record['bytes'] if length is not None else available))
                        if not data:
                            if length is not None and record['bytes']!=length:
                                raise OSError('Truncated water response body')
                            break
                        stream.write(data)
                        with self.lock:
                            record['bytes']+=len(data); self.downloaded+=len(data); self.reserved-=len(data)
                        self.report()
                value=json.loads(path.read_text())
                if not isinstance(value,dict) or value.get('error') or value.get('remark') or value.get('exceededTransferLimit'):
                    raise WaterError('Water query returned an error or truncated result: '+str(value.get('error') or value.get('remark') or 'transfer limit'))
                with self.lock:
                    record.update(complete=True,sha256=common.sha(path)); self._save()
                return value
            except (OSError,urllib.error.URLError,ValueError) as error:
                last=error; record['error']=str(error)
                if path.is_file():
                    record['sha256']=common.sha(path)
                with self.lock: self._save()
                # Semantic failures must not be reinterpreted as no water.
                if isinstance(error,WaterError):
                    raise
                if attempt<RETRIES-1:
                    time.sleep(.5*(attempt+1))
            finally:
                with self.lock:
                    self.reserved-=remaining-record['bytes']; self.active-=1
                self.report(True)
        raise WaterError(f'Official water service failed after {RETRIES} bounded attempts: {last}')


def spatial_query(bounds):
    return {'where':'1=1','geometry':json.dumps({'xmin':bounds[0],'ymin':bounds[1],'xmax':bounds[2],'ymax':bounds[3],
                                             'spatialReference':{'wkid':4326}},separators=(',',':')),
            'geometryType':'esriGeometryEnvelope','inSR':4326,'spatialRel':'esriSpatialRelIntersects'}


def id_list(response,field,empty_count=None):
    ids=response.get('objectIds')
    # ArcGIS represents a genuinely empty ID result as null on some services.
    # Accept it only with an independently verified zero count, never alone.
    if 'objectIds' in response and ids is None and type(empty_count) is int and empty_count==0:
        ids=[]
    if (not isinstance(ids,list) or len(ids)>MAX_SOURCE_FEATURES or
            any(type(i) is not int or i<0 for i in ids) or len(set(ids))!=len(ids) or
            response.get('objectIdFieldName','').lower()!=field.lower()):
        raise WaterError('Water service did not return a complete unique object-ID list')
    return sorted(ids)


def fetch_layer(client,provider,layer_id,name,bounds):
    url=provider['url']+'/'+str(layer_id)
    metadata=client.get(url,{'f':'json'})
    fields=[f['name'] for f in metadata.get('fields',[]) if f.get('type')=='esriFieldTypeOID']
    if (metadata.get('id')!=layer_id or metadata.get('name','').strip()!=name or
            metadata.get('geometryType')!='esriGeometryPolygon' or len(fields)!=1 or
            'geojson' not in metadata.get('supportedQueryFormats','').lower() or
            metadata.get('uniqueIdInfo',{}).get('OIDFieldContainsHashValue')):
        raise WaterError('Official water layer identity or polygon-query capabilities changed')
    oid=fields[0]; query=spatial_query(bounds)
    count=client.get(url+'/query',{'f':'json',**query,'returnCountOnly':'true'}).get('count')
    ids=id_list(client.get(url+'/query',{'f':'json',**query,'returnIdsOnly':'true'}),oid,count)
    if type(count) is not int or count!=len(ids):
        raise WaterError('Water count and object-ID list disagree; query is incomplete or changed')
    batch=min(BATCH_SIZE,metadata.get('maxRecordCount',BATCH_SIZE))
    if type(batch) is not int or batch<=0:
        raise WaterError('Water service has no usable bounded record limit')
    features=[]
    for offset in range(0,len(ids),batch):
        wanted=ids[offset:offset+batch]
        collection=client.get(url+'/query',{'f':'geojson','objectIds':','.join(map(str,wanted)),
            'outFields':'*','returnGeometry':'true','outSR':4326,'returnZ':'false','returnM':'false'})
        validate_collection(collection)
        got=[]
        for feature in collection['features']:
            properties=feature.get('properties',{})
            identifier=properties.get(oid)
            if type(identifier) is not int or identifier not in wanted:
                raise WaterError('Water geometry response contains an unexpected or missing object ID')
            got.append(identifier)
            feature=copy.deepcopy(feature)
            feature['id']=f'{layer_id}:{identifier}'
            feature['properties']={**properties,'waterSourceLayer':name,'waterSourceLayerId':layer_id,'waterSourceObjectId':identifier}
            features.append(feature)
        if sorted(got)!=wanted:
            raise WaterError('Water geometry response is truncated, duplicated or missing requested features')
    # Includes the empty case: zero is accepted only after a count and two
    # agreeing complete ID lists. Spatial intersects includes enclosing lakes.
    after=id_list(client.get(url+'/query',{'f':'json',**query,'returnIdsOnly':'true'}),oid,count)
    final_count=client.get(url+'/query',{'f':'json',**query,'returnCountOnly':'true'}).get('count')
    if after!=ids or type(final_count) is not int or final_count!=count:
        raise WaterError('Water features changed during acquisition; retry a fresh complete query')
    return features,{'layer':layer_id,'name':name,'url':url,'count':count,'objectIds':ids,
                     'complete':True,'copyright':metadata.get('copyrightText',''),'description':metadata.get('description','')}


def clip_collection(source,output,bounds,max_vertices=MAX_OUTPUT_VERTICES):
    collection=json.loads(source.read_text())
    validate_collection(collection)
    if not collection['features']:
        common.write_json(output,{'type':'FeatureCollection','features':[]})
        return 0,0
    with tempfile.TemporaryDirectory(prefix='.water-clip-',dir=output.parent) as temporary:
        normalized=Path(temporary)/'water.gpkg'
        common.run('ogr2ogr','-f','GPKG','-nln','water','-t_srs','EPSG:4326',normalized,source)
        result=json.loads(common.run('ogr2ogr','-f','GeoJSON','/vsistdout/',normalized,'-dialect','SQLite',
            '-sql','SELECT COUNT(*) AS bad FROM water WHERE ST_IsValid(geom) != 1 OR ST_IsEmpty(geom) = 1'))
        if result['features'][0]['properties']['bad']:
            raise WaterError('Invalid official water topology; no automatic geometry repair was applied')
        common.run('ogr2ogr','-f','GeoJSON','-nln','water','-nlt','PROMOTE_TO_MULTI','-clipsrc',*bounds,
                   '-lco','COORDINATE_PRECISION=15',output,normalized)
    clipped=json.loads(output.read_text()); vertices=validate_collection(clipped,max_vertices)
    return len(clipped['features']),vertices


def cache_metadata(directory,bounds,provider_id):
    meta=json.loads((directory/'metadata.json').read_text())
    if (meta.get('cacheVersion')!=CACHE_VERSION or meta.get('provider')!=provider_id or meta.get('completeQuery') is not True or
            not contains(valid_bounds(meta.get('coverageBounds')),bounds) or meta.get('queryBounds')!=meta['coverageBounds']):
        raise WaterError('Water cache does not prove complete coverage of the required bounds')
    expected={i for i,_ in PROVIDERS[provider_id]['layers']}
    layers=meta.get('layers',[])
    if len(layers)!=len(expected) or {layer.get('layer') for layer in layers}!=expected:
        raise WaterError('Water cache is missing a required source layer')
    for layer in layers:
        ids=layer.get('objectIds')
        if (layer.get('complete') is not True or not isinstance(ids,list) or len(set(ids))!=len(ids) or
                layer.get('count')!=len(ids) or any(type(i) is not int for i in ids)):
            raise WaterError('Incomplete cached water-layer proof')
    for proof in meta.get('responses',[]):
        name=proof.get('file','')
        path=directory/name
        if not proof.get('complete') and proof.get('bytes')==0 and proof.get('error') and not path.exists():
            continue  # A failed HTTP attempt may have had no response body.
        if (Path(name).name!=name or path.is_symlink() or not path.is_file() or
                path.stat().st_size!=proof.get('bytes') or common.sha(path)!=proof.get('sha256')):
            raise WaterError('Cached water response checksum mismatch')
    if sum(p.get('complete') is True for p in meta.get('responses',[])) < sum(5+int(layer['count']>0) for layer in layers):
        raise WaterError('Cached water query has no retained response proof')
    proof=meta.get('sourceGeometry',{}); name=proof.get('file',''); path=directory/name
    if (Path(name).name!=name or path.is_symlink() or not path.is_file() or path.stat().st_size!=proof.get('bytes')
            or common.sha(path)!=proof.get('sha256')):
        raise WaterError('Cached source water geometry checksum mismatch')
    water_review.validate_source(meta,bounds,directory/'water.geojson')
    validate_collection(json.loads((directory/'water.geojson').read_text()))
    return meta


def fetch_cache(bounds,provider_id,cache_dir,progress,guard):
    provider=PROVIDERS[provider_id]
    directory=cache_dir/('query-'+uuid.uuid4().hex); directory.mkdir()
    client=RegionalClient(directory,guard,progress)
    try:
        features,layers=[],[]
        client.total=len(provider['layers']); client.report(True)
        with ThreadPoolExecutor(max_workers=DOWNLOAD_WORKERS) as pool:
            futures={pool.submit(fetch_layer,client,provider,layer_id,name,bounds):layer_id for layer_id,name in provider['layers']}
            try:
                for future in as_completed(futures):
                    found,proof=future.result()
                    features.extend(found); layers.append(proof)
                    validate_collection({'type':'FeatureCollection','features':features})
                    with client.lock: client.completed+=1
                    client.report(True)
            except Exception:
                for future in futures: future.cancel()
                raise
        layers.sort(key=lambda layer:layer['layer'])
        features.sort(key=lambda feature:feature['id'])
        progress('water-processing','Checking water geometry…',completed=0,total=0,activeDownloads=0,downloadedBytes=client.downloaded)
        raw=directory/'water-source.geojson'; common.write_json(raw,{'type':'FeatureCollection','features':features})
        guard(raw.stat().st_size*4+MIB)
        count,vertices=clip_collection(raw,directory/'water.geojson',bounds,max_vertices=MAX_SOURCE_VERTICES)
        meta={key:provider[key] for key in ('title','url','metadataUrl','licence','copyright')}
        meta.update(cacheVersion=CACHE_VERSION,provider=provider_id,completeQuery=True,retrievedAt=now(),
            coverageBounds=bounds,queryBounds=bounds,featureCount=count,vertexCount=vertices,sourceFeatureCount=len(features),
            sha256=common.sha(directory/'water.geojson'),layers=layers,responses=client.requests,
            sourceGeometry={'file':raw.name,'bytes':raw.stat().st_size,'sha256':common.sha(raw)},
            downloadedBytes=client.downloaded,limitations=LIMITATIONS+provider['limitations'],
            processing='Complete spatial-intersection ID lists checked against independent counts; every requested feature ID fetched and final ID lists rechecked. Full polygon topology validated with GEOS and clipped to query bounds; island holes retained. No simplification, buffering, rasterization or geometry repair.')
        atomic_json(directory/'metadata.json',meta)
        return directory,meta
    except Exception as error:
        atomic_json(directory/'error.json',{'state':'error','message':str(error),'downloadedBytes':client.downloaded,'retrievedAt':now()})
        raise


def ensure_water(case,case_dir,cache_dir,progress=None,guard=None):
    """Return a new case with a checked water asset; raise on unknown coverage."""
    case_dir,cache_dir=Path(case_dir),Path(cache_dir)
    bounds=valid_bounds(case['bounds'])
    if case_dir.is_symlink() or cache_dir.is_symlink() or not case_dir.is_dir():
        raise WaterError('Water output must be an existing private case directory')
    cache_dir.mkdir(parents=True,exist_ok=True)
    progress=progress or (lambda *args,**kwargs:None)
    guard=guard or default_guard(cache_dir)
    guard()
    # Previously published nonempty assets are verified input, including the
    # existing Freshwater Atlas cases. Legacy empty assets lack a complete
    # query proof and must be fetched again. Never extend prior coverage.
    existing=case.get('water')
    try:
        existing_bounds=valid_bounds(existing.get('coverageBounds')) if isinstance(existing,dict) else None
    except WaterError:
        # Older case metadata may not establish a usable coverage extent.
        # Discard only that reuse candidate; acquisition errors still escape.
        existing_bounds=None
    if existing_bounds and contains(existing_bounds,bounds):
        path=case_dir/'water.geojson'; proof=case.get('files',{}).get('water.geojson',{})
        layers=existing.get('queryLayers',[])
        complete_empty=(existing.get('completeQuery') is True and isinstance(layers,list) and bool(layers)
                        and all(isinstance(layer,dict) and layer.get('complete') is True
                                and type(layer.get('count')) is int and layer['count']>=0
                                and isinstance(layer.get('objectIds'),list)
                                and all(type(i) is int for i in layer['objectIds'])
                                and len(set(layer['objectIds']))==layer['count']==len(layer['objectIds']) for layer in layers))
        if (path.is_file() and not path.is_symlink() and path.stat().st_size==proof.get('bytes') and common.sha(path)==proof.get('sha256')
                and (complete_empty or existing.get('featureCount',0)>0)):
            collection=json.loads(path.read_text()); validate_collection(collection,MAX_OUTPUT_VERTICES)
            if len(collection['features'])!=existing.get('featureCount'):
                raise WaterError('Existing mapped water feature count does not match its provenance')
            if existing['coverageBounds']==bounds:
                progress('water','Reusing verified prepared water polygons…',downloadedBytes=0)
                return copy.deepcopy(case)
    provider_id=provider_for(case)
    candidates=[]
    for file in cache_dir.glob('query-*/metadata.json'):
        try:
            if file.is_symlink() or file.parent.is_symlink():
                continue
            meta=cache_metadata(file.parent,bounds,provider_id)
            b=meta['coverageBounds']; candidates.append(((b[2]-b[0])*(b[3]-b[1]),file.parent,meta))
        except (ValueError,OSError,KeyError,TypeError):
            continue
    if candidates:
        _,source,meta=min(candidates,key=lambda item:item[0])
        progress('water','Reusing complete cached water coverage…',downloadedBytes=0)
    else:
        source,meta=fetch_cache(bounds,provider_id,cache_dir,progress,guard)
    guard((source/'water.geojson').stat().st_size*4+MIB)
    with tempfile.TemporaryDirectory(prefix='.water-publish-',dir=case_dir) as temporary:
        output=Path(temporary)/'water.geojson'
        count,vertices=clip_collection(source/'water.geojson',output,bounds)
        proof={'bytes':output.stat().st_size,'sha256':common.sha(output)}
        water={key:meta[key] for key in ('title','url','metadataUrl','licence','copyright','retrievedAt','limitations','processing')}
        water.update(file='water.geojson',coverageBounds=list(bounds),completeQuery=True,featureCount=count,vertexCount=vertices,
                     sourceSha256=meta['sha256'],queryBounds=meta['queryBounds'],queryLayers=meta['layers'])
        guard(output.stat().st_size)
        output.replace(case_dir/'water.geojson')
    progress('water',f'Water coverage ready: {count} mapped polygons; island holes preserved.',completed=len(meta['layers']),total=len(meta['layers']))
    return {**case,'water':water,'files':{**case.get('files',{}),'water.geojson':proof}}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case',type=Path,required=True,help='Read-only case JSON with bounds and source')
    parser.add_argument('--case-dir',type=Path,required=True)
    parser.add_argument('--cache-dir',type=Path,required=True)
    parser.add_argument('--output-case',type=Path,required=True,help='New/explicit output JSON; input case is not changed')
    args=parser.parse_args()
    def progress(phase,message,**values):
        print(json.dumps({'phase':phase,'message':message,**values}),flush=True)
    result=ensure_water(json.loads(args.case.read_text()),args.case_dir,args.cache_dir,progress)
    atomic_json(args.output_case,result)


if __name__=='__main__':
    main()
