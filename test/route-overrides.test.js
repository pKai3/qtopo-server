const {test}=require('node:test');
const assert=require('node:assert/strict');
const core=import('../tools/route-review/core.mjs');
const routerModule=import('../tools/route-review/routing.mjs');
const R=6378137;
const ll=(x,y)=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const strip=(x1,x2)=>({type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[[x1,-1],[x2,-1],[x2,66],[x1,66],[x1,-1]].map(p=>ll(...p))]}});
const water=(...features)=>({type:'FeatureCollection',features});
function scene() {
  const grid={width:65,height:65,transform:[0,1,0,65,0,-1],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new ArrayBuffer(65*65*4),view=new DataView(buffer);
  for(let i=0;i<65*65;i++)view.setFloat32(i*4,100,true);
  return {grid,buffer};
}
const waypoints=()=>[{id:'left',name:'Left bank',point:ll(16,32)},{id:'right',name:'Right bank',point:ll(24,32)}];
const section=()=>({id:'s',name:'Crossing',start:0,end:9,notes:'',waypoints:waypoints()});
const manifest={datasetId:'override-pack',cases:[{id:'case',fullPointCount:10,bounds:[-1,-1,1,1],suggestedSegments:[{id:'s',name:'Crossing',start:0,end:9}]}]};

test('a straight override crosses water only on its chosen leg, with exact endpoints and separate metrics',async()=>{
  const {createTerrainRouter}=await routerModule,{createWaterBarrier}=await import('../tools/route-review/water.mjs');
  const s=scene(),mapped=water(strip(19.2,19.3)),barrier=createWaterBarrier(mapped),router=createTerrainRouter(s.grid,s.buffer,{water:mapped,smoothing:true});
  const request={start:ll(8,32),end:ll(56,32),waypoints:waypoints().map(w=>w.point)};
  assert.equal(router.route(request).status,'no-route');
  const result=router.route({...request,straightLegs:[false,true,false]});
  assert.equal(result.status,'ok');assert.equal(result.overrides.length,1);
  const direct=result.overrides[0];assert.equal(direct.legIndex,1);assert.equal(direct.endPointIndex,direct.startPointIndex+1);
  assert.deepEqual(result.points.slice(direct.startPointIndex,direct.endPointIndex+1),request.waypoints);
  assert.deepEqual(result.points[0],request.start);assert.deepEqual(result.points.at(-1),request.end);
  assert.deepEqual(result.waypointIndices.map(i=>result.points[i]),[request.start,...request.waypoints,request.end]);
  for(let i=1;i<result.points.length;i++)assert.equal(barrier.segmentBlocked(result.points[i-1],result.points[i]),i===direct.endPointIndex);
  assert.equal(result.metrics.cost,null);assert.equal(result.metrics.ascent,null);assert.equal(result.metrics.descent,null);
  assert.ok(Number.isFinite(result.verifiedTerrainMetrics.cost));
  assert.ok(Math.abs(result.metrics.length-result.verifiedTerrainMetrics.length-direct.lengthMetres)<1e-8);
  assert.deepEqual(result.assumptions.straightOverrides.legIndices,[1]);
  assert.equal(router.route(request).status,'no-route','override never changes the router water barrier or normal edge cache');
});

test('wet anchors can escape locally; unsupported anchors still require adjoining straight overrides',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(),router=createTerrainRouter(s.grid,s.buffer,{water:water(strip(19,21))});
  const request={start:ll(8,32),end:ll(56,32),waypoints:[ll(20,32)]};
  for(const modes of [[false,true],[true,false],[false,false]]){
    const result=router.route({...request,straightLegs:modes});
    assert.ok(['ok','no-route'].includes(result.status),'a local exit does not remove the river barrier between opposite banks');
    if(result.status==='ok'){assert.ok(result.anchorEscapes.some(escape=>escape.anchorIndex===1));
      assert.ok(result.points.some(point=>point[0]===request.waypoints[0][0]&&point[1]===request.waypoints[0][1]));}
  }
  const allowed=router.route({...request,straightLegs:[true,true]});
  assert.equal(allowed.status,'ok');assert.equal(allowed.expandedNodes,0);assert.equal(allowed.overrides.length,2);
  assert.deepEqual(allowed.points,[request.start,...request.waypoints,request.end]);
  const outside={...request,waypoints:[ll(-10,32)]};
  assert.equal(router.route({...outside,straightLegs:[true,false]}).status,'outside-coverage');
  assert.equal(router.route({...outside,straightLegs:[true,true]}).status,'ok');
  assert.equal(router.route({start:ll(-10,32),end:ll(8,32),straightLegs:[true]}).status,'ok');
});

