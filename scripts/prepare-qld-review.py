#!/usr/bin/env python3
"""Build a private, offline review pack from the retained QLD 1 m DEM crops.

Requires GDAL command-line tools; uses only the Python standard library.
Never downloads data, changes the input files, or overwrites an existing pack.
"""
import argparse
import array
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

MAX_CELLS = json.loads((Path(__file__).resolve().parents[1] / 'tools/route-review/limits.json').read_text())['maxCells']

CASES = [
    ("lizard-point", "Lizard Point via Mt Bell"),
    ("middle-ridge", "Middle Ridge Traverse"),
    ("barney-gwayala", "Barney–Gwayala"),
]
FORMAT_VERSION = 2
ORIGINAL_FILES = {
    "lizard-point": "UQMC_Lizard_Point_via_Mt_Bell.gpx",
    "middle-ridge": "UQMC_Middle_Ridge_Traverse.gpx",
    "barney-gwayala": "Hectic_Bushbash_Barney_Gwayala.gpx",
}


def run(*args):
    result = subprocess.run(list(map(str, args)), check=True, capture_output=True, text=True)
    return result.stdout


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n")


def check_source(meta, info, tif):
    source, crop = meta["source"], meta["crop"]
    if source["id"] != "qld" or source["survey"]["native_spacing_metres"] != 1:
        raise ValueError("Only explicitly identified Queensland 1 m LiDAR is supported")
    if sha(tif) != crop["sha256"]:
        raise ValueError(f"DEM checksum mismatch: {tif}")
    requests = meta["request"].get("tile_export_parameters") or [meta["request"]["export_parameters"]]
    for params in requests:
        mosaic = json.loads(params["mosaicRule"])
        if (mosaic.get("mosaicMethod") != "esriMosaicLockRaster"
            or mosaic.get("lockRasterIds") != [source["survey"]["raster_id"]]
            or json.loads(params["renderingRule"]).get("rasterFunction") != "None"
            or params["interpolation"] != "RSP_NearestNeighbor"
            or params["imageSR"] != 3857):
            raise ValueError("Expected a numeric, survey-locked, nearest-neighbour EPSG:3857 export")
    gt = info["geoTransform"]
    crs = info["coordinateSystem"]["wkt"]
    if ('ID["EPSG",3857]' not in crs or gt[2] != 0 or gt[4] != 0 or gt[1] <= 0 or gt[5] >= 0):
        raise ValueError("Expected an unrotated EPSG:3857 grid")
    if info["size"] != crop["size"] or len(info["bands"]) != 1:
        raise ValueError("Raster dimensions/bands do not match provenance")
    if not all(math.isclose(a, b, rel_tol=1e-10, abs_tol=1e-7) for a, b in zip(gt, crop["geotransform"])):
        raise ValueError("Raster transform does not match provenance")
    raster_info = source["service_raster_info"]
    if not (math.isclose(gt[1], raster_info["pixelSizeX"], abs_tol=1e-7)
            and math.isclose(-gt[5], abs(raster_info["pixelSizeY"]), abs_tol=1e-7)):
        raise ValueError("Export is not at the selected service raster's native spacing")
    band = info["bands"][0]
    if band["type"] != "Float32" or band.get("noDataValue") != crop["nodata"]:
        raise ValueError("Expected Float32 elevation and the recorded nodata value")


def read_track(path):
    root = ET.parse(path).getroot()
    segments = root.findall(".//{*}trkseg")
    if len(segments) != 1:
        raise ValueError("Review examples must have one continuous recorded segment")
    points = [[float(p.attrib["lon"]), float(p.attrib["lat"])] for p in segments[0].findall("{*}trkpt")]
    if len(points) < 2 or any(not (-180 <= x <= 180 and -85 < y < 85) for x, y in points):
        raise ValueError("Invalid GPX coordinates")
    return points


