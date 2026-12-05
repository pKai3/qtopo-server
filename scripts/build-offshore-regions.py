#!/usr/bin/env python3
"""Build native QTopo / rough NSW offshore coverage with exact inland borders.

Requires GDAL's ogr2ogr with SQLite/GEOS. No Python GIS package or runtime
network access. Input sources and checksums are retained beside the result.
"""
import argparse
import csv
import hashlib
import io
import json
import pathlib
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
SOURCE_BOUNDS = {'qld': [137.8, -29.2, 162.7, -9], 'nsw': [140.99, -37.6, 159.3, -28.15]}
COAST_SEAM_METRES = 2400
# Exact ABS shared-border coastal endpoint at Point Danger, already present in
# nsw-coverage.geojson. Offshore ownership follows its latitude; it is not a
# continuation of the NSW coastline south of the border.
COAST_JUNCTION = [153.552171, -28.164408]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fill_coast_seams(geometry, projected, temporary):
    """Fill enclosed quantization seams, never change the native exterior."""
    polygons = [geometry['coordinates']] if geometry['type'] == 'Polygon' else geometry['coordinates']
    features = []
    for rings in polygons:
        for ring in rings[1:]:
            features.append({'type': 'Feature', 'properties': {'seam_id': len(features)},
                             'geometry': {'type': 'Polygon', 'coordinates': [ring]}})
    if not features:
        return geometry, 0
    holes = temporary / 'holes.geojson'
    holes.write_text(json.dumps({'type': 'FeatureCollection', 'features': features}))
    subprocess.run(['ogr2ogr', '-update', str(projected), str(holes), '-nln', 'seam_holes',
                    '-t_srs', 'EPSG:3577', '-dim', 'XY'], check=True)
    sql = f"""WITH coast AS (SELECT ST_Buffer(ST_Union(geom),{COAST_SEAM_METRES}) geom
      FROM regions WHERE region='qld')
      SELECT seam_id FROM seam_holes,coast WHERE ST_CoveredBy(seam_holes.geom,coast.geom)"""
    result = subprocess.run(['ogr2ogr', '-f', 'CSV', '/vsistdout/', str(projected),
                             '-dialect', 'SQLite', '-sql', sql], check=True, capture_output=True, text=True)
    filled = {int(row['seam_id']) for row in csv.DictReader(io.StringIO(result.stdout))}
    index, cleaned = 0, []
    for rings in polygons:
        kept = [rings[0]]
        for ring in rings[1:]:
            if index not in filled:
                kept.append(ring)
            index += 1
        cleaned.append(kept)
    return {'type': 'MultiPolygon', 'coordinates': cleaned}, len(filled)


