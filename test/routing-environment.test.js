const {test}=require('node:test');
const assert=require('node:assert/strict');
const engine=import('../tools/route-review/routing.mjs');
const environment=import('../tools/route-review/environmental-costs.mjs');
const R=6378137,WORLD=2*Math.PI*R,PIXEL=WORLD/(2**13*256);
const ll=(x,y)=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const rectangle=(x1,y1,x2,y2)=>[[x1,y1],[x2,y1],[x2,y2],[x1,y2],[x1,y1]].map(p=>ll(...p));
const polygons=(...rings)=>({type:'FeatureCollection',features:rings.map(coordinates=>({type:'Feature',properties:{},geometry:{type:'Polygon',coordinates}}))});
const plain={copernicusWater:50,distance:1,ascent:0,descent:0,crossSlope:0,gully:0,spur:0,steepGrade:0,leaveTrail:0,leaveHeatmap:0,heatmapCenter:0};
function scene(elevation=()=>100) {
  const width=97,height=81,grid={width,height,transform:[200,5,0,-200,0,-5],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new ArrayBuffer(width*height*4),v=new DataView(buffer);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)v.setFloat32((y*width+x)*4,elevation(x,y),true);
  return {grid,buffer,start:ll(225,-402.5),end:ll(665,-402.5)};
}
function satellite(pixel=()=>[0,0,5,255]) {
  const pixels=new Uint8Array(256*256*4);
  for(let y=0;y<256;y++)for(let x=0;x<256;x++)pixels.set(pixel((x+.5)*PIXEL,-(y+.5)*PIXEL,x,y),(y*256+x)*4);
  return {tiles:[{z:13,x:4096,y:4096,width:256,height:256,pixels}],provenance:{from:'2026-01-01',to:'2026-02-01',cloudCover:20,source:'sentinel-2-l2a'}};
}
const near=(a,b,epsilon=1e-6)=>assert.ok(Math.abs(a-b)<epsilon,`${a} vs ${b}`);

test('mapped trails remove both vegetation costs; Strava discounts them continuously to zero at full strength',async()=>{
  const {createTerrainRouter}=await engine,s=scene();
  const vegetation=polygons([rectangle(190,-620,700,-190)]),copernicus=satellite(()=>[0,255,4,255]);
  const trails={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[s.start,s.end]}}]};
  const base={weights:{...plain,vegetation:2,copernicusVegetation:3},vegetation,copernicus,useVegetation:true,useCopernicusVegetation:true,useTrails:false};
  const score=options=>createTerrainRouter(s.grid,s.buffer,{...base,...options}).scorePolyline({points:[s.start,s.end]});
  const normal=score({});near(normal.metrics.breakdown.vegetation,normal.metrics.length*2);near(normal.metrics.breakdown.copernicusVegetation,normal.metrics.length*3);
  const roads={...trails,features:trails.features.map(f=>({...f,properties:{kind:'road'}}))};
  near(score({useTrails:true,trails:roads}).metrics.trailLength,0);
  assert.ok(score({useTrails:true,includeRoads:true,trails:roads}).metrics.trailLength>430);
  near(score({useTrails:true,includeRoads:true,trails:roads,trailVegetationPercent:65}).metrics.breakdown.vegetation,normal.metrics.breakdown.vegetation*.65);
  const onTrail=score({useTrails:true,trails});assert.ok(onTrail.metrics.trailLength>430);near(onTrail.metrics.breakdown.vegetation,0);near(onTrail.metrics.breakdown.copernicusVegetation,0);
  for(const retained of [0,25,65,100]) {
    const result=score({useTrails:true,trails,trailVegetationPercent:retained});
    near(result.metrics.breakdown.vegetation,normal.metrics.breakdown.vegetation*retained/100);
    near(result.metrics.breakdown.copernicusVegetation,normal.metrics.breakdown.copernicusVegetation*retained/100);
    const router=createTerrainRouter(s.grid,s.buffer,{...base,useTrails:true,trails,trailVegetationPercent:retained}),route=router.route(s);
    assert.equal(route.status,'ok');near(router.scorePolyline({points:route.points}).metrics.cost,route.metrics.cost);
  }
  for(const alpha of [0,64,128,255]) {
    const heatmap={z:15,minX:16384,minY:16384,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512).fill(alpha)};
    const combined=score({useTrails:true,trails,trailVegetationPercent:60,useHeatmap:true,heatmap});
    near(combined.metrics.breakdown.vegetation,normal.metrics.breakdown.vegetation*.6*(1-alpha/255));
    near(combined.metrics.breakdown.copernicusVegetation,normal.metrics.breakdown.copernicusVegetation*.6*(1-alpha/255));
    const result=score({useHeatmap:true,heatmap});
    near(result.metrics.breakdown.vegetation,normal.metrics.breakdown.vegetation*(1-alpha/255));
    near(result.metrics.breakdown.copernicusVegetation,normal.metrics.breakdown.copernicusVegetation*(1-alpha/255));
    const router=createTerrainRouter(s.grid,s.buffer,{...base,useHeatmap:true,heatmap}),route=router.route(s);
    assert.equal(route.status,'ok');near(router.scorePolyline({points:route.points}).metrics.cost,route.metrics.cost);
  }
  const unknown=satellite(()=>[0,0,9,255]);
  near(score({useTrails:true,trails,copernicus:unknown,trailVegetationPercent:60}).metrics.breakdown.copernicusUnknown,normal.metrics.length*.5*3*.6);
  near(score({useTrails:true,trails,copernicus:unknown}).metrics.breakdown.copernicusUnknown,0);
  const water=score({useTrails:true,trails,useCopernicusWater:true,copernicus:satellite(()=>[255,255,6,255])});
  near(water.metrics.breakdown.copernicusWater,water.metrics.length*100);near(water.metrics.breakdown.copernicusVegetation,0);
});

test('heat alongside vegetation cannot discount a separate vegetation patch',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),vegetation=polygons([rectangle(450,-620,700,-190)]);
  const size=WORLD/(2**15*512),heatmap={z:15,minX:16384,minY:16384,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512)};
  for(let y=0;y<512;y++)for(let x=0;x<512;x++)if((x+.5)*size<400)heatmap.data[y*512+x]=255;
  const copernicus=satellite(x=>x>450?[0,255,4,255]:[0,0,5,255]);
  const base={weights:plain,useTrails:false,useVegetation:true,vegetation,useCopernicusVegetation:true,copernicus};
  const score=extra=>createTerrainRouter(s.grid,s.buffer,{...base,...extra}).scorePolyline({points:[s.start,s.end]});
  const normal=score({}),guided=score({useHeatmap:true,heatmap});
  near(guided.metrics.breakdown.vegetation,normal.metrics.breakdown.vegetation);
  near(guided.metrics.breakdown.copernicusVegetation,normal.metrics.breakdown.copernicusVegetation);
});

test('polygon coverage measures thin glacier crossings exactly and preserves holes/overlaps',async()=>{
  const {createWaterBarrier}=await import('../tools/route-review/water.mjs');
  const coverage=createWaterBarrier(polygons([rectangle(20,-60,80,-20),rectangle(30,-50,70,-30)],[rectangle(75,-60,90,-20)]));
  near(coverage.segmentFraction(ll(0,-40),ll(100,-40)),.3);
  const thin=createWaterBarrier(polygons([rectangle(49.2,-60,49.3,-20)]));
  near(thin.segmentFraction(ll(0,-40),ll(100,-40)),.001);
  near(thin.segmentFraction(ll(100,-40),ll(0,-40)),.001);
  near(thin.segmentFraction(ll(0,-10),ll(100,-10)),0);
});

