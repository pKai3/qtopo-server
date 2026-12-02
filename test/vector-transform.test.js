const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { encode, message } = require('../lib/vector-values');
const { createVectorTransformPool } = require('../lib/vector-transform');
const { qldUntypedTile, features } = require('./fixtures/qld-untyped-tile');

function lineTile(lines = 4000) {
  const commands = []; let x = 0, y = 0;
  const point = (nx, ny) => { for (const d of [nx - x, ny - y]) commands.push(encode(d < 0 ? -2 * d - 1 : 2 * d)); x = nx; y = ny; };
  for (let i = 0; i < lines; i++) { commands.push(encode(9)); point(0, Math.floor(i / lines * 4096)); commands.push(encode(10)); point(4096, y); }
  const feature = Buffer.concat([Buffer.from([8, 7, 24, 2]), message(34, Buffer.concat(commands))]);
  return message(26, Buffer.concat([message(10, Buffer.from('Contours')), Buffer.from([120, 2, 40]), encode(4096), message(18, feature)]));
}
const tile = { z: 0, x: 0, y: 0 }, bytes = lineTile();
const options = { region: 'qld', regionDetail: 0, tile, normalize: true };
function pool(t, options) { const result = createVectorTransformPool({ workers: 1, ...options }); t.after(() => result.close()); return result; }

test('heavy geometry work leaves the main event loop responsive; duplicate requests and cached repeats share one result', async t => {
  const p = pool(t); let finished = false, ticks = 0;
  const timer = setInterval(() => ticks++, 2); t.after(() => clearInterval(timer));
  const first = p.transform(bytes, options).finally(() => { finished = true; }), second = p.transform(Buffer.from(bytes), options);
  await nextTurn(); assert.equal(finished, false, 'the worker is still processing while the main loop runs');
  const [a, b] = await Promise.all([first, second]); assert.ok(ticks > 0); assert.strictEqual(a, b); assert.ok(a.length > 0);
  assert.strictEqual(await p.transform(bytes, options), a);
  assert.equal(p.stats.completed, 1); assert.equal(p.stats.inflightHits, 1); assert.equal(p.stats.cacheHits, 1);
  assert.equal(p.stats.active, 0); assert.equal(p.stats.queued, 0); assert.ok(p.stats.cacheBytes > 0);
});

test('queue admission is bounded by both job count and bytes, without starting rejected work', async t => {
  const p = pool(t, { queueLimit: 1 });
  const active = p.transform(bytes, options), queued = p.transform(bytes, { ...options, region: 'nsw' });
  assert.equal(p.stats.active, 1); assert.equal(p.stats.queued, 1);
  await assert.rejects(p.transform(bytes, { ...options, region: 'world' }), e => e.status === 503);
  await Promise.all([active, queued]); assert.equal(p.stats.completed, 2); assert.equal(p.stats.rejected, 1);
  const byteBound = pool(t, { queueBytes: bytes.length - 1 });
  const first = byteBound.transform(bytes, options);
  await assert.rejects(byteBound.transform(bytes, { ...options, region: 'nsw' }), e => e.status === 503);
  assert.equal(byteBound.stats.queueBytes, 0); await first;
});

test('cancelling one deduplicated interest preserves another; cancelling the last queued interest releases queued bytes', async t => {
  const p = pool(t), a = new AbortController(), b = new AbortController();
  const active = p.transform(bytes, options), queuedOptions = { ...options, region: 'nsw' };
  const first = p.transform(bytes, queuedOptions, { signal: a.signal }), firstRejected = assert.rejects(first, e => e.name === 'AbortError');
  const second = p.transform(bytes, queuedOptions, { signal: b.signal }), secondRejected = assert.rejects(second, e => e.name === 'AbortError');
  a.abort(); assert.equal(p.stats.queued, 1);
  b.abort(); assert.equal(p.stats.queued, 0); assert.equal(p.stats.queueBytes, 0);
  await Promise.all([active, firstRejected, secondRejected]); assert.equal(p.stats.completed, 1);
  const c = new AbortController(), d = new AbortController();
  const kept = p.transform(bytes, queuedOptions, { signal: c.signal });
  const cancelled = p.transform(bytes, queuedOptions, { signal: d.signal });
  const rejected = assert.rejects(cancelled, e => e.name === 'AbortError'); d.abort();
  await Promise.all([kept, rejected]); assert.equal(p.stats.completed, 2);
});

test('corrupt data errors are explicit, and the same worker processes the next valid job', async t => {
  const p = pool(t);
  await assert.rejects(p.transform(Buffer.from([26, 255]), options), /Truncated|Invalid/);
  assert.equal(p.stats.failed, 1); assert.equal(p.stats.workers, 1);
  assert.ok((await p.transform(lineTile(2), { ...options, region: 'world' })).length > 0);
  await assert.rejects(p.transform(bytes, { ...options, region: 'other' }), e => e.status === 400);
});

