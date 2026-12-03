const {test}=require('node:test');
const assert=require('node:assert/strict');

const source={type:'raster',tileSize:256,minzoom:6,maxzoom:16,tiles:['/satellite/copernicus/{z}/{x}/{y}.png?v=abc&layer=TRUE_COLOR&from=&to=&cloudCover=20&asOf=2026-12-03T02%3A30%3A00.000Z']};
function fixture() {
  const listeners=new Map(),tasks=new Map();let id=0;
  const map={centre:{lng:22.5,lat:0},loaded:true,moving:false,present:true,tiles:[{canonical:{z:6,x:36,y:32},overscaledZ:20}],
    getCenter(){return this.centre;},coveringTiles(options){this.options=options;return this.tiles;},isMoving(){return this.moving;},isSourceLoaded(){return this.loaded;},getSource(){return this.present?source:null;},
    on(name,fn){const set=listeners.get(name)||new Set();set.add(fn);listeners.set(name,set);},off(name,fn){listeners.get(name)?.delete(fn);},fire(name,event={}){for(const fn of listeners.get(name)||[])fn(event);}};
  return {map,listeners,tasks,schedule(fn,delay){const token=++id;tasks.set(token,{fn,delay});return token;},cancel(token){tasks.delete(token);},
    async run(delay=250){const entry=[...tasks].find(([,task])=>task.delay===delay);assert.ok(entry,'scheduled work exists');tasks.delete(entry[0]);return entry[1].fn();}};
}

test('centre lookup uses the rendered raster canonical tile and pixel while preserving its exact query',async()=>{
  const {satelliteCentreSample}=await import('../public/satellite-acquisition.mjs');
  const f=fixture();f.map.centre={lng:23.203125,lat:0};
  const sample=satelliteCentreSample(f.map,source),url=new URL(sample.url,'https://example.test');
  assert.deepEqual(f.map.options,{tileSize:256,minzoom:6,maxzoom:16,roundZoom:true});
  assert.deepEqual(sample.tile,{z:6,x:36,y:32});assert.deepEqual(sample.pixel,{i:32,j:0});
  assert.equal(url.pathname,'/satellite/copernicus/6/36/32.json');
  for(const [key,value]of new URL(source.tiles[0],'https://example.test').searchParams)assert.equal(url.searchParams.get(key),value);
  assert.equal(url.searchParams.get('i'),'32');assert.equal(url.searchParams.get('j'),'0');
  f.map.centre.lng+=360;assert.deepEqual(satelliteCentreSample(f.map,source).pixel,sample.pixel,'wrapped worlds sample the same source pixel');
  f.map.tiles=[{canonical:{z:5,x:18,y:16}},{canonical:{z:6,x:36,y:32},overscaledZ:22}];
  assert.equal(satelliteCentreSample(f.map,source).tile.z,6,'mixed detail uses the finest covering native tile, never overscaled zoom');
  f.map.tiles=[];assert.equal(satelliteCentreSample(f.map,source),null,'no metadata requested outside raster zoom coverage');
});

test('acquisition lookup uses the centre image while unrelated source tiles are still loading',async()=>{
  const {createSatelliteAcquisition}=await import('../public/satellite-acquisition.mjs');
  const f=fixture(),states=[],requests=[];f.map.loaded=false;
  const observer=createSatelliteAcquisition(f.map,{...f,onChange:value=>states.push(value),fetchInfo:async url=>{requests.push(url);return {status:'ready',scope:'pixel',dates:['2024-08-28']};}});
  observer.update(source);await f.run();assert.equal(requests.length,1,'a cached centre image does not wait for the entire source');
  assert.equal(f.listeners.has('mousemove'),false);
  for(let i=0;i<4;i++)f.map.fire('sourcedata',{sourceId:'satellite-imagery',sourceDataType:'content',coord:{canonical:{z:6,x:35,y:32}},isSourceLoaded:false});
  assert.equal(f.tasks.size,0,'unrelated tile arrivals do not postpone or repeat the lookup');
  for(let i=0;i<4;i++)f.map.fire('sourcedata',{sourceId:'satellite-imagery',sourceDataType:'content',coord:{canonical:{z:6,x:36,y:32}},isSourceLoaded:false});
  assert.equal(f.tasks.size,1);await f.run();assert.equal(requests.length,1);assert.equal(states.at(-1).state,'ready');assert.deepEqual(states.at(-1).dates,['2024-08-28']);
  f.map.fire('sourcedata',{sourceId:'satellite-imagery',isSourceLoaded:true});await f.run();assert.equal(requests.length,1,'unchanged source/pixel uses the result already shown');
  observer.update({...source});assert.equal(f.tasks.size,0,'opacity-only updates do not reload acquisition metadata');
  observer.dispose();assert.ok([...f.listeners.values()].every(set=>!set.size));
});

test('a pending centre tile retries independently and checks as soon as that tile loads',async()=>{
  const {createSatelliteAcquisition}=await import('../public/satellite-acquisition.mjs');
  const f=fixture(),states=[];f.map.loaded=false;let requests=0,ready=false;
  const observer=createSatelliteAcquisition(f.map,{...f,onChange:value=>states.push(value),fetchInfo:async()=>{
    requests++;return ready?{status:'ready',scope:'pixel',dates:['2024-08-28']}:{status:'unavailable',reason:'image-not-cached'};
  }});
  observer.update(source);await f.run();assert.equal(requests,1);assert.equal(states.at(-1).state,'loading');
  f.map.fire('sourcedata',{sourceId:'satellite-imagery',sourceDataType:'content',coord:{canonical:{z:6,x:35,y:32}},isSourceLoaded:false});
  assert.equal([...f.tasks.values()][0].delay,500,'unrelated tiles do not reset the centre retry timer');
  await f.run(500);assert.equal(requests,2);assert.equal(states.at(-1).state,'loading');
  ready=true;f.map.fire('sourcedata',{sourceId:'satellite-imagery',sourceDataType:'content',coord:{canonical:{z:6,x:36,y:32}},isSourceLoaded:false});
  assert.equal(f.tasks.size,1);await f.run();assert.equal(requests,3);assert.equal(states.at(-1).state,'ready');assert.equal(f.map.loaded,false);
  observer.dispose();
});

