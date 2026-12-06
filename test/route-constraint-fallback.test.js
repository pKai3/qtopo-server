'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createTerrainRouter,mergeRouteLegResults,createSharedRouteBudget}=require('../tools/route-review/routing.mjs');
const {distance,elevationSampler}=require('../tools/route-review/core.mjs');
const {createWaterBarrier}=require('../tools/route-review/water.mjs');
const R=6378137;
const ll=(x,y)=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const xy=([lon,lat])=>[lon*Math.PI/180*R,Math.asinh(Math.tan(lat*Math.PI/180))*R];
const rect=(x1,y1,x2,y2)=>({type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[
  [x1,y1],[x2,y1],[x2,y2],[x1,y2],[x1,y1],
].map(value=>ll(...value))]}});
const water=(...features)=>({type:'FeatureCollection',features});
function scene(width=65,height=65,elevation=()=>100){
  const grid={width,height,transform:[0,1,0,height,0,-1],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new ArrayBuffer(width*height*4),view=new DataView(buffer);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)view.setFloat32((y*width+x)*4,elevation(x,y),true);
  return {grid,buffer};
}
const run=(terrain,options={})=>createTerrainRouter(terrain.grid,terrain.buffer,options);
const blockedLength=result=>result.blockedSegments.reduce((sum,part)=>sum+part.lengthMetres,0);

test('an available strict dry route is preferred to shortcut fallback',()=>{
  const area=water(rect(20,20,44,44));
  const router=run(scene(),{water:area,smoothing:true}),barrier=createWaterBarrier(area);
  const request={start:ll(8,32),end:ll(56,32)};
  const strict=router.route(request);
  const opted=router.route({...request,allowConstraintFallback:true});
  assert.equal(opted.status,'ok');
  assert.deepEqual(opted.points,strict.points);
  assert.equal(opted.blockedSegments,undefined);
  for(let i=1;i<opted.points.length;i++)assert.equal(barrier.segmentBlocked(opted.points[i-1],opted.points[i]),false);
});

test('fallback optimizes shorter hard-water crossing ahead of total path distance',()=>{
  // The direct crossing is 8 m wide; a long dry detour reaches a 1 m crossing.
  const area=water(rect(30,-2,38,32),rect(30,32,31,68));
  const router=run(scene(),{water:area,smoothing:true}),barrier=createWaterBarrier(area);
  const request={start:ll(6,11),end:ll(57,11)};
  assert.equal(router.route(request).status,'no-route');
  const result=router.route({...request,allowConstraintFallback:true});
  assert.equal(result.status,'ok',result.message);
  assert.equal(result.constraintFallback,true);
  assert.deepEqual(result.points.at(0),request.start);assert.deepEqual(result.points.at(-1),request.end);
  assert.ok(result.points.some(point=>xy(point)[1]>32),'the fallback walked to the narrower crossing');
  assert.ok(result.metrics.length>distance(request.start,request.end)+10,'the little water crossing wins over a shorter walk');
  assert.ok(blockedLength(result)>.98&&blockedLength(result)<1.15);
  assert.ok(result.blockedSegments.every(s=>s.reasons.join() === 'water'));
  assert.equal(result.warnings.filter(w=>w.kind==='blocked-sections').length,1);
  for(let i=1;i<result.points.length;i++){
    const marked=result.travelSegments.some(p=>p.mode==='blocked'&&p.startPointIndex<i&&i<=p.endPointIndex);
    assert.equal(marked,barrier.segmentBlocked(result.points[i-1],result.points[i]));
  }
  // Normal searches still use their original strict cached costs.
  assert.equal(router.route(request).status,'no-route');
});

