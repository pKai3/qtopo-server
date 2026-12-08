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
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from study_source_pool import pool_for_environment, source_acquired_at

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
CACHE_VERSION = 3
DOWNLOAD_WORKERS = 5

QLD = 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/InlandWaters/WaterCoursesAndBodies/MapServer'
NSW = 'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Hydrography/MapServer'
BC = 'https://delivery.maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_basemapping/MapServer'
AB = 'https://geospatial.alberta.ca/titan/rest/services/environment/base_water_feature/MapServer'
CANADA_BOUNDS = [-139,48,-110,60]
QLD_BOUNDS = [138,-29.5,155,-9]
NSW_BOUNDS = [140.9,-37.6,154,-28.15]
CBMT_PROVIDER = 'canada-cbmt-water'
CBMT_URL = 'https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer'
CBMT_INDEX = CBMT_URL+'/tilemap?f=json'
CBMT_TOOL = Path(__file__).with_name('canada-water-tiles.js')
GLACIER_RECIPE = 'cbmt-glaciers-z12-v1'
GLACIER_RECIPES = {12: GLACIER_RECIPE, 16: 'cbmt-glaciers-z16-v1'}
GLACIER_LAYERS = ['Glaciers/(9-24)']
AB_WATER_TYPES = ['CANAL-MAJ','DUGOUT','LAKE-PER','OXBOW-PER','RESERVOIR','RIV-MAJ']
JURISDICTIONS = {
    'bc': {'url':'https://delivery.maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_legal_admin_boundaries/MapServer/25',
           'id':25,'name':'Province of British Columbia - Legally Defined Administrative Areas of BC'},
    'ab': {'url':'https://geospatial.alberta.ca/titan/rest/services/boundary/goa_administrative_area/MapServer/0',
           'id':0,'name':'ATS v4_1 Alberta Provincial Boundary'},
}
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
    'ab': {'url':AB, 'title':'Alberta Base Water Feature — perennial water areas',
           'layers':[(72,'Lake/River (20K)')],
           'where':"FEATURE_TYPE IN ("+','.join("'"+value+"'" for value in AB_WATER_TYPES)+")",
           'featureTypes':AB_WATER_TYPES,
           'metadataUrl':'https://geospatial.alberta.ca/titan/rest/services/environment/base_water_feature/MapServer/72',
           'licence':'Open Government Licence - Alberta','copyright':'Copyright Government of Alberta',
           'limitations':'Published perennial lakes, major rivers/canals, reservoirs, oxbows and dugouts. Icefields, quarries, intermittent water, wetlands, marine waters and streams represented only as lines are excluded. This is the provincial base layer, not a claim that every local hydrography update is incorporated.'},
}
LIMITATIONS = 'A complete query verifies the selected published layers, not complete hydrological coverage or present water levels. No mapped polygon does not mean dry terrain. '


CHECKING_BASEMAP_FEATURES='Checking basemap features…'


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
    if contains(CANADA_BOUNDS,bounds):
        return CBMT_PROVIDER
    if 'nsw.gov.au' in source_url and contains(NSW_BOUNDS,bounds):
        return 'nsw'
    if contains(QLD_BOUNDS,bounds):
        return 'qld'
    if contains(NSW_BOUNDS,bounds):
        return 'nsw'
    raise WaterError('No automatic water-polygon provider is configured for this study area')


def supports_water(bounds):
    return any(contains(region,valid_bounds(bounds)) for region in (CANADA_BOUNDS,QLD_BOUNDS,NSW_BOUNDS))


def checked_unavailable_water(case):
    """Unknown global water coverage is explicit; it never means empty water."""
    try:
        coverage=case.get('waterCoverage',{})
        return (case.get('source',{}).get('id')=='mapterhorn' and not supports_water(case['bounds']) and
                coverage.get('state')=='unavailable' and coverage.get('reason')=='no-provider' and
                coverage.get('coverageBounds')==case['bounds'] and 'water' not in case and
                'water.geojson' not in case.get('files',{}))
    except (ValueError,TypeError,KeyError):
        return False


def water_features(collection):
    if (not isinstance(collection,dict) or collection.get('type')!='FeatureCollection' or
            not isinstance(collection.get('features'),list) or len(collection['features'])>MAX_SOURCE_FEATURES):
        raise WaterError('Invalid or oversized water FeatureCollection')
    return collection['features']


