const {test}=require('node:test');
const assert=require('node:assert/strict');
const waterModule=import('../tools/route-review/water.mjs');
const routerModule=import('../tools/route-review/routing.mjs');
const R=6378137;
const ll=(x,y)=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const rectangle=(x1,y1,x2,y2)=>[[x1,y1],[x2,y1],[x2,y2],[x1,y2],[x1,y1]].map(p=>ll(...p));
const water=(...polygons)=>({type:'FeatureCollection',features:polygons.map(coordinates=>({type:'Feature',properties:{},geometry:{type:'Polygon',coordinates}}))});
function scene(width=65,height=65) {
  const grid={width,height,transform:[0,1,0,height,0,-1],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new ArrayBuffer(width*height*4),view=new DataView(buffer);
  for(let i=0;i<width*height;i++)view.setFloat32(i*4,100,true);
  return {grid,buffer};
}

test('water polygon interiors and boundaries block crossing while island holes remain land',async()=>{
  const {createWaterBarrier}=await waterModule;
  const barrier=createWaterBarrier(water([rectangle(10,10,50,50),rectangle(20,20,40,40)]));
  assert.equal(barrier.pointBlocked(ll(15,15)),true);
  assert.equal(barrier.pointBlocked(ll(30,30)),false);
  assert.equal(barrier.pointBlocked(ll(20,30)),true,'island shoreline is a boundary');
  assert.equal(barrier.segmentBlocked(ll(25,25),ll(35,35)),false);
  assert.equal(barrier.segmentBlocked(ll(0,30),ll(30,30)),true,'land-to-island line must cross water');
  assert.equal(barrier.segmentBlocked(ll(0,0),ll(10,10)),true,'touching a shoreline corner is blocked');
  assert.equal(barrier.segmentBlocked(ll(0,9),ll(55,9)),false);
  const multipart={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'MultiPolygon',coordinates:[[rectangle(1,1,2,2)],[rectangle(4,1,5,2)]]}}]};
  assert.equal(createWaterBarrier(multipart).segmentBlocked(ll(0,1.5),ll(6,1.5)),true);
});

test('subpixel water cannot be jumped by lattice edges or exact-anchor connectors',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(41,33);
  const strip=water([rectangle(19.2,-1,19.3,34)]);
  for(const smoothing of [false,true]) {
    const router=createTerrainRouter(s.grid,s.buffer,{water:strip,smoothing});
    const result=router.route({start:ll(5,16),end:ll(35,16)});
    assert.equal(result.status,'no-route');assert.equal(result.points,undefined);
    const connector=router.route({start:ll(19.1,16),end:ll(19.4,16)});
    assert.equal(connector.status,'no-route');assert.equal(connector.points,undefined);
  }
});

test('lake detour and every smoothed edge stay out of water even at minimum terrain penalties',async()=>{
  const {createTerrainRouter}=await routerModule,{createWaterBarrier}=await waterModule,s=scene();
  const lake=water([rectangle(20,20,44,44)]),barrier=createWaterBarrier(lake);
  const result=createTerrainRouter(s.grid,s.buffer,{water:lake,weights:{distance:1,ascent:0,descent:0,crossSlope:0,gully:0,spur:0,steepGrade:0},smoothing:true})
    .route({start:ll(8,32),end:ll(56,32)});
  assert.equal(result.status,'ok');assert.ok(result.metrics.length>55);
  assert.ok(result.points.some(p=>Math.abs(R*Math.asinh(Math.tan(p[1]*Math.PI/180))-32)>12));
  for(let i=1;i<result.points.length;i++)assert.equal(barrier.segmentBlocked(result.points[i-1],result.points[i]),false);
  assert.match(result.assumptions.water,/Mapped water: 100% avoidance.*crossing conditions are unverified/);
});

