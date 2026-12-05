const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const polygon = require('polygon-clipping');
const { gunzipSync } = require('node:zlib');
const { message, encode } = require('../lib/vector-values');
const { build } = require('../scripts/build-region-masks');
const { createRegionClipper, loadPreparedRegionClipper, regionRevision } = require('../lib/vector-regions');

const tileAt = (lon, lat, z = 17) => ({ z, x: Math.floor((lon + 180) / 360 * 2 ** z),
  y: Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z) });
const ring = (left, bottom, right, top) => [[left, bottom], [right, bottom], [right, top], [left, top], [left, bottom]];
const source = { type: 'FeatureCollection', features: [
  { type: 'Feature', properties: { region: 'nsw' }, geometry: { type: 'Polygon', coordinates: [ring(140, -38, 154, -29)] } },
  { type: 'Feature', properties: { region: 'qld' }, geometry: { type: 'MultiPolygon', coordinates: [
    [ring(138, -30, 153, -10), ring(144, -20, 145, -19).reverse()], [ring(154, -18, 155, -17)],
  ] } },
] };

test('derived mask build is reproducible and stale or damaged assets fail with an actionable rebuild', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtopo-region-masks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sourcePath = path.join(dir, 'source.geojson'), outputPath = path.join(dir, 'masks.json.gz');
  fs.writeFileSync(sourcePath, JSON.stringify(source));
  const first = build({ sourcePath, outputPath }), bytes = fs.readFileSync(outputPath);
  assert.deepEqual(build({ sourcePath, outputPath }), first);
  assert.deepEqual(fs.readFileSync(outputPath), bytes);
  assert.deepEqual(build({ sourcePath, outputPath, check: true }), first);
  const loaded = loadPreparedRegionClipper({ sourcePath, maskPath: outputPath });
  const reference = createRegionClipper({ nsw: source.features[0], qld: source.features[1] });
  for (const [lon, lat] of [[143, -34], [140, -25], [144.5, -19.5], [154.5, -17.5], [153, -22], [140, -29.5], [137.9, -20]]) {
    assert.deepEqual(loaded.regionCoverage(tileAt(lon, lat), { buffer: .125 }), reference.regionCoverage(tileAt(lon, lat), { buffer: .125 }));
  }
  // Even an otherwise equivalent source edit must not silently reuse a derived
  // asset carrying old provenance or an old tile-cache revision.
  fs.appendFileSync(sourcePath, '\n');
  assert.throws(() => loadPreparedRegionClipper({ sourcePath, maskPath: outputPath }), /source checksum.*node scripts\/build-region-masks\.js/);
  assert.throws(() => build({ sourcePath, outputPath, check: true }), /stale.*build-region-masks/);
  const updated = build({ sourcePath, outputPath });
  assert.notEqual(updated.sourceSha256, first.sourceSha256);
  assert.notEqual(updated.regionRevision, first.regionRevision);
  assert.equal(loadPreparedRegionClipper({ sourcePath, maskPath: outputPath }).regionRevision, updated.regionRevision);
  fs.writeFileSync(outputPath, 'not gzip');
  assert.throws(() => loadPreparedRegionClipper({ sourcePath, maskPath: outputPath }), /Could not load prepared regional masks.*node scripts\/build-region-masks\.js/);
});

test('production masks load and classify full states without any polygon Boolean normalization', () => {
  const saved = Object.fromEntries(['union', 'difference', 'intersection', 'xor'].map(key => [key, polygon[key]]));
  try {
    for (const key of Object.keys(saved)) polygon[key] = () => assert.fail('Production mask loading must not perform Boolean geometry');
    const clipper = loadPreparedRegionClipper();
    assert.equal(clipper.regionRevision, regionRevision);
    for (const [lon, lat, expected] of [[152.98, -27.47, 'qld'], [150.9, -33.7, 'nsw'], [149.13, -35.28, 'nsw'],
      [144.9631, -37.8136, 'vic'], [147.001, -38.943, 'world'], [138.60, -34.93, 'world'], [146.915, -36.08, 'nsw'],
      [137.9, -20, 'world'], [142.219, -10.58, 'qld'], [-114.07, 51.04, 'canada'], [-145.0, 52.2, 'world']]) {
      assert.equal(clipper.regionCoverage(tileAt(lon, lat)).region, expected);
    }
    assert.deepEqual(new Set(clipper.regionCoverage(tileAt(138, -20, 14)).regions), new Set(['qld', 'world']));
  } finally { Object.assign(polygon, saved); }
});

