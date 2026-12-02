// Regional ownership is geometric, not a tile-centre switch. NSW owns its
// published coverage mask, QLD owns its service rectangle minus NSW, and the
// world owns the remainder. Clipping keeps MVT dictionaries, feature IDs and
// buffered geometry; it never restricts a feature to the unbuffered tile edge.
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const polygon = require('polygon-clipping');
const { hash, parseTile } = require('./providers');
const { fields, message, varint, encode } = require('./vector-values');

const QLD_BOUNDS = [137.8, -29.2, 162.7, -9];
const project = ([lon, lat]) => [(lon + 180) / 360, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2];
const rect = ([l, t, r, b]) => [[[[l, t], [r, t], [r, b], [l, b], [l, t]]]];
const equal = (a, b) => a[0] === b[0] && a[1] === b[1];
function area(ring) {
  let sum = 0;
  const [x, y] = ring[0];
  for (let i = 1; i < ring.length; i++) sum += (ring[i - 1][0] - x) * (ring[i][1] - y) - (ring[i][0] - x) * (ring[i - 1][1] - y);
  return sum / 2;
}
function bounds(points) {
  return points.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
}
const overlaps = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
// A boundary which only touches a tile edge/corner does not give that region
// positive-area coverage. Clip its parameter interval against the OPEN box;
// no polygon construction or sweep is needed just to answer this question.
function crossesInterior({ a, b, box: edge }, box) {
  if (edge[2] <= box[0] || edge[0] >= box[2] || edge[3] <= box[1] || edge[1] >= box[3] || equal(a, b)) return false;
  let start = 0, end = 1;
  for (let axis = 0; axis < 2; axis++) {
    const delta = b[axis] - a[axis];
    if (!delta) continue; // A parallel segment on/outside an edge was rejected above.
    const from = (box[axis] - a[axis]) / delta, to = (box[axis + 2] - a[axis]) / delta;
    start = Math.max(start, Math.min(from, to)); end = Math.min(end, Math.max(from, to));
    if (start >= end) return false;
  }
  return true;
}
function polygonLocator(polygons) {
  const rings = polygons.flat(1), box = bounds(rings.flat()), count = 256;
  const scale = count / Math.max(Number.EPSILON, box[3] - box[1]);
  const bucket = y => Math.max(0, Math.min(count - 1, Math.floor((y - box[1]) * scale)));
  const buckets = Array.from({ length: count }, () => []);
  for (const ring of rings) for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1], b = ring[i];
    for (let j = bucket(Math.min(a[1], b[1])); j <= bucket(Math.max(a[1], b[1])); j++) buckets[j].push([a, b]);
  }
  return p => {
    if (!overlaps([...p, ...p], box)) return false;
    let inside = false;
    // The union has disjoint outer rings and holes, so an even/odd ray applies
    // to all rings together. A y index avoids scanning the entire state border.
    for (const [a, b] of buckets[bucket(p[1])]) {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      if (!dx && !dy) continue;
      if (Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) <= Number.EPSILON * 16 * Math.max(Math.abs(dx), Math.abs(dy))
          && p[0] >= Math.min(a[0], b[0]) - Number.EPSILON && p[0] <= Math.max(a[0], b[0]) + Number.EPSILON
          && p[1] >= Math.min(a[1], b[1]) - Number.EPSILON && p[1] <= Math.max(a[1], b[1]) + Number.EPSILON) return true;
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < dx * (p[1] - a[1]) / dy + a[0]) inside = !inside;
    }
    return inside;
  };
}
function decodeGeometry(body, type) {
  const cursor = { pos: 0 }, paths = [];
  let x = 0, y = 0, line;
  const signed = value => value % 2 ? -(value + 1) / 2 : value / 2;
  while (cursor.pos < body.length) {
    const command = varint(body, cursor), kind = command % 8, count = Math.floor(command / 8);
    if (!count || ![1, 2, 7].includes(kind) || count > body.length) throw new Error('Invalid MVT geometry command');
    if (kind === 7) {
      if (type !== 3 || !line || count !== 1) throw new Error('Invalid MVT polygon closure');
      if (!equal(line[0], line.at(-1))) line.push([...line[0]]);
      continue;
    }
    if (kind === 2 && (!line || type === 1)) throw new Error('Invalid MVT line command');
    for (let i = 0; i < count; i++) {
      x += signed(varint(body, cursor)); y += signed(varint(body, cursor));
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || Math.abs(x) > 2 ** 30 || Math.abs(y) > 2 ** 30) throw new Error('Invalid MVT coordinate');
      if (kind === 1) { line = []; paths.push(line); }
      line.push([x, y]);
    }
  }
  return paths;
}
function encodeGeometry(paths, type) {
  const commands = []; let x = 0, y = 0;
  const point = p => {
    for (const delta of [p[0] - x, p[1] - y]) commands.push(encode(delta < 0 ? -2 * delta - 1 : 2 * delta));
    [x, y] = p;
  };
  if (type === 1) {
    commands.push(encode(paths.length * 8 + 1));
    for (const line of paths) point(line[0]);
  } else for (const line of paths) {
    const vertices = type === 3 && equal(line[0], line.at(-1)) ? line.slice(0, -1) : line;
    commands.push(encode(9)); point(vertices[0]);
    commands.push(encode((vertices.length - 1) * 8 + 2));
    for (const p of vertices.slice(1)) point(p);
    if (type === 3) commands.push(encode(15));
  }
  return Buffer.concat(commands);
}
function groupedPolygons(paths) {
  const result = []; let orientation;
  for (const ring of paths) {
    if (ring.length < 4 || !equal(ring[0], ring.at(-1))) throw new Error('Unclosed MVT polygon');
    const a = area(ring);
    if (!a) continue;
    orientation ??= Math.sign(a);
    if (Math.sign(a) === orientation) result.push([ring]);
    else result.at(-1).push(ring);
  }
  return result;
}
function roundedPolygons(polygons) {
  return polygons.flatMap(rings => {
    const output = [];
    for (let i = 0; i < rings.length; i++) {
      let ring = rings[i].map(p => p.map(Math.round)).filter((p, j, all) => !j || !equal(p, all[j - 1]));
      if (ring.length && !equal(ring[0], ring.at(-1))) ring.push([...ring[0]]);
      const a = ring.length >= 4 ? area(ring) : 0;
      if (!a) { if (i === 0) return []; else continue; }
      // MVT outer rings are clockwise in screen coordinates (positive area).
      if ((a > 0) !== (i === 0)) ring = ring.reverse();
      output.push(ring);
    }
    return output;
  });
}
function edgeIndex(polygons, box) {
  const edges = polygons.flat(1).flatMap(ring => ring.slice(1).map((b, i) => ({ a: ring[i], b, box: bounds([ring[i], b]) })));
  const size = Math.max(4, Math.min(32, Math.ceil(Math.sqrt(edges.length / 8))));
  const sx = size / Math.max(1, box[2] - box[0]), sy = size / Math.max(1, box[3] - box[1]);
  const cells = new Map(), cell = (p, axis) => Math.max(0, Math.min(size - 1, Math.floor((p - box[axis]) * (axis ? sy : sx))));
  const visit = (b, fn) => { for (let x = cell(b[0], 0); x <= cell(b[2], 0); x++) for (let y = cell(b[1], 1); y <= cell(b[3], 1); y++) fn(x * size + y); };
  edges.forEach((edge, i) => visit(edge.box, key => { if (!cells.has(key)) cells.set(key, []); cells.get(key).push(i); }));
  return b => {
    const found = new Set(); visit(b, key => { for (const i of cells.get(key) || []) if (overlaps(b, edges[i].box)) found.add(i); });
    return [...found].map(i => edges[i]);
  };
}
function clipLines(paths, edgesFor, owns) {
  const output = []; let current;
  for (const line of paths) {
    current = null;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], dx = b[0] - a[0], dy = b[1] - a[1], cuts = [0, 1];
      if (!dx && !dy) continue;
      for (const edge of edgesFor(bounds([a, b]))) {
        const ex = edge.b[0] - edge.a[0], ey = edge.b[1] - edge.a[1], ax = edge.a[0] - a[0], ay = edge.a[1] - a[1];
        const denominator = dx * ey - dy * ex;
        if (Math.abs(denominator) > 1e-12) {
          const t = (ax * ey - ay * ex) / denominator, u = (ax * dy - ay * dx) / denominator;
          if (t > 0 && t < 1 && u >= -1e-10 && u <= 1 + 1e-10) cuts.push(t);
        } else if (Math.abs(ax * dy - ay * dx) < 1e-9) {
          for (const p of [edge.a, edge.b]) { const t = Math.abs(dx) > Math.abs(dy) ? (p[0] - a[0]) / dx : (p[1] - a[1]) / dy; if (t > 0 && t < 1) cuts.push(t); }
        }
      }
      cuts.sort((a, b) => a - b);
      for (let k = 1; k < cuts.length; k++) {
        const from = cuts[k - 1], to = cuts[k];
        if (to - from < 1e-12) continue;
        const middle = (from + to) / 2;
        if (!owns([a[0] + dx * middle, a[1] + dy * middle])) { current = null; continue; }
        const p = [Math.round(a[0] + dx * from), Math.round(a[1] + dy * from)], q = [Math.round(a[0] + dx * to), Math.round(a[1] + dy * to)];
        if (equal(p, q)) continue;
        if (current && equal(current.at(-1), p)) current.push(q);
        else { current = [p, q]; output.push(current); }
      }
    }
  }
  return output;
}

