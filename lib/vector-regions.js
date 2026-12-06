// Regional ownership retains state land borders, native QTopo seas and a rough
// NSW offshore collar and Canadian national coverage,
// with foreign/other-state land excluded. ACT retains NSW coverage; the world
// owns the remainder, without a tile-centre switch.
// Clipping keeps MVT dictionaries, feature IDs and
// buffered geometry; it never restricts a feature to the unbuffered tile edge.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const polygon = require('polygon-clipping');
const { hash, parseTile } = require('./providers');
const { fields, message, varint, encode } = require('./vector-values');

const QLD_BOUNDS = [137.8, -29.2, 162.7, -9];
// Extent is a coordinate scale, not a pixel/feature count. NSW low-zoom water
// layers legitimately use 2^26. Keep it within the existing coordinate ceiling;
// even at z22, extent * 2^z then stays below Number.MAX_SAFE_INTEGER.
const MAX_MVT_COORDINATE = 2 ** 30;
const CANADA_WATER_LABEL_LAYER = 'Waterbody50K/labels/(9-24)/label';
const zigzag = value => value < 0 ? -2 * value - 1 : 2 * value;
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
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || Math.abs(x) > MAX_MVT_COORDINATE || Math.abs(y) > MAX_MVT_COORDINATE) throw new Error('Invalid MVT coordinate');
      if (kind === 1) { line = []; paths.push(line); }
      line.push([x, y]);
    }
  }
  return paths;
}
// Canada's water-label service emits a point at lon 0, lat 0 in otherwise
// valid Canadian tiles. In high-extent tiles this distant placeholder can
// exceed the clipping safety limit and take the whole basemap tile down.
// Match only a complete single Point at that origin, well outside the tile
// and its normal buffer. Keep the same strict checks for all other geometry.
function remoteWaterLabelOrigin(body, tile, extent) {
  const middle = 2 ** tile.z / 2;
  const x = (middle - tile.x) * extent, y = (middle - tile.y) * extent;
  if (x >= -extent && x <= 2 * extent && y >= -extent && y <= 2 * extent) return false;
  const dx = zigzag(x), dy = zigzag(y);
  if (dx > 0xffffffff || dy > 0xffffffff || body[0] !== 9) return false;
  const cursor = { pos: 1 };
  return varint(body, cursor) === dx && varint(body, cursor) === dy && cursor.pos === body.length;
}
function encodeGeometry(paths, type) {
  const commands = []; let x = 0, y = 0;
  const point = p => {
    for (const delta of [p[0] - x, p[1] - y]) commands.push(encode(zigzag(delta)));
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
// Rectangular subdivisions do not need a general polygon sweep. Clip every
// ring linearly against the four half-planes; disconnected concave pieces can
// share zero-width boundary bridges, which the final Boolean intersection
// resolves. Holes retain their parent polygon and original winding. These
// masks are internal inputs only, never emitted as MVT geometry directly.
function clipMaskRectangle(polygons, box) {
  const clip = ring => {
    const b = bounds(ring);
    if (!overlaps(b, box)) return null;
    if (b[0] >= box[0] && b[1] >= box[1] && b[2] <= box[2] && b[3] <= box[3]) return ring;
    let points = equal(ring[0], ring.at(-1)) ? ring.slice(0, -1) : ring;
    for (const [axis, bound, above] of [[0, box[0], true], [0, box[2], false], [1, box[1], true], [1, box[3], false]]) {
      if (!points.length) return null;
      const output = [], append = p => { if (!output.length || !equal(output.at(-1), p)) output.push(p); };
      let a = points.at(-1), aInside = above ? a[axis] >= bound : a[axis] <= bound;
      for (const b of points) {
        const bInside = above ? b[axis] >= bound : b[axis] <= bound;
        if (aInside !== bInside) {
          const p = [...a], t = (bound - a[axis]) / (b[axis] - a[axis]);
          p[axis] = bound; p[1 - axis] = a[1 - axis] + (b[1 - axis] - a[1 - axis]) * t; append(p);
        }
        if (bInside) append(b);
        a = b; aInside = bInside;
      }
      if (output.length > 1 && equal(output[0], output.at(-1))) output.pop();
      points = output;
    }
    if (points.length < 3) return null;
    const closed = [...points, points[0]];
    return area(closed) ? closed : null;
  };
  const result = [];
  for (const rings of polygons) {
    const outer = clip(rings[0]);
    if (outer) result.push([outer, ...rings.slice(1).map(clip).filter(Boolean)]);
  }
  return result;
}
function edgeIndex(polygons, box) {
  const edges = polygons.flat(1).flatMap(ring => ring.slice(1).map((b, i) => ({ a: ring[i], b, box: bounds([ring[i], b]) })));
  const size = Math.max(4, Math.min(32, Math.ceil(Math.sqrt(edges.length / 8))));
  const sx = size / Math.max(Number.EPSILON, box[2] - box[0]), sy = size / Math.max(Number.EPSILON, box[3] - box[1]);
  const cells = new Map(), cell = (p, axis) => Math.max(0, Math.min(size - 1, Math.floor((p - box[axis]) * (axis ? sy : sx))));
  const visit = (b, fn) => { for (let x = cell(b[0], 0); x <= cell(b[2], 0); x++) for (let y = cell(b[1], 1); y <= cell(b[3], 1); y++) fn(x * size + y); };
  edges.forEach((edge, i) => visit(edge.box, key => { if (!cells.has(key)) cells.set(key, []); cells.get(key).push(i); }));
  return b => {
    if (!overlaps(b, box)) return [];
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

function projectedPolygons(value) {
  const geometries = value.type === 'FeatureCollection' ? value.features.map(f => f.geometry) : [value.type === 'Feature' ? value.geometry : value];
  return geometries.flatMap(g => {
    if (!['Polygon', 'MultiPolygon'].includes(g?.type)) throw new Error('Regional mask must contain only polygons');
    return (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map(rings => rings.map(ring => ring.map(project)));
  });
}
// Shared shores can contain almost coincident vertices from the two ABS
// export paths. Normalize this additional statewide overlay offline with
// GEOS's robust overlay rather than the browser/runtime polygon sweep.
function partitionVictoria(masks) {
  const {execFileSync}=require('node:child_process'), {tmpdir}=require('node:os');
  const dir=fs.mkdtempSync(path.join(tmpdir(),'qtopo-victoria-mask-'));
  try {
    const source=path.join(dir,'masks.geojson');
    const features=Object.entries({...masks,extent:rect([0,0,1,1])}).map(([region,coordinates])=>({
      type:'Feature',properties:{region},geometry:{type:'MultiPolygon',coordinates},
    }));
    fs.writeFileSync(source,JSON.stringify({type:'FeatureCollection',name:'masks',features}));
    const canada=Object.hasOwn(masks,'canada');
    const sql=`WITH raw AS (
      SELECT region,ST_CollectionExtract(ST_MakeValid(geometry),3) AS shape FROM masks
    ), vic AS (SELECT shape FROM raw WHERE region='vic'),
    nsw AS (SELECT ST_Difference(raw.shape,vic.shape) AS shape FROM raw,vic WHERE raw.region='nsw'),
    qld AS (SELECT ST_Difference(ST_Difference(raw.shape,nsw.shape),vic.shape) AS shape FROM raw,vic,nsw WHERE raw.region='qld'),
    extent AS (SELECT shape FROM raw WHERE region='extent')${canada?", ca AS (SELECT shape FROM raw WHERE region='canada')":""}
    SELECT 'vic' AS region,ST_CollectionExtract(shape,3) AS geom FROM vic
    UNION ALL SELECT 'nsw',ST_CollectionExtract(shape,3) FROM nsw
    UNION ALL SELECT 'qld',ST_CollectionExtract(shape,3) FROM qld
    ${canada?"UNION ALL SELECT 'canada',ST_CollectionExtract(shape,3) FROM ca":""}
    UNION ALL SELECT 'world',ST_CollectionExtract(ST_Difference(${canada?'ST_Difference(extent.shape,ca.shape)':'extent.shape'},
      ST_Union(ST_Union(nsw.shape,qld.shape),vic.shape)),3) FROM extent,nsw,qld,vic${canada?',ca':''}`;
    const bytes=execFileSync('ogr2ogr',['-f','GeoJSON','/vsistdout/',source,'-dialect','SQLite','-sql',sql,
      '-lco','COORDINATE_PRECISION=15'],{maxBuffer:40*1024**2});
    const result=Object.fromEntries(JSON.parse(bytes).features.map(({properties,geometry})=>{
      if(!['Polygon','MultiPolygon'].includes(geometry?.type))throw new Error(`Invalid prepared ${properties.region} polygon`);
      return [properties.region,geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates];
    }));
    if (Object.keys(result).length!==Object.keys(masks).length+1) throw new Error('Incomplete Victoria mask partition');
    return result;
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
function normalizedMasks({ nsw, qld, vic, canada, qldBounds = QLD_BOUNDS }) {
  const nswPolygons = projectedPolygons(nsw);
  const nw = project([qldBounds[0], qldBounds[3]]), se = project([qldBounds[2], qldBounds[1]]), qldBox = [...nw, ...se];
  const masks = { nsw: polygon.union(nswPolygons), qld: polygon.difference(qld ? polygon.union(projectedPolygons(qld)) : rect(qldBox), nswPolygons) };
  if (canada) masks.canada = polygon.intersection(rect([0, 0, 1, 1]), polygon.union(projectedPolygons(canada)));
  if (vic) return partitionVictoria({...masks,vic:projectedPolygons(vic)});
  masks.world = polygon.difference(rect([0, 0, 1, 1]), ...Object.values(masks));
  return masks;
}
function createRegionClipper({ nsw, qld, vic, canada, qldBounds = QLD_BOUNDS, geometryCacheBytes }) {
  return createMaskClipper(normalizedMasks({ nsw, qld, vic, canada, qldBounds }), {
    hasQld: Boolean(qld), qldBounds, geometryCacheBytes, revision: hash(JSON.stringify({ version: 3, nsw, qld, vic, canada, qldBounds })),
  });
}
const maskPoints = polygons => polygons.reduce((n, rings) => n + rings.reduce((sum, ring) => sum + ring.length, 0), 0);
function createGeometryCache(limit = 32 * 1024 ** 2) {
  if (!Number.isSafeInteger(limit) || limit < 1024 || limit > 64 * 1024 ** 2) throw new Error('Invalid regional geometry cache budget');
  const entries = new Map(); let bytes = 0, evictions = 0;
  return {
    retain(value, release) { entries.set(value, {bytes:0,release}); },
    touch(value) { const entry = entries.get(value); if (entry) { entries.delete(value); entries.set(value, entry); } },
    add(value, extra) {
      const entry = entries.get(value); if (!entry) return;
      entry.bytes += extra; bytes += extra;
      while (bytes > limit || entries.size > 128) {
        const first = entries.keys().next().value, old = entries.get(first);
        entries.delete(first); bytes -= old.bytes; old.release(); evictions++;
      }
    },
    get stats() { return {bytes,limit,entries:entries.size,evictions}; },
  };
}
function createClipGeometry(masks, { geometryCache }) {
  const indexes = Object.fromEntries(Object.entries(masks).map(([region, polygons]) => [region, edgeIndex(polygons, bounds(polygons.flat(2)))]));
  const nswContains = polygonLocator(masks.nsw), qldContains = polygonLocator(masks.qld), maskCache = new Map(), coverageCache = new Map();
  const canadaContains = masks.canada ? polygonLocator(masks.canada) : () => false;
  const vicContains = masks.vic ? polygonLocator(masks.vic) : () => false;
  const owner = p => vicContains(p) ? 'vic' : nswContains(p) ? 'nsw' : qldContains(p) ? 'qld' : canadaContains(p) ? 'canada' : 'world';
  // Only real ownership edges count; the world mask repeats every edge.
  const boundaries=Object.entries(indexes).filter(([region])=>region!=='world').map(([,index])=>index);
  const crosses = box => boundaries.some(index=>index(box).length>0);
  const remember = (cache, key, value) => { cache.delete(key); cache.set(key, value); if (cache.size > 128) cache.delete(cache.keys().next().value); return value; };
  function classify(box) {
    const centerRegion = owner([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]);
    // For any region other than the center's owner, positive overlap requires
    // one of its boundary segments inside the rectangle. This also finds tiny
    // enclosed islands and holes that corner/center sampling alone would miss.
    const regions = Object.keys(masks).filter(region => region === centerRegion || indexes[region](box).some(edge => crossesInterior(edge, box)));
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
  function regionRasterMask(region, tile, size = 256) {
    if (!Object.hasOwn(masks, region) || !parseTile(tile, 22) || !Number.isInteger(size) || size < 1 || size > 512) throw new Error('Invalid regional raster mask');
    const result = new Uint8Array(size * size), coverage = regionCoverage(tile);
    if (!coverage.regions.includes(region)) return result;
    if (coverage.region === region) return result.fill(1);
    const n = 2 ** tile.z, box = [tile.x / n, tile.y / n, (tile.x + 1) / n, (tile.y + 1) / n];
    const edges = indexes[region](box), cell = 1 / (n * size);
    // Scan pixel centres with indexed local edges. The same half-open crossing
    // rule for both states gives every pixel one owner (including holes), with
    // no polygon Boolean or repeated full-coast scan on the HTTP thread.
    for (let row = 0; row < size; row++) {
      const y = box[1] + (row + 0.5) * cell, x0 = box[0] + 0.5 * cell;
      const crossings = edges.filter(({a,b}) => (a[1] > y) !== (b[1] > y))
        .map(({a,b}) => a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]))
        .filter(x => x > x0 && x < box[2]).sort((a,b) => a - b);
      let inside = owner([x0, y]) === region, next = 0;
      for (let col = 0; col < size; col++) {
        const x = box[0] + (col + 0.5) * cell;
        while (next < crossings.length && crossings[next] <= x) { inside = !inside; next++; }
        result[row * size + col] = inside ? 1 : 0;
      }
    }
    return result;
  }
  function localMask(region, tile, scope, extent) {
    const n = 2 ** tile.z, standard = [(tile.x - 1) / n, (tile.y - 1) / n, (tile.x + 2) / n, (tile.y + 2) / n];
    const normal = scope[0] >= standard[0] && scope[1] >= standard[1] && scope[2] <= standard[2] && scope[3] <= standard[3];
    const key = `${tile.z}/${tile.x}/${tile.y}`, box = normal ? standard : scope;
    let cached = normal && maskCache.get(key);
    if (!cached) {
      // Cache detailed masks per buffered tile. Coverage checks above only
      // query indexed edges and never construct polygons for interior tiles.
      cached = { compiled: new Map() };
      if (normal) { maskCache.set(key,cached); const retained=cached; geometryCache.retain(cached,()=>{if(maskCache.get(key)===retained)maskCache.delete(key);}); }
    } else geometryCache.touch(cached);
    const compiledKey = `${region}/${extent}`;
    if (!cached.compiled.has(compiledKey)) {
      if (!cached[region]) {
        cached[region] = clipMaskRectangle(masks[region], box);
        // Conservative accounting includes ring/point arrays. Shared points
        // may be counted twice; this evicts early rather than undercounting.
        geometryCache.add(cached, 128 + maskPoints(cached[region]) * 96);
      }
      const mask = cached[region].map(rings => rings.map(ring => ring.map(p => [(p[0] * n - tile.x) * extent, (p[1] * n - tile.y) * extent])));
      const subsets = new Map(), pointCount = mask.reduce((total, rings) => total + rings.reduce((n, ring) => n + ring.length, 0), 0);
      function subset(step, x, y) {
        if (step >= extent) return mask;
        const key = `${step}/${x}/${y}`;
        if (!subsets.has(key)) {
          const parent = subset(step * 2, Math.floor(x / 2), Math.floor(y / 2));
          // Three cells include the entire feature box plus a margin. Clipping
          // the parent once amortizes a detailed coastline over nearby small
          // islands instead of sweeping the whole coast for every polygon.
          const box = [(x - 1) * step, (y - 1) * step, (x + 2) * step, (y + 2) * step];
          const value = parent.length ? clipMaskRectangle(parent, box) : [];
          subsets.set(key, value); geometryCache.add(cached, 64 + maskPoints(value) * 96);
          if (subsets.size > 64) subsets.delete(subsets.keys().next().value);
        }
        return subsets.get(key);
      }
      const maskFor = box => {
        if (pointCount < 512) return mask;
        const span = Math.max(box[2] - box[0], box[3] - box[1], extent / 512);
        const step = extent * 2 ** Math.ceil(Math.log2(span / extent));
        return subset(step, Math.floor((box[0] + box[2]) / (2 * step)), Math.floor((box[1] + box[3]) / (2 * step)));
      };
      cached.compiled.set(compiledKey, { mask, maskFor, edgesFor: mask.length ? edgeIndex(mask, bounds(mask.flat(2))) : null });
      // Indexed edges retain bounding boxes, grid buckets and point references.
      geometryCache.add(cached, 128 + pointCount * 384);
      if (cached.compiled.size > 8) cached.compiled.delete(cached.compiled.keys().next().value);
    }
    return cached.compiled.get(compiledKey);
  }
  // The Esri World style uses _symbol 0 (international) and 6 (disputed
  // international). Let these strokes straddle Canada’s ownership edge.
  function worldCountrySymbols(entries) {
    const index = entries.filter(f => f.key === 26).findIndex(f => f.body.toString('utf8') === '_symbol');
    if (index < 0) return () => false;
    const values = entries.filter(f => f.key === 34).map(f => {
      const value = fields(f.body).find(v => [32, 40, 48].includes(v.key));
      if (!value) return null;
      const n = varint(value.body, { pos: 0 });
      return value.key === 48 ? (n % 2 ? -(n + 1) / 2 : n / 2) : n;
    });
    return props => props.filter(f => f.key === 18).some(f => {
      const cursor = { pos: 0 };
      while (cursor.pos < f.body.length) {
        const key = varint(f.body, cursor), value = values[varint(f.body, cursor)];
        if (key === index && (value === 0 || value === 6)) return true;
      }
      return false;
    });
  }
  function transform(bytes, region, tile) {
    if (!Object.hasOwn(masks, region)) throw new Error('Unknown vector region');
    if (!parseTile(tile, 22)) throw new Error('Invalid regional tile coordinates');
    const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes, { maxOutputLength: 32 * 1024 * 1024 }) : bytes;
    if (raw.length > 32 * 1024 * 1024) throw new Error('Vector tile exceeds clipping limit');
    let changed = false;
    const output = fields(raw).map(field => {
      if (field.key !== 26) return field.raw;
      let entries = fields(field.body);
      const extentField = entries.find(f => f.key === 40), extent = extentField ? varint(extentField.body, { pos: 0 }) : 4096;
      if (!Number.isSafeInteger(extent) || extent < 1 || extent > MAX_MVT_COORDINATE) throw new Error('Invalid MVT extent');
      const features = new Map(), allPoints = [], keptBorders = new Set();
      const name = entries.find(f => f.key === 10)?.body.toString('utf8');
      const canadaWaterLabels = region === 'canada' && name === CANADA_WATER_LABEL_LAYER;
      const remoteLabels = new Set();
      const isWorldCountry = region === 'world' && masks.canada?.length
        && name === 'Boundary line'
        ? worldCountrySymbols(entries) : () => false;
      for (const f of entries) if (f.key === 18) {
        const props = fields(f.body), typeField = props.find(p => p.key === 24), type = typeField && varint(typeField.body, { pos: 0 }), geometry = props.filter(p => p.key === 34);
        if (![1, 2, 3].includes(type) || geometry.length !== 1) throw new Error('Regional clipping requires valid typed MVT geometry');
        if (type === 2 && isWorldCountry(props)) { keptBorders.add(f); continue; }
        if (canadaWaterLabels && type === 1 && remoteWaterLabelOrigin(geometry[0].body, tile, extent)) {
          remoteLabels.add(f); continue;
        }
        const paths = decodeGeometry(geometry[0].body, type);
        for (const line of paths) for (const point of line) allPoints.push(point);
        features.set(f, { props, type, paths });
      }
      if (remoteLabels.size) {
        changed = true;
        entries = entries.filter(f => !remoteLabels.has(f));
      }
      const intactLayer = () => remoteLabels.size
        ? (features.size ? message(26, Buffer.concat(entries.map(f => f.raw))) : Buffer.alloc(0))
        : field.raw;
      if (!allPoints.length) return intactLayer();
      // QTopo is the automatic map's sole common-border stroke. Its native
      // survey line can lie on either side of the ABS ownership edge; clipping
      // that line produces alternating gaps. Keep this one LINE layer whole,
      // while every land/water/road/contour feature retains ordinary ownership.
      if (region === 'qld' && name === 'State Border'
          && [...features.values()].every(feature => feature.type === 2)) return field.raw;
      const n = 2 ** tile.z, scale = n * extent;
      const global = p => [(tile.x + p[0] / extent) / n, (tile.y + p[1] / extent) / n];
      const box = bounds(allPoints), globalBox = [...global([box[0], box[1]]), ...global([box[2], box[3]])];
      // Give point/axis-aligned line collections a positive-area query box.
      const epsilon = Math.max(0.01 / scale, Number.EPSILON * Math.max(1, ...globalBox.map(Math.abs)));
      const scope = [globalBox[0] - epsilon, globalBox[1] - epsilon, globalBox[2] + epsilon, globalBox[3] + epsilon];
      const borderOnly = () => keptBorders.size
        ? message(26, Buffer.concat(entries.filter(f => f.key !== 18 || keptBorders.has(f)).map(f => f.raw)))
        : Buffer.alloc(0);
      if (!crosses(scope)) {
        if (owner(global(allPoints[0])) === region) return intactLayer();
        changed = true; return borderOnly();
      }
      changed = true;
      const { mask: clippedMask, edgesFor, maskFor } = localMask(region, tile, scope, extent);
      if (!clippedMask.length) return borderOnly();
      const owns = p => owner(global(p)) === region;
      let count = keptBorders.size;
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
        let clipped;
        if (type === 1) clipped = paths.filter(line => owns(line[0]));
        else if (type === 2) clipped = clipLines(paths, edgesFor, owns);
        else {
          clipped = []; const batches = new Map();
          // Low-zoom features collect hundreds of distant islands. Test each
          // part, then intersect nearby boundary parts together so neither the
          // whole coastline nor the same local cell is swept per island.
          for (const part of groupedPolygons(paths)) {
            const box = bounds(part.flat());
            if (!edgesFor(box).length) { if (owns(part[0][0])) clipped.push(...part); continue; }
            const mask = maskFor(box);
            if (!batches.has(mask)) batches.set(mask, []);
            batches.get(mask).push(part);
          }
          for (const [mask, parts] of batches) clipped.push(...roundedPolygons(polygon.intersection(parts, mask)));
        }
        if (!clipped.length) return [];
        count++;
        return [message(18, Buffer.concat(props.map(p => p.key === 34 ? message(34, encodeGeometry(clipped, type)) : p.raw)))];
      });
      return count ? message(26, Buffer.concat(layer)) : Buffer.alloc(0);
    });
    return changed ? Buffer.concat(output) : bytes;
  }
  return { regionCoverage, regionRasterMask, transform };
}
function createMaskClipper(masks, { revision, levels = [], geometryCacheBytes }) {
  const contexts = new Map(), resultCache = new Map(); let resultBytes = 0;
  const geometryCache = createGeometryCache(geometryCacheBytes);
  const context = index => {
    if (!contexts.has(index)) contexts.set(index, createClipGeometry(index < 0 ? masks : levels[index].masks, { geometryCache }));
    return contexts.get(index);
  };
  function clipRegionTile(bytes, region, tile, { detailZoom = null } = {}) {
    if (!Object.hasOwn(masks, region)) throw new Error('Unknown vector region');
    if (!parseTile(tile, 22)) throw new Error('Invalid regional tile coordinates');
    if (detailZoom !== null && (!Number.isInteger(detailZoom) || detailZoom < 0 || detailZoom > 22)) throw new Error('Invalid regional display zoom');
    const level = detailZoom === null ? -1 : levels.findIndex(level => detailZoom <= level.maxZoom);
    const key = `${region}/${tile.z}/${tile.x}/${tile.y}/${level}/${hash(bytes)}`;
    if (resultCache.has(key)) { const result = resultCache.get(key); resultCache.delete(key); resultCache.set(key, result); return result; }
    const result = context(level).transform(bytes, region, tile);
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
  return { clipRegionTile, regionCoverage: (...args) => context(-1).regionCoverage(...args),
    regionRasterMask: (...args) => context(-1).regionRasterMask(...args), regionRevision: revision,
    get geometryCacheStats() { return geometryCache.stats; } };
}
const regionPath = path.join(__dirname, '../assets/basemap-regions.geojson');
const preparedPath = path.join(__dirname, '../assets/basemap-region-masks.json.gz');
const MASK_VERSION = 3, MASK_ALGORITHM = 'regional-mask-v6';
const MASK_LEVELS = [5, 8, 11], MASK_DISPLAY_ERROR = .25;
const regionDetailTier = detail => detail === null ? null : MASK_LEVELS.find(max => detail <= max) ?? null;
// Derive Victoria from the existing ABS land input without rewriting the
// independently editable regional coverage file. Other excluded states are
// not regional sources and don't affect this mask checksum.
function victoriaFor(sourcePath) {
  if (path.resolve(sourcePath) !== regionPath) return null;
  const excluded = JSON.parse(fs.readFileSync(path.join(__dirname, '../assets/basemap-land-exclusions.geojson')));
  const victoria=excluded.features.find(f => f.properties?.state_code_2021 === '2' && f.properties?.qtopoExclude === 'state');
  if (!victoria) throw new Error('Missing ABS Victoria land boundary');
  return victoria.geometry;
}
function sourceIdentity(bytes,vic) {
  const canonical = vic ? Buffer.concat([bytes,Buffer.from('\n'),Buffer.from(JSON.stringify(vic))]) : bytes;
  return {sourceSha256:createHash('sha256').update(canonical).digest('hex'),
    regionRevision:hash(Buffer.concat([Buffer.from(`${MASK_ALGORITHM}/`),canonical]))};
}
const regionRevision = sourceIdentity(fs.readFileSync(regionPath),victoriaFor(regionPath)).regionRevision;
const rebuildMessage = 'Run node scripts/build-region-masks.js to rebuild assets/basemap-region-masks.json.gz.';

// Simplify each shared arc once. Independent ring simplification would move
// the two sides of a state border differently. Junctions remain fixed, and
// every mask reuses exactly the same retained vertices along each arc.
function sharedArcSimplifier(masks) {
  const points = [], vertices = [], pointIds = new Map(), edges = [], edgeIds = new Map();
  const pointId = point => {
    const key = `${point[0]},${point[1]}`;
    if (!pointIds.has(key)) { pointIds.set(key, points.length); points.push(point); vertices.push([]); }
    return pointIds.get(key);
  };
  const ringsByRegion = Object.fromEntries(Object.entries(masks).map(([region, polygons], regionIndex) => [region, polygons.map(rings => rings.map(ring => {
    const ids = ring.slice(0, -1).map(pointId);
    for (let i = 0; i < ids.length; i++) {
      const a = ids[i], b = ids[(i + 1) % ids.length]; if (a === b) continue;
      const key = `${Math.min(a, b)}/${Math.max(a, b)}`;
      let id = edgeIds.get(key);
      if (id === undefined) { id = edges.length; edgeIds.set(key, id); edges.push({ a, b, owners: 0 }); vertices[a].push(id); vertices[b].push(id); }
      edges[id].owners |= 1 << regionIndex;
    }
    return ids;
  }))]));
  const junction = vertices.map(links => links.length !== 2 || edges[links[0]].owners !== edges[links[1]].owners);
  const visited = new Uint8Array(edges.length), arcs = [];
  const trace = (start, edgeId) => {
    const arc = [start]; let at = start;
    while (!visited[edgeId]) {
      visited[edgeId] = 1; const edge = edges[edgeId]; at = edge.a === at ? edge.b : edge.a; arc.push(at);
      if (junction[at]) break;
      edgeId = vertices[at].find(id => id !== edgeId);
    }
    if (arc[0] === arc.at(-1)) {
      let far = 1, maximum = -1;
      for (let i = 1; i < arc.length - 1; i++) {
        const distance = (points[arc[i]][0] - points[start][0]) ** 2 + (points[arc[i]][1] - points[start][1]) ** 2;
        if (distance > maximum) { maximum = distance; far = i; }
      }
      arcs.push(arc.slice(0, far + 1), arc.slice(far));
    } else arcs.push(arc);
  };
  for (let at = 0; at < vertices.length; at++) if (junction[at]) for (const edgeId of vertices[at]) if (!visited[edgeId]) trace(at, edgeId);
  for (let edgeId = 0; edgeId < edges.length; edgeId++) if (!visited[edgeId]) trace(edges[edgeId].a, edgeId);
  const squaredDistance = (p, a, b) => {
    const x = b[0] - a[0], y = b[1] - a[1], length = x * x + y * y;
    const t = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / length)) : 0;
    return (p[0] - a[0] - t * x) ** 2 + (p[1] - a[1] - t * y) ** 2;
  };
  return tolerance => {
    const keep = new Uint8Array(points.length), limit = tolerance ** 2;
    for (const arc of arcs) {
      keep[arc[0]] = keep[arc.at(-1)] = 1;
      const work = [[0, arc.length - 1]];
      while (work.length) {
        const [first, last] = work.pop(); let far = -1, maximum = limit;
        for (let i = first + 1; i < last; i++) {
          const distance = squaredDistance(points[arc[i]], points[arc[first]], points[arc[last]]);
          if (distance > maximum) { maximum = distance; far = i; }
        }
        if (far >= 0) { keep[arc[far]] = 1; work.push([first, far], [far, last]); }
      }
    }
    // Retain even subpixel islands/holes as nondegenerate rings. Adding a
    // shared vertex cannot increase the simplification error on either side.
    for (const rings of Object.values(ringsByRegion).flat()) for (const ring of rings) {
      const retained = ring.filter(id => keep[id]);
      if (retained.length < 3) {
        let candidate, maximum = -1;
        for (const id of ring) if (!keep[id]) {
          const distance = squaredDistance(points[id], points[retained[0]], points[retained[1]]);
          if (distance > maximum) { maximum = distance; candidate = id; }
        }
        if (candidate !== undefined) keep[candidate] = 1;
      }
    }
    const simplified = Object.fromEntries(Object.entries(ringsByRegion).map(([region, polygons]) => [region, polygons.map(rings => rings.map(ring => {
      const result = ring.filter(id => keep[id]).map(id => points[id]); result.push(result[0]); return result;
    }))]));
    // Normalize any subpixel self-contact and derive one exclusive partition.
    if(simplified.vic) {
      const {world,...regions}=simplified;
      return partitionVictoria(regions);
    }
    const nsw = polygon.union(simplified.nsw), qld = polygon.difference(polygon.union(simplified.qld), nsw);
    const regions={nsw,qld};
    if(simplified.canada)regions.canada=polygon.union(simplified.canada);
    return { ...regions, world: polygon.difference(rect([0, 0, 1, 1]), ...Object.values(regions)) };
  };
}

// Used by the reproducible build script only. Production never projects or
// performs whole-state Boolean operations; each worker loads these same masks.
function buildRegionMaskAsset(sourceBytes,{sourcePath=regionPath}={}) {
  const source = JSON.parse(sourceBytes.toString('utf8'));
  if (source.type !== 'FeatureCollection' || !Array.isArray(source.features)) throw new Error('Regional source must be a FeatureCollection');
  const region = id => ({ type: 'FeatureCollection', features: source.features.filter(f => f.properties?.region === id) });
  const nsw = region('nsw'), qld = region('qld');
  if (!nsw.features.length || !qld.features.length) throw new Error('Regional source must contain NSW and Queensland');
  const canada=region('canada'), vic=region('vic'), victoria=victoriaFor(sourcePath);
  const masks = normalizedMasks({ nsw, qld, vic:victoria || (vic.features.length ? vic : null), canada:canada.features.length?canada:null }), simplify = sharedArcSimplifier(masks);
  const levels = MASK_LEVELS.map(maxZoom => {
    // Allow the tile to grow through the next fractional camera zoom. The
    // error is measured in MapLibre's 512 logical display pixels, not MVT units.
    const tolerance = MASK_DISPLAY_ERROR / (512 * 2 ** (maxZoom + 1));
    return { maxZoom, tolerance, masks: simplify(tolerance) };
  });
  return { version: MASK_VERSION, algorithm: MASK_ALGORITHM, ...sourceIdentity(sourceBytes,victoria), maxDisplayErrorPixels: MASK_DISPLAY_ERROR, levels, masks };
}
function validatePreparedMasks(masks) {
  if (!masks || !['nsw','qld','world'].every(id=>Object.hasOwn(masks,id)) || Object.keys(masks).some(id=>!['nsw','qld','vic','canada','world'].includes(id))) throw new Error('Missing normalized regional masks');
  let points = 0;
  for (const polygons of Object.values(masks)) {
    if (!Array.isArray(polygons) || !polygons.length) throw new Error('Empty normalized regional mask');
    for (const rings of polygons) {
      if (!Array.isArray(rings) || !rings.length) throw new Error('Invalid normalized polygon');
      for (const ring of rings) {
        if (!Array.isArray(ring) || ring.length < 4 || !equal(ring[0], ring.at(-1))) throw new Error('Invalid normalized ring');
        points += ring.length;
        if (points > 1000000) throw new Error('Normalized regional masks exceed the point limit');
        for (const p of ring) if (!Array.isArray(p) || p.length !== 2 || !p.every(v => Number.isFinite(v) && v >= 0 && v <= 1)) throw new Error('Invalid normalized coordinate');
      }
    }
  }
}
function loadPreparedRegionClipper({ sourcePath = regionPath, maskPath = preparedPath } = {}) {
  let prepared, identity;
  try {
    identity = sourceIdentity(fs.readFileSync(sourcePath),victoriaFor(sourcePath));
    const compressed = fs.readFileSync(maskPath);
    if (compressed.length > 12 * 1024 ** 2) throw new Error('Prepared regional masks exceed the compressed size limit');
    prepared = JSON.parse(gunzipSync(compressed, { maxOutputLength: 32 * 1024 ** 2 }));
    if (prepared.version !== MASK_VERSION || prepared.algorithm !== MASK_ALGORITHM) throw new Error('Prepared regional mask format is stale');
    if (prepared.sourceSha256 !== identity.sourceSha256 || prepared.regionRevision !== identity.regionRevision) throw new Error('Prepared regional mask source checksum does not match');
    validatePreparedMasks(prepared.masks);
    if (prepared.maxDisplayErrorPixels !== MASK_DISPLAY_ERROR || !Array.isArray(prepared.levels) || prepared.levels.length !== MASK_LEVELS.length) throw new Error('Invalid regional mask detail levels');
    for (let i = 0; i < MASK_LEVELS.length; i++) {
      const level = prepared.levels[i];
      if (level.maxZoom !== MASK_LEVELS[i] || level.tolerance !== MASK_DISPLAY_ERROR / (512 * 2 ** (level.maxZoom + 1))) throw new Error('Invalid regional mask tolerance');
      validatePreparedMasks(level.masks);
    }
  } catch (error) {
    throw new Error(`Could not load prepared regional masks: ${error.message}. ${rebuildMessage}`, { cause: error });
  }
  return createMaskClipper(prepared.masks, { hasQld: true, revision: identity.regionRevision, levels: prepared.levels });
}
let defaults;
function defaultClipper() {
  defaults ||= loadPreparedRegionClipper();
  return defaults;
}
module.exports = {
  clipRegionTile: (...args) => defaultClipper().clipRegionTile(...args),
  regionCoverage: (...args) => defaultClipper().regionCoverage(...args),
  regionRasterMask: (...args) => defaultClipper().regionRasterMask(...args),
  geometryCacheStats: () => defaultClipper().geometryCacheStats,
  regionDetailTier,
  clipMaskRectangle,
  regionRevision, createRegionClipper, QLD_BOUNDS, buildRegionMaskAsset, loadPreparedRegionClipper,
};