test('QLD upstream geometry without type metadata is normalized before regional clipping and cached successfully', async t => {
  const p = pool(t), { VectorTile } = await import('@mapbox/vector-tile'), { PbfReader } = await import('pbf');
  const raw = qldUntypedTile(), request = { region: 'qld', tile: { z: 17, x: 121123, y: 76282 }, normalize: true };
  await assert.rejects(p.transform(raw, { ...request, normalize: false }), /valid typed MVT geometry/);
  const result = await p.transform(raw, request), decoded = new VectorTile(new PbfReader(result));
  for (const [i, [name, type]] of features.entries()) {
    const feature = decoded.layers[name].feature(0);
    assert.equal(feature.type, type, name); assert.equal(feature.id, i + 1);
    assert.deepEqual({ ...feature.properties }, { _name: name });
    assert.ok(feature.loadGeometry().length);
  }
  assert.strictEqual(await p.transform(raw, request), result);
  assert.equal(p.stats.failed, 1); assert.equal(p.stats.completed, 1); assert.equal(p.stats.cacheHits, 1);
});

test('the reported QLD high-zoom request clips successfully without losing collapsed contour parts or detail', async t => {
  const p = pool(t), { VectorTile } = await import('@mapbox/vector-tile'), { PbfReader } = await import('pbf');
  const raw = require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures/qld-highzoom-collapsed.pbf'));
  const request = { region: 'qld', tile: { z: 17, x: 121128, y: 76271 }, normalize: true };
  const result = await p.transform(raw, request), decoded = new VectorTile(new PbfReader(result));
  assert.deepEqual(result, require('../lib/vector-values').normalizeVectorValues(raw), 'this interior QLD tile retains all normalized source bytes');
  assert.equal(Object.keys(decoded.layers).length, 8);
  assert.equal(Object.values(decoded.layers).reduce((total, layer) => total + layer.length, 0), 303);
  assert.equal(decoded.layers['Contour (Large Scale)/label'].feature(72).type, 2);
  assert.ok(decoded.layers['Contour (Large Scale)'].feature(0).loadGeometry().length > 200);
  assert.strictEqual(await p.transform(raw, request), result);
  assert.equal(p.stats.failed, 0); assert.equal(p.stats.completed, 1); assert.equal(p.stats.cacheHits, 1);
});

test('gzip normalization and contour exclusion run in the worker and exclusion changes cannot reuse the wrong cached result', async t => {
  const p = pool(t), { gzipSync } = require('node:zlib'), { VectorTile } = await import('@mapbox/vector-tile'), { PbfReader } = await import('pbf');
  const raw = gzipSync(lineTile(2)), request = { ...options, region: 'world', exclusion: [-10, -10, 10, 10] };
  const clipped = await p.transform(raw, request), decoded = new VectorTile(new PbfReader(clipped));
  assert.deepEqual(decoded.layers.Contours.feature(0).loadGeometry().map(line => line.map(p => [p.x, p.y])), [
    [[0, 0], [4096, 0]], [[0, 2048], [1934, 2048]], [[2162, 2048], [4096, 2048]],
  ]);
  const original = await p.transform(raw, { ...request, exclusion: null });
  assert.equal(new VectorTile(new PbfReader(original)).layers.Contours.feature(0).loadGeometry().length, 2);
  assert.equal(p.stats.completed, 2);
});

test('multiple contour exclusions survive queued caller edits, and cache identity includes every rectangle', async t => {
  const p = pool(t), { VectorTile } = await import('@mapbox/vector-tile'), { PbfReader } = await import('pbf');
  const active = p.transform(bytes, options), raw = lineTile(2);
  const exclusions = [[-10, -10, 10, 10], [20, -10, 30, 10]], saved = structuredClone(exclusions);
  const request = { ...options, region: 'world', exclusion: exclusions }, pending = p.transform(raw, request);
  assert.equal(p.stats.queued, 1);
  exclusions[0][0] = -80; exclusions[1][2] = 90; exclusions.push([-150, -30, -100, 30]);
  await active;
  const clipped = await pending, decoded = new VectorTile(new PbfReader(clipped));
  assert.deepEqual(decoded.layers.Contours.feature(0).loadGeometry().map(line => line.map(point => [point.x, point.y])), [
    [[0, 0], [4096, 0]], [[0, 2048], [1934, 2048]], [[2162, 2048], [2276, 2048]], [[2389, 2048], [4096, 2048]],
  ]);
  assert.strictEqual(await p.transform(raw, { ...request, exclusion: saved }), clipped);
  const one = await p.transform(raw, { ...request, exclusion: saved[0] });
  assert.notDeepEqual(one, clipped);
  assert.strictEqual(await p.transform(raw, { ...request, exclusion: [saved[0], [...saved[0]]] }), one);
  assert.equal(p.stats.completed, 3); assert.equal(p.stats.cacheHits, 2);
});

