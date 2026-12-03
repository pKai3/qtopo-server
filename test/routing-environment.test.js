const {test}=require('node:test');
const assert=require('node:assert/strict');
const engine=import('../tools/route-review/routing.mjs');
const environment=import('../tools/route-review/environmental-costs.mjs');
const R=6378137,WORLD=2*Math.PI*R,PIXEL=WORLD/(2**13*256);
const ll=(x,y)=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const rectangle=(x1,y1,x2,y2)=>[[x1,y1],[x2,y1],[x2,y2],[x1,y2],[x1,y1]].map(p=>ll(...p));
const polygons=(...rings)=>({type:'FeatureCollection',features:rings.map(coordinates=>({type:'Feature',properties:{},geometry:{type:'Polygon',coordinates}}))});
const plain={distance:1,ascent:0,descent:0,crossSlope:0,gully:0,spur:0,steepGrade:0,leaveTrail:0,leaveHeatmap:0,heatmapCenter:0};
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

test('mapped glaciers suppress satellite water independently of glacier costs, snow is distinct, and mapped lakes stay hard',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),glaciers=polygons([rectangle(190,-620,700,-190)]),copernicus=satellite(()=>[255,0,6,255]);
  const base={weights:plain,useTrails:false,useCopernicusWater:true,copernicus};
  const lake=createTerrainRouter(s.grid,s.buffer,base).scorePolyline({points:[s.start,s.end]});
  near(lake.metrics.breakdown.copernicusWater,lake.metrics.length*100);
  const ice=createTerrainRouter(s.grid,s.buffer,{...base,glaciers,useGlaciers:true}).route(s);
  assert.equal(ice.status,'ok');near(ice.metrics.breakdown.copernicusWater,0);near(ice.metrics.breakdown.glaciers,ice.metrics.length);
  const noGlacierCost=createTerrainRouter(s.grid,s.buffer,{...base,glaciers,useGlaciers:false}).route(s);
  near(noGlacierCost.metrics.breakdown.copernicusWater,0);near(noGlacierCost.metrics.breakdown.glaciers,0);
  const mappedLake=polygons([rectangle(439,-620,441,-190)]);
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...base,glaciers,useGlaciers:true,water:mappedLake}).route(s).status,'no-route');
  const snow=createTerrainRouter(s.grid,s.buffer,{...base,copernicus:satellite(()=>[255,255,11,255]),useCopernicusVegetation:true}).scorePolyline({points:[s.start,s.end]});
  assert.equal(snow.assumptions.environment.copernicus.available,true);near(snow.metrics.copernicusSnowLength,snow.metrics.length);
  near(snow.metrics.copernicusCoveragePercent,100);near(snow.metrics.copernicusUnknownLength,0);
  for(const key of ['copernicusWater','copernicusVegetation','copernicusUnknown'])near(snow.metrics.breakdown[key],0);
  // Masks apply per crossed pixel interval, not by a whole-edge midpoint.
  const partial=polygons([rectangle(225,-420,445,-390)]);
  const mixed=createTerrainRouter(s.grid,s.buffer,{...base,glaciers:partial}).scorePolyline({points:[s.start,s.end]});
  near(mixed.metrics.breakdown.copernicusWater,mixed.metrics.length*50,.001);
});