test('numeric satellite sampler splits pixel boundaries and never treats masks, snow or cloud as dry',async()=>{
  const {createCopernicusSampler}=await environment;
  const input=satellite((_x,_y,x)=>x===0?[255,255,6,255]:x===1?[0,0,5,255]:x===2?[0,0,4,0]:[255,255,9,255]);
  const sampler=createCopernicusSampler(input),value=sampler.segment([0,-PIXEL/2],[4*PIXEL,-PIXEL/2]);
  near(value.water,.25);near(value.vegetation,.25);near(value.known,.5);near(value.unknown,.5);
  assert.equal(sampler.tileCount,1);assert.equal(sampler.validPixels,512);assert.equal(sampler.unknownPixels,256*254);
  assert.deepEqual(createCopernicusSampler().segment([0,0],[1,1]),{water:0,vegetation:0,known:0,unknown:1,snow:0});
  for(const scl of [0,1,2,3,7,8,9,10,255])near(createCopernicusSampler(satellite(()=>[255,255,scl,255])).segment([10,-10],[20,-20]).unknown,1);
  const malformed=structuredClone(input);malformed.tiles[0].pixels=new Uint8Array(3);assert.throws(()=>createCopernicusSampler(malformed),/Invalid numeric/);
  assert.throws(()=>createCopernicusSampler({tiles:[input.tiles[0],input.tiles[0]]}),/Duplicate/);
});

test('glacier penalties detour, remain traversable, reprice smoothing and zero restores baseline',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),glaciers=polygons([rectangle(390,-460,510,-340)]);
  const options={weights:plain,smoothing:true,useTrails:false};
  const baseline=createTerrainRouter(s.grid,s.buffer,options).route(s);
  const router=createTerrainRouter(s.grid,s.buffer,{...options,glaciers,useGlaciers:true}),detour=router.route(s);
  assert.equal(detour.status,'ok',detour.message);assert.ok(detour.metrics.length>baseline.metrics.length+15);
  assert.ok(detour.metrics.glacierLength<1);assert.equal(detour.assumptions.environment.glaciers.available,true);
  const score=router.scorePolyline({points:detour.points});near(score.metrics.cost,detour.metrics.cost);near(score.metrics.glacierLength,detour.metrics.glacierLength);
  const crossing=router.scorePolyline({points:[s.start,s.end]});assert.equal(crossing.feasible,true);assert.ok(crossing.metrics.glacierLength>119);
  near(crossing.metrics.breakdown.glaciers,crossing.metrics.glacierLength);
  const zero=createTerrainRouter(s.grid,s.buffer,{...options,glaciers,useGlaciers:true,weights:{...plain,glaciers:0}}).route(s);
  assert.deepEqual(zero.points,baseline.points);near(zero.metrics.cost,baseline.metrics.cost);
});

test('strong potential-water and vegetation costs choose clear detours, with identical recorded scoring',async()=>{
  const {createTerrainRouter}=await engine,s=scene();
  const options={weights:plain,smoothing:true,useTrails:false};
  const baseline=createTerrainRouter(s.grid,s.buffer,options).route(s);
  for(const kind of ['water','vegetation']) {
    const flag=kind==='water'?'useCopernicusWater':'useCopernicusVegetation',weight=kind==='water'?'copernicusWater':'copernicusVegetation';
    const copernicus=satellite((x,y)=>x>390&&x<510&&y>-460&&y<-340?(kind==='water'?[255,0,6,255]:[0,255,4,255]):[0,0,5,255]);
    const router=createTerrainRouter(s.grid,s.buffer,{...options,copernicus,[flag]:true});
    const route=router.route(s);assert.equal(route.status,'ok',route.message);assert.ok(route.metrics.length>baseline.metrics.length+15);
    assert.ok(route.metrics.breakdown[weight]<.01,'smoothing retains the clear detour');near(route.metrics.copernicusCoveragePercent,100);
    const score=router.scorePolyline({points:route.points});near(score.metrics.cost,route.metrics.cost);near(score.metrics.copernicusKnownLength,route.metrics.length);
    const crossing=router.scorePolyline({points:[s.start,s.end]});assert.equal(crossing.feasible,true,'satellite indications are soft, not barriers');
    assert.ok(crossing.metrics.breakdown[weight]>(kind==='water'?10000:100));
    const zero=createTerrainRouter(s.grid,s.buffer,{...options,copernicus,[flag]:true,weights:{...plain,[weight]:0}}).route(s);
    assert.deepEqual(zero.points,baseline.points);near(zero.metrics.cost,baseline.metrics.cost);
  }
});

test('unknown imagery receives its own finite cost and cannot provide a free cloud corridor',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),copernicus=satellite(()=>[0,0,4,0]);
  const router=createTerrainRouter(s.grid,s.buffer,{weights:plain,useCopernicusWater:true,useCopernicusVegetation:true,copernicus});
  const result=router.scorePolyline({points:[s.start,s.end]});assert.equal(result.status,'ok');assert.equal(result.feasible,true);
  near(result.metrics.copernicusKnownLength,0);near(result.metrics.copernicusUnknownLength,result.metrics.length);near(result.metrics.copernicusCoveragePercent,0);
  near(result.metrics.breakdown.copernicusUnknown,result.metrics.length*2);
  assert.equal(result.metrics.breakdown.copernicusWater,0);assert.equal(result.metrics.breakdown.copernicusVegetation,0);
  const cloudPatch=satellite((x,y)=>x>390&&x<510&&y>-460&&y<-340?[0,0,9,255]:[0,0,5,255]);
  const detour=createTerrainRouter(s.grid,s.buffer,{weights:plain,useCopernicusWater:true,copernicus:cloudPatch}).route(s);
  assert.equal(detour.status,'ok');assert.ok(detour.metrics.copernicusUnknownLength<.01);
});