function createRegionClipper({ nsw, qldBounds = QLD_BOUNDS }) {
  const geometries = nsw.type === 'FeatureCollection' ? nsw.features.map(f => f.geometry) : [nsw.type === 'Feature' ? nsw.geometry : nsw];
  const nswPolygons = geometries.flatMap(g => {
    if (!['Polygon', 'MultiPolygon'].includes(g?.type)) throw new Error('Regional mask must contain only polygons');
    return (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map(rings => rings.map(ring => ring.map(project)));
  });
  const nw = project([qldBounds[0], qldBounds[3]]), se = project([qldBounds[2], qldBounds[1]]), qldBox = [...nw, ...se];
  const masks = { nsw: polygon.union(nswPolygons), qld: polygon.difference(rect(qldBox), nswPolygons) };
  masks.world = polygon.difference(rect([0, 0, 1, 1]), masks.nsw, masks.qld);
  const coverageEdges = Object.fromEntries(Object.entries(masks).map(([region, polygons]) => [region,
    polygons.flat(1).flatMap(ring => ring.slice(1).map((b, i) => ({ a: ring[i], b, box: bounds([ring[i], b]) }))),
  ]));
  const segments = [...coverageEdges.nsw, ...coverageEdges.qld].map(edge => edge.box);
  const nswContains = polygonLocator(masks.nsw), maskCache = new Map(), coverageCache = new Map(), resultCache = new Map();
  let resultBytes = 0;
  const owner = p => nswContains(p) ? 'nsw'
    : p[0] >= qldBox[0] && p[0] <= qldBox[2] && p[1] >= qldBox[1] && p[1] <= qldBox[3] ? 'qld' : 'world';
  const crosses = box => segments.some(b => overlaps(b, box));
  const remember = (cache, key, value) => { cache.delete(key); cache.set(key, value); if (cache.size > 128) cache.delete(cache.keys().next().value); return value; };
  function classify(box) {
    const centerRegion = owner([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]);
    // For any region other than the center's owner, positive overlap requires
    // one of its boundary segments inside the rectangle. This also finds tiny
    // enclosed islands and holes that corner/center sampling alone would miss.
    const regions = Object.keys(masks).filter(region => region === centerRegion || coverageEdges[region].some(edge => crossesInterior(edge, box)));
    return { region: regions.length === 1 ? regions[0] : 'border', regions };
  }
  function regionCoverage(tile, { buffer = 0 } = {}) {
    if (!parseTile(tile, 22) || !Number.isFinite(buffer) || buffer < 0 || buffer > 4) throw new Error('Invalid regional tile footprint');
    const n = 2 ** tile.z;
    // buffer is measured in tile widths, e.g. renderBufferPx / tilePx.
    const key = `${tile.z}/${tile.x}/${tile.y}/${buffer}`;
    const result = coverageCache.get(key) || remember(coverageCache, key, classify([(tile.x - buffer) / n, (tile.y - buffer) / n, (tile.x + 1 + buffer) / n, (tile.y + 1 + buffer) / n]));
    return { region: result.region, regions: [...result.regions] };
  }
  function localMask(region, tile, scope, extent) {
    const n = 2 ** tile.z, standard = [(tile.x - 1) / n, (tile.y - 1) / n, (tile.x + 2) / n, (tile.y + 2) / n];
    const normal = scope[0] >= standard[0] && scope[1] >= standard[1] && scope[2] <= standard[2] && scope[3] <= standard[3];
    const key = `${tile.z}/${tile.x}/${tile.y}`, box = normal ? standard : scope;
    let cached = normal && maskCache.get(key);
    if (!cached) {
      // Clip the detailed border once. Derive QLD from the much smaller local
      // NSW mask instead of running two sweeps over the whole state boundary.
      const nsw = polygon.intersection(masks.nsw, rect(box));
      const qldRect = [Math.max(box[0], qldBox[0]), Math.max(box[1], qldBox[1]), Math.min(box[2], qldBox[2]), Math.min(box[3], qldBox[3])];
      const qld = qldRect[0] < qldRect[2] && qldRect[1] < qldRect[3] ? polygon.difference(rect(qldRect), nsw) : [];
      cached = { nsw, qld, world: polygon.difference(rect(box), nsw, qld), compiled: new Map() };
      if (normal) remember(maskCache, key, cached);
    }
    const compiledKey = `${region}/${extent}`;
    if (!cached.compiled.has(compiledKey)) {
      const mask = cached[region].map(rings => rings.map(ring => ring.map(p => [(p[0] * n - tile.x) * extent, (p[1] * n - tile.y) * extent])));
      cached.compiled.set(compiledKey, { mask, edgesFor: mask.length ? edgeIndex(mask, bounds(mask.flat(2))) : null });
      if (cached.compiled.size > 8) cached.compiled.delete(cached.compiled.keys().next().value);
    }
    return cached.compiled.get(compiledKey);
  }
  function transform(bytes, region, tile) {
    if (!Object.hasOwn(masks, region)) throw new Error('Unknown vector region');
    if (!parseTile(tile, 22)) throw new Error('Invalid regional tile coordinates');
    const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes, { maxOutputLength: 32 * 1024 * 1024 }) : bytes;
    if (raw.length > 32 * 1024 * 1024) throw new Error('Vector tile exceeds clipping limit');
    let changed = false;
    const output = fields(raw).map(field => {
      if (field.key !== 26) return field.raw;
      const entries = fields(field.body), extentField = entries.find(f => f.key === 40), extent = extentField ? varint(extentField.body, { pos: 0 }) : 4096;
      if (!Number.isSafeInteger(extent) || extent < 1 || extent > 2 ** 24) throw new Error('Invalid MVT extent');
      const features = new Map(), allPoints = [];
      for (const f of entries) if (f.key === 18) {
        const props = fields(f.body), typeField = props.find(p => p.key === 24), type = typeField && varint(typeField.body, { pos: 0 }), geometry = props.filter(p => p.key === 34);
        if (![1, 2, 3].includes(type) || geometry.length !== 1) throw new Error('Regional clipping requires valid typed MVT geometry');
        const paths = decodeGeometry(geometry[0].body, type);
        for (const line of paths) for (const point of line) allPoints.push(point);
        features.set(f, { props, type, paths });
      }
      if (!allPoints.length) return field.raw;
      const n = 2 ** tile.z, scale = n * extent;
      const global = p => [(tile.x + p[0] / extent) / n, (tile.y + p[1] / extent) / n];
      const box = bounds(allPoints), globalBox = [...global([box[0], box[1]]), ...global([box[2], box[3]])];
      // Give point/axis-aligned line collections a positive-area query box.
      const epsilon = 0.01 / scale;
      const scope = [globalBox[0] - epsilon, globalBox[1] - epsilon, globalBox[2] + epsilon, globalBox[3] + epsilon];
      if (!crosses(scope)) {
        if (owner(global(allPoints[0])) === region) return field.raw;
        changed = true; return Buffer.alloc(0);
      }
      changed = true;
      const { mask: clippedMask, edgesFor } = localMask(region, tile, scope, extent);
      if (!clippedMask.length) return Buffer.alloc(0);
      const owns = p => owner(global(p)) === region;
      let count = 0;
      const layer = entries.flatMap(f => {
        const feature = features.get(f);
        if (!feature) return [f.raw];
        const { props, type, paths } = feature;
        if (!paths.length) return [];
        const featureBox = bounds(paths.flat());
        if (!edgesFor(featureBox).length) {
          if (!owns(paths[0][0])) return [];
          count++; return [f.raw];
        }
        const clipped = type === 1 ? paths.filter(line => owns(line[0]))
          : type === 2 ? clipLines(paths, edgesFor, owns)
            : roundedPolygons(polygon.intersection(groupedPolygons(paths), clippedMask));
        if (!clipped.length) return [];
        count++;
        return [message(18, Buffer.concat(props.map(p => p.key === 34 ? message(34, encodeGeometry(clipped, type)) : p.raw)))];
      });
      return count ? message(26, Buffer.concat(layer)) : Buffer.alloc(0);
    });
    return changed ? Buffer.concat(output) : bytes;
  }
  function clipRegionTile(bytes, region, tile) {
    if (!Object.hasOwn(masks, region)) throw new Error('Unknown vector region');
    if (!parseTile(tile, 22)) throw new Error('Invalid regional tile coordinates');
    const key = `${region}/${tile.z}/${tile.x}/${tile.y}/${hash(bytes)}`;
    if (resultCache.has(key)) { const result = resultCache.get(key); resultCache.delete(key); resultCache.set(key, result); return result; }
    const result = transform(bytes, region, tile);
    // Buffers are immutable response values. Keep at most 32 MiB / 512 entries,
    // keyed by source bytes and the factory's fixed mask/algorithm revision.
    if (result.length <= 32 * 1024 * 1024) {
      resultCache.set(key, result); resultBytes += result.length;
      while (resultBytes > 32 * 1024 * 1024 || resultCache.size > 512) {
        const first = resultCache.keys().next().value; resultBytes -= resultCache.get(first).length; resultCache.delete(first);
      }
    }
    return result;
  }
  return { clipRegionTile, regionCoverage, regionRevision: hash(JSON.stringify({ version: 1, nsw, qldBounds })) };
}
const defaults = createRegionClipper({ nsw: JSON.parse(fs.readFileSync(path.join(__dirname, '../assets/nsw-coverage.geojson'), 'utf8')) });
module.exports = { ...defaults, createRegionClipper, QLD_BOUNDS };
