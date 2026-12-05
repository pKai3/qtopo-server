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
  assert.match(result.assumptions.limitations, /not verified vegetation passability/);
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
  const progress=[];
  const result = router.route({ start, end, waypoints: [waypoint] },value=>progress.push(value));
  assert.equal(result.status, 'budget-exceeded');
  assert.equal(result.expandedNodes, cap);
  assert.equal(result.leg, 2, 'completed first-leg expansions consume the shared budget');
  assert.equal(result.points, undefined);
  assert.match(result.message, /No partial route/);
  assert.equal(result.assumptions.maxExpandedNodes,cap);
  assert.ok(progress.every(value=>value.maxExpandedNodes===cap));
  assert.ok(result.message.includes(cap.toLocaleString('en-US')));
  assert.throws(() => createTerrainRouter(s.grid, s.buffer, { maxExpandedNodes: 10000001 }), /budget/);
});

test('ten-million search budget is shared across all terrain legs, including a single long leg',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(65,65),router=createTerrainRouter(s.grid,s.buffer);
  const request={start:s.coordinate(2,2),end:s.coordinate(61,61)};
  assert.equal(router.route(request).assumptions.maxExpandedNodes,10000000);
  const waypoints=[s.coordinate(20,20),s.coordinate(40,40)],progress=[];
  const partlyDirect=router.route({...request,waypoints,straightLegs:[false,true,false]},value=>progress.push(value));
  assert.equal(partlyDirect.status,'ok');assert.equal(partlyDirect.assumptions.maxExpandedNodes,10000000);
  assert.ok(progress.every(value=>value.maxExpandedNodes===10000000));
  assert.equal(router.route({...request,waypoints}).assumptions.maxExpandedNodes,10000000);
  const fourLegs=router.route({...request,waypoints:[...waypoints,s.coordinate(50,50)]});
  assert.equal(fourLegs.status,'ok');
  assert.equal(fourLegs.assumptions.maxExpandedNodes,10000000,'four terrain legs share the same allowance');
  const many=router.route({...request,waypoints:Array.from({length:6},(_,i)=>s.coordinate(5+i*8,5+i*8))});
  assert.equal(many.status,'ok');assert.equal(many.assumptions.maxExpandedNodes,10000000);
  const direct=router.route({...request,waypoints,straightLegs:[true,true,true]});
  assert.equal(direct.status,'ok');assert.equal(direct.assumptions.maxExpandedNodes,0);assert.equal(direct.expandedNodes,0);
  assert.equal(router.route(request).assumptions.maxExpandedNodes,10000000,'each request gets a fresh shared allowance');
  assert.equal(createTerrainRouter(s.grid,s.buffer,{maxExpandedNodes:10000000}).route(request).assumptions.maxExpandedNodes,10000000);
  const explicit=createTerrainRouter(s.grid,s.buffer,{maxExpandedNodes:400001});
  assert.equal(explicit.route({...request,waypoints}).assumptions.maxExpandedNodes,400001,'explicit cap remains a shared total');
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
  const result = createTerrainRouter(s.grid, s.buffer,{maxRouteSlopeDegrees:45}).route({ start: s.coordinate(0, 0), end: s.coordinate(32, 0) });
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

test('the configurable spur preference follows a curved crest instead of a flat shortcut',async()=>{
  const {createTerrainRouter}=await routerModule;
  const crest=x=>65+32*Math.sin((x-12)/216*Math.PI);
  const s=scene(241,161,(x,y)=>100+0.12*x+18*Math.exp(-(((y-crest(x))/18)**2)));
  const request={start:s.coordinate(12,crest(12)),end:s.coordinate(228,crest(228))};
  const base={distance:1,ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0};
  const shortcut=createTerrainRouter(s.grid,s.buffer,{weights:base,smoothing:false}).route(request);
  const ridge=createTerrainRouter(s.grid,s.buffer,{weights:{...base,spur:12},smoothing:false}).route(request);
  assert.equal(shortcut.status,'ok');assert.equal(ridge.status,'ok');
  const deviation=result=>result.points.reduce((sum,p)=>{const [x,y]=s.cell(p);return sum+Math.abs(y-crest(x));},0)/result.points.length;
  assert.ok(deviation(ridge)<deviation(shortcut)*0.5,`crest deviation ${deviation(shortcut)} -> ${deviation(ridge)}`);
  assert.ok(ridge.metrics.length>shortcut.metrics.length,'crest preference may justify a longer route');
  assert.equal(ridge.assumptions.weights.spur,12);
});

test('configured weights affect costs, invalid values are rejected, and smoothing preserves stops',async()=>{
  const {createTerrainRouter}=await routerModule;
  const {distance}=await coreModule;
  const s=scene(65,65),request={start:s.coordinate(5,5),end:s.coordinate(59,52),waypoints:[s.coordinate(37.2,17.4)]};
  const raw=createTerrainRouter(s.grid,s.buffer,{smoothing:false}).route(request);
  const smooth=createTerrainRouter(s.grid,s.buffer,{smoothing:true}).route(request);
  assert.equal(raw.status,'ok');assert.equal(smooth.status,'ok');assert.equal(raw.points.length,smooth.points.length);
  assert.deepEqual(smooth.waypointIndices.map(i=>smooth.points[i]),[request.start,...request.waypoints,request.end]);
  assert.ok(smooth.points.every((p,i)=>distance(p,raw.points[i])<=4+1e-7));
  assert.ok(smooth.points.some((p,i)=>distance(p,raw.points[i])>0.05));
  assert.ok(smooth.metrics.cost<=raw.metrics.cost*1.005+1e-6);
  const expensive=createTerrainRouter(s.grid,s.buffer,{smoothing:false,weights:{distance:2}}).route(request);
  assert.ok(Math.abs(expensive.metrics.cost-2*raw.metrics.cost)<1e-5);
  for(const weights of [{distance:0},{ascent:-1},{spur:Infinity},{crossSlope:100}])assert.throws(()=>createTerrainRouter(s.grid,s.buffer,{weights}),/weight/);
});

test('missing terrain around a narrow corridor does not create a free flat-ground spur discount',async()=>{
  const {createTerrainRouter}=await routerModule;
  const wide=scene(65,65,(x)=>100+0.12*x);
  const narrow=scene(65,65,(x,y)=>Math.abs(y-32)<=2?100+0.12*x:-9999);
  const request={start:wide.coordinate(8,32),end:wide.coordinate(56,32)};
  const a=createTerrainRouter(wide.grid,wide.buffer,{smoothing:false}).route(request);
  const b=createTerrainRouter(narrow.grid,narrow.buffer,{smoothing:false}).route(request);
  assert.equal(a.status,'ok');assert.equal(b.status,'ok');
  assert.ok(b.metrics.cost>=a.metrics.cost-0.1,'unknown flanks must not make the same sloping corridor cheaper');
});

test('a one-cell cliff cannot hide between coarse route nodes or in equal-height endpoints',async()=>{
  const {createTerrainRouter}=await routerModule;
  const s=scene(41,33,x=>x===19?103:100);
  const request={start:s.coordinate(8,16),end:s.coordinate(32,16)};
  for(const smoothing of [false,true]) {
    for(const latticeSpacingMetres of [4,20]) {
      const result=createTerrainRouter(s.grid,s.buffer,{smoothing,latticeSpacingMetres}).route(request);
      assert.equal(result.status,'no-route');assert.equal(result.points,undefined);
      assert.match(result.message,/45° ground/);
    }
  }
  const relaxed=createTerrainRouter(s.grid,s.buffer,{maxSlopeDegrees:80,maxRouteSlopeDegrees:80}).route(request);
  assert.equal(relaxed.status,'ok');assert.equal(relaxed.assumptions.maxSlopeDegrees,80);
  const reversed=createTerrainRouter(s.grid,s.buffer).route({start:request.end,end:request.start});
  assert.equal(reversed.status,'no-route','descending cannot bypass the same cliff limit');
});

test('the hard limit measures full ground slope even when travel is level or diagonal',async()=>{
  const {createTerrainRouter}=await routerModule;
  const s=scene(41,41,(_,y)=>100+y*1.2);
  const request={start:s.coordinate(8,20),end:s.coordinate(32,20)};
  const blocked=createTerrainRouter(s.grid,s.buffer).route(request);
  assert.equal(blocked.status,'blocked-slope');assert.equal(blocked.anchorIndex,0);
  assert.equal(blocked.points,undefined);assert.ok(blocked.expandedNodes>0,'bounded escape search confirms there is no valid terrain');
  const allowedRouter=createTerrainRouter(s.grid,s.buffer,{maxSlopeDegrees:55});
  const allowed=allowedRouter.route(request);
  assert.equal(allowed.status,'ok');
  // Quadratic sidehilling can favour an up/down detour. Test level-segment
  // passability directly instead of assuming the cheapest route stays level.
  const level=allowedRouter.scorePolyline({points:[request.start,request.end]});
  assert.equal(level.feasible,true);assert.ok(level.metrics.ascent<1e-5);
  const diagonal=scene(41,41,(x,y)=>100+0.8*x+0.8*y);
  const across={start:diagonal.coordinate(8,32),end:diagonal.coordinate(32,8)};
  assert.equal(createTerrainRouter(diagonal.grid,diagonal.buffer).route(across).status,'blocked-slope',
    'two individually sub-limit gradients combine into an over-limit hillside');
  assert.equal(createTerrainRouter(diagonal.grid,diagonal.buffer,{maxSlopeDegrees:50}).route(across).status,'ok');
});

test('routes detour around a finite cliff and smoothing never cuts back through it',async()=>{
  const {createTerrainRouter}=await routerModule;
  const {createWaterBarrier}=await import('../tools/route-review/water.mjs');
  const s=scene(65,65,(x,y)=>x>=30&&x<=32&&y>=12&&y<=52?104:100);
  // The elevated obstacle and the one-native-cell interpolation fringe around
  // it form a closed rectangle, independent of the router's slope checker.
  const ring=[[29,11],[33,11],[33,53],[29,53],[29,11]].map(p=>s.coordinate(...p));
  const barrier=createWaterBarrier({type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[ring]}}]});
  const request={start:s.coordinate(8,32),end:s.coordinate(56,32)};
  const weights={distance:1,ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0};
  for(const smoothing of [false,true]) {
    const result=createTerrainRouter(s.grid,s.buffer,{weights,smoothing}).route(request);
    assert.equal(result.status,'ok');assert.ok(result.metrics.length>60);
    for(let i=1;i<result.points.length;i++)assert.equal(barrier.segmentBlocked(result.points[i-1],result.points[i]),false,
      'every returned edge must stay outside the cliff, even with every optional terrain penalty zero');
  }
});

