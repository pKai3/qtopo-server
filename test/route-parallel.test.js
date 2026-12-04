const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Worker} = require('node:worker_threads');
const {pathToFileURL} = require('node:url');
const path = require('node:path');
const R = 6378137;
const engine = import('../tools/route-review/routing.mjs');
const queueModule = import('../tools/route-review/attempts.mjs');
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
function scene(width = 97, height = 81, elevation = (x, y) => 100 + .08 * x + .04 * y) {
  const y0 = R * Math.asinh(Math.tan(-28 * Math.PI / 180));
  const pixel = 1 / (6371008.8 / R * Math.cos(-28 * Math.PI / 180));
  const grid = {width, height, transform:[R * 152 * Math.PI / 180, pixel, 0, y0, 0, -pixel], crs:'EPSG:3857', encoding:'float32-le', nodata:-9999};
  const buffer = new SharedArrayBuffer(width * height * 4), view = new DataView(buffer);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) view.setFloat32((y * width + x) * 4, elevation(x, y), true);
  const coordinate = (x, y) => [(grid.transform[0] + (x + .5) * pixel) / R * 180 / Math.PI, Math.atan(Math.sinh((y0 - (y + .5) * pixel) / R)) * 180 / Math.PI];
  return {grid, buffer, coordinate};
}
function compareMetrics(actual, expected) {
  for (const [key, value] of Object.entries(expected)) {
    if (key === 'breakdown') compareMetrics(actual[key], value);
    else if (value === null) assert.equal(actual[key], null, key);
    else assert.ok(Math.abs(actual[key] - value) < 1e-7, `${key}: ${actual[key]} versus ${value}`);
  }
}
function halfHeat(s) {
  const [lon, lat] = s.coordinate(0, 0), n = 2 ** 15, world = 2 * Math.PI * R;
  const minX = Math.floor((lon + 180) / 360 * n), minY = Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n);
  const data = new Uint8Array(1024 * 1024), pixel = world / (n * 512);
  for (let x = 0; x < 1024; x++) {
    const nativeX = ((minX * 512 + x + .5) * pixel - world / 2 - s.grid.transform[0]) / s.grid.transform[1];
    if (nativeX < 60) for (let y = 0; y < 1024; y++) data[y * 1024 + x] = 255;
  }
  return {z:15, minX, minY, columns:2, rows:2, tileSize:512, data};
}
function makeBrowserWorker() {
  const url = pathToFileURL(path.resolve(__dirname, '../tools/route-review/routing-worker.mjs')).href;
  const worker = new Worker(`const {parentPort}=require('node:worker_threads');global.self={postMessage:data=>parentPort.postMessage(data)};import(${JSON.stringify(url)}).then(()=>parentPort.on('message',data=>self.onmessage({data})));`, {eval:true, execArgv:[]});
  const bridge = {messages:[], postMessage(message, transfer) { this.messages.push(message); worker.postMessage(message, transfer); }, terminate() { return worker.terminate(); }};
  worker.on('message', data => bridge.onmessage?.({data}));
  worker.on('error', error => bridge.onerror?.({message:error.message}));
  return bridge;
}
function waitMessage(worker, type) {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({data}) => { if (data.type === type) resolve(data); else if (data.type === 'error') reject(new Error(data.message)); };
    worker.onerror = event => reject(new Error(event.message));
  });
}