def validate_collection(collection, max_vertices=MAX_SOURCE_VERTICES, *, source_bounds=None):
    vertices = 0
    for feature in water_features(collection):
        geometry = feature.get('geometry') if isinstance(feature,dict) else None
        if not isinstance(feature,dict) or feature.get('type')!='Feature' or not isinstance(geometry,dict) or geometry.get('type') not in ('Polygon','MultiPolygon'):
            raise WaterError('Water barriers must contain complete polygon geometry')
        parts = [geometry.get('coordinates')] if geometry['type']=='Polygon' else geometry.get('coordinates')
        if not isinstance(parts,list) or not parts:
            raise WaterError('Empty water geometry')
        normalized_xyz = False
        for rings in parts:
            if not isinstance(rings,list) or not rings:
                raise WaterError('Empty water polygon')
            for ring in rings:
                if not isinstance(ring,list) or len(ring)<4:
                    raise WaterError('Water ring must be closed and have at least four coordinates')
                for index,p in enumerate(ring):
                    # Feature services can return XYZ even with returnZ=false.
                    # GeoJSON specifies lon, lat, then altitude (RFC 7946).
                    # Never infer a different column order from the numbers.
                    if (source_bounds is not None and isinstance(p,list) and len(p)==3 and
                            type(p[2]) in (int,float) and math.isfinite(p[2])):
                        normalized_xyz=True
                        p=ring[index]=p[:2]
                    if (not isinstance(p,list) or len(p)!=2 or any(type(v) not in (int,float) or not math.isfinite(v) for v in p)
                            or abs(p[0])>180 or abs(p[1])>=85.05112878):
                        raise WaterError('Invalid water polygon coordinates')
                if ring[0]!=ring[-1] or any(abs(a[0]-b[0])>180 for a,b in zip(ring,ring[1:])):
                    raise WaterError('Open or antimeridian-crossing water ring')
                vertices += len(ring)
                if vertices>max_vertices:
                    raise WaterError('Mapped water exceeds the bounded local vertex limit')
        if normalized_xyz:
            # Query uses intersects: polygons can extend outside (or enclose)
            # the rectangle, but at least one exterior must overlap it.
            west,south,east,north=source_bounds
            for rings in parts:
                xs,ys=zip(*rings[0])
                if min(xs)<=east and max(xs)>=west and min(ys)<=north and max(ys)>=south:
                    break
            else:
                raise WaterError('Water polygon coordinates miss the requested area; check provider coordinate order or CRS')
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
        self.max_requests=MAX_REQUESTS
        self.downloaded,self.reused,self.requests,self.started = 0,0,[],time.monotonic()
        self.lock=threading.RLock(); self.reserved=0; self.active=0; self.completed=0; self.total=0; self.last_report=0
        self.unit='layers'; self.chunks=[]; self.ledger_seconds=0
        self.source_pool=pool_for_environment()

    def _save(self):
        start=time.monotonic()
        atomic_json(self.directory/'requests.json',{'downloadedBytes':self.downloaded,'reusedBytes':self.reused,
            'previousLedgerWriteMs':round(self.ledger_seconds*1000),'requests':self.requests})
        self.ledger_seconds+=time.monotonic()-start

    def report(self,force=False):
        with self.lock:
            if not force and time.monotonic()-self.last_report<.25: return
            self.last_report=time.monotonic()
            label='Downloading basemap tiles' if self.unit=='tiles' else 'Downloading mapped features'
            self.progress('water',f'{label} · {self.completed}/{self.total} {self.unit} checked',
                          completed=self.completed,total=self.total,activeDownloads=self.active,
                          downloadWorkers=DOWNLOAD_WORKERS,downloadedBytes=self.downloaded,reusedBytes=self.reused,unit=self.unit,
                          chunks=[dict(chunk) for chunk in self.chunks])

    def reuse_binary(self,path,url,ttl_hours):
        """Snapshot a fresh matching map-cache entry; never modify that cache.

        Empty entries can represent a missing tile and must go to the service.
        The normal index/geometry validators still check every retained byte.
        """
        with self.lock:
            if self.source_pool:
                identity={'kind':'basemap-source','url':url}
                shared=self.source_pool.describe(identity)
                if shared and 0<shared['bytes']<=MAX_RESPONSE_BYTES:
                    if len(self.requests)>=self.max_requests or self.downloaded+self.reused+self.reserved+shared['bytes']>MAX_DOWNLOAD_BYTES:
                        raise WaterError('Water inputs exceeded their bounded size/request limit')
                    self.guard(0)
                    target=self.directory/f'response-{len(self.requests):04d}.bin'
                    if self.source_pool.checkout(identity,target,max_age_seconds=ttl_hours*3600,expected_record=shared):
                        self.requests.append({'url':url,'retrievedAt':now(),'bytes':shared['bytes'],'complete':True,
                            'file':target.name,'sha256':shared['sha256'],'cache':'shared-study-source','sourceModifiedAt':shared['createdAt']})
                        self.reused+=shared['bytes'];self._save()
                        return target
            try:
                fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
            except OSError:
                return None
            target=None
            try:
                with os.fdopen(fd,'rb') as source:
                    before=os.fstat(source.fileno())
                    if (not stat.S_ISREG(before.st_mode) or not 0<before.st_size<=MAX_RESPONSE_BYTES or
                            (ttl_hours and time.time()-before.st_mtime>ttl_hours*3600)):
                        return None
                    if (len(self.requests)>=self.max_requests or
                            self.downloaded+self.reused+self.reserved+before.st_size>MAX_DOWNLOAD_BYTES):
                        raise WaterError('Water inputs exceeded their bounded size/request limit')
                    self.guard(before.st_size+self.reserved)
                    target=self.directory/f'response-{len(self.requests):04d}.bin'
                    with target.open('wb') as output:
                        remaining=before.st_size
                        while remaining:
                            chunk=source.read(min(65536,remaining))
                            if not chunk:raise OSError('Map cache changed during read')
                            output.write(chunk);remaining-=len(chunk)
                        after=os.fstat(source.fileno())
                        if (before.st_size,before.st_mtime_ns,before.st_ctime_ns)!=(after.st_size,after.st_mtime_ns,after.st_ctime_ns):
                            raise OSError('Map cache changed during read')
                self.requests.append({'url':url,'retrievedAt':now(),'bytes':before.st_size,'complete':True,
                    'file':target.name,'sha256':common.sha(target),'cache':'map-raw','sourceModifiedAt':before.st_mtime})
                self.reused+=before.st_size;self._save()
                return target
            except OSError:
                if target:target.unlink(missing_ok=True)
                return None

    def reuse_pinned_tile(self,tile,pinned):
        """Use exact published bytes from this study, independent of display TTL."""
        entry=pinned.get(tile['url'])
        if not entry:return None
        proof,candidate=entry
        identity={'kind':'basemap-source','url':tile['url']}
        shared=self.source_pool.describe(identity) if self.source_pool else None
        # Shared aliases may now describe newer content. The subject study
        # owns the previous checksum; use its file or the object of that hash.
        candidates=([candidate] if candidate else [])+(
            [self.source_pool.root/'objects'/(proof['sha256']+'.blob')] if self.source_pool else [])
        for source in candidates:
            target=None;ledger_started=False
            try:
                before=source.lstat()
                if (not stat.S_ISREG(before.st_mode) or before.st_size!=proof['bytes']
                        or common.sha(source)!=proof['sha256']):
                    continue
                with self.lock:
                    if len(self.requests)>=self.max_requests or self.downloaded+self.reused+self.reserved+before.st_size>MAX_DOWNLOAD_BYTES:
                        raise WaterError('Water inputs exceeded their bounded size/request limit')
                    self.guard(0)
                    target=self.directory/f'response-{len(self.requests):04d}.bin'
                    try:
                        os.link(source,target,follow_symlinks=False)
                    except OSError:
                        self.guard(before.st_size)
                        shutil.copyfile(source,target,follow_symlinks=False)
                    retained=target.lstat()
                    if not stat.S_ISREG(retained.st_mode) or retained.st_size!=before.st_size:
                        raise OSError('Pinned study water input changed')
                    if (retained.st_dev,retained.st_ino)!=(before.st_dev,before.st_ino):
                        try:checked_retained_file(self.directory,{**proof,'file':target.name})
                        except WaterError as error:raise OSError('Pinned study water copy changed') from error
                    elif (retained.st_mtime_ns,retained.st_size)!=(before.st_mtime_ns,before.st_size):
                        raise OSError('Pinned study water input changed')
                    acquired=shared['createdAt'] if shared and shared['sha256']==proof['sha256'] else 0
                    ledger_started=True
                    self.requests.append({'url':tile['url'],'retrievedAt':now(),'bytes':proof['bytes'],
                        'complete':True,'file':target.name,'sha256':proof['sha256'],'cache':'pinned-study-source',
                        'sourceModifiedAt':acquired})
                    self.reused+=proof['bytes'];self._save()
                    return target
            except OSError:
                if ledger_started:raise
                if target:target.unlink(missing_ok=True)
        return None

    def get(self,url,params=None,*,binary=False):
        last=None
        for attempt in range(RETRIES):
            with self.lock:
                if len(self.requests)>=self.max_requests or time.monotonic()-self.started>600:
                    raise WaterError('Water query exceeded its bounded request/time limit')
                remaining=min(MAX_RESPONSE_BYTES,MAX_DOWNLOAD_BYTES-self.downloaded-self.reused-self.reserved)
                if remaining<=0:
                    raise WaterError('Water query exceeded its 128 MiB download limit')
                self.guard(remaining+self.reserved)
                query=dict(params or {})
                if not binary:query['_qtopoRequest']=uuid.uuid4().hex
                complete_url=url+(('&' if '?' in url else '?')+urllib.parse.urlencode(query) if query else '')
                record={'url':complete_url,'retrievedAt':now(),'bytes':0,'complete':False,
                        'file':f'response-{len(self.requests):04d}'+('.bin' if binary else '.json')}
                self.requests.append(record); self.reserved+=remaining; self.active+=1
            self.report(True)
            path=self.directory/record['file']
            headers={'Accept-Encoding':'identity','User-Agent':'qtopo-route-water/1'}
            if not binary:headers['Cache-Control']='no-cache'
            request=urllib.request.Request(complete_url,headers=headers)
            call_start=time.monotonic();reads=0;writes=0
            try:
                with urllib.request.urlopen(request,timeout=30) as response:
                    record['headersMs']=round((time.monotonic()-call_start)*1000)
                    with path.open('wb') as stream:
                        encoding=response.headers.get('Content-Encoding','identity').lower()
                        if response.status!=200 or encoding not in (('identity','gzip') if binary else ('identity',)):
                            raise WaterError('Water service returned an unsupported response')
                        record.update(encoding=encoding,etag=response.headers.get('ETag'),lastModified=response.headers.get('Last-Modified'))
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
                            begin=time.monotonic()
                            data=response.read(min(65536,available,length-record['bytes'] if length is not None else available))
                            reads+=time.monotonic()-begin
                            if not data:
                                if length is not None and record['bytes']!=length:
                                    raise OSError('Truncated water response body')
                                break
                            begin=time.monotonic();stream.write(data);writes+=time.monotonic()-begin
                            with self.lock:
                                record['bytes']+=len(data); self.downloaded+=len(data); self.reserved-=len(data)
                            self.report()
                value=path if binary else json.loads(path.read_text())
                if not binary and (not isinstance(value,dict) or value.get('error') or value.get('remark') or value.get('exceededTransferLimit')):
                    raise WaterError('Water query returned an error or truncated result: '+str(value.get('error') or value.get('remark') or 'transfer limit'))
                with self.lock:
                    record.update(complete=True,sha256=common.sha(path),bodyReadMs=round(reads*1000),
                        fileWriteMs=round(writes*1000),elapsedMs=round((time.monotonic()-call_start)*1000));self._save()
                return value
            except (OSError,urllib.error.URLError,ValueError) as error:
                last=error;record.update(error=str(error),bodyReadMs=round(reads*1000),
                    fileWriteMs=round(writes*1000),elapsedMs=round((time.monotonic()-call_start)*1000))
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