test('local slope escapes do not bypass the remaining cliff between ordinary route legs',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(41,33,x=>x===19?103:100);
  const router=createTerrainRouter(s.grid,s.buffer);
  const request={start:s.coordinate(8,16),end:s.coordinate(32,16),waypoints:[s.coordinate(18.5,16)]};
  for(const straightLegs of [[false,false],[true,false],[false,true]]) {
    const result=router.route({...request,straightLegs});
    assert.equal(result.status,straightLegs[1]?'ok':'no-route',result.message);
    assert.equal(result.anchorEscapes[0].anchorIndex,1);
    if(!straightLegs[1])assert.equal(result.points,undefined);
  }
  const explicit=router.route({...request,straightLegs:[true,true]});
  assert.equal(explicit.status,'ok');assert.deepEqual(explicit.points,[request.start,...request.waypoints,request.end]);
  assert.equal(explicit.expandedNodes,0);assert.equal(explicit.metrics.cost,null);
  const crossing={...request,waypoints:[s.coordinate(16,16),s.coordinate(22,16)],straightLegs:[false,true,false]};
  const partial=router.route(crossing);
  assert.equal(partial.status,'ok');assert.equal(partial.overrides.length,1);
  assert.equal(router.route(request).status,'no-route','override cannot alter cached normal edges');
  const coincident=router.route({start:request.waypoints[0],end:request.waypoints[0]});
  assert.equal(coincident.status,'ok');assert.equal(coincident.anchorEscapes.length,2,'coincident blocked anchors still carry explicit escape warnings');
});

