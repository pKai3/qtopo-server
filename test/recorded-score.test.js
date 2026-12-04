const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Worker}=require('node:worker_threads');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
const engine=import('../tools/route-review/routing.mjs'),scoreModule=import('../tools/route-review/recorded-score.mjs');
const R=6378137;
function scene(width=97,height=97,elevation=(x,y)=>100+.08*x+.04*y) {
  const y0=R*Math.asinh(Math.tan(-28*Math.PI/180)),pixel=1/(6371008.8/R*Math.cos(-28*Math.PI/180));
  const grid={width,height,transform:[R*152*Math.PI/180,pixel,0,y0,0,-pixel],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new SharedArrayBuffer(width*height*4),view=new DataView(buffer);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)view.setFloat32((y*width+x)*4,elevation(x,y),true);
  const coordinate=(x,y)=>[(grid.transform[0]+(x+.5)*pixel)/R*180/Math.PI,Math.atan(Math.sinh((y0-(y+.5)*pixel)/R))*180/Math.PI];
  return {grid,buffer,coordinate};
}
function compare(actual,expected) {
  for(const [key,value]of Object.entries(expected))if(value===null)assert.equal(actual[key],null,key);
  else if(typeof value==='object')compare(actual[key],value);
  else assert.ok(Math.abs(actual[key]-value)<1e-7,`${key}: ${actual[key]} vs ${value}`);
}
function heat(s,pattern) {
  const [lon,lat]=s.coordinate(0,0),z=15,tileSize=512,columns=2,rows=2;
  const minX=Math.floor((lon+180)/360*2**z),minY=Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z);
  const data=new Uint8Array(columns*rows*tileSize**2),world=2*Math.PI*R,pixel=world/(2**z*tileSize),width=columns*tileSize;
  for(let y=0;y<rows*tileSize;y++)for(let x=0;x<width;x++){
    const px=(minX*tileSize+x+.5)*pixel-world/2,py=world/2-(minY*tileSize+y+.5)*pixel;
    data[y*width+x]=pattern((px-s.grid.transform[0])/s.grid.transform[1]-.5,(py-s.grid.transform[3])/s.grid.transform[5]-.5);
  }
  return {z,tileSize,columns,rows,minX,minY,data};
}

test('scoring the exact returned polyline reproduces all terrain costs without A* or recorder heights',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),p=s.coordinate;
  const options={useTrails:false,weights:{ascent:17,crossSlope:19,spur:11,gully:5},smoothing:true};
  const router=createTerrainRouter(s.grid,s.buffer,options),route=router.route({start:p(7,9),end:p(86,77),waypoints:[p(70,21)]});
  assert.equal(route.status,'ok');
  const scorer=createTerrainRouter(s.grid,s.buffer,{...options,scoringOnly:true});
  const points=route.points.map((p,i)=>[...p,50000-i*300]),before=structuredClone(points);
  const score=scorer.scorePolyline({points,resetIndices:route.waypointIndices});
  assert.equal(score.status,'ok');assert.equal(score.feasible,true);assert.equal(score.expandedNodes,0);
  assert.equal(scorer.assumptions.lattice.nodes,0,'scoring does not construct a search lattice');
  compare(score.metrics,route.metrics);assert.deepEqual(points,before);
  assert.equal(score.points,undefined,'only totals cross back to the UI; the recorded geometry is not replaced');
  assert.equal(scorer.route({start:p(7,9),end:p(86,77)}).status,'error');
});

test('scoring with a large mapped network never allocates search-history arrays',async()=>{
  const {createTerrainRouter}=await engine,s=scene(129,129),p=s.coordinate;
  const trails={type:'FeatureCollection',features:Array.from({length:30},(_,row)=>({type:'Feature',geometry:{type:'LineString',coordinates:Array.from({length:61},(_,i)=>p(3+i*2,3+row*4))}}))};
  const heatmap=heat(s,(x,y)=>Math.abs(x-40)<10&&y<100?200:0),Original=global.Uint32Array;
  // Heat-analysis tables are small; any graph-sized uint32 allocation here
  // would be search state that a supplied-polyline scorer must not retain.
  global.Uint32Array=new Proxy(Original,{construct(target,args){
    if(typeof args[0]==='number')assert.ok(args[0]<=65536,'recorded scoring allocated a search-history index');
    return Reflect.construct(target,args);
  }});
  try{
    const scorer=createTerrainRouter(s.grid,s.buffer,{trails,heatmap,useTrails:true,useHeatmap:true,scoringOnly:true,maxHeatStates:4194304});
    assert.ok(scorer.assumptions.trails.nodes>1500);
    assert.equal(scorer.assumptions.lattice.nodes,scorer.assumptions.trails.nodes,'the scorer retains mapped geometry but no search lattice');
    const result=scorer.scorePolyline({points:[p(40,10),p(40,115)]});
    assert.equal(result.status,'ok');assert.equal(result.expandedNodes,0);
  }finally{global.Uint32Array=Original;}
});