def canadian_provider(client,bounds):
    """Require the whole envelope within an official province, not its bbox.

    ArcGIS Within relates the input envelope to the returned feature. Live
    checks distinguish Banff (AB) from Garibaldi (BC); Contains is the inverse.
    Border-spanning studies fail closed until complete cross-border coverage
    can be proven. Count and stable IDs also distinguish empty from failure.
    """
    order=['ab','bc'] if bounds[0]>=-120 else ['bc','ab']
    for provider_id in order:
        boundary=JURISDICTIONS[provider_id]; url=boundary['url']
        metadata=client.get(url,{'f':'json'})
        fields=[f['name'] for f in metadata.get('fields',[]) if f.get('type')=='esriFieldTypeOID']
        if (metadata.get('id')!=boundary['id'] or metadata.get('name')!=boundary['name'] or
                metadata.get('geometryType')!='esriGeometryPolygon' or len(fields)!=1):
            raise WaterError('Official water-coverage boundary identity changed')
        query={**spatial_query(bounds),'spatialRel':'esriSpatialRelWithin'}
        count=client.get(url+'/query',{'f':'json',**query,'returnCountOnly':'true'}).get('count')
        ids=id_list(client.get(url+'/query',{'f':'json',**query,'returnIdsOnly':'true'}),fields[0],count)
        after=id_list(client.get(url+'/query',{'f':'json',**query,'returnIdsOnly':'true'}),fields[0],count)
        if type(count) is not int or count!=len(ids) or after!=ids:
            raise WaterError('Official water-coverage boundary query is incomplete or changed')
        if count:
            return provider_id,{'provider':provider_id,'url':url,'queryBounds':list(bounds),
                                'spatialRel':'esriSpatialRelWithin','objectIds':ids,'count':count,'complete':True}
    raise WaterError('Mapped water coverage must lie wholly within British Columbia or Alberta; cross-border study areas are not supported yet. Reduce the terrain box to one province.')


def checked_jurisdiction(proof,bounds):
    return (isinstance(proof,dict) and proof.get('complete') is True and proof.get('provider') in JURISDICTIONS
            and proof.get('url')==JURISDICTIONS[proof['provider']]['url']
            and proof.get('spatialRel')=='esriSpatialRelWithin' and isinstance(proof.get('queryBounds'),list)
            and len(proof['queryBounds'])==4 and all(type(v) in (int,float) and math.isfinite(v) for v in proof['queryBounds'])
            and contains(proof['queryBounds'],bounds)
            and type(proof.get('count')) is int and proof['count']>0 and isinstance(proof.get('objectIds'),list)
            and len(proof['objectIds'])==len(set(proof['objectIds']))==proof['count']
            and all(type(i) is int for i in proof['objectIds']))


def cbmt_command(*args):
    result=subprocess.run(['node',str(CBMT_TOOL),*map(str,args)],capture_output=True,text=True,timeout=120)
    if result.returncode:
        raise WaterError('Basemap feature validation failed: '+result.stderr.strip()[-1500:])
    return json.loads(result.stdout)


def checked_tile_coverage(proof,bounds):
    if not isinstance(proof,dict):return False
    try:
        with tempfile.TemporaryDirectory(prefix='water-proof-') as temporary:
            path=Path(temporary)/'proof.json';common.write_json(path,proof)
            cbmt_command('check','--proof',path,'--bounds',json.dumps(bounds))
        return True
    except (ValueError,OSError,subprocess.SubprocessError):
        return False


def checked_canadian_water(water,bounds):
    """Accept complete shared tiles or an existing verified provincial asset."""
    if not isinstance(water,dict):return False
    try:
        extent=valid_bounds(water.get('coverageBounds'))
        if not contains(extent,bounds):return False
        if 'tileCoverage' in water:
            return (water.get('completeQuery') is True and type(water.get('featureCount')) is int and water['featureCount']>=0
                    and checked_tile_coverage(water['tileCoverage'],extent))
        return checked_jurisdiction(water.get('jurisdiction'),extent)
    except (ValueError,TypeError):return False


def fetch_layer(client,provider,layer_id,name,bounds):
    url=provider['url']+'/'+str(layer_id)
    metadata=client.get(url,{'f':'json'})
    fields=[f['name'] for f in metadata.get('fields',[]) if f.get('type')=='esriFieldTypeOID']
    if (metadata.get('id')!=layer_id or metadata.get('name','').strip()!=name or
            metadata.get('geometryType')!='esriGeometryPolygon' or len(fields)!=1 or
            'geojson' not in metadata.get('supportedQueryFormats','').lower() or
            metadata.get('uniqueIdInfo',{}).get('OIDFieldContainsHashValue')):
        raise WaterError('Official water layer identity or polygon-query capabilities changed')
    oid=fields[0]; query={**spatial_query(bounds),'where':provider.get('where','1=1')}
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
            'where':query['where'],'outFields':'*','returnGeometry':'true','outSR':4326,'returnZ':'false','returnM':'false'})
        validate_collection(collection,source_bounds=bounds)
        got=[]
        for feature in collection['features']:
            properties=feature.get('properties',{})
            identifier=properties.get(oid)
            if type(identifier) is not int or identifier not in wanted:
                raise WaterError('Water geometry response contains an unexpected or missing object ID')
            if provider.get('featureTypes') and properties.get('FEATURE_TYPE') not in provider['featureTypes']:
                raise WaterError('Water geometry response contains a non-water feature classification')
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
                     'where':query['where'],'complete':True,'copyright':metadata.get('copyrightText',''),'description':metadata.get('description','')}


