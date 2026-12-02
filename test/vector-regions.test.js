const { test } = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync, gunzipSync } = require('node:zlib');
const polygon = require('polygon-clipping');
const { createRegionClipper, regionCoverage, regionRevision, QLD_BOUNDS } = require('../lib/vector-regions');
const coordinate = ([x, y]) => [x / 100 * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 100))) * 180 / Math.PI];
const ring = (x1, y1, x2, y2) => [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]];
const nsw = { type: 'MultiPolygon', coordinates: [
  [ring(40, 40, 80, 80).map(coordinate), ring(50, 50, 60, 60).reverse().map(coordinate)],
  [ring(85, 85, 90, 90).map(coordinate)],
] };
const qldBounds = [coordinate([20, 60])[0], coordinate([20, 60])[1], coordinate([70, 10])[0], coordinate([70, 10])[1]];
const { clipRegionTile } = createRegionClipper({ nsw, qldBounds });
const tile = { z: 0, x: 0, y: 0 };
async function fixture(features, name = 'mixed') {
  const { PbfWriter, PbfReader } = await import('pbf'), { VectorTile } = await import('@mapbox/vector-tile');
  const writer = new PbfWriter();
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, name); layer.writeVarintField(15, 2); layer.writeVarintField(5, 100);
    layer.writeStringField(3, 'name'); layer.writeMessage(4, (_, v) => v.writeStringField(1, 'retained'));
    for (const f of features) layer.writeMessage(2, (_, feature) => {
      feature.writeVarintField(1, f.id); feature.writePackedVarint(2, [0, 0]); feature.writeVarintField(3, f.type);
      let x = 0, y = 0; const geometry = [];
      const point = p => { for (const d of [p[0] - x, p[1] - y]) geometry.push(d < 0 ? -2 * d - 1 : 2 * d); [x, y] = p; };
      if (f.type === 1) { geometry.push(f.paths.length * 8 + 1); for (const p of f.paths) point(p[0]); }
      else for (const p of f.paths) {
        const path = f.type === 3 ? p.slice(0, -1) : p;
        geometry.push(9); point(path[0]); geometry.push((path.length - 1) * 8 + 2);
        for (const vertex of path.slice(1)) point(vertex);
        if (f.type === 3) geometry.push(15);
      }
      feature.writePackedVarint(4, geometry);
    });
  });
  return { bytes: Buffer.from(writer.finish()), decode: b => new VectorTile(new PbfReader(b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b)) };
}
const paths = f => f.loadGeometry().map(line => line.map(p => [p.x, p.y]));
const features = (vt, name = 'mixed') => vt.layers[name] ? Array.from({ length: vt.layers[name].length }, (_, i) => vt.layers[name].feature(i)) : [];
function groups(f) {
  const result = [];
  for (const r of paths(f)) {
    if (signedArea(r) > 0) result.push([r]); else result.at(-1).push(r);
  }
  return result;
}
const signedArea = r => r.slice(1).reduce((sum, p, i) => sum + r[i][0] * p[1] - p[0] * r[i][1], 0) / 2;

test('points and crossing paths have exclusive regional ownership, including holes and shared boundaries', async () => {
  const { bytes, decode } = await fixture([
    { id: 1, type: 2, paths: [[[10, 55], [95, 55]]] },
    { id: 2, type: 1, paths: [[[10, 55]], [[30, 55]], [[45, 55]], [[55, 55]], [[65, 55]], [[40, 55]], [[50, 55]]] },
    { id: 3, type: 2, paths: [[[40, 42], [40, 48]]] },
  ]);
  const clipped = Object.fromEntries(['qld', 'nsw', 'world'].map(region => [region, features(decode(clipRegionTile(bytes, region, tile)))]));
  assert.deepEqual(paths(clipped.qld[0]), [[[20, 55], [40, 55]], [[50, 55], [60, 55]]]);
  assert.deepEqual(paths(clipped.nsw[0]), [[[40, 55], [50, 55]], [[60, 55], [80, 55]]]);
  assert.deepEqual(paths(clipped.world[0]), [[[10, 55], [20, 55]], [[80, 55], [95, 55]]]);
  assert.deepEqual(paths(clipped.qld[1]), [[[30, 55]], [[55, 55]]]);
  assert.deepEqual(paths(clipped.nsw[1]), [[[45, 55]], [[65, 55]], [[40, 55]], [[50, 55]]]);
  assert.deepEqual(paths(clipped.world[1]), [[[10, 55]]]);
  assert.equal(clipped.nsw.at(-1).id, 3);
  assert.ok(!clipped.qld.some(f => f.id === 3)); assert.ok(!clipped.world.some(f => f.id === 3));
  for (const f of Object.values(clipped).flat()) assert.equal(f.properties.name, 'retained');
  assert.deepEqual(clipRegionTile(gzipSync(bytes), 'nsw', tile), clipRegionTile(bytes, 'nsw', tile));
});