test('historical glacier outlines retain satellite water penalties and barriers while current SCL snow remains excluded',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),glaciers=polygons([rectangle(190,-620,700,-190)]),copernicus=satellite(()=>[255,0,6,255]);
  const base={weights:plain,useTrails:false,useCopernicusWater:true,copernicus};
  const lake=createTerrainRouter(s.grid,s.buffer,base).scorePolyline({points:[s.start,s.end]});
  near(lake.metrics.breakdown.copernicusWater,lake.metrics.length*100);
  const ice=createTerrainRouter(s.grid,s.buffer,{...base,glaciers,useGlaciers:true}).route(s);
  assert.equal(ice.status,'ok');near(ice.metrics.breakdown.copernicusWater,ice.metrics.length*100);near(ice.metrics.breakdown.glaciers,ice.metrics.length);
  const noGlacierCost=createTerrainRouter(s.grid,s.buffer,{...base,glaciers,useGlaciers:false}).route(s);
  near(noGlacierCost.metrics.breakdown.copernicusWater,noGlacierCost.metrics.length*100);near(noGlacierCost.metrics.breakdown.glaciers,0);
  const exposedLake=satellite(x=>x>439&&x<461?[255,0,6,255]:[0,0,5,255]);
  for(const useGlaciers of [false,true])assert.equal(createTerrainRouter(s.grid,s.buffer,{...base,copernicus:exposedLake,glaciers,useGlaciers,weights:{...plain,copernicusWater:100},satelliteWaterBufferMeters:20}).route(s).status,'no-route','100% water remains a barrier inside old glacier outlines');
  const mappedLake=polygons([rectangle(439,-620,441,-190)]);
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...base,glaciers,useGlaciers:true,water:mappedLake}).route(s).status,'no-route');
  const snow=createTerrainRouter(s.grid,s.buffer,{...base,copernicus:satellite(()=>[255,255,11,255]),useCopernicusVegetation:true}).scorePolyline({points:[s.start,s.end]});
  assert.equal(snow.assumptions.environment.copernicus.available,true);near(snow.metrics.copernicusSnowLength,snow.metrics.length);
  near(snow.metrics.copernicusCoveragePercent,100);near(snow.metrics.copernicusUnknownLength,0);
  for(const key of ['copernicusWater','copernicusVegetation','copernicusUnknown'])near(snow.metrics.breakdown[key],0);
  // Masks apply per crossed pixel interval, not by a whole-edge midpoint.
  const partial=polygons([rectangle(225,-420,445,-390)]);
  const mixed=createTerrainRouter(s.grid,s.buffer,{...base,glaciers:partial}).scorePolyline({points:[s.start,s.end]});
  near(mixed.metrics.breakdown.copernicusWater,mixed.metrics.length*100,.001);
});

test('trail and heat discounts remove vegetation but preserve water and ice costs and hard constraints',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),glaciers=polygons([rectangle(190,-620,700,-190)]),copernicus=satellite(()=>[255,255,6,255]);
  const trails={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[s.start,s.end]}}]};
  const options={weights:plain,glaciers,copernicus,useGlaciers:true,useCopernicusWater:true,useCopernicusVegetation:true};
  const route=createTerrainRouter(s.grid,s.buffer,{...options,trails}).route(s);assert.equal(route.status,'ok');
  near(route.metrics.breakdown.distance,route.metrics.length*.2);
  near(route.metrics.breakdown.glaciers,route.metrics.length);near(route.metrics.breakdown.copernicusWater,route.metrics.length*100);near(route.metrics.breakdown.copernicusVegetation,0);
  const heatmap={z:15,minX:16384,minY:16384,columns:1,rows:1,tileSize:512,data:new Uint8Array(512**2).fill(255)};
  const hot=createTerrainRouter(s.grid,s.buffer,{...options,useTrails:false,useHeatmap:true,heatmap}).scorePolyline({points:[s.start,s.end]});
  near(hot.metrics.breakdown.distance,hot.metrics.length*.35);near(hot.metrics.breakdown.glaciers,hot.metrics.length);
  near(hot.metrics.breakdown.copernicusVegetation,0);
  const hotLake=createTerrainRouter(s.grid,s.buffer,{...options,glaciers:undefined,useTrails:false,useHeatmap:true,heatmap}).scorePolyline({points:[s.start,s.end]});
  near(hotLake.metrics.breakdown.copernicusWater,hotLake.metrics.length*100);
  const strip=polygons([rectangle(439,-620,441,-190)]);
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...options,trails,water:strip}).route(s).status,'ok');
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...options,trails,water:strip,useTrails:false,useHeatmap:true,heatmap}).route(s).status,'no-route');
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...options,trails,weights:{...plain,copernicusWater:100}}).route(s).status,'blocked-water');
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...options,trails,water:strip,useWater:false}).route(s).status,'ok');
  const missing=scene(x=>x===48?-9999:100);
  assert.notEqual(createTerrainRouter(missing.grid,missing.buffer,{...options,useWater:false}).route(missing).status,'ok');
});

test('environment settings and saved profiles round-trip with legacy inputs defaulting off',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs'),profiles=await import('../tools/route-review/routing-profiles.mjs');
  const defaults=routingSettings();assert.equal(defaults.useWater,true);assert.equal(defaults.useGlaciers,false);assert.equal(defaults.useCopernicusWater,false);assert.equal(defaults.useCopernicusVegetation,false);
  const legacy=structuredClone(defaults);for(const key of ['glaciers','copernicusWater','copernicusVegetation'])delete legacy.weights[key];
  for(const key of ['useWater','useGlaciers','useCopernicusWater','useCopernicusVegetation'])delete legacy[key];
  assert.deepEqual(routingSettings(legacy),defaults);
  const settings=routingSettings({...defaults,useWater:false,useGlaciers:true,useCopernicusWater:true,useCopernicusVegetation:true,weights:{...defaults.weights,copernicusWater:150}});
  const saved=profiles.saveRoutingProfile([],{id:'environment',name:'Environment',settings});
  assert.deepEqual(profiles.readRoutingProfileExport(JSON.parse(JSON.stringify(profiles.routingProfileExport(saved))))[0].settings,settings);
  assert.throws(()=>routingSettings({...defaults,useGlaciers:'yes'}),/consideration/);
  assert.throws(()=>routingSettings({...defaults,weights:{...defaults.weights,copernicusWater:201}}),/between/);
});

test('ordered route legs merge environmental costs and coverage without averaging percentages',async()=>{
  const {createTerrainRouter,mergeRouteLegResults}=await engine,s=scene(),copernicus=satellite(x=>x<450?[0,255,4,255]:[0,0,0,0]);
  const options={weights:plain,useCopernicusVegetation:true,copernicus},middle=ll(445,-402.5),request={start:s.start,end:s.end,waypoints:[middle]};
  const serial=createTerrainRouter(s.grid,s.buffer,options).route(request);
  const legs=[[s.start,middle],[middle,s.end]].map(([start,end])=>createTerrainRouter(s.grid,s.buffer,options).route({start,end}));
  const merged=mergeRouteLegResults(request,legs);assert.equal(merged.status,'ok');
  for(const key of ['cost','glacierLength','copernicusKnownLength','copernicusUnknownLength','copernicusSnowLength','copernicusCoveragePercent'])near(merged.metrics[key],serial.metrics[key]);
  near(merged.metrics.copernicusCoveragePercent,100*merged.metrics.copernicusKnownLength/(merged.metrics.copernicusKnownLength+merged.metrics.copernicusUnknownLength));
});

