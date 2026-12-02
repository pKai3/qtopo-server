#!/usr/bin/env python3
"""Add checksummed water polygons to cases in an existing private review pack.

INPUTS/case-id/{water.geojson,metadata.json} supplies each updated case. Sources
must cover its full DEM extent. Old cases, selections and reviews are preserved.
No download, source simplification or elevation changes are performed here.
"""
import argparse
import copy
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import re
import shutil
import tempfile

spec = importlib.util.spec_from_file_location('terrain_review', Path(__file__).with_name('add-endpoint-review.py'))
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)


def validate_source(meta, bounds, path):
    for key in ('title', 'url', 'metadataUrl', 'licence', 'copyright', 'retrievedAt'):
        if not isinstance(meta.get(key), str) or not meta[key].strip():
            raise ValueError(f'Water source is missing {key}')
    if common.sha(path) != meta.get('sha256'):
        raise ValueError('Water source checksum mismatch')
    extent = meta.get('coverageBounds')
    if (not isinstance(extent, list) or len(extent) != 4 or any(type(v) not in (int,float) or not math.isfinite(v) for v in extent)
            or not extent[0] < extent[2] or not extent[1] < extent[3]
            or extent[0] > bounds[0] or extent[1] > bounds[1] or extent[2] < bounds[2] or extent[3] < bounds[3]):
        raise ValueError('Water source must cover the whole DEM; unknown areas cannot be treated as dry')
    collection = json.loads(path.read_text())
    if collection.get('type') != 'FeatureCollection' or not isinstance(collection.get('features'), list):
        raise ValueError('Expected a water FeatureCollection')
    if len(collection['features']) != meta.get('featureCount'):
        raise ValueError('Incomplete water source feature count')
    for feature in collection['features']:
        if feature.get('type') != 'Feature' or feature.get('geometry', {}).get('type') not in ('Polygon','MultiPolygon'):
            raise ValueError('Only polygon water barriers are supported')


def add_water(case, source, destination):
    raw = source / 'water.geojson'
    meta = json.loads((source / 'metadata.json').read_text())
    validate_source(meta, case['bounds'], raw)
    # Load the acquisition verifier only when importing its proof. The fetcher
    # also uses validate_source, so avoid a module-initialization dependency.
    if 'tileCoverage' in meta or 'jurisdiction' in meta:
        verifier_spec=importlib.util.spec_from_file_location('import_water_proof',Path(__file__).with_name('fetch-route-water.py'))
        verifier=importlib.util.module_from_spec(verifier_spec);verifier_spec.loader.exec_module(verifier)
        if not verifier.checked_canadian_water(meta,meta['coverageBounds']):
            raise ValueError('Invalid source water coverage proof')
    layers=meta.get('queryLayers',meta.get('layers'))
    if meta.get('completeQuery') is True and 'tileCoverage' not in meta:
        if (not isinstance(layers,list) or not layers or any(not isinstance(layer,dict) or layer.get('complete') is not True
                or type(layer.get('count')) is not int or layer['count']<0 or not isinstance(layer.get('objectIds'),list)
                or any(type(i) is not int or i<0 for i in layer['objectIds'])
                or len(set(layer['objectIds']))!=layer['count'] or len(layer['objectIds'])!=layer['count'] for layer in layers)):
            raise ValueError('Invalid source water query proof')
    output = destination / 'water.geojson'
    # Keep source topology and island holes, clipping only at the DEM boundary.
    with tempfile.TemporaryDirectory(prefix='review-water-') as tmp:
        normalized = Path(tmp) / 'water.gpkg'
        common.run('ogr2ogr', '-f', 'GPKG', '-nln', 'water', '-t_srs', 'EPSG:4326', normalized, raw)
        query = json.loads(common.run('ogr2ogr', '-f', 'GeoJSON', '/vsistdout/', normalized, '-dialect', 'SQLite',
            '-sql', 'SELECT COUNT(*) AS bad FROM water WHERE ST_IsValid(geom) != 1 OR ST_IsEmpty(geom) = 1'))
        if query['features'][0]['properties']['bad']:
            raise ValueError('Invalid source water topology; repair the source explicitly before routing')
        common.run('ogr2ogr', '-f', 'GeoJSON', '-nln', 'water', '-nlt', 'PROMOTE_TO_MULTI',
            '-clipsrc', *case['bounds'], '-lco', 'COORDINATE_PRECISION=15', output, normalized)
    collection = json.loads(output.read_text())
    if collection.get('type') != 'FeatureCollection':
        raise ValueError('Water preparation failed')
    water = {key: meta[key] for key in ('title','url','metadataUrl','licence','copyright','retrievedAt')}
    for key in ('completeQuery','queryBounds','tileCoverage','jurisdiction','limitations'):
        if key in meta:water[key]=copy.deepcopy(meta[key])
    if layers is not None:water['queryLayers']=copy.deepcopy(layers)
    water.update({'file': 'water.geojson', 'coverageBounds': case['bounds'], 'sourceSha256': meta['sha256'],
                  'featureCount': len(collection['features']),
                  'processing': 'Source polygons clipped to the DEM extent; island holes retained; no simplification or rasterization. All boundaries are excluded from routing.'})
    return {**case, 'water': water, 'files': {**case['files'], 'water.geojson': {'bytes': output.stat().st_size, 'sha256': common.sha(output)}}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--previous-pack', type=Path, required=True)
    parser.add_argument('--inputs', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    previous = json.loads((args.previous_pack / 'manifest.json').read_text())
    if previous.get('version') != 2 or args.output.exists():
        parser.error('Use a version 2 input and a new output directory')
    updates = {p.parent.name for p in args.inputs.glob('*/water.geojson')}
    if not updates or not updates.issubset({c['id'] for c in previous['cases']}):
        parser.error('Water inputs must name existing cases')
    compatible, case_ids, suggestions = common.migration_history(previous)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.review-water-', dir=args.output.parent) as tmp:
        staging = Path(tmp) / 'pack'
        staging.mkdir()
        cases = []
        for case in previous['cases']:
            if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,79}', case['id']):
                raise ValueError('Invalid prior case id')
            source = args.previous_pack / case['id']
            for name, proof in case['files'].items():
                if Path(name).name != name or (source / name).stat().st_size != proof['bytes'] or common.sha(source / name) != proof['sha256']:
                    raise ValueError('Prior pack checksum mismatch')
            destination = staging / case['id']
            shutil.copytree(source, destination)
            if case['id'] in updates:
                # Only this newly created copy is replaced on a source update.
                (destination / 'water.geojson').unlink(missing_ok=True)
                case = add_water(case, args.inputs / case['id'], destination)
                print(f"{case['title']}: {case['water']['featureCount']} water features", flush=True)
            cases.append(case)
        fingerprint = hashlib.sha256(json.dumps({'version': 2, 'cases': cases}, sort_keys=True).encode()).hexdigest()
        common.write_json(staging / 'manifest.json', {'version': 2, 'datasetId': fingerprint, 'cases': cases,
            'compatibleDatasetIds': compatible, 'previousCaseIds': case_ids, 'previousSuggestions': suggestions})
        staging.rename(args.output)
    print(f'Ready: {args.output}', flush=True)


if __name__ == '__main__':
    main()
