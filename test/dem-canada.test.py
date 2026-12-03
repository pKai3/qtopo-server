"""Offline range-contract and native COG-window regression checks."""
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import dem_canada as dem


class Response(io.BytesIO):
    def __init__(self,data=b'',status=206,headers=None):
        super().__init__(data); self.status=status; self.headers=headers or {}; self.reads=0
    def read1(self,count=-1):
        self.reads+=1; return super().read1(count)


def metadata():
    return {'features':[{'id':'mrdem','collection':'mrdem-30','properties':{'proj:epsg':3979,'datetime':'2026-06-22T12:00:00Z'},
                         'assets':{'dtm':{'href':dem.DTM_URL,'data_type':'float32','nodata':-32767}}}]}


class RangeTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.root=Path(self.temp.name); self.addCleanup(self.temp.cleanup)
    def reader(self,reply,total=83854027098,limit=1024):
        self.seen=[]; self.observed=[]
        def open_(request,timeout):
            self.seen.append(request)
            if request.get_method()=='HEAD':return Response(status=200,headers={'ETag':'"version-a"','Content-Length':str(total),'Accept-Ranges':'bytes'})
            return reply
        reader=dem.RangeReader(self.root,limit,on_bytes=self.observed.append,opener=open_); reader.pin(); return reader
    def test_200_full_object_and_wrong_range_are_rejected_without_reading(self):
        for status,headers in [(200,{'Content-Length':'83854027098'}),(206,{'Content-Length':'16','Content-Range':'bytes0-15/83854027098','ETag':'"version-a"'}),
                               (206,{'Content-Length':'83854027098','Content-Range':'bytes0-15/83854027098','ETag':'"version-a"'})]:
            reply=Response(b'never read',status,headers); reader=self.reader(reply)
            with self.assertRaisesRegex(dem.CanadaDEMError,'bounded byte range'):reader.read(0,15)
            self.assertEqual(reply.reads,0); self.assertEqual(reader.downloaded,0)
    def test_exact_range_pins_version_and_validates_checksum_before_reuse(self):
        reply=Response(b'0123456789abcdef',headers={'Content-Length':'16','Content-Range':'bytes 0-15/83854027098','ETag':'"version-a"'})
        reader=self.reader(reply)
        self.assertEqual(reader.read(0,15),b'0123456789abcdef'); self.assertEqual(sum(self.observed),16)
        self.assertEqual(self.seen[-1].headers['If-match'],'"version-a"'); self.assertEqual(self.seen[-1].headers['Range'],'bytes=0-15')
        self.assertEqual(reader.read(0,15),b'0123456789abcdef'); self.assertEqual(len(self.seen),2); self.assertEqual(reader.reused_bytes,16)
        (self.root/reader.key/'0-15.bin').write_bytes(b'x'*16)
        reader.opener=lambda *_args,**_kw:Response(b'0123456789abcdef',headers={'Content-Length':'16','Content-Range':'bytes 0-15/83854027098','ETag':'"version-a"'})
        self.assertEqual(reader.read(0,15),b'0123456789abcdef'); self.assertEqual(reader.downloaded,32)

    def test_shared_versioned_ranges_survive_study_deletion(self):
        with patch.dict(os.environ,{'QTOPO_STUDY_CACHE_DIR':str(self.root/'pool')}):
            reader=self.reader(Response(b'0123456789abcdef',headers={'Content-Length':'16','Content-Range':'bytes 0-15/83854027098','ETag':'"version-a"'}))
            self.assertEqual(reader.read(0,15),b'0123456789abcdef')
            obj=next((self.root/'pool'/'objects').glob('*.blob'))
            self.assertEqual(obj.stat().st_nlink,2)
            shutil.rmtree(self.root/reader.key);self.assertEqual(obj.stat().st_nlink,1)
            reused=dem.RangeReader(self.root/'second',16,opener=lambda *a,**k:(_ for _ in ()).throw(AssertionError('No download expected')))
            reused.version=reader.version.copy();reused.key=reader.key
            self.assertEqual(reused.read(0,15),b'0123456789abcdef')
            self.assertEqual(reused.reused_bytes,16);self.assertEqual(reused.downloaded,0)
            self.assertEqual(obj.stat().st_nlink,2)
    def test_changed_version_encoding_and_oversize_fail_closed(self):
        for extra,pattern in [({'ETag':'"changed"'},'version changed'),({'Content-Encoding':'gzip'},'identity')]:
            headers={'Content-Length':'16','Content-Range':'bytes 0-15/83854027098','ETag':'"version-a"',**extra}
            reply=Response(b'x'*16,headers=headers); reader=self.reader(reply)
            with self.assertRaisesRegex(dem.CanadaDEMError,pattern):reader.read(0,15)
            self.assertEqual(reply.reads,0)
        reader=self.reader(Response(),limit=16)
        with self.assertRaisesRegex(dem.CanadaDEMError,'10 MiB'):reader.read(0,dem.MAX_RANGE_BYTES)
        with self.assertRaisesRegex(dem.CanadaDEMError,'budget'):reader.read(0,16)
        self.assertEqual(len(self.seen),1,'no unsafe request was sent')
    def test_failed_partial_reads_are_charged_and_not_reused(self):
        reader=self.reader(Response(b'123',headers={'Content-Length':'16','Content-Range':'bytes 0-15/83854027098','ETag':'"version-a"'}))
        with self.assertRaisesRegex(dem.CanadaDEMError,'Truncated'):reader.read(0,15)
        self.assertEqual(sum(self.observed),3); self.assertEqual(reader.requests[-1]['complete'],False)
        self.assertFalse((self.root/reader.key/'0-15.bin').exists())
    def test_cancellation_prevents_additional_network_and_dsm_is_not_accepted(self):
        reader=self.reader(Response()); reader.check_cancel=lambda:(_ for _ in ()).throw(InterruptedError('cancelled'))
        with self.assertRaises(InterruptedError):reader.read(0,15)
        self.assertEqual(len(self.seen),1)
        bad=metadata();bad['features'][0]['assets']['dtm']['href']=dem.DTM_URL.replace('-dtm.','-dsm.')
        raw=json.dumps(bad).encode();reader=dem.RangeReader(self.root,1024*1024,opener=lambda *_args,**_kw:Response(raw,200,{'Content-Length':str(len(raw))}))
        with self.assertRaisesRegex(dem.CanadaDEMError,'different elevation product'):reader.metadata()

    def test_cancellation_terminates_and_reaps_gdal_child(self):
        children=[];count=0;original=dem.subprocess.Popen
        def start(*args,**options):
            child=original(*args,**options);children.append(child);return child
        def cancelled():
            nonlocal count
            count+=1
            if count>1:raise InterruptedError('cancelled')
        before=time.monotonic()
        with patch.object(dem.subprocess,'Popen',side_effect=start),self.assertRaises(InterruptedError):
            dem._run([sys.executable,'-c','import time; time.sleep(30)'],check_cancel=cancelled)
        self.assertLess(time.monotonic()-before,3)
        self.assertIsNotNone(children[0].poll())


