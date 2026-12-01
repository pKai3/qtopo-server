#!/usr/bin/env python3
"""Offline checks for survey selection, bounded transfers and terrain exports."""
import copy
import hashlib
import io
import json
import math
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import urllib.parse

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import dem_arcgis as dem


class Response(io.BytesIO):
    status = 200

    def __init__(self, data, length='auto', **headers):
        super().__init__(data)
        self.headers = headers
        if length is not None:
            self.headers['Content-Length'] = str(len(data) if length == 'auto' else length)

    def geturl(self):
        return 'https://example.test/terrain'


SERVICE = {'pixelType': 'F32', 'bandCount': 1, 'pixelSizeX': 5, 'pixelSizeY': 5,
           'extent': {'xmin': 0, 'ymin': 0, 'xmax': 2000, 'ymax': 2000,
                      'spatialReference': {'wkid': 3857}},
           'maxImageWidth': 4096, 'maxImageHeight': 2048,
           'serviceDescription': 'Test elevation service', 'copyrightText': 'Test custodian'}
RASTER_INFO = {**SERVICE, 'pixelSizeX': 1.13, 'pixelSizeY': 1.13,
               'origin': {'x': 0, 'y': 2000}}
ATTRIBUTES = {'objectid': 503, 'category': 1, 'title': 'Scenic Rim 2023 LGA', 'year': 2023,
              'product_type': 8, 'res_type': 1, 'res_value': 1,
              'metalink': 'https://example.test/survey'}
BBOX = dem._geographic([100.2, 200.2, 108.2, 208.2])


class LimitsTests(unittest.TestCase):
    def test_progress_streams_actual_bytes_before_the_response_finishes(self):
        seen=[]
        class Metered(dem._HTTPBudget):
            def on_progress(self,record):seen.append((self.downloaded,record.get('content_length')))
        body=b'x'*150000
        with patch.object(dem.urllib.request,'urlopen',return_value=Response(body)):
            budget=Metered(len(body));self.assertEqual(budget.get('https://example.test',{}),body)
        self.assertEqual(seen[-1],(len(body),len(body)))
        self.assertTrue(any(0<n<len(body) for n,_ in seen))

    def test_declared_oversize_refused_without_reading(self):
        budget = dem._HTTPBudget(5)
        with patch.object(dem.urllib.request, 'urlopen', return_value=Response(b'123456')):
            with self.assertRaisesRegex(dem.ArcGISError, 'exceeds'):
                budget.get('https://example.test', {})
        self.assertEqual(budget.downloaded, 0)

    def test_chunked_response_cannot_exceed_budget(self):
        budget = dem._HTTPBudget(5)
        with patch.object(dem.urllib.request, 'urlopen', return_value=Response(b'123456789', length=None)):
            with self.assertRaisesRegex(dem.ArcGISError, 'possibly truncated'):
                budget.get('https://example.test', {})
        self.assertEqual(budget.downloaded, 5)
        self.assertFalse(budget.requests[0]['complete'])

    def test_short_body_rejected(self):
        budget = dem._HTTPBudget(10)
        with patch.object(dem.urllib.request, 'urlopen', return_value=Response(b'123', length=8)):
            with self.assertRaisesRegex(dem.ArcGISError, 'declared length'):
                budget.get('https://example.test', {})
        self.assertEqual(budget.downloaded, 3)

    def test_metadata_consumes_shared_budget(self):
        budget = dem._HTTPBudget(5)
        with patch.object(dem.urllib.request, 'urlopen', side_effect=[Response(b'{}'), Response(b'1234')]):
            self.assertEqual(budget.json('https://example.test', {}), {})
            with self.assertRaisesRegex(dem.ArcGISError, 'exceeds'):
                budget.get('https://example.test', {})
        self.assertEqual(budget.downloaded, 2)

    def test_http_success_with_arcgis_error_is_failure(self):
        with patch.object(dem.urllib.request, 'urlopen', return_value=Response(b'{"error":{"message":"Unavailable"}}')):
            with self.assertRaisesRegex(dem.ArcGISError, 'Unavailable'):
                dem._HTTPBudget(1000).json('https://example.test', {})

    def test_bad_inputs_fail_before_network(self):
        with patch.object(dem.urllib.request, 'urlopen') as network:
            for bounds in ([1, 2, 3], [2, 1, 1, 2], [1, 2, math.inf, 3], [1, 86, 2, 87]):
                with self.subTest(bounds=bounds), self.assertRaises(dem.ArcGISError):
                    dem.list_qld_surveys(bounds)
            for source, raster_id in [('qld', None), ('qld', True), ('nsw-5m', 503), ('missing', None)]:
                with self.subTest(source=source), self.assertRaises(dem.ArcGISError):
                    dem.fetch_arcgis_region(source, BBOX, '/unused', raster_id=raster_id)
            network.assert_not_called()

    def test_grid_limit_does_not_reduce_resolution(self):
        service = {**SERVICE, 'maxImageHeight': 1}
        with self.assertRaisesRegex(dem.ArcGISError, 'resolution will not be reduced'):
            dem._grid_plan(BBOX, RASTER_INFO, service, 100000)
        with self.assertRaisesRegex(dem.ArcGISError, 'pixel budget'):
            dem._grid_plan(BBOX, RASTER_INFO, SERVICE, 1)

    def test_surface_and_fake_spacing_rejected(self):
        for change in ({'product_type': 9}, {'title': 'Canopy height DEM'}, {'res_type': 2},
                       {'res_value': float('nan')}, {'res_value': 0}, {'res_value': True}, {'category': 2}):
            with self.subTest(change=change), self.assertRaises(dem.ArcGISError):
                dem._candidate({**ATTRIBUTES, **change})

    def test_discovery_refuses_missing_ids_and_strips_geometry(self):
        with patch.object(dem._HTTPBudget, 'json', side_effect=[{'objectIds': [503, 502]},
                         {'features': [{'attributes': ATTRIBUTES}]}]):
            with self.assertRaisesRegex(dem.ArcGISError, 'truncated'):
                dem.list_qld_surveys(BBOX)
        with patch.object(dem._HTTPBudget, 'json', side_effect=[{'objectIds': [503]},
                         {'features': [{'attributes': ATTRIBUTES, 'geometry': {'rings': []}}]}]):
            surveys = dem.list_qld_surveys(BBOX)
        self.assertEqual(surveys[0]['native_spacing_metres'], 1)
        self.assertNotIn('geometry', surveys[0])


