"""Complete official-water queries, exact polygon holes and bounded caching."""
import copy
import importlib.util
import io
import json
import math
import os
from pathlib import Path
import shutil
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.parse

SPEC=importlib.util.spec_from_file_location('route_water_fetch',Path(__file__).parents[1]/'scripts/fetch-route-water.py')
water=importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(water)


class Response(io.BytesIO):
    status=200
    def __init__(self,value,length=None):
        raw=value if isinstance(value,bytes) else json.dumps(value).encode()
        super().__init__(raw)
        self.headers={'Content-Length':str(len(raw) if length is None else length)}


PROVIDER={**water.PROVIDERS['qld'],'layers':[(27,'Lake')]}
METADATA={'id':27,'name':'Lake','geometryType':'esriGeometryPolygon','supportedQueryFormats':'JSON, geoJSON',
          'fields':[{'name':'objectid','type':'esriFieldTypeOID'}],'maxRecordCount':1000,
          'copyrightText':'Official source credit','description':'Fixture layer'}
BOUNDS=[153.002,-27.998,153.038,-27.962]
OUTER=[[153,-28],[153.02,-28],[153.02,-27.98],[153,-27.98],[153,-28]]
HOLE=[[153.005,-27.995],[153.005,-27.99],[153.01,-27.99],[153.01,-27.995],[153.005,-27.995]]
OTHER=[[153.025,-27.975],[153.04,-27.975],[153.04,-27.96],[153.025,-27.96],[153.025,-27.975]]
FEATURE={'type':'Feature','properties':{'objectid':7,'name':'Lake with island'},
         'geometry':{'type':'MultiPolygon','coordinates':[[OUTER,HOLE],[OTHER]]}}


class TemporaryTest(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup);self.root=Path(tmp.name)
        self.output=self.root/'case';self.output.mkdir()
        self.cache=self.root/'cache';self.cache.mkdir()
        environment=patch.dict(os.environ,{'DATA_DIR':str(self.root/'map-data'),'VECTOR_DIR':str(self.root/'map-vector')})
        environment.start();self.addCleanup(environment.stop)
        self.case={'id':'test','title':'Test case','bounds':BOUNDS,'files':{},'source':{'url':'https://spatial-img.information.qld.gov.au/'}}


class ClippedWaterTests(unittest.TestCase):
    def test_post_clip_does_not_drop_a_line_or_point_in_the_requested_area(self):
        bounds=[0,0,1,1]
        invalid=[
            {'type':'Point','coordinates':[.5,.5]},
            {'type':'LineString','coordinates':[[0,0],[1,1]]},
            {'type':'LineString','coordinates':[[1,.25],[1,2]]},
            {'type':'MultiLineString','coordinates':[[[1,0],[1,1]],[[0,.5],[1,.5]]]},
            {'type':'MultiPoint','coordinates':[[0,0],[.5,.5]]},
            {'type':'GeometryCollection','geometries':[]},
            {'type':'GeometryCollection','geometries':[FEATURE['geometry'],{'type':'Point','coordinates':[.5,.5]}]},
            None,
        ]
        for geometry in invalid:
            with self.subTest(geometry=geometry),self.assertRaises(water.WaterError):
                water.clipped_water_area({'type':'FeatureCollection','features':[{**FEATURE,'geometry':geometry}]},bounds)

    def test_source_validation_remains_polygon_only(self):
        for geometry in ({'type':'LineString','coordinates':[[1,0],[1,1]]},
                         {'type':'GeometryCollection','geometries':[FEATURE['geometry']]}):
            with self.subTest(geometry=geometry),self.assertRaisesRegex(water.WaterError,'complete polygon'):
                water.validate_collection({'type':'FeatureCollection','features':[{**FEATURE,'geometry':geometry}]})