test('water anchors retain their position with marked local escape connectors',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene(),router=createTerrainRouter(s.grid,s.buffer,{water:water([rectangle(20,20,44,44)])});
  for(const [request,index] of [[{start:ll(30,30),end:ll(56,32)},0],
    [{start:ll(8,32),end:ll(30,30)},1],[{start:ll(8,32),end:ll(56,32),waypoints:[ll(30,30)]},1],
    [{start:ll(30,30),end:ll(30,30)},0],[{start:ll(20,32),end:ll(56,32)},0]]) {
    const result=router.route(request);assert.equal(result.status,'ok',result.message);
    assert.deepEqual(result.points[0],request.start);assert.deepEqual(result.points.at(-1),request.end);
    assert.ok(result.anchorEscapes.some(e=>e.anchorIndex===index&&e.reason==='water'));
    assert.ok(result.warnings.some(w=>w.anchorIndex===index&&w.kind==='anchor-escape'));
    assert.ok(result.travelSegments.some(s=>s.mode==='anchor-escape'));
  }
});

test('invalid supplied water fails closed instead of silently becoming land',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene();
  for(const collection of [null,{},water([]),{type:'FeatureCollection',features:[{type:'Feature',geometry:{type:'LineString',coordinates:[ll(0,0),ll(2,2)]}}]},water([rectangle(1,1,2,2).slice(0,4)])])
    assert.throws(()=>createTerrainRouter(s.grid,s.buffer,{water:collection}),/water|Water/);
  assert.match(createTerrainRouter(s.grid,s.buffer,{water:water()}).assumptions.water,/0 polygon parts/);
  assert.match(createTerrainRouter(s.grid,s.buffer).assumptions.water,/not supplied/);
});

test('worker receives water and marks the escape from a required lake stop',async()=>{
  const previous=global.self,messages=[];global.self={postMessage:v=>messages.push(v)};
  try {
    await import('../tools/route-review/routing-worker.mjs');
    const s=scene();
    self.onmessage({data:{type:'init',grid:s.grid,buffer:s.buffer,water:water([rectangle(20,20,44,44)])}});
    assert.equal(messages.at(-1).type,'ready');
    self.onmessage({data:{type:'route',requestId:'wet-stop',start:ll(8,32),end:ll(56,32),waypoints:[ll(30,30)]}});
    assert.equal(messages.at(-1).status,'ok');assert.equal(messages.at(-1).requestId,'wet-stop');
    assert.equal(messages.at(-1).anchorEscapes[0].anchorIndex,1);
  } finally {if(previous===undefined)delete global.self;else global.self=previous;}
});

test('water updates invalidate completed routes and obsolete worker replies',async t=>{
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs'),workers=[];
  const queue=createAttemptQueue({delay:0,onUpdate(){},makeWorker(){const w={messages:[],postMessage(m){this.messages.push(m);},terminate(){}};workers.push(w);return w;}});
  t.after(()=>queue.reset());const s=scene(),plan={caseId:'case',grid:s.grid,buffer:s.buffer,sections:[{id:'s',start:ll(8,32),end:ll(56,32),waypoints:[]}]};
  queue.update(plan);await new Promise(resolve=>setTimeout(resolve,5));workers[0].onmessage({data:{type:'ready'}});
  const old=workers[0].messages[1];workers[0].onmessage({data:{type:'result',requestId:old.requestId,status:'ok',points:[old.start,old.end]}});
  assert.equal(queue.result('s').status,'ok');
  const wet={...plan,water:water([rectangle(20,20,44,44)])};queue.update(wet);
  await new Promise(resolve=>setTimeout(resolve,5));assert.deepEqual(workers[1].messages[0].water,wet.water);
  workers[0].onmessage({data:{type:'result',requestId:old.requestId,status:'ok',points:[old.start,old.end]}});
  assert.equal(queue.result('s').status,'queued');workers[1].onmessage({data:{type:'ready'}});
  assert.notEqual(workers[1].messages[1].requestId,old.requestId);
});

test('a larger-crop lattice remains bounded and still checks subpixel water',async()=>{
  const {createTerrainRouter}=await routerModule,s=scene();
  const router=createTerrainRouter(s.grid,s.buffer,{maxLatticeNodes:100,water:water([rectangle(31.2,-1,31.3,66)])});
  assert.ok(router.assumptions.lattice.nodes<=100);
  assert.equal(router.assumptions.lattice.adjustedForSize,true);
  assert.ok(router.assumptions.lattice.approximateGroundMetres.some(v=>v>4));
  assert.equal(router.route({start:ll(8,32),end:ll(56,32)}).status,'no-route');
});
