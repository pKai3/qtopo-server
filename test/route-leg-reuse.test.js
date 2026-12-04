const {test} = require('node:test');
const assert = require('node:assert/strict');
const engine = import('../tools/route-review/routing.mjs');
const queueModule = import('../tools/route-review/attempts.mjs');
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

function scene() {
  const R = 6378137, width = 97, height = 81, y0 = R * Math.asinh(Math.tan(-28 * Math.PI / 180));
  const pixel = 1 / (6371008.8 / R * Math.cos(-28 * Math.PI / 180));
  const grid = {width, height, transform:[R * 152 * Math.PI / 180, pixel, 0, y0, 0, -pixel], crs:'EPSG:3857', encoding:'float32-le', nodata:-9999};
  const buffer = new ArrayBuffer(width * height * 4), values = new Float32Array(buffer);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) values[y * width + x] = 100 + .08 * x + .04 * y;
  const point = (x, y) => [(grid.transform[0] + (x + .5) * pixel) / R * 180 / Math.PI, Math.atan(Math.sinh((y0 - (y + .5) * pixel) / R)) * 180 / Math.PI];
  return {grid, buffer, point};
}

async function harness(t, sharedMemory, automatic = true) {
  const {createAttemptQueue} = await queueModule, {createTerrainRouter} = await engine, s = scene(), p = s.point;
  const plan = {caseId:'study', dataKey:'dem-water-trails-heat-v1', grid:s.grid, buffer:s.buffer,
    settings:{useTrails:false, useHeatmap:false},
    sections:[{id:'route', start:p(4,4), waypoints:[p(20,15), p(40,35), p(60,25)], end:p(90,70)}]};
  const workers = [], requests = [], updates = [];
  const queue = createAttemptQueue({delay:0, maxWorkers:2, sharedMemory, onUpdate(){updates.push(queue.result('route'));}, makeWorker(){
    const worker = {messages:[], terminated:false, terminate(){this.terminated = true;}, postMessage(message){
      this.messages.push(message);
      if (message.type === 'route') requests.push(message);
      if (automatic) queueMicrotask(() => {if (!this.terminated) this.execute(message);});
    }, execute(message){
      const send = data => this.onmessage({data});
      if (message.type === 'init') {
        this.router = createTerrainRouter(message.grid, message.buffer, {...message.settings, water:message.water, trails:message.trails,
          heatmap:message.heatmap, slopeCellsBuffer:message.slopeCellsBuffer, maxHeatStates:message.maxHeatStates});
        send({type:'ready', assumptions:this.router.assumptions});
      } else {
        const result = this.router.route(message, progress => send({type:'progress', requestId:message.requestId, progress}),
          message.streamLegs ? (legIndex, result) => send({type:'leg', requestId:message.requestId, legIndex, result}) : undefined);
        if (message.streamLegs && result.status === 'ok') {
          const {points, ...summary} = result;
          send({type:'result', requestId:message.requestId, ...summary, streamedLegs:true});
        } else send({type:'result', requestId:message.requestId, ...result});
      }
    }};
    workers.push(worker); return worker;
  }});
  t.after(() => queue.reset());
  async function complete(value) {
    queue.update(value);
    for (let i = 0; i < 400; i++) {
      const result = queue.result('route');
      if (result && !['queued','running'].includes(result.status)) return result;
      await tick();
    }
    throw new Error('Route did not finish');
  }
  return {queue, plan, workers, requests, updates, complete, ...s};
}

function sameRoute(actual, expected) {
  assert.equal(actual.status, 'ok');
  for (const key of ['points', 'waypointIndices', 'travelSegments', 'overrides']) assert.deepEqual(actual[key], expected[key], key);
  function totals(a, b) {for (const [key, value] of Object.entries(b)) {
    if (value && typeof value === 'object') totals(a[key], value);
    else if (value === null) assert.equal(a[key], null);
    else assert.ok(Math.abs(a[key] - value) < 1e-7, `${key}: ${a[key]} vs ${value}`);
  }}
  totals(actual.metrics, expected.metrics);
  if (expected.verifiedTerrainMetrics) totals(actual.verifiedTerrainMetrics, expected.verifiedTerrainMetrics);
}