test('independent legs reproduce sequential anchors, smoothing, trail departures, overrides and costs', async () => {
  const {createTerrainRouter, createSharedRouteBudget, mergeRouteLegResults} = await engine;
  const s = scene(), p = s.coordinate;
  const trail = {type:'FeatureCollection', features:[{type:'Feature', properties:{}, geometry:{type:'LineString', coordinates:[p(5, 10), p(42, 10)]}}]};
  const anchors = [p(5, 10), p(40, 10), p(40, 45), p(40, 45), p(63, 44), p(89, 72)];
  for (const useHeatmap of [false, true]) {
  const options = {trails:trail, useHeatmap, heatmap:useHeatmap ? halfHeat(s) : null, slopeCellsBuffer:new SharedArrayBuffer(s.grid.width * s.grid.height)};
  for (const straightLegs of [Array(5).fill(false), [false, true, false, false, false], Array(5).fill(true)]) {
    const request = {start:anchors[0], end:anchors.at(-1), waypoints:anchors.slice(1, -1), straightLegs};
    const serial = createTerrainRouter(s.grid, s.buffer, options).route(request);
    assert.equal(serial.status, 'ok');
    const sharedBudget = createSharedRouteBudget(straightLegs.every(Boolean) ? 0 : 10000000);
    const legs = anchors.slice(1).map((end, index) => createTerrainRouter(s.grid, s.buffer, options).route({start:anchors[index], end, straightLegs:[straightLegs[index]], sharedBudget}));
    const merged = mergeRouteLegResults(request, legs, {expandedNodes:Atomics.load(new Int32Array(sharedBudget), 0), workers:4});
    assert.equal(merged.status, 'ok');
    for (const key of ['points', 'waypointIndices', 'overrides', 'travelSegments']) assert.deepEqual(merged[key], serial[key], key);
    compareMetrics(merged.metrics, serial.metrics);
    if (serial.verifiedTerrainMetrics) compareMetrics(merged.verifiedTerrainMetrics, serial.verifiedTerrainMetrics);
    assert.deepEqual(merged.waypointIndices.map(index => merged.points[index]), anchors);
    assert.deepEqual(merged.assumptions.straightOverrides.legIndices, serial.assumptions.straightOverrides.legIndices);
    assert.equal(merged.expandedNodes, serial.expandedNodes);
    if (useHeatmap && !straightLegs.some(Boolean)) {
      assert.equal(merged.metrics.heatmapDepartures,0,'a uniform heat swath supplies no trace direction to commit to');
      assert.ok(merged.travelSegments.some(segment => segment.mode === 'heatmap'));
    }
  }
  }
});

test('one atomic budget is freely shared by unequal legs, not divided into fixed allocations', async () => {
  const {createTerrainRouter, createSharedRouteBudget} = await engine;
  const s = scene(), p = s.coordinate, router = createTerrainRouter(s.grid, s.buffer);
  const short = {start:p(4, 4), end:p(8, 5)}, long = {start:p(8, 5), end:p(90, 75)};
  const small = router.route(short), large = router.route(long), cap = small.expandedNodes + large.expandedNodes;
  assert.ok(large.expandedNodes > cap / 2);
  const sharedBudget = createSharedRouteBudget(cap);
  const longResult = createTerrainRouter(s.grid, s.buffer, {maxExpandedNodes:cap}).route({...long, sharedBudget});
  const shortResult = createTerrainRouter(s.grid, s.buffer, {maxExpandedNodes:cap}).route({...short, sharedBudget});
  assert.equal(longResult.status, 'ok'); assert.equal(shortResult.status, 'ok');
  assert.equal(Atomics.load(new Int32Array(sharedBudget), 0), cap);
  const exhausted = router.route({...long, sharedBudget});
  assert.equal(exhausted.status, 'budget-exceeded'); assert.equal(exhausted.expandedNodes, 0); assert.equal(exhausted.points, undefined);
  Atomics.store(new Int32Array(sharedBudget), 2, 1);
  assert.equal(router.route({...long, sharedBudget}).status, 'cancelled');
});