test('polygon intersection retains holes and disjoint parts with valid MVT winding and no overlapping area', async () => {
  const { bytes, decode } = await fixture([{ id: 7, type: 3, paths: [ring(10, 10, 90, 90)] }], 'water');
  const output = Object.fromEntries(['qld', 'nsw', 'world'].map(region => [region, features(decode(clipRegionTile(bytes, region, tile)), 'water')[0]]));
  const area = f => paths(f).reduce((n, r) => n + signedArea(r), 0);
  assert.equal(area(output.nsw), 1525); assert.equal(area(output.qld), 2000); assert.equal(area(output.world), 2875);
  assert.equal(groups(output.nsw).length, 2); assert.equal(groups(output.nsw)[0].length, 2, 'island hole is not filled');
  for (const [a, b] of [['qld', 'nsw'], ['qld', 'world'], ['nsw', 'world']]) assert.deepEqual(polygon.intersection(groups(output[a]), groups(output[b])), []);
  for (const f of Object.values(output)) { assert.equal(f.id, 7); assert.equal(f.properties.name, 'retained'); }
});

test('buffered geometry crosses the mask even when the unbuffered tile is entirely in one region', async () => {
  // World z2/x0/y0 is wholly outside these masks, but a buffered line extends
  // east and south into QLD. The clip must inspect geometry, not tile midpoint.
  const { bytes, decode } = await fixture([{ id: 1, type: 2, paths: [[[40, 80], [140, 80]]] }]);
  const region = { z: 2, x: 0, y: 0 };
  assert.deepEqual(paths(features(decode(clipRegionTile(bytes, 'world', region)))[0]), [[[40, 80], [80, 80]]]);
  assert.deepEqual(paths(features(decode(clipRegionTile(bytes, 'qld', region)))[0]), [[[80, 80], [140, 80]]]);
});

test('interior tiles remain byte-identical; empty regions, invalid requests and damaged MVT are handled explicitly', async () => {
  const { bytes } = await fixture([{ id: 1, type: 1, paths: [[[30, 20]]] }]);
  assert.strictEqual(clipRegionTile(bytes, 'qld', tile), bytes);
  const zipped = gzipSync(bytes); assert.strictEqual(clipRegionTile(zipped, 'qld', tile), zipped);
  assert.equal(clipRegionTile(bytes, 'nsw', tile).length, 0);
  assert.throws(() => clipRegionTile(bytes, 'other', tile), /Unknown/);
  assert.throws(() => clipRegionTile(bytes, 'qld', { z: 30, x: 0, y: 0 }), /Invalid/);
  assert.throws(() => clipRegionTile(bytes.subarray(0, bytes.length - 1), 'qld', tile), /Truncated/);
});

test('cached transforms are isolated by source content, tile coordinates and region', async () => {
  const first = await fixture([{ id: 11, type: 2, paths: [[[10, 55], [95, 55]]] }]);
  const second = await fixture([{ id: 12, type: 2, paths: [[[10, 55], [95, 55]]] }]);
  const initial = clipRegionTile(first.bytes, 'qld', tile);
  assert.strictEqual(clipRegionTile(Buffer.from(first.bytes), 'qld', tile), initial);
  const changed = clipRegionTile(second.bytes, 'qld', tile);
  assert.equal(features(second.decode(changed))[0].id, 12);
  assert.notDeepEqual(clipRegionTile(first.bytes, 'nsw', tile), initial);
  assert.notDeepEqual(clipRegionTile(first.bytes, 'qld', { z: 2, x: 0, y: 0 }), initial);
});

test('production footprint covers Queensland, NSW and the rest of the world without a midpoint switch', () => {
  const tileAt = (lon, lat, z = 10) => ({ z, x: Math.floor((lon + 180) / 360 * 2 ** z), y: Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z) });
  assert.equal(regionCoverage(tileAt(153.03, -27.47)).region, 'qld');
  assert.equal(regionCoverage(tileAt(151.2, -33.8)).region, 'nsw');
  assert.equal(regionCoverage(tileAt(-126.3, 52.2)).region, 'world');
  assert.equal(regionCoverage(tile).region, 'border');
  assert.deepEqual(new Set(regionCoverage(tile).regions), new Set(['qld', 'nsw', 'world']));
  assert.match(regionRevision, /^[a-f0-9]{20}$/);
});

// Independent oracle: the previous coverage implementation constructed the
// Boolean intersection and measured its area. Keep that expensive operation in
// tests to verify the lightweight request-time predicate against real geometry.
function coverageOracle(geometry, qldBounds) {
  const project = ([lon, lat]) => [(lon + 180) / 360, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2];
  const rectangle = box => [[ring(...box)]];
  const geometries = geometry.type === 'FeatureCollection' ? geometry.features.map(feature => feature.geometry) : [geometry.type === 'Feature' ? geometry.geometry : geometry];
  const nswPolygons = geometries.flatMap(g => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map(rings => rings.map(points => points.map(project))));
  const qld = [...project([qldBounds[0], qldBounds[3]]), ...project([qldBounds[2], qldBounds[1]])];
  const masks = { nsw: polygon.union(nswPolygons), qld: polygon.difference(rectangle(qld), nswPolygons) };
  masks.world = polygon.difference(rectangle([0, 0, 1, 1]), masks.nsw, masks.qld);
  // Subtract the first vertex before calculating area, as production did, so a
  // tiny positive sliver is not lost to subtracting two large absolute terms.
  const area = points => points.slice(1).reduce((sum, p, i) => sum + (points[i][0] - points[0][0]) * (p[1] - points[0][1]) - (p[0] - points[0][0]) * (points[i][1] - points[0][1]), 0);
  return (tile, buffer = 0) => {
    const n = 2 ** tile.z, box = rectangle([(tile.x - buffer) / n, (tile.y - buffer) / n, (tile.x + 1 + buffer) / n, (tile.y + 1 + buffer) / n]);
    const regions = Object.keys(masks).filter(region => polygon.intersection(masks[region], box).some(rings => Math.abs(area(rings[0])) > 0));
    return { region: regions.length === 1 ? regions[0] : 'border', regions };
  };
}

