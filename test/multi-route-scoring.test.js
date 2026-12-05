const {test}=require('node:test');
const assert=require('node:assert/strict');
const scoring=import('../tools/route-review/multi-route-scoring.mjs');
const routing=import('../tools/route-review/routing.mjs');
const config=import('../tools/route-review/routing-config.mjs');
const R=6378137;
const scene=(z=()=>100)=>{
  const grid={width:24,height:24,transform:[0,1,0,24,0,-1],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new ArrayBuffer(grid.width*grid.height*4),view=new DataView(buffer);
  for(let y=0;y<24;y++)for(let x=0;x<24;x++)view.setFloat32((y*24+x)*4,z(x,y),true);
  const p=(x,y)=>[(x+.5)/R*180/Math.PI,Math.atan(Math.sinh((23.5-y)/R))*180/Math.PI];
  return {grid,buffer,p};
};

test('split routes preserve exact vertices and never connect GPX gaps or straight overrides',async()=>{
  const {fixedRouteRequest,scoreFixedRoute}=await scoring;
  const a=[150,-27],b=[150.001,-27],c=[150.002,-27],d=[150.003,-27],e=[150.004,-27],f=[150.005,-27],g=[150.006,-27];
  const input={segments:[[a,b,c,d],[e,f,g]],overrides:[{startPointIndex:1,endPointIndex:2}],waypointIndices:[3,5]};
  const expected=[[a,b],[c,d],[e,f,g]];
  const request=fixedRouteRequest(input);
  assert.deepEqual(request.runs.map(r=>r.points),expected);
  assert.deepEqual(request.runs.map(r=>r.offset),[0,2,4]);
  assert.deepEqual(request.runs.map(r=>r.resetIndices),[[],[1],[1]]);
  assert.equal(request.gapCount,1);
  assert.ok(request.excludedLength>0);
  const observed=[];
  const res=scoreFixedRoute({scorePolyline(args){observed.push(args.points);return {status:'ok',feasible:true,metrics:{cost:3,length:4,copernicusKnownLength:10,copernicusUnknownLength:30,copernicusCoveragePercent:25,breakdown:{distance:3}}};}},input);
  assert.deepEqual(observed,expected);
  assert.equal(res.metrics,null);
  assert.equal(res.partialMetrics.cost,9);
  assert.equal(res.partialMetrics.copernicusCoveragePercent,25);
  assert.equal(res.feasible,null,'a true result cannot be extended beyond checked pieces');
  assert.match(res.message,/1 recording gap, 1 excluded straight override/);
});

test('fixed-route adapter uses native evaluator and different scoring weights without changing input geometry',async()=>{
  const {scoreFixedRoute}=await scoring,{createTerrainRouter}=await routing,{routingSettings}=await config;
  const s=scene(),defaults=routingSettings(),points=[s.p(1,4),s.p(8,4),s.p(19,6)];
  const snapshots=structuredClone(points),job={points,waypointIndices:[0,1,2]};
  const terrain={...defaults,useTrails:false,useWater:false,useIntermittentWater:false,scoringOnly:true};
  const scorer=createTerrainRouter(s.grid,s.buffer,terrain);
  const raw=scorer.scorePolyline({points,resetIndices:[0,1,2]});
  const scored=scoreFixedRoute(scorer,job);
  assert.equal(scored.status,'ok');assert.equal(scored.feasible,true);assert.deepEqual(scored.metrics,raw.metrics);
  const doubled=scoreFixedRoute(createTerrainRouter(s.grid,s.buffer,{...terrain,weights:{...terrain.weights,distance:2}}),job);
  assert.ok(Math.abs(doubled.metrics.cost-2*scored.metrics.cost)<1e-7);
  assert.deepEqual(points,snapshots);
});

test('native nodata is never a zero complete cost and wholly excluded geometry has no score',async()=>{
  const {scoreFixedRoute}=await scoring,{createTerrainRouter}=await routing;
  const s=scene(x=>x===12?-9999:100);
  const points=[s.p(3,8),s.p(20,8)];
  const scorer=createTerrainRouter(s.grid,s.buffer,{scoringOnly:true});
  const missing=scoreFixedRoute(scorer,{points});
  assert.equal(missing.status,'outside-coverage');assert.equal(missing.metrics,null);assert.equal(missing.partialMetrics,null);
  const excluded=scoreFixedRoute(scorer,{points,overrides:[{startPointIndex:0,endPointIndex:1}]});
  assert.equal(excluded.status,'partial');assert.equal(excluded.metrics,null);assert.equal(excluded.partialMetrics,null);
});

test('one scoring worker runs at a time, ignores old profile messages and waits for missing inputs',async(t)=>{
  const {createMultiRouteScoring}=await scoring,{routingSettings}=await config;
  const s=scene(),workers=[];
  const makeWorker=()=>{const worker={messages:[],terminated:false,terminate(){this.terminated=true;},postMessage(data){this.messages.push(data);},emit(data){this.onmessage({data});}};
    assert.equal(workers.filter(w=>!w.terminated).length,0);workers.push(worker);return worker;};
  const queue=createMultiRouteScoring({makeWorker,delay:0});t.after(()=>queue.reset());
  const until=condition=>new Promise((resolve,reject)=>{
    const expires=Date.now()+500;
    const check=()=>condition()?resolve():Date.now()>expires?reject(new Error('Scorer did not advance')):setTimeout(check,1);check();
  });
  const base={grid:s.grid,buffer:s.buffer,caseId:'c',dataKey:'native'};
  const first={id:'a',points:[s.p(2,2),s.p(6,2)],settings:routingSettings()};
  const second={id:'b',points:[s.p(3,4),s.p(9,7)],settings:{...routingSettings(),useTrails:false}};
  queue.update({...base,jobs:[first,second],inputsForSettings:settings=>settings.useTrails?{}:null});
  assert.ok(queue.memoryReservation().active);
  await until(()=>workers.length===1);
  workers[0].emit({type:'ready'});
  const ticket=workers[0].messages.at(-1).requestId;
  const oldReservation=queue.memoryReservation();
  workers[0].emit({type:'result',requestId:ticket,status:'ok',metrics:{cost:8},feasible:true});
  await oldReservation.until;
  assert.equal(queue.result('a').metrics.cost,8);
  assert.equal(queue.result('b').status,'queued');
  assert.equal(workers.length,1);

  queue.update({...base,jobs:[first,second]});
  await until(()=>workers.length===2);
  workers[1].emit({type:'ready'});
  const oldJob=workers[1].messages.at(-1).requestId;
  queue.update({...base,jobs:[first,{...second,points:[s.p(3,4),s.p(8,7)]}]});
  await until(()=>workers.length===3);
  workers[1].emit({type:'result',requestId:oldJob,status:'ok',metrics:{cost:99}});
  assert.notEqual(queue.result('b').metrics?.cost,99);
  assert.equal(queue.result('a').metrics.cost,8);
  workers[2].emit({type:'ready'});
  workers[2].emit({type:'result',requestId:workers[2].messages.at(-1).requestId,status:'ok',metrics:{cost:11}});
  assert.equal(queue.result('b').metrics.cost,11);
});