test('concurrent real workers cannot overspend the shared search cap', async t => {
  const {createTerrainRouter, createSharedRouteBudget} = await engine;
  const s = scene(161, 129, (x, y) => 100 + 12 * Math.sin(x / 35) * Math.sin(y / 30)), p = s.coordinate;
  const requests = [{start:p(4, 4), end:p(155, 123)}, {start:p(155, 4), end:p(4, 123)}];
  const standalone = requests.map(request => createTerrainRouter(s.grid, s.buffer).route(request));
  assert.ok(standalone.every(result => result.status === 'ok'));
  const total = standalone.reduce((sum, result) => sum + result.expandedNodes, 0), cap = Math.floor(total * .6);
  const sharedBudget = createSharedRouteBudget(cap), slopeCellsBuffer = new SharedArrayBuffer(s.grid.width * s.grid.height);
  const workers = requests.map(() => makeBrowserWorker()); t.after(() => Promise.all(workers.map(w => w.terminate())));
  await Promise.all(workers.map(worker => { const ready = waitMessage(worker, 'ready'); worker.postMessage({type:'init', grid:s.grid, buffer:s.buffer, slopeCellsBuffer, settings:{maxExpandedNodes:cap}}); return ready; }));
  const results = await Promise.all(workers.map((worker, i) => { const result = waitMessage(worker, 'result'); worker.postMessage({type:'route', requestId:String(i), ...requests[i], sharedBudget}); return result; }));
  assert.ok(results.some(result => result.status === 'budget-exceeded'));
  assert.equal(results.reduce((sum, result) => sum + result.expandedNodes, 0), cap);
  assert.equal(Atomics.load(new Int32Array(sharedBudget), 0), cap);
  assert.ok(results.filter(result => result.status !== 'ok').every(result => result.points === undefined));
});

test('parallel queue joins out-of-order legs and exposes workers, while edits cancel every stale worker', async t => {
  const {createAttemptQueue, routeSearchProgress} = await queueModule;
  const {createTerrainRouter} = await engine;
  const s = scene(), p = s.coordinate, workers = [];
  const queue = createAttemptQueue({delay:0, maxWorkers:2, sharedMemory:true, onUpdate(){}, makeWorker(){
    const worker = {messages:[], postMessage(m, transfer){this.messages.push(m); this.transfer = transfer;}, terminate(){this.terminated = true;}};
    workers.push(worker); return worker;
  }}); t.after(() => queue.reset());
  const section = {id:'s', start:p(4, 4), end:p(90, 70), waypoints:[p(35, 12), p(35, 45)], straightLegs:[false, true, false]};
  const plan = {caseId:'c', grid:s.grid, buffer:s.buffer, sections:[section]};
  queue.update(plan); await tick(); assert.equal(workers.length, 2);
  for (const worker of workers) {
    const init = worker.messages[0]; assert.equal(init.buffer, s.buffer); assert.equal(worker.transfer, undefined);
    worker.router = createTerrainRouter(init.grid, init.buffer, {slopeCellsBuffer:init.slopeCellsBuffer});
    worker.onmessage({data:{type:'ready', assumptions:worker.router.assumptions}});
  }
  assert.equal(workers[0].messages[0].slopeCellsBuffer, workers[1].messages[0].slopeCellsBuffer);
  const first = workers[0].messages.at(-1), second = workers[1].messages.at(-1);
  assert.equal(first.sharedBudget, second.sharedBudget);
  assert.deepEqual(first.end, section.waypoints[0]); assert.deepEqual(second.start, section.waypoints[0]);
  assert.deepEqual(second.straightLegs, [true]);
  assert.equal(queue.result('s').progress.activeWorkers, 2);
  assert.match(routeSearchProgress(queue.result('s')).label, /2 workers active/);
  const finish = (worker, message) => worker.onmessage({data:{type:'result', requestId:message.requestId, ...worker.router.route(message)}});
  finish(workers[1], second);
  assert.equal(queue.result('s').status, 'running'); assert.equal(queue.result('s').points, undefined);
  assert.equal(queue.result('s').progress.completedLegs, 1);
  const partial=queue.result('s').completedLegs;
  assert.equal(partial[0],undefined);assert.deepEqual(partial[1].points,[section.waypoints[0],section.waypoints[1]]);
  workers[0].onmessage({data:{type:'progress',requestId:first.requestId,progress:{expandedNodes:5}}});
  assert.equal(queue.result('s').completedLegs,partial,'search progress retains the same geometry identity');
  const third = workers[1].messages.at(-1); finish(workers[1], third);
  assert.equal(queue.result('s').progress.completedLegs, 2);
  finish(workers[0], first);
  const result = queue.result('s'), serial = createTerrainRouter(s.grid, s.buffer).route(section);
  assert.equal(result.status, 'ok'); assert.deepEqual(result.points, serial.points); compareMetrics(result.metrics, serial.metrics);
  assert.ok(workers.every(w => w.terminated));
  queue.update(plan, true); await tick();
  const oldWorkers = workers.slice(2);
  oldWorkers.forEach(w => w.onmessage({data:{type:'ready'}}));
  const obsolete = oldWorkers[0].messages.at(-1), oldSlope = oldWorkers[0].messages[0].slopeCellsBuffer;
  const next = {...plan, sections:[{...section, waypoints:[p(33, 13), p(37, 48)]}]};
  queue.update(next); assert.ok(oldWorkers.every(w => w.terminated));
  assert.equal(Atomics.load(new Int32Array(obsolete.sharedBudget), 2), 1);
  oldWorkers[0].onmessage({data:{type:'result', requestId:obsolete.requestId, ...result}});
  await tick(); assert.equal(queue.result('s').status, 'queued');
  assert.equal(queue.result('s').completedLegs,undefined,'changed anchors clear previous previews immediately');
  assert.equal(workers.at(-1).messages[0].slopeCellsBuffer, oldSlope, 'unchanged DEM and ground-slope limit reuse their shared native memo');
});