test('shared simplified borders partition the world within the display tolerance and overzoomed source tiles keep exact detail', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtopo-region-detail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sourcePath = path.join(dir, 'source.geojson'), outputPath = path.join(dir, 'masks.json.gz');
  const border = Array.from({ length: 101 }, (_, i) => [140 + i * .01, -29 + .001 * Math.sin(i * Math.PI / 4)]);
  const qld = { type: 'Feature', properties: { region: 'qld' }, geometry: { type: 'Polygon', coordinates: [[...border, [141, -28], [140, -28], border[0]]] } };
  const nsw = { type: 'Feature', properties: { region: 'nsw' }, geometry: { type: 'Polygon', coordinates: [[...border.toReversed(), [140, -30], [141, -30], border.at(-1)]] } };
  fs.writeFileSync(sourcePath, JSON.stringify({ type: 'FeatureCollection', features: [qld, nsw] }));
  build({ sourcePath, outputPath });
  const asset = JSON.parse(gunzipSync(fs.readFileSync(outputPath))), project = ([lon, lat]) => [(lon + 180) / 360, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2];
  const interior = [[ring(140.1, -29.1, 140.9, -28.9).map(project)]];
  for (const level of asset.levels) {
    assert.ok(level.tolerance * 512 * 2 ** (level.maxZoom + 1) <= .25);
    for (const [a, b] of [['qld', 'nsw'], ['qld', 'world'], ['nsw', 'world']]) assert.deepEqual(polygon.intersection(level.masks[a], level.masks[b]), []);
    assert.deepEqual(polygon.intersection(level.masks.world, interior), [], 'simplifying the shared edge cannot open a World sliver between the states');
    const edgeKeys = masks => new Map(masks.flat().flatMap(ring => ring.slice(1).map((b, i) => {
      const a = ring[i], key = [a.join(','), b.join(',')].sort().join('/'); return [key, [a, b]];
    })));
    const qldEdges = edgeKeys(level.masks.qld), nswEdges = edgeKeys(level.masks.nsw), shared = [...qldEdges].filter(([key]) => nswEdges.has(key)).map(([, edge]) => edge);
    assert.ok(shared.length);
    for (const p of border.map(project)) {
      const distance = Math.min(...shared.map(([a, b]) => {
        const dx = b[0] - a[0], dy = b[1] - a[1], f = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(p[0] - a[0] - f * dx, p[1] - a[1] - f * dy);
      }));
      assert.ok(distance <= level.tolerance + 1e-14, `shared boundary displacement ${distance} exceeds ${level.tolerance}`);
    }
  }
  const extent = 2 ** 24, geometry = [9, 0, 0, 26, extent * 2, 0, 0, extent * 2, extent * 2 - 1, 0, 15];
  const feature = Buffer.concat([encode(24), encode(3), message(34, Buffer.concat(geometry.map(encode)))]);
  const bytes = message(26, Buffer.concat([message(10, Buffer.from('land')), encode(40), encode(extent), message(18, feature), encode(120), encode(2)]));
  const clipper = loadPreparedRegionClipper({ sourcePath, maskPath: outputPath }), tile = { z: 0, x: 0, y: 0 };
  const exact = clipper.clipRegionTile(bytes, 'qld', tile), overzoomed = clipper.clipRegionTile(bytes, 'qld', tile, { detailZoom: 12 });
  assert.deepEqual(overzoomed, exact, 'display zoom, not the z0 source tile, chooses precise geometry');
  assert.notDeepEqual(clipper.clipRegionTile(bytes, 'qld', tile, { detailZoom: 5 }), exact);
  assert.strictEqual(clipper.clipRegionTile(bytes, 'qld', tile), exact);
  assert.throws(() => clipper.clipRegionTile(bytes, 'qld', tile, { detailZoom: 23 }), /display zoom/);
});