test('slope limit validation does not accept missing numeric meaning or a disabled cutoff',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(9,9);
  for(const maxSlopeDegrees of [0,90,-1,NaN,Infinity,null,'45'])
    assert.throws(()=>createTerrainRouter(s.grid,s.buffer,{maxSlopeDegrees}),/Maximum ground slope/);
});

const trailCollection=coordinates=>({type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates}}]});
test('route slope permits switchbacks while the separate ground limit remains enforced',async()=>{
  const {createTerrainRouter}=await routerModule;const {distance,elevationSampler}=await coreModule;
  const s=scene(81,81,(_x,y)=>100+.7*y),start=s.coordinate(40,5),end=s.coordinate(40,74);
  const r=createTerrainRouter(s.grid,s.buffer,{maxRouteSlopeDegrees:20,maxSlopeDegrees:45}).route({start,end});
  assert.equal(r.status,'ok',r.message);const sample=elevationSampler(s.grid,s.buffer);
  assert.ok(r.metrics.length>130,'climb is spread over a longer zigzag path');
  for(let i=1;i<r.points.length;i++)assert.ok(Math.abs(sample(r.points[i])-sample(r.points[i-1]))/distance(r.points[i-1],r.points[i])<=Math.tan(20*Math.PI/180)+1e-5);
  assert.equal(createTerrainRouter(s.grid,s.buffer,{maxRouteSlopeDegrees:20,maxSlopeDegrees:25}).route({start,end}).status,'blocked-slope');
});
test('switchback cost reuse preserves directed routes and Strava history across repeated legs',async()=>{
  const {createTerrainRouter}=await routerModule;
  const s=scene(81,81,(_x,y)=>100+.7*y),a=s.coordinate(40,5),b=s.coordinate(40,74),c=s.coordinate(16,40);
  const heatmap=patternedHeat(s,(x,y)=>.12*Math.exp(-(((x-40-14*Math.sin(y/16))/5)**2)));
  const settings={heatmap,useHeatmap:true,useTrails:false,smoothing:false,maxRouteSlopeDegrees:20,maxSlopeDegrees:45};
  const router=createTerrainRouter(s.grid,s.buffer,settings);
  let histories=0;
  for(const request of [{start:a,end:b},{start:b,end:a},{start:a,end:b,waypoints:[c]},{start:a,end:b}]){
    const cached=router.route(request),fresh=createTerrainRouter(s.grid,s.buffer,settings).route(request);
    assert.equal(cached.status,'ok',cached.message);assert.deepEqual(cached,fresh);
    histories+=cached.extraStateCount;
    assert.ok(cached.metrics.length>100,'the steep hillside requires switchback headings');
  }
  assert.ok(histories>0,'the searches revisit locations with distinct Strava following histories');
});
test('mapped lines have lower horizontal and vertical cost and alone bypass slope limits',async()=>{
  const {createTerrainRouter}=await routerModule;const s=scene(61,21,x=>100+.8*x),start=s.coordinate(5,10),end=s.coordinate(55,10);
  const trails=trailCollection([start,end]);
  const low=createTerrainRouter(s.grid,s.buffer,{trails,maxSlopeDegrees:15,maxRouteSlopeDegrees:10}).route({start,end});
  assert.equal(low.status,'ok',low.message);assert.ok(low.metrics.trailLength>49);
  const normal=createTerrainRouter(s.grid,s.buffer,{useTrails:false,maxSlopeDegrees:60,maxRouteSlopeDegrees:60}).route({start,end});
  assert.equal(normal.status,'ok');assert.ok(Math.abs(low.metrics.breakdown.ascent/normal.metrics.breakdown.ascent-.2)<1e-5);
  assert.ok(Math.abs(low.metrics.breakdown.distance/low.metrics.length-.2)<1e-5);
  for(const key of ['steepGrade','crossSlope','gully','spur'])assert.equal(low.metrics.breakdown[key],0,'published trail tread avoids off-track terrain penalties');
  assert.ok(Math.abs(Object.values(low.metrics.breakdown).reduce((a,b)=>a+b,0)-low.metrics.cost)<1e-6);
  assert.equal(createTerrainRouter(s.grid,s.buffer,{trails,useTrails:false,maxSlopeDegrees:15}).route({start,end}).status,'blocked-slope');
  assert.equal(createTerrainRouter(s.grid,s.buffer,{trails,maxSlopeDegrees:15}).route({start:s.coordinate(5,12),end}).status,'blocked-slope','nearby ground does not inherit a trail slope exception');
  for(const p of low.points)assert.ok(Math.abs(s.cell(p)[1]-10)<.001,'follows the published line');
});
test('mapped trails and enabled roads cross mapped and tidal water, but off-line edges and missing terrain do not',async()=>{
  const {createTerrainRouter}=await routerModule;const s=scene(41,21),start=s.coordinate(4,10),end=s.coordinate(36,10),trails=trailCollection([start,end]);
  const water={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[s.coordinate(19,0),s.coordinate(21,0),s.coordinate(21,20),s.coordinate(19,20),s.coordinate(19,0)]]}}]};
  const roads={...trails,features:trails.features.map(f=>({...f,properties:{kind:'road'}}))};
  for(const key of ['water','intermittentWater']) {
    const router=options=>createTerrainRouter(s.grid,s.buffer,{[key]:water,[key+'BufferMeters']:1,...options});
    for(const options of [{trails},{trails:roads,includeRoads:true}]) {
      const enabled=router(options),path=enabled.route({start,end});
      assert.equal(path.status,'ok',key);assert.ok(path.metrics.trailLength>30);
      assert.equal(enabled.scorePolyline({points:[start,end]}).feasible,true);
      assert.equal(enabled.scorePolyline({points:[s.coordinate(4,11),s.coordinate(36,11)]}).feasible,false,'parallel off-line crossing cannot borrow the exception');
    }
    for(const options of [{trails:roads},{trails:roads,includeRoads:true,useTrails:false},{trails,useTrails:false}]) {
      assert.equal(router(options).route({start,end}).status,'no-route',key);
    }
  }
  const missing=scene(41,21,x=>x===20?-9999:100);
  for(const options of [{trails},{trails:roads,includeRoads:true}])assert.equal(createTerrainRouter(missing.grid,missing.buffer,{water,...options}).route({start,end}).status,'no-route');
});