class QueryTests(unittest.TestCase):
    def fetch(self,ids=None,count=None,features=None,after=None,final_count=None,metadata=None,provider=PROVIDER,layer=(27,'Lake')):
        ids=[7] if ids is None else ids
        count=len(ids) if count is None else count
        replies=[metadata or METADATA,{'count':count},{'objectIdFieldName':'objectid','objectIds':ids}]
        if ids and count==len(ids):
            replies.append({'type':'FeatureCollection','features':[FEATURE] if features is None else features})
        replies.extend([{'objectIdFieldName':'objectid','objectIds':ids if after is None else after},
                        {'count':count if final_count is None else final_count}])
        class Client:
            def get(self,url,params):
                self.calls.append((url,params));return copy.deepcopy(replies.pop(0))
        client=Client();client.calls=[]
        return water.fetch_layer(client,provider,*layer,BOUNDS),client

    def test_full_multipolygon_and_hole_preserved_with_id_proof(self):
        (features,proof),client=self.fetch()
        self.assertEqual(features[0]['geometry'],FEATURE['geometry'])
        self.assertEqual(proof['objectIds'],[7])
        self.assertTrue(proof['complete'])
        geometry_query=client.calls[3][1]
        self.assertEqual(geometry_query['objectIds'],'7')
        self.assertNotIn('maxAllowableOffset',geometry_query)
        self.assertNotIn('geometryPrecision',geometry_query)
        self.assertEqual(client.calls[1][1]['spatialRel'],'esriSpatialRelIntersects')

    def test_feature_services_drop_z_without_changing_parts_holes_or_ids(self):
        xyz=copy.deepcopy(FEATURE)
        xyz['geometry']['coordinates']=[[[point+[40] for point in ring] for ring in poly]
                                        for poly in FEATURE['geometry']['coordinates']]
        for provider,layer in ((PROVIDER,(27,'Lake')),(water.PROVIDERS['nsw'],(10,'HydroArea'))):
            with self.subTest(layer=layer):
                metadata={**METADATA,'id':layer[0],'name':layer[1]}
                (features,proof),client=self.fetch(features=[xyz],metadata=metadata,provider=provider,layer=layer)
                self.assertEqual(features[0]['geometry'],FEATURE['geometry'])
                self.assertEqual(proof['objectIds'],[7])
                self.assertEqual(client.calls[3][1]['returnZ'],'false')
        with self.assertRaisesRegex(water.WaterError,'Invalid water polygon coordinates'):
            water.validate_collection({'type':'FeatureCollection','features':[xyz]})

    def test_provider_import_still_rejects_invalid_coordinates(self):
        for point in ([153,float('nan'),0],[181,-28,0],[153,-28,0,0],
                      [153,-28,None],[153,-28,float('inf')],[153,-28,True]):
            with self.subTest(point=point),self.assertRaisesRegex(water.WaterError,'Invalid water polygon coordinates'):
                broken=copy.deepcopy(FEATURE)
                broken['geometry']['coordinates'][0][0][1]=point
                self.fetch(features=[broken])

    def test_xyz_import_rejects_misordered_axes_instead_of_guessing(self):
        for reorder,error in (
                (lambda x,y: [40,x,y], 'Invalid water polygon coordinates'),
                (lambda x,y: [x,40,y], 'miss the requested area')):
            with self.subTest(error=error),self.assertRaisesRegex(water.WaterError,error):
                wrong=copy.deepcopy(FEATURE)
                wrong['geometry']['coordinates']=[[[reorder(*p) for p in ring] for ring in poly]
                                                   for poly in FEATURE['geometry']['coordinates']]
                self.fetch(features=[wrong])

    def test_zero_water_requires_independent_count_and_final_id_check(self):
        (features,proof),client=self.fetch(ids=[])
        self.assertEqual(features,[])
        self.assertEqual(proof['count'],0)
        self.assertEqual(len(client.calls),5)
        self.assertEqual(water.id_list({'objectIdFieldName':'objectid','objectIds':None},'objectid',0),[])
        for response in ({'objectIdFieldName':'objectid','objectIds':None}, {'objectIdFieldName':'objectid'},
                         {'objectIdFieldName':'objectid','objectIds':[7,7]}):
            with self.subTest(response=response),self.assertRaises(water.WaterError):
                water.id_list(response,'objectid')

    def test_truncated_missing_duplicate_changed_results_fail(self):
        for kwargs in ({'count':2},{'features':[]},{'features':[FEATURE,FEATURE]}, {'after':[7,8]}, {'final_count':2},
                       {'metadata':{**METADATA,'name':'Different dataset'}},
                       {'features':[{**FEATURE,'geometry':None}]}):
            with self.subTest(kwargs=kwargs),self.assertRaises(water.WaterError):
                self.fetch(**kwargs)

    def test_polygon_input_rejects_open_rings_and_lines(self):
        for geometry in ({'type':'LineString','coordinates':OUTER},
                         {'type':'Polygon','coordinates':[OUTER[:-1]]},
                         {'type':'Polygon','coordinates':[[[0,0],[1,0],[1,float('nan')],[0,0]]]}):
            with self.subTest(geometry=geometry),self.assertRaises(water.WaterError):
                water.validate_collection({'type':'FeatureCollection','features':[{**FEATURE,'geometry':geometry}]})
        with self.assertRaises(water.WaterError):
            water.validate_collection({'type':'FeatureCollection','features':[None]})

    def test_canadian_bbox_uses_shared_basemap_water(self):
        for bounds in ([-126.4,52.1,-126.2,52.3],[-115.58,51.16,-115.55,51.19],[-118.1,52.8,-118,52.9]):
            self.assertEqual(water.provider_for({'bounds':bounds}),water.CBMT_PROVIDER)
        self.assertEqual(water.provider_for({'bounds':[151,-29,151.1,-28.9],'source':{'url':'https://maps.six.nsw.gov.au/'}}),'nsw')
        with self.assertRaises(water.WaterError):
            water.provider_for({'bounds':[1,2,3,4]})

    def test_global_terrain_marks_water_unknown_without_an_empty_barrier_asset(self):
        bounds=[7.7,46.5,7.8,46.6]
        case={'bounds':bounds,'source':{'id':'mapterhorn'},'water':{'file':'water.geojson'},
              'files':{'water.geojson':{'sha256':'stale'},'elevation.f32':{'sha256':'keep'}}}
        with patch.object(water,'cached_or_fetch') as acquire:
            result=water.ensure_water(case,Path('/unused-case'),Path('/unused-cache'))
        acquire.assert_not_called()
        self.assertNotIn('water',result);self.assertNotIn('water.geojson',result['files'])
        self.assertEqual(result['waterCoverage']['state'],'unavailable')
        self.assertTrue(water.checked_unavailable_water(result));self.assertIn('water',case)
        for change in ({'source':{'id':'canada-mrdem-30'}},{'bounds':[-115.58,51.16,-115.55,51.19]},
                       {'waterCoverage':{**result['waterCoverage'],'reason':'request-failed'}},
                       {'files':{'water.geojson':{'sha256':'pretend-empty'}}}):
            self.assertFalse(water.checked_unavailable_water({**result,**change}))

    def test_canadian_boundary_uses_whole_envelope_and_rejects_cross_border_or_changed_proof(self):
        bounds=[-115.58,51.16,-115.55,51.19]
        class Client:
            calls=[]
            def get(self,url,params):
                self.calls.append((url,params))
                if not url.endswith('/query'):
                    spec=next(value for value in water.JURISDICTIONS.values() if value['url']==url)
                    return {**spec,'geometryType':'esriGeometryPolygon','fields':[{'name':'OBJECTID','type':'esriFieldTypeOID'}]}
                if params.get('returnCountOnly'):return {'count':self.count}
                return {'objectIdFieldName':'OBJECTID','objectIds':self.ids}
        client=Client();client.count=1;client.ids=[1]
        provider,proof=water.canadian_provider(client,bounds)
        self.assertEqual(provider,'ab');self.assertTrue(water.checked_jurisdiction(proof,bounds))
        for _,query in client.calls[1:]:
            self.assertEqual(query['spatialRel'],'esriSpatialRelWithin')
            self.assertEqual(json.loads(query['geometry'])['xmin'],bounds[0])
        client.count=0;client.ids=None
        with self.assertRaisesRegex(water.WaterError,'cross-border'):
            water.canadian_provider(client,bounds)
        client.count=1;client.ids=[]
        with self.assertRaisesRegex(water.WaterError,'incomplete'):
            water.canadian_provider(client,bounds)
        self.assertFalse(water.checked_jurisdiction(proof,[-116,51,-115,52]))

    def test_alberta_filter_is_applied_to_all_queries_and_icefields_rejected(self):
        provider=water.PROVIDERS['ab'];metadata={**METADATA,'id':72,'name':'Lake/River (20K)'}
        feature=copy.deepcopy(FEATURE);feature['properties']['FEATURE_TYPE']='RIV-MAJ'
        class Client:
            calls=[]
            def get(self,url,params):
                self.calls.append(params)
                if not url.endswith('/query'):return metadata
                if params.get('returnCountOnly'):return {'count':1}
                if params.get('returnIdsOnly'):return {'objectIdFieldName':'objectid','objectIds':[7]}
                return {'type':'FeatureCollection','features':[feature]}
        client=Client();features,proof=water.fetch_layer(client,provider,72,'Lake/River (20K)',BOUNDS)
        self.assertEqual(len(features),1)
        self.assertTrue(all(q['where']==provider['where'] for q in client.calls[1:]))
        self.assertNotIn('ICEFIELD',provider['where']);self.assertNotIn('QUARRY',provider['where'])
        feature['properties']['FEATURE_TYPE']='ICEFIELD'
        with self.assertRaisesRegex(water.WaterError,'non-water'):
            water.fetch_layer(client,provider,72,'Lake/River (20K)',BOUNDS)


