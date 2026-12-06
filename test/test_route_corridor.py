import array
import base64
import gzip
import importlib.util
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
sys.path.insert(0, str(SCRIPTS))
spec = importlib.util.spec_from_file_location('route_corridor', SCRIPTS / 'prepare-route-corridor.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class CorridorTest(unittest.TestCase):
    def test_diagonal_does_not_fill_bbox_corners(self):
        bounds = module.dem_arcgis._geographic([4, 4, 5100, 5100])
        blocks = set(module.corridor_blocks([bounds[:2], bounds[2:]], 30))
        self.assertIn((2, 2), blocks)
        self.assertNotIn((0, 9), blocks)
        self.assertNotIn((9, 0), blocks)
        self.assertLess(len(blocks), 35)

    def test_buf_is_in_ground_units(self):
        projected_p = [10.0, module.project([0, 60])[1]]
        projected_q = [10.0, projected_p[1] + 300.0]
        points = [module.dem_arcgis._geographic([*p, *p])[:2] for p in (projected_p, projected_q)]
        blocks = module.corridor_blocks(points, 20)
        self.assertTrue(any(x == -1 for x, _ in blocks))

    def test_long_corridor_streams_more_than_64_blocks_without_filling_the_bbox(self):
        request={'provider':'qld','widthMetres':100,'points':[[153,-27.5],[153.4,-27.5]]}
        blocks=module.corridor_blocks(request['points'],request['widthMetres'])
        self.assertGreater(len(blocks),64)
        events=[]; tiles=[]
        with patch.object(module, 'pool_for_environment', return_value=None), \
             patch.object(module.dem_arcgis, 'list_qld_surveys', return_value=[]), \
             patch.object(module, 'qld_sample', return_value=(object(),None)), \
             patch.object(module, 'encode_tile', side_effect=lambda bounds,*rest:{'bounds':bounds}):
            result=module.run(request,events.append,tiles.append)
        self.assertEqual(len(tiles),len(blocks))
        self.assertEqual(sum(len(e['chunks']) for e in events if e['type']=='plan'),len(blocks))
        self.assertEqual(result['tiles'],[])
        self.assertEqual(result['missing'],[])

    def test_qld_no_survey_is_explicit(self):
        with patch.object(module, 'pool_for_environment', return_value=None), \
             patch.object(module.dem_arcgis, 'list_qld_surveys', return_value=[]):
            result = module.run({'provider':'qld','widthMetres':20,'points':[[153,-27.5],[153.001,-27.5]]})
        self.assertFalse(result['tiles'])
        self.assertTrue(result['missing'])
        self.assertEqual({t['reason'] for t in result['missing']}, {'no-coverage'})

    def test_encoding_preserves_raw_values_and_nodata(self):
        values = array.array('f',[55.0,module.NODATA,57.5,61.0])
        info = {'size':[2,2], 'geoTransform':[0,1,0,2,0,-1]}
        tools = SimpleNamespace(read_numeric_raster=lambda p:(values,info))
        tile = module.encode_tile([0,0,1,1], (None,1,'fixture','Test'), tools)
        self.assertEqual(tile['grid']['encoding'], 'float32-le')
        raw = gzip.decompress(base64.b64decode(tile['data']))
        decoded = array.array('f',raw)
        if sys.byteorder != 'little':
            decoded.byteswap()
        self.assertEqual(decoded.tolist(), [55.0,module.NODATA,57.5,61.0])


if __name__ == '__main__':
    unittest.main()