def rectangle_ring(ring,bounds):
    """Clip original straight segments; only new rectangle edges may be added.

    This does not repair a ring. Disconnected results, touching holes and any
    remaining invalidity must pass the subsequent complete GEOS validation.
    """
    points=ring[:-1]
    for axis,value,greater in ((0,bounds[0],True),(0,bounds[2],False),(1,bounds[1],True),(1,bounds[3],False)):
        if not points:return []
        result=[];previous=points[-1]
        prior_inside=previous[axis]>=value if greater else previous[axis]<=value
        for current in points:
            inside=current[axis]>=value if greater else current[axis]<=value
            if inside!=prior_inside:
                ratio=(value-previous[axis])/(current[axis]-previous[axis])
                point=[previous[k]+ratio*(current[k]-previous[k]) for k in range(2)]
                point[axis]=value;result.append(point)
            if inside:result.append(current[:])
            previous,prior_inside=current,inside
        points=[]
        for point in result:
            if not points or point!=points[-1]:points.append(point)
        if len(points)>1 and points[0]==points[-1]:points.pop()
    return points+[points[0]] if len(points)>=3 else []


def rectangle_collection(collection,bounds):
    result={'type':'FeatureCollection','features':[]}
    for feature in collection['features']:
        geometry=feature['geometry'];polygons=[geometry['coordinates']] if geometry['type']=='Polygon' else geometry['coordinates']
        clipped=[]
        for rings in polygons:
            outer=rectangle_ring(rings[0],bounds)
            if outer:clipped.append([outer]+[part for ring in rings[1:] if (part:=rectangle_ring(ring,bounds))])
        if clipped:
            result['features'].append({**feature,'geometry':{'type':'MultiPolygon','coordinates':clipped}})
    validate_collection(result)
    return result


def clipped_water_area(collection,bounds):
    """Keep area from GDAL's post-clip output, never from unchecked raw input.

    Polygon/rectangle intersections may also return a point at a corner, a
    line on an edge, or both alongside polygons in a GeometryCollection.
    Only discard those zero-area pieces when every segment is on the same
    clip edge at both ends. Any unexplained non-polygon still fails closed.
    """
    west,south,east,north=bounds
    tolerance=1e-12  # floating-point roundoff in GDAL's geographic coordinates

    def edge_mask(point):
        if (not isinstance(point,list) or len(point)!=2 or
                any(type(v) not in (int,float) or not math.isfinite(v) for v in point)):
            return 0
        x,y=point
        if not west-tolerance<=x<=east+tolerance or not south-tolerance<=y<=north+tolerance:
            return 0
        return ((1 if abs(x-west)<=tolerance else 0) | (2 if abs(x-east)<=tolerance else 0) |
                (4 if abs(y-south)<=tolerance else 0) | (8 if abs(y-north)<=tolerance else 0))

    def edge_line(points):
        if not isinstance(points,list) or len(points)<2:return False
        prior=edge_mask(points[0])
        for point in points[1:]:
            current=edge_mask(point)
            if not prior & current:return False
            prior=current
        return True

    def edge_contact(geometry):
        points=geometry.get('coordinates')
        kind=geometry.get('type')
        if kind=='Point':return bool(edge_mask(points))
        if kind=='LineString':return edge_line(points)
        if not isinstance(points,list) or not points:return False
        if kind=='MultiPoint':return all(edge_mask(point) for point in points)
        if kind=='MultiLineString':return all(edge_line(line) for line in points)
        return False

    clipped=[]
    changed=False
    for feature in water_features(collection):
        geometry=feature.get('geometry') if isinstance(feature,dict) else None
        if not isinstance(geometry,dict) or feature.get('type')!='Feature':
            raise WaterError('Invalid clipped water feature')
        kind=geometry.get('type')
        if kind in ('Polygon','MultiPolygon'):
            clipped.append(feature)
            continue
        changed=True
        if kind=='GeometryCollection':
            parts=geometry.get('geometries')
            if not isinstance(parts,list) or not parts:
                raise WaterError('Invalid clipped water geometry collection')
            polygons=[]
            for part in parts:
                if not isinstance(part,dict):
                    raise WaterError('Invalid clipped water geometry collection')
                coordinates=part.get('coordinates')
                if part.get('type')=='Polygon':
                    polygons.append(coordinates)
                elif part.get('type')=='MultiPolygon' and isinstance(coordinates,list) and coordinates:
                    polygons.extend(coordinates)
                elif not edge_contact(part):
                    raise WaterError('Unexpected non-polygon geometry away from the clipped water boundary')
            if polygons:
                clipped.append({**feature,'geometry':{'type':'MultiPolygon','coordinates':polygons}})
        elif not edge_contact(geometry):
            raise WaterError('Unexpected non-polygon geometry away from the clipped water boundary')
    return {**collection,'features':clipped} if changed else collection


def clip_collection(source,output,bounds,max_vertices=MAX_OUTPUT_VERTICES):
    collection=json.loads(source.read_text())
    validate_collection(collection)
    if not collection['features']:
        common.write_json(output,{'type':'FeatureCollection','features':[]})
        return 0,0
    with tempfile.TemporaryDirectory(prefix='.water-clip-',dir=output.parent) as temporary:
        normalized=Path(temporary)/'water.gpkg'
        common.run('ogr2ogr','-f','GPKG','-nln','water','-t_srs','EPSG:4326',normalized,source)
        def invalid():
            return json.loads(common.run('ogr2ogr','-f','GeoJSON','/vsistdout/',normalized,'-dialect','SQLite',
                '-sql','SELECT ST_IsValidReason(geom) AS reason FROM water WHERE ST_IsValid(geom) != 1 OR ST_IsEmpty(geom) = 1'))['features']
        failures=invalid()
        if failures:
            # Some provincial river objects extend hundreds of kilometres.
            # A remote self-intersection must not be "fixed" inside the study.
            # Accept only provably external failures, then clip each untouched
            # ring and validate all resulting polygon topology again.
            for failure in failures:
                match=re.search(r'\[([-+\d.eE]+) ([-+\d.eE]+)\]$',failure['properties'].get('reason',''))
                if not match or (bounds[0]<=float(match[1])<=bounds[2] and bounds[1]<=float(match[2])<=bounds[3]):
                    raise WaterError('Invalid official water topology within the study; no automatic geometry repair was applied')
            clipped=rectangle_collection(collection,bounds)
            if not clipped['features']:
                raise WaterError('Invalid source topology cannot establish empty mapped water')
            local=Path(temporary)/'clipped-rings.geojson';common.write_json(local,clipped)
            normalized.unlink()
            common.run('ogr2ogr','-f','GPKG','-nln','water','-t_srs','EPSG:4326',normalized,local)
            if invalid():
                raise WaterError('Invalid clipped water topology; no automatic geometry repair was applied')
        common.run('ogr2ogr','-f','GeoJSON','-nln','water','-nlt','PROMOTE_TO_MULTI','-clipsrc',*bounds,
                   '-lco','COORDINATE_PRECISION=15',output,normalized)
    original=json.loads(output.read_text())
    clipped=clipped_water_area(original,bounds)
    vertices=validate_collection(clipped,max_vertices)
    if clipped is not original:common.write_json(output,clipped)
    return len(clipped['features']),vertices


