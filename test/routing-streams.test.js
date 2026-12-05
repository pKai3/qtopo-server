const {test}=require('node:test');
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {decodeStreams,planStreamTiles}=require('../lib/routing-streams');
const R=6378137,ll=(x,y)=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const lines=(...coordinates)=>({type:'FeatureCollection',features:coordinates.map(line=>({type:'Feature',properties:{kind:'stream'},geometry:{type:'LineString',coordinates:line.map(p=>ll(...p))}}))});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);

test('stream extraction uses detailed hydrographic centre lines without generalized copies, connector lines or polygon boundaries',async()=>{
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  for(const [name,symbol,type]of [['Watercourse (Large Scale)',0,2],['Watercourse (Small Scale)',0,2],['HydroLine',0,2],['HydroLine',1,2],['NamedWatercourse',0,2],['Watercourse/50K/(12-24)',0,2],['Watercourse/250K/(10-12)',0,2],['Paths',0,2],['Park / Recreation / Conservation Area',0,3]])writer.writeMessage(3,(_,layer)=>{
    // Unique layer names are emitted once below for the two HydroLine symbols.
    if(name==='HydroLine'&&symbol===1)return;
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);layer.writeStringField(3,'_symbol');
    layer.writeMessage(4,(_,v)=>v.writeVarintField(4,0));layer.writeMessage(4,(_,v)=>v.writeVarintField(4,1));
    for(const value of name==='HydroLine'?[0,1]:[symbol])layer.writeMessage(2,(_,f)=>{f.writePackedVarint(2,[0,value]);f.writeVarintField(3,type);f.writePackedVarint(4,[9,20,40,10,4,6]);});
  });
  const bytes=Buffer.from(writer.finish()),tile={z:16,x:32768,y:32768};
  for(const [provider,expected]of [['qld','Watercourse (Large Scale)'],['nsw','HydroLine'],['canada','Watercourse/50K/(12-24)']]){
    const result=await decodeStreams(gzipSync(bytes),provider,tile);
    assert.equal(result.features.length,1);assert.equal(result.features[0].properties.sourceLayer,expected);assert.equal(result.features[0].properties.kind,'stream');
  }
});

test('the shipped Canadian native tile contains extractable stream centre lines',async()=>{
  const bytes=await require('node:fs/promises').readFile(require('node:path').join(__dirname,'fixtures/canada-banff-z14.pbf'));
  const result=await decodeStreams(bytes,'canada',{z:14,x:2932,y:5471});
  assert.ok(result.features.length>0);
  assert.ok(result.features.every(f=>f.properties.sourceLayer==='Watercourse/50K/(12-24)'&&['LineString','MultiLineString'].includes(f.geometry.type)));
});

test('crossing count is independent of stream vertices, duplicate tiles, direction and adjoining route subdivision',async()=>{
  const {createStreamCrossings}=await import('../tools/route-review/streams.mjs');
  const data=lines([[0,-100],[0,0],[0,100]],[[0,100],[0,0],[0,-100]],[[20,-100],[20,100]]);
  const streams=createStreamCrossings(data),a=ll(-50,0),b=ll(50,0),middle=ll(0,0);
  assert.equal(streams.count(a,b),2);assert.equal(streams.count(b,a),2);
  assert.equal(streams.count(a,middle),.5);assert.equal(streams.count(middle,b),1.5);
  assert.equal(streams.count(a,middle)+streams.count(middle,b),streams.count(a,b));
  assert.equal(streams.count(ll(-5,-50),ll(-5,50)),0,'parallel travel adds no crossing');
  assert.equal(streams.count(ll(0,-50),ll(0,50)),0,'following a stream is not repeated crossings');
  assert.equal(streams.count(a,a),0);
  const touch=createStreamCrossings(lines([[-10,10],[0,0],[10,10]]));
  assert.equal(touch.count(a,b),0,'touching the point of a stream bend without crossing it is not counted');
  const bend=createStreamCrossings(lines([[-10,10],[0,0],[10,-10]]));
  assert.equal(bend.count(a,b),1,'a crossing through a stream bend is counted once');
  assert.throws(()=>createStreamCrossings(null),/has not loaded/);
  assert.throws(()=>createStreamCrossings({type:'FeatureCollection',features:[{geometry:{type:'Polygon',coordinates:[]}}]}),/must be a line/);
});