test('overrides do not excuse failed normal legs, and malformed mode lists fail closed',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(),router=createTerrainRouter(s.grid,s.buffer,{water:water(strip(19,21),strip(40,42))});
  const request={start:ll(8,32),end:ll(56,32),waypoints:waypoints().map(w=>w.point)};
  const failed=router.route({...request,straightLegs:[false,true,false]});
  assert.equal(failed.status,'no-route');assert.equal(failed.leg,3);assert.equal(failed.points,undefined);
  for(const bad of [null,true,[true],[false,1,false],[false,,false],{1:true}]) {
    const result=router.route({...request,straightLegs:bad});
    assert.equal(result.status,'error');assert.equal(result.points,undefined);
  }
  const huge=router.route({start:ll(-10,32),end:[6,0],straightLegs:[true]});
  assert.equal(huge.status,'error');assert.match(huge.message,/500 km/);
});

test('native nodata can be crossed explicitly but normal geometry remains verified',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(),view=new DataView(s.buffer);
  for(let y=0;y<65;y++)view.setFloat32((y*65+20)*4,-9999,true);
  const router=createTerrainRouter(s.grid,s.buffer),request={start:ll(8,32),end:ll(56,32),waypoints:waypoints().map(w=>w.point)};
  assert.equal(router.route(request).status,'no-route');
  const result=router.route({...request,straightLegs:[false,true,false]});
  assert.equal(result.status,'ok');assert.equal(result.overrides.length,1);
  assert.deepEqual(result.points.slice(result.overrides[0].startPointIndex,result.overrides[0].endPointIndex+1),request.waypoints);
});

test('override identities survive naming and movement but are pruned after changed adjacency',async()=>{
  const {setStraightLeg,sectionLegs,straightLegModes,pruneStraightLegs}=await core;
  const original=section(),selected=setStraightLeg(original,'waypoint:left','waypoint:right',true);
  assert.equal(original.straightLegs,undefined);assert.deepEqual(straightLegModes(selected),[false,true,false]);
  assert.match(sectionLegs(selected)[1].fromLabel,/1.*Left bank/);
  const moved=structuredClone(selected);moved.waypoints[0].name='Ford entrance';moved.waypoints[0].point=ll(15,31);
  assert.deepEqual(pruneStraightLegs(moved).straightLegs,selected.straightLegs);
  for(const points of [[...selected.waypoints].reverse(),[selected.waypoints[0]],
    [selected.waypoints[0],{id:'new',name:'Intermediate',point:ll(20,32)},selected.waypoints[1]]]) {
    const edited=pruneStraightLegs({...selected,waypoints:points});assert.equal(edited.straightLegs,undefined);
    assert.ok(straightLegModes(edited).every(v=>v===false));
  }
  assert.equal(setStraightLeg(selected,'waypoint:left','waypoint:right',false).straightLegs,undefined);
  assert.throws(()=>setStraightLeg(selected,'start','end',true),/adjacent/);
  const collision={...original,waypoints:[{id:'start',name:'Valid waypoint ID',point:ll(16,32)}]};
  assert.deepEqual(straightLegModes(setStraightLeg(collision,'start','waypoint:start',true)),[true,false]);
});