class CanadianReuseTests(TemporaryTest):
    def test_unproven_bc_water_cannot_be_reused_for_alberta(self):
        self.case['bounds']=[-115.58,51.16,-115.55,51.19]
        asset=self.output/'water.geojson';asset.write_text('{"type":"FeatureCollection","features":[]}')
        self.case['water']={'title':'BC Freshwater Atlas','coverageBounds':self.case['bounds'],'featureCount':0,
            'completeQuery':True,'queryLayers':[{'complete':True,'count':0,'objectIds':[]}],'url':water.BC}
        self.case['files']['water.geojson']={'bytes':asset.stat().st_size,'sha256':water.common.sha(asset)}
        with patch.object(water,'fetch_cache',side_effect=water.WaterError('fresh jurisdiction check required')) as fetch,\
                self.assertRaisesRegex(water.WaterError,'fresh jurisdiction'):
            water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
        self.assertEqual(fetch.call_args.args[1],water.CBMT_PROVIDER)
        self.assertEqual(json.loads(asset.read_text())['features'],[])

    def test_verified_provincial_query_can_cover_a_contained_crop(self):
        bounds=[-123.06,49.94,-123.04,49.96];self.case['bounds']=bounds
        asset=self.output/'water.geojson';asset.write_text('{"type":"FeatureCollection","features":[]}')
        jurisdiction={'provider':'bc','url':water.JURISDICTIONS['bc']['url'],'complete':True,'count':1,'objectIds':[1617],
            'spatialRel':'esriSpatialRelWithin','queryBounds':[-123.07,49.93,-123.03,49.97]}
        self.case['water']={'coverageBounds':bounds,'featureCount':0,'completeQuery':True,'jurisdiction':jurisdiction,
            'queryLayers':[{'complete':True,'count':0,'objectIds':[]}]}
        self.case['files']['water.geojson']={'bytes':asset.stat().st_size,'sha256':water.common.sha(asset)}
        with patch.object(water,'fetch_cache') as fetch:
            updated=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
        fetch.assert_not_called();self.assertEqual(updated,self.case)
        for invalid in ({'complete':True,'plan':{}},None):
            broken=copy.deepcopy(self.case);broken['water']['tileCoverage']=invalid
            self.assertFalse(water.checked_canadian_water(broken['water'],bounds),'present invalid tile proof cannot fall back to valid jurisdiction')


class ParallelTests(TemporaryTest):
    def test_large_verified_tile_plan_budgets_every_cached_or_downloaded_source(self):
        tiles=[{'id':str(i),'file':f'tile-{i}.pbf','url':f'https://tiles.test/{i}.pbf','clipBounds':BOUNDS} for i in range(400)]
        plan={'tiles':tiles,'bounds':BOUNDS,'requestedZoom':12}
        empty={'type':'FeatureCollection','features':[]}
        def command(*args):
            if args[0]=='plan':return plan
            self.assertEqual(args[0],'decode')
            Path(args[args.index('--output')+1]).write_text(json.dumps(empty))
            return {'tiles':[{'id':tile['id']} for tile in tiles],'featureCount':0}
        def assemble(plan,raw,output):
            output.write_text(raw.read_text());return 0,0
        raw=self.root/'raw.pbf';raw.write_bytes(b'tile')
        for cached in (False,True):
            with self.subTest(cached=cached),patch.object(water,'map_cache_paths',return_value=(raw if cached else self.root/'missing',168)),\
                    patch.object(water.urllib.request,'urlopen',side_effect=lambda *a,**k:Response(b'tile')) as network,\
                    patch.object(water,'cbmt_command',side_effect=command),patch.object(water,'checked_tile_coverage',return_value=True),\
                    patch.object(water,'assemble_cbmt',side_effect=assemble):
                directory,meta=water.fetch_cbmt_cache(BOUNDS,self.cache,lambda *a,**k:None,lambda _:None)
            self.assertEqual(len(meta['responses']),401)
            self.assertEqual(network.call_count,0 if cached else 401)
            self.assertEqual(meta['reusedBytes' if cached else 'downloadedBytes'],401*4)
            self.assertTrue(all(item['complete'] for item in meta['responses']))
            self.assertTrue((directory/'water.geojson').exists())
        self.assertEqual(water.RegionalClient(self.cache,lambda _:None,lambda *a,**k:None).max_requests,250,'other query services keep their existing request cap')

    def test_independent_water_layers_are_fetched_concurrently(self):
        barrier=threading.Barrier(5,timeout=3)
        completed=[]
        def fetch(client,provider,layer_id,name,bounds):
            barrier.wait()
            return [],{'layer':layer_id,'name':name,'count':0,'objectIds':[],'complete':True}
        def clip(source,target,bounds,**kwargs):
            target.write_text(source.read_text());return 0,0
        with patch.object(water,'fetch_layer',side_effect=fetch),patch.object(water,'clip_collection',side_effect=clip):
            directory,meta=water.fetch_cache(BOUNDS,'qld',self.cache,lambda *a,**kw:completed.append(kw),lambda _:None)
        self.assertEqual(len(meta['layers']),5)
        self.assertTrue(any(p.get('completed')==5 and p.get('total')==5 for p in completed))
        self.assertTrue((directory/'water.geojson').exists())


