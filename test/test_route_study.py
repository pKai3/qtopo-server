"""Private study inputs, resumable budgets, real numeric joins and pack reuse."""
import array
import copy
import importlib.util
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('route_study', Path(__file__).parents[1]/'scripts/prepare-route-study.py')
study = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(study)


def request(kind='endpoints'):
    return {'id':'study-test','title':'A private study','kind':kind,'marginMetres':100,
            **({'endpoints':{'start':[-126.33,52.22],'end':[-126.32,52.215]}} if kind=='endpoints' else {})}


def write_json(path,value):
    path.write_text(json.dumps(value))


def legacy_cbmt_plan(index,bounds):
    """Fixture index uses a root-level sparse ancestor, valid only for legacy proofs."""
    return json.loads(study.terrain.run('node','-e',
        "const {planTiles}=require(process.argv[1]);process.stdout.write(JSON.stringify(planTiles(JSON.parse(process.argv[2]),1,process.argv[3],16)))",
        study.water_tools.CBMT_TOOL,json.dumps(bounds),study.terrain.sha(index)))


def gpx(points, second=None):
    def segment(values):
        return '<trkseg>'+''.join(f'<trkpt lon="{p[0]}" lat="{p[1]}"><ele>100</ele></trkpt>' for p in values)+'</trkseg>'
    return '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk>'+segment(points)+(segment(second) if second else '')+'</trk></gpx>'


def make_tif(directory,values,size,gt):
    directory.mkdir(parents=True,exist_ok=True)
    raw = directory/'fixture.bin'
    numbers = array.array('f',values)
    with raw.open('wb') as stream:
        numbers.tofile(stream)
    raw.with_suffix('.hdr').write_text(f'ENVI\nsamples = {size[0]}\nlines = {size[1]}\nbands = 1\nheader offset = 0\ndata type = 4\ninterleave = bsq\nbyte order = {0 if sys.byteorder=="little" else 1}\n')
    output = directory/'elevation.tif'
    study.terrain.run('gdal_translate','-q','-of','GTiff','-a_srs','EPSG:3857','-a_nodata','-9999','-a_ullr',
                      gt[0],gt[3],gt[0]+size[0]*gt[1],gt[3]+size[1]*gt[5],raw,output)
    raw.unlink(); raw.with_suffix('.hdr').unlink()
    return output


class TemporaryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()


class InputTests(TemporaryTest):
    def test_explicit_bounds_replace_margin_and_keep_all_route_points_inside(self):
        value=request();value['bounds']=[-126.34,52.21,-126.31,52.23];value['marginMetres']=2000
        self.assertEqual(study.study_spec(value)['bounds'],value['bounds'])
        value['bounds'][0]=value['endpoints']['start'][0]
        with self.assertRaisesRegex(ValueError,'every required route point'):study.study_spec(value)
        value=request('recording');value['bounds']=[151,-29,153,-27]
        full={'points':[[152,-28],[152.1,-28.1]],'gaps':[]}
        self.assertEqual(study.study_spec(value,full)['bounds'],value['bounds'])
        full['points'].append([154,-28])
        with self.assertRaisesRegex(ValueError,'every required route point'):study.study_spec(value,full)

    def test_download_workers_follow_the_shared_map_configuration(self):
        self.assertEqual(study.download_workers({}),32)
        self.assertEqual(study.download_workers({'RELIEF_DOWNLOAD_CONCURRENCY':'16'}),16)
        self.assertEqual(study.download_workers({'RELIEF_DOWNLOAD_CONCURRENCY':'64'}),64)
        for value in ['0','65','3.5','invalid']:
            with self.subTest(value=value),self.assertRaisesRegex(ValueError,'1 to 64'):
                study.download_workers({'RELIEF_DOWNLOAD_CONCURRENCY':value})

    def read(self,text):
        file = self.root/'input.gpx'; file.write_text(text)
        return study.read_gpx(file)

    def test_sparse_points_are_continuous_only_explicit_segments_split(self):
        points = [[152,-28],[152.01,-28],[152.02,-28]]
        full = self.read(gpx(points,[[152.03,-28],[152.04,-28]]))
        self.assertEqual(len(full['points']),5)
        self.assertEqual(full['gaps'],[{'afterIndex':2,'reason':'GPX segment boundary'}])
        self.assertEqual(full['points'][0],[152,-28,100])
        route = self.read('<gpx><rte><rtept lon="152" lat="-28"/><rtept lon="152.01" lat="-28"/></rte></gpx>')
        self.assertEqual(route['gaps'],[])

    def test_dtd_bad_xml_coordinates_and_elevation_fail_clearly(self):
        invalid = ['<!DOCTYPE gpx [<!ENTITY x "oops">]><gpx>&x;</gpx>', '<gpx>', '<other/>',
                   '<gpx><trk><trkseg><trkpt lon="NaN" lat="-28"/></trkseg></trk></gpx>',
                   '<gpx><trk><trkseg><trkpt lon="152"/></trkseg></trk></gpx>',
                   '<gpx><rte><rtept lon="152" lat="-28"><ele>NaN</ele></rtept></rte></gpx>']
        for text in invalid:
            with self.subTest(text=text),self.assertRaises(ValueError):
                self.read(text)
        self.assertEqual(len(self.read(gpx([[152,-28],[154,-28]]))['points']),2)
        with self.assertRaisesRegex(ValueError,'500 km'):
            self.read(gpx([[152,-28],[159,-28]]))

    def test_file_size_limit_before_parse(self):
        file = self.root/'input.gpx'; file.write_bytes(b'123456')
        with patch.object(study,'MAX_GPX_BYTES',5),self.assertRaisesRegex(ValueError,'25 MiB'):
            study.read_gpx(file)

    def test_request_validation_and_margin_are_not_only_server_side(self):
        for change in ({'marginMetres':True},{'marginMetres':0},{'marginMetres':2001},{'id':'../escape'},
                       {'kind':'other'},{'title':' '},{'endpoints':{'start':[False,20],'end':[1,21]}},
                       {'endpoints':{'start':[1,20],'end':[1,20]}},
                       {'endpoints':{'start':[1,20],'end':[1,21],'other':[1,22]}}):
            with self.subTest(change=change),self.assertRaises(ValueError):
                study.study_spec({**request(),**change})
        spec = study.study_spec(request())
        self.assertEqual(spec['endpoints'],request()['endpoints'])
        self.assertLess(spec['bounds'][0],-126.33)

    def test_native_grid_budget_supports_barney_and_large_studies_without_resampling(self):
        for width,height in [(8943,6456),(15000,15000)]:
            bounds = [*study.geographic([0,0]),*study.geographic([width,height])]
            jobs = study.chunk_jobs(bounds,[0,1,0,height,0,-1])
            self.assertGreater(len(jobs),200)
        with self.assertRaisesRegex(ValueError,'250 million'):
            study.chunk_jobs([*study.geographic([0,0]),*study.geographic([16000,16000])],[0,1,0,16000,0,-1])

    def test_edge_chunks_extend_without_overlap_and_crop_a_46km2_region(self):
        bounds=[*study.geographic([0,0]),*study.geographic([6800,6800])]
        jobs=study.chunk_jobs(bounds,[0,1,0,6800,0,-1])
        records=[]
        for index,bbox in jobs:
            x,y=study.mercator(bbox[:2]); right,top=study.mercator(bbox[2:])
            records.append((index,{'crop':{'size':[512,512],'geotransform':[round(x),1,0,round(top),0,-1]}},None))
        self.assertEqual(len(records),14*14)
        origins=[r[1]["crop"]["geotransform"] for r in records]
        self.assertEqual(len({(g[0],g[3]) for g in origins}),196)
        self.assertTrue(all(g[0]%512==0 and (6800-g[3])%512==0 for g in origins))
        w,h,_,_=study.joined_grid(records,bounds)
        self.assertEqual((w,h),(6800,6800))
        self.assertLess(w*h,study.MAX_CELLS)

    def test_survey_selection_checks_margin_holes_and_disjoint_footprints(self):
        outer=[[0,0],[10,0],[10,10],[0,10],[0,0]]
        self.assertTrue(study.footprint_covers({'rings':[outer]},[1,1,9,9]))
        self.assertFalse(study.footprint_covers({'rings':[outer]},[-1,1,9,9]))
        hole=[[4,4],[6,4],[6,6],[4,6],[4,4]]
        self.assertFalse(study.footprint_covers({'rings':[outer,hole]},[1,1,9,9]))
        self.assertTrue(study.footprint_covers({'rings':[outer,hole]},[1,1,3,3]))
        self.assertFalse(study.footprint_covers({'rings':[]},[1,1,3,3]))

    def test_initial_stops_expand_the_acquisition_region(self):
        route={**request(),'waypoints':[[-126.36,52.24],[-126.30,52.20]]}
        spec=study.study_spec(route)
        self.assertLess(spec['bounds'][0],-126.36)
        self.assertGreater(spec['bounds'][2],-126.30)
        self.assertGreater(spec['bounds'][3],52.24)
        for points in ([[181,0]],[[1,False]],[[1,1]]*21,'wrong'):
            with self.subTest(points=points),self.assertRaises(ValueError):
                study.validate_request({**request(),'waypoints':points})
        with self.assertRaises(ValueError):
            study.validate_request({**request('recording'),'waypoints':[[1,1]]})

    def test_source_cell_requests_round_outward_to_exact_512_windows(self):
        gt=[16961671.259999998,1.1399999999999983,0,-3212268.0599999996,0,-1.14]
        bounds=[153.122737351483,-28.22082160506318,153.18391364851698,-28.197077394936823]
        jobs=study.chunk_jobs(bounds,gt)
        cells=[]
        for _,bbox in jobs:
            left,bottom=study.mercator(bbox[:2]);right,top=study.mercator(bbox[2:])
            c0,c1=math.floor((left-gt[0])/gt[1]),math.ceil((right-gt[0])/gt[1])
            r0,r1=math.floor((top-gt[3])/gt[5]),math.ceil((bottom-gt[3])/gt[5])
            self.assertEqual((c1-c0,r1-r0),(512,512))
            cells.append((c0,r0,c1,r1))
        self.assertEqual(len(jobs),78)
        self.assertTrue(all(c0 % 512 == 0 and r0 % 512 == 0 for c0,r0,_,_ in cells))
        actual=[*study.geographic([gt[0]+min(c[0] for c in cells)*gt[1],gt[3]+max(c[3] for c in cells)*gt[5]]),
                *study.geographic([gt[0]+max(c[2] for c in cells)*gt[1],gt[3]+min(c[1] for c in cells)*gt[5]])]
        self.assertTrue(study.contains(actual,bounds))