test('contour exclusion collections reject malformed or unbounded rectangles before scheduling workers', async t => {
  const p = pool(t), box = [-10, -10, 10, 10];
  for (const exclusion of [[], [box, []], [box, 'invalid'], [[...box, 0]], [[-190, -10, 10, 10]],
    [[-10, -90, 10, 10]], [[-10, -10, Infinity, 10]], Array.from({ length: 9 }, () => [...box])]) {
    await assert.rejects(p.transform(bytes, { ...options, exclusion }), error => error.status === 400);
  }
  assert.equal(p.stats.completed, 0); assert.equal(p.stats.active, 0); assert.equal(p.stats.queued, 0);
});

test('display zoom is validated, transferred to clipping and included in the worker result cache', async t => {
  const p = pool(t), raw = lineTile(20), { clipRegionTile } = require('../lib/vector-regions');
  for (const regionDetail of [-1, 23, 3.5, '5', [], NaN]) await assert.rejects(p.transform(raw, { ...options, regionDetail }), error => error.status === 400);
  for (const regionDetail of [5, 12, null]) {
    const result = await p.transform(raw, { ...options, regionDetail });
    assert.deepEqual(result, clipRegionTile(raw, 'qld', tile, { detailZoom: regionDetail }));
    assert.strictEqual(await p.transform(raw, { ...options, regionDetail }), result);
  }
  assert.equal(p.stats.completed, 2); assert.equal(p.stats.cacheHits, 4, 'explicit high zoom and the exact-detail default share one result');
});

test('camera zooms within one mask tier share active and cached work across workers', async t => {
  const p = pool(t, { workers: 2 }), raw = qldUntypedTile();
  const request = { region:'qld', tile:{ z:17, x:121123, y:76282 }, normalize:true };
  const pending = [6, 7, 8].map(regionDetail => p.transform(raw, { ...request, regionDetail }));
  assert.equal(p.stats.active, 1);
  assert.equal(p.stats.inflightHits, 2);
  const results = await Promise.all(pending);
  assert.strictEqual(results[0], results[1]); assert.strictEqual(results[0], results[2]);
  assert.strictEqual(await p.transform(raw, { ...request, regionDetail:7 }), results[0]);
  await p.transform(raw, { ...request, regionDetail:9 });
  await p.transform(raw, { ...request, regionDetail:11 });
  assert.equal(p.stats.completed, 2, 'a different mask tier still gets its own transform');
  assert.equal(p.stats.cacheHits, 2);
});

test('shutdown rejects queued and active interests, releases all capacity, and is idempotent', async t => {
  const p = pool(t), first = p.transform(bytes, options), second = p.transform(bytes, { ...options, region: 'nsw' });
  const pending = [first, second].map(promise => assert.rejects(promise, e => e.status === 503 && /closed/.test(e.message)));
  const close = p.close(); assert.strictEqual(p.close(), close); await Promise.all([...pending, close]);
  assert.equal(p.stats.workers, 0); assert.equal(p.stats.active, 0); assert.equal(p.stats.queued, 0); assert.equal(p.stats.queueBytes, 0); assert.equal(p.stats.cacheBytes, 0);
  await assert.rejects(p.transform(bytes, options), e => e.status === 503);
});

test('worker and queue configuration reject unbounded values', () => {
  for (const workers of [0, 17, NaN, 1.5]) assert.throws(() => createVectorTransformPool({ workers }), /WORKERS/);
  assert.throws(() => createVectorTransformPool({ queueLimit: 129 }), /limits/);
  assert.throws(() => createVectorTransformPool({ queueBytes: 65 * 1024 * 1024 }), /limits/);
});

test('an unexpectedly terminated worker fails its request and is replaced for the next request', async t => {
  const { Worker } = require('node:worker_threads'), original = Worker.prototype.postMessage;
  const p = pool(t);
  let first;
  try {
    Worker.prototype.postMessage = function () { this.terminate(); };
    first = p.transform(bytes, options);
  } finally { Worker.prototype.postMessage = original; }
  await assert.rejects(first, e => e.status === 502 && /worker failed/.test(e.message));
  assert.equal(p.stats.workerRestarts, 1);
  assert.ok((await p.transform(lineTile(2), { ...options, region: 'world' })).length > 0);
});

test('idle worker threads do not keep a server process alive', () => {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(require.resolve('../lib/vector-transform'))}).createVectorTransformPool({workers:1})`], { timeout: 3000, encoding: 'utf8' });
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr);
});