const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
test('worker queues pass active environmental inputs and invalidate cached routes when pixels or glacier masks change',async t=>{
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs'),{createRecordedScoreQueue}=await import('../tools/route-review/recorded-score.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  for(const kind of ['route','score']) {
    const s=scene(),workers=[],makeWorker=()=>{const w={messages:[],postMessage(m){this.messages.push(m);},terminate(){this.terminated=true;}};workers.push(w);return w;};
    const queue=kind==='route'?createAttemptQueue({makeWorker,onUpdate(){},delay:0,sharedMemory:false}):createRecordedScoreQueue({makeWorker,delay:0});t.after(()=>queue.reset());
    const settings=routingSettings({...routingSettings(),useTrails:false,useCopernicusWater:true,useVegetation:true});
    const value={...s,caseId:'c',dataKey:'same',settings,vegetation:polygons([rectangle(300,-460,400,-340)]),glaciers:polygons([rectangle(300,-460,400,-340)]),copernicus:satellite(),recording:{points:[s.start,s.end]},
      sections:[kind==='route'?{id:'s',start:s.start,end:s.end}:{id:'s',start:0,end:1}]};
    queue.update(value);await tick();assert.equal(workers.length,1);assert.equal(workers[0].messages[0].glaciers,value.glaciers,'water deconfliction receives masks even with glacier cost off');
    assert.equal(workers[0].messages[0].copernicus,value.copernicus);
    value.copernicus.tiles[0].pixels=new Uint8Array(value.copernicus.tiles[0].pixels);queue.update(value);await tick();
    assert.ok(workers[0].terminated);assert.equal(workers.length,2,'pixel identity invalidates stale scores');
    value.glaciers=polygons([rectangle(310,-460,410,-340)]);queue.update(value);await tick();assert.equal(workers.length,3);
    value.vegetation=polygons([rectangle(310,-460,410,-340)]);queue.update(value);await tick();assert.equal(workers.length,4);assert.equal(workers.at(-1).messages[0].vegetation,value.vegetation);
    value.settings={...settings,useCopernicusWater:false,useVegetation:false};queue.update(value);await tick();
    assert.equal(workers.at(-1).messages[0].glaciers,null);assert.equal(workers.at(-1).messages[0].copernicus,null);assert.equal(workers.at(-1).messages[0].vegetation,null);
    queue.reset();
  }
});

test('real search and scoring workers receive environmental inputs and reproduce model costs',async t=>{
  const {Worker}=require('node:worker_threads'),{pathToFileURL}=require('node:url'),path=require('node:path');
  const s=scene(),copernicus=satellite(x=>x<450?[255,0,6,255]:[0,0,11,255]),glaciers=polygons([rectangle(300,-460,400,-340)]),vegetation=polygons([rectangle(190,-620,700,-190)]);
  const {createTerrainRouter}=await engine,settings={weights:plain,useTrails:false,useCopernicusWater:true,useGlaciers:true,useVegetation:true,useCopernicusSnow:true};
  for(const [file,type] of [['routing-worker.mjs','route'],['recorded-score-worker.mjs','score']]) {
    const url=pathToFileURL(path.resolve(__dirname,'../tools/route-review',file)).href;
    const worker=new Worker(`const {parentPort}=require('node:worker_threads');global.self={postMessage:data=>parentPort.postMessage(data)};import(${JSON.stringify(url)}).then(()=>parentPort.on('message',data=>self.onmessage({data})));`,{eval:true,execArgv:[]});
    t.after(()=>worker.terminate());
    const wait=expected=>new Promise((resolve,reject)=>{const handler=data=>{if(data.type==='error'){worker.off('message',handler);reject(Error(data.message));}else if(data.type===expected){worker.off('message',handler);resolve(data);}};worker.on('message',handler);worker.once('error',reject);});
    let reply=wait('ready');worker.postMessage({type:'init',grid:s.grid,buffer:s.buffer,settings,glaciers,vegetation,copernicus,recording:{points:[s.start,s.end]}});await reply;
    reply=wait('result');worker.postMessage({type,requestId:'r',start:s.start,end:s.end,section:{start:0,end:1}});
    const actual=await reply;assert.equal(actual.status,'ok',actual.message);
    const router=createTerrainRouter(s.grid,s.buffer,{...settings,glaciers,vegetation,copernicus}),expected=type==='route'?router.route(s):router.scorePolyline({points:[s.start,s.end]});
    for(const key of ['cost','glacierLength','vegetationLength','copernicusSnowLength','copernicusKnownLength','copernicusUnknownLength','copernicusCoveragePercent'])near(actual.metrics[key],expected.metrics[key]);
    assert.ok(actual.metrics.breakdown.copernicusWater>0);assert.ok(actual.metrics.breakdown.vegetation>0);assert.ok(actual.metrics.breakdown.copernicusSnow>0);assert.equal(actual.assumptions.environment.copernicus.provenance.from,'2026-01-01');
    await worker.terminate();
  }
});

test('mapped-water margins are ground metres, include shorelines and holes, and protect edges and anchors',async()=>{
  const {createWaterBarrier}=await import('../tools/route-review/water.mjs');
  const collection=polygons([rectangle(20,-60,80,-20),rectangle(30,-50,70,-30)]),raw=createWaterBarrier(collection),buffered=createWaterBarrier(collection,{bufferMeters:5});
  assert.equal(raw.pointBlocked(ll(18,-40)),false);assert.equal(buffered.pointBlocked(ll(18,-40)),true);
  assert.equal(buffered.pointBlocked(ll(14,-40)),false);assert.equal(buffered.pointBlocked(ll(33,-40)),true,'island shore margin');
  assert.equal(buffered.pointBlocked(ll(40,-40)),false,'island interior remains land');
  assert.equal(buffered.segmentBlocked(ll(0,-16),ll(100,-16)),true,'parallel segment clips only the margin');
  assert.equal(buffered.segmentBlocked(ll(0,-14),ll(100,-14)),false);
  assert.deepEqual(buffered.sampleProjected([18,-40]),{water:false,margin:true,blocked:true});
  assert.deepEqual(buffered.sampleProjected([25,-40]),{water:true,margin:false,blocked:true});
  for(const latitude of [0,52,60]) {
    const y=R*Math.asinh(Math.tan(latitude*Math.PI/180)),scale=Math.cos(latitude*Math.PI/180),shape=polygons([rectangle(0,y-50,100/scale,y+50)]),barrier=createWaterBarrier(shape,{bufferMeters:20});
    assert.equal(barrier.pointBlocked(ll(119/scale,y)),true,`19 ground m at ${latitude}°`);
    assert.equal(barrier.pointBlocked(ll(121/scale,y)),false,`21 ground m at ${latitude}°`);
  }
  const {createTerrainRouter}=await engine,s=scene(),water=polygons([rectangle(390,-460,510,-340)]),options={weights:plain,water,useTrails:false,smoothing:true};
  const baseline=createTerrainRouter(s.grid,s.buffer,options).route(s),router=createTerrainRouter(s.grid,s.buffer,{...options,waterBufferMeters:25}),route=router.route(s);
  assert.equal(route.status,'ok');assert.ok(route.metrics.length>baseline.metrics.length+10);
  const guard=createWaterBarrier(water,{bufferMeters:25});
  for(let i=1;i<route.points.length;i++)assert.equal(guard.segmentBlocked(route.points[i-1],route.points[i]),false,'smoothing stays outside margin');
  near(router.scorePolyline({points:route.points}).metrics.cost,route.metrics.cost);
  const escaped=router.route({start:ll(375,-402.5),end:s.end});assert.equal(escaped.status,'ok');assert.equal(escaped.anchorEscapes[0].reason,'water');
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...options,waterBufferMeters:25,useWater:false}).route({start:ll(375,-402.5),end:s.end}).status,'ok');
  assert.deepEqual(createTerrainRouter(s.grid,s.buffer,{...options,waterBufferMeters:0}).route(s).points,baseline.points);
});