class BudgetTests(TemporaryTest):
    def test_storage_walk_tolerates_atomic_chunk_directory_publication(self):
        with patch.object(study.os,'scandir',side_effect=FileNotFoundError('A temporary chunk was just renamed')),patch.dict(os.environ,{'REVIEW_STUDIES_MIN_FREE_BYTES':'0'}):
            study.storage_guard(self.root,None)()

    def test_storage_checks_charge_allowances_and_refresh_before_rejecting(self):
        with patch.dict(os.environ,{'REVIEW_STUDIES_MIN_FREE_BYTES':'0','REVIEW_STUDIES_MAX_BYTES':'100'}),patch.object(study.time,'monotonic',return_value=1) as clock,patch.object(study.os,'scandir',wraps=os.scandir) as scan:
            guard=study.storage_guard(self.root,None)
            guard(40);scans=scan.call_count
            guard(40);self.assertEqual(scan.call_count,scans,'per-tile checks reuse the conservative charged total')
            guard(40);self.assertGreater(scan.call_count,scans,'estimated exhaustion is checked against actual storage')
            (self.root/'payload').write_bytes(b'x'*80)
            with self.assertRaisesRegex(ValueError,'retained'):guard(70)
            clock.return_value=7
            with self.assertRaisesRegex(ValueError,'retained'):guard(21)
            (self.root/'payload').unlink()
            guard()
            (self.root/'link').symlink_to(self.root/'missing')
            with self.assertRaisesRegex(ValueError,'unexpected link'):guard()

    def test_single_raster_retry_uses_shared_transport_and_same_grid(self):
        calls=[]
        class HTTP:
            def __init__(self,limit):self.downloaded=0
            def get(self,url,params,destination=None):
                self.downloaded+=7;calls.append((url,params,destination));return b'checked'
        arc=SimpleNamespace(_HTTPBudget=HTTP,QLD_URL='https://example.test/ImageServer')
        ledger=study.DownloadLedger(self.root/'budget.json','same',100)
        ledger.meter(arc)
        params={'bbox':'1,2,3,4','size':'512,512','pixelType':'F32','interpolation':'RSP_NearestNeighbor',
                'mosaicRule':json.dumps({'lockRasterIds':[503]}),'renderingRule':'None'}
        with ledger.reserve(50,'direct'),ledger.raster_resource(503) as override:
            arc._HTTPBudget(50).get(arc.QLD_URL,{'f':'json'})
            arc._HTTPBudget(50).get(arc.QLD_URL+'/exportImage',params,self.root/'image.tif')
        self.assertEqual(calls[0][0],arc.QLD_URL)
        self.assertEqual(calls[1][0],arc.QLD_URL+'/503/image')
        self.assertEqual(calls[1][1]['bbox'],params['bbox'])
        self.assertEqual(calls[1][1]['size'],'512,512')
        self.assertNotIn('mosaicRule',calls[1][1]);self.assertNotIn('renderingRule',calls[1][1])
        self.assertIn('_qtopoRequest',calls[1][1]);self.assertEqual(override['parameters'],calls[1][1])
        self.assertEqual(ledger.downloaded,14)
        with ledger.reserve(50,'wrong survey'),ledger.raster_resource(502):
            with self.assertRaisesRegex(ValueError,'selected survey'):
                arc._HTTPBudget(50).get(arc.QLD_URL+'/exportImage',params)

    def test_failed_partial_reads_and_discovery_count_and_resume(self):
        ledger = study.DownloadLedger(self.root/'budget.json','same',100)
        class HTTP:
            def __init__(self,limit):
                self.downloaded = 0
            def get(self,data,fail=False):
                self.downloaded += len(data)
                if fail:
                    raise OSError('interrupted body')
                return data
        arc = SimpleNamespace(_HTTPBudget=HTTP)
        ledger.meter(arc)
        with ledger.reserve(30,'discovery'):
            arc._HTTPBudget(30).get(b'1234')
        with self.assertRaises(OSError):
            with ledger.reserve(60,'failed raster'):
                arc._HTTPBudget(60).get(b'1234567',fail=True)
        self.assertEqual(ledger.downloaded,11)
        self.assertEqual(ledger.charged,11)
        resumed = study.DownloadLedger(ledger.path,'same',100)
        self.assertEqual(resumed.downloaded,11)
        with self.assertRaisesRegex(ValueError,'exhausted'):
            with resumed.reserve(90,'over budget'):
                self.fail('must not fetch')
        self.assertEqual(len(resumed.data['attempts']),2)
        expanded = study.DownloadLedger(ledger.path,'same',400)
        self.assertEqual(expanded.downloaded,11)
        self.assertEqual(expanded.charged,11)
        self.assertEqual(expanded.data['limit'],400)

    def test_interrupted_call_keeps_worst_case_reservation(self):
        file = self.root/'budget.json'
        write_json(file,{'version':1,'identity':'same','limit':100,'attempts':[
            {'label':'killed','state':'active','limit':80,'bodyBytes':12}]})
        ledger = study.DownloadLedger(file,'same',100)
        self.assertEqual(ledger.charged,80)
        self.assertEqual(ledger.downloaded,12)
        self.assertEqual(ledger.data['attempts'][0]['state'],'interrupted')
        with self.assertRaisesRegex(ValueError,'exhausted'):
            with ledger.reserve(21,'next'):
                pass
        with self.assertRaisesRegex(ValueError,'does not match'):
            study.DownloadLedger(file,'changed',100)

    def test_worker_uses_job_agents_storage_environment_names(self):
        with patch.dict(os.environ,{'REVIEW_STUDIES_MIN_FREE_BYTES':'0','REVIEW_STUDIES_MAX_BYTES':'10',
                                    'REVIEW_MIN_FREE_BYTES':str(10**20),'REVIEW_MAX_STUDY_BYTES':str(10**20)}):
            guard = study.storage_guard(self.root,None)
            guard(10)
            with self.assertRaisesRegex(ValueError,'retained'):
                guard(11)
        with patch.dict(os.environ,{'REVIEW_STUDIES_MIN_FREE_BYTES':'500','REVIEW_STUDIES_MAX_BYTES':'10000'}),\
                patch.object(study.shutil,'disk_usage',return_value=SimpleNamespace(free=499)):
            with self.assertRaisesRegex(ValueError,'free'):
                study.storage_guard(self.root,None)()


