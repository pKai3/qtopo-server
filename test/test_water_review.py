"""Water coverage and provenance must be explicit before applying barriers."""
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('water',Path(__file__).parents[1]/'scripts/add-review-water.py')
water=importlib.util.module_from_spec(spec)
spec.loader.exec_module(water)


class WaterSource(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.path=Path(self.tmp.name)/'water.geojson'
        self.path.write_text(json.dumps({'type':'FeatureCollection','features':[]}))
        self.meta={**{k:'source' for k in ['title','url','metadataUrl','licence','copyright','retrievedAt']},
                   'sha256':hashlib.sha256(self.path.read_bytes()).hexdigest(),'featureCount':0,'coverageBounds':[10,20,12,22]}

    def test_verified_empty_water_is_distinct_from_missing_data(self):
        water.validate_source(self.meta,[10,20,12,22],self.path)
        for field in ['licence','sha256','coverageBounds','featureCount']:
            bad=dict(self.meta);bad.pop(field)
            with self.subTest(field=field),self.assertRaises(ValueError):water.validate_source(bad,[10,20,12,22],self.path)

    def test_partial_unknown_water_coverage_cannot_be_called_dry(self):
        for bounds in [[10.001,20,12,22],[10,20,11.99,22],[10,20,12,float('nan')]]:
            with self.subTest(bounds=bounds),self.assertRaisesRegex(ValueError,'whole DEM'):
                water.validate_source({**self.meta,'coverageBounds':bounds},[10,20,12,22],self.path)

    def test_changed_or_incomplete_data_is_rejected(self):
        with self.assertRaisesRegex(ValueError,'feature count'):
            water.validate_source({**self.meta,'featureCount':2},[10,20,12,22],self.path)
        self.path.write_text('{}')
        with self.assertRaisesRegex(ValueError,'checksum'):
            water.validate_source(self.meta,[10,20,12,22],self.path)

    def test_open_river_lines_are_not_silently_converted_to_polygon_barriers(self):
        self.path.write_text(json.dumps({'type':'FeatureCollection','features':[{'type':'Feature','geometry':{'type':'LineString','coordinates':[[10,20],[11,21]]}}]}))
        self.meta.update(sha256=hashlib.sha256(self.path.read_bytes()).hexdigest(),featureCount=1)
        with self.assertRaisesRegex(ValueError,'polygon'):
            water.validate_source(self.meta,[10,20,12,22],self.path)


@unittest.skipUnless(shutil.which('ogr2ogr') and shutil.which('node'),'Native polygon clipping and shared proof validation')
class WaterImport(unittest.TestCase):
    def setUp(self):
        WaterSource.setUp(self)
        self.bounds=[-115.59,51.16,-115.55,51.20]
        self.case={'id':'imported','bounds':[-115.585,51.165,-115.555,51.195],'files':{}}
        outer=[[-115.59,51.16],[-115.55,51.16],[-115.55,51.20],[-115.59,51.20],[-115.59,51.16]]
        hole=[[-115.578,51.177],[-115.578,51.182],[-115.573,51.182],[-115.573,51.177],[-115.578,51.177]]
        self.path.write_text(json.dumps({'type':'FeatureCollection','features':[{'type':'Feature','properties':{},'geometry':{'type':'Polygon','coordinates':[outer,hole]}}]}))
        self.meta.update(sha256=water.common.sha(self.path),featureCount=1,coverageBounds=self.bounds,completeQuery=True,queryBounds=self.bounds,layers=[],limitations='Published inland water only.')
        tool=Path(__file__).parents[1]/'scripts/canada-water-tiles.js'
        plan=json.loads(water.common.run('node','-e',"const {planTiles}=require(process.argv[1]);process.stdout.write(JSON.stringify(planTiles(JSON.parse(process.argv[2]),1,'a'.repeat(64),16)))",tool,json.dumps(self.bounds)))
        self.meta['tileCoverage']={'complete':True,'plan':plan,'index':{'bytes':100,'sha256':'a'*64},
            'tiles':[{'id':t['id'],'complete':True,'bytes':100,'sha256':'b'*64,'featureCount':1,'vertexCount':10,'sourceExtents':{'Waterbody/50k/(12-24)':4096}} for t in plan['tiles']]}
        verifier_spec=importlib.util.spec_from_file_location('water_import_test_verifier',Path(__file__).parents[1]/'scripts/fetch-route-water.py')
        self.verifier=importlib.util.module_from_spec(verifier_spec);verifier_spec.loader.exec_module(self.verifier)
        self.output=Path(self.tmp.name)/'output';self.output.mkdir()

    def import_water(self):
        (self.path.parent/'metadata.json').write_text(json.dumps(self.meta))
        return water.add_water(self.case,self.path.parent,self.output)

    def test_cbmt_import_retains_valid_tile_proof_and_island_and_is_reusable(self):
        updated=self.import_water()
        self.assertTrue(self.verifier.checked_canadian_water(updated['water'],self.case['bounds']))
        self.assertEqual(updated['water']['tileCoverage'],self.meta['tileCoverage'])
        self.assertEqual(updated['water']['queryBounds'],self.bounds)
        self.assertEqual(updated['water']['queryLayers'],[])
        self.assertEqual(updated['water']['limitations'],'Published inland water only.')
        self.assertTrue(updated['water']['completeQuery'])
        polygons=json.loads((self.output/'water.geojson').read_text())['features'][0]['geometry']['coordinates']
        self.assertEqual(len(polygons[0]),2,'clipping retains the island hole')
        with patch.object(self.verifier.urllib.request,'urlopen') as network:
            reused=self.verifier.ensure_water(updated,self.output,Path(self.tmp.name)/'cache',guard=lambda n=0:None)
        network.assert_not_called();self.assertEqual(reused,updated)

    def test_legacy_provincial_and_layer_proofs_survive_import(self):
        del self.meta['tileCoverage']
        self.meta['layers']=[{'complete':True,'count':1,'objectIds':[7]}]
        self.meta['jurisdiction']={'provider':'ab','url':self.verifier.JURISDICTIONS['ab']['url'],'complete':True,
            'spatialRel':'esriSpatialRelWithin','queryBounds':self.bounds,'count':1,'objectIds':[1]}
        updated=self.import_water()
        self.assertEqual(updated['water']['queryLayers'],self.meta['layers'])
        self.assertEqual(updated['water']['jurisdiction'],self.meta['jurisdiction'])
        self.assertTrue(self.verifier.checked_canadian_water(updated['water'],self.case['bounds']))
        self.meta['tileCoverage']={'complete':True,'plan':{}}
        with self.assertRaisesRegex(ValueError,'coverage proof'):self.import_water()

    def test_verified_empty_cbmt_import_remains_usable(self):
        self.path.write_text('{"type":"FeatureCollection","features":[]}')
        self.meta.update(sha256=water.common.sha(self.path),featureCount=0)
        for tile in self.meta['tileCoverage']['tiles']:tile.update(featureCount=0,vertexCount=0,sourceExtents={})
        updated=self.import_water()
        self.assertEqual(updated['water']['featureCount'],0)
        self.assertTrue(self.verifier.checked_canadian_water(updated['water'],self.case['bounds']))