@unittest.skipUnless(all(shutil.which(p) for p in ('gdal_create','gdalinfo','gdal_translate','gdaltransform')),'GDAL tools required')
class NativeWindowTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.addCleanup(self.temp.cleanup)
        p=subprocess.run(['gdaltransform','-s_srs','EPSG:4326','-t_srs','EPSG:3979'],input='-123.12 49.69\n',capture_output=True,text=True,check=True)
        x,y=map(float,p.stdout.split()[:2]);x,y=round(x/30)*30,round(y/30)*30
        self.fixture=self.root/'fixture.tif'
        subprocess.run(['gdal_create','-q','-of','GTiff','-outsize','512','512','-ot','Float32','-a_srs','EPSG:3979','-a_nodata','-32767',
                        '-a_ullr',str(x-7680),str(y+7680),str(x+7680),str(y-7680),'-burn','1234.5','-co','TILED=YES','-co','COMPRESS=DEFLATE',str(self.fixture)],check=True)
        self.body=self.fixture.read_bytes();self.ranges=[]
    def open_(self,request,timeout):
        if request.full_url==dem.STAC_URL:
            raw=json.dumps(metadata()).encode();return Response(raw,200,{'Content-Length':str(len(raw))})
        headers={'ETag':'"fixture-v1"','Accept-Ranges':'bytes','Content-Length':str(len(self.body))}
        if request.get_method()=='HEAD':return Response(status=200,headers=headers)
        self.assertEqual(request.headers['If-match'],'"fixture-v1"')
        start,end=map(int,request.headers['Range'][6:].split('-'));self.ranges.append((start,end))
        return Response(self.body[start:end+1],headers={**headers,'Content-Length':str(end-start+1),'Content-Range':f'bytes {start}-{end}/{len(self.body)}'})
    def test_native_numeric_window_is_preserved_and_range_cache_resumes(self):
        output=self.root/'output';bounds=[-123.13,49.68,-123.11,49.70]
        with patch.object(dem.urllib.request,'urlopen',side_effect=self.open_):
            m=dem.fetch_mrdem_region(bounds,output,max_download_bytes=8*dem.MIB,max_pixels=100000)
            self.assertEqual(m['source']['native_spacing_metres'],30);self.assertEqual(m['source']['vertical_datum'],'CGVD2013 (EPSG:6647)')
            self.assertEqual(m['crop']['resampling'],'none');self.assertEqual(m['crop']['nodata'],-32767)
            self.assertEqual(m['crop']['minimum'],1234.5);self.assertEqual(m['crop']['maximum'],1234.5);self.assertEqual(m['crop']['valid_fraction'],1)
            self.assertEqual(m['crop']['sha256'],dem._sha(output/'elevation.tif'));self.assertTrue(self.ranges)
            before=len(self.ranges);second=dem.fetch_mrdem_region(bounds,output,max_download_bytes=8*dem.MIB,max_pixels=100000)
            self.assertEqual(len(self.ranges),before);self.assertGreater(second['download']['reused_range_bytes'],0)
            self.assertEqual(second['crop']['sha256'],m['crop']['sha256'])
        module_spec=importlib.util.spec_from_file_location('canadian_endpoint',Path(dem.__file__).with_name('add-endpoint-review.py'))
        endpoint=importlib.util.module_from_spec(module_spec);module_spec.loader.exec_module(endpoint)
        destination=self.root/'prepared';destination.mkdir()
        case=endpoint.prepare_terrain({'id':'fixture','title':'Native Canadian crop','bounds':bounds,'contourIntervalMetres':20},
                                      output,destination,[('Centre',[-123.12,49.69])],defer_display=True)
        self.assertEqual(case['source']['nativeSpacingMetres'],30)
        self.assertEqual(case['source']['nativeCRS'],'EPSG:3979')
        self.assertEqual(case['source']['sourceVersion']['etag'],'"fixture-v1"')
        self.assertEqual(case['source']['nativeWindow'],m['request']['native_window'])
        self.assertEqual(case['source']['nativeNoData'],-32767)
        self.assertEqual(case['grid']['nodata'],-9999)
        self.assertEqual(case['grid']['crs'],'EPSG:3857')
        self.assertIn('no added terrain detail',case['source']['processing'])

    @unittest.skipUnless(shutil.which('gdal_rasterize'),'GDAL rasterize required')
    def test_native_nodata_boundary_is_retained_and_counted(self):
        info=json.loads(subprocess.check_output(['gdalinfo','-json',str(self.fixture)],text=True));gt=info['geoTransform']
        west,north=gt[0],gt[3];east,south=west+256*30,north-512*30
        polygon={'type':'FeatureCollection','crs':{'type':'name','properties':{'name':'EPSG:3979'}},'features':[
            {'type':'Feature','properties':{},'geometry':{'type':'Polygon','coordinates':[[[west,south],[east,south],[east,north],[west,north],[west,south]]]}}]}
        geometry=self.root/'missing.geojson';geometry.write_text(json.dumps(polygon))
        subprocess.run(['gdal_rasterize','-q','-burn','-32767',str(geometry),str(self.fixture)],check=True)
        self.body=self.fixture.read_bytes()
        with patch.object(dem.urllib.request,'urlopen',side_effect=self.open_):
            m=dem.fetch_mrdem_region([-123.13,49.68,-123.11,49.70],self.root/'nodata',max_download_bytes=8*dem.MIB,max_pixels=100000)
        self.assertGreater(m['crop']['valid_fraction'],.2);self.assertLess(m['crop']['valid_fraction'],.8)
        self.assertGreater(m['crop']['nodata_pixels'],0)
        self.assertEqual(m['crop']['minimum'],1234.5)
        self.assertEqual(m['crop']['nodata'],-32767)
    def test_cell_limit_stops_before_raster_pixel_download(self):
        with patch.object(dem.urllib.request,'urlopen',side_effect=self.open_):
            with self.assertRaisesRegex(dem.CanadaDEMError,'cell budget'):
                dem.fetch_mrdem_region([-123.13,49.68,-123.11,49.70],self.root/'too-large',max_download_bytes=8*dem.MIB,max_pixels=1)
        self.assertFalse((self.root/'too-large/elevation.tif').exists())


if __name__=='__main__':unittest.main()