test('stream loading validates plans, preserves exact geometry, deduplicates tiles and reports progress',async t=>{
  const {fetchStreams}=await import('../tools/route-review/streams.mjs'),calls=[],progress=[],feature=lines([[0,-10],[0,10]]).features[0];
  t.mock.method(global,'fetch',async url=>{calls.push(url);return Response.json(url.includes('/plan?')?{tiles:[{z:12,x:2048,y:2048},{z:12,x:2048,y:2049}]}:{type:'FeatureCollection',features:[feature]});});
  const loaded=await fetchStreams([0,-.01,.01,0],'canada',{onProgress:(done,total)=>progress.push([done,total])});
  assert.deepEqual(loaded.features,[feature]);assert.equal(calls.length,3);assert.deepEqual(progress.at(-1),[2,2]);assert.ok(calls.every(url=>url.startsWith('/api/routing/streams/canada/')));
  await assert.rejects(()=>fetchStreams([0,0,1,1],'world-contours'),/unavailable/);
  t.mock.method(global,'fetch',async url=>Response.json(url.includes('/plan?')?{tiles:[{z:16,x:32768,y:32768}]}:{type:'FeatureCollection',features:[feature]}));
  assert.deepEqual((await fetchStreams([0,0,.001,.001],'world')).features,[feature]);
  t.mock.method(global,'fetch',async()=>Response.json({tiles:[{z:17,x:1,y:1}]}));
  await assert.rejects(()=>fetchStreams([0,-.01,.01,0],'qld'),/Invalid stream tile plan/);
});

function scene(){
  const width=97,height=81,grid={width,height,transform:[200,5,0,-200,0,-5],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new ArrayBuffer(width*height*4),view=new DataView(buffer);for(let i=0;i<width*height;i++)view.setFloat32(i*4,100,true);
  return {grid,buffer,start:ll(225,-402.5),end:ll(665,-402.5)};
}
const plain={distance:1,ascent:0,descent:0,crossSlope:0,gully:0,spur:0,steepGrade:0,leaveTrail:0,leaveHeatmap:0,heatmapCenter:0,streamCrossings:100};
test('stream crossing weights affect search, scoring and smoothing without being discounted on trails or by Strava',async()=>{
  const {createTerrainRouter}=await import('../tools/route-review/routing.mjs'),s=scene(),streams=lines([[440,-330],[440,-470]]);
  const base={weights:plain,useTrails:false,smoothing:true,streams};
  const normal=createTerrainRouter(s.grid,s.buffer,base),baseline=normal.route(s);
  const router=createTerrainRouter(s.grid,s.buffer,{...base,useStreamCrossings:true}),route=router.route(s);
  assert.equal(route.status,'ok',route.message);assert.ok(route.metrics.length>baseline.metrics.length+10,'a high crossing cost encourages the available dry detour');
  near(route.metrics.streamCrossings,0);near(route.metrics.breakdown.streamCrossings,0);
  near(router.scorePolyline({points:route.points}).metrics.cost,route.metrics.cost,'route/scoring agreement after smoothing');
  const direct=router.scorePolyline({points:[s.start,s.end]});assert.equal(direct.feasible,true);near(direct.metrics.streamCrossings,1);near(direct.metrics.breakdown.streamCrossings,100);
  const zero=createTerrainRouter(s.grid,s.buffer,{...base,useStreamCrossings:true,weights:{...plain,streamCrossings:0}}).route(s);
  assert.deepEqual(zero.points,baseline.points);near(zero.metrics.cost,baseline.metrics.cost);
  const trails=lines([[225,-402.5],[665,-402.5]]),heatmap={z:15,minX:16384,minY:16384,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512).fill(255)};
  const guided=createTerrainRouter(s.grid,s.buffer,{...base,useStreamCrossings:true,useTrails:true,trails,useHeatmap:true,heatmap});
  near(guided.scorePolyline({points:[s.start,ll(440,-402.5),s.end]}).metrics.breakdown.streamCrossings,100);
  assert.throws(()=>createTerrainRouter(s.grid,s.buffer,{...base,streams:null,useStreamCrossings:true}),/has not loaded/);
  assert.equal(normal.scorePolyline({points:[s.start,s.end]}).metrics.breakdown.streamCrossings,0);
});