test('moving one waypoint reuses all nonadjacent directed legs in both worker modes', async t => {
  const {createTerrainRouter} = await engine;
  for (const shared of [false, true]) {
    const h = await harness(t, shared), section = h.plan.sections[0];
    assert.equal((await h.complete(h.plan)).status, 'ok');
    const before = h.requests.length, edited = {...section, waypoints:[section.waypoints[0], h.point(43,39), section.waypoints[2]]};
    const result = await h.complete({...h.plan, sections:[edited]});
    const work = h.requests.slice(before);
    assert.equal(work.length, 2, 'only the incoming and outgoing legs are searched again');
    assert.deepEqual(work.map(request => [request.start, request.end]), [
      [edited.waypoints[0], edited.waypoints[1]], [edited.waypoints[1], edited.waypoints[2]],
    ]);
    assert.ok(h.updates.some(result => result?.progress?.reusedLegs === 2));
    sameRoute(result, createTerrainRouter(h.grid, h.buffer, h.plan.settings).route(edited));
    assert.equal(result.expandedNodes, createTerrainRouter(h.grid, h.buffer, h.plan.settings).route(edited).expandedNodes);
  }
});

test('source revisions, settings and actual input changes invalidate leg reuse while direction stays significant', async t => {
  const h = await harness(t, true), section = h.plan.sections[0];
  let value = {...h.plan, settings:{...h.plan.settings, useTrails:true, useHeatmap:true, heatmapSource:'global', heatmapRevision:''},
    trails:{type:'FeatureCollection', features:[]},
    heatmap:{z:15, minX:0, minY:0, columns:1, rows:1, tileSize:512, data:new Uint8Array(512 * 512), source:'global', revision:'', activity:'all'}};
  await h.complete(value);
  for (const update of [
    plan => ({...plan, dataKey:'dem-water-trails-heat-v2'}),
    plan => ({...plan, settings:{...plan.settings, maxSlopeDegrees:40}}),
    plan => ({...plan, settings:{...plan.settings, heatmapSource:'personal'}}),
    plan => ({...plan, settings:{...plan.settings, heatmapRevision:'a'.repeat(24)}}),
    plan => ({...plan, settings:{...plan.settings, heatmapProcessing:'original'}}),
    plan => ({...plan, settings:{...plan.settings, heatmapProcessing:'processed'}}),
    plan => ({...plan, settings:{...plan.settings, heatmapAreaIntegration:true}}),
    plan => ({...plan, settings:{...plan.settings, heatmapIntegrationWidthMetres:20}}),
    plan => ({...plan, settings:{...plan.settings, heatmapAreaIntegration:false}}),
    plan => ({...plan, settings:{...plan.settings, heatmapStrengthCurve:'sqrt'}}),
    plan => ({...plan, settings:{...plan.settings, heatmapStrengthCurve:'fourth-root'}}),
    plan => ({...plan, settings:{...plan.settings, heatmapStrengthDrop:true}}),
    plan => ({...plan, settings:{...plan.settings, heatmapExcludeRoads:true}}),
    plan => ({...plan, settings:{...plan.settings, heatmapRoadBufferMetres:45}}),
    plan => ({...plan, settings:{...plan.settings, weights:{...plan.settings.weights,heatmapDrop:350}}}),
    plan => ({...plan, buffer:plan.buffer.slice(0)}),
    plan => ({...plan, water:{type:'FeatureCollection', features:[]}}),
    plan => ({...plan, trails:{type:'FeatureCollection', features:[]}}),
    plan => ({...plan, heatmap:{...plan.heatmap}}),
    plan => {plan.heatmap.data = plan.heatmap.data.slice(); return plan;},
    plan => {plan.heatmap.revision = 'b'.repeat(24); return plan;},
  ]) {
    value = update(value); const before = h.requests.length;
    assert.equal((await h.complete(value)).status, 'ok');
    assert.equal(h.requests.length - before, 4, 'changed routing inputs invalidate every leg');
  }
  const before = h.requests.length, reversed = {...section, start:section.end, end:section.start, waypoints:section.waypoints.toReversed()};
  assert.equal((await h.complete({...value, sections:[reversed]})).status, 'ok');
  assert.equal(h.requests.length - before, 4, 'an uphill leg cannot reuse its downhill result');
});

test('published reused geometry and leg metrics cannot mutate retained route legs', async t => {
  const {createTerrainRouter} = await engine, h = await harness(t, true), original = h.plan.sections[0];
  await h.complete(h.plan);
  const edited = {...original, waypoints:[original.waypoints[0], h.point(43,39), original.waypoints[2]]};
  const reused = await h.complete({...h.plan, sections:[edited]});
  reused.points[1][0] += .01;
  const published = h.updates.find(result => result?.progress?.reusedLegs === 2 && result.completedLegs?.[0]);
  assert.ok(published, 'reused completed legs are published while other legs run');
  published.completedLegs[0].metrics.cost += 100;
  const next = {...edited, end:h.point(88,68)}, before = h.requests.length;
  const result = await h.complete({...h.plan, sections:[next]});
  assert.equal(h.requests.length - before, 1, 'unchanged legs still reuse retained results');
  sameRoute(result, createTerrainRouter(h.grid, h.buffer, h.plan.settings).route(next));
});

