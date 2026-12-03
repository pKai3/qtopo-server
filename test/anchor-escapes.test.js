const {test}=require('node:test');
const assert=require('node:assert/strict');
const engine=import('../tools/route-review/routing.mjs'),waterModule=import('../tools/route-review/water.mjs');
const R=6378137,ll=(x,y)=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI],xy=p=>[p[0]*R*Math.PI/180,R*Math.asinh(Math.tan(p[1]*Math.PI/180))];
const rectangle=(x1,y1,x2,y2)=>[[x1,y1],[x2,y1],[x2,y2],[x1,y2],[x1,y1]].map(p=>ll(...p));
const water=(...rings)=>({type:'FeatureCollection',features:rings.map(r=>({type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[r]}}))});
const plain={distance:1,ascent:0,descent:0,crossSlope:0,gully:0,spur:0,steepGrade:0,leaveTrail:0,leaveHeatmap:0,heatmapCenter:0};
function scene({width=101,height=81,pixel=1,elevation=()=>100}={}) {
  const grid={width,height,transform:[0,pixel,0,height*pixel,0,-pixel],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999},buffer=new Float32Array(width*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)buffer[y*width+x]=elevation(x,y);
  return {grid,buffer:buffer.buffer};
}
function assertRanges(result,barrier) {
  const exceptional=new Set();
  for(const e of result.anchorEscapes)for(const range of e.ranges) {
    for(let i=range.startPointIndex+1;i<=range.endPointIndex;i++)exceptional.add(i);
    const actual=result.points.slice(range.startPointIndex,range.endPointIndex+1);
    assert.deepEqual(actual[0],e.points[0][0]===actual[0][0]&&e.points[0][1]===actual[0][1]?e.points[0]:e.points.at(-1));
    assert.ok(result.travelSegments.some(s=>s.mode==='anchor-escape'&&s.startPointIndex<=range.startPointIndex&&s.endPointIndex>=range.endPointIndex));
  }
  for(let i=1;i<result.points.length;i++)if(!exceptional.has(i))assert.equal(barrier.segmentBlocked(result.points[i-1],result.points[i]),false,'ordinary route keeps all water restrictions');
}

test('water interval queries retain thin dry gaps and shoreline margins for local-only escapes',async()=>{
  const {createWaterBarrier}=await waterModule;
  const b=createWaterBarrier(water(rectangle(20,0,24.9,100),rectangle(25,0,30,100)));
  assert.equal(b.blockedIntervals(ll(21,40),ll(29,40)).length,2);
  const margin=createWaterBarrier(water(rectangle(20,20,40,60)),{bufferMeters:10});
  const intervals=margin.blockedIntervals(ll(0,40),ll(60,40));assert.equal(intervals.length,1);
  assert.ok(Math.abs(intervals[0][0]-1/6)<1e-6);assert.ok(Math.abs(intervals[0][1]-5/6)<1e-6);
});

test('A, B and interior anchors escape locally while preserving exact geometry, warnings and smoothing ranges',async()=>{
  const {createTerrainRouter}=await engine,{createWaterBarrier}=await waterModule,s=scene(),collection=water(rectangle(30,25,55,55)),barrier=createWaterBarrier(collection,{bufferMeters:5});
  const settings={weights:plain,water:collection,waterBufferMeters:5,useTrails:false,smoothing:true},router=createTerrainRouter(s.grid,s.buffer,settings),blocked=ll(34,40),land=ll(10,40);
  let reference;
  for(const request of [{start:blocked,end:land},{start:land,end:blocked},{start:land,end:ll(85,40),waypoints:[blocked]}]) {
    const r=router.route(request);assert.equal(r.status,'ok',r.message);assert.deepEqual(r.points[0],request.start);assert.deepEqual(r.points.at(-1),request.end);
    const index=request.waypoints?1:request.start===blocked?0:1,e=r.anchorEscapes[0];assert.equal(e.anchorIndex,index);assert.equal(e.reason,'water');
    assert.deepEqual(e.points[0],blocked);assert.equal(barrier.pointBlocked(e.points.at(-1)),false);assert.ok(e.length<20);
    assert.equal(e.ranges.length,request.waypoints?2:1);assert.equal(r.warnings[0].kind,'anchor-escape');assert.match(r.warnings[0].message,/has not moved/);
    if(reference)assert.deepEqual(e.points,reference);else reference=e.points;
    assertRanges(r,barrier);
    const score=router.scorePolyline({points:r.points});assert.equal(score.feasible,false,'recorded traces gain no automatic exception');assert.ok(score.violations.some(v=>v.kind==='water'));
    assert.ok(Math.abs(score.metrics.cost-r.metrics.cost)<1e-6,'connector terrain costs are still reported');
  }
  const unsmoothed=createTerrainRouter(s.grid,s.buffer,{...settings,smoothing:false}).route({start:blocked,end:land});assert.deepEqual(unsmoothed.anchorEscapes[0].points,reference);
});

test('nearest exit is independent of destination and never shortcuts a second water body or dry gap',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),collection=water(rectangle(20,-1,24.9,82),rectangle(25,-1,30,82)),router=createTerrainRouter(s.grid,s.buffer,{water:collection,weights:plain,useTrails:false});
  const start=ll(24.8,40),left=router.route({start,end:ll(5,40)}),right=router.route({start,end:ll(90,40)});
  assert.equal(left.status,'ok',left.message);assert.equal(right.status,'no-route','the second full-height lake remains a barrier');
  assert.deepEqual(right.anchorEscapes[0].points,left.anchorEscapes[0].points);assert.ok(xy(left.anchorEscapes[0].points.at(-1))[0]<20);
  assert.equal(right.points,undefined);
});