test('centre tile waiting has a finite retry budget and obsolete views cancel retries',async()=>{
  const {createSatelliteAcquisition}=await import('../public/satellite-acquisition.mjs');
  const f=fixture(),states=[];let requests=0;
  const observer=createSatelliteAcquisition(f.map,{...f,retryDelays:[500,1000],onChange:value=>states.push(value),fetchInfo:async()=>{
    requests++;return {status:'unavailable',reason:'image-not-cached'};
  }});
  observer.update(source);await f.run();await f.run(500);await f.run(1000);
  assert.equal(requests,3);assert.equal(states.at(-1).state,'unavailable');assert.equal(f.tasks.size,0);
  f.map.fire('moveend');await f.run();assert.equal(states.at(-1).state,'loading');assert.equal(f.tasks.size,1);
  f.map.fire('movestart');assert.equal(f.tasks.size,0,'a new view cancels the old centre-tile retry');
  observer.update(null);assert.equal(states.at(-1),null);observer.dispose();
});

test('camera and source changes cancel old lookups and late results cannot replace the new date or hidden state',async()=>{
  const {createSatelliteAcquisition}=await import('../public/satellite-acquisition.mjs');
  const f=fixture(),states=[],requests=[];
  const observer=createSatelliteAcquisition(f.map,{...f,onChange:value=>states.push(value),fetchInfo:(url,signal)=>new Promise(resolve=>requests.push({url,signal,resolve}))});
  observer.update(source);const first=f.run();assert.equal(requests.length,1);
  f.map.moving=true;f.map.fire('movestart');assert.equal(requests[0].signal.aborted,true);
  requests[0].resolve({status:'ready',scope:'pixel',dates:['2000-01-01']});await first;assert.equal(states.at(-1).state,'loading');
  f.map.centre.lng=23.203125;f.map.moving=false;f.map.fire('moveend');const second=f.run();assert.equal(requests.length,2);
  requests[1].resolve({status:'ready',scope:'pixel',dates:['2024-08-28','2024-08-29']});await second;assert.deepEqual(states.at(-1).dates,['2024-08-28','2024-08-29']);
  observer.update({...source,tiles:[source.tiles[0].replace('TRUE_COLOR','SWIR')]});const third=f.run();assert.match(requests[2].url,/layer=SWIR/);
  observer.update(null);assert.equal(requests[2].signal.aborted,true);assert.equal(states.at(-1),null);
  requests[2].resolve({status:'ready',scope:'pixel',dates:['2026-01-01']});await third;assert.equal(states.at(-1),null);observer.dispose();
});

test('date display distinguishes no scene, unavailable metadata and multiple acquisition dates',async()=>{
  const {createSatelliteAcquisition,satelliteAcquisitionText}=await import('../public/satellite-acquisition.mjs');
  assert.equal(satelliteAcquisitionText({state:'ready',dates:['2024-08-28']}),'Image at map centre: 28 Aug 2024');
  assert.equal(satelliteAcquisitionText({state:'ready',dates:['2024-08-28','2024-09-02']}),'Scenes at map centre: 28 Aug 2024 / 2 Sept 2024');
  assert.equal(satelliteAcquisitionText({state:'no-data'}),'No imagery at map centre');
  assert.equal(satelliteAcquisitionText({state:'unavailable'}),'Image date unavailable at map centre');
  const f=fixture(),states=[];let value={status:'no-data',scope:'pixel',dates:[]};
  const observer=createSatelliteAcquisition(f.map,{...f,onChange:state=>states.push(state),fetchInfo:async()=>value});
  observer.update(source);await f.run();assert.equal(states.at(-1).state,'no-data');
  value={status:'ready',scope:'pixel',dates:['2024-02-30','not-a-date']};observer.update({...source,tiles:[source.tiles[0]+'&revision=2']});await f.run();assert.equal(states.at(-1).state,'unavailable');
  observer.dispose();
});

test('style replacement and metadata timeouts stay bounded and a later settled view can retry',async()=>{
  const {createSatelliteAcquisition}=await import('../public/satellite-acquisition.mjs');
  const f=fixture(),states=[];let requests=0;
  const observer=createSatelliteAcquisition(f.map,{...f,onChange:state=>states.push(state),fetchInfo:(_url,signal)=>{
    requests++;return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));
  }});
  observer.update(source);f.map.present=false;f.map.fire('styledata');observer.update({...source});await f.run();assert.equal(requests,0);
  f.map.present=true;f.map.fire('sourcedata',{sourceId:'satellite-imagery',isSourceLoaded:true});const request=f.run();assert.equal(requests,1);
  await f.run(30000);await request;assert.equal(states.at(-1).state,'unavailable');
  f.map.fire('moveend');const retried=f.run();assert.equal(requests,2);observer.dispose();await retried;assert.equal(f.tasks.size,0);
});
