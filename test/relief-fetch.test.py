#!/usr/bin/env python3
"""Offline numeric acquisition, validity, retention and adjacent-tile checks."""
import copy
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import numpy as np
from osgeo import gdal
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
spec=importlib.util.spec_from_file_location('fetch_relief',Path(__file__).resolve().parents[1]/'scripts/fetch-relief.py')
worker=importlib.util.module_from_spec(spec);spec.loader.exec_module(worker)
SERVICE={'maxImageWidth':4096,'maxImageHeight':2048,'pixelType':'F32','bandCount':1,'spatialReference':{'wkid':3857},'heightModelInfo':{'heightUnit':'meter'},'copyrightText':'Synthetic source'}
ATTR={'objectid':503,'category':1,'product_type':8,'res_type':1,'res_value':1,'is_public':1,'year':2023,'title':'Synthetic ground'}

def args(root,provider='qld',x=60655,y=38123,qld_source='mosaic'):
    return SimpleNamespace(root=root,provider=provider,qld_source=qld_source,z=16,x=x,y=y,max_download_bytes=8*1024**2,max_retained_bytes=1024**3,min_free_bytes=0)

class HTTP:
    downloaded=0
    def __init__(self,missing=False,invalid=False,collapsed=False):self.exports=[];self.missing=missing;self.invalid=invalid;self.collapsed=collapsed
    def json(self,url,params):
        self.downloaded+=100
        if url.endswith('/query'):
            return {'features':[{'attributes':ATTR,'geometry':{'rings':[[[138,-30],[155,-30],[155,-9],[138,-9]]]}}]}
        if url.endswith('/info'):return {**SERVICE,'pixelSizeX':1.14,'pixelSizeY':1.14,'extent':{'xmin':0,'ymax':0},'origin':{'x':0,'y':0}}
        return copy.deepcopy(SERVICE)
    def get(self,url,params,destination):
        self.exports.append(params);self.downloaded+=1000
        left,bottom,right,top=map(float,params['bbox'].split(','));w,h=map(int,params['size'].split(','));cell=(right-left)/w;dy=(top-bottom)/h
        data=gdal.GetDriverByName('GTiff').Create(str(destination),w,h,1,gdal.GDT_Float32,options=['COMPRESS=LZW'])
        data.SetProjection('EPSG:4326' if self.invalid else 'EPSG:3857');data.SetGeoTransform([left,cell,0,top,0,-dy]);band=data.GetRasterBand(1);band.SetNoDataValue(-9999)
        # A continuous analytical surface evaluated at global pixel centers.
        xx=left+(np.arange(w)+.5)*cell; yy=top-(np.arange(h)+.5)*dy
        values=250+60*np.sin(xx[None,:]/50)+40*np.cos(yy[:,None]/70)
        if self.collapsed is True or (self.collapsed=='overview' and w==worker.SIZE) or (type(self.collapsed) is int and len(self.exports)<=self.collapsed):values=np.where(values>250,1370.66,8.45)
        if self.missing:values[:,:]=-9999
        else:values[80:90,80:90]=-9999
        band.WriteArray(values.astype('float32'));data=None