test('trail departure is a one-off cost that discourages shortcuts without blocking required departures',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(81,141),start=s.coordinate(25,20),end=s.coordinate(55,20);
  const trails=trailCollection([start,s.coordinate(25,120),s.coordinate(55,120),end]);
  const weights={ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0};
  const off=createTerrainRouter(s.grid,s.buffer,{trails,weights:{...weights,leaveTrail:0}}).route({start,end});
  const router=createTerrainRouter(s.grid,s.buffer,{trails,weights:{...weights,leaveTrail:100}});
  const on=router.route({start,end});
  assert.equal(off.status,'ok');assert.equal(on.status,'ok');
  assert.ok(off.metrics.trailDepartures>0);assert.ok(on.metrics.trailLength>225);
  assert.equal(on.metrics.trailDepartures,0);assert.equal(on.metrics.breakdown.leaveTrail,0);
  assert.ok(on.travelSegments.every(s=>s.mode==='trail'));
  const forced=router.route({start,end:s.coordinate(55,15)});
  assert.equal(forced.status,'ok');assert.equal(forced.metrics.trailDepartures,1);
  assert.equal(forced.metrics.breakdown.leaveTrail,100);
  assert.ok(Math.abs(forced.metrics.cost-Object.values(forced.metrics.breakdown).reduce((a,b)=>a+b,0))<1e-6);
  const disabled=createTerrainRouter(s.grid,s.buffer,{trails,useTrails:false,weights}).route({start,end});
  assert.equal(disabled.metrics.trailDepartures,0);assert.equal(disabled.metrics.breakdown.leaveTrail,0);
  assert.ok(disabled.travelSegments.every(s=>s.mode==='bushbash'));
});