test('plotted detours retain their distance and gain instead of being rerouted',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),p=s.coordinate;
  const scorer=createTerrainRouter(s.grid,s.buffer,{scoringOnly:true,useTrails:false}),direct=scorer.scorePolyline({points:[p(8,8),p(80,8)]});
  const detour=scorer.scorePolyline({points:[p(8,8),p(8,80),p(80,80),p(80,8)]});
  assert.equal(detour.status,'ok');assert.ok(detour.metrics.length>direct.metrics.length*2.9);
  assert.ok(detour.metrics.ascent>direct.metrics.ascent+2);assert.ok(detour.metrics.cost>direct.metrics.cost);
  assert.ok(Math.abs(Object.values(detour.metrics.breakdown).reduce((a,b)=>a+b,0)-detour.metrics.cost)<1e-7);
});

test('recording gaps, native nodata and unsupported diagonal corners have no invented total',async()=>{
  const {createTerrainRouter}=await engine,s=scene(45,45,x=>x===22?-9999:100),p=s.coordinate;
  const scorer=createTerrainRouter(s.grid,s.buffer,{scoringOnly:true,useTrails:false});
  const gap=scorer.scorePolyline({points:[p(3,20),p(40,20)],gaps:[{afterIndex:0}]});
  assert.equal(gap.status,'recording-gap');assert.equal(gap.metrics,null);assert.match(gap.message,/gap/);
  const missing=scorer.scorePolyline({points:[p(3,20),p(40,20)]});
  assert.equal(missing.status,'outside-coverage');assert.equal(missing.metrics,null);assert.match(missing.message,/missing elevation/);
  const corner=scene(2,2,(x,y)=>x===y?100:-9999);
  assert.equal(createTerrainRouter(corner.grid,corner.buffer,{scoringOnly:true}).scorePolyline({points:[corner.coordinate(0,0),corner.coordinate(1,1)]}).metrics,null);
});

test('water and slope conflicts keep cost finite and explicit while route hard barriers stay enforced',async()=>{
  const {createTerrainRouter}=await engine,s=scene(65,65,x=>100+1.2*x),p=s.coordinate;
  const water={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[p(20,0),p(40,0),p(40,64),p(20,64),p(20,0)]]}}]};
  const router=createTerrainRouter(s.grid,s.buffer,{water,useTrails:false,maxSlopeDegrees:35,maxRouteSlopeDegrees:20});
  const score=router.scorePolyline({points:[p(5,32),p(60,32)]});
  assert.equal(score.status,'ok');assert.equal(score.feasible,false);assert.ok(Number.isFinite(score.metrics.cost));
  assert.deepEqual(new Set(score.violations.map(v=>v.kind)),new Set(['water','ground-slope','route-slope']));
  assert.match(score.message,/mapped water/);assert.match(score.message,/does not meet/);
  assert.equal(router.route({start:p(5,32),end:p(60,32)}).status,'blocked-slope');
});

test('sparse plotted GPX lines receive mapped-trail discounts only where they actually follow the line',async()=>{
  const {createTerrainRouter}=await engine,s=scene(65,65,()=>100),p=s.coordinate;
  const trails={type:'FeatureCollection',features:[{type:'Feature',geometry:{type:'LineString',coordinates:[p(5,20),p(35,20)]}}]};
  const options={scoringOnly:true,trails,useTrails:true,weights:{trailCost:.2,leaveTrail:125}},points=[p(5,20),p(60,20)];
  const score=createTerrainRouter(s.grid,s.buffer,options).scorePolyline({points});
  assert.equal(score.status,'ok');assert.equal(score.metrics.trailDepartures,1);assert.equal(score.metrics.breakdown.leaveTrail,125);
  assert.ok(score.metrics.trailLength>27&&score.metrics.trailLength<31);assert.ok(score.metrics.breakdown.distance<score.metrics.length);
  const off=createTerrainRouter(s.grid,s.buffer,options).scorePolyline({points:[p(5,22),p(60,22)]});
  assert.equal(off.metrics.trailLength,0,'a nearby parallel GPX never gets silently snapped onto the trail');
  const disabled=createTerrainRouter(s.grid,s.buffer,{...options,useTrails:false}).scorePolyline({points});
  assert.equal(disabled.metrics.trailDepartures,0);assert.equal(disabled.metrics.trailLength,0);
});