class FetchTests(unittest.TestCase):
    def test_managed_cache_workers_do_not_scan_other_areas(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg=args(Path(tmp));cfg.block=True;cfg.z=15;cfg.x=30327;cfg.y=19061;cfg.managed_cache=True
            with patch.object(worker,'directory_bytes',side_effect=AssertionError('global scan')):
                result=worker.fetch_tile(cfg,HTTP())
            self.assertEqual(result['state'],'ready');self.assertNotIn('retainedBytes',result)
            self.assertEqual(len(result['tiles']),21)

    def test_download_and_render_are_separate_resumable_stages(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg=args(Path(tmp));cfg.block=True;cfg.z=15;cfg.x=30327;cfg.y=19061;cfg.managed_cache=True;cfg.stage='download'
            downloaded=worker.fetch_tile(cfg,HTTP());self.assertEqual(downloaded['state'],'downloaded')
            self.assertNotIn('tiles',downloaded);self.assertFalse(list(Path(tmp).rglob('*.png')))
            cfg.stage='render'
            with patch.object(worker.arc._HTTPBudget,'get',side_effect=AssertionError('render must not download')):
                ready=worker.fetch_tile(cfg)
            self.assertEqual(ready['state'],'ready');self.assertEqual(len(ready['tiles']),21)
            self.assertEqual(ready['transferredBytes'],0);self.assertEqual(ready['downloadedBytes'],downloaded['downloadedBytes'])

    def test_requested_tile_is_shaded_and_published_before_other_zoom_levels(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg=args(Path(tmp));cfg.block=True;cfg.z=15;cfg.x=30327;cfg.y=19061;cfg.progress=Path(tmp)/'progress.json'
            wanted=[17,cfg.x*4+2,cfg.y*4+1];cfg.focus=json.dumps([wanted]);publications=[]
            original=worker.relief.atomic_json
            def record(file,value):
                if file==cfg.progress:publications.append(copy.deepcopy(value))
                return original(file,value)
            with patch.object(worker.relief,'atomic_json',side_effect=record):result=worker.fetch_tile(cfg,HTTP())
            self.assertEqual(publications[0]['tiles'][0]['tile'],wanted)
            self.assertEqual(len(publications[0]['tiles']),1);self.assertEqual(len(result['tiles']),21)

    def test_numeric_mosaic_exports_are_validated_retained_and_reused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);http=HTTP();result=worker.fetch_tile(args(root),http)
            self.assertEqual(result['state'],'ready');self.assertEqual(len(http.exports),1)
            self.assertNotIn('mosaicRule',http.exports[0]);self.assertIsNone(result['sources'][0]['survey']['native_spacing_metres'])
            self.assertIn('30 m',result['sources'][0]['survey']['native_spacing_note'])
            self.assertEqual(json.loads(http.exports[0]['renderingRule'])['rasterFunction'],'None')
            self.assertEqual(http.exports[0]['size'],'260,260');self.assertEqual(http.exports[0]['compression'],'LZ77')
            source=result['sources'][0];self.assertEqual(source['verticalUnits'],'metres')
            self.assertIn('not native',source['processing']);self.assertTrue((root/source['file']).exists())
            png=gdal.Open(str(root/result['png'])).ReadAsArray();self.assertGreater(png[3].max(),0)
            self.assertEqual(png[3,77:89,77:89].max(),0,'nodata plus neighbour derivative mask stays transparent')
            second=HTTP();again=worker.fetch_tile(args(root),second)
            self.assertEqual(second.exports,[]);self.assertEqual(second.downloaded,0);self.assertEqual(again['sha256'],result['sha256'])
    def test_empty_coverage_and_wrong_crs_cannot_publish_shading(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);result=worker.fetch_tile(args(root),HTTP(missing=True))
            self.assertEqual(result['state'],'empty');self.assertNotIn('png',result)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            with self.assertRaisesRegex(Exception,'CRS'):worker.fetch_tile(args(root),HTTP(invalid=True))
            self.assertFalse(list(root.rglob('hillshade.png')));self.assertFalse(list(root.rglob('qld-ground-mosaic-*.tif')))
    def test_collapsed_extreme_values_cannot_be_published_as_terrain(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            http=HTTP(collapsed=True)
            with self.assertRaisesRegex(ValueError,'collapsed to extreme'):
                worker.fetch_tile(args(root),http)
            self.assertEqual(len(http.exports),worker.MAX_EXPORT_ATTEMPTS)
            self.assertFalse(list(root.rglob('hillshade.png')))
            self.assertFalse(list(root.rglob('qld-ground-mosaic.json')),'invalid response cannot become reusable source')

    def test_intermittent_bad_responses_are_replaced_and_old_bad_cache_cannot_poison_retries(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);http=HTTP(collapsed=2)
            good=worker.fetch_tile(args(root),http)
            self.assertEqual(good['state'],'ready');self.assertEqual(len(http.exports),3)
            self.assertNotIn('_qtopo_retry',http.exports[0])
            self.assertNotEqual(http.exports[1]['_qtopo_retry'],http.exports[2]['_qtopo_retry'])
            self.assertNotIn('_qtopo_retry',good['sources'][0]['parameters'])
            self.assertEqual(good['sources'][0]['requestParameters'],http.exports[2])
            self.assertEqual(good['sources'][0]['validation'],'numeric-grid-and-values-checked')
            bad=next(p for p in root.rglob('qld-ground-mosaic-*.json') if json.loads(p.read_text())['validation'].startswith('rejected'))
            pointer=bad.parent/'qld-ground-mosaic.json';pointer.write_text(bad.read_text())
            retry=HTTP();repaired=worker.fetch_tile(args(root),retry)
            self.assertEqual(len(retry.exports),1,'must issue a fresh network request for cached corrupt data')
            self.assertEqual(repaired['sha256'],good['sha256'])
            self.assertTrue(bad.with_suffix('.tif').exists(),'diagnostic source remains retained')

    def test_default_survey_mode_locks_public_ground_survey_and_keeps_provenance(self):
        with tempfile.TemporaryDirectory() as tmp:
            opt=args(Path(tmp));del opt.qld_source
            http=HTTP();result=worker.fetch_tile(opt,http)
            self.assertEqual(json.loads(http.exports[0]['mosaicRule'])['lockRasterIds'],[503])
            source=result['sources'][0]
            self.assertEqual(source['survey']['native_spacing_metres'],1)
            self.assertIn('DEM_TimeSeries_AllUsers',source['service'])
            self.assertIn('BY-NC',source['licence'])

    def test_adjacent_tiles_share_halo_pixels_and_continuous_shading(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);first=worker.fetch_tile(args(root),HTTP());second=worker.fetch_tile(args(root,x=60656),HTTP())
            a=gdal.Open(str(root/first['sources'][0]['file'])).ReadAsArray();b=gdal.Open(str(root/second['sources'][0]['file'])).ReadAsArray()
            np.testing.assert_array_equal(a[:,-4:],b[:,:4])
            p=worker.plan_tile(16,60655,38123);q=worker.plan_tile(16,60656,38123)
            self.assertAlmostEqual(p['bounds'][2]-4*p['spacing'][0],q['bounds'][0],places=7)
            # Compare against a single wide derivative: no tile-edge compute_edges shortcut.
            dem=gdal.GetDriverByName('MEM').Create('',516,260,1,gdal.GDT_Float32);dem.SetProjection('EPSG:3857')
            dem.SetGeoTransform([p['bounds'][0],p['spacing'][0],0,p['bounds'][3],0,-p['spacing'][1]])
            dem.GetRasterBand(1).SetNoDataValue(-9999);dem.GetRasterBand(1).WriteArray(np.concatenate([a,b[:,4:]],axis=1))
            shade=gdal.DEMProcessing('',dem,'hillshade',format='MEM',scale=1,zFactor=first['zfactor'],multiDirectional=True).ReadAsArray()
            alpha=np.clip((181.0-shade)*.55,0,90).astype('uint8')
            left=gdal.Open(str(root/first['png'])).ReadAsArray()[3];right=gdal.Open(str(root/second['png'])).ReadAsArray()[3]
            np.testing.assert_array_equal(left[:,-2:],alpha[2:-2,256:258]);np.testing.assert_array_equal(right[:,:2],alpha[2:-2,258:260])
    def test_resource_budgets(self):
        with tempfile.TemporaryDirectory() as tmp:
            opt=args(Path(tmp));opt.max_retained_bytes=100;http=HTTP()
            with self.assertRaisesRegex(RuntimeError,'retained-limit'):worker.fetch_tile(opt,http)
            self.assertEqual(http.downloaded,0)
    def test_empty_recheck_refreshes_sources_without_removing_prior_versions(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);first=worker.fetch_tile(args(root),HTTP(missing=True));old=root/first['sources'][0]['file']
            record=old.parent/'qld-ground-mosaic.json';saved=json.loads(record.read_text());saved['fetchedAt']=0;record.write_text(json.dumps(saved))
            second=worker.fetch_tile(args(root),HTTP())
            self.assertEqual(second['state'],'ready');self.assertTrue(old.exists())
            self.assertNotEqual(second['sources'][0]['file'],first['sources'][0]['file'])

    def test_nsw_uses_separate_five_metre_service(self):
        with tempfile.TemporaryDirectory() as tmp:
            result=worker.fetch_tile(args(Path(tmp),provider='nsw'),HTTP())
            self.assertEqual(result['sources'][0]['survey']['native_spacing_metres'],5)
            self.assertIn('NSW_5M_Elevation',result['sources'][0]['service'])
            self.assertNotIn('mosaicRule',result['sources'][0]['parameters'])

class BlockTests(unittest.TestCase):
    def options(self,root,x=30327,y=19061,source='survey'):
        opt=args(root,qld_source=source);opt.z=15;opt.x=x;opt.y=y;opt.block=True;opt.max_download_bytes=32*1024**2
        return opt

    def test_one_native_download_supplies_sixteen_detail_tiles_and_two_parent_zooms(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);http=HTTP();result=worker.fetch_tile(self.options(root),http)
            self.assertTrue(result['nativeGrid']);self.assertEqual(len(http.exports),1)
            self.assertEqual(len(result['tiles']),21)
            self.assertEqual([sum(t['tile'][0]==z for t in result['tiles']) for z in [15,16,17]],[1,4,16])
            self.assertTrue(all(t['state']=='ready' for t in result['tiles']))
            source=result['sources'][0];self.assertEqual(source['sampling'],'aligned-native-service-grid')
            self.assertEqual(http.exports[0]['interpolation'],'RSP_NearestNeighbor')
            w,h=map(int,http.exports[0]['size'].split(','));self.assertGreater(w*h,1000000)
            data=gdal.Open(str(root/source['file']));self.assertAlmostEqual(data.GetGeoTransform()[1],1.14)
            self.assertLess(sum(t['validPixels'] for t in result['tiles']),21*65536,'native nodata remains masked in all output scales')
            again=HTTP();second=worker.fetch_tile(self.options(root),again)
            self.assertEqual(again.exports,[]);self.assertEqual(again.downloaded,0)
            self.assertEqual([t.get('sha256') for t in second['tiles']],[t.get('sha256') for t in result['tiles']])

    def test_mosaic_and_coarse_blocks_never_claim_native_resolution(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);http=HTTP();result=worker.fetch_tile(self.options(root,source='mosaic'),http)
            self.assertFalse(result['nativeGrid']);self.assertEqual(len(http.exports),1)
            self.assertEqual(http.exports[0]['size'],'1040,1040');self.assertEqual(len(result['tiles']),21)
            self.assertEqual(result['sources'][0]['sampling'],'display-resample')
        with tempfile.TemporaryDirectory() as tmp:
            opt=self.options(Path(tmp));opt.z=10;opt.x//=32;opt.y//=32;http=HTTP();r=worker.fetch_tile(opt,http)
            self.assertFalse(r['nativeGrid']);self.assertEqual(len(r['tiles']),16)
            self.assertEqual({t['tile'][0] for t in r['tiles']},{12})

    def test_native_grid_partition_never_exceeds_upstream_limits_and_does_not_lose_pixels(self):
        plan={'size':[2400,2200],'spacing':[.5,.5],'bounds':[0,-1100,1200,0]}
        pieces=list(worker.split_plan(plan,{'maxImageWidth':4096,'maxImageHeight':2048}))
        self.assertEqual(len(pieces),4);self.assertEqual(sum(p['size'][0]*p['size'][1] for p in pieces),2400*2200)
        for p in pieces:self.assertLessEqual(max(p['size']),1280)
        self.assertEqual(pieces[0]['bounds'][2],pieces[1]['bounds'][0]);self.assertEqual(pieces[0]['bounds'][1],pieces[2]['bounds'][3])

    def test_adjacent_native_blocks_preserve_shared_elevation_samples(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);a=worker.fetch_tile(self.options(root),HTTP());b=worker.fetch_tile(self.options(root,x=30328),HTTP())
            da=gdal.Open(str(root/a['sources'][0]['file']));db=gdal.Open(str(root/b['sources'][0]['file']))
            ta,tb=da.GetGeoTransform(),db.GetGeoTransform();offset=round((tb[0]-ta[0])/ta[1]);width=da.RasterXSize-offset
            self.assertGreater(width,4);self.assertEqual(ta[3],tb[3]);self.assertEqual(da.RasterYSize,db.RasterYSize)
            # The synthetic analytic function evaluates metre coordinates in Float64
            # before Float32 storage; different origins can differ by one ULP.
            np.testing.assert_allclose(da.ReadAsArray()[:,offset:],db.ReadAsArray()[:,:width],rtol=0,atol=3.1e-5)

    def test_nsw_reprojected_service_grid_does_not_make_a_hillshade_lattice(self):
        class ReprojectedNSW(HTTP):
            def json(self,url,params):
                return {**SERVICE,'pixelSizeX':5,'pixelSizeY':5,'extent':{'xmin':0,'ymax':0}}
            def get(self,url,params,destination):
                super().get(url,params,destination)
                data=gdal.Open(str(destination),gdal.GA_Update);t=data.GetGeoTransform()
                xx=t[0]+(np.arange(data.RasterXSize)+.5)*t[1]
                yy=t[3]+(np.arange(data.RasterYSize)+.5)*t[5]
                # A sloping plane on an original grid with different spacing.
                # Nearest reprojection duplicates rows/columns periodically;
                # bilinear interpolation exactly reconstructs this plane.
                if params['interpolation']=='RSP_NearestNeighbor':
                    xx=np.round(xx/5.7)*5.7;yy=np.round(yy/5.7)*5.7
                values=800-.4*(xx[None,:]-16987000)-.3*(yy[:,None]+3284000)
                values[80:90,80:90]=-9999
                data.GetRasterBand(1).WriteArray(values.astype('float32'));data=None
        class OldNearestNSW(ReprojectedNSW):
            def get(self,url,params,destination):
                return super().get(url,{**params,'interpolation':'RSP_NearestNeighbor'},destination)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);cfg=self.options(root/'fixed');cfg.provider='nsw';cfg.z=13;cfg.x=7568;cfg.y=4767
            http=ReprojectedNSW();result=worker.fetch_tile(cfg,http)
            self.assertFalse(result['nativeGrid']);self.assertEqual(len(http.exports),1)
            self.assertEqual(http.exports[0]['interpolation'],'RSP_BilinearInterpolation')
            self.assertEqual(result['sources'][0]['sampling'],'aligned-service-grid-bilinear')
            self.assertEqual(result['sources'][0]['exportSpacingProjectedMetres'],[5,5])
            self.assertIn('not original native',result['sources'][0]['processing'])
            def shade(result,root,x=30274):
                tile=next(t for t in result['tiles'] if t['tile']==[15,x,19071])
                return gdal.Open(str(root/tile['png'])).ReadAsArray()[3]
            fixed=shade(result,cfg.root)
            cfg.root=root/'old';old=worker.fetch_tile(cfg,OldNearestNSW());bad=shade(old,cfg.root)
            self.assertLess(float(fixed.std()),.6,'a plane should have uniform shading')
            self.assertGreater(float(bad.std()),2,'fixture must expose nearest-neighbour grid artefacts')
            self.assertLess(sum(t['validPixels'] for t in result['tiles']),21*65536,'nodata stays masked')
            cfg.root=root/'fixed';again=ReprojectedNSW();worker.fetch_tile(cfg,again)
            self.assertEqual(again.exports,[],'corrected exports are reusable')

if __name__=='__main__':unittest.main()