class CanadianFetchTests(TemporaryTest):
    def test_auto_source_resolution_preserves_regions_and_explicit_choice(self):
        fetcher=Path(study.__file__).parent
        for bounds in ([-115.58,51.16,-115.55,51.19],[152.6,-28.3,152.7,-28.2],[150.5,-33.5,150.6,-33.4]):
            self.assertEqual(study.selected_dem_source({'bounds':bounds},fetcher),'regional')
            self.assertEqual(study.selected_dem_source({'bounds':bounds,'demSource':'mapterhorn'},fetcher),'mapterhorn')
        self.assertEqual(study.selected_dem_source({'bounds':[7.7,46.5,7.8,46.6]},fetcher),'mapterhorn')
        self.assertEqual(study.selected_dem_source({'bounds':[152.6,-28.3,152.7,-28.2]},None),'mapterhorn')

    def test_global_auto_fetches_numeric_mapterhorn_without_claiming_water_coverage(self):
        spec={'bounds':[7.7,46.5,7.8,46.6],'demSource':'auto'};target=self.root/'terrain';target.mkdir()
        def complete(bounds,directory,**options):
            self.assertEqual(bounds,spec['bounds']);self.assertGreater(options['max_pixels'],0)
            with options['reserve'](16,'fixture Mapterhorn tile'):options['on_bytes'](16)
            return {'source':{'id':'mapterhorn','nominal_grid_spacing_metres':13.125,'resolution_kind':'tile-grid'},'download':{}}
        with patch.object(study.dem_mapterhorn,'fetch_region',side_effect=complete) as fetch,\
                patch.object(study.water_tools,'preflight_canadian_water') as water,\
                patch.object(study.dem_canada,'fetch_mrdem_region') as regional:
            self.assertEqual(study.fetch_region(spec,target,None,lambda *a,**kw:None,lambda *a:None,[]),13.125)
        self.assertEqual(fetch.call_count,1);water.assert_not_called();regional.assert_not_called()
        self.assertEqual(json.loads((target/'metadata.json').read_text())['download']['body_bytes'],16)

    def test_water_preflight_blocks_unsupported_coverage_before_dem(self):
        spec={'bounds':[-115.58,51.16,-115.55,51.19]}
        with patch.object(study.water_tools,'preflight_canadian_water',side_effect=ValueError('Water tile unavailable')) as water,\
                patch.object(study.dem_canada,'fetch_mrdem_region') as fetch:
            with self.assertRaisesRegex(ValueError,'Water tile unavailable'):
                study.fetch_region(spec,self.root/'terrain',None,lambda *a,**kw:None,lambda *a:None,[])
        fetch.assert_not_called()
        self.assertTrue(study.contains(water.call_args.args[0],spec['bounds']))

    def test_regional_service_failure_does_not_change_to_global_terrain(self):
        with patch.object(study.water_tools,'preflight_canadian_water'),\
                patch.object(study,'fetch_canadian_region',side_effect=ValueError('Service failed')),\
                patch.object(study.dem_mapterhorn,'fetch_region') as fallback:
            with self.assertRaisesRegex(ValueError,'Service failed'):
                study.fetch_region({'bounds':[-115.58,51.16,-115.55,51.19]},self.root,None,lambda *a,**kw:None,lambda *a:None,[])
        fallback.assert_not_called()

    def test_builtin_adapter_needs_no_external_fetcher_and_keeps_failed_bytes(self):
        spec={'bounds':[-115.58,51.16,-115.55,51.19]};target=self.root/'terrain';events=[]
        def failing(bounds,directory,**options):
            with options['reserve'](16,'failed fixture range'):
                options['on_bytes'](3)
                raise ValueError('Truncated fixture range')
        with patch.object(study.water_tools,'preflight_canadian_water'),\
                patch.object(study.dem_canada,'fetch_mrdem_region',side_effect=failing):
            with self.assertRaisesRegex(ValueError,'Truncated'):
                study.fetch_region(spec,target,None,lambda *a,**kw:events.append(kw),lambda *a:None,[])
        budget=json.loads((target/'download-budget.json').read_text())
        self.assertEqual(budget['attempts'][0]['bodyBytes'],3)
        self.assertEqual(budget['attempts'][0]['state'],'finished')
        self.assertEqual([event['chunks'][0]['state'] for event in events if event.get('chunks')],['queued','downloading','error'])
        self.assertEqual(events[-1]['chunks'][0]['bounds'],spec['bounds']);self.assertEqual(events[-1]['activeDownloads'],0)
        def complete(bounds,directory,**options):
            self.assertEqual(options['max_download_bytes'],study.MAX_DOWNLOAD-3)
            with options['reserve'](16,'complete fixture range'):options['on_bytes'](16)
            return {'download':{}}
        with patch.object(study.water_tools,'preflight_canadian_water'),\
                patch.object(study.dem_canada,'fetch_mrdem_region',side_effect=complete):
            spacing=study.fetch_region(spec,target,None,lambda *a,**kw:events.append(kw),lambda *a:None,[])
        self.assertEqual(spacing,30)
        self.assertEqual(json.loads((target/'metadata.json').read_text())['download']['body_bytes'],19)
        self.assertEqual(json.loads((target/'selection.json').read_text())['selection']['provider'],'canada-mrdem-30')
        self.assertEqual(events[-1]['downloadedBytes'],19)
        self.assertEqual(events[-1]['chunks'],[{'id':0,'bounds':spec['bounds'],'state':'ready'}])
        self.assertEqual(events[-1]['completed'],1);self.assertEqual(events[-1]['total'],1)