test('satellite margins cross tile edges with Euclidean distance while preserving snow, cloud and glacier classes',async()=>{
  const {createCopernicusSampler}=await environment;
  const left=satellite((_x,_y,x,y)=>x===255&&y===10?[255,0,6,255]:[0,0,5,255]).tiles[0];
  const right=satellite((_x,_y,x,y)=>x===1&&y===10?[255,255,11,255]:x===2&&y===10?[0,0,0,0]:[0,0,5,255]).tiles[0];right.x++;
  const input={tiles:[left,right]},at=(x,y)=>[(x+.5)*PIXEL,-(y+.5)*PIXEL];
  const sampler=createCopernicusSampler(input,{waterBufferMeters:3.1*PIXEL});
  assert.equal(sampler.sampleProjected(at(256,10)).water,1);
  assert.equal(sampler.sampleProjected(at(256,10)).waterMargin,1);
  assert.equal(sampler.sampleProjected(at(257,10)).water,0);assert.equal(sampler.sampleProjected(at(257,10)).snow,true);
  assert.equal(sampler.sampleProjected(at(258,10)).water,1);assert.equal(sampler.sampleProjected(at(258,10)).unknown,true,'nearby water does not fabricate clear imagery');
  assert.equal(sampler.sampleProjected(at(259,10)).water,0,'outside requested margin');
  const diagonal=createCopernicusSampler(input,{waterBufferMeters:1.1*PIXEL});
  assert.equal(diagonal.sampleProjected(at(256,11)).water,0,'not a square dilation');
  const short=createCopernicusSampler(input,{waterBufferMeters:1.5*PIXEL});assert.equal(short.sampleProjected(at(256,11)).water,1);
  const sourceExcluded=createCopernicusSampler(input,{waterBufferMeters:3.1*PIXEL,excludeWaterPoint:p=>p[0]<256*PIXEL});
  assert.equal(sourceExcluded.sampleProjected(at(256,10)).water,0,'masked glacier pixels cannot seed water margins');
  const targetExcluded=createCopernicusSampler(input,{waterBufferMeters:3.1*PIXEL,excludeWaterPoint:p=>p[0]>256*PIXEL});
  assert.equal(targetExcluded.sampleProjected(at(256,10)).water,0,'glacier targets stay exempt');
  assert.equal(targetExcluded.segment(at(256,10),at(256,10)).water,0);
  assert.equal(sampler.segment(at(258,10),at(258,10)).water,1);
  assert.equal(sampler.segment(at(258,10),at(258,10)).unknown,1);
});

test('satellite margins preserve indication strength, latitude scale and soft route penalties',async()=>{
  const {createCopernicusSampler}=await environment;
  for(const latitude of [0,60]) {
    const y=Math.floor((1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*8192),tile=satellite((_x,_y,x,row)=>x===128&&row===128?[166,0,5,255]:[0,0,5,255]).tiles[0];tile.y=y;
    const sampler=createCopernicusSampler({tiles:[tile]},{waterBufferMeters:20}),p=[130.5*PIXEL,WORLD/2-(y*256+128.5)*PIXEL],sample=sampler.sampleProjected(p);
    if(latitude===0)assert.equal(sample.water,0);else near(sample.water,(166*2/255-1-.1)/.4,1e-7);
  }
  const {createTerrainRouter}=await engine,s=scene(),copernicus=satellite((x,y)=>x>390&&x<510&&y>-460&&y<-340?[255,0,6,255]:[0,0,5,255]),base={weights:plain,copernicus,useCopernicusWater:true,useTrails:false,smoothing:true};
  const unbuffered=createTerrainRouter(s.grid,s.buffer,base).route(s),router=createTerrainRouter(s.grid,s.buffer,{...base,satelliteWaterBufferMeters:40}),route=router.route(s);
  assert.equal(route.status,'ok');assert.ok(route.metrics.length>unbuffered.metrics.length+15);
  assert.ok(route.metrics.breakdown.copernicusWater<.01);near(router.scorePolyline({points:route.points}).metrics.cost,route.metrics.cost);
  assert.equal(router.scorePolyline({points:[s.start,s.end]}).feasible,true,'satellite margins remain soft below 100%' );
  const zero=createTerrainRouter(s.grid,s.buffer,{...base,satelliteWaterBufferMeters:40,weights:{...plain,copernicusWater:0}}).route(s);
  const baseline=createTerrainRouter(s.grid,s.buffer,{weights:plain,useTrails:false,smoothing:true}).route(s);
  assert.deepEqual(zero.points,baseline.points,'zero weight disables expanded cost as well');
});

test('water-margin settings default to zero, round trip, and reject unsupported values',async()=>{
  const {routingSettings,WATER_BUFFER_METERS}=await import('../tools/route-review/routing-config.mjs');
  const defaults=routingSettings();assert.equal(defaults.waterBufferMeters,0);assert.equal(defaults.satelliteWaterBufferMeters,0);
  const legacy={...defaults};delete legacy.waterBufferMeters;delete legacy.satelliteWaterBufferMeters;
  assert.equal(routingSettings(legacy).waterBufferMeters,0);assert.equal(routingSettings(legacy).satelliteWaterBufferMeters,0);
  const configured={...defaults,waterBufferMeters:25,satelliteWaterBufferMeters:75};assert.deepEqual(routingSettings(JSON.parse(JSON.stringify(configured))),configured);
  assert.deepEqual(WATER_BUFFER_METERS,{min:0,max:200,step:5,value:0});
  for(const key of ['waterBufferMeters','satelliteWaterBufferMeters'])for(const value of [-1,201,NaN,null,'10'])assert.throws(()=>routingSettings({...defaults,[key]:value}),/Water margins/);
});

test('satellite-margin allocation is bounded and included in the routing memory estimate',async()=>{
  const {createCopernicusSampler,copernicusInputBytes}=await environment,input=satellite();
  const raw=copernicusInputBytes(input),buffered=copernicusInputBytes(input,{waterBufferMeters:200});
  assert.equal(raw,256*256*4);assert.ok(buffered>3*raw);assert.ok(buffered<4*1024*1024);
  const extreme=structuredClone(input);extreme.tiles[0].z=16;extreme.tiles[0].y=0;
  assert.throws(()=>createCopernicusSampler(extreme,{waterBufferMeters:200}),/bounded imagery-grid budget/);
  const sampler=createCopernicusSampler(input);near(sampler.groundPixelSizeMeters([0,0]),PIXEL);
  near(sampler.groundPixelSizeMeters([0,R*Math.asinh(Math.tan(Math.PI/3))]),PIXEL*.5);
});

test('mapped vegetation uses polygon coverage, detours softly, and refuses missing enabled data',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),vegetation=polygons([rectangle(390,-460,510,-340)]);vegetation.provenance={provider:'canada',layers:['Wooded areas'],completeQuery:true};
  const options={weights:plain,useTrails:false,smoothing:true},baseline=createTerrainRouter(s.grid,s.buffer,options).route(s),router=createTerrainRouter(s.grid,s.buffer,{...options,useVegetation:true,vegetation}),route=router.route(s);
  assert.equal(route.status,'ok',route.message);assert.ok(route.metrics.length>baseline.metrics.length+15);assert.ok(route.metrics.vegetationLength<1);
  const crossing=router.scorePolyline({points:[s.start,s.end]});assert.equal(crossing.feasible,true);assert.ok(crossing.metrics.vegetationLength>119);near(crossing.metrics.breakdown.vegetation,crossing.metrics.vegetationLength);
  assert.deepEqual(crossing.assumptions.environment.vegetation.provenance,vegetation.provenance);near(router.scorePolyline({points:route.points}).metrics.cost,route.metrics.cost);
  const zero=createTerrainRouter(s.grid,s.buffer,{...options,useVegetation:true,vegetation,weights:{...plain,vegetation:0}}).route(s);assert.deepEqual(zero.points,baseline.points);
  assert.throws(()=>createTerrainRouter(s.grid,s.buffer,{useVegetation:true}),/Mapped vegetation data has not loaded/);
  assert.throws(()=>createTerrainRouter(s.grid,s.buffer,{useVegetation:true,vegetation:{}}),/Invalid mapped vegetation/);
  assert.equal(createTerrainRouter(s.grid,s.buffer,{useVegetation:true,vegetation:polygons()}).route(s).status,'ok','verified empty coverage is allowed');
});