class TransferTests(TemporaryTest):
    def client(self):
        return water.RegionalClient(self.cache,lambda n=0:None,lambda *a,**k:None)

    def test_request_budget_still_bounds_cached_and_downloaded_responses(self):
        client=self.client();client.max_requests=2;raw=self.root/'raw.pbf';raw.write_bytes(b'tile')
        client.reuse_binary(raw,water.CBMT_URL,0)
        with patch.object(water.urllib.request,'urlopen',return_value=Response(b'tile')) as network:
            client.get(water.CBMT_URL,binary=True)
            with self.assertRaisesRegex(water.WaterError,'request/time limit'):client.get(water.CBMT_URL,binary=True)
        self.assertEqual(network.call_count,1)
        with self.assertRaisesRegex(water.WaterError,'size/request limit'):client.reuse_binary(raw,water.CBMT_URL,0)

    def test_service_errors_and_transfer_limit_never_become_empty(self):
        for response in ({'error':{'message':'Unavailable'}},{'exceededTransferLimit':True,'features':[]},{'remark':'timeout'}):
            client=self.client()
            with self.subTest(response=response),patch.object(water.urllib.request,'urlopen',return_value=Response(response)),\
                    self.assertRaisesRegex(water.WaterError,'error or truncated'):
                client.get(PROVIDER['url'],{'f':'json'})
            self.assertGreater(client.downloaded,0)
            self.assertFalse(client.requests[-1]['complete'])

    def test_short_response_retries_are_bounded_and_bytes_counted(self):
        client=self.client()
        with patch.object(water.urllib.request,'urlopen',side_effect=lambda *a,**k:Response(b'123',length=7)) as network,\
                patch.object(water.time,'sleep'),self.assertRaisesRegex(water.WaterError,'3 bounded attempts'):
            client.get(PROVIDER['url'],{'f':'json'})
        self.assertEqual(network.call_count,3)
        self.assertEqual(client.downloaded,9)
        self.assertEqual(len(list(self.cache.glob('response-*.json'))),3)

    def test_declared_oversize_refused_before_body_read(self):
        client=self.client(); response=Response(b'123456')
        with patch.object(water,'MAX_RESPONSE_BYTES',5),patch.object(water.urllib.request,'urlopen',return_value=response),\
                self.assertRaisesRegex(water.WaterError,'response size'):
            client.get(PROVIDER['url'],{})
        self.assertEqual(client.downloaded,0)

    def test_binary_gzip_is_retained_and_charged_without_unbounded_decompression(self):
        import gzip
        payload=gzip.compress(b'tile geometry');response=Response(payload);response.headers['Content-Encoding']='gzip'
        client=self.client()
        with patch.object(water.urllib.request,'urlopen',return_value=response):
            path=client.get(water.CBMT_URL+'/tile/13/2725/1450.pbf',binary=True)
        self.assertEqual(path.read_bytes(),payload);self.assertEqual(client.downloaded,len(payload));self.assertTrue(client.requests[0]['complete'])

    def test_binary_urls_keep_normal_cache_keys_but_live_queries_bypass_cache(self):
        client=self.client()
        with patch.object(water.urllib.request,'urlopen',side_effect=lambda *a,**k:Response({'index':[1,1,1,1]})) as network:
            client.get(water.CBMT_INDEX,binary=True)
            client.get(PROVIDER['url'],{'f':'json'})
        binary=network.call_args_list[0].args[0];live=network.call_args_list[1].args[0]
        self.assertEqual(binary.full_url,water.CBMT_INDEX);self.assertNotIn('Cache-control',binary.headers)
        self.assertIn('_qtopoRequest=',live.full_url);self.assertEqual(live.headers['Cache-control'],'no-cache')

    def test_raw_cache_reuse_is_fresh_bounded_nonempty_and_checksums_snapshot(self):
        client=self.client();source=self.root/'raw.pbf';source.write_bytes(b'raw tile')
        snapshot=client.reuse_binary(source,water.CBMT_URL,168)
        self.assertEqual(snapshot.read_bytes(),source.read_bytes());self.assertEqual(client.downloaded,0)
        self.assertEqual(client.reused,8);self.assertEqual(client.requests[0]['cache'],'map-raw')
        source.write_bytes(b'changed');self.assertEqual(snapshot.read_bytes(),b'raw tile')
        os.utime(source,(0,0));self.assertIsNone(client.reuse_binary(source,water.CBMT_URL,168))
        self.assertIsNotNone(client.reuse_binary(source,water.CBMT_URL,0),'TTL zero keeps the server cache policy')
        source.write_bytes(b'');self.assertIsNone(client.reuse_binary(source,water.CBMT_URL,0))
        source.write_bytes(b'oversized')
        with patch.object(water,'MAX_RESPONSE_BYTES',5):self.assertIsNone(client.reuse_binary(source,water.CBMT_URL,0))
        link=self.root/'linked.pbf';link.symlink_to(source)
        self.assertIsNone(client.reuse_binary(link,water.CBMT_URL,0))


