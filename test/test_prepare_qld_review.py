"""Provenance validation without network access, GDAL or private fixtures."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("prepare", Path(__file__).parents[1] / "scripts/prepare-qld-review.py")
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


class SourceValidation(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.tif = Path(self.tmp.name) / "elevation.tif"
        self.tif.write_bytes(b"fixture: raster contents already read by gdalinfo")
        self.meta = {
            "source": {"id": "qld", "survey": {"native_spacing_metres": 1, "raster_id": 503},
                       "service_raster_info": {"pixelSizeX": 1.14, "pixelSizeY": 1.14}},
            "crop": {"sha256": prepare.sha(self.tif), "size": [10, 20], "geotransform": [100, 1.14, 0, 200, 0, -1.14], "nodata": -9999},
            "request": {"export_parameters": {"mosaicRule": json.dumps({"mosaicMethod": "esriMosaicLockRaster", "lockRasterIds": [503]}),
                "renderingRule": json.dumps({"rasterFunction": "None"}), "interpolation": "RSP_NearestNeighbor", "imageSR": 3857}},
        }
        self.info = {"geoTransform": self.meta["crop"]["geotransform"].copy(), "size": [10, 20],
                     "coordinateSystem": {"wkt": 'PROJCRS["test",ID["EPSG",3857]]'},
                     "bands": [{"type": "Float32", "noDataValue": -9999}]}

    def test_known_numeric_native_export_passes(self):
        prepare.check_source(self.meta, self.info, self.tif)

    def test_modified_bytes_fail_before_preparation(self):
        self.tif.write_bytes(b"different")
        with self.assertRaisesRegex(ValueError, "checksum"):
            prepare.check_source(self.meta, self.info, self.tif)

    def test_coarse_source_and_downsampled_export_are_rejected(self):
        self.meta["source"]["survey"]["native_spacing_metres"] = 5
        with self.assertRaisesRegex(ValueError, "1 m"):
            prepare.check_source(self.meta, self.info, self.tif)
        self.meta["source"]["survey"]["native_spacing_metres"] = 1
        self.meta["crop"]["geotransform"][1] = self.info["geoTransform"][1] = 5.7
        with self.assertRaisesRegex(ValueError, "native spacing"):
            prepare.check_source(self.meta, self.info, self.tif)

    def test_other_raster_or_display_rendering_rejected(self):
        original = copy.deepcopy(self.meta)
        for key, value in [("mosaicRule", '{"mosaicMethod":"esriMosaicLockRaster","lockRasterIds":[999]}'),
                           ("renderingRule", '{"rasterFunction":"Hillshade"}'), ("interpolation", "RSP_BilinearInterpolation")]:
            with self.subTest(key=key):
                self.meta = copy.deepcopy(original)
                self.meta["request"]["export_parameters"][key] = value
                with self.assertRaisesRegex(ValueError, "survey-locked"):
                    prepare.check_source(self.meta, self.info, self.tif)

    def test_gpx_segment_boundaries_are_not_joined(self):
        gpx = Path(self.tmp.name) / "track.gpx"
        gpx.write_text('<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lon="152" lat="-28"/><trkpt lon="152.001" lat="-28.002"/></trkseg></trk></gpx>')
        self.assertEqual(prepare.read_track(gpx), [[152, -28], [152.001, -28.002]])
        gpx.write_text('<gpx><trk><trkseg/><trkseg/></trk></gpx>')
        with self.assertRaisesRegex(ValueError, "one continuous"):
            prepare.read_track(gpx)


if __name__ == "__main__":
    unittest.main()