test('satellite snow is a soft ice cost; overlap with mapped glaciers is charged once',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),copernicus=satellite((x,y)=>x>390&&x<510&&y>-460&&y<-340?[0,0,11,255]:[0,0,5,255]),options={weights:plain,useTrails:false,smoothing:true,copernicus};
  const baseline=createTerrainRouter(s.grid,s.buffer,options).route(s),router=createTerrainRouter(s.grid,s.buffer,{...options,useCopernicusSnow:true}),route=router.route(s);
  assert.equal(route.status,'ok');assert.ok(route.metrics.length>baseline.metrics.length+15);assert.ok(route.metrics.copernicusSnowLength<.01);
  const crossing=router.scorePolyline({points:[s.start,s.end]});assert.equal(crossing.feasible,true);assert.ok(crossing.metrics.copernicusSnowLength>100);near(crossing.metrics.breakdown.copernicusSnow,crossing.metrics.copernicusSnowLength);
  near(crossing.metrics.breakdown.copernicusWater,0);near(crossing.metrics.breakdown.copernicusVegetation,0);near(crossing.metrics.breakdown.copernicusUnknown,0);
  const zero=createTerrainRouter(s.grid,s.buffer,{...options,useCopernicusSnow:true,weights:{...plain,copernicusSnow:0}}).route(s);assert.deepEqual(zero.points,baseline.points);
  const allSnow=satellite(()=>[255,255,11,255]),glaciers=polygons([rectangle(190,-620,700,-190)]),vegetation=polygons([rectangle(190,-620,700,-190)]),trails={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[s.start,s.end]}}]};
  const mixed=createTerrainRouter(s.grid,s.buffer,{weights:plain,glaciers,vegetation,copernicus:allSnow,trails,useTrails:true,useGlaciers:true,useVegetation:true,useCopernicusSnow:true,useCopernicusWater:true,useCopernicusVegetation:true}).route(s);
  assert.equal(mixed.status,'ok');near(mixed.metrics.breakdown.glaciers,mixed.metrics.length);near(mixed.metrics.breakdown.copernicusSnow,0);near(mixed.metrics.breakdown.vegetation,0);
  near(mixed.metrics.breakdown.copernicusWater,0);near(mixed.metrics.breakdown.copernicusVegetation,0);near(mixed.metrics.breakdown.copernicusUnknown,0);
  const unknown=createTerrainRouter(s.grid,s.buffer,{weights:plain,copernicus:satellite(()=>[0,0,0,0]),useCopernicusSnow:true}).scorePolyline({points:[s.start,s.end]});
  near(unknown.metrics.copernicusSnowLength,0);near(unknown.metrics.breakdown.copernicusSnow,0);near(unknown.metrics.breakdown.copernicusUnknown,unknown.metrics.length*.5);
});

test('new vegetation and snow settings migrate, round trip and activate only their inputs',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs'),{routingPreferenceData}=await import('../tools/route-review/routing-mode.mjs'),defaults=routingSettings();
  assert.equal(defaults.useVegetation,false);assert.equal(defaults.useCopernicusSnow,false);assert.equal(defaults.weights.vegetation,1);assert.equal(defaults.weights.copernicusSnow,1);
  const legacy=structuredClone(defaults);delete legacy.useVegetation;delete legacy.useCopernicusSnow;delete legacy.weights.vegetation;delete legacy.weights.copernicusSnow;
  assert.deepEqual(routingSettings(legacy),defaults);
  const settings={...defaults,useVegetation:true,useCopernicusSnow:true,weights:{...defaults.weights,vegetation:2.5,copernicusSnow:3}};
  assert.deepEqual(routingSettings(JSON.parse(JSON.stringify(settings))),settings);
  const data={vegetation:polygons(),copernicus:satellite()},active=routingPreferenceData(data,settings),disabled=routingPreferenceData(data,defaults);
  assert.equal(active.vegetation,data.vegetation);assert.equal(active.copernicus,data.copernicus);assert.equal(disabled.vegetation,null);assert.equal(disabled.copernicus,null);
  for(const flag of ['useVegetation','useCopernicusSnow'])assert.throws(()=>routingSettings({...defaults,[flag]:1}),/consideration/);
});

test('mapped and satellite water use the same soft curve, with absolute barriers at 100%',async()=>{
  const {createTerrainRouter}=await engine,s=scene();
  for(const source of ['mapped','satellite']) {
    const inputs=source==='mapped'?{water:polygons([rectangle(430,-620,470,-190)]),useWater:true}:{copernicus:satellite(x=>x>430&&x<470?[255,0,6,255]:[0,0,5,255]),useCopernicusWater:true};
    const key=source==='mapped'?'water':'copernicusWater';
    const router=p=>createTerrainRouter(s.grid,s.buffer,{...inputs,useTrails:false,weights:{...plain,[key]:p}});
    const middle=router(50).scorePolyline({points:[s.start,s.end]}),strong=router(99).scorePolyline({points:[s.start,s.end]});
    assert.equal(middle.feasible,true);assert.ok(middle.metrics.breakdown[key]>30);
    near(strong.metrics.breakdown[key],middle.metrics.breakdown[key]*99);
    assert.equal(router(0).scorePolyline({points:[s.start,s.end]}).metrics.breakdown[key],0);
    assert.equal(router(99).route(s).status,'ok');
    const hard=router(100),score=hard.scorePolyline({points:[s.start,s.end]});
    assert.equal(score.feasible,false,source+' hard water is infeasible when scoring an existing crossing');
    assert.equal(hard.route(s).status,'no-route',source+' cannot cross a full-height water strip');
  }
});

test('mapped trails, included roads and Backroad lines do not override satellite water',async()=>{
  const {createTerrainRouter}=await engine,s=scene();
  const water=polygons([rectangle(430,-620,470,-190)]),copernicus=satellite(x=>x>430&&x<470?[255,0,6,255]:[0,0,5,255]);
  for(const properties of [{kind:'trail'},{kind:'road'},{kind:'road',source:'backroadstatus'}]) {
    const trails={type:'FeatureCollection',features:[{type:'Feature',properties,geometry:{type:'LineString',coordinates:[s.start,s.end]}}]};
    const options={water,intermittentWater:water,copernicus,useCopernicusWater:true,trails,includeRoads:true};
    const score=weight=>createTerrainRouter(s.grid,s.buffer,{...options,weights:{...plain,copernicusWater:weight}}).scorePolyline({points:[s.start,s.end]});
    assert.equal(score(100).feasible,false);
    const soft=score(50);assert.equal(soft.feasible,true);assert.ok(soft.metrics.breakdown.copernicusWater>0);
    assert.equal(soft.metrics.breakdown.water,0);assert.equal(soft.metrics.breakdown.intermittentWater,0);
  }
});