@unittest.skipUnless(shutil.which('ogr2ogr') and shutil.which('node'),'Node decoding and GDAL topology fixtures')
class CanadianTileIntegrationTests(TemporaryTest):
    def test_shared_native_tiles_survive_deleted_study_and_reuse_without_network(self):
        bounds,serve,calls=self.source(glacier=True)
        with patch.dict(os.environ,{'QTOPO_STUDY_CACHE_DIR':str(self.root/'pool')}):
            with patch.object(water.urllib.request,'urlopen',side_effect=serve):
                first,meta=water.fetch_cbmt_cache(bounds,self.cache,lambda *a,**k:None,lambda *a:None)
            objects=list((self.root/'pool'/'objects').glob('*.blob'))
            self.assertTrue(objects);self.assertTrue(all(file.stat().st_nlink>1 for file in objects))
            shutil.rmtree(self.cache);self.cache.mkdir()
            self.assertTrue(all(file.stat().st_nlink==1 for file in objects))
            with patch.object(water.urllib.request,'urlopen',side_effect=AssertionError('Shared source must avoid network')) as network:
                second,reused=water.fetch_cbmt_cache(bounds,self.cache,lambda *a,**k:None,lambda *a:None)
            network.assert_not_called();self.assertEqual(reused['downloadedBytes'],0)
            self.assertGreater(reused['reusedBytes'],0)
            self.assertEqual(reused['tileCoverage']['tiles'],meta['tileCoverage']['tiles'])
            self.assertTrue(all(file.stat().st_nlink>1 for file in objects))

    def source(self,dry_only=False,missing=False,glacier=False):
        # Reuse recorded protobuf bodies as synthetic z12 HTTP responses.
        # Their actual z13 positions/resolution are tested in the JS fixture suite.
        native=[(12,648,1390)] if glacier else [(12,724,1362)] if dry_only else [(12,724,1362),(12,725,1362)]
        index=[0,0,0,0]
        for z,x,y in native:
            branch=index
            for level in range(z):
                scale=2**(z-level-1);quadrant=(y//scale%2)*2+x//scale%2
                if level==z-1:branch[quadrant]=1
                else:
                    if not isinstance(branch[quadrant],list):branch[quadrant]=[0,0,0,0]
                    branch=branch[quadrant]
        lat=lambda row:math.atan(math.sinh(math.pi*(1-2*row/2**12)))*180/math.pi
        bounds=[min(x for _,x,_ in native)/2**12*360-180,lat(max(y for _,_,y in native)+1),
                (max(x for _,x,_ in native)+1)/2**12*360-180,lat(min(y for _,_,y in native))]
        bounds=[bounds[0]+1e-9,bounds[1]+1e-9,bounds[2]-1e-9,bounds[3]-1e-9]
        calls=[]
        def serve(request,**kwargs):
            url=urllib.parse.urlparse(request.full_url);calls.append(url.path)
            if url.path.endswith('/tilemap'):return Response({'index':index})
            if missing and url.path.endswith('/725.pbf'):raise OSError('missing boundary tile')
            suffix='garibaldi-islands' if glacier else 'divide-dry' if url.path.endswith('/724.pbf') else 'divide'
            raw=(Path(__file__).parent/'fixtures'/f'canada-{suffix}-z13.pbf').read_bytes()
            response=Response(raw)
            if raw[:2]==b'\x1f\x8b':response.headers['Content-Encoding']='gzip'
            return response
        return bounds,serve,calls

    def test_complete_adjacent_tiles_preserve_island_and_reuse_checksums(self):
        bounds,serve,calls=self.source();self.case['bounds']=bounds;events=[]
        def progress(phase,message,**values):events.append({'phase':phase,'message':message,**copy.deepcopy(values)})
        with patch.object(water.urllib.request,'urlopen',side_effect=serve):
            updated=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None,progress=progress)
        self.assertEqual(len(calls),3)
        self.assertEqual({e['message'] for e in events if e['phase']=='water-processing' and e['message'].startswith('Checking ')},
                         {'Checking basemap features…'})
        self.assertIn('Canada Topographic',updated['water']['title'])
        proof=updated['water']['tileCoverage'];self.assertEqual(len(proof['tiles']),2)
        chunks=[event['chunks'] for event in events if event.get('chunks')]
        self.assertEqual([chunk['state'] for chunk in chunks[0]],['queued','queued'])
        self.assertTrue(any(any(chunk['state']=='downloading' for chunk in snapshot) for snapshot in chunks))
        self.assertEqual(chunks[-1],[{'id':i,'bounds':tile['clipBounds'],'state':'ready'} for i,tile in enumerate(proof['plan']['tiles'])])
        self.assertTrue(water.checked_canadian_water(updated['water'],bounds))
        collection=json.loads((self.output/'water.geojson').read_text())
        holes=sum(len(rings)-1 for f in collection['features'] for rings in
            ([f['geometry']['coordinates']] if f['geometry']['type']=='Polygon' else f['geometry']['coordinates']))
        self.assertEqual(holes,1)
        with patch.object(water.urllib.request,'urlopen') as network:
            again=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None,progress=progress)
        network.assert_not_called();self.assertEqual(again['files'],updated['files'])
        self.assertEqual(events[-1]['chunks'],chunks[-1],'cached water keeps its checked geographic grid')
        directory=next(self.cache.glob('query-*/metadata.json')).parent
        tile=directory/proof['plan']['tiles'][0]['file'];tile.write_bytes(b'changed')
        with self.assertRaisesRegex(water.WaterError,'checksum'):
            water.cache_metadata(directory,bounds,water.CBMT_PROVIDER)

    def legacy_command(self, *args):
        if args[0]!='plan':return self.default_command(*args)
        index=Path(args[args.index('--index')+1])
        bounds=args[args.index('--bounds')+1]
        return json.loads(water.common.run('node','-e',
            "const fs=require('node:fs'); const {planTiles}=require(process.argv[1]); process.stdout.write(JSON.stringify(planTiles(JSON.parse(process.argv[2]),JSON.parse(fs.readFileSync(process.argv[3])).index,process.argv[4],16)))",
            water.CBMT_TOOL,bounds,index,water.common.sha(index)))

    def test_expansion_reuses_old_study_pins_but_only_downloads_new_tiles(self):
        full,serve,calls=self.source();west,south,east,north=full
        original=[west,south,(west+east)/2-1e-8,north]
        self.case['bounds']=original
        expanded_cache=self.root/'expanded-cache';expanded_cache.mkdir()
        self.default_command=water.cbmt_command
        with patch.dict(os.environ,{'QTOPO_STUDY_CACHE_DIR':'','VECTOR_TTL_HOURS':'1'}),\
                patch.object(water.urllib.request,'urlopen',side_effect=serve):
            with patch.object(water,'cbmt_command',side_effect=self.legacy_command):
                active=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
            self.assertEqual(active['water']['tileCoverage']['plan']['recipe'],'cbmt-inland-z16-v1')
            self.assertEqual(len(calls),2)
            original_query=next(self.cache.glob('query-*/metadata.json')).parent
            tile=next(original_query.glob('tile-*.pbf'))
            os.utime(tile,(0,0))
            pinned=water.study_pinned_water(active,self.cache)
            self.assertEqual(len(pinned),1)
            self.assertEqual(next(iter(pinned.values()))[1],tile)
            calls.clear()
            expanded=water.ensure_water({**active,'bounds':full},self.output,expanded_cache,
                guard=lambda n=0:None,pinned=pinned)
        self.assertEqual(len(calls),2,'the index and only the new tile are fetched')
        self.assertFalse(any(call.endswith('/724.pbf') for call in calls))
        self.assertEqual(expanded['water']['tileCoverage']['plan']['recipe'],'cbmt-inland-z12-v1')
        self.assertEqual(len(expanded['water']['tileCoverage']['tiles']),2)
        query=next(expanded_cache.glob('query-*/metadata.json')).parent
        ledger=json.loads((query/'requests.json').read_text())
        self.assertEqual(sum(x.get('cache')=='pinned-study-source' for x in ledger['requests']),1)
        self.assertTrue(all(x.get('elapsedMs',-1)>=0 for x in ledger['requests'] if not x.get('cache')))
        self.assertGreaterEqual(ledger['previousLedgerWriteMs'],0)
        bad={**active,'water':{**active['water'],'tileCoverage':{}}}
        self.assertEqual(water.study_pinned_water(bad,self.cache),{})

    def test_manual_refresh_bypasses_pins_and_both_local_map_and_query_cache(self):
        bounds,serve,calls=self.source(glacier=True);self.case['bounds']=bounds
        self.default_command=water.cbmt_command
        with patch.object(water.urllib.request,'urlopen',side_effect=serve):
            with patch.object(water,'cbmt_command',side_effect=self.legacy_command):
                active=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
                active=water.ensure_glaciers(active,self.output,self.cache,guard=lambda n=0:None)
            self.assertEqual(active['glaciers']['recipe'],'cbmt-glaciers-z16-v1')
            self.assertTrue(water.checked_glacier_coverage(active['glaciers'],bounds))
            query=next(self.cache.glob('query-*/metadata.json')).parent
            index,_=water.map_cache_paths()
            index.parent.mkdir(parents=True);shutil.copyfile(query/'index.json',index)
            tile=active['water']['tileCoverage']['plan']['tiles'][0]
            raw_path,_=water.map_cache_paths(tile)
            raw_path.parent.mkdir(parents=True);shutil.copyfile(query/tile['file'],raw_path)
            calls.clear()
            refreshed=water.ensure_water(active,self.output,self.cache,guard=lambda n=0:None,
                pinned=water.study_pinned_water(active,self.cache),refresh=True)
            self.assertEqual(len(calls),2,'refresh fetches the index and tile, even with every local cache present')
            refreshed=water.ensure_glaciers(refreshed,self.output,self.cache,guard=lambda n=0:None,refresh=True)
            self.assertEqual(len(calls),2,'glaciers use precisely the checked refresh tiles without another fetch')
        self.assertEqual(refreshed['glaciers']['tileCoverage'],refreshed['water']['tileCoverage'])
        self.assertEqual(refreshed['glaciers']['recipe'],'cbmt-glaciers-z12-v1')
        self.assertFalse(water.checked_glacier_coverage({**refreshed['glaciers'],'recipe':'cbmt-glaciers-z16-v1'},bounds))

    def test_missing_boundary_tile_never_publishes_partial_or_empty_water(self):
        bounds,serve,_=self.source(missing=True);self.case['bounds']=bounds;events=[]
        with patch.object(water.urllib.request,'urlopen',side_effect=serve),patch.object(water.time,'sleep'),\
                self.assertRaisesRegex(water.WaterError,'3 bounded attempts'):
            water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None,progress=lambda *args,**values:events.append(copy.deepcopy(values)))
        self.assertFalse((self.output/'water.geojson').exists());self.assertFalse(list(self.cache.glob('query-*/metadata.json')))
        self.assertTrue(any(chunk['state']=='error' for chunk in events[-1]['chunks']))

    def test_decoded_empty_published_tile_has_complete_proof_and_remains_reusable(self):
        bounds,serve,_=self.source(dry_only=True);self.case['bounds']=bounds
        with patch.object(water.urllib.request,'urlopen',side_effect=serve):
            updated=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
        self.assertEqual(updated['water']['featureCount'],0);self.assertTrue(water.checked_canadian_water(updated['water'],bounds))
        with patch.object(water.urllib.request,'urlopen') as network:
            self.assertEqual(water.ensure_water(updated,self.output,self.cache,guard=lambda n=0:None),updated)
        network.assert_not_called()
        broken=copy.deepcopy(updated);broken['water']['tileCoverage']['tiles']=[]
        self.assertFalse(water.checked_canadian_water(broken['water'],bounds))

    def test_glaciers_reuse_same_downloads_and_publish_separately_with_crop_proof(self):
        bounds,serve,calls=self.source(glacier=True);self.case['bounds']=bounds
        with patch.object(water.urllib.request,'urlopen',side_effect=serve):
            updated=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
        water_bytes=(self.output/'water.geojson').read_bytes()
        with patch.object(water.urllib.request,'urlopen') as network:
            updated=water.ensure_glaciers(updated,self.output,self.cache,guard=lambda n=0:None)
            self.assertEqual(water.ensure_glaciers(updated,self.output,self.cache,guard=lambda n=0:None),updated)
        network.assert_not_called();self.assertEqual(len(calls),2)
        self.assertEqual((self.output/'water.geojson').read_bytes(),water_bytes)
        self.assertEqual(updated['glaciers']['featureCount'],1)
        self.assertEqual(updated['glaciers']['decodedTiles'][0]['vertexCount'],58)
        self.assertTrue(water.checked_glacier_coverage(updated['glaciers'],bounds))
        self.assertEqual(updated['files']['glaciers.geojson']['sha256'],water.common.sha(self.output/'glaciers.geojson'))
        smaller=copy.deepcopy(updated);smaller['bounds']=[bounds[0]+.001,bounds[1]+.001,bounds[2]-.001,bounds[3]-.001]
        with patch.object(water.urllib.request,'urlopen') as network:
            cropped=water.ensure_glaciers(smaller,self.output,self.cache,guard=lambda n=0:None)
        network.assert_not_called();self.assertEqual(cropped['glaciers']['coverageBounds'],smaller['bounds'])
        self.assertTrue(water.checked_glacier_coverage(cropped['glaciers'],smaller['bounds']))
        broken=copy.deepcopy(cropped['glaciers']);broken['decodedTiles'][0]['sha256']='f'*64
        self.assertFalse(water.checked_glacier_coverage(broken,smaller['bounds']))

    def test_matching_map_cache_supplies_index_and_native_tiles_without_network(self):
        import gzip
        bounds,serve,calls=self.source(glacier=True);self.case['bounds']=bounds
        with patch.dict(os.environ,{'DATA_DIR':str(self.root/'map-data'),'VECTOR_DIR':str(self.root/'map-vector')}):
            index_path,_=water.map_cache_paths();index_path.parent.mkdir(parents=True)
            index_path.write_bytes(serve(water.urllib.request.Request(water.CBMT_INDEX)).read())
            plan=water.cbmt_command('plan','--index',index_path,'--bounds',json.dumps(bounds))
            for tile in plan['tiles']:
                raw=serve(water.urllib.request.Request(tile['url'])).read()
                if raw[:2]==b'\x1f\x8b':raw=gzip.decompress(raw)
                target,_=water.map_cache_paths(tile);target.parent.mkdir(parents=True);target.write_bytes(raw)
            with patch.object(water.urllib.request,'urlopen') as network:
                updated=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
                updated=water.ensure_glaciers(updated,self.output,self.cache,guard=lambda n=0:None)
            network.assert_not_called()
        directory=next(self.cache.glob('query-*/metadata.json')).parent
        meta=water.cache_metadata(directory,bounds,water.CBMT_PROVIDER)
        self.assertEqual(meta['downloadedBytes'],0);self.assertGreater(meta['reusedBytes'],0)
        self.assertTrue(all(item['cache']=='map-raw' for item in meta['responses']))
        self.assertEqual(updated['glaciers']['featureCount'],1)