test('review validation, merging and migration preserve explicit crossing decisions',async()=>{
  const {emptyReview,validateReview,mergeReviews,setStraightLeg}=await core;
  const base=emptyReview(manifest);base.cases.case.segments=[section()];
  const direct=structuredClone(base);direct.cases.case.segments[0]=setStraightLeg(section(),'waypoint:left','waypoint:right',true);
  assert.deepEqual(validateReview(direct,manifest),direct);
  assert.deepEqual(validateReview(base,manifest),base,'legacy reviews remain unchanged');
  const merged=mergeReviews(base,direct,manifest,()=> 'imported');
  assert.equal(merged.cases.case.segments.length,2);assert.deepEqual(merged.cases.case.segments[1].straightLegs,direct.cases.case.segments[0].straightLegs);
  assert.equal(mergeReviews(merged,direct,manifest,()=> 'unused').cases.case.segments.length,2);
  const stale=structuredClone(direct);stale.cases.case.segments[0].waypoints.reverse();
  assert.equal(validateReview(stale,manifest).cases.case.segments[0].straightLegs,undefined);
  for(const bad of [[{from:'start',to:'waypoint:missing'}],[{from:'end',to:'start'}],[{from:'start',to:'waypoint:left',extra:true}],
    [{from:'waypoint:left',to:'waypoint:right'},{from:'waypoint:left',to:'waypoint:right'}]]){
    const invalid=structuredClone(base);invalid.cases.case.segments[0].straightLegs=bad;
    assert.throws(()=>validateReview(invalid,manifest),/override/);
  }
  const old=emptyReview(manifest);old.datasetId='old';old.cases.case.segments[0]=setStraightLeg(old.cases.case.segments[0],'start','end',true);
  const changed={...manifest,compatibleDatasetIds:['old'],previousSuggestions:{old:{case:manifest.cases[0].suggestedSegments}},cases:[{...manifest.cases[0],suggestedSegments:[{id:'new',name:'New suggestion',start:1,end:8}]}]};
  assert.equal(validateReview(old,changed).cases.case.segments[0].id,'s','overridden defaults are user edits, not untouched defaults');
});

test('export labels direct geometry and omits unknown elevations only on overridden edges',async()=>{
  const {routeGpx}=await core;
  const route={name:'User crossing',notes:'Checked by user',points:[ll(8,32),ll(16,32),ll(24,32),ll(56,32)]};
  const overrides=[{startPointIndex:1,endPointIndex:2}];
  const xml=routeGpx(route,p=>p===route.points[1]?null:100,'Terrain experiment.',{overrides});
  assert.match(xml,/User-directed straight-line overrides/);assert.match(xml,/points 2–3/);
  assert.equal((xml.match(/<ele>/g)||[]).length,3);
  assert.throws(()=>routeGpx(route,p=>p===route.points[0]?null:100,'Terrain experiment.',{overrides}),/available elevation/);
  assert.throws(()=>routeGpx(route,()=>100,'Terrain experiment.',{overrides:[{startPointIndex:0,endPointIndex:3}]}),/overrides/);
});

test('worker executes explicit overrides and queue invalidates cached or stale crossing choices',async t=>{
  const previous=global.self,messages=[];global.self={postMessage:v=>messages.push(v)};
  try {
    await import('../tools/route-review/routing-worker.mjs');
    const s=scene();self.onmessage({data:{type:'init',grid:s.grid,buffer:s.buffer,water:water(strip(19,21))}});
    self.onmessage({data:{type:'route',requestId:'direct',start:ll(8,32),end:ll(56,32),straightLegs:[true]}});
    assert.equal(messages.at(-1).status,'ok');assert.equal(messages.at(-1).overrides.length,1);
  }finally{if(previous===undefined)delete global.self;else global.self=previous;}
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs'),workers=[];
  const queue=createAttemptQueue({delay:0,onUpdate(){},makeWorker(){const w={messages:[],postMessage(m){this.messages.push(m);},terminate(){}};workers.push(w);return w;}});
  t.after(()=>queue.reset());
  const s=scene(),plan={caseId:'case',grid:s.grid,buffer:s.buffer,sections:[{id:'s',start:ll(8,32),end:ll(56,32),waypoints:[],straightLegs:[false]}]};
  queue.update(plan);await new Promise(resolve=>setTimeout(resolve,5));workers[0].onmessage({data:{type:'ready'}});
  const old=workers[0].messages[1];assert.deepEqual(old.straightLegs,[false]);
  workers[0].onmessage({data:{type:'result',requestId:old.requestId,status:'no-route'}});
  queue.update({...plan,sections:[{...plan.sections[0],straightLegs:[true]}]});
  await new Promise(resolve=>setTimeout(resolve,5));workers[1].onmessage({data:{type:'ready'}});
  const direct=workers[1].messages[1];assert.deepEqual(direct.straightLegs,[true]);assert.notEqual(old.requestId,direct.requestId);
  workers[0].onmessage({data:{type:'result',requestId:old.requestId,status:'no-route'}});
  assert.equal(queue.result('s').status,'running');
  workers[1].onmessage({data:{type:'result',requestId:direct.requestId,status:'ok',points:[direct.start,direct.end]}});
  assert.equal(queue.result('s').status,'ok');
  queue.update(plan);assert.equal(queue.result('s').status,'no-route','original non-override result remains separate in cache');
});