function studyHeat(s,alpha){
  const [lon,lat]=s.coordinate(0,0),n=2**15;
  const minX=Math.floor((lon+180)/360*n),minY=Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n);
  return {z:15,minX,minY,columns:2,rows:2,tileSize:512,data:new Uint8Array(1024*1024).fill(alpha)};
}
function patternedHeat(s,pattern){
  const heat=studyHeat(s,0),world=2*Math.PI*R,pixel=world/(2**heat.z*heat.tileSize);
  const width=heat.columns*heat.tileSize;
  for(let y=0;y<heat.rows*heat.tileSize;y++)for(let x=0;x<width;x++){
    const px=(heat.minX*heat.tileSize+x+.5)*pixel-world/2,py=world/2-(heat.minY*heat.tileSize+y+.5)*pixel;
    const cx=(px-s.grid.transform[0])/s.grid.transform[1]-.5,cy=(py-s.grid.transform[3])/s.grid.transform[5]-.5;
    heat.data[y*width+x]=Math.round(255*Math.cbrt(Math.max(0,Math.min(1,pattern(cx,cy)))));
  }
  return heat;
}
test('route and recorded scoring assumptions retain the selected personal heatmap source and revision',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(25,25),start=s.coordinate(4,12),end=s.coordinate(20,12);
  const options={heatmap:studyHeat(s,128),useHeatmap:true,useTrails:false,smoothing:false,heatmapActivity:'sport_Hike',heatmapSource:'my-hikes',heatmapRevision:'a'.repeat(24)};
  const router=createTerrainRouter(s.grid,s.buffer,options),result=router.route({start,end}),score=router.scorePolyline([start,end]);
  assert.equal(result.status,'ok');
  for(const value of [router.assumptions,result.assumptions,score.assumptions]) {
    assert.equal(value.heatmap.sourceId,'my-hikes');assert.equal(value.heatmap.revision,options.heatmapRevision);
    assert.match(value.heatmap.source,/my-hikes\/sport_Hike\/purple/);
  }
});
test('faint Strava traces give a proportional travel discount without granting slope exceptions',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(65,33),start=s.coordinate(4,16),end=s.coordinate(60,16);
  for(const alpha of [1,32,64,128,255]){
    const result=createTerrainRouter(s.grid,s.buffer,{heatmap:studyHeat(s,alpha),useHeatmap:true,useTrails:false,smoothing:false}).route({start,end});
    assert.equal(result.status,'ok');
    assert.ok(Math.abs(result.metrics.cost/result.metrics.length-(1-.65*alpha/255))<1e-10,
      `alpha ${alpha} must reduce travel cost linearly`);
    assert.ok(Math.abs(result.metrics.heatmapLength/result.metrics.length-alpha/255)<1e-10);
    assert.equal(result.metrics.breakdown.heatmapCenter,0,'uniform heat must not invent a centre penalty');
  }
  const steep=scene(61,21,x=>100+.8*x),request={start:steep.coordinate(5,10),end:steep.coordinate(55,10)};
  for(const maxSlopeDegrees of [15,60])for(const alpha of [64,217,241,242]){
    const result=createTerrainRouter(steep.grid,steep.buffer,{heatmap:studyHeat(steep,alpha),useHeatmap:true,useTrails:false,maxSlopeDegrees,maxRouteSlopeDegrees:10}).route(request);
    assert.equal(result.status,alpha>=242?'ok':maxSlopeDegrees===15?'blocked-slope':'no-route',
      `alpha ${alpha} preserves the existing ground and along-route slope exception boundary`);
  }
});
test('a uniform heat boundary does not establish following while faint pixels still reduce travel cost',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(65,17),start=s.coordinate(8,8),end=s.coordinate(56,8);
  for(const alpha of [25,26]){
    const heat=patternedHeat(s,(x)=>x<32?(alpha/255)**3:0);
    const result=createTerrainRouter(s.grid,s.buffer,{heatmap:heat,useHeatmap:true,useTrails:false,smoothing:false}).route({start,end});
    assert.equal(result.status,'ok');
    assert.equal(result.metrics.heatmapDepartures,0);
    assert.equal(result.metrics.breakdown.leaveHeatmap,0);
    assert.ok(result.metrics.breakdown.distance<result.metrics.length,'both sides of the departure threshold still receive a travel discount');
  }
});
test('actual perpendicular and oblique routes cross broad faint heat without a departure detour',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(129,129),heatmap=patternedHeat(s,x=>((90/255)*Math.exp(-(((x-64)/15)**2)))**3);
  const weights={ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0,heatmapCost:1,heatmapCenter:0};
  const free=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,smoothing:false,weights:{...weights,leaveHeatmap:0}});
  const protectedRouter=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,smoothing:true,weights:{...weights,leaveHeatmap:1000}});
  for(const [a,b]of [[[8,64],[120,64]],[[8,8],[120,120]]])for(const reverse of [false,true]) {
    const request={start:s.coordinate(...(reverse?b:a)),end:s.coordinate(...(reverse?a:b))},baseline=free.route(request),route=protectedRouter.route(request);
    assert.equal(route.status,'ok',route.message);assert.equal(route.metrics.heatmapDepartures,0);assert.equal(route.metrics.breakdown.leaveHeatmap,0);
    assert.ok(route.metrics.heatmapLength>0,'the route actually crosses the supplied heat');
    assert.ok(route.metrics.length<=baseline.metrics.length*1.001,'the exit setting cannot send a simple crossing around the trace');
  }
});
test('empty retained Strava data does not broaden the search when no discounted travel exists',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(161,161),request={start:s.coordinate(12,12),end:s.coordinate(148,148)};
  const baseline=createTerrainRouter(s.grid,s.buffer,{useHeatmap:false,useTrails:false,smoothing:false}).route(request);
  const empty=createTerrainRouter(s.grid,s.buffer,{useHeatmap:true,useTrails:false,heatmap:studyHeat(s,0),smoothing:false}).route(request);
  assert.equal(empty.status,'ok');assert.deepEqual(empty.points,baseline.points);assert.deepEqual(empty.metrics,baseline.metrics);
  assert.equal(empty.expandedNodes,baseline.expandedNodes,'an absent discount must not weaken the admissible lower bound');
});
test('directed mapped-edge caches preserve fresh routes, costs and arrival-state search across ordered and reversed legs',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(81,81,(x,y)=>100+.1*x+.05*y);
  const a=s.coordinate(8,8),b=s.coordinate(12,64),c=s.coordinate(68,64),d=s.coordinate(72,8);
  const trails=trailCollection([a,b,c,d]);
  const water={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[s.coordinate(35,25),s.coordinate(45,25),s.coordinate(45,45),s.coordinate(35,45),s.coordinate(35,25)]]}}]};
  const heatmap=patternedHeat(s,(x,y)=>.3*Math.exp(-(((y-64)/8)**2)));
  const settings={trails,water,heatmap,useTrails:true,useHeatmap:true,smoothing:true};
  const warm=createTerrainRouter(s.grid,s.buffer,settings);
  for(const request of [{start:a,end:d,waypoints:[b,c]},{start:d,end:a,waypoints:[c,b]},
    {start:s.coordinate(4,40),end:s.coordinate(76,40)},{start:a,end:d,waypoints:[b,c]}]){
    const cached=warm.route(request),fresh=createTerrainRouter(s.grid,s.buffer,settings).route(request);
    assert.equal(cached.status,'ok',cached.message);
    assert.deepEqual(cached,fresh,'memoized native costs must preserve exact directed paths, metrics and expansion counts');
  }
});
test('a broad faint trace can incur a departure cost but cannot grant a slope exception',async()=>{
  const {createTerrainRouter}=await routerModule,{heatmapTraceSamplers,HEATMAP_STRONG_THRESHOLD}=await import('../tools/route-review/heatmap.mjs');
  const s=scene(97,145,x=>Math.abs(x-40)<3?100:-9999),heatmap=patternedHeat(s,(x,y)=>Math.abs(x-40)<16&&y<64?(100/255)**3:0);
  const start=s.coordinate(40,8),end=s.coordinate(40,136),samplers=heatmapTraceSamplers(heatmap);
  const xy=[R*start[0]*Math.PI/180,R*Math.asinh(Math.tan(start[1]*Math.PI/180))];
  assert.ok(samplers.travel(...xy)>=HEATMAP_STRONG_THRESHOLD,'width can make a faint core strongly preferred');
  assert.ok(samplers.raw(...xy)<HEATMAP_STRONG_THRESHOLD);
  const result=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,smoothing:false}).route({start,end});
  assert.equal(result.status,'ok');assert.equal(result.metrics.heatmapDepartures,1);assert.equal(result.metrics.breakdown.leaveHeatmap,100);
  const smoothed=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,smoothing:true}).route({start,end});
  assert.equal(smoothed.status,'ok');assert.equal(smoothed.metrics.heatmapDepartures,1);
  const rescored=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,scoringOnly:true}).scorePolyline({points:smoothed.points});
  assert.equal(rescored.metrics.heatmapDepartures,smoothed.metrics.heatmapDepartures,'recorded scoring uses the same off-trace distance');
  assert.equal(rescored.metrics.breakdown.leaveHeatmap,smoothed.metrics.breakdown.leaveHeatmap,'the same departure charge is used when rescoring');
  assert.ok(Math.abs(smoothed.metrics.cost-Object.values(smoothed.metrics.breakdown).reduce((a,b)=>a+b,0))<1e-6);
  const reversed=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,smoothing:true}).route({start:end,end:start});
  assert.equal(reversed.status,'ok');assert.equal(reversed.metrics.heatmapDepartures,0,'entering then ending on the trace is not an exit');
  const reset=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,smoothing:true}).route({start,end,waypoints:[s.coordinate(40,45)]});
  assert.equal(reset.status,'ok');assert.equal(reset.metrics.heatmapDepartures,0,'required anchors reset following for independent ordered legs');
  const capped=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,maxHeatStates:1}).route({start,end});
  assert.equal(capped.status,'budget-exceeded');assert.match(capped.message,/Strava-following memory budget/);assert.equal(capped.points,undefined);assert.equal(capped.extraStateCount,1);
  const steep=scene(97,97,(x,y)=>100+.8*y);
  assert.equal(createTerrainRouter(steep.grid,steep.buffer,{heatmap,useHeatmap:true,useTrails:false,maxSlopeDegrees:15,maxRouteSlopeDegrees:10}).route({start:steep.coordinate(40,20),end:steep.coordinate(40,80)}).status,'blocked-slope');
});
test('long branching heat routes keep distinct following histories and report an explicit small-cap failure',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(129,801),p=s.coordinate;
  const heatmap=patternedHeat(s,(x,y)=>Math.max(
    Math.exp(-(((x-40-12*Math.sin(y/80))/8)**2)),
    .8*Math.exp(-(((x-88)/7)**2)),
    ...[140,300,460,620].map(row=>.75*Math.exp(-(((y-row)/6)**2))))**3);
  const options={heatmap,useHeatmap:true,useTrails:false,smoothing:false};
  const request={start:p(40,8),end:p(88,790),waypoints:[p(40,400)]};
  const capped=createTerrainRouter(s.grid,s.buffer,{...options,maxHeatStates:32}).route(request);
  assert.equal(capped.status,'budget-exceeded');assert.equal(capped.extraStateCount,32);assert.equal(capped.points,undefined);
  const router=createTerrainRouter(s.grid,s.buffer,options),result=router.route(request);
  assert.equal(result.status,'ok',result.message);assert.ok(result.extraStateCount>32);
  const {HEAT_STATES_PER_NODE}=await import('../tools/route-review/heat-state-index.mjs');
  assert.equal(result.extraStateLimit,Math.min(4194304,router.assumptions.lattice.nodes*HEAT_STATES_PER_NODE),'small graphs use a bounded history allowance');
  assert.deepEqual(result.waypointIndices.map(i=>result.points[i]),[request.start,...request.waypoints,request.end]);
  assert.deepEqual(router.route(request),result,'reusing storage for later legs or requests cannot retain old arrivals');
});