test('steep anchors escape but do not gain permission to cross unrelated water or the remaining steep face',async()=>{
  const {createTerrainRouter}=await engine,s=scene({elevation:x=>100+Math.max(0,Math.min(10,x-20))*2}),router=createTerrainRouter(s.grid,s.buffer,{weights:plain,useTrails:false}),start=ll(23,40);
  const escaped=router.route({start,end:ll(5,40)});assert.equal(escaped.status,'ok',escaped.message);assert.equal(escaped.anchorEscapes[0].reason,'ground-slope');
  assert.deepEqual(escaped.points[0],start);assert.ok(xy(escaped.anchorEscapes[0].points.at(-1))[0]<20);
  const across=router.route({start,end:ll(90,40)});assert.equal(across.status,'no-route');assert.deepEqual(across.anchorEscapes[0].points,escaped.anchorEscapes[0].points);
  const wet=createTerrainRouter(s.grid,s.buffer,{water:water(rectangle(-1,-1,45,82)),weights:plain,useTrails:false}).route({start:ll(10,40),end:ll(90,40)});
  assert.equal(wet.status,'blocked-water','water-only escape cannot cross an unrelated steep face');
});

test('missing elevation, radius and shared expansion bounds still prevent invalid escape paths',async()=>{
  const {createTerrainRouter,createSharedRouteBudget,ANCHOR_ESCAPE_LIMITS}=await engine;
  const gap=scene({elevation:(x,y)=>x>45&&x<55&&y>35&&y<45?100:-9999}),wet=water(rectangle(-1,-1,102,82));
  const blocked=createTerrainRouter(gap.grid,gap.buffer,{water:wet}).route({start:ll(50,40),end:ll(50,40)});assert.equal(blocked.status,'blocked-water');assert.equal(blocked.points,undefined);
  const missing=createTerrainRouter(gap.grid,gap.buffer,{water:wet}).route({start:ll(5,5),end:ll(50,40)});assert.equal(missing.status,'outside-coverage');
  const giant=scene({width:51,height:51,pixel:100}),lake=water(rectangle(-1,-1,4500,5101));
  const radius=createTerrainRouter(giant.grid,giant.buffer,{water:lake}).route({start:ll(2000,2500),end:ll(4900,2500)});
  assert.equal(radius.status,'blocked-water');assert.match(radius.message,new RegExp(String(ANCHOR_ESCAPE_LIMITS.maxLengthMetres)));assert.equal(radius.points,undefined);
  const budget=createSharedRouteBudget(1),s=scene();
  const limited=createTerrainRouter(s.grid,s.buffer,{water:water(rectangle(20,20,70,60))}).route({start:ll(40,40),end:ll(5,40),sharedBudget:budget});
  assert.equal(limited.status,'budget-exceeded');assert.equal(Atomics.load(new Int32Array(budget),0),1);
});

test('streamed and parallel legs retain and validate exceptional ranges and deduplicate interior-anchor warnings',async()=>{
  const {createTerrainRouter,mergeRouteLegResults}=await engine,s=scene(),router=createTerrainRouter(s.grid,s.buffer,{water:water(rectangle(30,25,55,55)),weights:plain,useTrails:false}),request={start:ll(10,40),waypoints:[ll(34,40)],end:ll(85,40)},legs=[];
  const complete=router.route(request,undefined,(i,r)=>legs[i]=r);assert.equal(complete.status,'ok',complete.message);
  const joined=mergeRouteLegResults(request,legs,{workers:1});assert.equal(joined.status,'ok',joined.message);assert.deepEqual(joined.anchorEscapes,complete.anchorEscapes);assert.equal(joined.warnings.length,1);
  const separate=[router.route({start:request.start,end:request.waypoints[0]}),router.route({start:request.waypoints[0],end:request.end})];
  const parallel=mergeRouteLegResults(request,separate,{workers:2});assert.equal(parallel.status,'ok',parallel.message);assert.deepEqual(parallel.anchorEscapes,complete.anchorEscapes);assert.equal(parallel.warnings[0].anchorIndex,1);
  const changed=structuredClone(separate);changed[0].anchorEscapes[0].ranges[0].startPointIndex++;
  assert.equal(mergeRouteLegResults(request,changed).status,'error','mismatched connector ranges are never cached/exported');
});
test('anchor warnings distinguish shoreline clearance from mapped and intermittent water polygons',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),collection=water(rectangle(30,25,55,55));
  const options={weights:plain,water:collection,waterBufferMeters:10,useTrails:false};
  const router=createTerrainRouter(s.grid,s.buffer,options);
  const margin=router.route({start:ll(25,40),end:ll(5,40)});
  assert.equal(margin.status,'ok');assert.match(margin.warnings[0].message,/the 10 m clearance around mapped water/);
  assert.doesNotMatch(margin.warnings[0].message,/in a mapped water polygon/);
  const wet=router.route({start:ll(34,40),end:ll(5,40)});
  assert.match(wet.warnings[0].message,/in a mapped water polygon/);
  const intermittent=createTerrainRouter(s.grid,s.buffer,{weights:plain,useWater:false,useTrails:false,intermittentWater:collection}).route({start:ll(34,40),end:ll(5,40)});
  assert.equal(intermittent.status,'ok');assert.match(intermittent.warnings[0].message,/in a mapped intermittent water polygon/);
});
