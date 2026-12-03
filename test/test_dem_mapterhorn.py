"""Numeric DEM decoding, bounded planning and sparse high-zoom fallback."""
import importlib.util
import json
import os
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
import threading
import time
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
import urllib.error
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).parents[1]/'scripts'))
import dem_mapterhorn as dem
try:
    from osgeo import gdal
except ImportError:
    gdal=None


class NumericTests(unittest.TestCase):
    def test_decode_metres_and_nodata(self):
        n=512**2
        values=dem.decode_bands(bytes([128])*n,bytes([23])*n,bytes([128])*n)
        self.assertEqual(values[0],23.5)
        self.assertEqual(dem.decode_bands(bytes([127])*n,bytes([255])*n,bytes([128])*n)[0],-.5)
        self.assertEqual(dem.decode_bands(bytes(n),bytes(n),bytes(n))[0],dem.NODATA)
        self.assertEqual(dem.decode_bands(bytes([128])*n,bytes(n),bytes(n),bytes(n))[0],dem.NODATA)
        with self.assertRaises(ValueError):dem.decode_bands(bytes([255])*n,bytes(n),bytes(n))

    def test_large_regions_are_bounded_before_materializing_tile_lists(self):
        plan=dem.plan([-179,-80,179,80],max_pixels=1_000_000)
        self.assertLessEqual(len(plan['tiles']),dem.MAX_TILES)
        x0,y0,x1,y1=plan['window']
        self.assertLessEqual((x1-x0)*(y1-y0),1_000_000)
        self.assertLess(plan['zoom'],5)

    def test_tile_progress_uses_geographic_bounds_and_stable_integer_ids(self):
        selection={'zoom':2,'tiles':[(1,1),(2,1)]}
        chunks=dem.tile_chunks(selection)
        self.assertEqual([chunk['id'] for chunk in chunks],[0,1])
        self.assertEqual([chunk['state'] for chunk in chunks],['queued','queued'])
        self.assertEqual(chunks[0]['bounds'][:3],[-90,0.0,0])
        self.assertAlmostEqual(chunks[0]['bounds'][3],66.51326044311186)
        self.assertEqual(chunks[0]['bounds'][2],chunks[1]['bounds'][0])

    @unittest.skipUnless(gdal,'GDAL Python bindings required')
    def test_sparse_tiles_fall_back_and_result_remains_numeric_and_reusable(self):
        gdal.UseExceptions()
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);image=root/'fixture.webp'
            mem=gdal.GetDriverByName('MEM').Create('',512,512,3,gdal.GDT_Byte)
            for index,value in enumerate([128,23,128],1):mem.GetRasterBand(index).Fill(value)
            gdal.GetDriverByName('WEBP').CreateCopy(str(image),mem,options=['LOSSLESS=YES'])
            calls=[];events=[]
            def progress(phase,message,**values):events.append(json.loads(json.dumps(values)))
            def download(http,url,params,destination):
                calls.append(url);zoom=int(url.split('/')[-3])
                if zoom>12:raise urllib.error.HTTPError(url,404,'Missing',{},None)
                shutil.copyfile(image,destination)
                size=image.stat().st_size;http.downloaded+=size;http.on_progress({'body_bytes':size})
            bounds=[152.699,-28.281,152.701,-28.279];output=root/'terrain'
            with patch.object(dem.dem_arcgis._HTTPBudget,'get',download), patch.object(dem,'worker_counts',return_value=(1,1)):
                meta=dem.fetch_region(bounds,output,max_download_bytes=10_000_000,progress=progress)
                self.assertEqual(meta['zoom'],12)
                raster=gdal.Open(str(output/'elevation.tif'))
                self.assertEqual(raster.GetRasterBand(1).DataType,gdal.GDT_Float32)
                self.assertEqual(raster.GetRasterBand(1).ComputeRasterMinMax(),(23.5,23.5))
                self.assertEqual(meta['source']['resolution_kind'],'tile-grid')
                self.assertTrue(any(any(chunk['state']=='queued' for chunk in event['chunks']) for event in events))
                self.assertTrue(any(any(chunk['state']=='downloading' for chunk in event['chunks']) and event['activeDownloads']==1 for event in events))
                self.assertEqual(sum(any(chunk['state']=='unavailable' for chunk in event.get('chunks',[])) for event in events),3)
                final=events[-1];self.assertEqual(final['unit'],'tiles');self.assertEqual(final['completed'],final['total'])
                self.assertEqual(final['chunks'],dem.tile_chunks(dem.plan(bounds,max_zoom=12),'ready'),'fallback replaces the sparse high-zoom footprints')
                old_calls=len(calls);again=dem.fetch_region(bounds,output,max_download_bytes=10_000_000,progress=progress)
                self.assertEqual(len(calls),old_calls)
                self.assertEqual(meta['crop']['sha256'],again['crop']['sha256'])
                self.assertEqual(events[-1]['chunks'],final['chunks']);self.assertEqual(events[-1]['reused'],final['total'])
            self.assertEqual([int(url.split('/')[-3]) for url in calls[:3]],[15,14,13])
            with patch.object(dem.dem_arcgis._HTTPBudget,'get',side_effect=urllib.error.HTTPError('x',503,'Unavailable',{},None)), patch.object(dem,'worker_counts',return_value=(1,1)):
                with self.assertRaises(urllib.error.HTTPError):dem.fetch_region(bounds,root/'failed',max_download_bytes=10_000_000,progress=progress)
                self.assertEqual(events[-1]['chunks'][0]['state'],'error');self.assertEqual(events[-1]['activeDownloads'],0)

    def test_worker_settings_are_bounded(self):
        self.assertEqual(dem.worker_counts({}),(8,4))
        self.assertEqual(dem.worker_counts({'MAPTERHORN_DOWNLOAD_WORKERS':'1','MAPTERHORN_DECODE_WORKERS':'2'}),(1,2))
        for key,value in [('MAPTERHORN_DOWNLOAD_WORKERS','0'),('MAPTERHORN_DOWNLOAD_WORKERS','33'),
                          ('MAPTERHORN_DECODE_WORKERS','5'),('MAPTERHORN_DECODE_WORKERS','four')]:
            with self.assertRaisesRegex(ValueError,key):dem.worker_counts({key:value})

    def test_concurrent_budget_waits_and_counts_failed_reads(self):
        budget=dem.DownloadBudget(140)
        barrier=threading.Barrier(2)
        observed=[];quotas=[];lock=threading.Lock()
        def request(index):
            with budget.request(lambda *_:nullcontext(),lambda count:observed.append(count),lambda:None) as http:
                with lock:quotas.append(http.limit)
                if index<2:barrier.wait(timeout=5)
                count=min(30,http.limit)
                http.downloaded+=count;http.on_progress(None)
                if index==1:raise RuntimeError('interrupted after a partial body')
        with patch.object(dem,'TILE_BYTES',64),ThreadPoolExecutor(max_workers=3) as pool:
            futures=[pool.submit(request,index) for index in range(3)]
            for index,future in enumerate(futures):
                if index==1:
                    with self.assertRaises(RuntimeError):future.result()
                else:future.result()
            request(3);request(4)
            with self.assertRaisesRegex(ValueError,'exhausted'):request(5)
        self.assertEqual(budget.downloaded,140)
        self.assertEqual(budget.settled,140)
        self.assertEqual(sum(observed),140)
        self.assertEqual(budget.reserved,0)
        self.assertEqual(sorted(quotas),[20,50,64,64,64])

    @unittest.skipUnless(gdal,'GDAL Python bindings required')
    def test_parallel_download_and_decode_preserve_the_serial_grid_and_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);image=root/'fixture.webp'
            mem=gdal.GetDriverByName('MEM').Create('',512,512,3,gdal.GDT_Byte)
            for index,value in enumerate([128,23,128],1):mem.GetRasterBand(index).Fill(value)
            gdal.GetDriverByName('WEBP').CreateCopy(str(image),mem,options=['LOSSLESS=YES'])
            active=peak=0;lock=threading.Lock();observed=[];events=[]
            def download(http,url,params,destination):
                nonlocal active,peak
                with lock:active+=1;peak=max(peak,active)
                try:
                    time.sleep(.03)
                    shutil.copyfile(image,destination)
                    http.downloaded+=image.stat().st_size;http.on_progress(None)
                finally:
                    with lock:active-=1
            bounds=[152.68,-28.29,152.72,-28.26]
            def progress(phase,message,**values):events.append({'phase':phase,**values})
            with patch.object(dem.dem_arcgis._HTTPBudget,'get',download):
                with patch.object(dem,'worker_counts',return_value=(3,2)):
                    parallel=dem.fetch_region(bounds,root/'parallel',max_download_bytes=20_000_000,progress=progress,on_bytes=observed.append)
                self.assertGreater(peak,1);self.assertLessEqual(peak,3)
                self.assertEqual(parallel['download']['body_bytes'],sum(observed))
                self.assertEqual(parallel['processing']['decode_workers'],2)
                self.assertTrue(any(event.get('processingWorkers')==2 and event['completed']>0 for event in events))
                self.assertTrue(all(event.get('activeDownloads',0)<=3 for event in events))
                with patch.object(dem,'worker_counts',return_value=(1,1)):
                    serial=dem.fetch_region(bounds,root/'serial',max_download_bytes=20_000_000)
            self.assertEqual(parallel['crop'],serial['crop'])
            self.assertEqual([tile['url'] for tile in parallel['tiles']],[tile['url'] for tile in serial['tiles']])
            (root/'parallel'/'metadata.json').unlink();(root/'parallel'/'elevation.tif').unlink()
            with patch.object(dem.dem_arcgis._HTTPBudget,'get',side_effect=AssertionError('retained tiles must be reused')):
                cached=dem.fetch_region(bounds,root/'parallel',max_download_bytes=20_000_000)
            self.assertEqual(cached['crop'],parallel['crop'])
            self.assertEqual(cached['download']['body_bytes'],0)
            self.assertEqual(cached['download']['reused_tiles'],len(parallel['tiles']))
            self.assertFalse(list((root/'parallel').rglob('*.part*')))

    @unittest.skipUnless(gdal,'GDAL Python bindings required')
    def test_shared_encoded_and_decoded_tiles_survive_deleted_study(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);image=root/'fixture.webp';pool=root/'pool'
            mem=gdal.GetDriverByName('MEM').Create('',512,512,3,gdal.GDT_Byte)
            for index,value in enumerate([128,23,128],1):mem.GetRasterBand(index).Fill(value)
            gdal.GetDriverByName('WEBP').CreateCopy(str(image),mem,options=['LOSSLESS=YES'])
            def download(http,url,params,destination):
                shutil.copyfile(image,destination)
                http.downloaded+=image.stat().st_size;http.on_progress(None)
            bounds=[152.699,-28.281,152.701,-28.279]
            with patch.dict(os.environ,{'QTOPO_STUDY_CACHE_DIR':str(pool)}),patch.object(dem,'worker_counts',return_value=(2,2)):
                with patch.object(dem.dem_arcgis._HTTPBudget,'get',download):
                    first=dem.fetch_region(bounds,root/'first',max_download_bytes=10_000_000)
                keys=[json.loads(file.read_text()) for file in (pool/'keys').glob('*.json')]
                self.assertEqual({key['identity']['kind'] for key in keys},{'mapterhorn-tile','mapterhorn-decoded-v1'})
                objects=list((pool/'objects').glob('*.blob'))
                self.assertTrue(all(file.stat().st_nlink>1 for file in objects))
                shutil.rmtree(root/'first')
                self.assertTrue(all(file.stat().st_nlink==1 for file in objects))
                with patch.object(dem.dem_arcgis._HTTPBudget,'get',side_effect=AssertionError('shared tiles must not download')):
                    second=dem.fetch_region(bounds,root/'second',max_download_bytes=10_000_000)
                self.assertEqual(second['crop'],first['crop'])
                self.assertEqual(second['download']['body_bytes'],0)
                self.assertEqual(second['download']['reused_tiles'],len(first['tiles']))
                self.assertTrue(all(file.stat().st_nlink>1 for file in objects))

    @unittest.skipUnless(gdal,'GDAL Python bindings required')
    def test_failed_parallel_decode_never_publishes_a_partial_grid(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);image=root/'invalid.webp'
            mem=gdal.GetDriverByName('MEM').Create('',512,512,3,gdal.GDT_Byte)
            for index in range(1,4):mem.GetRasterBand(index).Fill(255)
            gdal.GetDriverByName('WEBP').CreateCopy(str(image),mem,options=['LOSSLESS=YES'])
            def download(http,url,params,destination):
                shutil.copyfile(image,destination)
                http.downloaded+=image.stat().st_size;http.on_progress(None)
            with patch.object(dem.dem_arcgis._HTTPBudget,'get',download),patch.object(dem,'worker_counts',return_value=(2,2)):
                with self.assertRaisesRegex(ValueError,'invalid terrain height'):
                    dem.fetch_region([152.68,-28.29,152.72,-28.26],root/'terrain',max_download_bytes=20_000_000)
            self.assertFalse((root/'terrain'/'metadata.json').exists())
            self.assertFalse((root/'terrain'/'elevation.tif').exists())
            self.assertFalse(list((root/'terrain').rglob('*.part*')))
            self.assertTrue(list((root/'terrain'/'tiles').glob('*.webp')),'downloads remain available for investigation or retry')

    @unittest.skipUnless(gdal,'GDAL Python bindings required')
    def test_concurrent_missing_tile_cannot_hide_a_service_failure(self):
        barrier=threading.Barrier(2);calls=[];lock=threading.Lock()
        def download(http,url,params,destination):
            with lock:index=len(calls);calls.append(url)
            barrier.wait(timeout=5)
            raise urllib.error.HTTPError(url,404 if index==0 else 503,'Unavailable',{},None)
        with tempfile.TemporaryDirectory() as tmp,patch.object(dem.dem_arcgis._HTTPBudget,'get',download),patch.object(dem,'worker_counts',return_value=(2,2)):
            with self.assertRaises(urllib.error.HTTPError) as failure:
                dem.fetch_region([152.68,-28.29,152.72,-28.26],Path(tmp),max_download_bytes=20_000_000)
            self.assertEqual(failure.exception.code,503)
            self.assertEqual(len(calls),2)
            self.assertEqual({url.split('/')[-3] for url in calls},{'15'})
            self.assertFalse((Path(tmp)/'metadata.json').exists())
            self.assertFalse((Path(tmp)/'elevation.tif').exists())

if __name__=='__main__':unittest.main()