class ReuseTests(TemporaryTest):
    def setUp(self):
        super().setUp()
        self.pack = self.root/'pack'; self.pack.mkdir()
        self.studies = self.root/'studies'; self.studies.mkdir()
        self.job = self.studies/'study-test'; self.job.mkdir()
        self.donor = self.pack/'bc-donor'; self.donor.mkdir()
        x,y = study.mercator([-126.325,52.2175])
        gt = [x-2500,50,0,y+2500,0,-50]
        data = array.array('f',(100+i/1000 for i in range(10000)))
        if sys.byteorder!='little':
            data.byteswap()
        (self.donor/'elevation.f32').write_bytes(data.tobytes())
        (self.donor/'hillshade.png').write_bytes(b'preserved shade')
        (self.donor/'contours.mbtiles').write_bytes(b'preserved contours')
        write_json(self.donor/'water.geojson',{'type':'FeatureCollection','features':[]})
        self.case = {'id':'bc-donor','title':'Prepared 30 m BC terrain','kind':'endpoints',
            'bounds':[*study.geographic([gt[0],gt[3]-5000]),*study.geographic([gt[0]+5000,gt[3]])],
            'grid':{'width':100,'height':100,'transform':gt,'encoding':'float32-le','crs':'EPSG:3857','nodata':-9999},
            'source':{'nativeSpacingMetres':30,'copyright':'NRCan','title':'MRDEM'},
            'water':{'featureCount':0,'source':{'title':'Preserved water evidence'},'completeQuery':True,
                     'queryLayers':[{'complete':True,'count':0,'objectIds':[]}]},'files':{},
            'contourIntervalMetres':10,'contourMinZoom':10,'contourMaxZoom':16,
            'contourLevels':[{'minZoom':10,'intervalMetres':50},{'minZoom':12,'intervalMetres':10}]}
        self.case['water']['coverageBounds'] = list(self.case['bounds'])
        self.case['water']['jurisdiction'] = {
            'provider':'bc','url':study.water_tools.JURISDICTIONS['bc']['url'],
            'queryBounds':list(self.case['bounds']),'spatialRel':'esriSpatialRelWithin',
            'objectIds':[1],'count':1,'complete':True}
        # A checked empty glacier asset is independent of the legacy water
        # fixture. Reuse must preserve it without reaching the network.
        index=self.root/'index.json';write_json(index,{'index':1})
        plan=legacy_cbmt_plan(index,self.case['bounds'])
        tile={'id':'0/0/0','bytes':1,'sha256':'a'*64,'featureCount':0,'vertexCount':0,'sourceExtents':{}}
        self.case['glaciers']={'file':'glaciers.geojson','recipe':study.water_tools.GLACIER_RECIPES[16],
            'sourceLayers':study.water_tools.GLACIER_LAYERS,'completeQuery':True,'coverageBounds':list(self.case['bounds']),
            'sourceFeatureCount':0,'featureCount':0,'vertexCount':0,'decodedTiles':[tile],
            'tileCoverage':{'complete':True,'plan':plan,'index':{'bytes':index.stat().st_size,'sha256':study.terrain.sha(index)},
                            'tiles':[{**tile,'complete':True}]}}
        write_json(self.donor/'glaciers.geojson',{'type':'FeatureCollection','features':[]})
        self.case['endpoints'] = request()['endpoints']
        for file in self.donor.iterdir():
            self.case['files'][file.name] = {'bytes':file.stat().st_size,'sha256':study.terrain.sha(file)}
        write_json(self.pack/'manifest.json',{'version':2,'cases':[self.case]})
        write_json(self.job/'request.json',request())
        env = patch.dict(os.environ,{'REVIEW_STUDIES_MIN_FREE_BYTES':'0','REVIEW_STUDIES_MAX_BYTES':str(10**9)})
        env.start(); self.addCleanup(env.stop)

    def test_real_cli_endpoint_reuse_and_recover_completed_publication(self):
        args = [sys.executable,str(Path(study.__file__)),'--job-dir',str(self.job),'--base-pack',str(self.pack),'--studies-dir',str(self.studies)]
        completed = subprocess.run(args,capture_output=True,text=True)
        self.assertEqual(completed.returncode,0,completed.stderr)
        result = json.loads((self.job/'output/case.json').read_text())
        self.assertEqual(result['kind'],'endpoints')
        self.assertEqual(result['endpoints'],request()['endpoints'])
        self.assertEqual(result['source']['nativeSpacingMetres'],30)
        self.assertEqual(result['water'],self.case['water'])
        self.assertEqual(result['glaciers'],self.case['glaciers'])
        self.assertEqual((self.job/'output/study-test/glaciers.geojson').read_bytes(),(self.donor/'glaciers.geojson').read_bytes())
        self.assertEqual(result['contourLevels'],self.case['contourLevels'])
        self.assertFalse((self.job/'output/study-test/full-route.json').exists())
        self.assertEqual(result,study.prepare(self.job,self.pack,self.studies))
        self.assertEqual(json.loads((self.job/'progress.json').read_text())['state'],'ready')
        write_json(self.job/'request.json',{**request(),'title':'Changed inputs'})
        with self.assertRaisesRegex(ValueError,'different inputs'):
            study.prepare(self.job,self.pack,self.studies)
        self.assertEqual(json.loads((self.job/'output/case.json').read_text()),result)

    def test_auto_reuses_global_mapterhorn_grid_and_records_unknown_water(self):
        x,y=study.mercator([7.8,46.6]);gt=[x-2500,50,0,y+2500,0,-50]
        self.case['grid']['transform']=gt
        self.case['bounds']=[*study.geographic([x-2500,y-2500]),*study.geographic([x+2500,y+2500])]
        self.case['source'].update(id='mapterhorn',resolutionKind='tile-grid',tileZoom=12)
        self.case['endpoints']={'start':[7.79,46.6],'end':[7.81,46.6]}
        for kind in ('water','glaciers'):
            self.case.pop(kind,None);self.case['files'].pop(kind+'.geojson',None)
        write_json(self.pack/'manifest.json',{'version':2,'cases':[self.case]})
        write_json(self.job/'request.json',{**request(),'endpoints':self.case['endpoints'],'demSource':'auto'})
        with patch.object(study,'fetch_region') as acquire:
            result=study.prepare(self.job,self.pack,self.studies)
        acquire.assert_not_called()
        self.assertEqual(result['source']['id'],'mapterhorn');self.assertEqual(result['demSource'],'auto')
        self.assertTrue(study.water_tools.checked_unavailable_water(result))
        self.assertNotIn('water.geojson',result['files']);self.assertNotIn('glaciers.geojson',result['files'])
        self.assertEqual(study.prepare(self.job,self.pack,self.studies),result,'completed global case survives recovery')

    def test_gpx_reuse_retains_original_and_only_segment_gaps(self):
        write_json(self.job/'request.json',request('recording'))
        text = gpx([[-126.33,52.22],[-126.326,52.218]],[[-126.324,52.217],[-126.32,52.215]])
        (self.job/'original.gpx').write_text(text)
        result = study.prepare(self.job,self.pack,self.studies)
        full = json.loads((self.job/'output/study-test/full-route.json').read_text())
        self.assertEqual(len(full['points']),4)
        self.assertEqual(full['gaps'],[{'afterIndex':1,'reason':'GPX segment boundary'}])
        self.assertEqual(result['suggestedSegments'][0]['end'],3)
        self.assertEqual(result['recorded']['sourceSha256'],study.terrain.sha(self.job/'original.gpx'))
        self.assertEqual((self.job/'original.gpx').read_text(),text)
        self.assertNotIn('endpoints',result)
        self.assertNotIn('full-route.json',self.case['files'])

    def test_recovery_does_not_accept_legacy_unproven_canadian_water(self):
        study.prepare(self.job,self.pack,self.studies)
        file=self.job/'output/case.json';old=json.loads(file.read_text())
        old['water'].pop('jurisdiction');write_json(file,old)
        with self.assertRaisesRegex(ValueError,'Create a new study'):
            study.prepare(self.job,self.pack,self.studies)
        self.assertEqual(json.loads(file.read_text()),old)

    @unittest.skipUnless(shutil.which('node'),'Node is required to verify CBMT tile proof')
    def test_recovery_accepts_complete_shared_cbmt_tiles_without_province_gate(self):
        study.prepare(self.job,self.pack,self.studies)
        file=self.job/'output/case.json';case=json.loads(file.read_text())
        index=self.root/'index.json';index.write_text('{"index":1}')
        plan=legacy_cbmt_plan(index,case['bounds'])
        case['water'].pop('jurisdiction')
        case['water']['tileCoverage']={'complete':True,'plan':plan,'index':{'bytes':index.stat().st_size,'sha256':study.terrain.sha(index)},
            'tiles':[{'id':tile['id'],'complete':True,'bytes':100,'sha256':'b'*64,'featureCount':0,'vertexCount':0,'sourceExtents':{}} for tile in plan['tiles']]}
        write_json(file,case)
        self.assertEqual(study.prepare(self.job,self.pack,self.studies)['water'],case['water'])

    def test_corrupt_donor_and_nodata_are_not_reused(self):
        with (self.donor/'hillshade.png').open('ab') as stream:
            stream.write(b'bad')
        with self.assertRaisesRegex(ValueError,'checksum'):
            study.reuse_case(self.case,self.donor,study.study_spec(request()),None,self.job)
        broken = copy.deepcopy(self.case)
        data = array.array('f',[-9999])*10000
        (self.donor/'elevation.f32').write_bytes(data.tobytes())
        broken['files']['elevation.f32']['sha256'] = study.terrain.sha(self.donor/'elevation.f32')
        self.assertFalse(study.supported_points(broken,self.donor,list(request()['endpoints'].values())))

    def test_failure_progress_contains_the_actual_error(self):
        write_json(self.job/'request.json',{**request(),'marginMetres':0})
        with self.assertRaisesRegex(ValueError,'100–2,000'):
            study.prepare(self.job,self.pack,self.studies)
        progress = json.loads((self.job/'progress.json').read_text())
        self.assertEqual(progress['state'],'error')
        self.assertEqual(progress['phase'],'error')
        self.assertIn('100–2,000',progress['message'])
        self.assertFalse((self.job/'output').exists())

    def test_download_failure_retains_completed_chunk_progress(self):
        def fetch(spec,target,fetcher,progress,*args,**kwargs):
            progress('download','Downloading terrain',completed=2,total=4,downloadedBytes=4096,activeDownloads=2,
                     chunks=[{'id':0,'bounds':[152,-28,152.001,-27.999],'state':'ready'}])
            raise ValueError('Repeated invalid upstream elevations')
        with patch.object(study,'existing_cases',return_value=[]),patch.object(study,'fetch_region',side_effect=fetch):
            with self.assertRaisesRegex(ValueError,'invalid upstream'):
                study.prepare(self.job,self.pack,self.studies)
        progress=json.loads((self.job/'progress.json').read_text())
        self.assertEqual(progress['state'],'error')
        self.assertEqual(progress['phase'],'download')
        self.assertEqual(progress['completed'],2)
        self.assertEqual(progress['activeDownloads'],0)
        self.assertEqual(progress['chunks'][0]['state'],'ready')

    def coverage_fixture(self):
        original = copy.deepcopy(self.case)
        original.update(id='original-route',title='Keep this recording',fullPointCount=4,
                        suggestedSegments=[{'id':'keep-section','name':'Saved suggestion','start':1,'end':2}],
                        recorded={'sourceSha256':'b'*64,'selectionNote':'Keep source evidence'},
                        terrainScope='selected-sections',fullBounds=[-127,52,-126,53])
        # The oldest packs did not declare kind; their identity must survive too.
        original.pop('kind'); original.pop('endpoints')
        full = {'points':[[-127,52,100],[-126.345,52.22,110],[-126.32,52.215,120],[-126,53,130]],
                'gaps':[{'afterIndex':0,'reason':'Keep this original gap'}]}
        directory = self.pack/original['id']; shutil.copytree(self.donor,directory)
        x,y = study.mercator([-126.325,52.2175])
        gt = [x-1250,50,0,y+1250,0,-50]
        data = array.array('f',(100+i/1000 for i in range(2500)))
        if sys.byteorder!='little': data.byteswap()
        (directory/'elevation.f32').write_bytes(data.tobytes())
        original['grid'].update(width=50,height=50,transform=gt)
        original['bounds'] = [*study.geographic([x-1250,y-1250]),*study.geographic([x+1250,y+1250])]
        original['water']['coverageBounds'] = list(original['bounds'])
        write_json(directory/'full-route.json',full)
        write_json(directory/'recorded.geojson',{'type':'Feature','properties':{},'geometry':{'type':'LineString','coordinates':full['points']}})
        for file in directory.iterdir():
            original['files'][file.name] = {'bytes':file.stat().st_size,'sha256':study.terrain.sha(file)}
        req = {'id':'study-test','mode':'coverage','targetCaseId':original['id'],'title':original['title'],
               'kind':'recording','marginMetres':500,'bounds':self.case['bounds'],
               'ranges':[{'start':1,'end':2}],'requiredPoints':[[-126.33,52.218]],'sourceIdentity':'b'*64}
        write_json(self.job/'request.json',req)
        write_json(self.job/'input-case.json',{'case':original,'directory':str(directory)})
        return original,directory,full,req

    def test_expanded_selection_reuses_larger_dem_and_preserves_original_recording(self):
        original,directory,full,req = self.coverage_fixture()
        with patch.object(study,'fetch_region',side_effect=AssertionError('Larger verified donor must be reused')):
            result = study.prepare(self.job,self.pack,self.studies)
        self.assertEqual(result['id'],original['id'])
        self.assertEqual(result['kind'],'recording')
        self.assertNotIn('userStudy',result)
        self.assertEqual(result['bounds'],self.case['bounds'])
        self.assertEqual(result['recorded'],original['recorded'])
        self.assertEqual(result['suggestedSegments'],original['suggestedSegments'])
        self.assertEqual(result['fullPointCount'],4)
        for name in ('full-route.json','recorded.geojson'):
            self.assertEqual((self.job/'output'/original['id']/name).read_bytes(),(directory/name).read_bytes())
            self.assertEqual(result['files'][name],original['files'][name])
        self.assertEqual(result['water']['coverageBounds'],result['bounds'])
        self.assertEqual(study.prepare(self.job,self.pack,self.studies),result)

    def test_existing_recording_switches_auto_mapterhorn_auto_without_changing_route_identity(self):
        original,directory,full,req=self.coverage_fixture()
        original_bytes={name:(directory/name).read_bytes() for name in ('elevation.f32','full-route.json','recorded.geojson')}
        write_json(self.job/'request.json',{**req,'demSource':'mapterhorn'})
        def prepare_numeric(spec,target,stage,points,**options):
            result=study.reuse_terrain(self.case,self.donor,spec,stage)
            result['source'].update(id='mapterhorn',title='Mapterhorn fixture',resolutionKind='tile-grid',tileZoom=12)
            raster=stage/spec['id']/'elevation.f32'
            values=array.array('f');values.frombytes(raster.read_bytes())
            values=array.array('f',(v+500 for v in values));raster.unlink();raster.write_bytes(values.tobytes())
            result['files']['elevation.f32']={'bytes':raster.stat().st_size,'sha256':study.terrain.sha(raster)}
            return result
        with patch.object(study,'fetch_region',return_value=30) as acquire,\
                patch.object(study.terrain,'prepare_terrain',side_effect=prepare_numeric):
            mapterhorn=study.prepare(self.job,self.pack,self.studies)
        self.assertEqual(acquire.call_count,1,'regional donors cannot satisfy explicit Mapterhorn')
        self.assertEqual(acquire.call_args.args[0]['demSource'],'mapterhorn')
        self.assertEqual(mapterhorn['source']['id'],'mapterhorn');self.assertEqual(mapterhorn['demSource'],'mapterhorn')
        self.assertNotEqual(mapterhorn['files']['elevation.f32'],self.case['files']['elevation.f32'])
        returned_job=self.studies/'study-return-auto';returned_job.mkdir()
        write_json(returned_job/'request.json',{**req,'id':returned_job.name,'demSource':'auto'})
        write_json(returned_job/'input-case.json',{'case':mapterhorn,'directory':str(self.job/'output'/original['id'])})
        with patch.object(study,'fetch_region') as acquire,patch.object(study.terrain,'prepare_terrain') as rebuild:
            regional=study.prepare(returned_job,self.pack,self.studies)
        acquire.assert_not_called();rebuild.assert_not_called()
        self.assertNotEqual(regional['source'].get('id'),'mapterhorn')
        self.assertEqual(regional['files']['elevation.f32'],self.case['files']['elevation.f32'])
        self.assertNotIn('demSource',regional)
        again_job=self.studies/'study-return-mapterhorn';again_job.mkdir()
        write_json(again_job/'request.json',{**req,'id':again_job.name,'demSource':'mapterhorn'})
        write_json(again_job/'input-case.json',{'case':regional,'directory':str(returned_job/'output'/original['id'])})
        with patch.object(study,'fetch_region') as acquire:
            again=study.prepare(again_job,self.pack,self.studies)
        acquire.assert_not_called();self.assertEqual(again['files']['elevation.f32'],mapterhorn['files']['elevation.f32'])
        for case in (mapterhorn,regional,again):
            self.assertEqual(case['id'],original['id']);self.assertEqual(case['recorded'],original['recorded'])
            self.assertEqual(case['suggestedSegments'],original['suggestedSegments']);self.assertEqual(case['fullPointCount'],4)
            for name in ('full-route.json','recorded.geojson'):self.assertEqual(case['files'][name],original['files'][name])
        for name,content in original_bytes.items():self.assertEqual((directory/name).read_bytes(),content,'source assets remain immutable')

    def test_fresh_coverage_fetch_checks_selected_points_not_the_unselected_full_gpx(self):
        original,directory,full,req = self.coverage_fixture()
        req['bounds'] = [req['bounds'][0]-.001,*req['bounds'][1:]]
        write_json(self.job/'request.json',req)
        checked=[]
        def prepare(spec,target,stage,points,**options):
            self.assertTrue(options.get("defer_display"))
            checked.extend(p for _,p in points)
            prepared=study.reuse_terrain(self.case,self.donor,spec,stage)
            prepared['bounds']=spec['bounds']; prepared['water']['coverageBounds']=spec['bounds']
            prepared['water']['jurisdiction']['queryBounds']=spec['bounds']
            prepared['glaciers']['coverageBounds']=spec['bounds']
            prepared['glaciers']['tileCoverage']['plan']=legacy_cbmt_plan(self.root/'index.json',spec['bounds'])
            return prepared
        with patch.object(study,'fetch_region',return_value=1) as fetch,patch.object(study.terrain,'prepare_terrain',side_effect=prepare):
            result=study.prepare(self.job,self.pack,self.studies)
        self.assertEqual(fetch.call_count,1)
        self.assertEqual(checked,[*req['requiredPoints'],full['points'][1][:2],full['points'][2][:2]])
        self.assertEqual(fetch.call_args.args[-1],checked)
        self.assertEqual(result['files']['full-route.json'],original['files']['full-route.json'])

    def test_fresh_endpoint_study_checks_intermediate_waypoint_elevation(self):
        req={**request(),'waypoints':[[-126.325,52.218]]}
        write_json(self.job/'request.json',req)
        checked=[]
        def prepare(spec,target,stage,points,**options):
            self.assertTrue(options.get("defer_display"))
            checked.extend(points)
            return study.reuse_terrain(self.case,self.donor,spec,stage)
        with patch.object(study,'existing_cases',return_value=[]),patch.object(study,'fetch_region',return_value=1),\
                patch.object(study.terrain,'prepare_terrain',side_effect=prepare):
            result=study.prepare(self.job,self.pack,self.studies)
        self.assertEqual(checked,[('Start',req['endpoints']['start']),('Waypoint 1',req['waypoints'][0]),('End',req['endpoints']['end'])])
        self.assertEqual(result['initialWaypoints'],req['waypoints'])

    def test_changed_original_or_out_of_range_coverage_never_downloads(self):
        original,directory,full,req = self.coverage_fixture()
        for bad in ({**req,'sourceIdentity':'c'*64},{**req,'ranges':[{'start':1,'end':20}]},
                    {**req,'requiredPoints':[[-125,52]]}):
            write_json(self.job/'request.json',bad)
            with patch.object(study,'fetch_region') as fetch,self.assertRaises(ValueError):
                study.prepare(self.job,self.pack,self.studies)
            fetch.assert_not_called()
            self.assertFalse((self.job/'output').exists())

    def test_water_fetch_failure_blocks_reused_terrain_publication(self):
        original,directory,full,req = self.coverage_fixture()
        old_water=(directory/'water.geojson').read_bytes()
        with patch.object(study.water_tools,'ensure_water',side_effect=ValueError('Water query incomplete')) as water:
            with self.assertRaisesRegex(ValueError,'Water query incomplete'):
                study.prepare(self.job,self.pack,self.studies)
        self.assertEqual(water.call_count,1)
        self.assertFalse((self.job/'output').exists())
        self.assertEqual((directory/'water.geojson').read_bytes(),old_water)
        self.assertEqual(json.loads((self.job/'progress.json').read_text())['state'],'error')

    def test_glacier_failure_does_not_replace_existing_study_assets(self):
        original,directory,full,req=self.coverage_fixture()
        before=(directory/'glaciers.geojson').read_bytes()
        with patch.object(study.water_tools,'ensure_glaciers',side_effect=ValueError('Glacier geometry incomplete')):
            with self.assertRaisesRegex(ValueError,'Glacier geometry incomplete'):
                study.prepare(self.job,self.pack,self.studies)
        self.assertFalse((self.job/'output').exists())
        self.assertEqual((directory/'glaciers.geojson').read_bytes(),before)