test('old profiles default stream crossings off and worker data is transferred only when enabled',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs'),{routingPreferenceData}=await import('../tools/route-review/routing-mode.mjs');
  const old=routingSettings();delete old.useStreamCrossings;delete old.weights.streamCrossings;
  const settings=routingSettings(old);assert.equal(settings.useStreamCrossings,false);assert.equal(settings.weights.streamCrossings,100);
  const streams=lines([[0,-10],[0,10]]);assert.equal(routingPreferenceData({streams},settings).streams,null);assert.equal(routingPreferenceData({streams},{...settings,useStreamCrossings:true}).streams,streams);
  assert.throws(()=>routingSettings({...settings,useStreamCrossings:'true'}),/Invalid routing consideration/);
  assert.throws(()=>routingSettings({...settings,weights:{...settings.weights,streamCrossings:-1}}),/Stream crossings weight/);
});

function browserWorker(file) {
  const {Worker}=require('node:worker_threads'),{pathToFileURL}=require('node:url'),path=require('node:path');
  const url=pathToFileURL(path.resolve(__dirname,'../tools/route-review/'+file)).href;
  const native=new Worker(`const {parentPort}=require('node:worker_threads');global.self={postMessage:data=>parentPort.postMessage(data)};import(${JSON.stringify(url)}).then(()=>parentPort.on('message',data=>self.onmessage({data})));`,{eval:true,execArgv:[]});
  const worker={postMessage:(data,transfer)=>native.postMessage(data,transfer),terminate:()=>native.terminate()};
  native.on('message',data=>worker.onmessage?.({data}));native.on('error',error=>worker.onerror?.({message:error.message}));return worker;
}
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
async function completed(queue,id) {
  const deadline=Date.now()+5000;while(!['ok','error'].includes(queue.result(id)?.status)&&Date.now()<deadline)await tick();
  const result=queue.result(id);assert.equal(result?.status,'ok',result?.message);return result;
}
test('real routing and recorded-score workers receive streams and invalidate cached results when geometry changes',async t=>{
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs'),{createRecordedScoreQueue}=await import('../tools/route-review/recorded-score.mjs'),{routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const s=scene(),streams=lines([[440,-330],[440,-470]]),settings=routingSettings({...routingSettings(),weights:{...routingSettings().weights,...plain},useTrails:false,useStreamCrossings:true});
  const plan={caseId:'synthetic-stream',dataKey:'unchanged-dem',grid:s.grid,buffer:s.buffer,settings,streams,sections:[{id:'route',start:s.start,end:s.end}]};
  const queue=createAttemptQueue({delay:0,sharedMemory:false,onUpdate(){},makeWorker:()=>browserWorker('routing-worker.mjs')});t.after(()=>queue.reset());queue.update(plan);
  const routed=await completed(queue,'route');near(routed.metrics.streamCrossings,0);assert.ok(routed.metrics.length>440);
  queue.update({...plan,streams:lines()});const clear=await completed(queue,'route');assert.ok(clear.metrics.length<routed.metrics.length-10,'new stream geometry invalidates cached legs');
  const scorer=createRecordedScoreQueue({delay:0,makeWorker:()=>browserWorker('recorded-score-worker.mjs')});t.after(()=>scorer.reset());
  const scorePlan={...plan,recording:{points:[s.start,s.end]},sections:[{id:'recording',start:0,end:1}]};scorer.update(scorePlan);
  near((await completed(scorer,'recording')).metrics.breakdown.streamCrossings,100);
  scorer.update({...scorePlan,streams:lines()});near((await completed(scorer,'recording')).metrics.breakdown.streamCrossings,0,'new stream geometry invalidates the recorded score');
});