def cache_metadata(directory,bounds,provider_id):
    meta=json.loads((directory/'metadata.json').read_text())
    if (meta.get('cacheVersion')!=CACHE_VERSION or meta.get('provider')!=provider_id or meta.get('completeQuery') is not True or
            not contains(valid_bounds(meta.get('coverageBounds')),bounds) or meta.get('queryBounds')!=meta['coverageBounds']):
        raise WaterError('Water cache does not prove complete coverage of the required bounds')
    source_provider=provider_id;layers=[]
    if provider_id==CBMT_PROVIDER:
        coverage=meta.get('tileCoverage')
        if not checked_tile_coverage(coverage,meta['coverageBounds']):
            raise WaterError('Water cache lacks complete Canadian basemap coverage')
        plan=coverage['plan']
        if json.loads((directory/'plan.json').read_text())!=plan:
            raise WaterError('Cached Canadian tile plan changed')
        checked_retained_file(directory,{**coverage['index'],'file':'index.json'})
        by_id={tile['id']:tile for tile in coverage['tiles']}
        for tile in plan['tiles']:
            checked_retained_file(directory,{**by_id[tile['id']],'file':tile['file']})
    elif provider_id=='canada':
        if not checked_jurisdiction(meta.get('jurisdiction'),meta['coverageBounds']):
            raise WaterError('Water cache lacks verified provincial coverage')
        source_provider=meta['jurisdiction']['provider']
    if provider_id!=CBMT_PROVIDER:
        expected={i for i,_ in PROVIDERS[source_provider]['layers']}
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


def checked_retained_file(directory,proof):
    name=proof.get('file','');path=directory/name
    if (Path(name).name!=name or path.is_symlink() or not path.is_file() or
            path.stat().st_size!=proof.get('bytes') or common.sha(path)!=proof.get('sha256')):
        raise WaterError('Cached Canadian water input checksum mismatch')


def assemble_cbmt(plan,raw,output):
    """Clip each decoded tile to its exact footprint, then union without repair."""
    collection=json.loads(raw.read_text());validate_collection(collection)
    groups={tile['id']:[] for tile in plan['tiles']}
    for feature in collection['features']:
        tile_id=feature.get('properties',{}).get('tileId')
        if tile_id not in groups:raise WaterError('Unexpected Canadian water tile geometry')
        groups[tile_id].append(feature)
    with tempfile.TemporaryDirectory(prefix='.tile-water-',dir=output.parent) as temporary:
        temporary=Path(temporary);features=[]
        for index,tile in enumerate(plan['tiles']):
            if not groups[tile['id']]:continue
            source=temporary/f'{index}-source.geojson';clipped=temporary/f'{index}-clip.geojson'
            common.write_json(source,{'type':'FeatureCollection','features':groups[tile['id']]})
            clip_collection(source,clipped,tile['clipBounds'],max_vertices=MAX_SOURCE_VERTICES)
            features.extend(json.loads(clipped.read_text())['features'])
            validate_collection({'type':'FeatureCollection','features':features})
        if not features:
            common.write_json(output,{'type':'FeatureCollection','features':[]});return 0,0
        joined=temporary/'joined.geojson';common.write_json(joined,{'type':'FeatureCollection','features':features})
        normalized=temporary/'joined.gpkg';common.run('ogr2ogr','-f','GPKG','-nln','water',normalized,joined)
        union=temporary/'union.geojson'
        common.run('ogr2ogr','-f','GeoJSON','-nlt','PROMOTE_TO_MULTI','-lco','COORDINATE_PRECISION=15',union,normalized,
            '-dialect','SQLite','-sql','SELECT ST_Union(geom) AS geom FROM water')
        return clip_collection(union,output,plan['bounds'],max_vertices=MAX_SOURCE_VERTICES)


def map_cache_paths(tile=None):
    """Use the same provider identity, paths and freshness policy as lib/cache."""
    data=Path(os.environ.get('DATA_DIR') or '/data')
    identity=hashlib.sha256((CBMT_URL+'/tile/{z}/{y}/{x}.pbf').encode()).hexdigest()[:20]
    if tile is None:
        path=data/'resources'/'v2'/'canada'/identity/'tilemap.json'
        setting='RESOURCE_TTL_HOURS'
    else:
        vector=Path(os.environ.get('VECTOR_DIR') or data/'vector')
        path=vector/'v2'/'canada'/identity/str(tile['z'])/str(tile['x'])/(str(tile['y'])+'.pbf')
        setting='VECTOR_TTL_HOURS'
    try:ttl=float(os.environ.get(setting,'168'))
    except ValueError:ttl=168
    if not math.isfinite(ttl) or ttl<0:ttl=168
    return path,ttl


def study_pinned_water(case,owner_cache=None):
    """Only native inputs covered by the active study's published proof."""
    previous=case.get('water',{}) if isinstance(case,dict) else {}
    bounds=case.get('bounds') if isinstance(case,dict) else None
    if not bounds or 'tileCoverage' not in previous or not checked_canadian_water(previous,bounds):
        return {}
    proof=previous['tileCoverage'];plan=proof['plan']
    # The owner cache is optional for legacy packs. Wrong-basename or linked
    # query directories and incomplete metadata never become reuse candidates.
    directory=None
    if owner_cache and owner_cache.is_dir() and not owner_cache.is_symlink():
        for metadata in sorted(owner_cache.glob('query-*/metadata.json'),reverse=True):
            try:
                if (metadata.is_symlink() or metadata.parent.is_symlink() or not metadata.is_file()
                        or metadata.stat().st_size>16*MIB or not re.fullmatch(r'query-[a-f0-9]{32}',metadata.parent.name)):
                    continue
                saved=json.loads(metadata.read_text())
                if saved.get('provider')==CBMT_PROVIDER and saved.get('completeQuery') is True and saved.get('tileCoverage')==proof:
                    directory=metadata.parent;break
            except (OSError,ValueError,TypeError):
                continue
    exact={tile['id']:tile for tile in proof['tiles']}
    return {tile['url']:(exact[tile['id']],directory/tile['file'] if directory else None) for tile in plan['tiles']}