@unittest.skipUnless(shutil.which('gdalinfo') and shutil.which('gdal_translate'),'GDAL CLI fixture checks')
class NumericTests(TemporaryTest):
    def test_shared_survey_chunk_reuses_orphan_and_keeps_exact_grid_identity(self):
        directory=self.root/'first';bbox=[152,-28,152.001,-27.999]
        file=make_tif(directory,[100,101,102,103],[2,2],[0,1,0,2,0,-1])
        meta={'source':{'id':'qld','native_spacing_metres':1,'survey':{'raster_id':503}},
              'request':{'bbox_epsg4326':bbox},'crop':{'sha256':study.terrain.sha(file),'size':[2,2],
              'geotransform':[0,1,0,2,0,-1],'nodata':-9999,'band_type':'Float32'}}
        selection={'provider':'qld','rasterId':503,'spacing':1}
        with patch.dict(os.environ,{'QTOPO_STUDY_CACHE_DIR':str(self.root/'pool')}):
            pool=study.pool_for_environment();study.share_chunk(pool,meta,directory,bbox,selection)
            obj=next((self.root/'pool'/'objects').glob('*.blob'))
            shutil.rmtree(directory);self.assertEqual(obj.stat().st_nlink,1)
            result=study.reuse_shared_chunk(pool,self.root/'second',bbox,selection)
            self.assertTrue(result[2]);self.assertEqual(result[0],meta)
            self.assertEqual((result[1]/'elevation.tif').stat().st_ino,obj.stat().st_ino)
            self.assertIsNone(study.reuse_shared_chunk(pool,self.root/'wrong',bbox,{**selection,'rasterId':504}))

    def record(self,index,values,size,gt):
        directory = self.root/str(index)
        file = make_tif(directory,values,size,gt)
        crop = {'size':size,'geotransform':gt,'sha256':study.terrain.sha(file),'nodata':-9999,'band_type':'Float32'}
        return (index,{'crop':crop},directory)

    def test_real_float32_join_keeps_values_nodata_and_valid_overlap(self):
        a = self.record(0,[1,2,-9999,4,5,6],[3,2],[0,1,0,2,0,-1])
        b = self.record(1,[-9999,3,7,6,8,9],[3,2],[2,1,0,2,0,-1])
        crop = study.mosaic_chunks([a,b],self.root)
        values,info = study.read_numeric_raster(self.root/'elevation.tif',crop)
        self.assertEqual(info['size'],[5,2])
        self.assertEqual(list(values),[1,2,-9999,3,7,4,5,6,8,9])
        # A null border in the second tile may not erase the first tile.
        b = self.record(1,[-9999,3,7,-9999,8,9],[3,2],[2,1,0,2,0,-1])
        study.mosaic_chunks([a,b],self.root)
        values,_ = study.read_numeric_raster(self.root/'elevation.tif')
        self.assertEqual(values[7],6)

    def test_conflicting_overlap_offset_or_spacing_is_rejected(self):
        a = self.record(0,[1,2,3,4],[2,2],[0,1,0,2,0,-1])
        b = self.record(1,[99,5,4,6],[2,2],[1,1,0,2,0,-1])
        with self.assertRaisesRegex(ValueError,'disagree'):
            study.mosaic_chunks([a,b],self.root)
        for gt in ([1.5,1,0,2,0,-1],[1,2,0,2,0,-1]):
            changed = copy.deepcopy(b); changed[1]['crop']['geotransform'] = gt
            with self.assertRaisesRegex(ValueError,'aligned|spacing'):
                study.joined_grid([a,changed])

    def test_missing_edge_chunks_stay_nodata_without_changing_valid_cells(self):
        a=self.record(0,[10,11,12,13],[2,2],[2,1,0,4,0,-1])
        bounds=[*study.geographic([0,0]),*study.geographic([6,6])]
        crop=study.mosaic_chunks([a],self.root,bounds)
        values,info=study.read_numeric_raster(self.root/'elevation.tif',crop)
        self.assertEqual(info['size'],[6,6])
        self.assertEqual(list(values[14:16]),[10,11])
        self.assertEqual(list(values[20:22]),[12,13])
        self.assertEqual(values.count(-9999),32)
        with self.assertRaisesRegex(ValueError,'No usable elevation'):
            study.mosaic_chunks([],self.root,bounds)

    def test_full_edge_chunks_are_cropped_without_resampling(self):
        a=self.record(0,[1,2,3,4,5,6],[3,2],[0,1,0,2,0,-1])
        b=self.record(1,[7,8,9,10,11,12],[3,2],[3,1,0,2,0,-1])
        bounds=[*study.geographic([1,0]),*study.geographic([5,2])]
        crop=study.mosaic_chunks([a,b],self.root,bounds)
        values,info=study.read_numeric_raster(self.root/'elevation.tif',crop)
        self.assertEqual(info['size'],[4,2])
        self.assertEqual(list(values),[2,3,7,8,5,6,10,11])

    def test_real_checkerboard_and_wrong_source_resume_are_rejected(self):
        bbox = [152,-28,152.01,-27.99]
        values = [8.45 if (x+y)%2 else 1370.66 for y in range(32) for x in range(32)]
        _,meta,directory = self.record(0,values,[32,32],[0,1,0,32,0,-1])
        meta.update(source={'id':'qld','native_spacing_metres':1,'survey':{'raster_id':503}},request={'bbox_epsg4326':bbox})
        write_json(directory/'metadata.json',meta)
        with self.assertRaisesRegex(ValueError,'checkerboard'):
            study.checked_chunk(directory,bbox,'qld',503,1)
        with self.assertRaisesRegex(ValueError,'selected source'):
            study.checked_chunk(directory,bbox,'qld',502,1)

    def test_small_probe_extrema_and_zero_padding_are_rejected(self):
        bbox=[152,-28,152.01,-27.99]
        low,high=8.454944610595703,1370.666259765625
        for index,values in enumerate(([low]*2048+[high]*2048,[700.0]*4032+[0.0]*64)):
            _,meta,directory=self.record(index,values,[64,64],[0,1,0,64,0,-1])
            meta.update(source={'id':'qld','native_spacing_metres':1,'survey':{'raster_id':503},
                                'service_raster_info':{'statistics':[[low,high]]}},request={'bbox_epsg4326':bbox})
            write_json(directory/'metadata.json',meta)
            with self.assertRaisesRegex(ValueError,'checkerboard|zero padding'):
                study.checked_chunk(directory,bbox,'qld',503,1)