test('GPX scoring uses width/centre heat costs and crossing-aware departures, including reverse and resets',async()=>{
  const {createTerrainRouter}=await engine,s=scene(97,97,()=>100),p=s.coordinate;
  const heatmap=heat(s,(x,y)=>Math.abs(x-40)<16&&y<64?100:0),options={scoringOnly:true,useTrails:false,useHeatmap:true,heatmap};
  const scorer=createTerrainRouter(s.grid,s.buffer,options),points=[p(40,8),p(40,88)],score=scorer.scorePolyline({points});
  assert.match(score.assumptions.heatmap.source,/Strava global\/all\/purple;/);
  assert.equal(score.assumptions.heatmap.processing,'processed');
  assert.equal(score.assumptions.heatmap.processingRecipe,'legacy-width-ridge-continuity');
  assert.equal(score.status,'ok');assert.equal(score.metrics.heatmapDepartures,1);assert.equal(score.metrics.breakdown.leaveHeatmap,100);
  assert.ok(score.metrics.breakdown.distance<score.metrics.length*.7,'broad faint trace uses the routing width discount');
  const dense=Array.from({length:201},(_,i)=>p(40,8+i*.4)),denseScore=scorer.scorePolyline({points:dense});
  assert.equal(denseScore.metrics.heatmapDepartures,1,'0.4 m GPX edges carry commitment across fixed 4 m spatial boundaries');
  assert.equal(denseScore.metrics.breakdown.leaveHeatmap,score.metrics.breakdown.leaveHeatmap);
  assert.equal(scorer.scorePolyline({points:dense.toReversed()}).metrics.heatmapDepartures,0);
  assert.equal(scorer.scorePolyline({points:points.toReversed()}).metrics.heatmapDepartures,0);
  assert.equal(scorer.scorePolyline({points:[points[0],p(40,45),points[1]],resetIndices:[1]}).metrics.heatmapDepartures,0);
  const crossed=scorer.scorePolyline({points:[p(5,40),p(85,40)]});assert.equal(crossed.metrics.heatmapDepartures,0);
  const denseCross=Array.from({length:201},(_,i)=>p(5+i*.4,40));
  assert.equal(scorer.scorePolyline({points:denseCross}).metrics.heatmapDepartures,0,'dense sampling cannot turn a perpendicular crossing into following');
  const offset=scorer.scorePolyline({points:[p(49,8),p(49,60)]});assert.ok(offset.metrics.breakdown.heatmapCenter>0);
  const plain=createTerrainRouter(s.grid,s.buffer,{...options,useHeatmap:false}).scorePolyline({points});
  assert.equal(plain.metrics.heatmapLength,0);assert.equal(plain.metrics.heatmapDepartures,0);
});

test('shared waypoint matching inserts exact snapped positions, preserves GPX vertices and rejects off-line or reversed stops',async()=>{
  const {recordedScoreRequest}=await scoreModule,s=scene(),p=s.coordinate,points=Array.from({length:7},(_,i)=>p(8+i*10,20));
  const midpoint=points[2].map((n,i)=>(n+points[3][i])/2),recording={points,gaps:[]};
  const section={start:1,end:6,waypoints:[{point:midpoint,positionMode:'gpx',gpxAnchor:{afterIndex:2,fraction:.5}},{point:points[4],autoSummit:{recordingIndex:4}},{point:points[3]},{point:p(58,24)}]};
  const request=recordedScoreRequest(recording,section);
  assert.deepEqual(request.sharedWaypointNumbers,[1,2]);assert.deepEqual(request.unmatchedWaypointNumbers,[3,4]);
  assert.deepEqual(request.points,[points[1],points[2],midpoint,points[3],points[4],points[5],points[6]]);
  assert.deepEqual(request.resetIndices,[2,4]);assert.deepEqual(request.gaps,[]);
  const gap=recordedScoreRequest({...recording,gaps:[{afterIndex:2}]},section);
  assert.deepEqual(gap.points,points.slice(1));assert.deepEqual(gap.gaps,[{afterIndex:1}]);assert.deepEqual(gap.resetIndices,[]);
});

const tick=()=>new Promise(resolve=>setTimeout(resolve,10));
function mockWorker(){return {messages:[],postMessage(data,transfer){this.messages.push(data);this.transfer=transfer;},terminate(){this.terminated=true;}};}
function plan(s){return {caseId:'case',dataKey:'dem-v1',grid:s.grid,buffer:s.buffer,water:null,settings:{useTrails:false,useHeatmap:false},recording:{points:[s.coordinate(5,5),s.coordinate(70,70)],gaps:[]},sections:[{id:'part',start:0,end:1,waypoints:[]}]};}

