const { test } = require('node:test');
const assert = require('node:assert/strict');
const routerModule = import('../tools/route-review/routing.mjs');
const coreModule = import('../tools/route-review/core.mjs');
const R = 6378137;
const lonLat = (x, y) => [x / R * 180 / Math.PI, Math.atan(Math.sinh(y / R)) * 180 / Math.PI];

function scene(width, height, elevation = () => 100) {
  const centreY = R * Math.asinh(Math.tan(-28 * Math.PI / 180));
  const pixel = 1 / (6371008.8 / R * Math.cos(-28 * Math.PI / 180));
  const grid = { width, height, transform: [R * 152 * Math.PI / 180, pixel, 0, centreY, 0, -pixel],
    crs: 'EPSG:3857', encoding: 'float32-le', nodata: -9999 };
  const buffer = new ArrayBuffer(width * height * 4), view = new DataView(buffer);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) view.setFloat32((y * width + x) * 4, elevation(x, y), true);
  const coordinate = (x, y) => lonLat(grid.transform[0] + (x + 0.5) * pixel, centreY - (y + 0.5) * pixel);
  const cell = p => [(R * p[0] * Math.PI / 180 - grid.transform[0]) / pixel - 0.5,
    (centreY - R * Math.asinh(Math.tan(p[1] * Math.PI / 180))) / pixel - 0.5];
  return { grid, buffer, coordinate, cell };
}

test('flat routes preserve exact anchors, use ground metres and expose provisional assumptions', async () => {
  const { createTerrainRouter } = await routerModule;
  const { distance, elevationSampler } = await coreModule;
  const s = scene(65, 65), router = createTerrainRouter(s.grid, s.buffer);
  const start = s.coordinate(5.3, 7.8), end = s.coordinate(59.6, 51.2), progress = [];
  const result = router.route({ start, end }, value => progress.push(value));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.points[0], start);
  assert.deepEqual(result.points.at(-1), end);
  assert.ok(result.metrics.length >= distance(start, end));
  assert.ok(result.metrics.length < distance(start, end) * 1.09);
  assert.ok(result.metrics.ascent < 1e-8 && result.metrics.descent < 1e-8);
  assert.ok(Math.abs(result.metrics.cost - result.metrics.length) < 1e-7);
  assert.ok(result.assumptions.lattice.approximateGroundMetres.every(v => v > 3.99 && v < 4.01));
  assert.equal(result.assumptions.kind, 'provisional-terrain-only-baseline');
  assert.match(result.assumptions.limitations, /No vegetation/);
  assert.match(result.assumptions.anchors, /no straight-line fallback/);
  assert.ok(progress.length);
  const sample = elevationSampler(s.grid, s.buffer);
  assert.ok(result.points.every(p => Math.abs(sample(p) - 100) < 1e-7));
  assert.deepEqual(router.route({ start, end, recorded: [s.coordinate(0, 64)] }).points, result.points,
    'unrelated recorded geometry cannot attract the route');
});

test('native nodata barriers cannot be jumped by coarse edges or connectors', async () => {
  const { createTerrainRouter } = await routerModule;
  const s = scene(41, 33, x => x === 19 ? -9999 : 100);
  const router = createTerrainRouter(s.grid, s.buffer);
  const failed = router.route({ start: s.coordinate(6, 16), end: s.coordinate(34, 16) });
  assert.equal(failed.status, 'no-route');
  assert.equal(failed.points, undefined);
  assert.match(failed.message, /Data gaps|data gap/);
  const outside = router.route({ start: s.coordinate(-1, 12), end: s.coordinate(8, 12) });
  assert.equal(outside.status, 'outside-coverage');
  assert.equal(outside.anchorIndex, 0);
  const missing = router.route({ start: s.coordinate(6, 16), end: s.coordinate(10, 16), waypoints: [s.coordinate(18.5, 16)] });
  assert.equal(missing.status, 'outside-coverage');
  assert.equal(missing.anchorIndex, 1);
});

test('diagonal corner cutting across nodata is rejected at native resolution', async () => {
  const { createTerrainRouter } = await routerModule;
  const s = scene(2, 2, (x, y) => x === y ? 100 : -9999);
  const result = createTerrainRouter(s.grid, s.buffer).route({ start: s.coordinate(0, 0), end: s.coordinate(1, 1) });
  assert.equal(result.status, 'no-route');
  assert.equal(result.points, undefined);
});

test('required waypoints remain exact and ordered, including repeated anchors', async () => {
  const { createTerrainRouter } = await routerModule;
  const s = scene(65, 65), router = createTerrainRouter(s.grid, s.buffer);
  const start = s.coordinate(5.3, 7.8), a = s.coordinate(56.7, 7.2), b = s.coordinate(7.9, 54.6), end = s.coordinate(55.3, 54.2);
  const expected = [start, a, a, b, end];
  const result = router.route({ start, end, waypoints: [a, a, b] });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.waypointIndices.map(i => result.points[i]), expected);
  assert.ok(result.waypointIndices.every((v, i, all) => i === 0 || v > all[i - 1]));
  assert.ok(result.metrics.length > 130, 'the route must visit the anchors instead of simply joining its endpoints');
});