test('coverage matches polygon intersections through holes, disjoint islands, QLD edges and buffered world tiles', () => {
  const clipper = createRegionClipper({ nsw, qldBounds }), expected = coverageOracle(nsw, qldBounds);
  const cases = [
    [{ z: 6, x: 33, y: 33 }, 0, ['qld']], // Wholly inside the NSW hole.
    [{ z: 6, x: 55, y: 55 }, 0, ['nsw']], // A disjoint NSW island outside QLD.
    [{ z: 4, x: 3, y: 3 }, 0, ['qld', 'world']],
    [{ z: 6, x: 51, y: 49 }, 0, ['nsw', 'world']],
    [{ z: 0, x: 0, y: 0 }, 4, ['nsw', 'qld', 'world']],
    [{ z: 6, x: 0, y: 0 }, 4, ['world']],
  ];
  for (const [tile, buffer, regions] of cases) {
    const actual = clipper.regionCoverage(tile, { buffer });
    assert.deepEqual(actual, expected(tile, buffer), JSON.stringify({ tile, buffer })); assert.deepEqual(actual.regions, regions);
  }
  let seed = 17499;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let i = 0; i < 400; i++) {
    const z = 1 + Math.floor(random() * 7), n = 2 ** z, tile = { z, x: Math.floor(random() * n), y: Math.floor(random() * n) }, buffer = [0, 0.0625, 0.125, 1, 4][i % 5];
    assert.deepEqual(clipper.regionCoverage(tile, { buffer }), expected(tile, buffer), JSON.stringify({ tile, buffer }));
  }
});

test('coverage ignores boundary-only contact but detects enclosed boundaries missed by center and corner sampling', () => {
  const small = { type: 'Polygon', coordinates: [ring(40, 40, 41, 41).map(coordinate)] };
  const hole = { type: 'Polygon', coordinates: [ring(25, 25, 75, 75).map(coordinate), ring(30, 30, 31, 31).reverse().map(coordinate)] };
  const touching = { type: 'Polygon', coordinates: [[[50, 50], [75, 50], [50, 75], [50, 50]].map(coordinate)] };
  const diagonal = { type: 'Polygon', coordinates: [[[25, 75], [75, 25], [75, 75], [25, 75]].map(coordinate)] };
  for (const [mask, tile, regions] of [
    [small, { z: 2, x: 1, y: 1 }, ['nsw', 'qld']],
    [hole, { z: 2, x: 1, y: 1 }, ['nsw', 'qld']],
    [touching, { z: 1, x: 0, y: 0 }, ['qld', 'world']],
    [diagonal, { z: 2, x: 1, y: 1 }, ['qld']],
  ]) {
    const actual = createRegionClipper({ nsw: mask, qldBounds }).regionCoverage(tile);
    assert.deepEqual(actual, coverageOracle(mask, qldBounds)(tile)); assert.deepEqual(actual.regions, regions);
  }
});

test('production border coverage preserves exact render padding and runs without polygon Boolean operations', () => {
  const geometry = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '../assets/nsw-coverage.geojson'), 'utf8')), expected = coverageOracle(geometry, QLD_BOUNDS);
  const clipper = createRegionClipper({ nsw: geometry });
  const cases = [
    [{ z: 14, x: 15074, y: 9566 }, 64 / 1024], [{ z: 14, x: 15074, y: 9566 }, 64 / 512],
    ...[15162, 15163].flatMap(x => [9532, 9533].map(y => [{ z: 14, x, y }, 0])),
    [{ z: 14, x: 15155, y: 9537 }, 1], [{ z: 0, x: 0, y: 0 }, 0],
  ];
  const expectations = cases.map(([tile, buffer]) => expected(tile, buffer));
  assert.equal(expectations[0].region, 'qld'); assert.equal(expectations[1].region, 'border');
  const saved = Object.fromEntries(['intersection', 'union', 'difference'].map(key => [key, polygon[key]]));
  try {
    for (const key of Object.keys(saved)) polygon[key] = () => { throw new Error('Coverage must not construct polygons'); };
    for (let i = 0; i < cases.length; i++) assert.deepEqual(clipper.regionCoverage(cases[i][0], { buffer: cases[i][1] }), expectations[i]);
  } finally { Object.assign(polygon, saved); }
});
