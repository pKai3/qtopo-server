#!/usr/bin/env python3
"""Append a full GPX recording with an explicitly sourced DEM to a private pack.

Keeps every recorded point, direction, elevation and gap. Suggested sections use
original point indices and remain editable. No GPX timestamps are served.
"""
import argparse
import importlib.util
import json
import math
from pathlib import Path
import re


def sibling(name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


terrain_review = sibling('add-endpoint-review')
recordings = sibling('prepare-qld-review')


def validate_recording_case(spec, full):
    terrain_review.validate_terrain_case(spec)
    if not isinstance(spec.get('sourceSha256'), str) or not re.fullmatch(r'[a-f0-9]{64}', spec['sourceSha256']):
        raise ValueError('Declare the original GPX sourceSha256 to detect changed inputs')
    if 'endpoints' in spec:
        raise ValueError('Recording anchors come from original point indices')
    w, s, e, n = spec['bounds']
    if spec.get('terrainScope','full-recording') not in ('full-recording','selected-sections'):
        raise ValueError('Unknown terrain coverage scope')
    peaks=spec.get('mappedPeaks',[])
    if not isinstance(peaks,list) or len(peaks)>2000:
        raise ValueError('Too many mapped summit candidates')
    for peak in peaks:
        if (not isinstance(peak,dict) or not isinstance(peak.get('name'),str) or not 1<=len(peak['name'])<=140
                or not isinstance(peak.get('sourceUrl'),str) or not peak['sourceUrl'].startswith('https://')
                or not isinstance(peak.get('point'),list) or len(peak['point'])!=2
                or any(type(v)not in (int,float) or not math.isfinite(v) for v in peak['point'])
                or abs(peak['point'][0])>180 or abs(peak['point'][1])>=85.051129):
            raise ValueError('Mapped summits require a name, coordinates and source URL')
    selections = spec.get('suggestedSegments')
    if not isinstance(selections, list) or not 1 <= len(selections) <= 50:
        raise ValueError('Provide 1–50 suggested sections; they remain editable in the viewer')
    ids = set()
    for section in selections:
        if (not isinstance(section, dict) or set(section) != {'id', 'name', 'start', 'end'}
                or not isinstance(section['id'], str) or not 1 <= len(section['id']) <= 100 or section['id'] in ids
                or not isinstance(section['name'], str) or not 1 <= len(section['name']) <= 160
                or type(section['start']) is not int or type(section['end']) is not int
                or not 0 <= section['start'] < section['end'] < len(full['points'])):
            raise ValueError('Invalid suggested section; use inclusive original GPX point indices')
        ids.add(section['id'])
    if any(not (w < p[0] < e and s < p[1] < n) for _,p in required_recording_points(spec,full)):
        raise ValueError('Planning bounds must contain the full recording or all explicitly selected sections with terrain margin')
    return spec


def required_recording_points(spec, full):
    if spec.get('terrainScope')!='selected-sections':
        return enumerate(full['points'])
    indices=sorted({i for s in spec['suggestedSegments'] for i in range(s['start'],s['end']+1)})
    return ((i,full['points'][i]) for i in indices)


def recording_metadata(spec, full):
    points = full['points']
    distance = 0
    for a, b in zip(points, points[1:]):
        h = math.sin(math.radians(b[1] - a[1]) / 2) ** 2 + math.cos(math.radians(a[1])) * math.cos(math.radians(b[1])) * math.sin(math.radians(b[0] - a[0]) / 2) ** 2
        distance += 2 * 6371008.8 * math.asin(min(1, math.sqrt(h)))
    return {'kind': 'recording', 'fullPointCount': len(points), 'suggestedSegments': spec['suggestedSegments'],
            'terrainScope':spec.get('terrainScope','full-recording'),
            **({'mappedPeaks':spec['mappedPeaks'],'routeEvidence':spec.get('routeEvidence',{})} if spec.get('mappedPeaks') else {}),
            'fullBounds': [min(p[0] for p in points), min(p[1] for p in points), max(p[0] for p in points), max(p[1] for p in points)],
            'recorded': {'sourceSha256': spec['sourceSha256'], 'startIndex': 0, 'endIndex': len(points) - 1,
                         'originalDistanceMetres': [0, distance], 'pointCount': len(points),
                         'selectionNote': 'Full original recording retained. Suggested sections are editable comparison ranges, not verified off-trail classifications.'}}


def prepare_recording(spec, terrain, destination, full, **options):
    case = terrain_review.prepare_terrain(spec, terrain, destination, required_recording_points(spec,full), **options)
    directory = destination / spec['id']
    terrain_review.write_json(directory / 'full-route.json', full)
    parts, start = [], 0
    for gap in full['gaps']:
        parts.append(full['points'][start:gap['afterIndex'] + 1])
        start = gap['afterIndex'] + 1
    parts.append(full['points'][start:])
    terrain_review.write_json(directory / 'recorded.geojson', {'type': 'Feature', 'properties': {'name': spec['title']},
        'geometry': {'type': 'MultiLineString', 'coordinates': [part for part in parts if len(part) > 1]}})
    for name in ('full-route.json', 'recorded.geojson'):
        case['files'][name] = {'bytes': (directory / name).stat().st_size, 'sha256': terrain_review.sha(directory / name)}
    return {**case, **recording_metadata(spec, full)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--previous-pack', type=Path, required=True)
    parser.add_argument('--compatible-pack', type=Path, action='append', default=[])
    parser.add_argument('--terrain', type=Path, required=True, help='Checksummed elevation.tif and metadata.json')
    parser.add_argument('--gpx', type=Path, required=True, help='Preserved full original recording')
    parser.add_argument('--case', dest='case_file', type=Path, required=True,
                        help='Private JSON: id, title, bounds, sourceSha256, suggestedSegments, contourIntervalMetres')
    parser.add_argument('--output', type=Path, required=True, help='New output pack directory')
    args = parser.parse_args()
    full = recordings.full_recording(args.gpx)
    spec = validate_recording_case(json.loads(args.case_file.read_text()), full)
    if terrain_review.sha(args.gpx) != spec['sourceSha256']:
        raise ValueError('Original GPX checksum mismatch')
    terrain_review.append_case(args.previous_pack, args.compatible_pack, args.output, spec['id'],
        lambda destination: prepare_recording(spec, args.terrain, destination, full))


if __name__ == '__main__':
    main()