def fetch_cbmt_cache(bounds,cache_dir,progress,guard,*,pinned=None,refresh=False):
    directory=cache_dir/('query-'+uuid.uuid4().hex);directory.mkdir()
    client=RegionalClient(directory,guard,progress)
    client.unit='tiles'
    try:
        path,ttl=map_cache_paths()
        index=(None if refresh else client.reuse_binary(path,CBMT_INDEX,ttl)) or client.get(CBMT_INDEX,binary=True)
        guard(index.stat().st_size)
        shutil.copyfile(index,directory/'index.json')
        plan=cbmt_command('plan','--index',directory/'index.json','--bounds',json.dumps(bounds))
        # The verified plan bounds native tiles independently of coverage cells.
        # Budget one index plus every source tile, including bounded retries;
        # byte, geometry and elapsed-time limits remain unchanged.
        client.max_requests=max(MAX_REQUESTS,(len(plan['tiles'])+1)*RETRIES)
        common.write_json(directory/'plan.json',plan)
        client.chunks=[{'id':i,'bounds':list(tile['clipBounds']),'state':'queued'} for i,tile in enumerate(plan['tiles'])]
        client.total=len(plan['tiles']);client.report(True)
        def fetch_tile(index,tile):
            try:
                cached,ttl=map_cache_paths(tile)
                path=None if refresh else client.reuse_pinned_tile(tile,pinned or {}) or client.reuse_binary(cached,tile['url'],ttl)
                if path is None:
                    with client.lock:client.chunks[index]['state']='downloading'
                    client.report(True);path=client.get(tile['url'],binary=True)
                with client.lock:
                    guard(path.stat().st_size+client.reserved)
                    target=directory/tile['file']
                    try:
                        os.link(path,target,follow_symlinks=False)
                    except OSError:
                        shutil.copyfile(path,target)
                    client.completed+=1;client.chunks[index]['state']='ready'
                client.report(True)
            except Exception:
                with client.lock:client.chunks[index]['state']='error'
                client.report(True);raise
        with ThreadPoolExecutor(max_workers=DOWNLOAD_WORKERS) as pool:
            futures=[pool.submit(fetch_tile,i,tile) for i,tile in enumerate(plan['tiles'])]
            try:
                for future in as_completed(futures):future.result()
            except Exception:
                for future in futures:future.cancel()
                raise
        raw=directory/'water-source.geojson'
        progress('water-processing',CHECKING_BASEMAP_FEATURES,activeDownloads=0,downloadedBytes=client.downloaded,
                 chunks=[dict(chunk) for chunk in client.chunks])
        guard(MAX_SOURCE_VERTICES*64+MAX_SOURCE_FEATURES*1024)
        decoded=cbmt_command('decode','--plan',directory/'plan.json','--tiles-dir',directory,'--output',raw)
        coverage={'complete':True,'plan':plan,'index':{'bytes':(directory/'index.json').stat().st_size,'sha256':common.sha(directory/'index.json')},
                  'tiles':[{**tile,'complete':True} for tile in decoded['tiles']]}
        if not checked_tile_coverage(coverage,bounds):raise WaterError('Incomplete Canadian basemap water proof')
        guard(raw.stat().st_size*6+MIB)
        count,vertices=assemble_cbmt(plan,raw,directory/'water.geojson')
        zoom=plan['requestedZoom']
        meta={'cacheVersion':CACHE_VERSION,'provider':CBMT_PROVIDER,'completeQuery':True,'retrievedAt':now(),
            'title':'Canada Topographic (CBMT) — mapped inland water','url':CBMT_URL,
            'metadataUrl':'https://open.canada.ca/data/en/dataset/7dd22445-fa7f-49f4-ae9a-2cf70af8f875',
            'licence':'Open Government Licence - Canada; OpenStreetMap attribution',
            'copyright':'© His Majesty the King in Right of Canada, Natural Resources Canada; © OpenStreetMap contributors',
            'coverageBounds':list(bounds),'queryBounds':list(bounds),'featureCount':count,'vertexCount':vertices,
            'sourceFeatureCount':decoded['featureCount'],'sha256':common.sha(directory/'water.geojson'),
            'tileCoverage':coverage,'layers':[],'responses':client.requests,'downloadedBytes':client.downloaded,'reusedBytes':client.reused,
            'sourceGeometry':{'file':raw.name,'bytes':raw.stat().st_size,'sha256':common.sha(raw)},
            'limitations':LIMITATIONS+f'The permanent inland-water polygon classes displayed by CBMT at requested zoom {zoom}, including liquid-waste areas and water inside island holes. Intermittent water, line-only streams, wetlands, glaciers and background/ocean fills are excluded. Native source detail can omit small features; a complete published tile with no selected inland-water polygon is not proof of dry land.',
            'processing':f'Every requested zoom-{zoom} cell resolves through the retained official sparse tile index; all native parent tiles are fetched, checksummed and decoded. Original water rings are topology-checked, clipped to their native tile footprint and study extent, and unioned with GEOS. Island holes retained. No simplification, inferred water, rasterization or geometry repair.'}
        atomic_json(directory/'metadata.json',meta)
        if client.source_pool:
            # Publish only after the native index/tiles have passed complete
            # coverage and geometry validation. Both retained names share bytes.
            known={CBMT_INDEX,*(tile['url'] for tile in plan['tiles'])}
            acquired={response['url']:source_acquired_at(response) for response in client.requests if response.get('complete')}
            for response in client.requests:
                if response.get('complete') and response['url'] in known:
                    client.source_pool.publish({'kind':'basemap-source','url':response['url']},directory/response['file'],response['sha256'],
                                               acquired_at=source_acquired_at(response))
            client.source_pool.publish({'kind':'basemap-source','url':CBMT_INDEX},directory/'index.json',coverage['index']['sha256'],
                                       acquired_at=acquired.get(CBMT_INDEX,0))
            for tile in plan['tiles']:
                client.source_pool.publish({'kind':'basemap-source','url':tile['url']},directory/tile['file'],
                                           acquired_at=acquired.get(tile['url'],0))
        return directory,meta
    except Exception as error:
        atomic_json(directory/'error.json',{'state':'error','message':str(error),'downloadedBytes':client.downloaded,'retrievedAt':now()});raise


def fetch_cache(bounds,provider_id,cache_dir,progress,guard,*,pinned=None,refresh=False):
    if provider_id==CBMT_PROVIDER:return fetch_cbmt_cache(bounds,cache_dir,progress,guard,pinned=pinned,refresh=refresh)
    directory=cache_dir/('query-'+uuid.uuid4().hex); directory.mkdir()
    client=RegionalClient(directory,guard,progress)
    try:
        jurisdiction=None
        if provider_id=='canada':
            source_provider,jurisdiction=canadian_provider(client,bounds)
        else:
            source_provider=provider_id
        provider=PROVIDERS[source_provider]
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
        progress('water-processing',CHECKING_BASEMAP_FEATURES,completed=0,total=0,activeDownloads=0,downloadedBytes=client.downloaded)
        raw=directory/'water-source.geojson'; common.write_json(raw,{'type':'FeatureCollection','features':features})
        guard(raw.stat().st_size*4+MIB)
        count,vertices=clip_collection(raw,directory/'water.geojson',bounds,max_vertices=MAX_SOURCE_VERTICES)
        meta={key:provider[key] for key in ('title','url','metadataUrl','licence','copyright')}
        meta.update(cacheVersion=CACHE_VERSION,provider=provider_id,completeQuery=True,retrievedAt=now(),
            coverageBounds=bounds,queryBounds=bounds,featureCount=count,vertexCount=vertices,sourceFeatureCount=len(features),
            sha256=common.sha(directory/'water.geojson'),layers=layers,responses=client.requests,
            sourceGeometry={'file':raw.name,'bytes':raw.stat().st_size,'sha256':common.sha(raw)},
            downloadedBytes=client.downloaded,limitations=LIMITATIONS+provider['limitations'],
            processing='Complete spatial-intersection ID lists checked against independent counts; every requested feature ID fetched and final ID lists rechecked. Polygon topology validated with GEOS and clipped to query bounds; island holes retained. Strictly external source invalidity may be cropped by original-ring/rectangle clipping only when all resulting topology is valid. No simplification, buffering, rasterization or geometry repair.')
        if jurisdiction: meta['jurisdiction']=jurisdiction
        atomic_json(directory/'metadata.json',meta)
        return directory,meta
    except Exception as error:
        atomic_json(directory/'error.json',{'state':'error','message':str(error),'downloadedBytes':client.downloaded,'retrievedAt':now()})
        raise