@unittest.skipUnless(shutil.which('ogr2ogr'),'GDAL CLI topology and clipping fixtures')
class IntegrationTests(TemporaryTest):
    def test_clip_excludes_boundary_only_contacts_and_keeps_mixed_water_area_and_holes(self):
        cover=[[.1,.1],[.4,.1],[.4,.4],[.1,.4],[.1,.1]]
        hole=[[.2,.2],[.2,.3],[.3,.3],[.3,.2],[.2,.2]]
        edge=[[1,0],[2,0],[2,1],[1,1],[1,0]]
        corner=[[1,1],[2,1],[2,2],[1,2],[1,1]]
        features=[
            {'type':'Feature','properties':{'kind':'mixed'},'geometry':{'type':'MultiPolygon','coordinates':[[cover,hole],[edge]]}},
            {'type':'Feature','properties':{'kind':'edge'},'geometry':{'type':'Polygon','coordinates':[edge]}},
            {'type':'Feature','properties':{'kind':'corner'},'geometry':{'type':'Polygon','coordinates':[corner]}},
        ]
        source=self.root/'touching.geojson';output=self.root/'area.geojson'
        source.write_text(json.dumps({'type':'FeatureCollection','features':features}))
        self.assertEqual(water.clip_collection(source,output,[0,0,1,1]),(1,10))
        result=json.loads(output.read_text())['features']
        self.assertEqual(len(result),1)
        self.assertEqual(result[0]['properties']['kind'],'mixed')
        geometry=result[0]['geometry']
        rings=geometry['coordinates'][0] if geometry['type']=='MultiPolygon' else geometry['coordinates']
        self.assertEqual(len(rings),2)
        self.assertEqual(set(map(tuple,rings[0])),set(map(tuple,cover)))
        self.assertEqual(set(map(tuple,rings[1])),set(map(tuple,hole)))

    def test_remote_self_intersection_can_be_cropped_without_repairing_inside_water_or_island(self):
        ring=[[-1,-1],[3,-1],[3,3],[2,2],[3,2],[2,3],[-1,3],[-1,-1]]
        island=[[.2,.2],[.2,.4],[.4,.4],[.4,.2],[.2,.2]]
        feature={**FEATURE,'geometry':{'type':'Polygon','coordinates':[ring,island]}}
        source=self.root/'remote.geojson';source.write_text(json.dumps({'type':'FeatureCollection','features':[feature]}))
        output=self.root/'clipped.geojson';count,vertices=water.clip_collection(source,output,[0,0,1,1])
        result=json.loads(output.read_text())['features'][0]['geometry']['coordinates'][0]
        self.assertEqual(count,1);self.assertEqual(vertices,10)
        self.assertEqual(set(map(tuple,result[0])),{(0,0),(1,0),(1,1),(0,1)})
        self.assertEqual(set(map(tuple,result[1])),set(map(tuple,island)),'original island edges stay unchanged')
        # The same invalid source is never accepted where the crossing itself
        # is inside the requested area, even though a clipping operation exists.
        with self.assertRaisesRegex(water.WaterError,'within the study'):
            water.clip_collection(source,self.root/'bad.geojson',[0,0,4,4])

    def service(self,features=None):
        features=[FEATURE] if features is None else features
        def serve(request,**kwargs):
            q=urllib.parse.parse_qs(urllib.parse.urlparse(request.full_url).query)
            if not urllib.parse.urlparse(request.full_url).path.endswith('/query'):
                return Response(METADATA)
            if q.get('returnCountOnly')==['true']:
                return Response({'count':len(features)})
            if q.get('returnIdsOnly')==['true']:
                # Match the real QLD service's null empty-array encoding.
                return Response({'objectIdFieldName':'objectid','objectIds':[f['properties']['objectid'] for f in features] or None})
            return Response({'type':'FeatureCollection','features':features})
        return serve

    def ensure(self,features=None,progress=lambda *args,**kwargs:None):
        with patch.dict(water.PROVIDERS,{'qld':PROVIDER}),patch.object(water.urllib.request,'urlopen',side_effect=self.service(features)):
            return water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None,progress=progress)

    def test_real_gdal_clip_keeps_multiple_polygons_and_island_hole(self):
        before=copy.deepcopy(self.case);events=[]
        updated=self.ensure(progress=lambda phase,message,**values:events.append((phase,message)))
        self.assertIn(('water-processing','Checking basemap features…'),events)
        self.assertEqual(updated['water']['title'],PROVIDER['title'])
        self.assertEqual(self.case,before)
        collection=json.loads((self.output/'water.geojson').read_text())
        parts=collection['features'][0]['geometry']['coordinates']
        self.assertEqual(len(parts),2)
        self.assertEqual(sorted(map(len,parts)),[1,2])
        for part in parts:
            for ring in part:
                for x,y in ring:
                    self.assertTrue(BOUNDS[0]-1e-12<=x<=BOUNDS[2]+1e-12)
                    self.assertTrue(BOUNDS[1]-1e-12<=y<=BOUNDS[3]+1e-12)
        self.assertEqual(updated['water']['coverageBounds'],BOUNDS)
        self.assertTrue(updated['water']['completeQuery'])
        self.assertEqual(updated['files']['water.geojson']['sha256'],water.common.sha(self.output/'water.geojson'))
        self.assertEqual(len(list(self.cache.glob('query-*/response-*.json'))),6)

    def test_complete_empty_query_publishes_empty_and_legacy_empty_refetches(self):
        (self.output/'water.geojson').write_text('{"type":"FeatureCollection","features":[]}')
        # A bare flag is insufficient without the retained per-layer proof.
        self.case['water']={'coverageBounds':BOUNDS,'featureCount':0,'completeQuery':True}
        self.case['files']['water.geojson']={'bytes':(self.output/'water.geojson').stat().st_size,'sha256':water.common.sha(self.output/'water.geojson')}
        updated=self.ensure(features=[])
        self.assertTrue(updated['water']['completeQuery'])
        self.assertEqual(updated['water']['featureCount'],0)
        self.assertEqual(updated['water']['queryLayers'][0]['count'],0)
        self.assertEqual(len(list(self.cache.glob('query-*/response-*.json'))),5)

    def test_legacy_water_without_coverage_bounds_gets_a_complete_fresh_query(self):
        (self.output/'water.geojson').write_text(json.dumps({'type':'FeatureCollection','features':[FEATURE]}))
        self.case['water']={'file':'water.geojson','featureCount':1}
        self.case['files']['water.geojson']={'bytes':(self.output/'water.geojson').stat().st_size,
                                          'sha256':water.common.sha(self.output/'water.geojson')}
        updated=self.ensure()
        self.assertTrue(updated['water']['completeQuery'])
        self.assertEqual(updated['water']['coverageBounds'],BOUNDS)
        self.assertEqual(len(list(self.cache.glob('query-*/response-*.json'))),6)
        self.assertNotIn('coverageBounds',self.case['water'])

    def test_malformed_legacy_bounds_do_not_mask_fresh_source_errors(self):
        prior=b'previous asset must remain untouched'
        (self.output/'water.geojson').write_bytes(prior)
        for legacy in ({'featureCount':1},{'coverageBounds':None},{'coverageBounds':[1,2,3]},
                       {'coverageBounds':[153,-28,float('nan'),-27]},'old metadata'):
            self.case['water']=legacy
            with self.subTest(legacy=legacy),patch.object(water,'fetch_cache',side_effect=water.WaterError('upstream incomplete')) as acquire,\
                    self.assertRaisesRegex(water.WaterError,'upstream incomplete'):
                water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
            acquire.assert_called_once()
            self.assertEqual((self.output/'water.geojson').read_bytes(),prior)

    def test_checked_cache_reused_for_smaller_bounds_without_network(self):
        self.ensure()
        self.case['bounds']=[153.003,-27.997,153.017,-27.983]
        (self.output/'water.geojson').unlink()
        with patch.dict(water.PROVIDERS,{'qld':PROVIDER}),patch.object(water.urllib.request,'urlopen') as network:
            updated=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
        network.assert_not_called()
        self.assertEqual(updated['water']['coverageBounds'],self.case['bounds'])
        self.assertEqual(updated['water']['queryBounds'],BOUNDS)
        self.assertEqual(updated['water']['featureCount'],1)
        self.assertEqual(len(json.loads((self.output/'water.geojson').read_text())['features'][0]['geometry']['coordinates'][0]),2)

    def test_missing_proof_partial_coverage_and_tampering_are_rejected(self):
        self.ensure()
        directory=next(self.cache.glob('query-*'))
        with patch.dict(water.PROVIDERS,{'qld':PROVIDER}):
            water.cache_metadata(directory,BOUNDS,'qld')
            with self.assertRaisesRegex(water.WaterError,'coverage'):
                water.cache_metadata(directory,[153,-28,154,-27],'qld')
            path=directory/'metadata.json'; saved=json.loads(path.read_text())
            for change in ({'completeQuery':False},{'layers':[]},{'responses':[]}):
                path.write_text(json.dumps({**saved,**change}))
                with self.subTest(change=change),self.assertRaises(water.WaterError):
                    water.cache_metadata(directory,BOUNDS,'qld')
            path.write_text(json.dumps(saved))
            response=directory/saved['responses'][0]['file']; response.write_text('tampered')
            with self.assertRaisesRegex(water.WaterError,'checksum'):
                water.cache_metadata(directory,BOUNDS,'qld')

    def test_invalid_topology_and_query_failure_do_not_replace_previous_asset(self):
        prior=b'prior publication stays intact'; (self.output/'water.geojson').write_bytes(prior)
        invalid=copy.deepcopy(FEATURE)
        invalid['geometry']={'type':'Polygon','coordinates':[[[153,-28],[153.02,-27.98],[153,-27.98],[153.02,-28],[153,-28]]]}
        with self.assertRaisesRegex(water.WaterError,'topology'):
            self.ensure([invalid])
        self.assertEqual((self.output/'water.geojson').read_bytes(),prior)
        self.assertFalse(list(self.cache.glob('query-*/metadata.json')))
        self.assertTrue(list(self.cache.glob('query-*/error.json')))
        with patch.dict(water.PROVIDERS,{'qld':PROVIDER}),patch.object(water.urllib.request,'urlopen',return_value=Response({'exceededTransferLimit':True})),\
                self.assertRaises(water.WaterError):
            water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
        self.assertEqual((self.output/'water.geojson').read_bytes(),prior)

    def test_verified_existing_bc_asset_is_reused(self):
        (self.output/'water.geojson').write_text(json.dumps({'type':'FeatureCollection','features':[FEATURE]}))
        self.case['water']={'title':'BC Freshwater Atlas','coverageBounds':BOUNDS,'featureCount':1,'url':water.BC}
        self.case['files']['water.geojson']={'bytes':(self.output/'water.geojson').stat().st_size,'sha256':water.common.sha(self.output/'water.geojson')}
        with patch.object(water.urllib.request,'urlopen') as network:
            updated=water.ensure_water(self.case,self.output,self.cache,guard=lambda n=0:None)
        network.assert_not_called();self.assertEqual(updated,self.case)


if __name__=='__main__':
    unittest.main()
