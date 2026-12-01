"""Prevent service placeholder pixels from becoming millions of false contours."""
import array
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('endpoint_texture', Path(__file__).parents[1] / 'scripts/add-endpoint-review.py')
endpoint = importlib.util.module_from_spec(spec)
spec.loader.exec_module(endpoint)


class DemTexture(unittest.TestCase):
    def grid(self, function, width=256, height=256):
        return array.array('f', (function(x, y) for y in range(height) for x in range(width)))

    def test_rejects_actual_service_extrema_checkerboard(self):
        low, high = 8.454944610595703, 1370.666259765625
        values = self.grid(lambda x, y: (low, high)[(x//32+y//32) % 2])
        with self.assertRaisesRegex(ValueError, 'checkerboard.*re-export'):
            endpoint.validate_dem_texture(values, 256, 256, source_statistics=[low, high, 252, 212])

    def test_rejects_reprojected_plateaus_and_unknown_source_extremes(self):
        def elevation(x, y):
            high = (x//32+y//32) % 2
            return 500 if x % 32 == 0 or y % 32 == 0 else (10, 1370)[high]
        with self.assertRaisesRegex(ValueError, 'checkerboard'):
            endpoint.validate_dem_texture(self.grid(elevation), 256, 256)

    def test_sampling_does_not_alias_single_pixel_checkerboard_to_a_flat(self):
        values = self.grid(lambda x, y: (10, 1370)[(x+y) % 2])
        with self.assertRaisesRegex(ValueError, 'checkerboard'):
            endpoint.validate_dem_texture(values, 256, 256)

    def test_retains_flat_sloping_cliff_and_nodata_terrain(self):
        surfaces = [lambda x, y: 550,
                    lambda x, y: 100+x*4+y*.2,
                    lambda x, y: 10 if x < 128 else 1370,
                    lambda x, y: -9999 if x < 128 else 100+y*2,
                    lambda x, y: 10 if x < 96 else -9999 if x < 160 else 1370,
                    lambda x, y: -9999 if x % 64 >= 32 else (10 if x % 128 < 64 else 1370),
                    lambda x, y: -9999 if x % 96 >= 64 else 10 if x % 96 < 32 else 1370]
        for surface in surfaces:
            with self.subTest(surface=surface):
                endpoint.validate_dem_texture(self.grid(surface), 256, 256)

    def test_handles_tiny_or_empty_coverage_without_inventing_a_pattern(self):
        endpoint.validate_dem_texture(array.array('f', [-9999]*4), 2, 2)
        endpoint.validate_dem_texture(array.array('f', [10, 1370]*2), 2, 2)
        with self.assertRaisesRegex(ValueError, 'dimensions'):
            endpoint.validate_dem_texture([], 2, 2)


if __name__ == '__main__':
    unittest.main()
