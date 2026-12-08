import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from osgeo import gdal, osr
import numpy as np

SPEC = importlib.util.spec_from_file_location('prepare_nsw_study', Path(__file__).parents[1]/'scripts/prepare-route-study.py')
study = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(study)


class NswRoutingDem(unittest.TestCase):
    def fixture(self, directory, spacing=2):
        path = directory/'fixture.tif'
        geographic, mga = osr.SpatialReference(), osr.SpatialReference()
        geographic.ImportFromEPSG(4326)
        mga.ImportFromEPSG(7856)
        for ref in (geographic, mga):
            ref.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
        x, y, _ = osr.CoordinateTransformation(geographic,mga).TransformPoint(150.25,-33.7)
        dem = gdal.GetDriverByName('GTiff').Create(str(path),600,600,1,gdal.GDT_Float32)
        dem.SetGeoTransform((x-300*spacing,spacing,0,y+300*spacing,0,-spacing))
        dem.SetProjection(mga.ExportToWkt())
        band = dem.GetRasterBand(1)
        band.WriteArray(400 + np.indices((600,600),dtype=np.float32)[0]/10)
        band = None
        dem = None
        return path

    def test_native_lidar_crop_prepares_numeric_routing_grid(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            spec={'id':'test-nsw','title':'NSW test','demSource':'nsw-lidar','bounds':[150.248,-33.702,150.252,-33.698]}
            source=self.fixture(root)
            with patch.dict('os.environ',{'NSW_ROUTING_LIDAR_TIF':str(source),'NSW_ROUTING_LIDAR_EXTRACTED':'2026-12-08'}):
                self.assertEqual(study.fetch_region(spec,root/'terrain',None,lambda *_args,**_kw:None,lambda *_:None,[]),2)
            meta=json.loads((root/'terrain'/'metadata.json').read_text())
            self.assertEqual(meta['crop']['geotransform'][1],2)
            stage=root/'stage'
            stage.mkdir()
            result=study.terrain.prepare_terrain(spec,root/'terrain',stage,[('A',[150.25,-33.7])],defer_display=True)
            self.assertEqual(result['source']['id'],'nsw-lidar')
            self.assertEqual(result['source']['nativeSpacingMetres'],2)
            self.assertGreater(result['validFraction'],0.99)

    def test_elvis_corridor_plan_matches_fetch_and_keeps_nodata(self):
        import base64
        import gzip
        spec=importlib.util.spec_from_file_location('nsw_corridor',Path(__file__).parents[1]/'scripts/prepare-route-corridor.py')
        corridor=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(corridor)
        with tempfile.TemporaryDirectory() as tmp:
            source=self.fixture(Path(tmp))
            dem=gdal.Open(str(source),gdal.GA_Update)
            band=dem.GetRasterBand(1)
            band.SetNoDataValue(-9999)
            band.WriteArray(np.full((60,60),-9999,dtype=np.float32),270,270)
            band=None
            dem=None
            req={'provider':'nsw-lidar','widthMetres':100,'points':[[150.25,-33.7],[150.27,-33.7]]}
            env={'NSW_ROUTING_LIDAR_TIF':str(source),'NSW_ROUTING_LIDAR_EXTRACTED':'2026-12-08'}
            with patch.dict('os.environ',env), patch.object(corridor,'pool_for_environment',return_value=None):
                plan=corridor.preview(req)
                self.assertEqual(plan['spacingMetres'],2)
                self.assertIn(plan['corridor']['type'],('Polygon','MultiPolygon'))
                self.assertTrue(plan['coverage'])
                self.assertIn('unavailable',{chunk['state'] for chunk in plan['chunks']})
                events=[]
                result=corridor.run(req,events.append)
            self.assertEqual([chunk['bounds'] for chunk in plan['chunks']],
                             [chunk['bounds'] for event in events if event['type']=='plan' for chunk in event['chunks']])
            self.assertTrue(result['tiles'])
            self.assertTrue(result['missing'])
            self.assertTrue(all(tile['source']['id']=='nsw-lidar' and tile['source']['spacingMetres']==2 for tile in result['tiles']))
            decoded=[np.frombuffer(gzip.decompress(base64.b64decode(tile['data'])),dtype='<f4') for tile in result['tiles']]
            self.assertTrue(any(np.any(v==-9999) for v in decoded))
            self.assertTrue(any(np.any(v>400) for v in decoded))

    def test_explicit_selection_and_wrong_native_spacing(self):
        self.assertEqual(study.selected_dem_source({'demSource':'nsw-5m','bounds':[152,-28.4,152.1,-28.3]},None),'nsw-5m')
        with self.assertRaisesRegex(ValueError,'outside'):
            study.selected_dem_source({'demSource':'nsw-5m','bounds':[0,0,1,1]},None)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            source=self.fixture(root,spacing=5)
            with patch.dict('os.environ',{'NSW_ROUTING_LIDAR_TIF':str(source),'NSW_ROUTING_LIDAR_EXTRACTED':'2026-12-08'}),self.assertRaisesRegex(ValueError,'do not upsample'):
                study.fetch_nsw_lidar({'bounds':[150.248,-33.702,150.252,-33.698]},root/'terrain',lambda *_:None,lambda *_:None)
