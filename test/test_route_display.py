"""Parallel display products preserve the numeric DEM and stripe boundaries."""
import importlib.util
import json
import math
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SPEC=importlib.util.spec_from_file_location('route_display',Path(__file__).parents[1]/'scripts/route_display.py')
display=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(display)
try:
    from osgeo import gdal,ogr
    import numpy as np
except ImportError:
    gdal=ogr=np=None


class PartitionTests(unittest.TestCase):
    def test_worker_limits_and_shared_stripe_samples(self):
        self.assertEqual(display.worker_count({}),8)
        self.assertEqual(display.partitions(769,6),[(0,128),(128,256),(256,384),(384,512),(512,640),(640,768)])
        for value in ('1','33','bad','2.5'):
            with self.assertRaises(ValueError):display.worker_count({'ROUTING_DISPLAY_WORKERS':value})


@unittest.skipUnless(gdal is not None,'Numeric GDAL bindings required')
class RealDisplayTests(unittest.TestCase):
    def test_parallel_hillshade_is_pixel_identical_and_contours_have_no_stripe_seams(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);width,height=160,769
            x,y=np.meshgrid(np.arange(width),np.arange(height))
            values=(150+.03*x+.06*y+3*np.sin(x/20)+10*np.sin(y/77)).astype('float32')
            values[365:385,60:80]=-9999
            gt=[16900000,1.14,0,-3250000,0,-1.14]
            dem=root/'display-dem.tif';data=gdal.GetDriverByName('GTiff').Create(str(dem),width,height,1,gdal.GDT_Float32)
            data.SetGeoTransform(gt);data.SetProjection('EPSG:3857');data.GetRasterBand(1).SetNoDataValue(-9999);data.GetRasterBand(1).WriteArray(values);data=None
            latitude=lambda yy:math.degrees(math.atan(math.sinh(yy/6378137)))
            case={'id':'fixture','grid':{'width':width,'height':height,'transform':gt},'bounds':[151,latitude(gt[3]-height*1.14),153,latitude(gt[3])],
                  'contourIntervalMetres':1,'contourMinZoom':12,'contourMaxZoom':12,'contourLevels':[{'minZoom':12,'intervalMetres':1}],
                  'files':{},'display':{'source':display.proof(dem),'contours':{'state':'queued'},'hillshade':{'state':'queued'}}}
            original_dem=dem.read_bytes()
            whole=root/'whole.tif';scale=1/math.cos(math.radians((case['bounds'][1]+case['bounds'][3])/2))
            display.run('gdaldem','hillshade',dem,whole,'-q','-compute_edges','-multidirectional','-s',1,'-z',scale)
            expected=gdal.Open(str(whole)).ReadAsArray().tobytes()
            display.run('gdal_contour','-q','-i',1,'-a','elevation',dem,root/'whole.gpkg')
            display.run('ogr2ogr','-f','GeoJSONSeq','-t_srs','EPSG:4326','-lco','RS=NO','-lco','COORDINATE_PRECISION=7',root/'whole.jsonl',root/'whole.gpkg')
            whole_features=[json.loads(line) for line in (root/'whole.jsonl').read_text().splitlines()]
            split=[];raw=[];updates=[];run=display.run;encode=display.write_shadow_png
            def capture_run(*args):
                result=run(*args)
                if args[0]=='ogr2ogr' and '-clipsrc' in args:split.extend(json.loads(line) for line in Path(args[-2]).read_text().splitlines())
                return result
            def capture_png(source,*args):raw.append(source.read_bytes());return encode(source,*args)
            with patch.dict(os.environ,{'ROUTING_DISPLAY_WORKERS':'8'}),patch.object(display,'run',capture_run),patch.object(display,'write_shadow_png',capture_png):
                display.build(case,root,lambda kind,c:updates.append((kind,dict(c['display'][kind]))))
            self.assertEqual(raw,[expected],'Every hillshade pixel, including stripe edges/nodata, must match whole-grid GDAL')
            self.assertEqual(case['display']['contours']['state'],'ready');self.assertEqual(case['display']['hillshade']['state'],'ready')
            self.assertTrue(any(k=='contours' and v.get('workers')==6 for k,v in updates))
            self.assertTrue(any(k=='hillshade' and v.get('workers')==2 for k,v in updates))
            self.assertFalse(dem.exists())
            def groups(features):
                result={}
                for feature in features:
                    elevation=feature['properties']['elevation'];geometry=ogr.CreateGeometryFromJson(json.dumps(feature['geometry']))
                    target=result.setdefault(elevation,ogr.Geometry(ogr.wkbMultiLineString))
                    if geometry.GetGeometryType() in (ogr.wkbLineString,ogr.wkbLineString25D):target.AddGeometry(geometry)
                    else:
                        for part in geometry:target.AddGeometry(part)
                return result
            a,b=groups(whole_features),groups(split);self.assertEqual(set(a),set(b))
            for elevation in a:
                self.assertLess(a[elevation].Difference(b[elevation].Buffer(2e-7)).Length(),1e-8,f'Missing contour at {elevation}')
                self.assertLess(b[elevation].Difference(a[elevation].Buffer(2e-7)).Length(),1e-8,f'Extra stripe contour at {elevation}')
            # A completed product is reused while the failed independent product retries.
            dem.write_bytes(original_dem);before=case['files']['hillshade.png'].copy()
            case['display']['contours']['state']='error';calls=[]
            def resumed_run(*args):calls.append(args[0]);return run(*args)
            with patch.object(display,'run',resumed_run):display.build(case,root)
            self.assertEqual(case['files']['hillshade.png'],before)
            self.assertNotIn('gdaldem',calls);self.assertIn('gdal_contour',calls)
            self.assertEqual(case['display']['contours']['state'],'ready')
            dem.write_bytes(b'corrupted');case['display']['contours']['state']='error'
            with self.assertRaisesRegex(ValueError,'checksum'):display.build(case,root)


if __name__=='__main__':unittest.main()