test('score queue keys settings/activity/geometry/data and ignores cancelled workers or display-only updates',async()=>{
  const {createRecordedScoreQueue}=await scoreModule,s=scene(),workers=[],value=plan(s);
  const queue=createRecordedScoreQueue({delay:0,makeWorker:()=>{const worker=mockWorker();workers.push(worker);return worker;}});
  queue.update(value);await tick();let w=workers[0];assert.equal(w.messages[0].buffer,s.buffer);assert.deepEqual(w.transfer,[]);
  w.onmessage({data:{type:'ready'}});const first=w.messages.at(-1);assert.equal(first.type,'score');
  queue.update({...value,settings:{...value.settings,heatmapActivity:'ride'}});await tick();assert.equal(w.terminated,true);
  w.onmessage({data:{type:'result',requestId:first.requestId,status:'ok',metrics:{cost:999}}});assert.notEqual(queue.result('part')?.metrics?.cost,999);
  w=workers[1];w.onmessage({data:{type:'ready'}});const second=w.messages.at(-1);
  w.onmessage({data:{type:'result',requestId:second.requestId,status:'ok',metrics:{cost:10},feasible:true}});
  assert.equal(queue.result('part').metrics.cost,10);assert.equal(w.terminated,true);
  const stable={...value,settings:{...value.settings,heatmapActivity:'ride'}};
  queue.update({...stable,displayPalette:'purple'});await tick();assert.equal(workers.length,2,'display palette is not a scoring dependency');
  queue.update({...stable,sections:[{...value.sections[0],waypoints:[{point:s.coordinate(30,30)}]}]});await tick();assert.equal(workers.length,3);
  queue.update({...stable,dataKey:'dem-v2'});await tick();assert.equal(workers.length,4);
  queue.reset();assert.equal(workers.at(-1).terminated,true);assert.equal(queue.result('part'),null);
});

test('score queue reuses completed totals, supports explicit retry and sends no disabled preference data',async()=>{
  const {createRecordedScoreQueue}=await scoreModule,s=scene(),workers=[],value={...plan(s),trails:{not:'enabled'},heatmap:{not:'enabled'}};
  const queue=createRecordedScoreQueue({delay:0,makeWorker:()=>{const worker=mockWorker();workers.push(worker);return worker;}});
  queue.update(value);await tick();const w=workers[0];assert.equal(w.messages[0].trails,null);assert.equal(w.messages[0].heatmap,null);
  w.onmessage({data:{type:'ready'}});w.onmessage({data:{type:'result',requestId:w.messages.at(-1).requestId,status:'recording-gap',metrics:null}});
  queue.reset();queue.update(value);await tick();assert.equal(workers.length,1);assert.equal(queue.result('part').status,'recording-gap');
  queue.update(value,true);await tick();assert.equal(workers.length,2);queue.reset();
});

function browserWorker() {
  const url=pathToFileURL(path.resolve(__dirname,'../tools/route-review/recorded-score-worker.mjs')).href;
  const native=new Worker(`const {parentPort}=require('node:worker_threads');global.self={postMessage:data=>parentPort.postMessage(data)};import(${JSON.stringify(url)}).then(()=>parentPort.on('message',data=>self.onmessage({data})));`,{eval:true,execArgv:[]});
  const worker={postMessage:(data,transfer)=>native.postMessage(data,transfer),terminate:()=>native.terminate()};
  native.on('message',data=>worker.onmessage?.({data}));native.on('error',error=>worker.onerror?.({message:error.message}));return worker;
}
test('real background worker scores independently of any route result and reports immutable totals',async t=>{
  const {createRecordedScoreQueue}=await scoreModule,s=scene(),value=plan(s);
  const queue=createRecordedScoreQueue({delay:0,makeWorker:browserWorker});t.after(()=>queue.reset());queue.update(value);
  const deadline=Date.now()+5000;while(!['ok','error'].includes(queue.result('part')?.status)&&Date.now()<deadline)await tick();
  const result=queue.result('part');assert.equal(result.status,'ok',result.message);assert.ok(result.metrics.cost>0);assert.equal(result.expandedNodes,0);assert.equal(result.feasible,true);
  const {createTerrainRouter}=await engine,expected=createTerrainRouter(s.grid,s.buffer,{scoringOnly:true,useTrails:false}).scorePolyline({points:value.recording.points});
  compare(result.metrics,expected.metrics);assert.deepEqual(result.sharedWaypointNumbers,[]);
});