test('optional gradual and refundable exits agree between search, smoothing and recorded scoring',async()=>{
  const {createTerrainRouter}=await routerModule;
  const s=scene(97,177,x=>Math.abs(x-40)<3?100:-9999);
  const heatmap=patternedHeat(s,(x,y)=>Math.abs(x-40)<8&&(y<64||y>=96&&y<128)?.5:0);
  const start=s.coordinate(40,8),end=s.coordinate(40,156),rejoined=s.coordinate(40,120);
  const base={heatmap,useHeatmap:true,useTrails:false,heatmapProcessing:'original',weights:{heatmapCenter:0,leaveHeatmap:400}};
  const scores=[];
  for(const heatmapExitRefund of [false,true]) {
    const options={...base,heatmapGradualExit:true,heatmapExitRefund};
    const scorer=createTerrainRouter(s.grid,s.buffer,{...options,scoringOnly:true});
    const short=scorer.scorePolyline({points:[start,s.coordinate(40,88)]});
    assert.equal(short.status,'ok');
    assert.ok(short.metrics.breakdown.leaveHeatmap>150&&short.metrics.breakdown.leaveHeatmap<230,'an off-trace endpoint retains its partial ramp');
    const joined=scorer.scorePolyline({points:[start,rejoined]});
    assert.equal(joined.status,'ok');
    if(heatmapExitRefund)assert.equal(joined.metrics.breakdown.leaveHeatmap,0,'a sub-50 m excursion is refunded after rejoining');
    else assert.ok(joined.metrics.breakdown.leaveHeatmap>200&&joined.metrics.breakdown.leaveHeatmap<300,'retained mode pays the short gap proportionally');
    for(const smoothing of [false,true]) {
      const router=createTerrainRouter(s.grid,s.buffer,{...options,smoothing});
      const route=router.route({start,end});assert.equal(route.status,'ok',route.message);
      const score=scorer.scorePolyline({points:route.points});assert.equal(score.status,'ok');
      assert.ok(Math.abs(route.metrics.breakdown.leaveHeatmap-score.metrics.breakdown.leaveHeatmap)<1e-7,'final geometry uses the same fractional exit cost');
      assert.equal(route.metrics.heatmapDepartures,0,'neither off-trace interval reaches 50 m');
      assert.ok(route.metrics.breakdown.leaveHeatmap>0,'partial costs exist without a completed departure');
      assert.ok(Math.abs(route.metrics.cost-Object.values(route.metrics.breakdown).reduce((a,b)=>a+b,0))<1e-6);
      if(!smoothing)scores.push(route.metrics.breakdown.leaveHeatmap);
      const stop=s.coordinate(40,88),withStop=router.route({start,end,waypoints:[stop]});
      assert.equal(withStop.status,'ok');
      const withStopScore=scorer.scorePolyline({points:withStop.points,resetIndices:withStop.waypointIndices.slice(1,-1)});
      assert.ok(Math.abs(withStop.metrics.breakdown.leaveHeatmap-withStopScore.metrics.breakdown.leaveHeatmap)<1e-7,'an off-trace required stop settles its ramp before resetting');
    }
  }
  assert.ok(scores[0]>scores[1]+200,'refund changes the actual exit cost, not just the labels');
  const fixed=createTerrainRouter(s.grid,s.buffer,{...base,heatmapGradualExit:false,heatmapExitRefund:true,smoothing:false}).route({start,end});
  assert.equal(fixed.status,'ok');assert.equal(fixed.metrics.breakdown.leaveHeatmap,800,'refund checkbox is inert when gradual charging is off');
});

