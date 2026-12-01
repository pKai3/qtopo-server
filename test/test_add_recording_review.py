"""A new recording preserves original points/gaps and existing private studies."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('recording', Path(__file__).parents[1] / 'scripts/add-recording-review.py')
recording = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recording)


class RecordingPreparation(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.gpx = self.root / 'original.gpx'
        self.gpx.write_text('''<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>
          <trkpt lon="12.3" lat="45.2"><ele>100</ele><time>2025-01-01T00:00:00Z</time></trkpt>
          <trkpt lon="12.3001" lat="45.2001"><ele>110</ele></trkpt></trkseg><trkseg>
          <trkpt lon="12.301" lat="45.201"><ele>120</ele></trkpt>
          <trkpt lon="12.3" lat="45.2"><ele>101</ele></trkpt></trkseg></trk></gpx>''')
        self.full = recording.recordings.full_recording(self.gpx)
        self.case = {'id': 'loop', 'title': 'Recorded loop', 'sourceSha256': recording.terrain_review.sha(self.gpx),
                     'bounds': [12.2,45.1,12.4,45.3], 'contourIntervalMetres': 10,
                     'suggestedSegments': [{'id': 'ascent', 'name': 'Climb', 'start': 0, 'end': 2},
                                           {'id': 'descent', 'name': 'Descent', 'start': 2, 'end': 3}]}

    def test_closed_recording_preserves_direction_original_indices_and_gaps(self):
        recording.validate_recording_case(self.case, self.full)
        self.assertEqual(self.full['points'], [[12.3,45.2,100], [12.3001,45.2001,110], [12.301,45.201,120], [12.3,45.2,101]])
        self.assertEqual([g['afterIndex'] for g in self.full['gaps']], [1,2])
        metadata = recording.recording_metadata(self.case, self.full)
        self.assertEqual(metadata['fullPointCount'], 4)
        self.assertEqual(metadata['suggestedSegments'], self.case['suggestedSegments'])
        self.assertGreater(metadata['recorded']['originalDistanceMetres'][1], 200)
        self.assertNotIn('endpoints', metadata)

    def test_bounds_and_sections_must_match_the_full_original_recording(self):
        for change in [{'sourceSha256': 'wrong'}, {'bounds': [12.30005,45.1,12.4,45.3]},
                       {'suggestedSegments': []}, {'endpoints': {}},
                       {'suggestedSegments': [{'id': 's', 'name': 's', 'start': 0, 'end': 4}]},
                       {'suggestedSegments': [{'id': 's', 'name': 's', 'start': True, 'end': 3}]},
                       {'suggestedSegments': [self.case['suggestedSegments'][0]] * 2}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                recording.validate_recording_case({**self.case, **change}, self.full)

    def test_served_assets_exclude_timestamps_and_do_not_connect_gaps(self):
        def terrain(spec, source, destination, required):
            self.assertEqual(list(required), list(enumerate(self.full['points'])))
            (destination / spec['id']).mkdir()
            return {'id': spec['id'], 'files': {}}
        with patch.object(recording.terrain_review, 'prepare_terrain', terrain):
            case = recording.prepare_recording(self.case, self.root, self.root, self.full)
        full = (self.root / 'loop/full-route.json').read_text()
        self.assertEqual(json.loads(full), self.full)
        self.assertNotIn('2025-01-01', full)
        geometry = json.loads((self.root / 'loop/recorded.geojson').read_text())['geometry']
        self.assertEqual(geometry, {'type': 'MultiLineString', 'coordinates': [self.full['points'][:2]]})
        for name, proof in case['files'].items():
            self.assertEqual(proof['sha256'], recording.terrain_review.sha(self.root / 'loop' / name))

    def test_explicit_partial_terrain_keeps_full_route_but_requires_every_selected_point(self):
        case={**self.case,'terrainScope':'selected-sections','bounds':[12.30005,45.20005,12.4,45.3],
              'suggestedSegments':[{'id':'s','name':'Off-track','start':1,'end':2}]}
        recording.validate_recording_case(case,self.full)
        self.assertEqual([i for i,_ in recording.required_recording_points(case,self.full)],[1,2])
        self.assertEqual(recording.recording_metadata(case,self.full)['fullPointCount'],4)
        with self.assertRaisesRegex(ValueError,'Planning bounds'):
            recording.validate_recording_case({**case,'suggestedSegments':self.case['suggestedSegments']},self.full)
        with self.assertRaisesRegex(ValueError,'scope'):
            recording.validate_recording_case({**case,'terrainScope':'assume-dry'},self.full)

    def test_failed_append_keeps_prior_pack_and_reviews_compatible(self):
        old = self.root / 'old'
        old.mkdir()
        manifest = {'version': 2, 'datasetId': 'old', 'cases': [{'id': 'fixed', 'kind': 'endpoints', 'files': {}}]}
        (old / 'fixed').mkdir()
        (old / 'manifest.json').write_text(json.dumps(manifest))
        before = copy.deepcopy(manifest)
        def fail(_):
            raise ValueError('Missing terrain')
        with self.assertRaisesRegex(ValueError, 'Missing terrain'):
            recording.terrain_review.append_case(old, [], self.root / 'new', 'loop', fail)
        self.assertFalse((self.root / 'new').exists())
        self.assertEqual(json.loads((old / 'manifest.json').read_text()), before)
        ids, prior_ids, _ = recording.terrain_review.migration_history(manifest)
        self.assertEqual(ids, ['old'])
        self.assertEqual(prior_ids, {'old': ['fixed']})


if __name__ == '__main__':
    unittest.main()