test('trail and heat discounts do not discount environmental penalties or bypass mapped water/nodata',async()=>{
  const {createTerrainRouter}=await engine,s=scene(),glaciers=polygons([rectangle(190,-620,700,-190)]),copernicus=satellite(()=>[255,255,6,255]);
  const trails={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[s.start,s.end]}}]};
  const options={weights:plain,glaciers,copernicus,useGlaciers:true,useCopernicusWater:true,useCopernicusVegetation:true};
  const route=createTerrainRouter(s.grid,s.buffer,{...options,trails}).route(s);assert.equal(route.status,'ok');
  near(route.metrics.breakdown.distance,route.metrics.length*.2);
  near(route.metrics.breakdown.glaciers,route.metrics.length);near(route.metrics.breakdown.copernicusWater,0);near(route.metrics.breakdown.copernicusVegetation,route.metrics.length);
  const heatmap={z:15,minX:16384,minY:16384,columns:1,rows:1,tileSize:512,data:new Uint8Array(512**2).fill(255)};
  const hot=createTerrainRouter(s.grid,s.buffer,{...options,useTrails:false,useHeatmap:true,heatmap}).scorePolyline({points:[s.start,s.end]});
  near(hot.metrics.breakdown.distance,hot.metrics.length*.35);near(hot.metrics.breakdown.glaciers,hot.metrics.length);
  near(hot.metrics.breakdown.copernicusVegetation,hot.metrics.length);
  const hotLake=createTerrainRouter(s.grid,s.buffer,{...options,glaciers:undefined,useTrails:false,useHeatmap:true,heatmap}).scorePolyline({points:[s.start,s.end]});
  near(hotLake.metrics.breakdown.copernicusWater,hotLake.metrics.length*100);
  const strip=polygons([rectangle(439,-620,441,-190)]);
  assert.equal(createTerrainRouter(s.grid,s.buffer,{...options,trails,water:strip}).route(s).status,'no-route');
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
    const settings=routingSettings({...routingSettings(),useTrails:false,useCopernicusWater:true});
    const value={...s,caseId:'c',dataKey:'same',settings,glaciers:polygons([rectangle(300,-460,400,-340)]),copernicus:satellite(),recording:{points:[s.start,s.end]},
      sections:[kind==='route'?{id:'s',start:s.start,end:s.end}:{id:'s',start:0,end:1}]};
    queue.update(value);await tick();assert.equal(workers.length,1);assert.equal(workers[0].messages[0].glaciers,value.glaciers,'water deconfliction receives masks even with glacier cost off');
    assert.equal(workers[0].messages[0].copernicus,value.copernicus);
    value.copernicus.tiles[0].pixels=new Uint8Array(value.copernicus.tiles[0].pixels);queue.update(value);await tick();
    assert.ok(workers[0].terminated);assert.equal(workers.length,2,'pixel identity invalidates stale scores');
    value.glaciers=polygons([rectangle(310,-460,410,-340)]);queue.update(value);await tick();assert.equal(workers.length,3);
    value.settings={...settings,useCopernicusWater:false};queue.update(value);await tick();
    assert.equal(workers.at(-1).messages[0].glaciers,null);assert.equal(workers.at(-1).messages[0].copernicus,null);
    queue.reset();
  }
});

test('real search and scoring workers receive environmental inputs and reproduce model costs',async t=>{
  const {Worker}=require('node:worker_threads'),{pathToFileURL}=require('node:url'),path=require('node:path');
  const s=scene(),copernicus=satellite(()=>[255,0,6,255]),glaciers=polygons([rectangle(300,-460,400,-340)]);
  const {createTerrainRouter}=await engine,settings={weights:plain,useTrails:false,useCopernicusWater:true,useGlaciers:true};
  for(const [file,type] of [['routing-worker.mjs','route'],['recorded-score-worker.mjs','score']]) {
    const url=pathToFileURL(path.resolve(__dirname,'../tools/route-review',file)).href;
    const worker=new Worker(`const {parentPort}=require('node:worker_threads');global.self={postMessage:data=>parentPort.postMessage(data)};import(${JSON.stringify(url)}).then(()=>parentPort.on('message',data=>self.onmessage({data})));`,{eval:true,execArgv:[]});
    t.after(()=>worker.terminate());
    const wait=expected=>new Promise((resolve,reject)=>{const handler=data=>{if(data.type==='error'){worker.off('message',handler);reject(Error(data.message));}else if(data.type===expected){worker.off('message',handler);resolve(data);}};worker.on('message',handler);worker.once('error',reject);});
    let reply=wait('ready');worker.postMessage({type:'init',grid:s.grid,buffer:s.buffer,settings,glaciers,copernicus,recording:{points:[s.start,s.end]}});await reply;
    reply=wait('result');worker.postMessage({type,requestId:'r',start:s.start,end:s.end,section:{start:0,end:1}});
    const actual=await reply;assert.equal(actual.status,'ok',actual.message);
    const router=createTerrainRouter(s.grid,s.buffer,{...settings,glaciers,copernicus}),expected=type==='route'?router.route(s):router.scorePolyline({points:[s.start,s.end]});
    for(const key of ['cost','glacierLength','copernicusKnownLength','copernicusUnknownLength','copernicusCoveragePercent'])near(actual.metrics[key],expected.metrics[key]);
    assert.ok(actual.metrics.breakdown.copernicusWater>0);assert.equal(actual.assumptions.environment.copernicus.provenance.from,'2026-01-01');
    await worker.terminate();
  }
});