test('a failed parallel leg retains only finished verified legs and never becomes exportable',async t=>{
  const {createAttemptQueue}=await queueModule,{createTerrainRouter}=await engine,s=scene(),p=s.coordinate,workers=[];
  const section={id:'s',start:p(4,4),end:p(90,70),waypoints:[p(35,12)]};
  const queue=createAttemptQueue({delay:0,sharedMemory:true,maxWorkers:2,onUpdate(){},makeWorker(){
    const w={messages:[],postMessage(m){this.messages.push(m);},terminate(){this.terminated=true;}};workers.push(w);return w;
  }});t.after(()=>queue.reset());
  queue.update({caseId:'c',grid:s.grid,buffer:s.buffer,sections:[section]});await tick();workers.forEach(w=>w.onmessage({data:{type:'ready'}}));
  const first=workers[0].messages.at(-1),second=workers[1].messages.at(-1),leg=createTerrainRouter(s.grid,s.buffer).route(first);
  workers[0].onmessage({data:{type:'result',requestId:first.requestId,...leg}});
  const previews=queue.result('s').completedLegs;assert.equal(previews[0].status,'ok');assert.equal(previews[1],undefined);
  workers[1].onmessage({data:{type:'result',requestId:second.requestId,status:'budget-exceeded',message:'Shared budget exhausted.'}});
  const failed=queue.result('s');assert.equal(failed.status,'budget-exceeded');assert.equal(failed.completedLegs,previews);
  assert.equal(failed.points,undefined);assert.equal(failed.metrics,undefined);assert.ok(workers.every(w=>w.terminated));
  workers[1].onmessage({data:{type:'result',requestId:second.requestId,status:'ok',points:[second.start,second.end]}});
  assert.equal(queue.result('s'),failed,'late peer success cannot revive a failed section');
});