test('starting on a trace is uncommitted, so a short departure or crossing has no inherited exit penalty',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(81,141),start=s.coordinate(25,20),end=s.coordinate(55,20);
  const heatmap=patternedHeat(s,(x,y)=>y>=16&&y<=124&&((Math.abs(x-25)<=4)||(Math.abs(x-55)<=4)||(y>=116&&x>=25&&x<=55))?1:0);
  const weights={ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0,heatmapCenter:0};
  const without=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,weights:{...weights,leaveHeatmap:0}}).route({start,end});
  assert.equal(without.status,'ok');assert.ok(without.metrics.length<40);assert.equal(without.metrics.heatmapDepartures,0);
  for(const smoothing of [false,true]){
    const router=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:true,useTrails:false,smoothing,weights:{...weights,leaveHeatmap:100}});
    const kept=router.route({start,end});assert.equal(kept.status,'ok');assert.ok(kept.metrics.length<40);assert.equal(kept.metrics.heatmapDepartures,0);
    const exited=router.route({start,end:s.coordinate(25,5)});assert.equal(exited.metrics.heatmapDepartures,0);assert.equal(exited.metrics.breakdown.leaveHeatmap,0);
    const entered=router.route({start:s.coordinate(25,5),end:start});assert.equal(entered.metrics.heatmapDepartures,0);assert.equal(entered.metrics.breakdown.leaveHeatmap,0);
    assert.ok(Math.abs(exited.metrics.cost-Object.values(exited.metrics.breakdown).reduce((a,b)=>a+b,0))<1e-6);
  }
  const disabled=createTerrainRouter(s.grid,s.buffer,{heatmap,useHeatmap:false,weights:{...weights,leaveHeatmap:2000}}).route({start,end});
  assert.equal(disabled.metrics.heatmapDepartures,0);assert.equal(disabled.metrics.breakdown.leaveHeatmap,0);
});
test('Strava centre preference follows a hairpin core rather than cutting its broad halo',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(101,161),start=s.coordinate(25,25),end=s.coordinate(75,25);
  const heatmap=patternedHeat(s,(x,y)=>{
    const d=y>100?Math.abs(Math.hypot(x-50,y-100)-25):y>=25?Math.min(Math.abs(x-25),Math.abs(x-75)):Math.min(Math.hypot(x-25,y-25),Math.hypot(x-75,y-25));
    return Math.exp(-.5*(Math.max(0,d-7)/4)**2);
  });
  const weights={ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0,leaveHeatmap:1000};
  const water={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[s.coordinate(42,-2),s.coordinate(58,-2),s.coordinate(58,112),s.coordinate(42,112),s.coordinate(42,-2)]]}}]};
  const run=heatmapCenter=>createTerrainRouter(s.grid,s.buffer,{heatmap,water,useHeatmap:true,useTrails:false,weights:{...weights,heatmapCenter}}).route({start,end});
  const before=run(0),after=run(6);
  assert.equal(before.status,'ok');assert.equal(after.status,'ok');
  const apex=r=>Math.max(...r.points.map(p=>s.cell(p)[1]));
  assert.ok(apex(after)>apex(before)+4,`centre preference should round the bend: ${apex(before)} -> ${apex(after)}`);
  assert.ok(apex(after)>119&&apex(after)<131,`route stays near the 5 m free corridor at the apex: ${apex(after)}`);
  assert.equal(after.metrics.heatmapDepartures,0);assert.ok(after.metrics.breakdown.heatmapCenter>0);
});
test('mapped-trail and Strava modes choose independent paths even with both datasets retained',async()=>{
  const {createTerrainRouter}=await routerModule,{routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {withRoutingMode}=await import('../tools/route-review/routing-mode.mjs');
  const s=scene(81,141),start=s.coordinate(25,20),end=s.coordinate(55,20);
  const trails=trailCollection([start,s.coordinate(25,120),s.coordinate(55,120),end]),heatmap=studyHeat(s,255);
  const settings=routingSettings();Object.assign(settings.weights,{ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0,trailCost:.2,leaveTrail:100});
  const results={};
  for(const mode of ['terrain','trails','strava','both']){
    results[mode]=createTerrainRouter(s.grid,s.buffer,{...withRoutingMode(settings,mode),trails,heatmap}).route({start,end});
    assert.equal(results[mode].status,'ok',results[mode].message);
  }
  assert.ok(results.trails.metrics.trailLength>225);assert.equal(results.trails.metrics.heatmapLength,0);
  assert.ok(results.strava.metrics.length<35);assert.equal(results.strava.metrics.trailLength,0);assert.equal(results.strava.assumptions.trails.nodes,0);
  assert.ok(results.strava.travelSegments.every(s=>s.mode==='heatmap'));
  assert.ok(results.terrain.travelSegments.every(s=>s.mode==='bushbash'));
  assert.ok(results.both.metrics.trailLength>225,'Both allows the mapped trail and its departure cost');
  const noHeat=createTerrainRouter(s.grid,s.buffer,{...withRoutingMode(settings,'trails'),trails}).route({start,end});
  assert.deepEqual(results.trails.points,noHeat.points);assert.equal(results.trails.metrics.cost,noHeat.metrics.cost,'disabled retained heat cannot influence the score or path');
});
test('heat intensity discounts all costs, only strong enabled heat overrides slopes, and water/nodata remain barriers',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(61,21,x=>100+.8*x),start=s.coordinate(5,10),end=s.coordinate(55,10),heatmap=studyHeat(s,255);
  const settings={heatmap,useHeatmap:true,maxSlopeDegrees:15,maxRouteSlopeDegrees:10};
  const strong=createTerrainRouter(s.grid,s.buffer,settings).route({start,end});assert.equal(strong.status,'ok',strong.message);assert.ok(strong.metrics.heatmapLength>49);
  assert.ok(strong.travelSegments.every(s=>s.mode==='heatmap'));
  const ordinary=createTerrainRouter(s.grid,s.buffer,{maxSlopeDegrees:60,maxRouteSlopeDegrees:60}).route({start,end});
  assert.ok(Math.abs(strong.metrics.breakdown.ascent/ordinary.metrics.breakdown.ascent-.35)<1e-5);
  assert.ok(Math.abs(strong.metrics.breakdown.distance/strong.metrics.length-.35)<1e-5);
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...settings,useHeatmap:false}).route({start,end}).status,'blocked-slope');
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...settings,heatmap:studyHeat(s,180)}).route({start,end}).status,'blocked-slope');
  const water={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[s.coordinate(29,0),s.coordinate(31,0),s.coordinate(31,20),s.coordinate(29,20),s.coordinate(29,0)]]}}]};
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...settings,water}).route({start,end}).status,'no-route');
  const missing=scene(61,21,(x)=>x===30?-9999:100+.8*x);
  assert.equal(createTerrainRouter(missing.grid,missing.buffer,settings).route({start,end}).status,'no-route');
});

