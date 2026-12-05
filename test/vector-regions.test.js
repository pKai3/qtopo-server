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
const tileAt = (lon, lat, z = 17) => ({ z, x: Math.floor((lon + 180) / 360 * 2 ** z), y: Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z) });
async function fixture(features, name = 'mixed') {
  const { PbfWriter, PbfReader } = await import('pbf'), { VectorTile } = await import('@mapbox/vector-tile');
  const writer = new PbfWriter();
  writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, name); layer.writeVarintField(15, 2); layer.writeVarintField(5, 100);
    layer.writeStringField(3, 'name'); layer.writeMessage(4, (_, v) => v.writeStringField(1, 'retained'));
    layer.writeStringField(3, '_symbol');
    for (const value of [0,1,6]) layer.writeMessage(4, (_, v) => v.writeVarintField(4, value));
    for (const f of features) layer.writeMessage(2, (_, feature) => {
      feature.writeVarintField(1, f.id); feature.writePackedVarint(2, f.symbol === undefined ? [0, 0] : [0, 0, 1, [0,1,6].indexOf(f.symbol)+1]); feature.writeVarintField(3, f.type);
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

test('panning keeps retained regional masks within one weighted budget without changing output', async () => {
  const bounded=createRegionClipper({nsw,qldBounds,geometryCacheBytes:8192});
  const reference=createRegionClipper({nsw,qldBounds});
  for(let pass=0;pass<3;pass++)for(let x=0;x<4;x++)for(let y=0;y<4;y++) {
    const {bytes}=await fixture([{id:pass*16+x*4+y+1,type:3,paths:[ring(-20,-20,120,120)]}]);
    const tile={z:2,x,y};
    for(const region of ['qld','nsw','world'])assert.deepEqual(bounded.clipRegionTile(bytes,region,tile),reference.clipRegionTile(bytes,region,tile));
    assert.ok(bounded.geometryCacheStats.bytes<=8192);
  }
  assert.ok(bounded.geometryCacheStats.evictions>0,'a small budget actually evicts geometry across pan positions');
});

test('detailed masks clip dispersed multipart islands through bounded local subsets without losing holes or area', async () => {
  const boundary = Array.from({ length: 1201 }, (_, i) => [50 + 2 * Math.sin(i * Math.PI / 5), 20 + i * .05]);
  const state = [[...boundary, [80, 80], [80, 20], boundary[0]]];
  const stateGeometry = { type: 'Polygon', coordinates: state.map(r => r.map(coordinate)) };
  const clipper = createRegionClipper({ nsw: stateGeometry, qldBounds });
  const islands = Array.from({ length: 20 }, (_, i) => ring(46, 23 + i * 2, 54, 24 + i * 2));
  islands.push(ring(30, 30, 33, 33), ring(85, 30, 88, 33));
  const { bytes, decode } = await fixture([{ id: 1, type: 3, paths: islands }]);
  const qldMask = polygon.difference([[ring(20, 10, 70, 60)]], [state]);
  const masks = { nsw: [state], qld: qldMask, world: polygon.difference([[ring(0, 0, 100, 100)]], [state], qldMask) };
  for (const region of ['qld', 'nsw', 'world']) {
    const result = features(decode(clipper.clipRegionTile(bytes, region, tile)));
    const expected = polygon.intersection(islands.map(r => [r]), masks[region]);
    const expectedArea = expected.reduce((n, rings) => n + rings.reduce((m, r) => m + signedArea(r.map(p => p.map(Math.round))), 0), 0);
    const actualArea = result.reduce((n, f) => n + paths(f).reduce((m, r) => m + signedArea(r), 0), 0);
    assert.ok(Math.abs(actualArea - expectedArea) <= 1, `${region}: local subsets preserve the independently clipped multipart area`);
    assert.equal(result[0].id, 1); assert.equal(result[0].properties.name, 'retained');
  }
});

test('production footprint covers Queensland, NSW and the rest of the world without a midpoint switch', () => {
  assert.equal(regionCoverage(tileAt(152.98, -27.47)).region, 'qld');
  assert.equal(regionCoverage(tileAt(150.9, -33.7)).region, 'nsw');
  assert.equal(regionCoverage(tileAt(-126.3, 52.2)).region, 'canada');
  assert.equal(regionCoverage(tile).region, 'border');
  assert.deepEqual(new Set(regionCoverage(tile).regions), new Set(['qld', 'nsw', 'vic', 'canada', 'world']));
  assert.match(regionRevision, /^[a-f0-9]{20}$/);
});

test('native QTopo offshore coverage retains reefs and Torres islands while excluding PNG and neighbouring state land', async () => {
  const { createStateSelector } = await import('../public/preview.mjs');
  const data = JSON.parse(require('node:fs').readFileSync(require.resolve('../assets/basemap-regions.geojson'), 'utf8'));
  const selectState = createStateSelector(data);
  for (const [name, lng, lat, expected] of [
    ['Northern Territory west of 138', 137.9, -20, 'world'], ['Queensland east of 138', 138.1, -20, 'qld'],
    ['SA west of the southern step', 140.9, -27, 'world'], ['QLD east of the southern step', 141.1, -27, 'qld'],
    ['southern Papua New Guinea', 142.85, -9.1, 'world'], ['Torres Strait island', 142.219, -10.58, 'qld'],
    ['Daru island in PNG', 143.21, -9.08, 'world'],
    ['Boigu island', 142.22, -9.26, 'qld'], ['Saibai island', 142.70, -9.40, 'qld'],
    ['reef off Cairns', 146.27, -16.65, 'qld'], ['reef off Lizard Island', 145.7, -14.7, 'qld'],
    ['north of declared QLD coverage', 142.3, -8.95, 'world'],
    ['offshore south of declared NSW coverage', 150.5, -37.7, 'world'],
    ['east of Lord Howe source coverage', 159.5, -31.5, 'world'],
    ['native QTopo Coral Sea coverage', 155, -20, 'qld'], ['east of QLD source coverage', 162.8, -20, 'world'],
    ['Melbourne', 144.9, -37.8, 'vic'],
    ['Victoria south of the Murray', 145.63, -36, 'vic'], ['NSW north of the Murray', 145.63, -35.5, 'nsw'],
    ['SA west of NSW', 140.9, -33, 'world'], ['NSW east of SA', 141.1, -33, 'nsw'],
    ['Canberra', 149.13, -35.28, 'nsw'],
  ]) {
    assert.equal(regionCoverage(tileAt(lng, lat)).region, expected, name);
    // The legacy offshore-selector fixture contains only NSW and QLD, not
    // the separately loaded authoritative mainland Victoria mask.
    const legacy = expected === 'vic' ? 'world' : expected;
    assert.equal(selectState({ lng, lat }), legacy, `${name}: legacy browser selector`);
    assert.equal(selectState({ lng: lng + 360, lat }), legacy, `${name}: wrapped longitude`);
  }
  assert.deepEqual(new Set(regionCoverage(tileAt(138, -20, 14)).regions), new Set(['qld', 'world']));
});

test('Point Danger offshore ownership follows the native sea edge without an uncovered diagonal wedge', async () => {
  const { createStateSelector } = await import('../public/preview.mjs');
  const data = JSON.parse(require('node:fs').readFileSync(require.resolve('../assets/basemap-regions.geojson'), 'utf8'));
  const selectState = createStateSelector(data);
  // At z13 QTopo Seas stops at latitude -28.1644865. NSW's native sea
  // covers the southern samples, but the old Albers offshore chord assigned
  // them to QLD and clipped that NSW water away, exposing beige background.
  for (const lng of [153.57, 153.60, 153.70, 154.0]) {
    for (const [lat, expected] of [[-28.163, 'qld'], [-28.166, 'nsw']]) {
      assert.equal(selectState({ lng, lat }), expected, `${lng},${lat}: browser ownership`);
      assert.equal(regionCoverage(tileAt(lng, lat, 20)).region, expected, `${lng},${lat}: tile ownership`);
    }
  }
  for (const [lng, lat, expected] of [[153.54, -28.165, 'qld'], [153.55, -28.17, 'nsw']]) {
    assert.equal(selectState({ lng, lat }), expected, 'the Point Danger land border is retained');
  }
});

test('nonrectangular Queensland mask clips its coast and holes rather than the service extent', async () => {
  const qld = { type: 'MultiPolygon', coordinates: [
    [[[20, 10], [70, 10], [70, 40], [40, 40], [20, 20], [20, 10]].map(coordinate), ring(30, 15, 35, 20).reverse().map(coordinate)],
    [ring(80, 20, 85, 25).map(coordinate)],
  ] };
  const clipper = createRegionClipper({ nsw, qld });
  const { bytes, decode } = await fixture([{ id: 1, type: 2, paths: [[[10, 20], [90, 20]]] },
    { id: 2, type: 1, paths: [[[25, 30]], [[30, 25]], [[32, 17]], [[82, 22]]] }]);
  const output = Object.fromEntries(['qld', 'nsw', 'world'].map(region => [region, features(decode(clipper.clipRegionTile(bytes, region, tile)))]));
  assert.deepEqual(paths(output.qld[0]), [[[20, 20], [70, 20]], [[80, 20], [85, 20]]]);
  assert.deepEqual(paths(output.world[0]), [[[10, 20], [20, 20]], [[70, 20], [80, 20]], [[85, 20], [90, 20]]]);
  assert.deepEqual(paths(output.qld[1]), [[[30, 25]], [[82, 22]]]);
  assert.deepEqual(paths(output.world[1]), [[[25, 30]], [[32, 17]]]);
  assert.equal(output.nsw.length, 0);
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

test('legacy two-state border coverage preserves exact render padding and runs without polygon Boolean operations', () => {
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

test('automatic ownership uses Canadian cartography in Canada, not northern US or Alaska',()=>{
  const {regionCoverage,regionRasterMask}=require('../lib/vector-regions');
  function at(lon,lat,z=14){const n=2**z;return {z,x:Math.floor((lon+180)/360*n),y:Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n)};}
  for(const point of [[-123.12,49.28],[-114.07,51.05],[-79.38,43.65],[-83.03,42.3],[-63.56,44.646],[-53,47],[-95,74],[-140.9,64]])assert.equal(regionCoverage(at(...point)).region,'canada');
  for(const point of [[-123.18,49.30],[-123.148,49.309],[-123.15,49.313]])assert.equal(regionCoverage(at(...point)).region,'canada','Canadian coverage includes the native Vancouver shoreline and harbour');
  assert.equal(regionCoverage(at(-122.46,48.95)).region,'world','Canadian coverage must not claim the US border');

  for(const point of [[-122.34,47.61],[-114.30,48.20],[-83.12,42.36],[-149.9,61.2],[-123.071,48.984],[-83.045,42.333],[-141.1,64]])assert.equal(regionCoverage(at(...point)).region,'world');
  const seam=at(-116.18,49,12);
  assert.deepEqual(regionCoverage(seam).regions.sort(),['canada','world']);
  const ca=regionRasterMask('canada',seam),world=regionRasterMask('world',seam);
  assert.ok(ca.includes(1)&&world.includes(1));assert.ok(ca.every((value,i)=>value+world[i]===1));
});

test('Canadian border clips MVT even when neither Australian ownership edge is nearby',async()=>{
  const canada={type:'Polygon',coordinates:[ring(5,65,15,95).map(coordinate)]};
  const clipper=createRegionClipper({nsw,qldBounds,canada});
  const {bytes,decode}=await fixture([
    {id:1,type:3,paths:[ring(10,70,25,90)]},
    {id:2,type:2,paths:[[[25,75],[10,75]]]},
    {id:3,type:1,paths:[[[10,80]],[[25,80]]]},
  ]);
  const ours=features(decode(clipper.clipRegionTile(bytes,'canada',tile)));
  const other=features(decode(clipper.clipRegionTile(bytes,'world',tile)));
  assert.equal(signedArea(paths(ours[0])[0]),100);
  assert.equal(signedArea(paths(other[0])[0]),200);
  assert.deepEqual(paths(ours[1]),[[[15,75],[10,75]]]);
  assert.deepEqual(paths(other[1]),[[[25,75],[15,75]]]);
  assert.deepEqual(paths(ours[2]),[[[10,80]]]);
  assert.deepEqual(paths(other[2]),[[[25,80]]]);
});

test('only World international boundary strokes straddle Canadian coverage in Automatic', async () => {
  const canada = { type:'Polygon', coordinates:[ring(20,20,70,70).map(coordinate)] };
  const clipper = createRegionClipper({ nsw, qldBounds:[137.8,-29.2,138,-29.1], canada });
  const name = 'Boundary line', crossing = [[10,40],[60,40]], interior = [[30,45],[65,45]];
  const {bytes,decode} = await fixture([
    {id:1,type:2,symbol:0,paths:[crossing]}, {id:2,type:2,symbol:1,paths:[crossing]},
    {id:3,type:2,symbol:6,paths:[interior]},
  ], name);
  const result = features(decode(clipper.clipRegionTile(bytes,'world',tile)),name);
  assert.deepEqual(result.map(paths), [[crossing], [[[10,40],[20,40]]], [interior]]);
});
