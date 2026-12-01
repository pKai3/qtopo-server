"""Water coverage and provenance must be explicit before applying barriers."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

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