test('hard satellite water checks thin pixels during search and smoothing, with marked local anchor exits',async()=>{
  const {createTerrainRouter}=await engine,s=scene();
  const copernicus=satellite((x,y)=>x>390&&x<510&&y>-460&&y<-340?[255,0,6,255]:[0,0,5,255]);
  const options={weights:{...plain,copernicusWater:100},useTrails:false,useCopernicusWater:true,copernicus,smoothing:true,satelliteWaterBufferMeters:20};
  const router=createTerrainRouter(s.grid,s.buffer,options),route=router.route(s);
  assert.equal(route.status,'ok',route.message);assert.equal(router.scorePolyline({points:route.points}).feasible,true);
  near(router.scorePolyline({points:route.points}).metrics.cost,route.metrics.cost);
  const start=ll(450,-402.5),escape=router.route({start,end:s.end});
  assert.equal(escape.status,'ok',escape.message);assert.deepEqual(escape.points[0],start);
  assert.equal(escape.anchorEscapes.length,1);assert.equal(escape.anchorEscapes[0].reason,'water');
  assert.ok(escape.anchorEscapes[0].length>50&&escape.anchorEscapes[0].length<110);
  const ice=polygons([rectangle(190,-620,700,-190)]);
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...options,copernicus:satellite(()=>[255,0,6,255]),glaciers:ice}).route(s).status,'blocked-water','old mapped ice does not suppress detected satellite water');
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...options,copernicus:satellite(()=>[255,255,11,255])}).route(s).status,'ok','SCL snow/ice is not hard water');
});

test('mapped and satellite ice keep independent weights; overlap pays only the higher cost',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),glaciers=polygons([rectangle(225,-620,445,-190)]),copernicus=satellite(()=>[0,0,11,255]);
  const score=(mapped,satellite,flags={})=>createTerrainRouter(s.grid,s.buffer,{weights:{...plain,glaciers:mapped,copernicusSnow:satellite},useTrails:false,useGlaciers:true,useCopernicusSnow:true,glaciers,copernicus,...flags}).scorePolyline({points:[s.start,s.end]});
  const higherSatellite=score(2,4),higherMapped=score(4,2),equal=score(3,3);
  const iceCost=result=>result.metrics.breakdown.glaciers+result.metrics.breakdown.copernicusSnow;
  near(iceCost(higherSatellite),higherSatellite.metrics.length*4);
  near(higherSatellite.metrics.breakdown.glaciers,0);
  near(iceCost(higherMapped),higherMapped.metrics.glacierLength*4+(higherMapped.metrics.length-higherMapped.metrics.glacierLength)*2);
  near(iceCost(equal),equal.metrics.length*3);
  const satelliteOnly=score(4,2,{useGlaciers:false}),mappedOnly=score(2,4,{useCopernicusSnow:false});
  near(iceCost(satelliteOnly),satelliteOnly.metrics.length*2);near(iceCost(mappedOnly),mappedOnly.metrics.glacierLength*2);
  const clear=score(2,4,{copernicus:satellite(()=>[0,0,5,255])});near(iceCost(clear),clear.metrics.glacierLength*2);
  const zero=score(0,0);near(iceCost(zero),0);
});

test('mapped mangroves use tidal hard and soft costs, not vegetation or Strava discounts',async()=>{
  const {createTerrainRouter}=await engine,s=scene();
  const intermittentWater=polygons([rectangle(430,-620,470,-190)]);
  intermittentWater.features[0].properties={kind:'intermittent-water',sourceLayer:'Mangrove'};
  const heatmap={z:15,minX:16384,minY:16384,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512).fill(255)};
  const score=(weight,options={})=>createTerrainRouter(s.grid,s.buffer,{weights:{...plain,vegetation:2,intermittentWater:weight},useVegetation:true,vegetation:polygons(),intermittentWater,...options}).scorePolyline({points:[s.start,s.end]});
  for(const options of [{},{useHeatmap:true,heatmap}]) {
    assert.equal(score(100,options).feasible,false);
    const soft=score(50,options);assert.equal(soft.feasible,true);near(soft.metrics.breakdown.intermittentWater,soft.metrics.intermittentWaterLength*100);near(soft.metrics.breakdown.vegetation,0);
  }
  const disabled=score(100,{useIntermittentWater:false});assert.equal(disabled.feasible,true);near(disabled.metrics.breakdown.intermittentWater,0);
});

test('bounded cloud and shadow estimates use true clear-land NDVI across tile seams, including SCL 5 but not water or previously filled pixels',async()=>{
  const {createCopernicusSampler,copernicusInputBytes}=await environment;
  const left=satellite((_x,_y,x,y)=>x===255&&y===128?[0,0,2,255]:x===254&&y===128?[0,255,5,255]:[0,160,4,255]);
  const right=satellite((_x,_y,x,y)=>x===0&&y===128?[0,0,9,255]:x===1&&y===128?[255,255,6,255]:[0,222,4,255]).tiles[0];
  right.x++;
  left.tiles.push(right);
  const sampler=createCopernicusSampler(left),at=(x,y)=>[(x+.5)*PIXEL,-(y+.5)*PIXEL];
  // Two complete outward rings: eight positions on each side. Include the
  // class-5 land observation; the only excluded position is class-6 water.
  const expected=((7*160+255+7*222)/15*2/255-1-.2)/.6;
  const fill=sampler.sampleProjected(at(255,128));
  near(fill.vegetation,expected);assert.equal(fill.vegetationEstimated,true);
  assert.equal(fill.unknown,true);assert.equal(fill.water,0);assert.equal(fill.snow,false);
  assert.equal(sampler.sampleProjected(at(256,128)).vegetationEstimated,true);
  near(sampler.sampleProjected(at(256,128)).vegetation,expected);
  assert.equal(sampler.sampleProjected(at(257,128)).vegetationEstimated,false);
  assert.equal(sampler.sampleProjected(at(257,128)).water,1);
  const a=at(255,128),b=[a[0]+.2*PIXEL,a[1]];
  near(sampler.segment(a,b,null,{unknownCost:(_factor,estimated)=>estimated?1:2}).unknownCost,1);
  assert.equal(createCopernicusSampler(left,{estimateVegetation:false}).sampleProjected(a).vegetationEstimated,false);
  assert.ok(copernicusInputBytes(left,{estimateVegetation:true})>copernicusInputBytes(left));
});
test('large cloud interiors, bare surroundings, no-data and snow are not estimated',async()=>{
  const {createCopernicusSampler}=await environment;
  const data=satellite((_x,_y,x,y)=>y===60&&x===60?[0,0,8,255]:y===60&&x===64?[0,0,2,0]:y===60&&x===65?[0,0,11,255]:Math.abs(x-128)<50&&Math.abs(y-128)<50?[0,0,9,255]:[0,100,5,255]);
  const sampler=createCopernicusSampler(data),at=(x,y)=>[(x+.5)*PIXEL,-(y+.5)*PIXEL];
  const fill=sampler.sampleProjected(at(60,60));assert.equal(fill.vegetationEstimated,false);assert.equal(fill.vegetation,0);
  for(const p of [[64,60],[65,60],[128,128]])assert.equal(sampler.sampleProjected(at(...p)).vegetationEstimated,false);
});
test('supported cloud components fill their interior across source tile seams',async()=>{
  const {createCopernicusSampler}=await environment;
  const masked=(gx,y)=>gx>=217&&gx<=296&&y>=72&&y<=128;
  const tileAt=offset=>satellite((_x,_y,x,y)=>masked(x+offset,y)?[0,0,9,255]:[0,190,4,255]).tiles[0];
  const left=tileAt(0),right=tileAt(256);right.x++;
  // Holes in the component are always left alone by the vegetation estimate.
  right.pixels.set([0,0,0,0],(99*256+3)*4);
  right.pixels.set([0,0,11,255],(100*256+3)*4);
  right.pixels.set([0,0,6,255],(101*256+3)*4);
  const { sampleProjected }=createCopernicusSampler({tiles:[left,right]}),sample=(x,y)=>sampleProjected([(x+.5)*PIXEL,-(y+.5)*PIXEL]);
  for(let y=72;y<=128;y++)for(let x=217;x<=296;x++){
    const excluded=x===259&&y>=99&&y<=101,value=sample(x,y);
    assert.equal(value.vegetationEstimated,!excluded,`${x},${y}`);
    if(!excluded){near(value.vegetation,(190*2/255-1-.2)/.6);assert.equal(value.unknown,true);}
  }
  assert.equal(sample(259,99).water,0);assert.equal(sample(259,100).snow,true);assert.equal(sample(259,101).water,1);
  assert.equal(sample(216,100).vegetationEstimated,false,'the adjacent clear observations are not replaced');
});