def build(land_path, exclusion_path, seas_path, output):
    land = json.loads(land_path.read_text())
    excluded = json.loads(exclusion_path.read_text())
    seas = json.loads(seas_path.read_text())
    features = []
    for feature in land['features']:
        region = feature['properties']['region']
        if region not in ('qld', 'nsw'):
            raise ValueError('Original land must contain only qld/nsw ownership')
        features.append({'type': 'Feature', 'properties': {'region': region}, 'geometry': feature['geometry']})
    for feature in excluded['features']:
        kind = feature.get('properties', {}).get('qtopoExclude')
        if kind not in ('state', 'foreign'):
            raise ValueError('Exclusions must identify state or foreign land')
        features.append({'type': 'Feature', 'properties': {'region': kind}, 'geometry': feature['geometry']})
    for feature in seas['features']:
        features.append({'type': 'Feature', 'properties': {'region': 'native-seas'}, 'geometry': feature['geometry']})
    # Extend the established shared border into the sea. The generous outer
    # edges only choose sides; the buffered state envelope limits actual reach.
    seam_path = ROOT / 'assets/nsw-coverage.geojson'
    seam = json.loads(seam_path.read_text())['features'][0]['geometry']['coordinates'][0]
    coast_index = seam.index(COAST_JUNCTION)
    seam = seam[:coast_index + 1] + [[180, COAST_JUNCTION[1]], [180, -60], [100, -60], [100, -29], seam[0]]
    features.append({'type': 'Feature', 'properties': {'region': 'seam'},
                     'geometry': {'type': 'Polygon', 'coordinates': [seam]}})
    with tempfile.TemporaryDirectory(prefix='qtopo-offshore-') as temporary:
        temporary = pathlib.Path(temporary)
        source, projected, result = temporary / 'input.geojson', temporary / 'projected.gpkg', temporary / 'result.geojson'
        source.write_text(json.dumps({'type': 'FeatureCollection', 'features': features}))
        subprocess.run(['ogr2ogr', '-f', 'GPKG', str(projected), str(source), '-nln', 'regions',
                        '-t_srs', 'EPSG:3577', '-dim', 'XY', '-makevalid'], check=True)
        # Native Seas supplies QLD's outer marine boundary. Its quantized
        # coastline can leave enclosed slivers beside the exact ABS land; fill
        # only those wholly near QLD land, retaining all distant island holes.
        envelope = temporary / 'qld-envelope.geojson'
        union_sql = """SELECT ST_Union(q.geom,seas.geom) geom FROM
          (SELECT ST_Union(geom) geom FROM regions WHERE region='qld') q,
          (SELECT ST_Union(geom) geom FROM regions WHERE region='native-seas') seas"""
        subprocess.run(['ogr2ogr', '-f', 'GeoJSON', str(envelope), str(projected), '-dialect', 'SQLite',
                        '-sql', union_sql, '-s_srs', 'EPSG:3577', '-t_srs', 'EPSG:4326', '-dim', 'XY'], check=True)
        envelope_data = json.loads(envelope.read_text())
        geometry, filled_seams = fill_coast_seams(envelope_data['features'][0]['geometry'], projected, temporary)
        envelope_data['features'][0]['geometry'] = geometry
        envelope.write_text(json.dumps(envelope_data))
        subprocess.run(['ogr2ogr', '-update', str(projected), str(envelope), '-nln', 'qld_envelope',
                        '-t_srs', 'EPSG:3577', '-dim', 'XY', '-makevalid'], check=True)
        # NSW retains a rough offshore collar until native marine coverage is
        # available. Detailed original land and borders are always restored.
        buffer = 'ST_SimplifyPreserveTopology(ST_Buffer(ST_SimplifyPreserveTopology({}.geom,3000),100000),10000)'
        n_buffer = buffer.format('n')
        def marine(expression, region):
            bounds = ','.join(str(value) for value in SOURCE_BOUNDS[region])
            # Clip in geographic coordinates so parallels/meridians remain
            # exactly within the source's declared rectangle after projection.
            # The offshore split must also happen here: a long straight line
            # in Albers becomes a diagonal/chord when projected back to the
            # map. That assigned a wedge south of QTopo's horizontal sea edge
            # to QLD, suppressing the NSW sea that actually covers it.
            operation = 'ST_Difference' if region == 'qld' else 'ST_Intersection'
            divided = f'{operation}(ST_Transform({expression},4326),ST_Transform(seam.geom,4326))'
            return f'ST_Intersection({divided},BuildMbr({bounds},4326))'
        q_sea = marine('ST_Difference(envelope.geom,land.geom)', 'qld')
        n_sea = marine(f'ST_Difference({n_buffer},land.geom)', 'nsw')
        sql = f"""
          WITH q AS (SELECT ST_Union(geom) geom FROM regions WHERE region='qld'),
          n AS (SELECT ST_Union(geom) geom FROM regions WHERE region='nsw'),
          land AS (SELECT ST_Union(geom) geom FROM regions WHERE region IN ('qld','nsw','state','foreign')),
          envelope AS (SELECT geom FROM qld_envelope),
          seam AS (SELECT geom FROM regions WHERE region='seam')
          SELECT 'qld' region, ST_Union(ST_Transform(q.geom,4326),{q_sea}) geom
            FROM q,land,seam,envelope
          UNION ALL
          SELECT 'nsw' region, ST_Union(ST_Transform(n.geom,4326),{n_sea}) geom
            FROM n,land,seam
        """
        subprocess.run(['ogr2ogr', '-f', 'GeoJSON', str(result), str(projected), '-dialect', 'SQLite',
                        '-sql', sql, '-s_srs', 'EPSG:4326', '-t_srs', 'EPSG:4326', '-dim', 'XY', '-lco', 'COORDINATE_PRECISION=6'], check=True)
        data = json.loads(result.read_text())
    if {feature['properties']['region'] for feature in data['features']} != {'qld', 'nsw'}:
        raise ValueError('Offshore build did not return both regional polygons')
    for feature in data['features']:
        if (feature.get('geometry') or {}).get('type') not in ('Polygon', 'MultiPolygon'):
            raise ValueError('Offshore build returned invalid polygon geometry')
    # This script only rebuilds the Australian geometry. Do not drop the
    # independently sourced Canadian outline from an existing combined asset.
    if output.exists():
        previous = json.loads(output.read_text())
        data['features'].extend(feature for feature in previous['features']
                                if feature['properties'].get('region') == 'canada')
    data.pop('crs', None)
    data.update({
        'source': 'Native QTopo Seas offshore footprint and ABS ASGS 2021 state land; NSW rough offshore collar; Natural Earth country land exclusions',
        'description': 'Original QLD/NSW/ACT land and inland borders are preserved. QLD retains the native QTopo Seas outer boundary at zoom 5; enclosed coastline quantization holes wholly within 2.4 km of QLD land are filled. NSW uses an approximate 100 km Australian Albers buffer with 3 km input and 10 km envelope simplification. The shared offshore split follows the Point Danger coastal endpoint latitude in geographic coordinates. Marine additions are bounded by declared vector source footprints. Other Australian states, PNG and Indonesia retain World ownership. Original Australian islands take precedence. This is display coverage, not a maritime jurisdiction boundary.',
        'license': 'State of Queensland; ABS CC BY 4.0; Natural Earth public domain',
        'build': {'command': 'python3 scripts/build-offshore-regions.py && node scripts/build-region-masks.js',
                  'land': land_path.name, 'landSha256': digest(land_path),
                  'exclusions': exclusion_path.name, 'exclusionsSha256': digest(exclusion_path),
                  'qldSeas': seas_path.name, 'qldSeasSha256': digest(seas_path),
                  'sharedBorderSha256': digest(seam_path), 'projection': 'EPSG:3577',
                  'offshoreSplitProjection': 'EPSG:4326', 'offshoreSplitLatitude': COAST_JUNCTION[1],
                  'nswBufferMetres': 100000, 'inputSimplifyMetres': 3000, 'marineSimplifyMetres': 10000,
                  'qldCoastSeamMetres': COAST_SEAM_METRES, 'filledQldCoastSeams': filled_seams,
                  'sourceBounds': SOURCE_BOUNDS},
    })
    temporary = output.with_name(output.name + '.tmp')
    try:
        temporary.write_text(json.dumps(data, separators=(',', ':')) + '\n')
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)
    return data


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--land', type=pathlib.Path, default=ROOT / 'assets/basemap-land-regions.geojson')
    parser.add_argument('--exclusions', type=pathlib.Path, default=ROOT / 'assets/basemap-land-exclusions.geojson')
    parser.add_argument('--qld-seas', type=pathlib.Path, default=ROOT / 'assets/qld-native-seas.geojson')
    parser.add_argument('--output', type=pathlib.Path, default=ROOT / 'assets/basemap-regions.geojson')
    args = parser.parse_args()
    build(args.land, args.exclusions, args.qld_seas, args.output)
    print(f'Wrote {args.output} ({args.output.stat().st_size:,} bytes)')