@unittest.skipUnless(shutil.which('gdalinfo') and shutil.which('gdal_translate'), 'GDAL is required for offline TIFF fixtures')
class ExportTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        self.output = self.directory / 'result'
        self.service = copy.deepcopy(SERVICE)
        self.attributes = copy.deepcopy(ATTRIBUTES)
        self.info = copy.deepcopy(RASTER_INFO)
        self.requests = []

    def fixture(self, source='qld', bad_size=False, invalid=False, nan=False):
        plan = dem._grid_plan(BBOX, self.info if source == 'qld' else self.service, self.service, 10000)
        width, height = plan['size']
        if bad_size:
            width += 1
        values = [-9999 if invalid or i == 0 else 300 + i / 4 for i in range(width * height)]
        if nan:
            values[-1] = float('nan')
        raw = self.directory / 'fixture.bin'
        raw.write_bytes(struct.pack('<' + 'f' * len(values), *values))
        raw.with_suffix('.hdr').write_text(f'ENVI\nsamples = {width}\nlines = {height}\nbands = 1\ndata type = 4\ninterleave = bsq\nbyte order = 0\ndata ignore value = -9999\n')
        left, bottom, right, top = plan['bounds']
        tif = self.directory / 'fixture.tif'
        subprocess.run(['gdal_translate', '-q', '-of', 'GTiff', '-a_srs', 'EPSG:3857', '-a_ullr',
                        *map(str, (left, top, right, bottom)), str(raw), str(tif)], check=True, capture_output=True)
        self.raster = tif.read_bytes()

    def serve(self, request, **_kwargs):
        parsed = urllib.parse.urlparse(request.full_url)
        query = urllib.parse.parse_qs(parsed.query)
        self.requests.append((parsed.path, query))
        if parsed.path.endswith('/exportImage'):
            return Response(self.raster)
        if parsed.path.endswith('/query'):
            result = {'features': [{'attributes': self.attributes}]}
        elif parsed.path.endswith('/503/info'):
            result = self.info
        else:
            result = self.service
        return Response(json.dumps(result).encode())

    def run_fetch(self, source='qld', **kwargs):
        with patch.object(dem.urllib.request, 'urlopen', side_effect=self.serve):
            return dem.fetch_arcgis_region(source, BBOX, self.output,
                                           raster_id=503 if source == 'qld' else None, **kwargs)

    def assert_unpublished(self):
        self.assertFalse(self.output.exists())
        self.assertEqual(list(self.directory.glob('.dem-arcgis-*')), [])

    def test_real_tiff_preserves_provenance_and_exact_validity(self):
        self.fixture()
        metadata = self.run_fetch()
        self.assertEqual(sorted(p.name for p in self.output.iterdir()), ['elevation.tif', 'metadata.json'])
        self.assertEqual(metadata['source']['native_spacing_metres'], 1)
        for spacing in metadata['crop']['pixel_spacing_source_crs_units']:
            self.assertAlmostEqual(spacing, 1.13)
        self.assertEqual(metadata['crop']['nodata_pixels'], 1)
        self.assertEqual(metadata['crop']['valid_pixels'], metadata['crop']['pixels'] - 1)
        self.assertEqual(metadata['crop']['sha256'], hashlib.sha256(self.raster).hexdigest())
        self.assertEqual(metadata['crop']['file_bytes'], len(self.raster))
        self.assertEqual(metadata['download']['body_bytes'], sum(r['body_bytes'] for r in metadata['download']['requests']))
        self.assertEqual(json.loads((self.output / 'metadata.json').read_text()), metadata)
        export = next(q for p, q in self.requests if p.endswith('/exportImage'))
        self.assertEqual(json.loads(export['mosaicRule'][0])['lockRasterIds'], [503])
        self.assertEqual(json.loads(export['renderingRule'][0]), {'rasterFunction': 'None'})
        self.assertEqual(export['pixelType'], ['F32'])
        self.assertEqual(export['interpolation'], ['RSP_NearestNeighbor'])

    def test_nsw_is_explicitly_the_stereo_five_metre_product(self):
        self.fixture(source='nsw-5m')
        metadata = self.run_fetch(source='nsw-5m')
        self.assertIn('stereo imagery', metadata['source']['native_spacing_note'])
        self.assertEqual(metadata['crop']['pixel_spacing_source_crs_units'], [5, 5])
        self.assertTrue(all('mosaicRule' not in q for _, q in self.requests))

    def test_resized_raster_is_not_published(self):
        self.fixture(bad_size=True)
        with self.assertRaisesRegex(dem.ArcGISError, 'dimensions'):
            self.run_fetch()
        self.assert_unpublished()

    def test_empty_or_nonfinite_region_is_not_published(self):
        for options, message in [({'invalid': True}, 'no valid'), ({'nan': True}, 'non-finite')]:
            self.fixture(**options)
            with self.subTest(options=options), self.assertRaisesRegex(dem.ArcGISError, message):
                self.run_fetch()
            self.assert_unpublished()

    def test_catalogue_cannot_substitute_another_survey(self):
        self.attributes['objectid'] = 502
        with self.assertRaisesRegex(dem.ArcGISError, 'different survey'):
            self.run_fetch()
        self.assertTrue(all(not p.endswith('/exportImage') for p, _ in self.requests))
        self.assert_unpublished()

    def test_nonempty_destination_is_untouched_without_network(self):
        self.output.mkdir()
        existing = self.output / 'existing.txt'
        existing.write_text('Keep me')
        with patch.object(dem.urllib.request, 'urlopen') as network:
            with self.assertRaisesRegex(dem.ArcGISError, 'not be overwritten'):
                dem.fetch_arcgis_region('qld', BBOX, self.output, raster_id=503)
            network.assert_not_called()
        self.assertEqual(existing.read_text(), 'Keep me')

    def test_provider_json_instead_of_tiff_is_not_published(self):
        self.raster = b'{"error":{"message":"Unavailable"}}'
        with self.assertRaisesRegex(dem.ArcGISError, 'not a TIFF'):
            self.run_fetch()
        self.assert_unpublished()


if __name__ == '__main__':
    unittest.main()