test('large or open-ended clouds and shadows stay fully unknown rather than showing estimate rings',async()=>{
  const {createCopernicusSampler}=await environment;
  const data=satellite((_x,_y,x,y)=>{
    if(x>=20&&x<=116&&y>=20&&y<=116)return [0,0,2,255]; // Too large despite clear ground on all sides.
    if(x>=251&&y>=150&&y<=155)return [0,0,9,255]; // Runs out of the downloaded tile.
    if(x>=160&&x<=179&&y>=160&&y<=169)return [0,0,9,255];
    if(x>=154&&x<=185&&y>=154&&y<=175)return [0,0,6,255]; // The sampled area has no clear land.
    return [0,185,4,255];
  });
  const {sampleProjected}=createCopernicusSampler(data);
  for(const [x,y] of [[80,80],[97,97],[115,115],[251,150],[255,152],[160,160],[170,165]]) {
    const value=sampleProjected([(x+.5)*PIXEL,-(y+.5)*PIXEL]);
    assert.equal(value.vegetationEstimated,false,`${x},${y}`);assert.equal(value.unknown,true);
  }
});

test('routing prices estimated vegetation instead of charging vegetation uncertainty on top',async()=>{
  const {createTerrainRouter}=await engine,s=scene();
  const weights={...plain,copernicusVegetation:3,copernicusSnow:2};
  const sceneWithCloud=satellite((_x,_y,x,y)=>x===19&&y===21?[0,0,2,255]:[0,255,4,255]);
  const score=options=>createTerrainRouter(s.grid,s.buffer,{weights,useTrails:false,useCopernicusVegetation:true,copernicus:sceneWithCloud,...options}).scorePolyline({points:[s.start,s.end]}).metrics;
  const result=score({});
  assert.ok(result.copernicusUnknownLength>0);
  near(result.breakdown.copernicusVegetation,result.length*3);
  near(result.breakdown.copernicusUnknown,0);
  near(score({useCopernicusSnow:true}).breakdown.copernicusUnknown,result.copernicusUnknownLength);
});

test('mean raw NDVI controls gap fill independently of the clear-land classification label',async()=>{
  const {createCopernicusSampler}=await environment;
  const at=(x,y)=>[(x+.5)*PIXEL,-(y+.5)*PIXEL];
  const data=satellite((_x,_y,x,y)=>y===100&&[60,120,180].includes(x)?[0,0,2,255]:[0,x<90?230:x<150?153:150,x<90?5:4,255]);
  const {sampleProjected,segment}=createCopernicusSampler(data);
  assert.equal(sampleProjected(at(60,100)).vegetationEstimated,true,'SCL 5 is not a veto');
  near(sampleProjected(at(60,100)).vegetation,1);
  for(const x of [120,180]){
    const a=at(x,100),v=sampleProjected(a);
    assert.equal(v.vegetationEstimated,false);
    assert.equal(v.unknown,true);
    assert.equal(v.vegetation,0);
    const edge=segment(a,[a[0]+.2*PIXEL,a[1]],null,{unknownCost:(_factor,e)=>e?0:2});
    assert.equal(edge.vegetation,0);
    assert.equal(edge.unknownCost,2);
  }
});

test('a shadow component uses one surrounding-area NDVI average, not its darker perimeter',async()=>{
  const {createCopernicusSampler}=await environment;
  const at=(x,y)=>[(x+.5)*PIXEL,-(y+.5)*PIXEL];
  const data=satellite((_x,_y,x,y)=>{
    const d=Math.max(0,110-x,x-119)+Math.max(0,110-y,y-119);
    return d===0?[0,0,2,255]:[0,d===1?145:d<=3?220:0,d%2===0?4:5,255];
  });
  // For this 100-pixel gap, whole outward rings contain 40, 44 and 48
  // positions. The third ring crosses the 100-donor-area target.
  const expected=((40*145+92*220)/132*2/255-1-.2)/.6;
  for(const points of [[[110,110],[115,115],[119,119]],[[119,119],[115,115],[110,110]]]){
    const sampler=createCopernicusSampler(data);
    for(const [x,y] of points) {
      const value=sampler.sampleProjected(at(x,y));
      assert.equal(value.vegetationEstimated,true);
      near(value.vegetation,expected);
    }
  }
});

test('long supported terrain shadows fill across tiles without relaxing broad or mixed cloud gaps',async()=>{
  const {createCopernicusSampler}=await environment;
  const at=(x,y)=>[(x+.5)*PIXEL,-(y+.5)*PIXEL];
  function raster(offset){return satellite((_x,_y,x,y)=>{
    const gx=x+offset;
    if(gx>=190&&gx<=329&&y>=52&&y<=85)return [0,0,2,255];
    if(gx>=190&&gx<=329&&y>=116&&y<=139)return [0,0,gx===255&&y===120?9:2,255];
    if(gx>=350&&gx<=479&&y>=30&&y<=135)return [0,0,2,255];
    return [0,215,4,255];
  }).tiles[0];}
  const west=raster(0),east=raster(256);east.x++;
  const sampler=createCopernicusSampler({tiles:[west,east]});
  for(const x of [190,255,256,329]){
    const v=sampler.sampleProjected(at(x,68));
    assert.equal(v.vegetationEstimated,true);
    near(v.vegetation,(215*2/255-1-.2)/.6);
    assert.equal(v.unknown,true);
  }
  for(const xy of [[250,125],[425,65]])assert.equal(sampler.sampleProjected(at(...xy)).vegetationEstimated,false);
});