test('sidehilling is quadratic in native cross-grade, matching linear at 15 percent',async()=>{
  const {createTerrainRouter}=await routerModule;
  const weights={distance:1,ascent:0,descent:0,steepGrade:0,crossSlope:8,gully:0,spur:0};
  for(const grade of [-.30,-.15,-.075,0,.075,.15,.30]) {
    const s=scene(65,33,(_,y)=>100+grade*y),points=[s.coordinate(8,16),s.coordinate(56,16)];
    const router=createTerrainRouter(s.grid,s.buffer,{weights,useTrails:false,useHeatmap:false,smoothing:false});
    const scored=router.scorePolyline({points});assert.equal(scored.status,'ok');
    const expected=8*grade*grade/.15;
    assert.ok(Math.abs(scored.metrics.breakdown.crossSlope/scored.metrics.length-expected)<.0001,`grade ${grade} uses the quadratic integral`);
    const uphill=router.scorePolyline({points:[s.coordinate(32,4),s.coordinate(32,28)]});
    assert.ok(uphill.metrics.breakdown.crossSlope<1e-8,'travelling along the hillside gradient has no cross-slope cost');
    const route=router.route({start:points[0],end:points[1]});assert.equal(route.status,'ok');
    const repriced=router.scorePolyline({points:route.points});
    assert.ok(Math.abs(route.metrics.cost-repriced.metrics.cost)<.001,'search and displayed polyline use the same cost');
  }
});
