"""Offline numeric, coverage, seam and publication checks (run with GDAL Python)."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from osgeo import gdal, osr
import numpy as np

spec = importlib.util.spec_from_file_location('relief', Path(__file__).resolve().parents[1] / 'scripts/prepare-relief.py')
relief = importlib.util.module_from_spec(spec); spec.loader.exec_module(relief)


def fixture(root, *, hole=True, tile=(15, 30258, 19054), provider='qld'):
    z, x, y = tile
    cell = 2*relief.HALF/2**z/256
    left, top = -relief.HALF+x*cell*256, relief.HALF-y*cell*256
    yy, xx = np.mgrid[:528, :528]
    values = (300 + 180*np.sin(xx/42) + 120*np.cos(yy/57)).astype('float32')
    if hole:
        values[100:160, 100:160] = -9999
        values[250:255, 280:285] = np.inf
        values[300, 100] = np.nan
    file = root/'dem.tif'
    ds = gdal.GetDriverByName('GTiff').Create(str(file), 528, 528, 1, gdal.GDT_Float32)
    crs = osr.SpatialReference(); crs.ImportFromEPSG(3857)
    ds.SetProjection(crs.ExportToWkt()); ds.SetGeoTransform([left-8*cell, cell, 0, top+8*cell, 0, -cell])
    ds.GetRasterBand(1).SetNoDataValue(-9999); ds.GetRasterBand(1).WriteArray(values)
    ds = None
    checksum = relief.sha(file)
    (root/'provenance.json').write_text(json.dumps({'title': 'Synthetic sinusoidal terrain with holes', 'crop': {'sha256': checksum}}))
    document = {'provider': provider, 'attribution': 'Synthetic public-domain test elevations',
                'sources': [{'file': 'dem.tif', 'sha256': checksum, 'verticalUnits': 'metres', 'provenance': 'provenance.json'}]}
    input_file = root/'input.json'; input_file.write_text(json.dumps(document))
    return input_file, (z, x, y), cell


def args(input_file, out):
    return argparse.Namespace(input=input_file, data_dir=out, min_zoom=14, max_zoom=15,
                              min_free_bytes=0, max_pixels=1_000_000, max_tiles=100)


class Preparation(unittest.TestCase):
    def test_halo_tiles_match_one_continuous_shaded_raster(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); input_file, (z,x,y), cell = fixture(root, hole=False)
            dem=gdal.Open(str(root/'dem.tif'))
            tiles=[relief.shade_tile(dem,z,x+i,y,1.14) for i in range(2)]
            left=-relief.HALF+x*cell*256; top=relief.HALF-y*cell*256
            whole=gdal.Warp('',dem,format='MEM',outputBounds=[left-2*cell,top-258*cell,left+514*cell,top+2*cell],
                            width=516,height=260,resampleAlg='bilinear',dstNodata=float('nan'))
            hill=gdal.DEMProcessing('',whole,'hillshade',format='MEM',scale=1,zFactor=1.14,multiDirectional=True).ReadAsArray()
            expected=np.clip((181.0-hill[2:-2,2:-2])*0.55,0,90).astype('uint8')
            combined=np.concatenate(tiles,axis=1)[:,:,3]
            np.testing.assert_array_equal(combined,expected)
            self.assertGreater(combined.max(),40)
            self.assertGreater(np.count_nonzero(combined),10000)
            self.assertTrue(np.all(tiles[0][:,:,:3] == 0))

    def test_masks_checksums_budgets_and_atomic_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); input_file, (z,x,y), _=fixture(root)
            out=root/'retained'; options=args(input_file,out)
            published=relief.prepare(options)
            current=out/'qld/current.json'; before=current.read_bytes()
            with sqlite3.connect(out/'qld'/published['file']) as db:
                data, checksum=db.execute('SELECT tile_data,tile_sha256 FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?',(z,x,2**z-1-y)).fetchone()
                self.assertEqual(hashlib.sha256(data).hexdigest(),checksum)
                gdal.FileFromMemBuffer('/vsimem/test-relief.png', data)
                rgba=gdal.Open('/vsimem/test-relief.png').ReadAsArray()
                self.assertEqual(rgba.shape,(4,256,256))
                self.assertEqual(rgba[3,110,110],0,'nodata cannot become a zero-elevation cliff')
                self.assertEqual(rgba[3,245,255],0,'infinity is masked before shading')
                self.assertGreater(np.count_nonzero(rgba[3]),1000)
                gdal.Unlink('/vsimem/test-relief.png')
            self.assertTrue((out/'qld/sources'/relief.sha(root/'dem.tif')/'elevation.tif').exists())
            for changed in ({'max_pixels':10},{'max_tiles':1},{'min_free_bytes':10**18}):
                bad=argparse.Namespace(**{**vars(options),**changed})
                with self.assertRaises((ValueError,RuntimeError)): relief.prepare(bad)
                self.assertEqual(current.read_bytes(),before)
            document=json.loads(input_file.read_text())
            for change in ({'sha256':'f'*64},{'verticalUnits':'feet'}):
                bad={**document,'sources':[{**document['sources'][0],**change}]}
                input_file.write_text(json.dumps(bad))
                with self.assertRaises(ValueError): relief.prepare(options)
                self.assertEqual(current.read_bytes(),before)
            input_file.write_text(json.dumps(document))
            with patch.object(relief,'shade_tile',side_effect=RuntimeError('interrupted')):
                with self.assertRaises(RuntimeError): relief.prepare(options)
            self.assertEqual(current.read_bytes(),before)
            self.assertEqual(relief.prepare(options)['revision'],published['revision'],'repeat builds reuse the same content identity')
            options.max_zoom=16
            updated=relief.prepare(options)
            self.assertNotEqual(updated['revision'],published['revision'])
            self.assertTrue((out/'qld'/published['file']).is_file(),'older render snapshots remain available')

    def test_flat_valid_dem_publishes_transparent_coverage(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); input_file, _, _=fixture(root)
            dem=gdal.Open(str(root/'dem.tif'),gdal.GA_Update)
            dem.GetRasterBand(1).Fill(100); dem=None
            checksum=relief.sha(root/'dem.tif')
            document=json.loads(input_file.read_text()); document['sources'][0]['sha256']=checksum
            input_file.write_text(json.dumps(document))
            (root/'provenance.json').write_text(json.dumps({'crop':{'sha256':checksum}}))
            manifest=relief.prepare(args(input_file,root/'retained'))
            self.assertEqual(manifest['tiles'],0,'flat elevations must not acquire artificial shadow')

    def test_ground_slope_is_preserved_under_mercator_scale(self):
        # Same physical east-facing slope at equator and latitude 60: Mercator
        # pixels double in size and the elevation-to-horizontal factor doubles.
        arrays=[]
        for factor in (1,2):
            dem=gdal.GetDriverByName('MEM').Create('',20,20,1,gdal.GDT_Float32)
            dem.SetGeoTransform([0,2*factor,0,0,0,-2*factor])
            yy,xx=np.mgrid[:20,:20]
            dem.GetRasterBand(1).WriteArray((xx*3+yy*1).astype('float32'))
            arrays.append(gdal.DEMProcessing('',dem,'hillshade',format='MEM',scale=1,zFactor=factor,multiDirectional=True).ReadAsArray())
        np.testing.assert_array_equal(arrays[0][1:-1,1:-1],arrays[1][1:-1,1:-1])

    def test_explicit_crs_and_units(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); fixture(root)
            ds=gdal.Open(str(root/'dem.tif'),gdal.GA_Update)
            crs=osr.SpatialReference(); crs.ImportFromEPSG(4326); ds.SetProjection(crs.ExportToWkt()); ds=None
            with self.assertRaisesRegex(ValueError,'EPSG:3857'):
                relief.inspect(root/'dem.tif',{'verticalUnits':'metres'})


if __name__=='__main__': unittest.main()