def ready_tile_progress(meta):
    tiles=meta.get('tileCoverage',{}).get('plan',{}).get('tiles',[])
    return {'chunks':[{'id':i,'bounds':list(tile['clipBounds']),'state':'ready'} for i,tile in enumerate(tiles)],
            **({'completed':len(tiles),'total':len(tiles),'unit':'tiles','activeDownloads':0} if tiles else {})}


def cached_or_fetch(bounds,provider_id,cache_dir,progress,guard,*,pinned=None,refresh=False,required_proof=None):
    if refresh:return fetch_cache(bounds,provider_id,cache_dir,progress,guard,refresh=True)
    candidates=[]
    for file in cache_dir.glob('query-*/metadata.json'):
        try:
            if file.is_symlink() or file.parent.is_symlink():
                continue
            meta=cache_metadata(file.parent,bounds,provider_id)
            if required_proof is not None and meta.get('tileCoverage')!=required_proof:continue
            b=meta['coverageBounds']; candidates.append(((b[2]-b[0])*(b[3]-b[1]),file.parent,meta))
        except (ValueError,OSError,KeyError,TypeError):
            continue
    if candidates:
        _,source,meta=min(candidates,key=lambda item:item[0])
        progress('water','Reusing cached basemap tiles…',downloadedBytes=0,**ready_tile_progress(meta))
        return source,meta
    if required_proof is not None:raise WaterError('Extracted glacier inputs could not be matched to the checked basemap tiles')
    # Keep the existing no-option API for non-study callers and test fixtures.
    if pinned:return fetch_cache(bounds,provider_id,cache_dir,progress,guard,pinned=pinned)
    return fetch_cache(bounds,provider_id,cache_dir,progress,guard)


def preflight_canadian_water(bounds,cache_dir,progress=None,guard=None,*,pinned=None):
    """Cache complete checked barriers before downloading a Canadian DEM.

    Call with outward-rounded terrain bounds. The later ensure_water call can
    reuse this complete cache for a contained raster extent without a query.
    No study file is published by this preflight.
    """
    bounds=valid_bounds(bounds)
    if not contains(CANADA_BOUNDS,bounds):
        raise WaterError('Canadian water preflight is outside the supported study region')
    cache_dir=Path(cache_dir)
    if cache_dir.is_symlink():raise WaterError('Unexpected water-cache link')
    cache_dir.mkdir(parents=True,exist_ok=True)
    guard=guard or default_guard(cache_dir);guard()
    return cached_or_fetch(bounds,CBMT_PROVIDER,cache_dir,progress or (lambda *a,**kw:None),guard,**({'pinned':pinned} if pinned else {}))[1]


def ensure_water(case,case_dir,cache_dir,progress=None,guard=None,*,pinned=None,refresh=False):
    """Return a new case with a checked water asset; raise on unknown coverage."""
    case_dir,cache_dir=Path(case_dir),Path(cache_dir)
    bounds=valid_bounds(case['bounds'])
    if not supports_water(bounds) and case.get('source',{}).get('id')=='mapterhorn':
        result=copy.deepcopy(case);result.pop('water',None)
        result.setdefault('files',{}).pop('water.geojson',None)
        result['waterCoverage']={'state':'unavailable','reason':'no-provider','coverageBounds':list(bounds),
                                'message':'No mapped-water source is configured for this area.'}
        if progress:progress('water','Mapped water barriers are unavailable in this area.',downloadedBytes=0)
        return result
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
    canadian=contains(CANADA_BOUNDS,bounds)
    if (not refresh and existing_bounds and contains(existing_bounds,bounds) and
            (not canadian or checked_canadian_water(existing,existing_bounds))):
        path=case_dir/'water.geojson'; proof=case.get('files',{}).get('water.geojson',{})
        layers=existing.get('queryLayers',[])
        complete_empty=(existing.get('completeQuery') is True and isinstance(layers,list) and bool(layers)
                        and all(isinstance(layer,dict) and layer.get('complete') is True
                                and type(layer.get('count')) is int and layer['count']>=0
                                and isinstance(layer.get('objectIds'),list)
                                and all(type(i) is int for i in layer['objectIds'])
                                and len(set(layer['objectIds']))==layer['count']==len(layer['objectIds']) for layer in layers))
        if (path.is_file() and not path.is_symlink() and path.stat().st_size==proof.get('bytes') and common.sha(path)==proof.get('sha256')
                and (complete_empty or checked_tile_coverage(existing.get('tileCoverage'),existing_bounds) or existing.get('featureCount',0)>0)):
            collection=json.loads(path.read_text()); validate_collection(collection,MAX_OUTPUT_VERTICES)
            if len(collection['features'])!=existing.get('featureCount'):
                raise WaterError('Existing mapped water feature count does not match its provenance')
            if existing['coverageBounds']==bounds:
                progress('water','Reusing verified basemap data…',downloadedBytes=0,**ready_tile_progress(existing))
                result=copy.deepcopy(case);result.pop('waterCoverage',None)
                return result
    provider_id=provider_for(case)
    source,meta=cached_or_fetch(bounds,provider_id,cache_dir,progress,guard,**({'refresh':True} if refresh else {'pinned':pinned} if pinned else {}))
    guard((source/'water.geojson').stat().st_size*4+MIB)
    with tempfile.TemporaryDirectory(prefix='.water-publish-',dir=case_dir) as temporary:
        output=Path(temporary)/'water.geojson'
        count,vertices=clip_collection(source/'water.geojson',output,bounds)
        proof={'bytes':output.stat().st_size,'sha256':common.sha(output)}
        water={key:meta[key] for key in ('title','url','metadataUrl','licence','copyright','retrievedAt','limitations','processing')}
        water.update(file='water.geojson',coverageBounds=list(bounds),completeQuery=True,featureCount=count,vertexCount=vertices,
                     sourceSha256=meta['sha256'],queryBounds=meta['queryBounds'],queryLayers=meta['layers'])
        if meta.get('jurisdiction'):
            water['jurisdiction']=copy.deepcopy(meta['jurisdiction'])
        if meta.get('tileCoverage'):
            water['tileCoverage']=copy.deepcopy(meta['tileCoverage'])
        guard(output.stat().st_size)
        output.replace(case_dir/'water.geojson')
    units=len(meta.get('tileCoverage',{}).get('tiles',meta['layers']))
    progress('water',f'Water coverage ready: {count} mapped polygons; island holes preserved.',
             **{'completed':units,'total':units,**ready_tile_progress(meta)})
    result={**case,'water':water,'files':{**case.get('files',{}),'water.geojson':proof}}
    result.pop('waterCoverage',None)
    return result