test('stream geometry memory is included in routing and recorded-score admission',async()=>{
  const {streamInputBytes}=await import('../tools/route-review/streams.mjs'),{routeWorkerPlan}=await import('../tools/route-review/attempts.mjs'),{recordedScoreMemoryBytes}=await import('../tools/route-review/recorded-score.mjs'),s=scene();
  const streamBytes=streamInputBytes(lines([[0,0],[1000,1000]]));assert.ok(streamBytes>1000);assert.equal(streamInputBytes(null),0);
  const base={grid:s.grid,bufferBytes:s.buffer.byteLength,streamBytes,settings:{useStreamCrossings:false}};
  near(routeWorkerPlan({...base,settings:{useStreamCrossings:true}}).perWorkerBytes-routeWorkerPlan(base).perWorkerBytes,streamBytes);
  near(recordedScoreMemoryBytes({recordedPoints:2,streamBytes,settings:{useStreamCrossings:true}})-recordedScoreMemoryBytes({recordedPoints:2,streamBytes}),streamBytes);
});

test('complete polylines count bank changes, not touches, contacts at endpoints, or travel along the same bank',async()=>{
  const {createStreamCrossings}=await import('../tools/route-review/streams.mjs'),streams=createStreamCrossings(lines([[0,-100],[0,0],[0,100]]));
  const count=points=>streams.countPolyline(points.map(p=>ll(...p)));
  assert.equal(count([[-20,-20],[0,0],[-20,20]]),0,'V touch returns to the same bank');
  assert.equal(count([[-20,-20],[0,0],[20,20]]),1,'a vertex crossing changes bank once');
  assert.equal(count([[-20,0],[0,0]]),0,'ending at the stream is not yet a crossing');
  assert.equal(count([[0,0],[20,0]]),0,'starting at the stream has no invented incoming bank');
  assert.equal(count([[-20,-20],[0,-20],[0,20],[-20,20]]),0,'following the stream then returning to the same bank');
  assert.equal(count([[-20,-20],[0,-20],[0,0],[0,20],[20,20]]),1,'following the stream then leaving on the opposite bank');
  assert.equal(count([[-20,0],[0,0],[20,0],[0,0],[-20,0]]),2,'returning across a stream counts a second crossing');
  assert.equal(count([[-20,-20],[0,-20],[0,20],[0,-20],[20,-20]]),1,'retracing the stream then leaving on the opposite bank');
  assert.equal(count([[-20,-20],[0,-20],[0,20],[0,-20],[-20,-20]]),0,'retracing the stream then returning to the original bank');
  assert.equal(count([[-20,-20],[0,-20],[0,20],[0,-20],[0,30],[20,30]]),1,'two reversals restore travel orientation without changing bank identity');
  const bend=createStreamCrossings(lines([[0,-100],[0,0],[100,0]]));
  assert.equal(bend.countPolyline([[-20,-20],[0,-20],[0,0],[20,0],[20,-20]].map(p=>ll(...p))),1,'bank changes are tracked through a bend followed by the route');
  assert.equal(bend.countPolyline([[-20,-20],[0,-20],[0,0],[20,0],[0,0],[0,-20],[20,-20]].map(p=>ll(...p))),1,'retracing a stream bend preserves the original bank identity');
});