test('two legs retain exact waypoints, and streamed and merged slope ranges use final point indexes',()=>{
  const terrain=scene(65,65,x=>x<31?100:130);
  const router=run(terrain,{smoothing:true,maxSlopeDegrees:45,maxRouteSlopeDegrees:30});
  const request={start:ll(7,12),waypoints:[ll(11,15)],end:ll(52,20),allowConstraintFallback:true},legs=[];
  const result=router.route(request,()=>{},(index,leg)=>{legs[index]=leg;});
  assert.equal(result.status,'ok',result.message);
  assert.equal(result.constraintFallback,true);
  assert.equal(legs.length,2);
  assert.equal(legs[0].blockedSegments,undefined);
  assert.ok(legs[1].constraintFallback);
  assert.deepEqual(result.waypointIndices.map(i=>result.points[i]),[request.start,...request.waypoints,request.end]);
  assert.ok(result.blockedSegments.some(s=>s.reasons.includes('ground-slope')&&s.reasons.includes('route-slope')));
  assert.ok(result.blockedSegments.every(s=>s.legIndex===1&&s.startPointIndex>=result.waypointIndices[1]));
  const merged=mergeRouteLegResults(request,legs,{workers:2});
  assert.equal(merged.status,'ok',merged.message);
  assert.deepEqual(merged.points,result.points);
  assert.deepEqual(merged.blockedSegments,result.blockedSegments);
  assert.equal(merged.warnings.filter(w=>w.kind==='blocked-sections').length,1);
  const tampered=structuredClone(legs);tampered[1].blockedSegments[0].endPointIndex=500;
  assert.equal(mergeRouteLegResults(request,tampered).status,'error');
  const terrainSample=elevationSampler(terrain.grid,terrain.buffer);
  assert.ok(result.points.every(p=>Number.isFinite(terrainSample(p))));
});

test('fallback never jumps nodata, invents a straight line, or runs after a budget failure',()=>{
  const missing=scene(65,65,x=>x===24?-9999:100);
  const request={start:ll(5,19),end:ll(54,20),allowConstraintFallback:true};
  const disconnected=run(missing).route(request);
  assert.equal(disconnected.status,'no-route');assert.equal(disconnected.points,undefined);
  const outside=run(missing).route({...request,waypoints:[ll(24.5,19)]});
  assert.equal(outside.status,'outside-coverage');assert.equal(outside.points,undefined);
  const stages=[],tooSmall=run(scene(),{maxExpandedNodes:1}).route(request,p=>stages.push(p));
  assert.equal(tooSmall.status,'budget-exceeded');assert.equal(tooSmall.points,undefined);
  assert.ok(!stages.some(p=>p.phase==='constraint-fallback'));
  const blocked=run(scene(),{water:water(rect(25,-1,26,67))});
  const used=blocked.route({...request,allowConstraintFallback:false}).expandedNodes;
  assert.ok(used>0);
  const sharedBudget=createSharedRouteBudget(used+1);
  const ran=blocked.route({...request,sharedBudget},p=>stages.push(p));
  assert.equal(ran.status,'budget-exceeded',ran.message);assert.equal(ran.points,undefined);
  assert.ok(stages.some(p=>p.phase==='constraint-fallback'));
  assert.equal(Atomics.load(new Int32Array(sharedBudget),0),used+1);
});

test('automatic blocked fallback stays distinct from an explicit straight leg',()=>{
  const router=run(scene(),{water:water(rect(25,-1,26,67))});
  const base={start:ll(5,19),end:ll(54,20),allowConstraintFallback:true};
  const route=router.route(base);
  assert.equal(route.status,'ok',route.message);assert.equal(route.constraintFallback,true);
  assert.ok(route.points.length>2);
  const manual=router.route({...base,straightLegs:[true]});
  assert.equal(manual.status,'ok');
  assert.equal(manual.constraintFallback,undefined);
  assert.equal(manual.blockedSegments,undefined);
  assert.deepEqual(manual.points,[base.start,base.end]);
  assert.deepEqual(manual.travelSegments,[{startPointIndex:0,endPointIndex:1,mode:'override'}]);
});

test('an anchor without a valid local escape stays exact on restricted terrain',()=>{
  const terrain=scene(31,31,x=>100+3*x),router=run(terrain,{maxSlopeDegrees:45,maxRouteSlopeDegrees:30});
  const request={start:ll(5.12,17.2),end:ll(24.8,10.6)};
  assert.equal(router.route(request).status,'blocked-slope');
  const result=router.route({...request,allowConstraintFallback:true});
  assert.equal(result.status,'ok',result.message);
  assert.equal(result.constraintFallback,true);
  assert.deepEqual(result.points[0],request.start);
  assert.deepEqual(result.points.at(-1),request.end);
  assert.ok(result.blockedSegments.every(segment=>segment.reasons.includes('ground-slope')));
  assert.deepEqual(result.anchorEscapes,[],'a full fallback is not classified as a bounded local exit');
});

