"""Numeric DEM decoding, bounded planning and sparse high-zoom fallback."""
import importlib.util
import json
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

    @unittest.skipUnless(gdal,'GDAL Python bindings required')
    def test_sparse_tiles_fall_back_and_result_remains_numeric_and_reusable(self):
        gdal.UseExceptions()
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);image=root/'fixture.webp'
            mem=gdal.GetDriverByName('MEM').Create('',512,512,3,gdal.GDT_Byte)
            for index,value in enumerate([128,23,128],1):mem.GetRasterBand(index).Fill(value)
            gdal.GetDriverByName('WEBP').CreateCopy(str(image),mem,options=['LOSSLESS=YES'])
            calls=[]
            def download(http,url,params,destination):
                calls.append(url);zoom=int(url.split('/')[-3])
                if zoom>12:raise urllib.error.HTTPError(url,404,'Missing',{},None)
                shutil.copyfile(image,destination)
                size=image.stat().st_size;http.downloaded+=size;http.on_progress({'body_bytes':size})
            bounds=[152.699,-28.281,152.701,-28.279];output=root/'terrain'
            with patch.object(dem.dem_arcgis._HTTPBudget,'get',download):
                meta=dem.fetch_region(bounds,output,max_download_bytes=10_000_000)
                self.assertEqual(meta['zoom'],12)
                raster=gdal.Open(str(output/'elevation.tif'))
                self.assertEqual(raster.GetRasterBand(1).DataType,gdal.GDT_Float32)
                self.assertEqual(raster.GetRasterBand(1).ComputeRasterMinMax(),(23.5,23.5))
                self.assertEqual(meta['source']['resolution_kind'],'tile-grid')
                old_calls=len(calls);again=dem.fetch_region(bounds,output,max_download_bytes=10_000_000)
                self.assertEqual(len(calls),old_calls)
                self.assertEqual(meta['crop']['sha256'],again['crop']['sha256'])
            self.assertEqual([int(url.split('/')[-3]) for url in calls[:3]],[15,14,13])
            with patch.object(dem.dem_arcgis._HTTPBudget,'get',side_effect=urllib.error.HTTPError('x',503,'Unavailable',{},None)):
                with self.assertRaises(urllib.error.HTTPError):dem.fetch_region(bounds,root/'failed',max_download_bytes=10_000_000)

if __name__=='__main__':unittest.main()