test('crossing repricing agrees across required stops and parallel leg assembly',async()=>{
  const {createTerrainRouter,mergeRouteLegResults}=await import('../tools/route-review/routing.mjs'),{createStreamCrossings}=await import('../tools/route-review/streams.mjs'),s=scene();
  const streams=lines([[440,-200],[440,-610]]),streamCounter=createStreamCrossings(streams),settings={weights:plain,useTrails:false,useStreamCrossings:true,smoothing:false,streams};
  for(const end of [ll(225,-460),ll(665,-460)]) {
    const start=ll(225,-340),waypoint=ll(440,-402.5),request={start,waypoints:[waypoint],end};
    const router=createTerrainRouter(s.grid,s.buffer,settings),sequential=router.route(request);
    assert.equal(sequential.status,'ok',sequential.message);
    const legs=[router.route({start,end:waypoint}),router.route({start:waypoint,end})];
    const merged=mergeRouteLegResults(request,legs,{workers:2,streamCounter});
    assert.equal(merged.status,'ok',merged.message);near(merged.metrics.streamCrossings,sequential.metrics.streamCrossings);near(merged.metrics.cost,sequential.metrics.cost);
    near(router.scorePolyline({points:merged.points}).metrics.streamCrossings,merged.metrics.streamCrossings);
    assert.equal(merged.metrics.streamCrossings,end[0]>waypoint[0]?1:0);
  }
});

test('stream fetch rejects invalid or oversized geometry before retaining it for worker clones',async t=>{
  const {fetchStreams}=await import('../tools/route-review/streams.mjs');
  for(const geometry of [{type:'Polygon',coordinates:[]},{type:'LineString',coordinates:[[-179,84],[179,-84]]}]){
    t.mock.method(global,'fetch',async url=>Response.json(url.includes('/plan?')?{tiles:[{z:12,x:2048,y:2048}]}:{type:'FeatureCollection',features:[{geometry}]}));
    await assert.rejects(()=>fetchStreams([0,-.01,.01,0],'canada'),/Stream geometry must|Oversized mapped stream/);
  }
});

test('real parallel route workers reprice stream crossings through their shared required stop',async t=>{
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs'),{routingSettings}=await import('../tools/route-review/routing-config.mjs'),s=scene();
  const settings=routingSettings({...routingSettings(),weights:{...routingSettings().weights,...plain},smoothing:false,useTrails:false,useStreamCrossings:true});
  const streams=lines([[440,-200],[440,-610]]),start=ll(225,-340),waypoint=ll(440,-402.5),workers=[];
  const queue=createAttemptQueue({delay:0,sharedMemory:true,maxWorkers:2,onUpdate(){},makeWorker:()=>{const w=browserWorker('routing-worker.mjs');workers.push(w);return w;}});t.after(()=>queue.reset());
  const plan={caseId:'parallel-streams',grid:s.grid,buffer:s.buffer,settings,streams,sections:[{id:'route',start,waypoints:[waypoint],end:ll(225,-460)}]};
  queue.update(plan);const same=await completed(queue,'route');assert.equal(same.metrics.streamCrossings,0);assert.equal(same.assumptions.execution.workers,2);
  queue.update({...plan,sections:[{...plan.sections[0],end:ll(665,-460)}]});const across=await completed(queue,'route');assert.equal(across.metrics.streamCrossings,1);assert.equal(across.metrics.breakdown.streamCrossings,100);
});

test('Canadian stream plans request exact zoom 12, keeping Queensland at zoom 14 and NSW at zoom 16',async()=>{
  const bounds=[-126.16,51.98,-126.15,51.99],canada={id:'canada',tileMap:'test'},seen=[];
  const plan=await planStreamTiles(bounds,canada,(_p,t)=>{seen.push(t.z);return t.z;});
  assert.equal(plan.zoom,12);assert.ok(seen.length&&seen.every(z=>z===12));assert.ok(plan.tiles.every(t=>t.z===12));
  await assert.rejects(()=>planStreamTiles(bounds,canada,()=>11),/unavailable at zoom 12/);
  assert.equal((await planStreamTiles([151,-28,151.001,-27.999],{id:'qld'},()=>14)).zoom,14);
  assert.equal((await planStreamTiles([151,-35,151.001,-34.999],{id:'nsw'},()=>16)).zoom,16);
});