def full_recording(path):
    points, gaps = [], []
    for segment in ET.parse(path).getroot().findall(".//{*}trkseg"):
        nodes = segment.findall("{*}trkpt")
        for index, node in enumerate(nodes):
            point = [float(node.attrib["lon"]), float(node.attrib["lat"])]
            elevation = float(node.findtext("{*}ele", "nan"))
            if math.isfinite(elevation):
                point.append(elevation)
            if not (-180 <= point[0] <= 180 and -85 < point[1] < 85):
                raise ValueError("Invalid full-route coordinate")
            if points:
                a, b = points[-1], point
                h = math.sin(math.radians(b[1]-a[1])/2)**2 + math.cos(math.radians(a[1]))*math.cos(math.radians(b[1]))*math.sin(math.radians(b[0]-a[0])/2)**2
                distance = 2*6371008.8*math.asin(min(1, math.sqrt(h)))
                if distance > 50 or index == 0:
                    gaps.append({"afterIndex": len(points)-1, "distanceMetres": distance,
                                 "reason": "GPX segment boundary" if index == 0 else "More than 50 m between recorded points"})
            points.append(point)
    if len(points) < 2 or len(points) > 200000:
        raise ValueError("Expected a full recording of 2–200,000 points")
    return {"points": points, "gaps": gaps}