const backroadLine=(a,b)=>({type:'Feature',properties:{kind:'road',source:'backroadstatus'},geometry:{type:'LineString',coordinates:[a,b]}});

test('continuous Backroad Status edges bypass mapped and tidal water without bypassing nearby terrain',()=>{
  const request={start:ll(4,32),end:ll(60,32)},backroad=water(backroadLine(request.start,request.end));
  const area=water(rect(26,-1,34,66));
  const options={water:area,intermittentWater:area,useIntermittentWater:true,trails:backroad,useTrails:true,includeRoads:false,
    smoothing:true,weights:{trailCost:.1,water:100,intermittentWater:100}};
  const wet=run(scene(),options),result=wet.route(request);
  assert.equal(result.status,'ok',result.message);
  assert.equal(result.blockedSegments,undefined);
  assert.ok(result.metrics.trailLength>50,'Backroad Status remains independent of Include roads');
  assert.equal(result.metrics.breakdown.water,0);
  assert.equal(result.metrics.breakdown.intermittentWater,0);
  const score=wet.scorePolyline({points:result.points});
  assert.equal(score.feasible,true,score.message);
  assert.ok(Math.abs(score.metrics.cost-result.metrics.cost)<1e-5);
  const anchor=ll(30,32),anchorRoute=wet.route({...request,waypoints:[anchor]});
  assert.equal(anchorRoute.status,'ok',anchorRoute.message);
  assert.deepEqual(anchorRoute.points[anchorRoute.waypointIndices[1]],anchor);
  assert.deepEqual(anchorRoute.anchorEscapes,[],'an anchor on a covered road needs no restricted exit');
  assert.equal(run(scene(),{...options,useTrails:false}).route(request).status,'no-route');
  assert.equal(wet.scorePolyline({points:[ll(4,32.08),ll(60,32.08)]}).feasible,false,'a parallel offset must not borrow the line exception');
});

test('Backroad coverage does not bridge a sub-metre gap or switch between nearby road ends',()=>{
  const request={start:ll(4,32),end:ll(60,32)},area=water(rect(26,-1,34,66));
  for(const split of [
    [backroadLine(request.start,ll(30,32)),backroadLine(ll(30.16,32),request.end)],
    [backroadLine(request.start,ll(30,32)),backroadLine(ll(30,32.08),ll(60,32.08))],
  ]){
    const router=run(scene(),{water:area,trails:water(...split),useTrails:true,includeRoads:false});
    assert.equal(router.route(request).status,'no-route');
    const relaxed=router.route({...request,allowConstraintFallback:true});
    assert.equal(relaxed.status,'ok',relaxed.message);
    assert.equal(relaxed.constraintFallback,true);
    assert.ok(relaxed.blockedSegments.every(s=>s.reasons.includes('water')));
  }
});

test('Backroad slope exemptions apply on the line, but cannot bridge missing DEM cells',()=>{
  const request={start:ll(4,32),end:ll(60,32)},trails=water(backroadLine(request.start,request.end));
  const options={trails,useTrails:true,includeRoads:false,smoothing:true,maxSlopeDegrees:20,maxRouteSlopeDegrees:10,weights:{trailCost:.1}};
  const steep=run(scene(65,65,x=>100+2*x),options),route=steep.route(request);
  assert.equal(route.status,'ok',route.message);
  assert.deepEqual(route.anchorEscapes,[]);
  assert.equal(steep.scorePolyline({points:route.points}).feasible,true);
  const off=steep.scorePolyline({points:[ll(4,32.08),ll(60,32.08)]});
  assert.equal(off.feasible,false);
  assert.deepEqual(new Set(off.violations.map(v=>v.kind)),new Set(['ground-slope','route-slope']));
  const missing=run(scene(65,65,x=>x===30?-9999:100+x),options).route(request);
  assert.equal(missing.status,'no-route');
});