test('search budget exhaustion returns no partial line and the cap is shared between legs', async () => {
  const { createTerrainRouter } = await routerModule;
  const s = scene(65, 65), start = s.coordinate(2, 2), waypoint = s.coordinate(61, 2), end = s.coordinate(61, 61);
  const first = createTerrainRouter(s.grid, s.buffer).route({ start, end: waypoint });
  assert.equal(first.status, 'ok');
  const cap = first.expandedNodes + 2;
  const router = createTerrainRouter(s.grid, s.buffer, { maxExpandedNodes: cap });
  const result = router.route({ start, end, waypoints: [waypoint] });
  assert.equal(result.status, 'budget-exceeded');
  assert.equal(result.expandedNodes, cap);
  assert.equal(result.leg, 2, 'completed first-leg expansions consume the shared budget');
  assert.equal(result.points, undefined);
  assert.match(result.message, /No partial route/);
  assert.throws(() => createTerrainRouter(s.grid, s.buffer, { maxExpandedNodes: 400001 }), /budget/);
});

test('cumulative ascent cost chooses a modest detour around a hill', async () => {
  const { createTerrainRouter } = await routerModule;
  const s = scene(73, 49, (x, y) => 100 + 18 * Math.exp(-((x - 36) ** 2 + (y - 24) ** 2) / 100));
  const result = createTerrainRouter(s.grid, s.buffer).route({ start: s.coordinate(4, 24), end: s.coordinate(68, 24) });
  assert.equal(result.status, 'ok');
  assert.ok(result.metrics.ascent < 9, `climbed ${result.metrics.ascent} m instead of avoiding the 18 m hill`);
  assert.ok(result.metrics.length > 65 && result.metrics.length < 120);
  assert.ok(result.points.some(p => Math.abs(s.cell(p)[1] - 24) > 12));
});

test('directional cost distinguishes ascent from descent and charges level sidehilling', async () => {
  const { createTerrainRouter } = await routerModule;
  const rising = scene(65, 33, x => 100 + x * 0.2);
  const router = createTerrainRouter(rising.grid, rising.buffer);
  const start = rising.coordinate(4, 16), end = rising.coordinate(60, 16);
  const up = router.route({ start, end }), down = router.route({ start: end, end: start });
  assert.equal(up.status, 'ok'); assert.equal(down.status, 'ok');
  assert.ok(Math.abs(up.metrics.ascent - 11.2) < 0.001);
  assert.ok(Math.abs(down.metrics.descent - 11.2) < 0.001);
  assert.ok(Math.abs((up.metrics.cost - down.metrics.cost) - 11 * 11.2) < 0.05);
  const across = scene(65, 33, (_, y) => 100 + y * 0.2);
  const sidehill = createTerrainRouter(across.grid, across.buffer).route({ start: across.coordinate(4, 16), end: across.coordinate(60, 16) });
  assert.equal(sidehill.status, 'ok');
  assert.ok(sidehill.metrics.ascent < 0.01);
  assert.ok(sidehill.metrics.cost > sidehill.metrics.length * 2, 'level travel across a 20% hillside must cost more than flat ground');
});

test('steep native grade is penalized beyond total ascent alone', async () => {
  const { createTerrainRouter } = await routerModule;
  const s = scene(33, 1, x => 100 + x * 0.8);
  const result = createTerrainRouter(s.grid, s.buffer).route({ start: s.coordinate(0, 0), end: s.coordinate(32, 0) });
  assert.equal(result.status, 'ok');
  assert.ok(result.metrics.cost > result.metrics.length + 14 * result.metrics.ascent + 90);
});

test('a local gully is less attractive than an otherwise similar level spur', async () => {
  const { createTerrainRouter } = await routerModule;
  const spur = scene(65, 33, (_, y) => 100 - 0.02 * (y - 16) ** 2);
  const gully = scene(65, 33, (_, y) => 100 + 0.02 * (y - 16) ** 2);
  const request = { start: spur.coordinate(4, 16), end: spur.coordinate(60, 16) };
  const alongSpur = createTerrainRouter(spur.grid, spur.buffer).route(request);
  const alongGully = createTerrainRouter(gully.grid, gully.buffer).route(request);
  assert.equal(alongSpur.status, 'ok'); assert.equal(alongGully.status, 'ok');
  assert.ok(alongGully.metrics.cost > alongSpur.metrics.cost * 1.5,
    'opposing banks should penalize a narrow depression even when its centre line is level');
});

test('worker initializes, preserves request IDs and returns explicit failure messages', async () => {
  const previous = global.self, messages = [];
  global.self = { postMessage: value => messages.push(value) };
  try {
    await import('../tools/route-review/routing-worker.mjs');
    const s = scene(17, 17);
    self.onmessage({ data: { type: 'route', requestId: 'before-init', start: s.coordinate(2, 2), end: s.coordinate(14, 14) } });
    assert.equal(messages.at(-1).status, 'error');
    self.onmessage({ data: { type: 'init', grid: s.grid, buffer: s.buffer } });
    assert.equal(messages.at(-1).type, 'ready');
    assert.equal(messages.at(-1).assumptions.kind, 'provisional-terrain-only-baseline');
    self.onmessage({ data: { type: 'route', requestId: 'ordered-section', start: s.coordinate(2, 2), end: s.coordinate(14, 14) } });
    assert.equal(messages.at(-1).type, 'result');
    assert.equal(messages.at(-1).requestId, 'ordered-section');
    assert.equal(messages.at(-1).status, 'ok');
    self.onmessage({ data: { type: 'init', grid: s.grid, buffer: new ArrayBuffer(4) } });
    assert.equal(messages.at(-1).type, 'error');
    self.onmessage({ data: { type: 'route', requestId: 'bad-init' } });
    assert.equal(messages.at(-1).status, 'error', 'failed reinitialization must not retain the previous DEM');
  } finally {
    if (previous === undefined) delete global.self;
    else global.self = previous;
  }
});