@unittest.skipUnless(shutil.which('gdalinfo') and shutil.which('gdal_translate'),'GDAL CLI fixture checks')
class FreshFetchTests(TemporaryTest):
    def test_expanding_west_and_north_downloads_only_new_windows(self):
        fetcher=self.root/'fetcher';fetcher.mkdir();(fetcher/'dem_arcgis.py').write_text('# offline adapter')
        x,y=study.mercator([152.4,-28.0]);x,y=math.floor(x),math.ceil(y)
        def bounds(w,s,e,n):
            return [*study.geographic([x+w,y+s]),*study.geographic([x+e,y+n])]
        original={'bounds':bounds(1,-400,400,-1)}
        expanded={'bounds':bounds(-300,-400,400,300)}
        calls=[]
        class HTTP:
            def get(self,*args):pass
        arc=SimpleNamespace(_HTTPBudget=HTTP,list_qld_surveys=lambda *a,**kw:[{'raster_id':503,'native_spacing_metres':1,'attributes':{'is_public':1}}])
        def fetch(provider,bbox,output,**kwargs):
            calls.append(bbox)
            left,bottom=study.mercator(bbox[:2]);right,top=study.mercator(bbox[2:])
            col,row=math.floor(left-x),math.floor(y-top)
            w,h=math.ceil(right-x)-col,math.ceil(y-bottom)-row
            gt=[x+col,1,0,y-row,0,-1]
            file=make_tif(output,[100+(col+i)/4+(row+j)/8 for j in range(h) for i in range(w)],[w,h],gt)
            meta={'source':{'id':provider,'url':'https://example.test','native_spacing_metres':1,'survey':{'raster_id':503}},
                  'request':{'bbox_epsg4326':bbox},'crop':{'size':[w,h],'geotransform':gt,'sha256':study.terrain.sha(file),'nodata':-9999,'band_type':'Float32'}}
            write_json(output/'metadata.json',meta);return meta
        arc.fetch_arcgis_region=fetch
        fake=SimpleNamespace(loader=SimpleNamespace(exec_module=lambda _:None))
        def run(spec,target,reuse=()):
            target.mkdir();events=[]
            points=[[sum(spec['bounds'][i::2])/2,sum(spec['bounds'][1::2])/2] for i in [0]]
            with patch.object(study.importlib.util,'spec_from_file_location',return_value=fake),patch.object(study.importlib.util,'module_from_spec',return_value=arc):
                study.fetch_region(spec,target,fetcher,lambda *a,**kw:events.append(kw),lambda *a:None,points,reuse_dirs=reuse)
            return next(e for e in reversed(events) if 'reused' in e)
        first=self.root/'first';run(original,first)
        initial=list(calls);self.assertEqual(len(initial),2,'one probe and one source chunk')
        second=self.root/'second';event=run(expanded,second,[first])
        self.assertEqual(len(calls)-len(initial),3,'only three new windows need network bodies')
        self.assertEqual(event['reused'],1);self.assertEqual(event['total'],4)
        self.assertFalse(any(study.chunk_identity(b,'qld',503,1) in [study.chunk_identity(a,'qld',503,1) for a in initial] for b in calls[len(initial):]))
        old=first/'chunks'/'0'/'elevation.tif'
        linked=[p for p in (second/'chunks').glob('*/elevation.tif') if p.stat().st_ino==old.stat().st_ino]
        self.assertEqual(len(linked),1,'retained immutable pixels use the same disk bytes')
        # A corrupted source must be downloaded again, never silently accepted.
        with old.open('ab') as stream:stream.write(b'corrupt')
        before=len(calls);third=self.root/'third';event=run(expanded,third,[first])
        self.assertEqual(len(calls)-before,4);self.assertEqual(event['reused'],0)

    def test_only_explicit_no_coverage_becomes_an_unknown_chunk(self):
        fetcher=self.root/'fetcher';fetcher.mkdir();(fetcher/'dem_arcgis.py').write_text('# test adapter')
        spec={'bounds':[152,-28,152.01,-27.99]};missing=[152.005,-28,152.01,-27.99]
        meta={'source':{'id':'qld','url':'https://example.test','survey':{'raster_id':503,'title':'Test'},'native_spacing_metres':1},
              'request':{'bbox_epsg4326':spec['bounds']},'crop':{'geotransform':[0,1,0,0,0,-1]}}
        class HTTP:
            def get(self,*args):pass
        arc=SimpleNamespace(_HTTPBudget=HTTP,list_qld_surveys=lambda *a,**kw:[{'raster_id':503,'native_spacing_metres':1,'attributes':{'is_public':1}}])
        failed_calls=[]
        def fetch(provider,bbox,output,**kwargs):
            if bbox==missing:
                failed_calls.append(bbox);raise ValueError('Selected survey has no valid elevation cells in this region; no fallback was used.')
            output.mkdir();return meta
        arc.fetch_arcgis_region=fetch
        fake_spec=SimpleNamespace(loader=SimpleNamespace(exec_module=lambda _:None));progress=[]
        target=self.root/'terrain';target.mkdir()
        with patch.object(study.importlib.util,'spec_from_file_location',return_value=fake_spec),\
                patch.object(study.importlib.util,'module_from_spec',return_value=arc),\
                patch.object(study,'checked_chunk',return_value=meta),\
                patch.object(study,'chunk_jobs',return_value=[(0,[152,-28,152.005,-27.99]),(1,missing)]),\
                patch.object(study,'joined_grid',return_value=(1000,1000,None,None)),\
                patch.object(study,'mosaic_chunks',return_value={}) as join:
            study.fetch_region(spec,target,fetcher,lambda *a,**kw:progress.append(kw),lambda *a:None,[[152.001,-27.995],[152.004,-27.995]])
        self.assertEqual(len(failed_calls),1)
        self.assertEqual(len(join.call_args.args[0]),1)
        self.assertEqual(join.call_args.args[2],spec['bounds'])
        self.assertEqual(progress[-2]['missingChunks'],1)
        self.assertEqual([c['state'] for c in progress[-2]['chunks']],['ready','unavailable'])
        self.assertEqual(json.loads((target/'metadata.json').read_text())['download']['unavailable'][0]['bounds'],missing)

    def test_shared_adapter_fresh_fetch_retry_and_resume_with_real_tiffs(self):
        target = self.root/'terrain'; target.mkdir()
        fetcher = self.root/'fetcher'; fetcher.mkdir(); (fetcher/'dem_arcgis.py').write_text('# fake public API for an offline test')
        start,end = [152.958,-27.481],[152.959,-27.479]
        spec = study.study_spec({**request(),'endpoints':{'start':start,'end':end}})
        anchor = study.mercator(start); origin = [math.floor(anchor[0]),math.ceil(anchor[1])]
        calls,progress,guards = [],[],[]
        class HTTP:
            def __init__(self,limit):
                self.downloaded=0
            def get(self,data):
                self.downloaded += len(data)
                return data
        arc = SimpleNamespace(_HTTPBudget=HTTP)
        def surveys(bounds,**kwargs):
            arc._HTTPBudget(kwargs['max_download_bytes']).get(b'catalogue')
            return [{'raster_id':999,'native_spacing_metres':5,'attributes':{'is_public':1}},
                    {'raster_id':900,'native_spacing_metres':1,'attributes':{'is_public':0}},
                    {'raster_id':502,'native_spacing_metres':1,'attributes':{'is_public':1}},
                    {'raster_id':503,'native_spacing_metres':1,'attributes':{'is_public':1}}]
        def fetch(provider,bbox,output,**kwargs):
            calls.append((provider,bbox,kwargs))
            left,bottom = study.mercator(bbox[:2]); right,top = study.mercator(bbox[2:])
            col,row = math.floor((left-origin[0])/1.13),math.floor((origin[1]-top)/1.13)
            width,height = math.ceil((right-origin[0])/1.13)-col,math.ceil((origin[1]-bottom)/1.13)-row
            gt = [origin[0]+col*1.13,1.13,0,origin[1]-row*1.13,0,-1.13]
            # First full-size export is a valid TIFF containing the upstream
            # checkerboard failure. It must be retained but never mosaicked.
            bad = '.attempt-0-' in output.name and not any(p.name.startswith('.attempt-0-') for p in output.parent.iterdir())
            values = [(8.45 if (x+y)%2 else 1370.66) if bad else 100+(col+x)/4+(row+y)/8 for y in range(height) for x in range(width)]
            file = make_tif(output,values,[width,height],gt)
            http = arc._HTTPBudget(kwargs['max_download_bytes']); http.get(b'metadata'); http.get(file.read_bytes())
            meta = {'source':{'id':provider,'native_spacing_metres':1,'survey':{'raster_id':kwargs['raster_id'],'title':'Test public 1 m survey'},
                              'url':'https://example.test/terrain','licence':'Test licence','copyright':'Test publisher'},
                    'request':{'bbox_epsg4326':bbox},'crop':{'size':[width,height],'geotransform':gt,'sha256':study.terrain.sha(file),
                              'nodata':-9999,'band_type':'Float32'},'download':{'body_bytes':http.downloaded}}
            if kwargs['raster_id']==502:
                meta['source']['service_raster_info']={'extent':{'xmin':0,'ymin':0,'xmax':100,'ymax':100}}
            write_json(output/'metadata.json',meta)
            return meta
        arc.fetch_arcgis_region=fetch; arc.list_qld_surveys=surveys
        fake_spec = SimpleNamespace(loader=SimpleNamespace(exec_module=lambda _:None))
        def run():
            with patch.object(study.importlib.util,'spec_from_file_location',return_value=fake_spec),\
                    patch.object(study.importlib.util,'module_from_spec',return_value=arc),patch.object(study.time,'sleep'):
                return study.fetch_region(spec,target,fetcher,lambda *a,**kw:progress.append((a,kw)),guards.append,[start,end])
        self.assertEqual(run(),1)
        meta = json.loads((target/'metadata.json').read_text())
        self.assertEqual(meta['source']['nominal_grid_spacing_metres'],1)
        self.assertIn('without resampling',meta['source']['resolution_note'])
        self.assertEqual(len(calls),4)  # unsuitable survey, probe, rejected export, checked retry
        self.assertEqual(meta['source']['survey']['raster_id'],503)
        self.assertEqual({c[2]['raster_id'] for c in calls},{502,503})
        selection = json.loads((target/'selection.json').read_text())
        self.assertEqual(len(selection['rejectedCandidates']),1)
        self.assertIn('full route',selection['rejectedCandidates'][0]['message'])
        ledger = json.loads((target/'download-budget.json').read_text())
        expected_bytes = sum(a['bodyBytes'] for a in ledger['attempts'])
        self.assertEqual(meta['download']['body_bytes'],expected_bytes)
        self.assertGreater(expected_bytes,9)
        self.assertEqual(progress[-1][1]['downloadedBytes'],expected_bytes)
        self.assertTrue(list((target/'chunks').glob('.attempt-0-*')))
        # Mimic importing a fresh shared module in a restarted worker; the
        # checked probe/chunk are reused and no HTTP body is fetched again.
        arc._HTTPBudget=HTTP
        before = len(calls)
        self.assertEqual(run(),1)
        self.assertEqual(len(calls),before)
        self.assertEqual(json.loads((target/'metadata.json').read_text())['download']['body_bytes'],expected_bytes)
        self.assertEqual(progress[-2][1]['reused'],1)


if __name__=='__main__':
    unittest.main()