test('sequential worker streams each verified leg once and the queue reconstructs the full result',async t=>{
  const {createAttemptQueue}=await queueModule,{createTerrainRouter}=await engine,s=scene(),p=s.coordinate,messages=[];
  const section={id:'s',start:p(4,4),end:p(90,70),waypoints:[p(35,12),p(35,45)],straightLegs:[false,true,false]};
  let resolveDone,rejectDone;const done=new Promise((resolve,reject)=>{resolveDone=resolve;rejectDone=reject;});
  const timeout=setTimeout(()=>rejectDone(new Error('Sequential stream timed out')),10000);t.after(()=>clearTimeout(timeout));
  const previews=[];
  const queue=createAttemptQueue({delay:0,sharedMemory:false,makeWorker(){
    const w=makeBrowserWorker();let listener;
    Object.defineProperty(w,'onmessage',{get(){return event=>{messages.push(event.data);listener?.(event);};},set(fn){listener=fn;}});return w;
  },onUpdate(){const result=queue.result('s');if(result?.status==='running'&&result.completedLegs?.some(Boolean))previews.push(result);
    if(result&&!['queued','running'].includes(result.status))resolveDone(result);}});t.after(()=>queue.reset());
  queue.update({caseId:'c',grid:s.grid,buffer:s.buffer,sections:[section]});
  const result=await done,serial=createTerrainRouter(s.grid,s.buffer).route(section),legs=messages.filter(m=>m.type==='leg');
  assert.equal(result.status,'ok');assert.deepEqual(result.points,serial.points);assert.deepEqual(result.waypointIndices,serial.waypointIndices);compareMetrics(result.metrics,serial.metrics);
  assert.deepEqual(legs.map(m=>m.legIndex),[0,1,2]);assert.ok(previews.some(r=>r.completedLegs.filter(Boolean).length===1));
  assert.ok(previews.every(r=>r.points===undefined&&r.metrics===undefined));
  for(let i=0;i<legs.length;i++)assert.deepEqual(legs[i].result.points,serial.points.slice(serial.waypointIndices[i],serial.waypointIndices[i+1]+1));
  const final=messages.find(m=>m.type==='result');assert.equal(final.streamedLegs,true);assert.equal(final.points,undefined,'native points are not sent again with the final summary');
  assert.ok(messages.filter(m=>m.type==='progress').every(m=>m.points===undefined&&m.result===undefined));
});

test('a sequential search-limit failure publishes only the earlier fully verified leg',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),p=s.coordinate,request={start:p(4,4),waypoints:[p(8,5)],end:p(90,75)};
  const first=createTerrainRouter(s.grid,s.buffer).route({start:request.start,end:request.waypoints[0]});
  const legs=[],result=createTerrainRouter(s.grid,s.buffer,{maxExpandedNodes:first.expandedNodes+1}).route(request,undefined,(index,leg)=>legs.push({index,leg}));
  assert.equal(result.status,'budget-exceeded');assert.equal(result.points,undefined);assert.equal(result.metrics,undefined);
  assert.deepEqual(legs.map(v=>v.index),[0]);assert.deepEqual(legs[0].leg.points,first.points);
});

test('later-leg failure reports its global anchor and never exposes a partial path or stale success', async t => {
  const {createAttemptQueue} = await queueModule;
  const s = scene(), p = s.coordinate, workers = [];
  const queue = createAttemptQueue({delay:0, maxWorkers:2, sharedMemory:true, onUpdate(){}, makeWorker(){const w = {messages:[], postMessage(m){this.messages.push(m);}, terminate(){this.terminated=true;}}; workers.push(w); return w;}});
  t.after(() => queue.reset());
  queue.update({caseId:'c', grid:s.grid, buffer:s.buffer, sections:[{id:'s', start:p(4, 4), end:p(90, 70), waypoints:[p(35, 12)]}]}); await tick();
  workers.forEach(w => w.onmessage({data:{type:'ready'}}));
  const second = workers[1].messages.at(-1);
  workers[1].onmessage({data:{type:'result', requestId:second.requestId, status:'outside-coverage', anchorIndex:1, message:'Required anchor 2 is outside the DEM.'}});
  const failed = queue.result('s'); assert.equal(failed.status, 'outside-coverage'); assert.equal(failed.anchorIndex, 2); assert.equal(failed.leg, 2);
  assert.match(failed.message, /Required anchor 3/); assert.equal(failed.points, undefined); assert.ok(workers.every(w => w.terminated));
  const first = workers[0].messages.at(-1);
  workers[0].onmessage({data:{type:'result', requestId:first.requestId, status:'ok', points:[first.start, first.end]}});
  assert.equal(queue.result('s'), failed);
});