def prepare_case(root, originals, dest, case_id, title, suggestions):
    terrain = root / f"{case_id}-terrain"
    tif = terrain / "elevation.tif"
    meta = json.loads((terrain / "metadata.json").read_text())
    info = json.loads(run("gdalinfo", "-json", tif))
    check_source(meta, info, tif)
    crop, source = meta["crop"], meta["source"]
    width, height = crop["size"]
    if width * height > MAX_CELLS:
        raise ValueError(f'Review crops are limited to {MAX_CELLS/1e6:g} million cells')
    bounds = crop["bounds_epsg4326"]
    # Derive the displayed extent from the actual affine, not a requested bbox.
    x, dx, _, y, _, dy = info["geoTransform"]
    inverse = lambda mx, my: [math.degrees(mx / 6378137), math.degrees(math.atan(math.sinh(my / 6378137)))]
    west, south = inverse(x, y + dy * height)
    east, north = inverse(x + dx * width, y)
    if max(abs(a-b) for a, b in zip(bounds, [west, south, east, north])) > 1e-7:
        raise ValueError("Raster bounds do not match provenance")
    track_file = root / "trimmed" / f"{case_id}-example.gpx"
    track_meta = json.loads(track_file.with_suffix(".json").read_text())
    points = read_track(track_file)
    if len(points) != track_meta["point_count"] or any(not (west <= a <= east and south <= b <= north) for a, b in points):
        raise ValueError("Recorded route does not fit the verified raster")
    original_file = originals / ORIGINAL_FILES[case_id]
    if sha(original_file) != track_meta["source_sha256"]:
        raise ValueError("Full GPX does not match the original used for this trim")
    full = full_recording(original_file)
    start, end = track_meta["source_start_point_index"], track_meta["source_end_point_index_inclusive"]
    if [p[:2] for p in full["points"][start:end+1]] != points:
        raise ValueError("Trim indices no longer match the preserved full recording")
    selections = suggestions.get(case_id, [{"id": "initial", "name": "Suggested bushbash section", "start": start, "end": end}])
    ids = set()
    for selection in selections:
        if (not isinstance(selection["start"], int) or not isinstance(selection["end"], int)
                or not 0 <= selection["start"] < selection["end"] < len(full["points"])
                or not selection["id"] or selection["id"] in ids):
            raise ValueError("Invalid suggested section")
        ids.add(selection["id"])
    case_dir = dest / case_id
    case_dir.mkdir()
    print(f"{title}: verifying {width} × {height} cells; preparing contours and relief…", flush=True)
    with tempfile.TemporaryDirectory(prefix="qtopo-review-") as tmp:
        tmp = Path(tmp)
        raw = tmp / "elevation.bin"
        run("gdal_translate", "-q", "-of", "ENVI", "-ot", "Float32", tif, raw)
        header = dict(line.split("=", 1) for line in raw.with_suffix(".hdr").read_text().splitlines() if "=" in line)
        header = {key.strip(): value.strip() for key, value in header.items()}
        if int(header["header offset"]) != 0 or int(header["data type"]) != 4 or int(header["bands"]) != 1:
            raise ValueError("Unexpected raw elevation encoding")
        values = array.array("f")
        values.frombytes(raw.read_bytes())
        if (sys.byteorder == "little") != (int(header["byte order"]) == 0):
            values.byteswap()
        if len(values) != width * height or any(not math.isfinite(v) or v == crop["nodata"] for v in values):
            raise ValueError("This review pack requires complete, finite 1 m coverage; no coarse fallback")
        if sys.byteorder != "little":
            values.byteswap()
        (case_dir / "elevation.f32").write_bytes(values.tobytes())
        run("gdal_contour", "-q", "-i", "1", "-a", "elevation", tif, tmp / "contours.gpkg")
        run("ogr2ogr", "-f", "GeoJSON", "-t_srs", "EPSG:4326", "-lco", "COORDINATE_PRECISION=7",
            tmp / "contours.geojson", tmp / "contours.gpkg")
        # Keep fine lines at useful viewing scales; every 1 m line is retained
        # from z15. Avoid parsing a whole multi-million-cell contour file in JS.
        with (tmp / "contours.ndjson").open("w") as stream:
            for contour in json.loads((tmp / "contours.geojson").read_text())["features"]:
                elevation = contour["properties"]["elevation"]
                contour["properties"] = {"elevation": elevation}
                contour["tippecanoe"] = {"minzoom": 12 if elevation % 50 == 0 else 14 if elevation % 10 == 0 else 15}
                stream.write(json.dumps(contour, separators=(",", ":")) + "\n")
        env = dict(os.environ, TIPPECANOE_MAX_THREADS="8")
        subprocess.run(["tippecanoe", "-q", "-o", str(case_dir / "contours.mbtiles"), "-l", "contours", "-Z", "12", "-z", "18",
                        "--no-feature-limit", "--no-tile-size-limit", "--simplify-only-low-zooms", str(tmp / "contours.ndjson")],
                       env=env, check=True, capture_output=True)
        # Compensate for local Web Mercator horizontal scale for display relief.
        # Elevation values and contours themselves are never exaggerated/smoothed.
        zfactor = 1 / math.cos(math.radians((south + north) / 2))
        run("gdaldem", "hillshade", tif, tmp / "shade.tif", "-q", "-compute_edges", "-multidirectional", "-s", "1", "-z", zfactor)
        run("gdal_translate", "-q", "-of", "PNG", "-ot", "Byte", "-scale", "0", "255", "125", "255",
            tmp / "shade.tif", case_dir / "hillshade.png")
        for aux in case_dir.glob("*.aux.xml"):
            aux.unlink()
    write_json(case_dir / "recorded.geojson", {"type": "Feature", "properties": {"name": title},
        "geometry": {"type": "LineString", "coordinates": points}})
    write_json(case_dir / "full-route.json", full)
    files = {name: {"bytes": (case_dir / name).stat().st_size, "sha256": sha(case_dir / name)}
             for name in ["elevation.f32", "contours.mbtiles", "hillshade.png", "recorded.geojson", "full-route.json"]}
    return {
        "id": case_id, "title": title, "bounds": [west, south, east, north],
        "fullPointCount": len(full["points"]), "suggestedSegments": selections,
        "fullBounds": [min(p[0] for p in full["points"]), min(p[1] for p in full["points"]),
                       max(p[0] for p in full["points"]), max(p[1] for p in full["points"])],
        "grid": {"width": width, "height": height, "transform": crop["geotransform"],
                 "crs": "EPSG:3857", "nodata": crop["nodata"], "encoding": "float32-le"},
        "elevationRange": [crop["minimum"], crop["maximum"]],
        "source": {"title": source["survey"]["title"], "rasterId": source["survey"]["raster_id"],
                   "nativeSpacingMetres": 1, "url": source["url"], "metadataUrl": source["survey"]["metadata_url"],
                   "copyright": source["copyright"], "licence": source["licence"],
                   "licenceMetadataUrl": source["licence_metadata_url"], "demSha256": crop["sha256"],
                   "processing": meta["processing"]},
        "recorded": {"sourceSha256": track_meta["source_sha256"], "trimmedSha256": sha(track_file),
                     "startIndex": track_meta["source_start_point_index"], "endIndex": track_meta["source_end_point_index_inclusive"],
                     "originalDistanceMetres": [track_meta["source_distance_start_m"], track_meta["source_distance_end_m"]],
                     "selectionNote": track_meta["confidence"], "pointCount": len(points)},
        "files": files,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True, help="Retained dem-examples folder")
    parser.add_argument("--output", type=Path, required=True, help="New private output directory (must not exist)")
    parser.add_argument("--originals", type=Path, help="Preserved full GPXs (default: SOURCE/originals)")
    parser.add_argument("--selections", type=Path, help="Optional JSON of suggested index ranges, keyed by case ID")
    parser.add_argument("--previous-pack", type=Path, help="Carry forward reviews for the same original recordings from this prior pack")
    args = parser.parse_args()
    output = args.output.resolve()
    if output.exists():
        parser.error("Output already exists; choose a new directory to preserve the existing review pack")
    for tool in ["gdalinfo", "gdal_translate", "gdal_contour", "ogr2ogr", "gdaldem", "tippecanoe"]:
        if not shutil.which(tool):
            parser.error(f"Missing GDAL tool: {tool}")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".qld-review-", dir=output.parent) as tmp:
        staging = Path(tmp) / "pack"
        staging.mkdir()
        originals = (args.originals or args.source / "originals").resolve()
        suggestions = json.loads(args.selections.read_text()) if args.selections else {}
        cases = [prepare_case(args.source.resolve(), originals, staging, case_id, title, suggestions) for case_id, title in CASES]
        fingerprint = hashlib.sha256(json.dumps({"version": FORMAT_VERSION, "cases": cases}, sort_keys=True).encode()).hexdigest()
        compatible = []
        previous_suggestions = {}
        if args.previous_pack:
            previous = json.loads((args.previous_pack / "manifest.json").read_text())
            for case in cases:
                prior = next(c for c in previous["cases"] if c["id"] == case["id"])
                if prior["recorded"]["sourceSha256"] != case["recorded"]["sourceSha256"]:
                    raise ValueError("Cannot migrate reviews from different original GPXs")
                # Retained alternatives must still be within available terrain.
                w, s, e, n = case["bounds"]
                a, b, c, d = prior["bounds"]
                if w > a + 1e-8 or s > b + 1e-8 or e < c - 1e-8 or n < d - 1e-8:
                    raise ValueError("New terrain must include the previous terrain extent for review migration")
            compatible = [previous["datasetId"], *previous.get("compatibleDatasetIds", [])]
            previous_suggestions = dict(previous.get("previousSuggestions", {}))
            previous_suggestions[previous["datasetId"]] = {case["id"]: case.get("suggestedSegments", []) for case in previous["cases"]}
        write_json(staging / "manifest.json", {"version": FORMAT_VERSION, "datasetId": fingerprint, "cases": cases,
            "compatibleDatasetIds": compatible, "previousSuggestions": previous_suggestions})
        staging.rename(output)
    print(f"Ready: {output} ({sum(p.stat().st_size for p in output.rglob('*') if p.is_file()) / 1024**2:.1f} MiB)")


if __name__ == "__main__":
    main()
