const {test}=require('node:test');
const assert=require('node:assert/strict');
const {decodeIntermittentWater,planIntermittentWaterTiles,intermittentWaterBounds,RECIPE}=require('../lib/routing-intermittent-water');
const {decodeTile,tileBounds}=require('../scripts/canada-water-tiles');
const R=6378137,ll=(x,y)=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const rectangle=(x1,y1,x2,y2)=>[[x1,y1],[x2,y1],[x2,y2],[x1,y2],[x1,y1]].map(p=>ll(...p));
const polygons=(...rings)=>({type:'FeatureCollection',features:rings.map(ring=>({type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[ring]}}))});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} != ${b}`);
async function tileFixture() {
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  for(const name of ['Waterbody/50k/(12-24)','Park / Recreation / Conservation Area'])writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);layer.writeStringField(3,'_symbol');
    for(const symbol of [0,1,2])layer.writeMessage(4,(_,value)=>value.writeVarintField(4,symbol));
    for(const symbol of [0,1,2])layer.writeMessage(2,(_,feature)=>{
      feature.writePackedVarint(2,[0,symbol]);feature.writeVarintField(3,3);
      feature.writePackedVarint(4,[9,0,0,26,8192,0,0,8192,8191,0,15]);
    });
  });return Buffer.from(writer.finish());
}
test('intermittent extraction selects only Canadian water symbol zero and clips to study bounds',async()=>{
  const tile={z:14,x:3000,y:5000},bounds=tileBounds(tile),[w,s,e,n]=bounds,inner=[w+(e-w)/4,s+(n-s)/4,e-(e-w)/4,n-(n-s)/4],bytes=await tileFixture();
  const value=await decodeIntermittentWater(bytes,tile,inner);assert.equal(value.features.length,1);assert.equal(value.features[0].properties.kind,'intermittent-water');
  for(const part of value.features[0].geometry.coordinates)for(const ring of part)for(const [x,y]of ring){assert.ok(x>=inner[0]-1e-10&&x<=inner[2]+1e-10);assert.ok(y>=inner[1]-1e-10&&y<=inner[3]+1e-10);}
  const permanent=await decodeTile(bytes,{...tile,id:'synthetic',clipBounds:inner});assert.equal(permanent.features.length,2,'permanent water still excludes intermittent symbol zero');
  await assert.rejects(()=>decodeIntermittentWater(Buffer.alloc(0),tile,bounds),/no decodable layers/);
});
test('optional intermittent-water plans reuse unique native tiles and fail rather than hiding missing coverage',async()=>{
  const bounds=tileBounds({z:16,x:12000,y:20000}),provider={id:'canada',tileMap:true};
  const plan=await planIntermittentWaterTiles(bounds,provider,()=>12);assert.equal(plan.recipe,RECIPE);assert.equal(plan.tiles.length,1);assert.equal(plan.tiles[0].z,12);
  await assert.rejects(()=>planIntermittentWaterTiles(bounds,provider,()=>null),/unavailable at zoom 12/);
  await assert.rejects(()=>planIntermittentWaterTiles(bounds,{id:'qld'},()=>16),/unavailable/);
  for(const value of [null,'0,,1,1',[0,0,0,1]])assert.throws(()=>intermittentWaterBounds(value),/Invalid/);
  const {fetchIntermittentWater,intermittentWaterInputBytes}=await import('../tools/route-review/intermittent-water.mjs'),progress=[],requests=[];
  const collection=await decodeIntermittentWater(await tileFixture(),plan.tiles[0],bounds);
  const result=await fetchIntermittentWater(bounds,'canada',{onProgress:(...args)=>progress.push(args),fetchImpl:async url=>{requests.push(url);return Response.json(url.includes('/plan?')?plan:collection);}});
  assert.deepEqual(result.features,collection.features);assert.equal(result.provenance.complete,true);assert.deepEqual(progress,[[1,1]]);assert.equal(requests.length,2);assert.ok(intermittentWaterInputBytes(result)>0);
  await assert.rejects(()=>fetchIntermittentWater(bounds,'qld',{fetchImpl:()=>assert.fail('unsupported sources must not download')}),/unavailable/);
  const malformed={type:'FeatureCollection',features:[{type:'Feature',geometry:{type:'Polygon',coordinates:[[[0,0],[0,1],[1,1],[NaN,0]]]}}]};
  assert.throws(()=>intermittentWaterInputBytes(malformed),/coordinate/);
  await assert.rejects(()=>fetchIntermittentWater(bounds,'canada',{fetchImpl:async url=>Response.json(url.includes('/plan?')?plan:malformed)}),/coordinate/);
});
function scene(){const width=97,height=81,grid={width,height,transform:[200,5,0,-200,0,-5],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999},buffer=new ArrayBuffer(width*height*4),view=new DataView(buffer);for(let i=0;i<width*height;i++)view.setFloat32(i*4,100,true);return {grid,buffer,start:ll(225,-402.5),end:ll(665,-402.5)};}
const plain={distance:1,ascent:0,descent:0,crossSlope:0,gully:0,spur:0,steepGrade:0,leaveTrail:0,leaveHeatmap:0,heatmapCenter:0};
test('intermittent water has independent percentage costs without trail or Strava discounts',async()=>{
  const {createTerrainRouter}=await import('../tools/route-review/routing.mjs'),s=scene(),intermittentWater=polygons(rectangle(400,-470,480,-330));
  const base={weights:{...plain,water:0,intermittentWater:50},intermittentWater,useTrails:false,useWater:false,smoothing:true};
  const router=createTerrainRouter(s.grid,s.buffer,base),direct=router.scorePolyline({points:[s.start,s.end]});
  assert.equal(direct.feasible,true);assert.ok(direct.metrics.intermittentWaterLength>79);near(direct.metrics.breakdown.intermittentWater,direct.metrics.intermittentWaterLength*100);near(direct.metrics.breakdown.water,0);
  const trail={type:'FeatureCollection',features:[{type:'Feature',properties:{kind:'trail'},geometry:{type:'LineString',coordinates:[s.start,s.end]}}]},heatmap={z:15,minX:16384,minY:16384,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512).fill(255)};
  for(const extra of [{useTrails:true,trails:trail},{useHeatmap:true,heatmap},{useTrails:true,trails:trail,useHeatmap:true,heatmap}])near(createTerrainRouter(s.grid,s.buffer,{...base,...extra}).scorePolyline({points:[s.start,s.end]}).metrics.breakdown.intermittentWater,direct.metrics.breakdown.intermittentWater);
  for(const extra of [{useIntermittentWater:false},{weights:{...plain,intermittentWater:0}}])near(createTerrainRouter(s.grid,s.buffer,{...base,...extra}).scorePolyline({points:[s.start,s.end]}).metrics.breakdown.intermittentWater,0);
  const stronger=createTerrainRouter(s.grid,s.buffer,{...base,weights:{...plain,intermittentWater:90}}).scorePolyline({points:[s.start,s.end]});near(stronger.metrics.breakdown.intermittentWater,direct.metrics.breakdown.intermittentWater*9);
  const detour=router.route(s);assert.equal(detour.status,'ok');near(router.scorePolyline({points:detour.points}).metrics.cost,detour.metrics.cost);assert.ok(detour.metrics.intermittentWaterLength<.001);
});
test('100 percent intermittent water and its own margin block crossing and smoothing, with marked local anchor exits',async()=>{
  const {createTerrainRouter}=await import('../tools/route-review/routing.mjs'),{createWaterBarrier}=await import('../tools/route-review/water.mjs'),s=scene();
  const intermittentWater=polygons(rectangle(400,-470,480,-330)),base={weights:plain,intermittentWater,intermittentWaterBufferMeters:10,useTrails:false,useWater:false,smoothing:true};
  const router=createTerrainRouter(s.grid,s.buffer,base),barrier=createWaterBarrier(intermittentWater,{bufferMeters:10}),route=router.route(s);assert.equal(route.status,'ok');
  assert.equal(router.scorePolyline({points:[s.start,s.end]}).feasible,false);assert.equal(router.assumptions.intermittentWater.hardExcluded,true);
  for(let i=1;i<route.points.length;i++)assert.equal(barrier.segmentBlocked(route.points[i-1],route.points[i]),false);
  const exit=router.route({start:ll(440,-402.5),end:s.end});assert.equal(exit.status,'ok');assert.deepEqual(exit.points[0],ll(440,-402.5));assert.ok(exit.anchorEscapes.some(e=>e.reason==='water'));
  const wall=polygons(rectangle(440,-610,441,-195));assert.equal(createTerrainRouter(s.grid,s.buffer,{...base,intermittentWater:wall}).route(s).status,'no-route');
  const without=createTerrainRouter(s.grid,s.buffer,{...base,useIntermittentWater:false}).route(s);assert.equal(without.status,'ok');assert.ok(without.metrics.length<route.metrics.length);
});
function browserWorker(file) {
  const {Worker}=require('node:worker_threads'),{pathToFileURL}=require('node:url'),path=require('node:path'),url=pathToFileURL(path.resolve(__dirname,'../tools/route-review/'+file)).href;
  const native=new Worker(`const {parentPort}=require('node:worker_threads');global.self={postMessage:data=>parentPort.postMessage(data)};import(${JSON.stringify(url)}).then(()=>parentPort.on('message',data=>self.onmessage({data})));`,{eval:true,execArgv:[]});
  const worker={postMessage:(data,transfer)=>native.postMessage(data,transfer),terminate:()=>native.terminate()};native.on('message',data=>worker.onmessage?.({data}));native.on('error',error=>worker.onerror?.({message:error.message}));return worker;
}
test('intermittent defaults migrate old profiles and disabled polygons stay outside worker transport',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs'),{routingPreferenceData}=await import('../tools/route-review/routing-mode.mjs');
  const old=routingSettings();delete old.useIntermittentWater;delete old.weights.intermittentWater;delete old.intermittentWaterBufferMeters;
  const settings=routingSettings(old);assert.equal(settings.useIntermittentWater,true);assert.equal(settings.weights.intermittentWater,100);assert.equal(settings.intermittentWaterBufferMeters,0);
  const intermittentWater=polygons(rectangle(400,-470,480,-330));assert.equal(routingPreferenceData({intermittentWater},settings).intermittentWater,intermittentWater);assert.equal(routingPreferenceData({intermittentWater},{...settings,useIntermittentWater:false}).intermittentWater,null);
  assert.throws(()=>routingSettings({...settings,weights:{...settings.weights,intermittentWater:101}}),/Tidal areas/);
  assert.throws(()=>routingSettings({...settings,intermittentWaterBufferMeters:201}),/Water margins/);
});
test('legacy results without intermittent input never advertise an active or protective exclusion',async()=>{
  const {createTerrainRouter}=await import('../tools/route-review/routing.mjs'),s=scene();
  const unavailable=createTerrainRouter(s.grid,s.buffer,{weights:plain,useTrails:false}).route(s);
  assert.equal(unavailable.status,'ok');assert.equal(unavailable.assumptions.intermittentWater.requestedEnabled,true);
  for(const key of ['enabled','available','hardExcluded'])assert.equal(unavailable.assumptions.intermittentWater[key],false);
  const empty=createTerrainRouter(s.grid,s.buffer,{weights:plain,useTrails:false,intermittentWater:polygons()}).route(s);
  assert.equal(empty.assumptions.intermittentWater.enabled,true);assert.equal(empty.assumptions.intermittentWater.available,true);assert.equal(empty.assumptions.intermittentWater.polygonCount,0,'verified empty coverage differs from unavailable data');
});
async function completed(queue,id) {const deadline=Date.now()+5000;while(!['ok','error'].includes(queue.result(id)?.status)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5));const result=queue.result(id);assert.equal(result?.status,'ok',result?.message);return result;}
test('routing and score workers receive intermittent polygons and invalidate cached results when those polygons change',async t=>{
  const {createAttemptQueue,routeWorkerPlan}=await import('../tools/route-review/attempts.mjs'),{createRecordedScoreQueue,recordedScoreMemoryBytes}=await import('../tools/route-review/recorded-score.mjs'),{routingSettings}=await import('../tools/route-review/routing-config.mjs'),{intermittentWaterInputBytes}=await import('../tools/route-review/intermittent-water.mjs');
  const s=scene(),intermittentWater=polygons(rectangle(400,-470,480,-330)),settings=routingSettings({...routingSettings(),weights:{...routingSettings().weights,...plain,intermittentWater:50},useTrails:false});
  const plan={caseId:'synthetic-intermittent',dataKey:'same-dem',grid:s.grid,buffer:s.buffer,settings,intermittentWater,sections:[{id:'route',start:s.start,end:s.end}]};
  const queue=createAttemptQueue({delay:0,sharedMemory:false,onUpdate(){},makeWorker:()=>browserWorker('routing-worker.mjs')});t.after(()=>queue.reset());queue.update(plan);const routed=await completed(queue,'route');assert.ok(routed.metrics.length>440);
  queue.update({...plan,intermittentWater:polygons()});const clear=await completed(queue,'route');assert.ok(clear.metrics.length<routed.metrics.length-10);
  const scorer=createRecordedScoreQueue({delay:0,makeWorker:()=>browserWorker('recorded-score-worker.mjs')});t.after(()=>scorer.reset());const scorePlan={...plan,recording:{points:[s.start,s.end]},sections:[{id:'recorded',start:0,end:1}]};scorer.update(scorePlan);assert.ok((await completed(scorer,'recorded')).metrics.breakdown.intermittentWater>7900);scorer.update({...scorePlan,intermittentWater:polygons()});near((await completed(scorer,'recorded')).metrics.breakdown.intermittentWater,0);
  const bytes=intermittentWaterInputBytes(intermittentWater),memory={grid:s.grid,bufferBytes:s.buffer.byteLength,intermittentWaterBytes:bytes};assert.ok(bytes>0);
  near(routeWorkerPlan({...memory,settings:{useIntermittentWater:true}}).perWorkerBytes-routeWorkerPlan({...memory,settings:{useIntermittentWater:false}}).perWorkerBytes,bytes);
  near(recordedScoreMemoryBytes({recordedPoints:2,intermittentWaterBytes:bytes,settings:{useIntermittentWater:true}})-recordedScoreMemoryBytes({recordedPoints:2,intermittentWaterBytes:bytes,settings:{useIntermittentWater:false}}),bytes);
});

test('unsupported tidal routing skips the network, but Canadian evidence failure still rejects',async()=>{
  const {loadOptionalIntermittentWater}=await import('../tools/route-review/intermittent-water.mjs');
  const {routingEvidenceRequests,routingPreferenceData}=await import('../tools/route-review/routing-mode.mjs');
  const bounds=[146,-28,147,-27],settings={useTrails:false,useIntermittentWater:true};
  const fetchImpl=async()=>assert.fail('Queensland must not request Canadian evidence');
  const evidence=loadOptionalIntermittentWater(bounds,'qld',{fetchImpl});
  assert.equal(evidence,null);
  assert.equal(routingPreferenceData({intermittentWater:evidence},settings).intermittentWater,null);
  assert.deepEqual(routingEvidenceRequests({...settings,useIntermittentWater:false},false),[]);
  assert.equal(routingEvidenceRequests(settings,false)[0][0],'intermittentWater');
  await assert.rejects(()=>loadOptionalIntermittentWater(bounds,'canada',{fetchImpl:async()=>new Response(null,{status:502})}),/coverage could not load/);
});

test('NSW uses only intertidal-flat polygons under the existing tidal routing toggle',async()=>{
  const tile={z:12,x:3767,y:2459},bounds=tileBounds(tile);
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,'DLSArea');layer.writeVarintField(15,2);layer.writeVarintField(5,4096);layer.writeStringField(3,'_symbol');
    for(const symbol of [0,1,2,3])layer.writeMessage(4,(_,v)=>v.writeVarintField(4,symbol));
    for(const symbol of [0,1,2,3])layer.writeMessage(2,(_,f)=>{f.writePackedVarint(2,[0,symbol]);f.writeVarintField(3,3);f.writePackedVarint(4,[9,0,0,26,8192,0,0,8192,8191,0,15]);});
  });
  const value=await decodeIntermittentWater(Buffer.from(writer.finish()),tile,bounds,'nsw');
  assert.equal(value.features.length,1,'inundation, mangroves and reefs are not tidal flats');
  assert.equal(value.features[0].properties.sourceLayer,'DLSArea');
  const provider={id:'nsw',tileMap:true},plan=await planIntermittentWaterTiles(bounds,provider,()=>12);
  assert.deepEqual(plan.sourceLayers,['DLSArea']);
  await assert.rejects(()=>planIntermittentWaterTiles(bounds,provider,()=>11),/unavailable at zoom 12/);
  const {loadOptionalIntermittentWater}=await import('../tools/route-review/intermittent-water.mjs');
  assert.equal((await loadOptionalIntermittentWater(bounds,'nsw',{fetchImpl:async url=>Response.json(url.includes('/plan?')?plan:value)})).provenance.provider,'nsw');
});
