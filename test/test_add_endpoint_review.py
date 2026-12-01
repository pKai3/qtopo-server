"""Coordinate-only cases validate explicit bounds and safe historical migration."""
import copy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('endpoint', Path(__file__).parents[1] / 'scripts/add-endpoint-review.py')
endpoint = importlib.util.module_from_spec(spec)
spec.loader.exec_module(endpoint)


class EndpointPreparation(unittest.TestCase):
    def setUp(self):
        self.case = {'id': 'test-region', 'title': 'Test region', 'endpoints': {'start': [12.3,45.2], 'end': [12.2,45.1]},
                     'bounds': [12.1,45,12.4,45.3], 'contourIntervalMetres': 10}

    def test_coordinate_case_keeps_supplied_precision_and_direction(self):
        before = copy.deepcopy(self.case)
        self.assertEqual(endpoint.validate_case(self.case), before)
        self.assertNotIn('recorded', self.case)
        self.assertNotIn('fullPointCount', self.case)

    def test_invalid_coordinates_and_insufficient_margin_are_rejected(self):
        for change in [{'endpoints': {'start': [12.3,90], 'end': [12.2,45.1]}},
                       {'bounds': [12.2,45,12.4,45.3]}, {'contourIntervalMetres': 0},
                       {'id': '../escape'}, {'bounds': [12.1,45,float('nan'),45.3]}]:
            case = {**self.case, **change}
            with self.subTest(change=change), self.assertRaises(ValueError):
                endpoint.validate_case(case)

    def test_history_distinguishes_added_cases_from_missing_existing_entries(self):
        a = {'id': 'a', 'recorded': {'sourceSha256': 'original-a'}}
        b = {'id': 'b', 'recorded': {'sourceSha256': 'original-b'}}
        previous = {'datasetId': 'v3', 'cases': [a,b], 'compatibleDatasetIds': ['v2','v1'],
                    'previousSuggestions': {'v2': {'a': [], 'b': []}}}
        older = {'datasetId': 'v1', 'cases': [a]}
        before = copy.deepcopy(previous)
        ids, case_ids, suggestions = endpoint.migration_history(previous, [older])
        self.assertEqual(ids, ['v3','v2','v1'])
        self.assertEqual(case_ids, {'v3':['a','b'], 'v2':['a','b'], 'v1':['a']})
        self.assertEqual(previous, before)
        with self.assertRaisesRegex(ValueError, 'compatible'):
            endpoint.migration_history(previous, [{**older, 'datasetId':'unrelated'}])
        with self.assertRaisesRegex(ValueError, 'identity'):
            endpoint.migration_history(previous, [{**older, 'cases':[{'id':'a','recorded':{'sourceSha256':'different'}}]}])


if __name__ == '__main__':
    unittest.main()
