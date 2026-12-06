import {automaticStudyBounds, studyBoundsFeature, validStudyBounds} from './study-bounds.mjs';
import {MAX_GPX_IMPORT_BYTES,GPX_IMPORT_SIZE_ERROR} from './study-gpx.mjs';

export const COMPARISON_GPX_MAX_BYTES = MAX_GPX_IMPORT_BYTES;
export const COMPARISON_GPX_MAX_POINTS = 50_000;
const LAT_LIMIT = 85.051129;
const validPoint = point => Array.isArray(point) && point.length === 2 &&
  point.every(Number.isFinite) && Math.abs(point[0]) <= 180 && Math.abs(point[1]) < LAT_LIMIT;
const within = ([x, y], [w, s, e, n]) => x >= w && x <= e && y >= s && y <= n;

function children(node, name) {
  return [...(node?.children ?? [])].filter(child => child.localName === name &&
    (child.namespaceURI ?? null) === (node.namespaceURI ?? null));
}

function readCoord(node, key) {
  const value = node.getAttribute(key);
  return value == null || value.trim() === '' ? NaN : Number(value);
}

function assertSegments(segments) {
  if (!Array.isArray(segments) || !segments.length || segments.length > COMPARISON_GPX_MAX_POINTS)
    throw new Error('The GPX needs valid track or route geometry.');
  let count = 0, hasLine = false;
  for (const points of segments) {
    if (!Array.isArray(points) || !points.length)
      throw new Error('The GPX needs valid track or route geometry.');
    count += points.length;
    if (count > COMPARISON_GPX_MAX_POINTS) throw new Error('The GPX has too many points.');
    hasLine ||= points.length > 1;
    for (let i = 0; i < points.length; i++) {
      if (!validPoint(points[i])) throw new Error('The GPX contains an invalid coordinate.');
      if (i && Math.abs(points[i][0] - points[i - 1][0]) > 180)
        throw new Error('The GPX crosses the antimeridian within a segment; this study uses a single non-wrapping terrain area.');
    }
  }
  if (!hasLine) throw new Error('The GPX needs at least one segment with two points.');
}

export function parseComparisonGpx(text, {parseXml = source => new DOMParser().parseFromString(source, 'application/xml')} = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Choose a GPX file with track or route coordinates.');
  if (text.length > COMPARISON_GPX_MAX_BYTES || new TextEncoder().encode(text).byteLength > COMPARISON_GPX_MAX_BYTES)
    throw new Error(GPX_IMPORT_SIZE_ERROR);
  // Disallow DTDs before invoking any XML parser: uploads are untrusted.
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw new Error('Invalid GPX file: document types and external entities are not supported.');
  const doc = parseXml(text);
  const root = doc?.documentElement;
  if (root?.localName !== 'gpx' || doc.querySelector('parsererror') || doc.doctype)
    throw new Error('Invalid GPX file.');
  if (root.namespaceURI && !['http://www.topografix.com/GPX/1/1', 'http://www.topografix.com/GPX/1/0'].includes(root.namespaceURI))
    throw new Error('Invalid GPX namespace.');
  const tracks = children(root, 'trk'), routes = children(root, 'rte');
  const groups = tracks.flatMap(track => children(track, 'trkseg'));
  // Match the study editor: prefer the recorded track over a route plan when
  // both are present; do not join independent tracks, segments or routes.
  const isTrack = groups.some(group => children(group, 'trkpt').length > 0);
  const segments = (isTrack ? groups : routes).map(group => children(group, isTrack ? 'trkpt' : 'rtept')
    .map(point => [readCoord(point, 'lon'), readCoord(point, 'lat')])).filter(points => points.length > 0);
  assertSegments(segments);
  const containers = isTrack ? tracks : routes;
  const named = [...containers, ...children(root, 'metadata'), root]
    .map(node => children(node, 'name')[0]?.textContent?.trim()).find(Boolean);
  return {name: named ? named.slice(0, 120) : '', segments};
}

function intersects(a, b, [west, south, east, north]) {
  // Slab clipping is inclusive: corner hits, edge-aligned legs and exact
  // endpoint contact all count. Works even when both vertices are outside.
  let from = 0, to = 1;
  for (const [start, end, min, max] of [[a[0],b[0],west,east], [a[1],b[1],south,north]]) {
    const delta = end - start;
    if (delta === 0) {
      if (start < min || start > max) return false;
      continue;
    }
    const t1 = (min - start) / delta, t2 = (max - start) / delta;
    from = Math.max(from, Math.min(t1, t2));
    to = Math.min(to, Math.max(t1, t2));
    if (from > to) return false;
  }
  return true;
}

export function segmentIntersectsBounds(a, b, bounds) {
  if (!validStudyBounds(bounds)) throw new Error('Choose a valid current study area first.');
  if (!validPoint(a) || !validPoint(b) || Math.abs(a[0] - b[0]) > 180)
    throw new Error('Choose valid segment endpoints in a non-wrapping terrain area.');
  return intersects(a, b, bounds);
}

export function planComparisonImport(segments, bounds, {marginMetres = 0} = {}) {
  if (!validStudyBounds(bounds)) throw new Error('Choose a valid current study area first.');
  if (!Number.isFinite(marginMetres) || marginMetres < 0) throw new Error('Use a valid terrain margin.');
  assertSegments(segments);
  const routeBounds = [Infinity, Infinity, -Infinity, -Infinity];
  let allInside = true, hasIntersection = false;
  for (const points of segments) {
    for (let i = 0; i < points.length; i++) {
      const p = points[i], inside = within(p, bounds);
      routeBounds[0] = Math.min(routeBounds[0], p[0]);
      routeBounds[1] = Math.min(routeBounds[1], p[1]);
      routeBounds[2] = Math.max(routeBounds[2], p[0]);
      routeBounds[3] = Math.max(routeBounds[3], p[1]);
      allInside &&= inside;
      hasIntersection ||= inside || (i > 0 && intersects(points[i - 1], p, bounds));
    }
  }
  const status = allInside ? 'inside' : hasIntersection ? 'partial' : 'outside';
  let proposedBounds = status === 'inside' ? [...bounds] : null;
  if (status === 'partial') {
    const [w, s, e, n] = marginMetres > 0 ?
      automaticStudyBounds([routeBounds.slice(0, 2), routeBounds.slice(2)], marginMetres) : routeBounds;
    proposedBounds = [Math.min(w,bounds[0]), Math.min(s,bounds[1]), Math.max(e,bounds[2]), Math.max(n,bounds[3])];
  }
  return {status, bounds:[...bounds], proposedBounds, routeBounds, intersects:hasIntersection};
}

export function comparisonImportFeatures(segments, plan) {
  const features = [];
  const boundary = (bounds, kind) => {
    for (const feature of studyBoundsFeature(bounds).features)
      features.push({...feature, properties:{kind}});
  };
  boundary(plan.bounds, 'current');
  if (plan.status === 'partial') boundary(plan.proposedBounds, 'proposed');
  for (const coordinates of segments) {
    features.push({type:'Feature', properties:{kind:'route'}, geometry:coordinates.length === 1 ?
      {type:'Point', coordinates:coordinates[0]} : {type:'LineString', coordinates}});
  }
  return {type:'FeatureCollection', features};
}