def checked_glacier_coverage(meta,bounds):
    """Glaciers use the same complete raw tiles, but a separate layer recipe."""
    try:
        coverage=meta.get('tileCoverage')
        if (meta.get('sourceLayers')!=GLACIER_LAYERS or meta.get('completeQuery') is not True or
                not contains(valid_bounds(meta.get('coverageBounds')),bounds) or not checked_tile_coverage(coverage,bounds)):
            return False
        if meta.get('recipe')!=GLACIER_RECIPES[coverage['plan']['requestedZoom']]:return False
        water_tiles={tile['id']:tile for tile in coverage['tiles']}
        decoded=meta['decodedTiles']
        if (type(meta.get('sourceFeatureCount')) is not int or not 0<=meta['sourceFeatureCount']<=MAX_SOURCE_FEATURES or
                len(decoded)!=len(water_tiles) or {tile['id'] for tile in decoded}!=set(water_tiles)):return False
        for tile in decoded:
            raw=water_tiles[tile['id']]
            if (tile.get('bytes')!=raw['bytes'] or tile.get('sha256')!=raw['sha256'] or
                    any(type(tile.get(key)) is not int or tile[key]<0 for key in ('featureCount','vertexCount')) or
                    tile['vertexCount']<tile['featureCount']*4 or
                    (tile['featureCount']==0 and tile['vertexCount']!=0) or
                    not isinstance(tile.get('sourceExtents'),dict) or
                    (tile['featureCount']>0 and not tile['sourceExtents']) or
                    any(layer not in GLACIER_LAYERS or type(extent) is not int or not 1<=extent<=2**30
                        for layer,extent in tile['sourceExtents'].items())):
                return False
        return (sum(tile['featureCount'] for tile in decoded)==meta['sourceFeatureCount']<=MAX_SOURCE_FEATURES and
                sum(tile['vertexCount'] for tile in decoded)<=MAX_SOURCE_VERTICES)
    except (KeyError,TypeError,ValueError):
        return False


def cached_glaciers(directory,water_meta,bounds,progress,guard):
    """Decode already retained CBMT bytes; this operation makes no requests."""
    metadata=directory/'glaciers-metadata.json'
    if metadata.is_file() and not metadata.is_symlink():
        try:
            meta=json.loads(metadata.read_text())
            if (not checked_glacier_coverage(meta,bounds) or meta['tileCoverage']!=water_meta['tileCoverage']):
                raise WaterError('Glacier cache has changed tile coverage')
            checked_retained_file(directory,meta['sourceGeometry'])
            checked_retained_file(directory,meta['geometry'])
            collection=json.loads((directory/'glaciers.geojson').read_text())
            validate_collection(collection)
            if len(collection['features'])!=meta['featureCount']:raise WaterError('Glacier cache count changed')
            return meta
        except (ValueError,OSError,KeyError,TypeError):
            pass  # Rebuild only from the verified retained tile set.
    progress('water-processing',CHECKING_BASEMAP_FEATURES,activeDownloads=0,downloadedBytes=0)
    guard(MAX_SOURCE_VERTICES*64+MAX_SOURCE_FEATURES*1024)
    raw=directory/'glaciers-source.geojson'
    decoded=cbmt_command('glaciers','--plan',directory/'plan.json','--tiles-dir',directory,'--output',raw)
    output=directory/'glaciers.geojson'
    guard(raw.stat().st_size*6+MIB)
    plan=water_meta['tileCoverage']['plan']
    count,vertices=assemble_cbmt(plan,raw,output)
    recipe=GLACIER_RECIPES[plan['requestedZoom']]
    meta={key:water_meta[key] for key in ('url','metadataUrl','licence','copyright','retrievedAt','coverageBounds','queryBounds','tileCoverage')}
    meta.update(title='Canada Topographic (CBMT) — mapped glacier outlines',recipe=recipe,
        sourceLayers=GLACIER_LAYERS,completeQuery=True,decodedTiles=decoded['tiles'],
        sourceFeatureCount=decoded['featureCount'],featureCount=count,vertexCount=vertices,
        sourceGeometry={'file':raw.name,'bytes':raw.stat().st_size,'sha256':common.sha(raw)},
        geometry={'file':output.name,'bytes':output.stat().st_size,'sha256':common.sha(output)},
        limitations='Published glacier polygons only; not a current ice survey or a measure of passability. Snowfields and line-only features are not inferred. Empty coverage means no glacier polygons in these published layers, not proof of ice-free ground.',
        processing='Glacier outlines decoded separately from the same fully checked CBMT tiles as water, clipped to native tile footprints and study bounds, then unioned without simplification or geometry repair. Retained for future routing use; no water barrier or routing penalty is assigned.')
    if decoded.get('recipe')!=recipe or not checked_glacier_coverage(meta,bounds):
        raise WaterError('Incomplete Canadian glacier coverage proof')
    atomic_json(metadata,meta)
    return meta


def ensure_glaciers(case,case_dir,cache_dir,progress=None,guard=None,*,refresh=False):
    """Publish independent glacier outlines without changing water barriers."""
    bounds=valid_bounds(case['bounds'])
    if not contains(CANADA_BOUNDS,bounds):return case
    case_dir,cache_dir=Path(case_dir),Path(cache_dir)
    if case_dir.is_symlink() or cache_dir.is_symlink() or not case_dir.is_dir():
        raise WaterError('Glacier output must be an existing private case directory')
    cache_dir.mkdir(parents=True,exist_ok=True)
    progress=progress or (lambda *args,**kwargs:None)
    guard=guard or default_guard(cache_dir);guard()
    existing=case.get('glaciers',{})
    source=None
    if not refresh and isinstance(existing,dict) and existing.get('file')=='glaciers.geojson' and checked_glacier_coverage(existing,bounds):
        try:
            checked_retained_file(case_dir,{**case.get('files',{}).get('glaciers.geojson',{}),'file':'glaciers.geojson'})
            collection=json.loads((case_dir/'glaciers.geojson').read_text());validate_collection(collection,MAX_OUTPUT_VERTICES)
            if len(collection['features'])!=existing.get('featureCount'):raise WaterError('Glacier feature count changed')
            if existing['coverageBounds']==bounds:
                progress('water-processing','Reusing verified glacier outlines…',downloadedBytes=0)
                return copy.deepcopy(case)
            source=case_dir/'glaciers.geojson';meta=existing
        except (ValueError,OSError):
            pass
    if source is None:
        required_proof=case.get('water',{}).get('tileCoverage') if refresh else None
        if refresh and required_proof is None:raise WaterError('Fresh mapped water proof is missing')
        directory,water_meta=cached_or_fetch(bounds,CBMT_PROVIDER,cache_dir,progress,guard,
            **({'required_proof':required_proof} if refresh else {}))
        meta=cached_glaciers(directory,water_meta,bounds,progress,guard)
        source=directory/'glaciers.geojson'
    guard(source.stat().st_size*4+MIB)
    with tempfile.TemporaryDirectory(prefix='.glaciers-publish-',dir=case_dir) as temporary:
        output=Path(temporary)/'glaciers.geojson'
        count,vertices=clip_collection(source,output,bounds)
        proof={'bytes':output.stat().st_size,'sha256':common.sha(output)}
        glacier={key:copy.deepcopy(meta[key]) for key in ('title','url','metadataUrl','licence','copyright','retrievedAt',
            'queryBounds','tileCoverage','recipe','sourceLayers','decodedTiles','sourceFeatureCount','limitations','processing')}
        glacier.update(file='glaciers.geojson',coverageBounds=list(bounds),completeQuery=True,featureCount=count,
                       vertexCount=vertices,sourceSha256=common.sha(source))
        guard(output.stat().st_size);output.replace(case_dir/'glaciers.geojson')
    progress('water-processing',f'Glacier coverage ready: {count} mapped polygons.',downloadedBytes=0)
    return {**case,'glaciers':glacier,'files':{**case.get('files',{}),'glaciers.geojson':proof}}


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
    result=ensure_glaciers(result,args.case_dir,args.cache_dir,progress)
    atomic_json(args.output_case,result)


if __name__=='__main__':
    main()
