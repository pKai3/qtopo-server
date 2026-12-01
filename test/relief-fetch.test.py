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

if __name__=='__main__':unittest.main()