test('real worker pool keeps exact anchors and totals with concurrent progress', async t => {
  const {createAttemptQueue} = await queueModule;
  const {createTerrainRouter} = await engine;
  const s = scene(161, 129), p = s.coordinate, workers = [], progress = [];
  let heartbeats = 0;
  const heartbeat = setInterval(() => heartbeats++, 5); t.after(() => clearInterval(heartbeat));
  const section = {id:'s', start:p(5, 5), end:p(151, 119), waypoints:[p(151, 10), p(10, 110)]};
  let resolveDone, rejectDone;
  const done = new Promise((resolve, reject) => {resolveDone=resolve; rejectDone=reject;});
  const timeout = setTimeout(() => rejectDone(new Error('Parallel route timed out')), 10000); t.after(() => clearTimeout(timeout));
  const queue = createAttemptQueue({delay:0, sharedMemory:true, maxWorkers:3,
    makeWorker(){const worker=makeBrowserWorker(); workers.push(worker); return worker;}, onUpdate(){
      const result=queue.result('s'); if(result?.progress)progress.push({...result.progress});
      if(result && !['queued', 'running'].includes(result.status))resolveDone(result);
    }}); t.after(() => queue.reset());
  queue.update({caseId:'c', grid:s.grid, buffer:s.buffer, sections:[section]});
  const result=await done, serial=createTerrainRouter(s.grid, s.buffer).route(section);
  assert.equal(result.status, 'ok'); assert.equal(workers.length, 3);
  assert.ok(progress.some(value=>value.activeWorkers>1), 'more than one leg is visibly active');
  assert.deepEqual(result.points, serial.points); assert.deepEqual(result.waypointIndices, serial.waypointIndices);
  compareMetrics(result.metrics, serial.metrics); assert.equal(result.expandedNodes, serial.expandedNodes);
  assert.equal(result.assumptions.maxExpandedNodes, 10000000);
  assert.ok(heartbeats > 2, 'main event loop continues while workers initialise and search');
});

test('memory admission bounds a 250M-cell DEM and retains sequential fallback without shared memory', async () => {
  const {routeWorkerPlan} = await queueModule;
  const s=scene(), grid={...s.grid, width:20000, height:12500};
  const options={grid, bufferBytes:1000000000, sharedBuffer:true, sharedMemory:true, taskCount:10, maxWorkers:4, memoryBudgetBytes:2048*1024*1024};
  const shared=routeWorkerPlan(options);
  assert.equal(shared.workers, 2); assert.ok(shared.estimatedBytes<=options.memoryBudgetBytes);
  assert.equal(shared.sharedBytes, 1250000000, 'one DEM plus one byte per native cell, independent of worker count');
  const notYetShared=routeWorkerPlan({...options, sharedBuffer:false});
  assert.equal(notYetShared.workers, 1, 'a second retained 1GB copy prevents unsafe parallel admission');
  assert.equal(routeWorkerPlan({...options, sharedMemory:false}).workers, 1);
  assert.equal(routeWorkerPlan({...options, memoryBudgetBytes:1024*1024*1024}).workers, 1);
  assert.equal(routeWorkerPlan({...options, grid:s.grid, bufferBytes:s.buffer.byteLength, taskCount:2}).workers, 2);
  const heatmapBytes=512*512,withoutExit=routeWorkerPlan({...options,heatmapBytes,settings:{useHeatmap:true,weights:{leaveHeatmap:0}}});
  const withExit=routeWorkerPlan({...options,heatmapBytes,settings:{useHeatmap:true,weights:{leaveHeatmap:100}}});
  assert.equal(withExit.perWorkerBytes-withoutExit.perWorkerBytes,withExit.heatStateBytes+heatmapBytes,
    'sustained Strava following reserves bounded sparse states plus a byte per heat pixel for direction');
  assert.ok(withExit.maxHeatStates>262144&&withExit.maxHeatStates<4194304,'the history allowance fits available memory, rather than multiplying a fixed cap by four');
  assert.equal(withExit.workers,1);assert.ok(withExit.estimatedBytes<=options.memoryBudgetBytes);
  assert.equal(routeWorkerPlan({...options,heatmapBytes,settings:{useHeatmap:false,weights:{leaveHeatmap:100}}}).perWorkerBytes,withoutExit.perWorkerBytes,
    'disabled heat routing does not reserve commitment state');
  const withRoads=routeWorkerPlan({...options,heatmapBytes,settings:{useHeatmap:true,heatmapExcludeRoads:true,weights:{leaveHeatmap:0}}});
  assert.equal(withRoads.perWorkerBytes-withoutExit.perWorkerBytes,heatmapBytes+Math.ceil(heatmapBytes/8),'reserve a masked copy and one exclusion bit per pixel in every worker');
  assert.equal(routeWorkerPlan({...options,heatmapBytes,settings:{useHeatmap:false,heatmapExcludeRoads:true}}).perWorkerBytes,withoutExit.perWorkerBytes);
  const {recordedScoreMemoryBytes}=await import('../tools/route-review/recorded-score.mjs');
  const scoring={recordedPoints:100,heatmapBytes,settings:{useHeatmap:true}};
  assert.equal(recordedScoreMemoryBytes({...scoring,settings:{...scoring.settings,heatmapExcludeRoads:true}})-recordedScoreMemoryBytes(scoring),heatmapBytes+Math.ceil(heatmapBytes/8));
});