test('retained verified legs count toward route worker memory admission', async () => {
  const {routeWorkerPlan} = await queueModule, s = scene(), MiB = 1024 * 1024;
  const options = {grid:s.grid, bufferBytes:s.buffer.byteLength, sharedMemory:true, taskCount:4, maxWorkers:4, memoryBudgetBytes:128 * MiB};
  const before = routeWorkerPlan(options), after = routeWorkerPlan({...options, retainedBytes:32 * MiB});
  assert.equal(after.retainedBytes, 32 * MiB);
  assert.ok(after.workers < before.workers, 'retained route results cannot consume a new worker reserve');
  assert.ok(after.estimatedBytes <= options.memoryBudgetBytes);
});

test('only fully verified successful legs survive failure or cancellation; incomplete geometry is never reused', async t => {
  const h = await harness(t, true, false);
  h.queue.update(h.plan); await tick();
  h.workers.forEach(worker => worker.execute(worker.messages[0]));
  const first = h.workers[0], second = h.workers[1], failedRequest = second.messages.at(-1);
  first.execute(first.messages.at(-1)); // Fully verified first leg; third is now running.
  second.onmessage({data:{type:'result', requestId:failedRequest.requestId, status:'no-route', points:[failedRequest.start, failedRequest.end]}});
  const failed = h.queue.result('route');
  assert.equal(failed.status, 'no-route'); assert.equal(failed.points, undefined);
  const before = h.requests.length, workerOffset = h.workers.length;
  const section = {...h.plan.sections[0], end:h.point(88,68)};
  h.queue.update({...h.plan, sections:[section]}); await tick();
  const resumed = h.workers.slice(workerOffset);
  resumed.forEach(worker => worker.execute(worker.messages[0]));
  assert.equal(h.queue.result('route').progress.reusedLegs, 1);
  assert.ok(h.requests.slice(before).every(request => JSON.stringify(request.start) !== JSON.stringify(section.start)));
  assert.ok(h.requests.slice(before).some(request => JSON.stringify(request.start) === JSON.stringify(failedRequest.start)), 'failed geometry is searched again');
  assert.equal(h.queue.result('route').points, undefined, 'cached leg previews alone are never an exportable full route');
  const stale = first.messages.at(-1);
  first.onmessage({data:{type:'result', requestId:stale.requestId, status:'ok', points:[stale.start, stale.end]}});
  assert.equal(h.queue.result('route').progress.reusedLegs, 1, 'late obsolete replies cannot fill the current route');
});

test('single-worker partial recalculation keeps one route budget and preserves explicit straight legs', async t => {
  const {createTerrainRouter} = await engine, h = await harness(t, false), section = h.plan.sections[0];
  const mixed = {...section, straightLegs:[false, true, false, false]};
  const value = {...h.plan, sections:[mixed]};
  await h.complete(value);
  const edited = {...mixed, waypoints:[h.point(22,17), ...mixed.waypoints.slice(1)]};
  const result = await h.complete({...value, sections:[edited]});
  sameRoute(result, createTerrainRouter(h.grid, h.buffer, value.settings).route(edited));
  assert.deepEqual(result.overrides.map(override => override.legIndex), [1]);
  const router = createTerrainRouter(h.grid, h.buffer, {maxExpandedNodes:20});
  const bounded = router.route({start:section.start, end:section.end, remainingExpandedNodes:3});
  assert.equal(bounded.status, 'budget-exceeded'); assert.equal(bounded.expandedNodes, 3);
  for (const remainingExpandedNodes of [-1, 21, .5, NaN]) assert.equal(router.route({start:section.start, end:section.end, remainingExpandedNodes}).status, 'error');
});

test('retained legs and changed legs consume one bounded whole-route budget in either worker mode', async t => {
  const {createTerrainRouter} = await engine;
  for (const shared of [false, true]) {
    const h = await harness(t, shared), original = h.plan.sections[0];
    const edited = {...original, waypoints:[original.waypoints[0], h.point(10,70), original.waypoints[2]]};
    const router = createTerrainRouter(h.grid, h.buffer, h.plan.settings);
    const cap = router.route(original).expandedNodes;
    assert.ok(router.route(edited).expandedNodes > cap, 'fixture needs more search work after the edit');
    const value = {...h.plan, settings:{...h.plan.settings, maxExpandedNodes:cap}};
    assert.equal((await h.complete(value)).status, 'ok');
    const result = await h.complete({...value, sections:[edited]});
    assert.equal(result.status, 'budget-exceeded');
    assert.ok(result.expandedNodes <= cap);
    assert.equal(result.points, undefined, 'a partially reused route cannot bypass the search cap or become exportable');
    assert.ok(h.updates.some(result => result?.progress?.reusedLegs === 2));
  }
});