test('one section failure leaves other sections running with their own budget; a worker crash fails pending work', async t => {
  const {createAttemptQueue} = await queueModule;
  const s=scene(), p=s.coordinate, workers=[];
  const queue=createAttemptQueue({delay:0, sharedMemory:true, maxWorkers:2, onUpdate(){}, makeWorker(){const w={messages:[], postMessage(m){this.messages.push(m);}, terminate(){this.terminated=true;}}; workers.push(w); return w;}});
  t.after(()=>queue.reset());
  queue.update({caseId:'c', grid:s.grid, buffer:s.buffer, sections:[
    {id:'a', start:p(5,5), end:p(80,70)}, {id:'b', start:p(80,5), end:p(5,70)},
  ]}); await tick(); workers.forEach(w=>w.onmessage({data:{type:'ready'}}));
  const [a,b]=workers.map(w=>w.messages.at(-1)); assert.notEqual(a.sharedBudget,b.sharedBudget);
  workers[0].onmessage({data:{type:'result', requestId:a.requestId, status:'no-route', message:'Data gap.'}});
  assert.equal(queue.result('a').status,'no-route'); assert.equal(queue.result('b').status,'running');
  assert.equal(Atomics.load(new Int32Array(a.sharedBudget),2),1); assert.equal(Atomics.load(new Int32Array(b.sharedBudget),2),0);
  workers[1].onerror({message:'Worker terminated unexpectedly'});
  assert.equal(queue.result('a').status,'no-route'); assert.equal(queue.result('b').status,'error');
  assert.ok(workers.every(w=>w.terminated)); assert.equal(queue.result('b').points,undefined);
});

test('single-worker shared input is never transferred and changed slope settings replace the shared memo', async t => {
  const {createAttemptQueue} = await queueModule;
  const s=scene(), p=s.coordinate, workers=[];
  const queue=createAttemptQueue({delay:0, sharedMemory:true, maxWorkers:2, onUpdate(){}, makeWorker(){const w={messages:[], postMessage(m, transfer){this.messages.push(m);this.transfer=transfer;}, terminate(){}};workers.push(w);return w;}});
  t.after(()=>queue.reset());
  const plan={caseId:'c', grid:s.grid, buffer:s.buffer, sections:[{id:'s',start:p(5,5),end:p(80,70),waypoints:[p(70,8)]}]};
  queue.update(plan); await tick(); const cache=workers[0].messages[0].slopeCellsBuffer;
  queue.update({...plan, sections:[{...plan.sections[0],waypoints:[]}]}); await tick();
  const single=workers.at(-1); assert.equal(single.messages[0].buffer,s.buffer); assert.deepEqual(single.transfer,[]);
  assert.equal(single.messages[0].slopeCellsBuffer,cache, 'changing to one leg does not duplicate the 1-byte/native-cell memo');
  queue.update({...plan, settings:{maxSlopeDegrees:35}}); await tick();
  const renewed=workers.at(-1).messages[0]; assert.notEqual(renewed.slopeCellsBuffer,cache); assert.equal(renewed.buffer,s.buffer);
  assert.ok(new Uint8Array(renewed.slopeCellsBuffer).every(v=>v===0));
});
