const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../server');
const { listenControl, requestControl } = require('../lib/local-control');
const { loadConfig } = require('../lib/config');
const { atomicWrite } = require('../lib/utils');
const { createProviders, tileURL, parseTile } = require('../lib/providers');
const { getStyle, renderStyle, absoluteStyle, styleRevision } = require('../lib/styles');
const { validateStyleMin } = require('@maplibre/maplibre-gl-style-spec');
const logger = require('../lib/logger');
const { setTimeout: sleep } = require('node:timers/promises');
const { createRenderFlyby } = require('../lib/render-flyby');
const { createRenderer } = require('../lib/render');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/YYbL4QAAAAASUVORK5CYII=', 'base64');
// Toowoomba stays within QLD across metatile padding and the prefetch neighbourhood.
// Boundary tests below use the native offshore edge or the shared NSW border.
const QLD_INTERIOR_TILE = '/13/7553/4748.png';
async function server(t, dependencies = {}, env = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-app-test-'));
  const config = loadConfig({ DATA_DIR: dir, PORT: '0', CLEANUP_INTERVAL_MINUTES: '0', CACHE_MAX_GIB: '0', CACHE_MIN_FREE_GIB: '0', PREFETCH_RADIUS: '0', ADMIN_ALLOWED_NETWORKS: '127.0.0.1/32', DEFAULT_PROFILE: 'readable', ...env });
  const instance = await createApp(config, dependencies);
  const listener = await new Promise(resolve => { const s = instance.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = 'http://127.0.0.1:' + listener.address().port;
  instance.app.locals.internalOrigin = url;
  const controlDir = await fs.mkdtemp('/tmp/qtopo-control-test-');
  const socket = path.join(controlDir, 'control.sock');
  const control = await listenControl(instance.actions, socket);
  t.after(async () => { instance.close(); control.closeAllConnections(); await new Promise(r => control.close(r)); await fs.rm(controlDir, { recursive: true, force: true }); listener.closeAllConnections(); await new Promise(r => listener.close(r)); await fs.rm(dir, { recursive: true, force: true }); });
  return { ...instance, config, url, socket };
}
const actionHeaders = { 'Content-Type': 'application/json', 'X-QTopo-Action': 'status-page' };

test('public status reads a cached retained-storage aggregate without starting scans', async t => {
  let scans = 0;
  const aggregate = { categories: { nswArchives: 12, nswPrepared: 23, nswPublished: 34, nswWork: 5, nswOther: 1, routingStudies: 9 },
    bytes: 84, complete: true, measuredAt: '2026-01-01T00:00:00Z', running: false };
  const s = await server(t, { renderer: { stats: {}, close() {} },
    dataStorage: { get stats() { return aggregate; }, scan() { scans++; }, close() {} } },
  { NSW_CONTOURS_ENABLED: '0', RELIEF_AUTO_ENABLED: '0' });
  for (let i = 0; i < 3; i++) {
    const data = await (await fetch(s.url + '/readyz')).json();
    assert.deepEqual(data.dataStorage, aggregate);
    assert.equal(JSON.stringify(data.dataStorage).includes(s.config.dataDir), false);
  }
  assert.equal(scans, 0);
});

test('Backroad serves same-origin vector tiles on demand and reuses the server cache',async t=>{
  const hit='/overlays/backroad-status/11/324/693.mvt',seen=[];
  const payload=Buffer.from([26,8,120,2,10,4,114,111,97,100]); // Minimal MVT layer.
  const cache=require('../lib/cache').createCache({fetchImpl:async url=>{
    seen.push(url);
    if(url.endsWith('/695'))return new Response('Too many requests',{status:429});
    if(url.endsWith('/694'))return new Response(null,{status:204});
    return new Response(payload,{headers:{'Content-Type':'application/x-protobuf'}});
  }});
  const deps={renderer:{stats:{},close(){}}};
  const env={RELIEF_AUTO_ENABLED:'0',NSW_CONTOURS_ENABLED:'0'};
  const disabled=await server(t,deps,{...env,BACKROAD_STATUS_ENABLED:'0'});
  assert.equal((await fetch(disabled.url+hit)).status,404);
  const enabled=await server(t,{...deps,cache},env);
  assert.equal((await(await fetch(enabled.url+'/api/providers')).json()).backroadStatus.enabled,true);
  for(const [request,status] of [[hit+'?url=other',400],[hit.replace('/11/324/','/15/324/'),400],[hit.replace('/324/','/2048/'),400],[hit.replace('/324/','/40/'),204]]){
    assert.equal((await fetch(enabled.url+request)).status,status);
  }
  assert.deepEqual(seen,[]);
  const results=await Promise.all([fetch(enabled.url+hit),fetch(enabled.url+hit)]);
  for(const res of results){
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-type'),/mapbox-vector-tile/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),payload);
  }
  assert.equal((await fetch(enabled.url+hit,{method:'HEAD'})).status,200);
  assert.deepEqual(seen,['https://tiles.backroadstatus.com/roads/11/324/693']);
  assert.equal((await fetch(enabled.url+hit.replace('693','694'))).status,204);
  assert.equal((await fetch(enabled.url+hit.replace('693','694'))).status,204);
  assert.equal(seen.length,2);
  assert.equal((await fetch(enabled.url+hit.replace('693','695'))).status,502);
});

test('Backroad context endpoints expose only enabled, bounded, fixed upstream layers',async t=>{
  const seen=[],fireCalls=[];
  const bytes=Buffer.from([26,8,120,2,10,4,114,111,97,100]);
  const cache=require('../lib/cache').createCache({fetchImpl:async url=>{seen.push(url);return new Response(bytes);}});
  const backroadFire={readTile:async tile=>{fireCalls.push(tile);return {type:'FeatureCollection',features:[]};}};
  const deps={renderer:{stats:{},close(){}}};
  const env={RELIEF_AUTO_ENABLED:'0',NSW_CONTOURS_ENABLED:'0'};
  const disabled=await server(t,deps,{...env,BACKROAD_STATUS_ENABLED:'0'});
  const prefix='/overlays/backroad-status/';
  assert.equal((await fetch(disabled.url+prefix+'closures/11/323/696.mvt')).status,404);
  const enabled=await server(t,{...deps,cache,backroadFire},env);
  const get=path=>fetch(enabled.url+prefix+path);
  assert.equal((await get('closures/11/40/696.mvt')).status,204);
  assert.equal((await get('closures/11/323/696.mvt?url=x')).status,400);
  assert.equal((await get('other/11/323/696.mvt')).status,404);
  assert.deepEqual(seen,[]);
  for(const [resource,url] of [
    ['closures/11/323/696.mvt','https://backroadstatus.com/api/zones/tiles/11/323/696.mvt'],
    ['cutblocks/12/647/1395.mvt','https://tiles.backroadstatus.com/cutblocks/12/647/1395'],
  ]){
    for(let i=0;i<2;i++){
      const res=await get(resource);
      assert.equal(res.status,200);assert.deepEqual(Buffer.from(await res.arrayBuffer()),bytes);
    }
    assert.equal(seen.filter(last=>last===url).length,1);
  }
  assert.equal((await get('fire/8/40/87.mvt')).status,404);
  assert.equal((await get('fire/8/0/0.geojson')).status,200);
  assert.deepEqual(fireCalls,[]);
  const fire=await get('fire/8/40/87.geojson');
  assert.equal(fire.status,200);
  assert.match(fire.headers.get('content-type'),/application\/geo\+json/);
  assert.deepEqual(await fire.json(),{type:'FeatureCollection',features:[]});
  assert.deepEqual(fireCalls,[{z:8,x:40,y:87}]);
});

test('satellite catalog and proxy keep instance authentication private and validate tile queries',async t=>{
  const instance='12345678-1234-1234-1234-123456789abc',seen=[];
  const cache=require('../lib/cache').createCache({fetchImpl:async url=>{seen.push(url);return new Response(url.includes('GetFeatureInfo')?JSON.stringify({type:'FeatureCollection',features:[{properties:{date:'2026-08-28',time:'19:40:20.981',out4:'1'}}]}):PNG);}});
  const s=await server(t,{cache,renderer:{stats:{},close(){}}},{RELIEF_AUTO_ENABLED:'0',NSW_CONTOURS_ENABLED:'0',COPERNICUS_INSTANCE_ID:instance,COPERNICUS_LAYERS:'["TRUE-COLOR","NDVI"]'});
  const catalog=await(await fetch(s.url+'/api/providers')).json(),source=catalog.satelliteSources[1];
  assert.equal(JSON.stringify(source).includes(instance),false);assert.equal(source.available,true);assert.deepEqual(source.layers.map(layer=>layer.id),['TRUE-COLOR','NDVI']);
  const asOf=new URL(source.tiles[0],s.url).searchParams.get('asOf');
  const tile=s.url+'/satellite/copernicus/12/2020/1360.png?layer=NDVI&from=2026-06-01&to=2026-08-31&cloudCover=15&asOf='+encodeURIComponent(asOf);
  const point=tile.replace('.png?', '.json?')+'&i=128&j=128';
  const early=await fetch(point);assert.equal(early.headers.get('cache-control'),'no-store');assert.equal((await early.json()).status,'unavailable');
  let response=await fetch(tile);assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/image\/png/);assert.deepEqual(Buffer.from(await response.arrayBuffer()),PNG);
  response=await fetch(tile,{method:'HEAD'});assert.equal(response.status,200);assert.equal((await response.arrayBuffer()).byteLength,0);assert.equal(seen.length,1);
  assert.equal((await fetch(s.url+'/satellite/copernicus/17/1/2.png')).status,400);
  assert.equal((await fetch(s.url+'/satellite/copernicus/12/1/2.png?layer=OTHER')).status,400);
  assert.equal((await fetch(s.url+'/satellite/copernicus/12/1/2.png?from=2026-01-01')).status,400);
  assert.equal((await fetch(s.url+'/satellite/other/12/1/2.png')).status,404);assert.equal(seen.length,1);
  assert.equal((await fetch(tile,{method:'OPTIONS'})).status,204);
  response=await fetch(point);assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/application\/json/);
  const metadata=await response.json();assert.equal(metadata.scope,'pixel');assert.equal(metadata.status,'ready');assert.deepEqual(metadata.dates,['2026-08-28']);assert.deepEqual(metadata.pixel,{i:128,j:128});
  assert.equal(JSON.stringify(metadata).includes(instance),false);assert.equal(seen.length,3);
  response=await fetch(point,{method:'HEAD'});assert.equal(response.status,200);assert.equal((await response.arrayBuffer()).byteLength,0);assert.equal(seen.length,3);
  assert.equal((await fetch(point.replace('i=128','i=256'))).status,400);
  assert.equal((await fetch(point.replace('copernicus','world-imagery'))).status,400);
  assert.equal((await fetch(point,{method:'OPTIONS'})).status,204);
});

test('numeric Copernicus endpoint supplies verified recipe and mask coverage without exposing its instance',async t=>{
  const instance='12345678-1234-1234-1234-123456789abc',seen=[],pixels=new Uint8Array(256*256*4);pixels.set([96,213,4,255]);pixels.set([0,0,11,255],4);pixels.set([0,0,3,255],8);pixels.set([0,0,9,255],12);pixels.set([0,0,2,255],16);
  const cache=require('../lib/cache').createCache({fetchImpl:async url=>{seen.push(url);return new Response(PNG);}});
  const s=await server(t,{cache,renderer:{stats:{},close(){}},satelliteOptions:{readPixels:async()=>pixels}},{RELIEF_AUTO_ENABLED:'0',NSW_CONTOURS_ENABLED:'0',COPERNICUS_INSTANCE_ID:instance,COPERNICUS_LAYERS:'["TRUE_COLOR"]'});
  const catalog=await(await fetch(s.url+'/api/providers')).json(),input=catalog.satelliteSources[1].routingEnvironment;
  assert.equal(input.available,true);assert.equal(JSON.stringify(input).includes(instance),false);
  const url=input.tiles[0].replace('{z}','13').replace('{x}','1221').replace('{y}','2697')+'&from=2024-07-01&to=2024-08-31&cloudCover=20';
  const response=await fetch(url);assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/image\/png/);
  const metadata=JSON.parse(response.headers.get('X-QTopo-Environment'));
  assert.equal(metadata.recipe,'s2l2a-indices-v4');assert.equal(metadata.validPixels,1);assert.equal(metadata.snowPixels,1);assert.equal(metadata.observedPixels,2);
  assert.equal(metadata.from,'2024-07-01');assert.equal(JSON.stringify(metadata).includes(instance),false);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),PNG);assert.equal(seen.length,1);
  const script=Buffer.from(new URL(seen[0]).searchParams.get('EVALSCRIPT'),'base64').toString();
  const encode=require('node:vm').runInNewContext(script+'\nevaluatePixel');
  assert.deepEqual(Array.from(encode({SCL:2,dataMask:1,B03:.2,B04:.3,B08:.7})),[0,0,2,255]);
  assert.deepEqual(Array.from(encode({SCL:2,dataMask:0})),[0,0,2,0]);
  assert.equal((await fetch(url.replace('/13/','/14/'))).status,400);
  assert.equal((await fetch(url.replace('.png?','.jpg?'))).status,400);
  assert.equal((await fetch(url.replace(/v=[^&]+/,'v=obsolete'))).status,409);
  assert.equal(seen.length,1);
});

test('satellite catalog accepts a bounded explicit layer refresh without flushing imagery',async t=>{
  let count=0,layer='TRUE_COLOR';
  const cache=require('../lib/cache').createCache({fetchImpl:async url=>{count++;assert.match(url,/REQUEST=GetCapabilities/);return new Response(`<Layer><Layer><Name>${layer}</Name><Title>${layer}</Title></Layer></Layer>`);}});
  const s=await server(t,{cache,renderer:{stats:{},close(){}}},{RELIEF_AUTO_ENABLED:'0',NSW_CONTOURS_ENABLED:'0',COPERNICUS_INSTANCE_ID:'12345678-1234-1234-1234-123456789abc'});
  const get=async suffix=>(await(await fetch(s.url+'/api/providers'+suffix)).json()).satelliteSources[1];
  assert.equal((await get('')).layers[0].id,'TRUE_COLOR');layer='NDWI';
  assert.equal((await get('')).layers[0].id,'TRUE_COLOR');
  assert.equal((await get('?refreshSatellite=1')).layers[0].id,'NDWI');
  assert.equal((await get('?refreshSatellite=1')).layers[0].id,'NDWI');assert.equal(count,2);
});

test('Mapterhorn tiles are same-origin, byte-preserving and return missing coverage as 404',async t=>{
  const bytes=Buffer.from('5249464612000000574542505650384c050000002fffc17f0000','hex');
  let calls=0;
  const cache=require('../lib/cache').createCache({fetchImpl:async url=>{
    calls++;return url.endsWith('/1.webp')?new Response(null,{status:404}):new Response(bytes);
  }});
  const s=await server(t,{cache,renderer:{stats:{},close(){}}},{RELIEF_AUTO_ENABLED:'0',NSW_CONTOURS_ENABLED:'0'});
  const tile='/terrain/mapterhorn/16/1/2.webp';
  let response=await fetch(s.url+tile);assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/image\/webp/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);assert.match(response.headers.get('cache-control'),/604800/);
  response=await fetch(s.url+tile,{method:'HEAD'});assert.equal(response.status,200);assert.equal((await response.arrayBuffer()).byteLength,0);
  assert.equal(calls,1);
  assert.equal((await fetch(s.url+'/terrain/mapterhorn/16/1/1.webp')).status,404);
  assert.equal((await fetch(s.url+'/terrain/mapterhorn/16/1/1.webp')).status,404);assert.equal(calls,2);
  assert.equal((await fetch(s.url+'/terrain/mapterhorn/17/1/2.webp')).status,400);assert.equal(calls,2);
});

test('computed Default copy URLs wait, bake70% once, preserve World borders and stay out of selectable profiles',async t=>{
  let available=false,resolve,releases=0;const gate=new Promise(r=>resolve=r),jobs=[],waits=[];
  const automaticRelief={
    datasets:()=>Object.fromEntries(['qld','nsw'].map(provider=>[provider,{revision:available?'ready':'pending',tiles:`/relief-auto/${provider}/${'a'.repeat(32)}-${available?2:1}/{z}/{x}/{y}.png`,minzoom:12,maxzoom:17,bounds:[138,-38,154,-9],attribution:'Test'}])),
    requestMap(){},status:()=>({enabled:true}),close(){},
    async acquireMap(provider,_tile,{signal}){waits.push(provider);await gate;signal.throwIfAborted();return()=>releases++;},
  };
  const s=await server(t,{automaticRelief,nativeZoom:async(_p,tile)=>tile.z,
    renderer:{stats:{},close(){},async render(job){jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);}}},{NSW_CONTOURS_ENABLED:'0'});
  const catalog=await(await fetch(s.url+'/api/providers')).json(),profile=catalog.profiles.find(p=>p.id==='default');
  assert.equal(profile.rasterComputeHillshade,s.url+'/ready/default-computed-hillshade/{z}/{x}/{y}.png');
  assert.equal(profile.rasterComputeHillshadeProvider,s.url+'/ready/default-computed-hillshade/{provider}/{z}/{x}/{y}.png');
  assert.deepEqual(profile.rasterComputeShade,{mode:'compute',opacity:.7,alphaScale:2});
  assert.ok(catalog.profiles.every(p=>p.id!=='default-computed-hillshade'));
  const overlay=catalog.profiles.find(p=>p.id==='hillshade-overlay');
  assert.ok(overlay.relief.qld.tiles.endsWith('?shade=alpha-2'),'raw prepared relief URLs retain their existing scaling contract');
  assert.match(overlay.computed.auto.tiles,/^\/overlays\/hillshade\/compute-v1\/auto\//);
  assert.equal(overlay.computed.auto.minzoom,0);assert.deepEqual(overlay.computed.auto.bounds,[-180,-85.05112878,180,85.05112878]);
  let delivered=false;const path='/default-computed-hillshade'+QLD_INTERIOR_TILE;
  const pending=fetch(s.url+path).then(r=>{delivered=true;return r;});
  for(let i=0;i<100&&!waits.length;i++)await sleep(5);
  assert.deepEqual(waits,['qld']);assert.equal(delivered,false);assert.equal(jobs.length,0);
  available=true;resolve();const response=await pending;await response.arrayBuffer();assert.equal(response.status,200);assert.equal(response.headers.get('x-qtopo-terrain'),'complete');
  assert.equal(jobs[0].style.layers.find(l=>l.id==='qtopo-relief').paint['raster-opacity'],.7);
  const qldSource=new URL(jobs[0].style.sources['qtopo-relief'].tiles[0]);
  assert.match(qldSource.pathname,/^\/overlays\/hillshade\/compute-v1\/auto\//);
  assert.equal(qldSource.searchParams.get('qld'),'a'.repeat(32)+'-2');
  assert.equal(qldSource.searchParams.has('shade'),false,'the shared compositor applies prepared shadow scaling once');
  assert.equal(jobs[0].style.sources['qtopo-default-global-hillshade'],undefined);
  const count=jobs.length;assert.equal((await fetch(s.url+'/ready/default-computed-hillshade'+QLD_INTERIOR_TILE)).status,200);assert.equal(jobs.length,count,'finished alias reuses the same rendered recipe');
  assert.equal((await fetch(s.url+'/ready/default-computed-hillshade/14/15179/9528.png')).status,200);
  const combined=jobs.at(-1).style;assert.equal(combined.metadata['qtopo:combined'],true);
  assert.ok(combined.sources['world:esri']||Object.keys(combined.sources).some(k=>k.startsWith('world:')));
  const shades=combined.layers.filter(l=>l.id==='qtopo-relief'||l.id.endsWith(':qtopo-relief'));assert.equal(shades.length,1);
  assert.equal(shades[0].paint['raster-opacity'],.7);
  const compositeSource=new URL(combined.sources[shades[0].source].tiles[0]);
  assert.match(compositeSource.pathname,/^\/overlays\/hillshade\/compute-v1\/auto\//);
  for(const provider of ['qld','nsw'])assert.equal(compositeSource.searchParams.get(provider),'a'.repeat(32)+'-2');
  assert.equal(compositeSource.searchParams.get('mask'),require('../lib/vector-regions').regionRevision);
  assert.equal(combined.sources['qtopo-default-global-hillshade'],undefined);
  const beforeOverlay=jobs.length;
  assert.equal((await fetch(s.url+'/ready/hillshade-overlay/14/15179/9528.png')).status,200);
  assert.equal(jobs.length,beforeOverlay+1,'the border overlay uses one render, not two regional images plus a composite');
  const borderOverlay=jobs.at(-1);
  assert.equal(borderOverlay.kind,'vector');
  assert.deepEqual(borderOverlay.style.layers.map(l=>l.source),['qtopo-relief']);
  assert.equal(borderOverlay.style.layers[0].paint['raster-opacity'],1);
  assert.match(new URL(borderOverlay.style.sources['qtopo-relief'].tiles[0]).pathname,/^\/overlays\/hillshade\/compute-v1\/auto\//);
  const waited=waits.length;
  assert.equal((await fetch(s.url+'/ready/default-computed-hillshade/world/13/4355/2872.png')).status,200);
  assert.equal(waits.length,waited,'World-only tiles use Raster fallback without acquiring a regional DEM');
  const worldStyle=jobs.at(-1).style,worldSource=new URL(worldStyle.sources['qtopo-relief'].tiles[0]);
  assert.match(worldSource.pathname,/^\/overlays\/hillshade\/compute-v1\/world\//);
  assert.equal(worldSource.searchParams.has('qld'),false);assert.equal(worldSource.searchParams.has('nsw'),false);
  assert.equal(worldStyle.layers.find(l=>l.id==='qtopo-relief').paint['raster-opacity'],.7);
  assert.ok(worldStyle.layers.every(l=>!l.id.includes('global-hillshade')));
  assert.ok(releases>=2);
  const cors=await fetch(s.url+'/ready/default-computed-hillshade'+QLD_INTERIOR_TILE,{method:'OPTIONS'});assert.equal(cors.status,204);
});

test('computed source URLs scale once, keep raw PNGs stable and reject malformed recipes before terrain work',async t=>{
  let reads=0,conversions=0;const automaticRelief={datasets:()=>({}),requestMap(){},status:()=>({}),close(){},async readTile(){reads++;return{data:PNG,immutable:true};}};
  const s=await server(t,{automaticRelief,computedTransform:async bytes=>{assert.deepEqual(bytes,PNG);conversions++;return bytes;},renderer:{stats:{},close(){}}},{NSW_CONTOURS_ENABLED:'0'});
  const url=s.url+'/relief-auto/qld/'+('a'.repeat(32))+'-1/15/30258/19054.png';
  for(const suffix of ['','?shade=alpha-2','?shade=alpha-2']){const r=await fetch(url+suffix);assert.equal(r.status,200);assert.deepEqual(Buffer.from(await r.arrayBuffer()),PNG);assert.match(r.headers.get('cache-control'),/immutable/);}
  assert.equal(reads,3);assert.equal(conversions,1);
  for(const suffix of ['?shade=4','?shade=alpha-2&shade=alpha-2','?shade=alpha-2&region=qld&mask=old'])assert.equal((await fetch(url+suffix)).status,400);
  assert.equal(reads,3);
});

test('Compute relief publications reuse unchanged PNGs and do not restart neighbourhood prefetch',async t=>{
  let revision=1,localChanged=false;const jobs=[],epoch='a'.repeat(32);
  const automaticRelief={
    datasets:()=>({qld:{revision:String(revision),tiles:`/relief-auto/qld/${epoch}-${revision}/{z}/{x}/{y}.png`,minzoom:12,maxzoom:17,bounds:[138,-29.5,155,-9],attribution:'Test'}}),
    renderKey(_provider,_snapshot,layout){return `${layout.z}/${layout.x}/${layout.y}/${localChanged&&layout.z===15&&layout.x===30258?'new':'same'}`;},
    requestMap(){},status:()=>({enabled:true}),close(){},
  };
  const s=await server(t,{automaticRelief,renderer:{stats:{},close(){},async render(job){jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);}}},
    {NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0',PREFETCH_RADIUS:'1'});
  const url=s.url+'/hillshade/15/30258/19054.png';
  assert.equal((await fetch(url)).status,200);
  let state;
  for(let i=0;i<200;i++){state=await(await fetch(s.url+'/readyz')).json();if(state.prefetch.completed&&!state.prefetch.queued&&!state.prefetch.active)break;await sleep(10);}
  assert.ok(state.prefetch.completed>0);const renders=jobs.length,completed=state.prefetch.completed,first=jobs[0];
  revision++;
  assert.equal((await fetch(url)).status,200);await sleep(600);
  state=await(await fetch(s.url+'/readyz')).json();
  assert.equal(jobs.length,renders,'unrelated terrain cannot redraw the requested PNG or its neighbours');
  assert.equal(state.prefetch.completed,completed,'publication alone cannot enqueue another prefetch burst');
  localChanged=true;revision++;
  assert.equal((await fetch(url)).status,200);
  assert.equal(jobs.length,renders+1);assert.notEqual(jobs.at(-1).outPath,first.outPath);
  assert.equal(new URL(jobs.at(-1).style.sources['qtopo-relief'].tiles[0]).searchParams.get('qld'),epoch+'-3','a changed footprint renders from the new immutable snapshot');
  assert.ok(await fs.stat(first.outPath),'old cached and in-flight tiles are preserved');
});

test('routing trail planning reads one native index and retains the original detailed geometry',async t=>{
  const fixture=require('./fixtures/canada-ape-trail-index.json'),calls=[];
  const bytes=await fs.readFile(path.join(__dirname,'fixtures/canada-banff-z14.pbf'));
  const cache={stats:{},async get(job){calls.push(job);await atomicWrite(job.file,job.kind==='json'?JSON.stringify({index:fixture.index}):bytes);return {path:job.file};}};
  const s=await server(t,{cache,renderer:{stats:{},close(){}}},{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const endpoint=s.url+'/api/routing/trails/canada/plan?bounds=';
  let response=await fetch(endpoint+fixture.bounds.join(','));assert.equal(response.status,200);
  const plan=await response.json();assert.equal(plan.candidates,1170);assert.equal(plan.tiles.length,39);
  assert.equal(calls.length,1,'planning reuses one cached index without fetching vector geometry');
  response=await fetch(endpoint+fixture.bounds.join(','));assert.equal(response.status,200);assert.equal(calls.length,1,'the resolved index is reused');
  const native=plan.tiles.find(tile=>tile.z===14),child={z:16,x:native.x*4,y:native.y*4};
  const tileURL=tile=>s.url+`/api/routing/trails/canada/${tile.z}/${tile.x}/${tile.y}.json`;
  const direct=await(await fetch(tileURL(child))).json(),planned=await(await fetch(tileURL(native))).json();
  assert.ok(direct.features.length);assert.deepEqual(planned,direct,'planned native endpoints decode the same geometry as z16 children');
  assert.equal(calls.at(-1).file,calls.at(-2).file,'both endpoints reuse the same cached native bytes');
  const before=calls.length;
  for(const query of ['0,0,1','0,0,1,NaN','0,-90,1,1','1,0,0,1','0,,1,1','0,0,1,1&bounds=0,0,1,1'])assert.equal((await fetch(endpoint+query)).status,400);
  assert.equal((await fetch(endpoint+'-20,-20,20,20')).status,413);
  assert.equal((await fetch(s.url+'/api/routing/trails/qld/plan?bounds=-20,-20,20,20')).status,413);
  assert.equal((await fetch(s.url+'/api/routing/trails/qld/15/1/1.json')).status,400);
  assert.equal(calls.length,before,'invalid or excessive plans never reach upstream');
});

test('existing studies load bounded mapped vegetation through the native basemap cache',async t=>{
  const fixture=require('./fixtures/canada-ape-trail-index.json'),calls=[];
  const bytes=await fs.readFile(path.join(__dirname,'fixtures/canada-banff-z14.pbf'));
  const cache={stats:{},async get(job){calls.push(job);await atomicWrite(job.file,job.kind==='json'?JSON.stringify({index:fixture.index}):bytes);return {path:job.file};}};
  const s=await server(t,{cache,renderer:{stats:{},close(){}}},{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const query='?bounds='+fixture.bounds.join(','),base=s.url+'/api/routing/vegetation/canada/';
  const response=await fetch(base+'plan'+query);assert.equal(response.status,200);
  const plan=await response.json();assert.equal(plan.tiles.length,39);assert.equal(plan.recipe,'mapped-vegetation-v2');assert.equal(calls.length,1);
  const tile=plan.tiles.find(t=>t.z===14),url=base+`${tile.z}/${tile.x}/${tile.y}.json`+query;
  const result=await fetch(url);assert.equal(result.status,200);assert.equal((await result.json()).type,'FeatureCollection');
  assert.equal((await fetch(base+`16/${tile.x*4}/${tile.y*4}.json`+query)).status,409,'clients cannot silently mix native source revisions');
  assert.equal((await fetch(base+'plan?bounds=0,,1,1')).status,400);
  const barney=await fetch(s.url+'/api/routing/vegetation/qld/plan?bounds=152.6473623930753,-28.30347941035842,152.73789344132206,-28.232602340671495');
  assert.equal(barney.status,200);assert.equal((await barney.json()).tiles.length,20,'Mt Barney keeps all detailed z14 QLD tiles');
  assert.equal((await fetch(s.url+'/routing/vegetation.mjs')).status,200,'the browser loader is served by integrated routing');
  assert.equal((await fetch(s.url+'/routing/heatmap-strength.mjs')).status,200,'routing workers can load strength trials');
  for(const name of ['cost-functions','cost-plots','cost-breakdown'])assert.equal((await fetch(s.url+`/routing/${name}.mjs`)).status,200,'routing cost explanations and shared functions are served');
  assert.equal((await fetch(s.url+'/routing/heatmap-roads.mjs')).status,200,'routing workers can load road exclusion');
});

test('routing trails reuse basemap tile files and Strava variants use bounded, distinct cached sources',async t=>{
  const calls=[],downloaded=new Set();let downloads=0;
  const cache={stats:{active:0,queued:0},async get(job){
    calls.push(job);if(job.url.includes('/winter/'))return {empty:true};
    if(!downloaded.has(job.file)){downloaded.add(job.file);downloads++;await atomicWrite(job.file,job.provider==='strava'?PNG:Buffer.alloc(0));}
    return {path:job.file};
  }};
  const s=await server(t,{cache,renderer:{stats:{},close(){},render(){throw new Error('No raster rendering expected');}}},{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  let r=await fetch(s.url+'/vector/qld/14/15128/9528.pbf');assert.equal(r.status,200);await r.arrayBuffer();const basemapFile=calls.at(-1).file;
  r=await fetch(s.url+'/api/routing/trails/qld/14/15128/9528.json');assert.equal(r.status,200);assert.deepEqual(await r.json(),{type:'FeatureCollection',features:[]});
  assert.equal(calls.at(-1).file,basemapFile);assert.equal(downloads,1,'trail decoding uses the already cached vector tile');
  for(const variant of ['run/purple','run/purple','sport_Hike/orange']){r=await fetch(s.url+`/overlays/strava/${variant}/12/3789/2373.png`);assert.equal(r.status,200);await r.arrayBuffer();}
  assert.equal(downloads,3);assert.match(calls.at(-1).url,/^https:\/\/strava\.csinger\.com\/sport_Hike\/orange\//);
  r=await fetch(s.url+'/overlays/strava/winter/hot/12/3789/2373.png');assert.equal(r.status,200);assert.equal(r.headers.get('x-qtopo-empty'),'1');assert.equal(r.headers.get('content-type'),'image/png');
  const length=calls.length;
  for(const bad of ['unknown/purple/12/3789/2373','run/bad/12/3789/2373','run/purple/16/3789/2373','run/purple/12/99999/2373'])assert.equal((await fetch(s.url+`/overlays/strava/${bad}.png`)).status,400);
  assert.equal(calls.length,length,'invalid paths never reach an upstream');
});

test('configured personal Strava sources retain query filters and isolate owner/revision caches without exposing upstream URLs',async t=>{
  const calls=[];
  const cache={stats:{},async get(job){calls.push(job);await atomicWrite(job.file,PNG);return {path:job.file};}};
  const urlTemplate='http://private-proxy:8080/tiles/owner/{color}/{z}/{x}/{y}@2x.png?filter_type={activity}&include_only_me=true&respect_privacy_zones=true&token=secret';
  const s=await server(t,{cache,renderer:{stats:{},close(){},render(){throw new Error('No raster rendering expected');}}},
    {NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0',STRAVA_HEATMAP_SOURCES:JSON.stringify([
      {id:'mine',name:'My tracks',urlTemplate},{id:'friend',name:'Friend tracks',urlTemplate},{id:'disabled',enabled:false}])});
  const catalog=await(await fetch(s.url+'/api/providers')).json();
  assert.deepEqual(catalog.heatmapSources.map(source=>source.id),['global','global-v20','combined','mine','friend']);
  assert.ok(!JSON.stringify(catalog).includes('private-proxy')&&!JSON.stringify(catalog).includes('secret'));
  const mine=catalog.heatmapSources.find(source=>source.id==='mine');
  const route='/overlays/strava/sources/mine/sport_Hike/purple/12/3789/2373.png';
  const first=await fetch(s.url+route+'?rev='+mine.revision);assert.equal(first.status,200);await first.arrayBuffer();
  const job=calls.at(-1),url=new URL(job.url);
  assert.equal(url.pathname,'/tiles/owner/purple/12/3789/2373@2x.png');
  assert.equal(url.searchParams.get('filter_type'),'sport_Hike');assert.equal(url.searchParams.get('respect_privacy_zones'),'true');
  assert.equal(url.searchParams.get('include_only_me'),'true');assert.equal(url.searchParams.get('token'),'secret');
  assert.equal(job.ttl,3600000);assert.equal(job.logTag,undefined,'configured upstream paths and credentials are not logged');
  assert.deepEqual(job.emptyStatuses,[204],'an invalid personal upstream route cannot be cached as blank');
  assert.equal(job.transform,require('../lib/heatmap-sources').normalizePersonalHeatmap);
  assert.equal(first.headers.get('x-qtopo-heatmap-revision'),mine.revision);
  await(await fetch(s.url+route)).arrayBuffer();assert.equal(calls.at(-1).file,job.file);
  await(await fetch(s.url+route.replace('/mine/','/friend/'))).arrayBuffer();assert.notEqual(calls.at(-1).file,job.file,'owners remain isolated even if their templates match');
  const count=calls.length;
  assert.equal((await fetch(s.url+route+'?rev='+'0'.repeat(24))).status,409);
  assert.equal((await fetch(s.url+route.replace('/mine/','/disabled/'))).status,404);
  assert.equal((await fetch(s.url+route.replace('/mine/','/missing/'))).status,404);
  assert.equal(calls.length,count);
});

test('v20 HTTP tiles preserve grayscale strength, share raw downloads across palettes and leave v19 untouched',async t=>{
  let createCanvas,loadImage;try{({createCanvas,loadImage}=require('canvas'));}catch{t.skip('Native canvas is unavailable');return;}
  const canvas=createCanvas(512,512),ctx=canvas.getContext('2d'),pixels=ctx.createImageData(512,512);
  for(let i=3;i<pixels.data.length;i+=4)pixels.data[i]=255;
  [1,10,128,255].forEach((v,i)=>pixels.data.set([v,v,v,255],i*4));ctx.putImageData(pixels,0,0);
  const raw=canvas.toBuffer('image/png'),requests=[];
  const cache=require('../lib/cache').createCache({fetchImpl:async url=>{requests.push(url);return url.includes('/30281/')?new Response(null,{status:404}):new Response(url.includes('/grayscale/')?raw:PNG);}});
  const s=await server(t,{cache,renderer:{stats:{},close(){}}},{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const catalog=await(await fetch(s.url+'/api/providers')).json(),source=catalog.heatmapSources.find(source=>source.id==='global-v20');
  assert.ok(source);const route='/overlays/strava/sources/global-v20/run/purple/15/30283/19070.png?rev='+source.revision;
  for(const color of ['purple','hot']) {
    const response=await fetch(s.url+route.replace('/purple/','/'+color+'/'));
    assert.equal(response.status,200);assert.equal(response.headers.get('x-qtopo-heatmap-source'),'global-v20');
    assert.equal(response.headers.get('x-qtopo-heatmap-revision'),source.revision);
    ctx.clearRect(0,0,512,512);ctx.drawImage(await loadImage(Buffer.from(await response.arrayBuffer())),0,0);
    assert.deepEqual([0,1,2,3,4].map(x=>ctx.getImageData(x,0,1,1).data[3]),[1,10,128,255,0]);
  }
  assert.deepEqual(requests,['https://strava.csinger.com/run/grayscale/15/30283/19070.png?v=20']);
  const old=await fetch(s.url+'/overlays/strava/run/purple/15/30283/19070.png');
  assert.equal(old.headers.get('x-qtopo-heatmap-source'),'global');assert.deepEqual(Buffer.from(await old.arrayBuffer()),PNG);
  assert.equal(requests.length,2);assert.equal(requests[1],'https://strava.csinger.com/run/purple/15/30283/19070.png');
  assert.equal((await fetch(s.url+route.replace(source.revision,'0'.repeat(24)))).status,409);
  assert.equal((await fetch(s.url+route.replace('/purple/','/unknown/'))).status,400);
  assert.equal(requests.length,2);
  const empty=await fetch(s.url+route.replace('/30283/','/30281/'));
  assert.equal(empty.status,200);assert.equal(empty.headers.get('x-qtopo-empty'),'1');
  assert.equal(empty.headers.get('x-qtopo-heatmap-source'),'global-v20');
  assert.equal(empty.headers.get('x-qtopo-heatmap-revision'),source.revision);
});

test('combined Strava endpoint reinforces global and multiple personals with correct provenance, freshness and failure semantics',async t=>{
  let createCanvas,loadImage;try{({createCanvas,loadImage}=require('canvas'));}catch{t.skip('Native canvas is unavailable');return;}
  const tile=(size)=>{const canvas=createCanvas(size,size),ctx=canvas.getContext('2d'),pixels=ctx.createImageData(size,size);pixels.data.set([120,60,180,156],0);ctx.putImageData(pixels,0,0);return canvas.toBuffer('image/png');};
  const calls=[],written=new Set();
  const cache={stats:{},async get(job){calls.push(job);if(job.url.includes('/2374.png')&&job.provider==='strava:friend')throw new Error('private-upstream?token=secret');
    if(!written.has(job.file)){written.add(job.file);await atomicWrite(job.file,tile(job.provider==='strava:mine'?256:512));const old=new Date(Date.now()-59*60000);await fs.utimes(job.file,old,old);}return {path:job.file};}};
  const s=await server(t,{cache,renderer:{stats:{},close(){}}},{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0',STRAVA_HEATMAP_SOURCES:JSON.stringify(
    ['mine','friend'].map(id=>({id,name:id,urlTemplate:`http://${id}-private/{activity}/{color}/{z}/{x}/{y}.png?token=secret`})))});
  const catalog=await(await fetch(s.url+'/api/providers')).json(),combined=catalog.heatmapSources.find(source=>source.id==='combined');
  assert.equal(combined.tileSize,512);assert.equal(combined.maxzoom,15);
  const route='/overlays/strava/sources/combined/all/purple/12/3789/2373.png?rev='+combined.revision;
  const response=await fetch(s.url+route);assert.equal(response.status,200);assert.equal(response.headers.get('x-qtopo-heatmap-source'),'combined');
  assert.equal(response.headers.get('x-qtopo-heatmap-revision'),combined.revision);assert.match(response.headers.get('cache-control'),/max-age=(?:[0-5]?\d)\b/,'combined HTTP retention cannot reset old personal cache age');
  const canvas=createCanvas(512,512),ctx=canvas.getContext('2d');ctx.drawImage(await loadImage(Buffer.from(await response.arrayBuffer())),0,0);
  assert.equal(ctx.getImageData(0,0,1,1).data[3],240,'three156alpha traces accumulate once in the shared PNG');assert.equal(ctx.getImageData(1,1,1,1).data[3],156,'a256px personal trace uses nearest-neighbour scaling');
  assert.equal(calls.length,3);assert.equal((await fetch(s.url+route)).status,200);assert.equal(calls.length,3,'finished composite is reused');
  assert.equal((await fetch(s.url+route.replace(combined.revision,'0'.repeat(24)))).status,409);
  const failure=await fetch(s.url+route.replace('2373.png','2374.png'));assert.equal(failure.status,502);assert.doesNotMatch(await failure.text(),/secret|private-upstream/);
});

test('finished Hillshade URLs wait before rendering, capture the new revision and leave live URLs immediate',async t=>{
  let available=false,releaseCount=0,waitCount=0,pressure,resolve;
  const gate=new Promise(r=>{resolve=r;}),jobs=[],epoch='b'.repeat(32);
  const automaticRelief={
    datasets:()=>({qld:{revision:available?'ready':'pending',tiles:`/relief-auto/qld/${epoch}-${available?2:1}/{z}/{x}/{y}.png`,minzoom:12,maxzoom:17,bounds:[138,-29.5,155,-9],attribution:'Test'}}),
    requestMap(){},status:()=>({enabled:true}),start(check){pressure=check;},close(){},
    async acquireMap(provider,_tile,{signal}){waitCount++;assert.equal(provider,'qld');await gate;signal.throwIfAborted();return ()=>{releaseCount++;};},
  };
  const stats={active:4,queued:8,activeByPriority:{requested:0,neighbours:4},queuedByPriority:{requested:0,neighbours:8}};
  const s=await server(t,{automaticRelief,renderer:{stats,close(){},async render(job){jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);}}},{NSW_CONTOURS_ENABLED:'0'});
  await s.start();
  const live=await fetch(s.url+'/hillshade/15/30258/19054.png');assert.equal(live.status,200);assert.equal(waitCount,0);
  const count=jobs.length;let delivered=false;
  const pending=fetch(s.url+'/ready/hillshade/15/30258/19054.png').then(r=>{delivered=true;return r;});
  for(let i=0;i<100&&!waitCount;i++)await sleep(5);
  assert.equal(waitCount,1);assert.equal(delivered,false);assert.equal(jobs.length,count);
  assert.equal(pressure(),false,'waiting clients and speculative PNG renders cannot pause the DEM scheduler');
  stats.activeByPriority.requested=1;assert.equal(pressure(),true);stats.activeByPriority.requested=0;
  available=true;resolve();const ready=await pending;await ready.arrayBuffer();
  assert.equal(ready.status,200);assert.equal(ready.headers.get('x-qtopo-terrain'),'complete');
  assert.equal(new URL(jobs.at(-1).style.sources['qtopo-relief'].tiles[0]).searchParams.get('qld'),epoch+'-2');
  for(let i=0;i<100&&!releaseCount;i++)await sleep(5);assert.equal(releaseCount,1);
  const catalog=await (await fetch(s.url+'/api/providers')).json();
  assert.equal(catalog.profiles.find(p=>p.id==='hillshade').rasterReady,s.url+'/ready/hillshade/{z}/{x}/{y}.png');
  const cors=await fetch(s.url+'/ready/hillshade/15/30258/19054.png',{method:'OPTIONS'});
  assert.equal(cors.status,204);assert.equal(cors.headers.get('access-control-allow-origin'),'*');
});

test('finished Hillshade deadlines and failures return retryable errors without rendering a placeholder',async t=>{
  let fail=false,aborted=0,renders=0;
  const automaticRelief={datasets:()=>({}),requestMap(){},status:()=>({enabled:true}),close(){},
    async acquireMap(_provider,_tile,{signal}){
      if(fail)throw Object.assign(new Error('Source unavailable'),{status:503});
      await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborted++;reject(signal.reason);},{once:true}));
    }};
  const s=await server(t,{automaticRelief,renderer:{stats:{},close(){},render(){renders++;}}},{REQUEST_TIMEOUT_SECONDS:'1',NSW_CONTOURS_ENABLED:'0'});
  let r=await fetch(s.url+'/ready/hillshade/qld/15/30258/19054.png');
  assert.equal(r.status,504);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('retry-after'),'3');
  for(let i=0;i<100&&!aborted;i++)await sleep(5);assert.equal(aborted,1);assert.equal(renders,0);
  fail=true;r=await fetch(s.url+'/ready/hillshade/qld/15/30258/19054.png');
  assert.equal(r.status,503);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(renders,0);
});

test('finished border requests release acquired terrain if the other state fails',async t=>{
  const acquired=[];let releases=0,renders=0;
  const automaticRelief={datasets:()=>({}),requestMap(){},status:()=>({enabled:true}),close(){},
    async acquireMap(provider){
      acquired.push(provider);
      if(provider==='nsw'){await sleep(10);throw Object.assign(new Error('NSW unavailable'),{status:503});}
      return ()=>{releases++;};
    }};
  const s=await server(t,{automaticRelief,renderer:{stats:{},close(){},render(){renders++;}}},{NSW_CONTOURS_ENABLED:'0'});
  const r=await fetch(s.url+'/ready/hillshade/14/15179/9528.png');
  assert.equal(r.status,503);assert.deepEqual(acquired.sort(),['nsw','qld']);
  assert.equal(releases,1);assert.equal(renders,0);
});

test('disconnecting a finished HTTP request aborts its terrain wait before rendering',async t=>{
  let waiting=false,aborted=false,renders=0;
  const automaticRelief={datasets:()=>({}),requestMap(){},status:()=>({enabled:true}),close(){},
    async acquireMap(_provider,_tile,{signal}){
      waiting=true;
      await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason);},{once:true}));
    }};
  const s=await server(t,{automaticRelief,renderer:{stats:{},close(){},render(){renders++;}}},{NSW_CONTOURS_ENABLED:'0'});
  const request=http.get(s.url+'/ready/hillshade/15/30258/19054.png');request.on('error',()=>{});
  for(let i=0;i<100&&!waiting;i++)await sleep(5);assert.equal(waiting,true);request.destroy();
  for(let i=0;i<100&&!aborted;i++)await sleep(5);assert.equal(aborted,true);assert.equal(renders,0);
});

test('retired Mosaic URLs and saved profiles are unavailable without starting or substituting terrain work',async t=>{
  const calls=[],jobs=[];
  const automaticRelief={
    datasets:()=>Object.fromEntries(['qld','nsw'].map(provider=>[provider,{revision:'survey-1',tiles:`/relief-auto/${provider}/survey-1/{z}/{x}/{y}.png`,minzoom:12,maxzoom:17,bounds:[138,-37.6,159,-9],attribution:'survey'}])),
    requestMap(provider){calls.push(`request:${provider}`);},
    async acquireMap(provider){calls.push(`wait:${provider}`);return ()=>{};},
    async readTile(provider){calls.push(`read:${provider}`);return {data:PNG,immutable:false};},
    changes:()=>({tiles:[]}),status:()=>({source:'survey'}),close(){},
  };
  const dependencies={automaticRelief,nativeZoom:async(_p,tile)=>tile.z,
    renderer:{stats:{},close(){},async render(job){jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);}}};
  Object.defineProperty(dependencies,'mosaicRelief',{get(){assert.fail('The retired relief pipeline must not be constructed or consulted');}});
  const s=await server(t,dependencies,{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const catalog=await (await fetch(s.url+'/api/providers')).json();
  assert.ok(catalog.profiles.every(p=>!p.id.includes('mosaic')));
  assert.ok(catalog.profiles.filter(p=>p.reliefSource).every(p=>p.reliefSource==='survey'));
  const status=await (await fetch(s.url+'/readyz')).json();assert.equal(Object.hasOwn(status,'reliefMosaic'),false);
  const retired=['/relief-auto-mosaic/qld/mosaic-1/16/60516/38108.png','/api/relief/mosaic/changes/qld/a/b'];
  for(const id of ['hillshade-mosaic','hillshade-mosaic-overlay'])retired.push(
    `/${id}/15/30258/19054.png`,`/ready/${id}/15/30258/19054.png`,`/ready/${id}/nsw/15/30065/19647.png`,
    `/raster/${id}/qld/15/30258/19054.png`,`/styles/${id}/qld.json`,`/styles/${id}/auto.json`,`/api/relief?profile=${id}`);
  for(const url of retired)for(const method of ['GET','HEAD'])assert.equal((await fetch(s.url+url,{method})).status,404,`${method} ${url}`);
  assert.deepEqual(calls,[],'legacy requests must not enqueue Compute or use it as a fallback');assert.equal(jobs.length,0);
  assert.equal((await (await fetch(s.url+'/api/relief')).json()).source,'survey');
  for(const id of ['hillshade','hillshade-overlay']) {
    const profile=catalog.profiles.find(p=>p.id===id);assert.ok(profile);
    assert.equal(profile.rasterReady,`${s.url}/ready/${id}/{z}/{x}/{y}.png`);
    for(const provider of ['qld','nsw']) {
      const tile=provider==='qld'?'15/30258/19054':'15/30065/19647';
      assert.equal((await fetch(`${s.url}/ready/${id}/${provider}/${tile}.png`)).status,200);
      assert.ok(calls.includes(`wait:${provider}`));
      if(id==='hillshade-overlay')assert.deepEqual(jobs.at(-1).style.layers.map(l=>l.source),['qtopo-relief']);
    }
  }
});

test('readiness reports rendering and disk faults while liveness stays available', async t => {
  const renderStats = { consecutiveFailures: 3 }, diskStats = { pressure: false, readFailed: false };
  const s = await server(t, { renderer: { stats: renderStats, close() {} }, storage: { stats: diskStats, close() {} } });
  let response = await fetch(s.url + '/readyz');
  assert.equal(response.status, 503);
  assert.equal((await response.json()).health.reasons[0].code, 'render-failures');
  assert.equal((await fetch(s.url + '/healthz')).status, 200);
  renderStats.consecutiveFailures = 0;
  assert.equal((await fetch(s.url + '/readyz')).status, 200);
  diskStats.pressure = true;
  response = await fetch(s.url + '/readyz');
  assert.equal(response.status, 503);
  assert.equal((await response.json()).health.reasons[0].code, 'storage-pressure');
  diskStats.pressure = false;
  assert.equal((await fetch(s.url + '/readyz')).status, 200);
});

test('BC outage cooldown is shared by image, browser and label endpoints without failing readiness', async t => {
  let clock = Date.now(), bcCalls = 0, recovered = false;
  const world = Buffer.from([255,216,255,224,0,0,255,217]);
  const cache = require('../lib/cache').createCache({ now: () => clock, fetchImpl: async url => {
    if (url.includes('openmaps.gov.bc.ca')) {
      bcCalls++;
      return new Response(recovered ? PNG : '<ServiceException>APOLLO license limit</ServiceException>');
    }
    return new Response(world);
  } });
  const s = await server(t, { cache, renderer: { stats: {}, close() {} } },
    { BC_REGIONAL_IMAGERY_ENABLED: '1', NSW_CONTOURS_ENABLED: '0', RELIEF_AUTO_ENABLED: '0' });
  const get = (x, suffix) => fetch(`${s.url}/satellite/best-regional/13/${x}/2784.${suffix}`, { headers: { 'X-QTopo-Priority': '0' } });
  assert.equal((await get(1374, 'img?rawBc=1')).status, 204);
  let response = await get(1375, 'img');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), world);
  assert.match(response.headers.get('cache-control'), /max-age=60\b/);
  assert.deepEqual(await (await get(1376, 'json')).json(), { anchor: [128,128] });
  assert.equal(bcCalls, 3);
  const results = await Promise.all(Array.from({ length: 18 }, (_, i) => get(1374 + i % 3,
    ['img?rawBc=1', 'img?worldFallback=0', 'json'][i % 3])));
  for (let i = 0; i < results.length; i++) {
    assert.equal(results[i].status, i % 3 === 0 ? 204 : 200);
    await results[i].arrayBuffer();
  }
  assert.equal(bcCalls, 3, 'pan, raw browser tiles and label requests do not contact the paused provider');
  response = await fetch(s.url + '/readyz');
  assert.equal(response.status, 200);
  let status = await response.json();
  assert.equal(status.health.ready, true);
  assert.match(status.health.warnings[0].message, /British Columbia/);
  assert.equal(status.cache.providers['satellite-regional-canada'].retryAt, new Date(clock + 60_000).toISOString());
  clock += 60_000; recovered = true;
  response = await get(1374, 'img?rawBc=1');
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
  assert.equal(bcCalls, 4);
  status = await (await fetch(s.url + '/readyz')).json();
  assert.deepEqual(status.health.warnings, []);
  assert.equal(status.cache.providers['satellite-regional-canada'].retryAt, undefined);
});

test('HTTP deadline releases one waiter without dropping a later request for the same tile', async t => {
  let blocked = true;
  const renderer = createRenderer({ renderConcurrency: 1, renderQueueLimit: 4, rasterTTL: 10000, emptyTTL: 1000, renderTimeoutMs: 2000 },
    path.join(__dirname, 'fixtures/render-worker.js'), undefined, {
      read: () => ({ limitBytes: 2048 * 1024 ** 2, currentBytes: (blocked ? 1800 : 64) * 1024 ** 2, workingBytes: (blocked ? 1800 : 64) * 1024 ** 2 }),
    });
  const s = await server(t, { renderer }, { REQUEST_TIMEOUT_SECONDS: '1' });
  const url = s.url + '/raster/qld/13/7578/4746.png';
  const first = fetch(url);
  await sleep(500);
  const second = fetch(url);
  const timedOut = await first;
  assert.equal(timedOut.status, 504); assert.equal(timedOut.headers.get('retry-after'), '3');
  assert.equal(timedOut.headers.get('cache-control'), 'no-store');
  assert.equal(renderer.stats.queued, 1); assert.equal(renderer.stats.cancelledQueued, 0);
  blocked = false;
  assert.equal((await second).status, 200);
  assert.equal(renderer.stats.spawned, 1);
});

test('a sole disconnected HTTP request removes its queued render without starting a worker', async t => {
  const renderer = createRenderer({ renderConcurrency: 1, renderQueueLimit: 4, rasterTTL: 10000, emptyTTL: 1000, renderTimeoutMs: 2000 },
    path.join(__dirname, 'fixtures/render-worker.js'), undefined, {
      read: () => ({ limitBytes: 1024 * 1024 ** 2, currentBytes: 900 * 1024 ** 2, workingBytes: 900 * 1024 ** 2 }),
    });
  const s = await server(t, { renderer });
  const request = http.get(s.url + '/raster/qld/13/7578/4746.png'); request.on('error', () => {});
  for (let i = 0; i < 100 && !renderer.stats.queued; i++) await sleep(5);
  assert.equal(renderer.stats.queued, 1);
  request.destroy();
  for (let i = 0; i < 100 && renderer.stats.queued; i++) await sleep(5);
  assert.equal(renderer.stats.queued, 0); assert.equal(renderer.stats.spawned, 0); assert.equal(renderer.stats.cancelledQueued, 1);
});
test('a failed combined border render uses one job and returns an error without orphan jobs',async t=>{
  let renders=0;
  const s=await server(t,{nativeZoom:async(_p,tile)=>tile.z,renderer:{stats:{},close(){},async render(job){
    renders++;assert.equal(job.kind,'vector');assert.equal(job.style.metadata['qtopo:combined'],true);
    throw new Error('Source render failed');
  }}});
  assert.equal((await fetch(s.url+'/raster/14/15179/9528.png')).status,502);assert.equal(renders,1);
});

const webAction = (s, route, body = {}, headers = actionHeaders) => fetch(s.url + '/api/actions/' + route, { method: 'POST', headers, body: JSON.stringify(body) });
const action = async (s, route, body = {}) => {
  try {
    const data = await requestControl('/' + route, body, s.socket);
    return { status: route === 'tile-test/stop' ? 200 : 202, json: async () => data };
  } catch (error) { return { status: error.status, json: async () => ({ error: error.message }) }; }
};
// Fetch controls the Host header; use HTTP directly to exercise hostile hosts.
const statusWithHeaders = (url, headers) => new Promise((resolve, reject) => {
  http.get(url, { headers }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); }).on('error', reject);
});
async function waitForActions(s, predicate) {
  for (let i = 0; i < 150; i++) {
    const state = await requestControl('/status', undefined, s.socket);
    if (predicate(state)) return state;
    await sleep(20);
  }
  assert.fail('Status action did not reach the expected state');
}

test('browser Vector mode warms a wider raw cache and one adjacent zoom without recursive fetches', async t => {
  const raw = Buffer.from([26, 8, 120, 2, 10, 4, 114, 111, 97, 100]);
  const seen = [];
  const cache = require('../lib/cache').createCache({ fetchImpl: async url => {
    seen.push(new URL(url).pathname.split('/').slice(-3).join('/'));
    return new Response(raw, { headers: { 'Content-Type': 'application/x-protobuf' } });
  } });
  const s = await server(t, { cache, renderer: { stats: {}, close() {} } }, {
    PREFETCH_RADIUS: '1', PREFETCH_CONCURRENCY: '2', NSW_CONTOURS_ENABLED: '0', RELIEF_AUTO_ENABLED: '0',
  });
  const get = (tile, options, query = '') => fetch(s.url + '/vector/qld/' + tile + '.pbf' + query, options);
  // Simulate an internal renderer read and a HEAD probe. Neither may warm peers.
  assert.equal((await get('13/7558/4752', { headers: { 'X-QTopo-Priority': '0' } })).status, 200);
  assert.equal((await get('13/7559/4752', { method: 'HEAD' })).status, 200);
  const status = async () => (await fetch(s.url + '/readyz')).json();
  assert.equal((await status()).prefetch.queued, 0);
  const response = await get('13/7553/4748', undefined, '?region=qld&values=2');
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  let state;
  for (let i = 0; i < 250; i++) {
    state = await status();
    if (state.prefetch.completed === 29 && !state.prefetch.active && !state.prefetch.queued) break;
    await sleep(20);
  }
  assert.equal(state.settings.prefetchRadius, 1);
  assert.equal(state.settings.vectorPrefetchRadius, 2);
  assert.equal(state.prefetch.completed, 29); // Twenty-four neighbours plus one parent and four children.
  assert.equal(state.prefetch.completedZoom, 5);
  assert.equal(seen.slice(3).filter(tile => tile.startsWith('13/')).length, 24);
  assert.ok(seen.includes('12/2374/3776.pbf'));
  assert.ok(seen.includes('14/9496/15106.pbf'));
  assert.ok(seen.includes('13/4748/7555.pbf'), 'the second ring is warmed');
  const upstreamReads = seen.length;
  assert.deepEqual(Buffer.from(await (await get('13/7555/4748')).arrayBuffer()), raw);
  assert.equal(seen.length, upstreamReads, 'foreground requests reuse raw prefetched tiles');
});

test('vector prefetch obeys the radius override, global off switch and zoom toggle', async t => {
  assert.equal(loadConfig({ PREFETCH_RADIUS: '2' }).vectorPrefetchRadius, 3);
  assert.equal(loadConfig({ PREFETCH_RADIUS: '10' }).vectorPrefetchRadius, 10);
  assert.equal(loadConfig({ PREFETCH_RADIUS: '0', VECTOR_PREFETCH_RADIUS: '3' }).vectorPrefetchRadius, 0);
  const reads = [];
  const cache = { stats: {}, async get({ file }) {
    reads.push(file); await atomicWrite(file, Buffer.from([26, 0])); return { path: file };
  } };
  // Disallow an indexed neighbour and ensure it never hits upstream.
  const nativeZoom = async (p, tile) => tile.x === 120263 ? null : tile.z;
  const s = await server(t, { cache, nativeZoom, renderer: { stats: {}, close() {} } }, {
    PREFETCH_RADIUS: '2', VECTOR_PREFETCH_RADIUS: '1', PREFETCH_ZOOM: '0', NSW_CONTOURS_ENABLED: '0', RELIEF_AUTO_ENABLED: '0',
  });
  const res = await fetch(s.url + '/vector/nsw/17/120262/78590.pbf?sparse=1');
  assert.equal(res.status, 200);
  await res.arrayBuffer();
  let state;
  for (let i = 0; i < 250; i++) {
    state = await (await fetch(s.url + '/readyz')).json();
    if (state.prefetch.completed === 8 && !state.prefetch.active && !state.prefetch.queued) break;
    await sleep(20);
  }
  assert.equal(state.prefetch.completed, 8);
  assert.equal(state.prefetch.completedZoom, 0);
  assert.equal(reads.length, 6, 'the request and five native neighbours were read');
  assert.ok(reads.every(file => file.includes('/17/') && !file.includes('/120263/')));
});

test('browser vector tiles repair empty values while native rendering retains raw cached data', async t => {
  // A named, versioned empty layer with an invalid empty Value dictionary entry.
  const raw = Buffer.from([26, 7, 10, 1, 97, 120, 2, 34, 0]);
  let cachedPath;
  const s = await server(t, { cache: { stats: {}, async get({ file }) {
    cachedPath = file; await atomicWrite(file, raw); return { path: file };
  } } });
  const url = s.url + '/vector/qld/17/121026/76203.pbf';
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), raw);
  const response = await fetch(url + '?values=2');
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([26, 9, 10, 1, 97, 120, 2, 34, 2, 32, 0]));
  assert.deepEqual(await fs.readFile(cachedPath), raw, 'the existing upstream cache is preserved');
  const clipped=await fetch(url+'?values=2&excludeContours=152,-28.1,152.1,-28');
  assert.equal(clipped.status,200);assert.deepEqual(Buffer.from(await clipped.arrayBuffer()),Buffer.from([26,9,10,1,97,120,2,34,2,32,0]));
  const twice=await fetch(url+'?values=2&excludeContours=152,-28.1,152.1,-28&excludeContours=152.5,-28.5,153,-28');
  assert.equal(twice.status,200);assert.deepEqual(Buffer.from(await twice.arrayBuffer()),Buffer.from([26,9,10,1,97,120,2,34,2,32,0]));
  assert.deepEqual(await fs.readFile(cachedPath),raw,'study clipping does not replace the shared vector cache');
  assert.equal((await fetch(url+'?excludeContours=bad')).status,400);
  assert.equal((await fetch(url+'?'+Array(9).fill('excludeContours=152,-28.1,152.1,-28').join('&'))).status,400);
  const browserStyle = await (await fetch(s.url + '/styles/qld.json')).json();
  for(const source of Object.values(browserStyle.sources))for(const template of source.tiles||[]) {
    const resource=new URL(template);
    assert.equal(resource.searchParams.get('values'),resource.pathname.startsWith('/vector/qld/')?'2':null,
      'only QLD source tiles need the QLD value repair');
    assert.ok(!resource.searchParams.get('region')?.includes('?'),'overview region queries remain valid');
  }
});
test('explicit QLD Default browser styles preserve queried world overview sources',async t=>{
  const s=await server(t,{}, {NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const saved=require('../styles/readable.json');await require('../lib/profile-files').syncProfile(s.config,saved);
  const response=await fetch(s.url+'/styles/default-no-hillshade/qld.json');assert.equal(response.status,200);
  const style=await response.json(),world=Object.values(style.sources).flatMap(source=>source.tiles||[]).filter(url=>url.includes('/vector/world/'));
  assert.ok(world.length,'Default includes the low-zoom World context');
  for(const template of world) {
    const url=new URL(template);assert.equal(url.searchParams.get('region'),'qld');assert.equal(url.searchParams.has('values'),false);
    assert.equal((template.match(/\?/g)||[]).length,1);
  }
});
test('continuous World source serves unmasked parents but clips from z6', async t => {
  const raw=await fs.readFile(path.join(__dirname,'fixtures/world-canada-overview-z6.pbf'));
  const s=await server(t,{cache:{stats:{},async get({file}) {
    await atomicWrite(file,raw);return {path:file};
  }}},{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const tile=async (z,x,y,query='?region=world&worldOverview=1')=> {
    const reply=await fetch(s.url+`/vector/world/${z}/${x}/${y}.pbf${query}`);
    assert.equal(reply.status,200);return Buffer.from(await reply.arrayBuffer());
  };
  assert.deepEqual(await tile(5,4,10),raw);
  const detailed=await tile(6,9,21);
  assert.notDeepEqual(detailed,raw);
  assert.deepEqual(detailed,await tile(6,9,21,'?region=world'));
});
test('reported QLD tile URL repairs omitted geometry types without replacing or redownloading the source cache', async t => {
  const { qldUntypedTile, features } = require('./fixtures/qld-untyped-tile');
  const { VectorTile } = await import('@mapbox/vector-tile'), { PbfReader } = await import('pbf');
  const raw = qldUntypedTile();
  let cachedPath, downloads = 0;
  const s = await server(t, {
    cache: { stats: {}, async get({ file }) {
      cachedPath = file;
      if (!downloads) { await atomicWrite(file, raw); downloads++; }
      return { path: file };
    } },
    renderer: { stats: {}, close() {}, render() { throw new Error('Vector request cannot require a raster renderer'); } },
  }, { NSW_CONTOURS_ENABLED: '0', RELIEF_AUTO_ENABLED: '0' });
  const url = s.url + '/vector/qld/17/121123/76282.pbf?region=qld&values=2';
  const first = await fetch(url);
  assert.equal(first.status, 200);
  const data = Buffer.from(await first.arrayBuffer()), decoded = new VectorTile(new PbfReader(data));
  for (const [name, type] of features) assert.equal(decoded.layers[name].feature(0).type, type, name);
  const repeat = await fetch(url);
  assert.equal(repeat.status, 200);
  assert.deepEqual(Buffer.from(await repeat.arrayBuffer()), data);
  assert.deepEqual(await fs.readFile(cachedPath), raw);
  assert.equal(downloads, 1);
  const status = await (await fetch(s.url + '/readyz')).json();
  assert.equal(status.vectorTransforms.completed, 1);
  assert.equal(status.vectorTransforms.cacheHits, 1);
  assert.equal(status.vectorTransforms.failed, 0);
  const displayDetail = await fetch(url + '&regionDetail=17');
  assert.equal(displayDetail.status, 200); assert.deepEqual(Buffer.from(await displayDetail.arrayBuffer()), data);
  for (const detail of ['-1', '23', '3.5', '5&regionDetail=6']) assert.equal((await fetch(url + '&regionDetail=' + detail)).status, 400);
});
test('sparse browser requests use NSW coverage without losing native high zooms or fetching missing descendants', async t => {
  const raw = Buffer.from([26, 5, 10, 1, 97, 120, 2]);
  const downloaded = [], indexed = [];
  let indexFailed = false;
  const s = await server(t, {
    nativeZoom: async (_provider, tile) => {
      indexed.push(tile);
      if (indexFailed) throw new Error('Index unavailable');
      if (tile.x === 0) return null;
      // Katoomba stops at 16; parts of NSW have native data through 22.
      return tile.x === 3885674 ? tile.z : Math.min(tile.z, 16);
    },
    cache: { stats: {}, async get({ file, url }) {
      downloaded.push(url); await atomicWrite(file, raw); return { path: file };
    } },
  });
  const missing = await fetch(s.url + '/vector/nsw/17/120262/78590.pbf?sparse=1');
  assert.equal(missing.status, 404, '404 triggers MapLibre ancestor slicing');
  assert.equal((await missing.arrayBuffer()).byteLength, 0);
  assert.match(missing.headers.get('cache-control'), /public, max-age=/);
  assert.equal((await fetch(s.url + '/vector/nsw/22/0/0.pbf?sparse=1')).status, 204, 'empty branches do not fall back');
  assert.equal(downloaded.length, 0, 'known missing tiles never reach the failing upstream');
  for (const tile of ['16/60131/39295', '22/3885674/2440082']) {
    const response = await fetch(s.url + '/vector/nsw/' + tile + '.pbf?sparse=1');
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), raw);
  }
  assert.equal(downloaded.length, 2);
  assert.match(downloaded[1], /tile\/22\/2440082\/3885674\.pbf$/);
  const indexCalls = indexed.length;
  assert.equal((await fetch(s.url + '/vector/nsw/17/120262/78590.pbf')).status, 200);
  assert.equal((await fetch(s.url + '/vector/qld/17/121026/76203.pbf?sparse=1')).status, 200);
  assert.equal(indexed.length, indexCalls, 'native requests and QLD retain their existing behavior');
  indexFailed = true;
  const failed = await fetch(s.url + '/vector/nsw/17/120262/78590.pbf?sparse=1');
  assert.equal(failed.status, 502, 'an unavailable index cannot masquerade as missing coverage');
  assert.equal(failed.headers.get('cache-control'), 'no-store');
  assert.equal(downloaded.length, 4);
});
test('browser sparse overzoom is limited to NSW base sources and leaves contour and raster styles independent', async t => {
  const revision = 'a'.repeat(64), jobs = [];
  const dataset = { revision, tiles: `/contours/nsw/${revision}/{z}/{x}/{y}.pbf`,
    bounds: [140.9, -37.6, 153.7, -28.1], minzoom: 10, maxzoom: 16, attribution: 'NSW' };
  const s = await server(t, {
    contours: { dataset, async refresh() {}, status: () => ({ available: true }), async close() {} },
    nativeZoom: async () => 16,
    renderer: { close() {}, async render(job) { jobs.push(job); await atomicWrite(job.outPath, PNG); } },
  });
  const { syncProfile } = require('../lib/profile-files');
  const nsw = await getStyle(s.config, s.providers.nsw);
  nsw.sources.map = nsw.sources.esri; delete nsw.sources.esri;
  for (const layer of nsw.layers) if (layer.source === 'esri') layer.source = 'map';
  await syncProfile(s.config, { format: 1, id: 'renamed-base', name: 'Renamed base', styles: {
    qld: await getStyle(s.config, s.providers.qld), nsw,
  } });
  await sleep(270);
  for (const profile of ['classic', 'readable', 'mobile', 'renamed-base', 'nsw-2m']) {
    const style = await (await fetch(s.url + `/styles/${profile}/nsw.json`)).json();
    assert.deepEqual(validateStyleMin(style).map(error => error.message), [], profile);
    const base = style.sources[profile === 'renamed-base' ? 'map' : 'esri'];
    assert.equal(base.sparse, true);
    assert.equal(base.maxzoom, 22, 'keep native high-zoom areas available');
    assert.deepEqual(base.tiles, [s.url + '/vector/nsw/{z}/{x}/{y}.pbf?sparse=1']);
    if (profile === 'nsw-2m') {
      const contours = style.sources['nsw-2m-contours'];
      assert.equal(contours.maxzoom, 16);
      assert.equal(contours.sparse, undefined);
      assert.deepEqual(contours.tiles, [s.url + dataset.tiles]);
    }
  }
  assert.equal((await fetch(s.url + '/raster/classic/nsw/17/120262/78590.png')).status, 200);
  assert.equal(jobs[0].style.sources.esri.maxzoom, 16);
  assert.equal(jobs[0].style.sources.esri.sparse, undefined);
  assert.deepEqual(jobs[0].style.sources.esri.tiles, [s.url + '/vector/nsw/{z}/{x}/{y}.pbf']);
  await fetch(s.url + '/raster/readable/nsw/17/120262/78590.png');
  assert.equal(jobs.length,1,'retired Classic and Readable use the same native render and cache identity');
});
test('public status is read-only: web controls are absent even with spoofed proxy headers', async t => {
  let renders = 0;
  const s = await server(t, { renderer: { stats: { active: 0, lastRender: { z:16, x:60500, y:37950 } }, close() {}, async render(job) { renders++; await atomicWrite(job.outPath, PNG); } } }, { ADMIN_ALLOWED_NETWORKS: '' });
  const retained = path.join(s.config.rasterDir, 'v2/retained.png');
  await atomicWrite(retained, PNG);
  for (const route of ['/status', '/status.html', '/status.js', '/status.css', '/readyz', '/STATUS', '/status/']) {
    const response = await fetch(s.url + route);
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    await response.arrayBuffer();
  }
  const data = await (await fetch(s.url + '/readyz')).json();
  assert.equal(data.logsAvailable, false);
  assert.equal(data.flybyAvailable, true);
  assert.equal(data.actions, undefined);
  assert.equal(data.renderer.lastRender, undefined);
  assert.equal((await fetch(s.url + '/api/logs')).status, 403);
  assert.equal((await fetch(s.url + '/api/render-flyby')).status, 200);
  for (const [route, body] of [['tile-test/start', { width: 1, height: 1 }], ['tile-test/stop', {}], ['cache/clear', { confirm: 'clear-rendered-tiles' }]]) {
    assert.equal((await webAction(s, route, body)).status, 404, route);
    assert.equal((await webAction(s, route, body, { ...actionHeaders, 'X-Forwarded-For': '127.0.0.1', 'X-Real-IP': '127.0.0.1' })).status, 404);
  }
  for (const route of ['/api/actions/cache/clear', '/API/ACTIONS/cache/clear', '/api/%61ctions/cache/clear']) {
    for (const method of ['GET', 'POST', 'HEAD', 'OPTIONS']) assert.equal((await fetch(s.url + route, { method })).status, 404);
  }
  assert.deepEqual(await fs.readFile(retained), PNG);
  assert.equal(renders, 0, 'public status and retired controls must not schedule rendering');
  const page = await (await fetch(s.url + '/status')).text();
  assert.doesNotMatch(page, /test-form|cache-clear|Start test|Clear rendered tiles/);
  const script = await (await fetch(s.url + '/status.js')).text();
  assert.doesNotMatch(script, /api\/actions|performAction/);
  for (const route of ['/raster/16/60500/37950.png', '/16/60500/37950.png']) {
    const response = await fetch(s.url + route, { headers: { Origin: 'https://www.gaiagps.com' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
  }
});
test('private logs still require explicit networks and hostnames; local HTTP cannot run actions', async t => {
  const s = await server(t);
  assert.equal((await (await fetch(s.url + '/readyz')).json()).logsAvailable, true);
  assert.equal((await fetch(s.url + '/api/logs')).status, 200);
  for (const headers of [
    { Host: 'attacker.example' }, { Host: '127.0.0.1.attacker.example' },
    { 'X-Forwarded-For': '127.0.0.1' }, { 'X-Forwarded-Host': 'localhost' }, { 'X-Real-IP': '127.0.0.1' },
  ]) assert.equal(await statusWithHeaders(s.url + '/api/logs', headers), 403, JSON.stringify(headers));
  assert.equal((await webAction(s, 'tile-test/stop', {}, { ...actionHeaders, Origin: s.url })).status, 404);
});
test('public previews omit client details, validate cursors and never initiate rendering', async t => {
  let renders = 0;
  const flyby = createRenderFlyby();
  const s = await server(t, { flyby, renderer: { stats: {}, close() {}, render() { renders++; } } }, { ADMIN_ALLOWED_NETWORKS: '' });
  const first = await fetch(s.url + '/api/render-flyby');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.equal(first.headers.get('access-control-allow-origin'), null);
  const cursor = await first.json();
  flyby.publish('/9j/AA==', { z: 16, x: 60500, y: 37950, profile: 'readable', clientIp: '198.51.100.2', requestId: 'private-request', outPath: '/data/private.png' });
  const result = await (await fetch(s.url + '/api/render-flyby?after=0&session=' + cursor.session)).json();
  assert.equal(result.entries.length, 1);
  assert.deepEqual(Object.keys(result.entries[0]).sort(), ['id', 'image', 'priority', 'profile', 'time', 'zoom']);
  for (const query of ['after=-1', 'after=Infinity', 'after=1&after=2', 'session=' + 'a'.repeat(65)]) assert.equal((await fetch(s.url + '/api/render-flyby?' + query)).status, 400);
  for (const headers of [{ Host: 'public.example' }, { 'X-Forwarded-For': '198.51.100.2' }]) assert.equal(await statusWithHeaders(s.url + '/api/render-flyby', headers), 200);
  const status = await (await fetch(s.url + '/readyz')).json();
  assert.equal(status.flybyAvailable, true); assert.equal(status.entries, undefined); assert.equal(renders, 0);
  assert.equal(status.logsAvailable, false);
  assert.equal((await fetch(s.url + '/api/logs')).status, 403);
});
test('a trusted proxy must supply an allowed actual client to read logs, but cannot enable web actions', async t => {
  const s = await server(t, {}, { TRUSTED_PROXIES: '127.0.0.1/32', ADMIN_ALLOWED_NETWORKS: '192.0.2.0/24,2001:db8:1::/64' });
  for (const client of ['192.0.2.42', '2001:db8:1::2']) {
    assert.equal((await fetch(s.url + '/api/logs', { headers: { 'X-Forwarded-For': client } })).status, 200);
  }
  for (const headers of [{}, { 'X-Forwarded-For': '198.51.100.2' }, { 'X-Forwarded-For': '192.0.2.42, 198.51.100.2' }, { 'X-Forwarded-For': 'not-an-address' }]) {
    assert.equal((await fetch(s.url + '/api/logs', { headers })).status, 403);
  }
  assert.equal((await webAction(s, 'cache/clear', { confirm: 'clear-rendered-tiles' }, { ...actionHeaders, 'X-Forwarded-For': '192.0.2.42' })).status, 404);
});
test('local socket controls run one tile test, reject unsafe inputs and stop without aborting accepted tiles', async t => {
  let release, renders = 0;
  const blocked = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const s = await server(t, { renderer: { close() {}, async render(job) { renders++; await blocked; await atomicWrite(job.outPath, PNG); } } });
  assert.equal((await action(s, 'tile-test/start', { url: 'http://other-server/' })).status, 400);
  assert.equal((await action(s, 'tile-test/start', { width: 1000 })).status, 400);
  assert.equal((await action(s, 'tile-test/start', { z: 19 })).status, 400);
  assert.equal((await action(s, 'tile-test/start', { width: 3, height: 2, concurrency: 2 })).status, 202);
  assert.equal((await action(s, 'tile-test/start')).status, 409);
  assert.equal((await action(s, 'cache/clear', { confirm: 'clear-rendered-tiles' })).status, 409);
  for (let i = 0; i < 100 && renders < 2; i++) await sleep(10);
  assert.equal(renders, 2);
  assert.equal((await action(s, 'tile-test/stop')).status, 200);
  release();
  const state = await waitForActions(s, value => value.test.phase === 'stopped');
  assert.equal(state.test.result.succeeded, 2); assert.equal(state.test.result.failed, 0);
  assert.equal(state.test.result.skipped, 4); assert.equal(renders, 2);
  assert.equal((await action(s, 'tile-test/start', { width: 1, height: 1 })).status, 202);
  const completed = await waitForActions(s, value => value.test.phase === 'complete');
  assert.equal(completed.test.result.succeeded, 1);
  assert.equal(completed.test.result.serverCacheHits, 1);
});
test('cache clearing waits for metatile siblings, gates new requests and preserves downloads, user files and symlink targets', async t => {
  let active = 1, output;
  const s = await server(t, { renderer: { get stats() { return { active, queued: 0 }; }, close() {}, async render(job) { output = job.outPath; await atomicWrite(output, PNG); } } });
  await (await fetch(s.url + '/raster/16/60500/37950.png')).arrayBuffer();
  const retained = [path.join(s.config.vectorDir, 'v2/qld/test.pbf'), path.join(s.config.rasterDir, 'v2/readme.txt'), path.join(s.config.resourceDir, 'v2/sprite.png'), path.join(s.config.rasterDir, 'outside.png')];
  for (const file of retained) await atomicWrite(file, PNG);
  const root = path.join(s.config.rasterDir, 'v2');
  await atomicWrite(path.join(root, 'old.png'), PNG);
  await atomicWrite(path.join(root, 'old.png.empty'), 'empty');
  await fs.symlink(s.config.resourceDir, path.join(root, 'linked-resources'));
  assert.equal((await action(s, 'cache/clear')).status, 400);
  const started = await action(s, 'cache/clear', { confirm: 'clear-rendered-tiles' });
  assert.equal(started.status, 202);
  assert.equal((await started.json()).clearing.phase, 'waiting');
  await fs.access(output);
  assert.equal((await action(s, 'cache/clear', { confirm: 'clear-rendered-tiles' })).status, 409);
  assert.equal((await action(s, 'tile-test/start')).status, 409);
  const gated = await fetch(s.url + '/raster/16/60501/37950.png');
  assert.equal(gated.status, 503); assert.equal(gated.headers.get('retry-after'), '3');
  active = 0;
  const done = await waitForActions(s, value => value.clearing.phase === 'done');
  assert.equal(done.clearing.removed, 2);
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  await assert.rejects(fs.access(path.join(root, 'old.png.empty')), { code: 'ENOENT' });
  for (const file of retained) assert.deepEqual(await fs.readFile(file), PNG);
  assert.equal((await fs.lstat(path.join(root, 'linked-resources'))).isSymbolicLink(), true);
  assert.equal((await (await fetch(s.url + '/readyz')).json()).prefetch.paused, false);
  assert.equal((await fetch(s.url + '/raster/16/60500/37950.png')).status, 200);
});
test('status log endpoint returns only new application messages and rejects invalid cursors', async t => {
  const s = await server(t);
  const cursor = logger.read();
  logger.log('TEST', 'Log panel message <plain text>');
  const response = await fetch(`${s.url}/api/logs?after=${cursor.next}&session=${cursor.session}`);
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  assert.equal(result.entries.length, 1); assert.match(result.entries[0].line, /Log panel message <plain text>/);
  assert.equal((await (await fetch(`${s.url}/api/logs?after=${result.next}&session=${result.session}`)).json()).entries.length, 0);
  assert.equal((await fetch(s.url + '/api/logs?after=-1')).status, 400);
  assert.equal((await fetch(s.url + '/api/logs?after=1&after=2')).status, 400);
});
test('browser preview loads its MapLibre module from an existing JavaScript asset', async t => {
  const s = await server(t);
  const html = await (await fetch(s.url + '/')).text();
  const script = html.match(/<script\b[^>]*type="module"[^>]*src="([^"]+\/(?:review\.mjs|viewer\.js))"[^>]*>/);
  assert.ok(script, 'viewer entry script is present');
  assert.match(script[0], /type="module"/);
  const viewer = await fetch(new URL(script[1], s.url));
  assert.equal(viewer.status, 200);
  const imported = (await viewer.text()).match(/import \* as maplibregl from ['"]([^'"]+)['"]/);
  assert.ok(imported, 'MapLibre is explicitly imported');
  const library = await fetch(new URL(imported[1], viewer.url));
  assert.equal(library.status, 200);
  assert.match(library.headers.get('content-type'), /javascript/);
});
test('World font routes compose official individual fonts and preserve Unicode fallback in automatic styles',async t=>{
  const {fields,message,encode,varint}=require('../lib/vector-values'),calls=[];
  const make=(name,range,id)=>message(10,Buffer.concat([message(10,Buffer.from(name)),message(18,Buffer.from(range)),
    message(26,Buffer.concat([encode(8),encode(id),message(18,Buffer.from(name)),Buffer.from([24,1,32,1,40,0,48,0,56,5])]))]));
  const cache={stats:{},close(){},async get(options){calls.push(options);const name=decodeURIComponent(new URL(options.url).pathname.split('/').at(-2));
    if(name==='Unavailable')throw Object.assign(new Error('Upstream unavailable'),{status:502});
    await atomicWrite(options.file,make(name,'0-255',name==='Primary'?65:66));return {path:options.file,empty:false};
  }};
  const s=await server(t,{cache},{RELIEF_AUTO_ENABLED:'0',NSW_CONTOURS_ENABLED:'0'});
  const url='/resources/world/fonts/Primary%2CFallback/0-255.pbf';
  const response=await fetch(s.url+url);assert.equal(response.status,200);assert.equal(response.headers.get('access-control-allow-origin'),'*');
  const result=Buffer.from(await response.arrayBuffer()),ids=fields(fields(result)[0].body).filter(f=>f.key===26).map(f=>varint(fields(f.body).find(v=>v.key===8).body,{pos:0}));
  assert.deepEqual(ids,[65,66]);assert.equal(calls.length,2);assert.ok(calls.every(call=>call.allowEmpty===false&&!call.url.includes('%2C')));
  for(const route of [url,'/resources/auto/fonts/world__Primary%2Cworld__Fallback/0-255.pbf']) {
    const cached=await fetch(s.url+route);assert.equal(cached.status,200);assert.deepEqual(Buffer.from(await cached.arrayBuffer()),result);
  }
  assert.equal(calls.length,2,'direct and namespaced font stacks share the same composed cache');
  const unchanged=await fetch(s.url+'/resources/qld/fonts/Primary%2CFallback/0-255.pbf');assert.equal(unchanged.status,200);
  assert.match(calls.at(-1).url,/Primary%2CFallback/,'state font routing is unchanged');
  assert.equal((await fetch(s.url+'/resources/world/fonts/Primary%2CUnavailable/0-255.pbf')).status,502,'remote failures cannot be hidden behind the primary font');
  assert.equal((await fetch(s.url+'/resources/world/fonts/'+Array(9).fill('Primary').join('%2C')+'/0-255.pbf')).status,400);
});

test('QLD city fonts use NSW resources while other QLD labels retain their original publisher in standalone and automatic maps', async t => {
  const calls = [], cache = { stats: {}, async get(options) {
    calls.push(options); await atomicWrite(options.file, Buffer.from('glyph fixture')); return { path: options.file, empty: false };
  } };
  const s = await server(t, { cache }, { RELIEF_AUTO_ENABLED: '0', NSW_CONTOURS_ENABLED: '0' });
  for (const provider of ['qld', 'auto']) {
    const style = await (await fetch(s.url + `/styles/default/${provider}.json`)).json();
    const city = style.layers.find(layer => layer['source-layer'] === 'Populated Place' && /\/label\/City Large Scale$/.test(layer.id));
    const other = style.layers.find(layer => layer['source-layer'] !== 'Populated Place' && layer.layout?.['text-font']?.[0]?.startsWith('qld__'));
    assert.ok(city && other); assert.deepEqual(city.layout['text-font'], ['nsw__Public Sans Bold']);
    for (const [layer, expected] of [[city, 'nsw'], [other, 'qld']]) {
      const url = style.glyphs.replace('{fontstack}', encodeURIComponent(layer.layout['text-font'].join(','))).replace('{range}', '0-255');
      const response = await fetch(url.startsWith('http') ? url : s.url + url);
      assert.equal(response.status, 200); await response.arrayBuffer();
      const request = calls.at(-1);
      assert.equal(request.provider, expected);
      assert.ok(request.url.startsWith(s.providers[expected].resourceBase + '/fonts/'));
      assert.ok(!request.url.includes('__'), 'namespace is resolved locally, not sent as part of the upstream font name');
    }
  }
});

test('public map endpoints support cross-origin clients without allowing cross-origin status or log reads', async t => {
  const s = await server(t, { renderer: { close() {}, async render(job) { await atomicWrite(job.outPath, PNG); } } });
  const headers = { Origin: 'https://www.gaiagps.com' };
  for (const route of ['/raster/qld/3/7/4.png', '/styles/qld.json', '/api/providers', '/fonts/Open%20Sans%20Regular,Arial%20Unicode%20MS%20Regular/0-255.pbf', '/fonts/Open%20Sans%20Regular,Arial%20Unicode%20MS%20Regular/8192-8447.pbf',
    '/resources/qld/fonts/Open%20Sans%20Regular,Arial%20Unicode%20MS%20Regular/0-255.pbf', '/resources/nsw/fonts/Open%20Sans%20Regular,Arial%20Unicode%20MS%20Regular/0-255.pbf']) {
    const result = await fetch(s.url + route, { headers });
    assert.equal(result.status, 200); assert.equal(result.headers.get('access-control-allow-origin'), '*');
    assert.equal(result.headers.get('access-control-allow-credentials'), null);
    await result.arrayBuffer();
  }
  const preflight = await fetch(s.url + '/raster/3/7/4.png', { method: 'OPTIONS', headers: { ...headers, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'If-None-Match' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, HEAD, OPTIONS');
  assert.match(preflight.headers.get('access-control-allow-headers'), /If-None-Match/);
  const invalid = await fetch(s.url + '/raster/qld/3/99/0.png', { headers });
  assert.equal(invalid.status, 400); assert.equal(invalid.headers.get('access-control-allow-origin'), '*');
  for (const route of ['/readyz', '/api/logs']) {
    const result = await fetch(s.url + route, { headers });
    assert.equal(result.headers.get('access-control-allow-origin'), null); await result.arrayBuffer();
  }
  const ordinary = await fetch(s.url + '/raster/13/7578/4746.png', { headers });
  const short = await fetch(s.url + '/13/7578/4746.png', { headers });
  assert.equal(short.status, 200); assert.equal(short.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(Buffer.from(await short.arrayBuffer()), Buffer.from(await ordinary.arrayBuffer()));
});
test('reject malformed coordinates and unknown providers before work is scheduled', async t => {
  const s = await server(t, { renderer: { render() { assert.fail('must not render'); }, close() {} } });
  for (const p of ['/raster/qld/3/8/0.png', '/vector/qld/NaN/0/0.pbf', '/raster/nsw/-1/0/0.png', '/raster/qld/1.5/0/0.png', '/vector/nsw/23/0/0.pbf']) assert.equal((await fetch(s.url + p)).status, 400);
  assert.equal((await fetch(s.url + '/raster/nope/2/1/1.png')).status, 404);
});
test('render failure is retryable, uncached and cannot become a long-lived blank map', async t => {
  let attempts = 0;
  const s = await server(t, { renderer: { close() {}, async render(job) {
    attempts++; if (attempts === 1) throw new Error('temporary renderer failure');
    await atomicWrite(job.outPath, PNG);
  } } });
  const url = s.url + '/raster/13/7551/4724.png';
  const failed = await fetch(url); assert.equal(failed.status, 502); assert.equal(failed.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(url)).status, 200); assert.equal((await fetch(url)).status, 200); assert.equal(attempts, 2);
  const response = await fetch(s.url + '/readyz'), status = await response.json();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(status.requests.errors, 1); assert.equal(status.requests.completed, 2);
  assert.equal(status.requests.hits, 1); assert.equal(status.requests.misses, 1);
  assert.equal(status.requests.active, 0); assert.equal(status.styles.loads, 5);
  assert.equal((await fetch(s.url + '/status')).status, 200);
});
test('editing a style invalidates raster cache without touching the existing user file', async t => {
  const paths = [];
  const s = await server(t, { renderer: { close() {}, async render(job) { paths.push(job.outPath); await atomicWrite(job.outPath, PNG); } } }, {DEFAULT_PROFILE:'size-2x'});
  const url = s.url + '/raster/qld/3/7/4.png';
  await fetch(url);
  const style = JSON.parse(await fs.readFile(s.config.stylePath)); style.layers[0].paint['fill-color'] = '#abcdef';
  await fs.writeFile(s.config.stylePath, JSON.stringify(style));
  await fetch(url); assert.equal(paths.length, 2); assert.notEqual(paths[0], paths[1]);
  assert.equal(JSON.parse(await fs.readFile(s.config.stylePath)).layers[0].paint['fill-color'], '#abcdef');
});
test('expired raster tiles are regenerated before delivery and never served stale on failure', async t => {
  let file, fail = false, renders = 0;
  const s = await server(t, { renderer: { close() {}, async render(job) {
    renders++; file = job.outPath;
    if (fail) throw new Error('upstream unavailable');
    await atomicWrite(file, PNG);
  } } });
  const url = s.url + '/raster/qld/3/7/4.png';
  assert.equal((await fetch(url)).status, 200);
  await fs.utimes(file, new Date(0), new Date(0)); fail = true;
  const failed = await fetch(url);
  assert.equal(failed.status, 502); assert.equal(failed.headers.get('cache-control'), 'no-store');
  fail = false;
  assert.equal((await fetch(url)).status, 200); assert.equal(renders, 3);
});
test('styles resolve provider tiles, fonts, sprites and attribution consistently', async t => {
  const s = await server(t);
  for (const p of Object.values(s.providers)) {
    const style = await getStyle(s.config, p);
    for (const scaled of [style, renderStyle(style, 1.4, p.id === 'qld')]) {
      assert.deepEqual(validateStyleMin(scaled).map(e => e.message), [], p.id);
    }
    const absolute = absoluteStyle(style, 'https://maps.example.test');
    assert.ok(Object.values(absolute.sources).every(src => src.tiles[0].startsWith('https://maps.example.test/')));
  }
  const response = await fetch(s.url + '/styles/nsw.json'); const style = await response.json();
  assert.ok(style.glyphs.includes('/resources/nsw/fonts/')); assert.ok(style.sprite.includes('/resources/nsw/sprites/'));
  assert.equal(style.layers[0].type, 'background');
  assert.deepEqual(renderStyle(style, 1, false).layers.filter(l => l.type === 'background'), style.layers.filter(l => l.type === 'background'));
  assert.equal((await fetch(s.url + '/tiles_raster/3/7/4.png', { redirect: 'manual' })).status, 308);
  assert.equal((await fetch(s.url + '/api/providers')).status, 200);
  assert.equal((await fetch(s.url + '/healthz')).status, 200);
  assert.equal((await fetch(s.url + '/assets/images/error.png')).status, 200);
});
test('discovery and prefetch stop at 18 while explicit legacy raster requests retain compatibility', async t => {
  const jobs = [];
  const s = await server(t, {
    nativeZoom: async () => 16,
    renderer: { stats: {}, close() {}, async render(job) {
      jobs.push(job); for (const output of job.outputs || [job]) await atomicWrite(output.outPath, PNG);
    } },
  }, { PREFETCH_RADIUS: '1', PREFETCH_ZOOM: '1' });
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.automatic.maxzoom, 18);
  assert.deepEqual(Object.fromEntries(catalog.providers.map(p => [p.id, p.maxzoom])), { qld: 18, nsw: 18, 'nsw-topo': 16, vic: 18, 'tas-topo': 18, 'sa-topo': 18, canada: 18, world: 18 });
  assert.equal(s.providers.qld.maxzoom, 19, 'upstream capabilities are independent of the advertised map range');
  assert.equal(s.providers.nsw.maxzoom, 22);
  for (const route of ['/raster/qld/19/484992/303744.png', '/raster/19/484992/303744.png',
    '/raster/nsw/19/481048/314360.png', '/raster/qld/18/242496/151872.png']) {
    assert.equal((await fetch(s.url + route)).status, 200, route);
  }
  let state;
  for (let i = 0; i < 150; i++) {
    state = await (await fetch(s.url + '/readyz')).json();
    if (state.prefetch.completed > 0 && !state.prefetch.queued && !state.prefetch.active) break;
    await sleep(20);
  }
  assert.equal(state.prefetch.queued + state.prefetch.active, 0);
  const background = jobs.filter(job => job.priority > 0);
  assert.ok(background.length > 0);
  assert.ok(background.every(job => job.z <= 18), 'neighbours and zoom prefetch cannot exceed the advertised limit');
  assert.ok(background.some(job => job.z === 17), 'zooming out remains prefetched at the upper limit');
  assert.ok(jobs.some(job => job.priority === 0 && job.z === 19), 'legacy explicit requests remain accepted');
});
test('NSW source imagery passes through the conversion queue and never the vector downloader', async t => {
  const calls = [], jobs = [];
  const s = await server(t, {
    nativeZoom: async (_provider, tile) => tile.z,
    cache: { stats: {}, async get(opts) { calls.push(opts); return { path: '/example/source.jpeg', empty: false }; } },
    renderer: { close() {}, async render(job) { jobs.push(job); await atomicWrite(job.outPath, PNG); } },
  });
  assert.equal((await fetch(s.url + '/raster/nsw-topo/10/938/610.png')).status, 200);
  assert.equal(calls[0].kind, 'image'); assert.match(calls[0].url, /tile\/10\/610\/938/);
  assert.equal(jobs[0].kind, 'image'); assert.equal(jobs[0].size, 256); assert.equal(jobs[0].inputPath, '/example/source.jpeg');
});
test('NSW grid outputs stay isolated when neighbouring tiles have different native zooms', async t => {
  const jobs = [];
  const s = await server(t, {
    nativeZoom: async (_provider, tile) => tile.x % 2 ? 12 : 16,
    renderer: { close() {}, async render(job) { jobs.push(job); await atomicWrite(job.outPath, PNG); } },
  });
  assert.equal((await fetch(s.url + '/raster/nsw/16/60000/39000.png')).status, 200);
  assert.equal((await fetch(s.url + '/raster/nsw/16/60001/39000.png')).status, 200);
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs[0].layout, jobs[1].layout);
  assert.notEqual(jobs[0].renderKey, jobs[1].renderKey);
  assert.deepEqual(jobs[0].outputs.map(t => t.x), [60000, 60000]);
  assert.deepEqual(jobs[1].outputs.map(t => t.x), [60001, 60001]);
  assert.notEqual(jobs[0].styleKey, jobs[1].styleKey);
});
test('request focus uses trusted client IPs and cache hits update existing render interests', async t => {
  const seen = [];
  const s = await server(t, { renderer: { close() {}, async render(job, interest) {
    seen.push(interest); await atomicWrite(job.outPath, PNG);
  } } }, { TRUSTED_PROXIES: '127.0.0.1/32', REQUEST_PAN_THRESHOLD: '3' });
  const get = (tile, client) => fetch(s.url + '/raster/qld/' + tile + '.png', { headers: { 'X-Forwarded-For': client } });
  assert.equal((await get('13/7578/4746', '192.0.2.1')).status, 200);
  assert.equal((await get('14/15156/9492', '192.0.2.1')).status, 200);
  assert.equal((await get('13/7579/4746', '192.0.2.2')).status, 200);
  assert.deepEqual(seen.map(interest => interest.score()), [0, 2, 2]);
  assert.equal((await get('13/7578/4746', '192.0.2.1')).status, 200);
  assert.equal(seen.length, 3, 'the final request is a cache hit');
  assert.deepEqual(seen.map(interest => interest.score()), [2, 0, 2]);
  const status = await (await fetch(s.url + '/readyz')).json();
  assert.equal(status.settings.requestPanThreshold, 3);
  assert.doesNotMatch(JSON.stringify(status), /192\.0\.2\.[12]|7578|15156/);
});

test('untrusted forwarded addresses cannot split one client into separate focus buckets', async t => {
  const seen = [];
  const s = await server(t, { renderer: { close() {}, async render(job, interest) {
    seen.push(interest); await atomicWrite(job.outPath, PNG);
  } } });
  await fetch(s.url + '/raster/qld/13/7578/4746.png', { headers: { 'X-Forwarded-For': '192.0.2.1' } });
  await fetch(s.url + '/raster/qld/14/15156/9492.png', { headers: { 'X-Forwarded-For': '192.0.2.2' } });
  assert.deepEqual(seen.map(interest => interest.score()), [0, 2]);
});

test('cancellation during live profile discovery releases the request without starting render work', async t => {
  let started, release, renders = 0;
  const began = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const s = await server(t, { renderer: { close() {}, async render(job) {
    renders++; await atomicWrite(job.outPath, PNG);
  } } });
  const readdir = fs.readdir;
  t.mock.method(fs, 'readdir', async (...args) => {
    if (args[0] === s.config.profileDir) { started(); await gate; }
    return readdir(...args);
  });
  // Let the catalog's 250 ms freshness window expire so this request rescans.
  await sleep(260);
  const request = http.get(s.url + '/raster/qld/13/7578/4746.png');
  request.on('error', () => {});
  const closed = new Promise(resolve => request.once('close', resolve));
  await began;
  request.destroy(); await closed;
  // Observe the close before allowing discovery to return.
  let status;
  for (let i = 0; i < 100; i++) {
    status = await (await fetch(s.url + '/readyz')).json();
    if (status.requests.disconnected === 1) break;
    await sleep(5);
  }
  assert.equal(status.requests.disconnected, 1);
  assert.equal(status.requests.active, 0);
  release();
  await fetch(s.url + '/api/providers'); // Wait for the shared scan to settle.
  status = await (await fetch(s.url + '/readyz')).json();
  assert.equal(status.requests.active, 0);
  assert.equal(status.prefetch.requests, 0);
  assert.equal(renders, 0);
});

test('client cancellation before or during delivery counts one disconnect without an HTTP error stack', async t => {
  for (const stage of ['rendering', 'delivery']) {
    let started, release;
    const began = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    t.after(() => release());
    const s = await server(t, { renderer: { close() {}, async render(job) {
      started();
      if (stage === 'rendering') await gate;
      await atomicWrite(job.outPath, stage === 'delivery' ? Buffer.concat([PNG, Buffer.alloc(16 * 1024 * 1024)]) : PNG);
    } } });
    const cursor = logger.read();
    const request = http.get(s.url + '/raster/qld/13/7578/4746.png', response => {
      response.once('data', () => response.destroy());
    });
    request.on('error', () => {});
    const closed = new Promise(resolve => request.once('close', resolve));
    await began;
    if (stage === 'rendering') request.destroy();
    await closed; release();
    let status;
    for (let i = 0; i < 100; i++) {
      status = await (await fetch(s.url + '/readyz')).json();
      if (status.requests.disconnected === 1 && status.prefetch.requests === 0) break;
      await sleep(5);
    }
    // Give sendFile's deferred close callback a chance to settle as well.
    await sleep(20);
    assert.equal(status.requests.disconnected, 1);
    assert.equal(status.requests.errors, 0);
    assert.equal(status.requests.active, 0);
    const logs = logger.read(cursor.next, cursor.session).entries.map(entry => entry.line).join('\n');
    assert.match(logs, /Disconnected:/);
    assert.doesNotMatch(logs, /\[HTTP\]/);
    assert.equal((await fetch(s.url + '/healthz')).status, 200);
  }
});

test('a transport-style error from a renderer is still reported while the client is connected', async t => {
  const s = await server(t, { renderer: { close() {}, async render() {
    throw Object.assign(new Error('fixture renderer write failed'), { code: 'EPIPE' });
  } } });
  const cursor = logger.read();
  assert.equal((await fetch(s.url + '/raster/qld/13/7578/4746.png')).status, 502);
  const logs = logger.read(cursor.next, cursor.session).entries.map(entry => entry.line).join('\n');
  assert.match(logs, /\[HTTP\].*fixture renderer write failed/);
});

test('configuration and ArcGIS tile order are explicit', () => {
  assert.equal(loadConfig({}).tilePx, 1024);
  assert.equal(loadConfig({ TILE_PX: '512' }).tilePx, 512);
  assert.equal(loadConfig({ PNG_COMPRESSION_LEVEL: '6' }).pngCompression, 6);
  assert.throws(() => loadConfig({ PNG_COMPRESSION_LEVEL: '10' }), /PNG_COMPRESSION_LEVEL/);
  assert.throws(() => loadConfig({ UPSTREAM_CONCURRENCY: '0' }), /UPSTREAM_CONCURRENCY/);
  assert.equal(loadConfig({ PREFETCH_RADIUS: '0' }).prefetchRadius, 0);
  assert.equal(loadConfig({ PREFETCH_RADIUS: '3' }).prefetchRadius, 3);
  assert.equal(loadConfig({ PREFETCH_RADIUS: '10' }).prefetchRadius, 10);
  assert.equal(loadConfig({}).requestPanThreshold, 8);
  assert.equal(loadConfig({ REQUEST_PAN_THRESHOLD: '3' }).requestPanThreshold, 3);
  assert.throws(() => loadConfig({ REQUEST_PAN_THRESHOLD: '0' }), /REQUEST_PAN_THRESHOLD/);
  assert.throws(() => loadConfig({ REQUEST_PAN_THRESHOLD: '1.5' }), /REQUEST_PAN_THRESHOLD/);
  for (const radius of ['-1', '1.5', '11', 'Infinity', 'invalid']) {
    assert.throws(() => loadConfig({ PREFETCH_RADIUS: radius }), /PREFETCH_RADIUS must be an integer between 0 and 10/);
  }
  assert.equal(loadConfig({ RENDER_CONCURRENCY: '8' }).prefetchConcurrency, 7);
  assert.equal(loadConfig({}).renderConcurrency, 8);
  assert.equal(loadConfig({}).prefetchConcurrency, 7);
  assert.equal(loadConfig({ RENDER_CONCURRENCY: '20' }).renderConcurrency, 20);
  assert.equal(loadConfig({ RENDER_CONCURRENCY: '24' }).prefetchConcurrency, 23);
  assert.equal(loadConfig({ RENDER_CONCURRENCY: '24', PREFETCH_CONCURRENCY: '24' }).prefetchConcurrency, 23);
  assert.throws(() => loadConfig({ RENDER_CONCURRENCY: '25' }), /RENDER_CONCURRENCY/);
  assert.throws(() => loadConfig({ PREFETCH_CONCURRENCY: '25' }), /PREFETCH_CONCURRENCY/);
  assert.equal(loadConfig({ RENDER_CONCURRENCY: '8', PREFETCH_CONCURRENCY: '3' }).prefetchConcurrency, 3);
  assert.equal(loadConfig({ RENDER_CONCURRENCY: '2', PREFETCH_CONCURRENCY: '8' }).prefetchConcurrency, 1);
  assert.equal(loadConfig({ PREFETCH_ZOOM: '0' }).prefetchZoom, false);
  assert.throws(() => loadConfig({ TILE_PX: '300' }), /TILE_PX/);
  assert.throws(() => loadConfig({ RENDER_CONCURRENCY: '-1' }), /RENDER_CONCURRENCY/);
  const config = loadConfig({ DATA_DIR: '/tmp/example', TILE_PX: '256', LABEL_SCALE: '1.4' });
  const p = createProviders(config); assert.match(tileURL(p.nsw, 13, 7551, 4724), /13\/4724\/7551\.pbf$/);
  assert.equal(parseTile({ z: '3', x: '8', y: '0' }), null);
  assert.notEqual(styleRevision({}, config, p.qld), styleRevision({}, { ...config, tilePx: 512 }, p.qld));
});

test('startup tuning is validated and reported as the effective running configuration', async t => {
  const values = { RENDER_MEMORY_GUARD: '0', RENDER_MEMORY_HEADROOM_MB: '256', RENDER_MEMORY_HEADROOM_PERCENT: '10',
    RENDER_MEMORY_INITIAL_WORKER_MB: '300', RENDER_WORKER_MAX_RSS_MB: '512', REQUEST_REPRIORITIZE: '0', REQUEST_PAN_THRESHOLD: '4', PREFETCH_PREEMPT: '0' };
  const s = await server(t, {}, values);
  const { settings } = await (await fetch(s.url + '/readyz')).json();
  assert.equal(settings.renderMemoryGuard, false);
  assert.equal(settings.renderMemoryHeadroomMb, 256);
  assert.equal(settings.renderMemoryHeadroomPercent, 10);
  assert.equal(settings.renderMemoryInitialWorkerMb, 300);
  assert.equal(settings.renderWorkerMaxRssMb, 512);
  assert.equal(settings.requestReprioritize, false);
  assert.equal(settings.requestPanThreshold, 4);
  assert.equal(settings.prefetchPreempt, false);
  for (const name of ['RENDER_MEMORY_GUARD', 'REQUEST_REPRIORITIZE', 'PREFETCH_PREEMPT']) {
    assert.throws(() => loadConfig({ [name]: '2' }), new RegExp(name));
  }
  for (const [name, value] of [['RENDER_MEMORY_HEADROOM_MB', '-1'], ['RENDER_MEMORY_HEADROOM_PERCENT', '51'], ['RENDER_MEMORY_INITIAL_WORKER_MB', '127']]) {
    assert.throws(() => loadConfig({ [name]: value }), new RegExp(name));
  }
});
test('the existing Gaia URL selects QLD and NSW vector rendering and combines offshore and border tiles', async t => {
  const calls = [], jobs = [];
  const s = await server(t, {
    nativeZoom: async (_provider, tile) => Math.min(tile.z, 16),
    cache: { stats: {}, async get(opts) { calls.push(opts); return { path: '/example/source.jpeg', empty: false }; } },
    renderer: { close() {}, async render(job) { jobs.push(job); await atomicWrite(job.outPath, PNG); } },
  });
  const { regionCoverage } = require('../lib/vector-regions');
  assert.deepEqual(regionCoverage({ z: 13, x: 7553, y: 4748 }, { buffer: 4 }), { region: 'qld', regions: ['qld'] }, 'interior fixture includes padding and neighbouring render footprints');
  assert.equal((await fetch(s.url + '/raster' + QLD_INTERIOR_TILE)).status, 200);
  assert.equal(jobs.at(-1).kind, 'vector'); assert.equal(calls.length, 0);
  assert.equal((await fetch(s.url + '/raster/qld' + QLD_INTERIOR_TILE)).status, 200);
  assert.equal(jobs.length, 2, 'automatic cartography has a separate cache from standalone QLD');
  // The native Seas footprint owns coastal water; exercise its actual outer edge.
  const coast = '/13/7662/4560.png';
  assert.deepEqual(regionCoverage({z:13,x:7662,y:4560},{buffer:4}),{region:'border',regions:['qld','world']});
  assert.equal((await fetch(s.url + '/raster' + coast)).status, 200);
  const coastalJob = jobs.at(-1);
  assert.equal(coastalJob.style.metadata['qtopo:combined'], true);
  assert.ok(Object.keys(coastalJob.style.sources).some(id => id.startsWith('qld:')));
  assert.ok(Object.keys(coastalJob.style.sources).some(id => id.startsWith('world:')));
  assert.equal((await fetch(s.url + '/raster/qld' + coast)).status, 200);
  assert.notEqual(jobs.at(-1).outPath, coastalJob.outPath, 'a QLD-only request cannot reuse a coastal composite');
  const coastalRenders = jobs.length;
  assert.equal((await fetch(s.url + '/raster' + coast)).status, 200);
  assert.equal(jobs.length, coastalRenders, 'the complete coastal composite keeps its own reusable cache');
  assert.equal((await fetch(s.url + '/raster/13/7516/4911.png')).status, 200);
  assert.equal(jobs.at(-1).kind, 'vector'); assert.equal(jobs.at(-1).size, 1024);
  assert.match(jobs.at(-1).style.glyphs, /resources\/auto\/fonts/);
  assert.ok(jobs.at(-1).style.sources['nsw:esri'].tiles[0].includes('/vector/nsw/'));
  assert.equal(calls.length, 0, 'automatic maps must never download pre-rendered map sheets');
  assert.equal((await fetch(s.url + '/raster/18/240524/157180.png')).status, 200);
  assert.equal(jobs.at(-1).z, 18, 'keep requested camera zoom');
  assert.equal(jobs.at(-1).style.sources['nsw:esri'].maxzoom, 16, 'use the indexed NSW vector parent without reducing other providers');
  const count = jobs.length;
  await fetch(s.url + '/raster/13/7516/4911.png'); assert.equal(jobs.length, count, 'automatic tiles are cached');
  assert.equal((await fetch(s.url + '/raster/14/15179/9528.png')).status, 200);
  assert.equal(jobs.at(-1).kind, 'vector'); assert.equal(jobs.at(-1).style.metadata['qtopo:combined'],true);
  assert.ok(Object.keys(jobs.at(-1).style.sources).some(id=>id.startsWith('qld:')));
  assert.ok(Object.keys(jobs.at(-1).style.sources).some(id=>id.startsWith('nsw:')));
  assert.equal(calls.length, 0);
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.automatic.raster, s.url + '/raster/{z}/{x}/{y}.png');
});

test('automatic raster keeps vector cartography and an opaque ground across every regional footprint',async t=>{
  const jobs=[];
  const s=await server(t,{nativeZoom:async(_provider,tile)=>tile.z,renderer:{stats:{},close(){},async render(job){
    jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);
  }}},{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const browser=await(await fetch(s.url+'/styles/default/auto.json')).json();
  for(const path of ['/4/13/8.png','/3/7/4.png',QLD_INTERIOR_TILE,'/13/7516/4911.png','/4/8/5.png']) {
    assert.equal((await fetch(s.url+'/default-no-hillshade'+path)).status,200);
    const job=jobs.at(-1),ids=new Set(job.style.layers.map(layer=>layer.id));
    assert.equal(job.style.metadata['qtopo:combined-version'],3);
    // Both renderers share the same ownership and low-zoom World overview.
    // Canadian woodland alone deliberately has an earlier tint in PNGs.
    const regional = id=>!id.startsWith('world:')&&!id.startsWith('overview:world:')&&!id.startsWith('canada:Land Features/Wooded Area/');
    const nativeCutover = layer=>layer.minzoom===6.01?{...layer,minzoom:6}:layer;
    assert.deepEqual(job.style.layers.filter(layer=>regional(layer.id)),
      browser.layers.filter(layer=>regional(layer.id)&&ids.has(layer.id)).map(nativeCutover),
      'raster preserves shared regional paint, zoom gates and ordering');
    const withoutMinZoom = ({minzoom,...layer})=>layer;
    for (const layer of job.style.layers.filter(layer=>layer.id.startsWith('world:'))) {
      const same=browser.layers.find(item=>item.id===layer.id);
      assert.ok(same,'raster World layer exists in the browser');
      assert.deepEqual(withoutMinZoom(layer),withoutMinZoom(same),'the World handoff only changes the browser zoom gate');
    }
    const background=job.style.layers.find(layer=>layer.type==='background');
    assert.equal(background.paint['background-color'],'#f2eadb');assert.equal(background.paint['background-opacity']??1,1);
    for(const id of ['qld:qld','world:esri'])assert.deepEqual(job.style.sources[id].bounds,browser.sources[id].bounds,'regional source bounds still limit unrelated tile requests');
  }
});

test('automatic raster padding uses logical512px tiles and retains NSW reached only by the render buffer', async t => {
  const jobs = [], indexed = [];
  const requested = { z: 14, x: 15074, y: 9566 };
  const s = await server(t, {
    nativeZoom: async (_provider, tile) => { indexed.push(tile); return tile.x === requested.x && tile.y === requested.y ? null : 12; },
    renderer: { stats: {}, close() {}, async render(job) { jobs.push(job); for (const output of job.outputs || [job]) await atomicWrite(output.outPath, PNG); } },
  }, { TILE_PX: '1024', METATILE_SIZE: '1', RENDER_BUFFER_PX: '64', NSW_CONTOURS_ENABLED: '0', RELIEF_AUTO_ENABLED: '0', VECTOR_TRANSFORM_WORKERS: '1' });
  const { regionCoverage } = require('../lib/vector-regions');
  assert.equal(regionCoverage(requested, { buffer: 64 / 1024 }).region, 'qld', 'the former density-based footprint misses NSW');
  assert.equal(regionCoverage(requested, { buffer: 64 / 512 }).region, 'border');
  assert.equal((await fetch(s.url + '/raster/14/15074/9566.png')).status, 200);
  const job = jobs.at(-1);
  assert.equal(job.style.metadata['qtopo:combined'], true);
  assert.equal(job.layout.width, 640);
  assert.equal(job.style.sources['nsw:esri'].maxzoom, 12, 'NSW in the padded viewport remains present even when the requested XYZ tile has none');
  assert.ok(indexed.some(tile => tile.x !== requested.x || tile.y !== requested.y));
});

test('automatic source selection covers the full metatile and shares its NSW variant across all siblings', async t => {
  const jobs = [], indexed = [];
  const s = await server(t, {
    nativeZoom: async (_provider, tile) => { indexed.push(tile); return tile.x === 15163 && tile.y === 9533 ? 12 : null; },
    renderer: { stats: {}, close() {}, async render(job) { jobs.push(job); for (const output of job.outputs || [job]) await atomicWrite(output.outPath, PNG); } },
  }, { METATILE_SIZE: '2', RENDER_BUFFER_PX: '0', NSW_CONTOURS_ENABLED: '0', RELIEF_AUTO_ENABLED: '0', VECTOR_TRANSFORM_WORKERS: '1' });
  const { regionCoverage } = require('../lib/vector-regions');
  assert.equal(regionCoverage({ z: 14, x: 15162, y: 9532 }).region, 'qld');
  assert.equal((await fetch(s.url + '/raster/14/15162/9532.png')).status, 200);
  const job = jobs.at(-1);
  assert.equal(job.style.metadata['qtopo:combined'], true);
  assert.equal(job.style.sources['nsw:esri'].maxzoom, 12);
  assert.equal(job.outputs.length, 4);
  assert.ok(indexed.some(tile => tile.x === 15163 && tile.y === 9533), 'query the NSW-bearing sibling, not only the QLD request');
  assert.equal((await fetch(s.url + '/raster/14/15163/9533.png')).status, 200);
  assert.equal(jobs.length, 1, 'every sibling reuses the same complete viewport and source availability');
});

test('raster base and labels remain separately cached through border composition and reject invalid selections', async t => {
  const jobs=[];
  const s=await server(t,{nativeZoom:async()=>12,renderer:{stats:{},close(){},async render(job){
    jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);
  }}},{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const route='/readable/14/15179/9528.png',paths=[];
  for(const layers of ['all','base','labels']) {
    const before=jobs.length,response=await fetch(s.url+route+'?layers='+layers);
    assert.equal(response.status,200);assert.equal(response.headers.get('x-qtopo-layers'),layers);
    const rendered=jobs.slice(before).filter(job=>job.kind==='vector');assert.equal(rendered.length,1);
    for(const job of rendered) {
      assert.deepEqual(validateStyleMin(job.style),[]);
      const symbols=job.style.layers.filter(layer=>layer.type==='symbol');
      if(layers==='base')assert.equal(symbols.length,0);
      else assert.ok(symbols.length>0);
      if(layers==='labels')assert.equal(symbols.length,job.style.layers.length,'labels have no opaque background or map strokes');
    }
    const composite=jobs.at(-1);assert.equal(composite.kind,'vector');assert.equal(composite.style.metadata['qtopo:combined'],true);
    paths.push(composite.outPath);
    const count=jobs.length;assert.equal((await fetch(s.url+route+'?layers='+layers)).status,200);
    assert.equal(jobs.length,count,'each variant reuses its own cached tiles');
  }
  assert.equal(new Set(paths).size,3);
  assert.equal((await fetch(s.url+route+'?layers=unknown')).status,400);
  assert.equal((await fetch(s.url+route+'?layers=base&layers=labels')).status,400);
  assert.equal((await fetch(s.url+'/raster/nsw-topo/13/7516/4911.png?layers=labels')).status,400);
});

test('automatic and standalone QLD prefetch occupy separate groups while each admits its own siblings',async t=>{
  const jobs=[];let release;const gate=new Promise(resolve=>release=resolve);
  const s=await server(t,{renderer:{stats:{},close(){release();},async render(job){
    if(job.priority===1){jobs.push(job);await gate;}
    for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);
  }}},{PREFETCH_RADIUS:'1',PREFETCH_ZOOM:'0',PREFETCH_CONCURRENCY:'1',NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  try {
    for(const prefix of ['/raster','/raster/qld'])assert.equal((await fetch(s.url+prefix+QLD_INTERIOR_TILE)).status,200);
    for(let i=0;i<150&&jobs.length<2;i++)await sleep(10);
    assert.ok(jobs.length>=2,'multiple sibling tiles may share the admitted provider grid');
    await sleep(20);
    const provider=job=>job.style.metadata?.['qtopo:combined']?'auto':'qld';
    assert.equal(new Set(jobs.map(provider)).size,1,'a different provider render cannot borrow the active grid slot');
    const state=await(await fetch(s.url+'/readyz')).json();
    assert.equal(state.prefetch.activeGroups,1);assert.ok(state.prefetch.queued>0,'the other provider waits for capacity');
    release();
    for(let i=0;i<150&&new Set(jobs.map(provider)).size<2;i++)await sleep(10);
    assert.equal(new Set(jobs.map(provider)).size,2,'both providers eventually receive their own admission');
  } finally {
    release();
    for(let i=0;i<150;i++){const state=await(await fetch(s.url+'/readyz')).json();if(!state.prefetch.active&&!state.prefetch.queued)break;await sleep(10);}
  }
});

test('prefetch retains base-versus-label selection without mixing metatile jobs', async t => {
  const jobs=[];
  const s=await server(t,{renderer:{stats:{},close(){},async render(job){
    jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);
  }}},{NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0',PREFETCH_RADIUS:'1',PREFETCH_ZOOM:'0'});
  for(const layers of ['base','labels']) {
    const before=jobs.length;
    assert.equal((await fetch(s.url+'/readable/13/7578/4746.png?layers='+layers)).status,200);
    for(let i=0;i<100;i++) {
      const state=await(await fetch(s.url+'/readyz')).json();
      if(!state.prefetch.queued&&!state.prefetch.active)break;
      await sleep(20);
    }
    const background=jobs.slice(before).filter(job=>job.priority===1);assert.ok(background.length);
    for(const job of background)assert.ok(job.style.layers.every(layer=>(layer.type==='symbol')===(layers==='labels')));
  }
});

test('named profile URLs isolate renders and aliases follow the configured default', async t => {
  const jobs = [];
  const s = await server(t, { nativeZoom: async () => 12, renderer: { stats: {}, close() {}, async render(job) {
    jobs.push(job); for (const output of job.outputs || [job]) await atomicWrite(output.outPath, PNG);
  } } }, { DEFAULT_PROFILE: 'readable' });
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.defaultProfile, 'default');
  assert.deepEqual(catalog.profiles.map(p => p.id), ['default', 'default-vector-hillshade', 'hillshade', 'hillshade-overlay', 'size-2x', 'size-3x', 'mobile-2x', 'mobile', 'mobile-light', 'readable-light']);
  const tile = QLD_INTERIOR_TILE;
  for (const profile of catalog.profiles) {
    const response = await fetch(s.url + '/' + profile.id + tile);
    assert.equal(response.status, 200); assert.equal(response.headers.get('access-control-allow-origin'), '*');
    await response.arrayBuffer();
    assert.equal((await fetch(s.url + '/' + profile.id + tile, { method: 'OPTIONS' })).status, 204);
  }
  assert.equal(jobs.length, catalog.profiles.length); assert.equal(new Set(jobs.map(j => j.outPath)).size, catalog.profiles.length);
  for (const prefix of ['', '/raster', '/raster/qld', '/raster/readable/qld', '/readable', '/classic']) {
    assert.equal((await fetch(s.url + prefix + tile)).status, 200);
  }
  assert.equal(jobs.length, catalog.profiles.length+1, 'default aliases reuse Readable within their automatic or standalone provider cache');
  const original = await (await fetch(s.url + '/styles/classic/qld.json')).json();
  const mobile = await (await fetch(s.url + '/styles/mobile-3x/qld.json')).json();
  assert.deepEqual(await (await fetch(s.url + '/style.json')).json(), await (await fetch(s.url + '/styles/readable/qld.json')).json());
  assert.notDeepEqual(original.layers, mobile.layers);
  for (const prefix of ['/unknown', '/constructor', '/classic-v1']) assert.equal((await fetch(s.url + prefix + tile)).status, 404);
  assert.equal((await fetch(s.url + '/mobile-2x/25/1/1.png')).status, 400);
  assert.equal((await fetch(s.url + '/styles/unknown/qld.json')).status, 404);
  // NSW and the border must carry the profile through source-zoom selection
  // and both halves of a composite, rather than accidentally using the default.
  for (const profile of ['classic', 'mobile-3x']) {
    for (const tile of ['/12/3758/2455.png', '/14/15179/9529.png']) {
      assert.equal((await fetch(s.url + '/' + profile + tile)).status, 200);
    }
  }
  const nswJobs = jobs.filter(j => j.kind === 'vector' && j.style.sources['nsw:esri']);
  assert.ok(nswJobs.length >= 2);
  assert.ok(nswJobs.every(j => j.style.sources['nsw:esri'].maxzoom === 12), 'profile retains NSW indexed parent zoom');
  const expectedSizes=await Promise.all(['readable','mobile'].map(async id=>(await (await fetch(s.url+`/styles/${id}/nsw.json`)).json()).layers.find(l=>l.layout?.['icon-image']).layout['icon-size']??1));
  assert.deepEqual(new Set(nswJobs.map(j=>j.style.layers.find(l=>l.id.startsWith('nsw:')&&l.layout?.['icon-image']).layout['icon-size']??1)),new Set(expectedSizes));
  assert.ok(jobs.some(j => j.style?.metadata?.['qtopo:combined']), 'exercise unified border composition');
});

test('Default and Mobile aliases preserve live styles and cache identity', async t => {
  const jobs = [];
  const s = await server(t, { renderer: { stats: {}, close() {}, async render(job) {
    jobs.push(job); for (const output of job.outputs || [job]) await atomicWrite(output.outPath, PNG);
  } } }, { DEFAULT_PROFILE: undefined });
  let catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.defaultProfile, 'default');
  assert.deepEqual(catalog.profiles.filter(p => !p.hidden).map(p => [p.id, p.name]), [['default', 'Default'], ['default-vector-hillshade', 'Default + vector hillshade'], ['hillshade', 'Hillshade'], ['hillshade-overlay', 'Hillshade overlay'], ['mobile', 'Mobile']]);
  assert.equal((await fetch(s.url + '/classic')).status, 200);
  const tile = QLD_INTERIOR_TILE;
  for (const prefix of ['', '/readable', '/raster']) assert.equal((await fetch(s.url + prefix + tile)).status, 200);
  assert.equal(jobs.length, 1, 'default requests reuse Readable');
  for (const prefix of ['/mobile', '/mobile-3x', '/raster/mobile/qld']) assert.equal((await fetch(s.url + prefix + tile)).status, 200);
  assert.equal(jobs.length, 3, 'both Mobile names share an automatic render; standalone QLD retains its separate cache');
  assert.deepEqual(await (await fetch(s.url + '/styles/mobile/qld.json')).json(), await (await fetch(s.url + '/styles/mobile-3x/qld.json')).json());
  const { syncProfile } = require('../lib/profile-files');
  const doc = { format: 1, id: 'mobile-3x', name: 'Mobile · 3×', styles: {
    qld: await getStyle(s.config, s.providers.qld), nsw: await getStyle(s.config, s.providers.nsw),
  } };
  doc.styles.qld.layers.find(l => l.id === 'roads-high').paint['line-color'] = '#123456';
  await syncProfile(s.config, doc); await sleep(270);
  catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.profiles.find(p => p.id === 'mobile').name, 'Mobile', 'live display names cannot undo the rename');
  for (const prefix of ['/mobile', '/mobile-3x']) assert.equal((await fetch(s.url + prefix + tile)).status, 200);
  assert.equal(jobs.length, 4, 'live updates through either alias share the new cache');
  assert.equal(jobs.at(-1).style.layers.find(l => l.id === 'qld:roads-high').paint['line-color'], '#123456');
});

test('Default raster shades once at 70 percent below labels; vector and unshaded exports remain independent',async t=>{
  const jobs=[];
  const s=await server(t,{renderer:{stats:{},close(){},async render(job){jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);}}});
  const catalog=await(await fetch(s.url+'/api/providers')).json(),profile=catalog.profiles.find(p=>p.id==='default');
  assert.ok(profile.aliases.includes('readable'));assert.match(profile.rasterNoHillshade,/\/default-no-hillshade\//);
  const vector=await(await fetch(s.url+'/styles/default/qld.json')).json();
  const shade=id=>/global-hillshade/.test(id);
  assert.ok(!vector.layers.some(l=>shade(l.id)));
  const tile='/13/7578/4746.png';
  assert.equal((await fetch(s.url+'/default'+tile)).status,200);
  const shaded=jobs.at(-1),layers=shaded.style.layers,index=layers.findIndex(l=>shade(l.id));
  assert.ok(index>=0);assert.equal(layers[index].paint['raster-opacity'],.7);
  assert.equal(layers.filter(l=>shade(l.id)).length,1);
  assert.ok(layers.findIndex(l=>l.type==='symbol')>index,'labels and their halos are drawn after shade');
  assert.equal((await fetch(s.url+'/default-no-hillshade'+tile)).status,200);
  assert.notEqual(jobs.at(-1).outPath,shaded.outPath,'shaded and unshaded pixels have distinct cache identities');
  assert.ok(!jobs.at(-1).style.layers.some(l=>shade(l.id)));
  const count=jobs.length;
  assert.equal((await fetch(s.url+'/default'+tile)).status,200);assert.equal(jobs.length,count);
  assert.equal((await fetch(s.url+'/default'+tile+'?layers=labels')).status,200);
  assert.ok(jobs.at(-1).style.layers.every(l=>l.type==='symbol'),'labels-only raster cannot contain a second shade layer');
});

test('Default vector hillshade exposes one-pass baked URLs with isolated caches in every map region',async t=>{
  const jobs=[],shadeId='qtopo-default-global-hillshade',shared=require('../public/vector-hillshade.json');
  const s=await server(t,{nativeZoom:async()=>12,renderer:{stats:{},close(){},async render(job){jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);}}},
    {NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const catalog=await(await fetch(s.url+'/api/providers')).json(),profile=catalog.profiles.find(p=>p.id==='default-vector-hillshade'),plain=catalog.profiles.find(p=>p.id==='default');
  assert.equal(profile.name,'Default + vector hillshade');assert.equal(profile.raster,s.url+'/default-vector-hillshade/{z}/{x}/{y}.png');
  assert.equal(profile.rasterNoHillshade,s.url+'/default-no-hillshade/{z}/{x}/{y}.png');
  assert.equal(profile.rasterNoHillshadeProvider,s.url+'/raster/default-no-hillshade/{provider}/{z}/{x}/{y}.png');
  assert.equal(profile.hillshadeMode,'global-vector');assert.deepEqual(profile.rasterShade,{mode:'global-vector',opacity:0.7,styleOpacityScale:0.4});
  assert.equal(plain.hillshadeMode,'light');assert.deepEqual(plain.rasterShade,{mode:'light',opacity:0.7});
  for(const provider of ['qld','nsw','auto','world']) {
    const actual=await(await fetch(s.url+`/styles/default-vector-hillshade/${provider}.json`)).json();
    const expected=await(await fetch(s.url+`/styles/default/${provider}.json`)).json();
    assert.deepEqual(actual,expected,'the browser cartography stays identical and has no baked duplicate shading');
  }
  const request=async url=>{const r=await fetch(s.url+url);assert.equal(r.status,200);await r.arrayBuffer();return jobs.at(-1);};
  for(const tile of [QLD_INTERIOR_TILE,'/13/7578/4746.png','/12/3758/2455.png','/14/15179/9529.png','/12/2048/2048.png']) {
    const vector=await request('/default-vector-hillshade'+tile),shade=vector.style.layers.find(l=>l.id===shadeId);
    assert.equal(vector.kind,'vector');assert.equal(vector.profile,'default-vector-hillshade');
    assert.deepEqual(shade.paint['fill-opacity'],['*',0.7,shared.layers[0].paint['fill-opacity']]);
    assert.equal(vector.style.layers.filter(l=>l.id===shadeId).length,1);
    assert.ok(!Object.values(vector.style.sources).some(source=>source.type==='raster'),'native draws shade directly with the map, without an overlay PNG request');
    assert.match(vector.style.sources[shade.source].tiles[0],/\/vector\/world-hillshade\//);
    const light=await request('/default'+tile),unshaded=await request('/default-no-hillshade'+tile);
    assert.equal(light.style.layers.find(l=>l.id===shadeId).paint['raster-opacity'],0.7);
    assert.ok(!unshaded.style.layers.some(l=>l.id===shadeId));assert.equal(new Set([vector.outPath,light.outPath,unshaded.outPath]).size,3);
    const count=jobs.length;await request('/default-vector-hillshade'+tile);assert.equal(jobs.length,count,'a repeated preset request reuses its own rendered PNG');
  }
  assert.ok(jobs.every(job=>job.outPath.includes('/auto/')&&job.style.metadata?.['qtopo:combined']), 'every automatic footprint uses the combined visual recipe');
});

test('prefetch keeps the requested profile for neighbouring tiles', async t => {
  const jobs = [];
  const s = await server(t, { renderer: { stats: {}, close() {}, async render(job) {
    jobs.push(job); for (const output of job.outputs || [job]) await atomicWrite(output.outPath, PNG);
  } } }, { PREFETCH_RADIUS: '1', PREFETCH_ZOOM: '0', PREFETCH_QUEUE_LIMIT: '8' });
  for (const profile of ['classic', 'mobile-2x', 'default-vector-hillshade']) {
    assert.equal((await fetch(s.url + '/' + profile + QLD_INTERIOR_TILE)).status, 200);
    for (let i = 0; i < 100; i++) {
      const state = await (await fetch(s.url + '/readyz')).json();
      if (!state.prefetch.queued && !state.prefetch.active) break;
      await sleep(20);
    }
  }
  const background = jobs.filter(j => j.priority === 1);
  assert.ok(background.length > 0);
  const labelSize=style=>JSON.stringify(style.layers.find(l=>l.layout?.['text-field']&&(!style.metadata?.['qtopo:combined']||l.id.startsWith('qld:'))).layout['text-size']);
  const expected=await Promise.all(['readable','mobile-2x'].map(async id=>labelSize(await (await fetch(s.url+`/styles/${id}/qld.json`)).json())));
  assert.deepEqual(new Set(background.map(j=>labelSize(j.style))),new Set(expected));
  const vector=background.filter(job=>job.profile==='default-vector-hillshade');assert.ok(vector.length,'the baked vector preset gets its own neighbourhood work');
  for(const job of vector)assert.equal(job.style.layers.find(l=>l.id==='qtopo-default-global-hillshade')?.type,'fill');
});

test('profile files create and update public URLs without restart while unrelated profiles stay untouched', async t => {
  const jobs = [];
  const s = await server(t, { renderer: { stats: {}, close() {}, async render(job) {
    jobs.push(job); for (const output of job.outputs || [job]) await atomicWrite(output.outPath, PNG);
  } } });
  const { syncProfile } = require('../lib/profile-files');
  const tile = QLD_INTERIOR_TILE, upload = path.join(s.config.dataDir, 'upload.json');
  assert.equal((await fetch(s.url + '/live-test' + tile)).status, 404);
  await fetch(s.url + '/classic' + tile);
  const classicPath = jobs.at(-1).outPath;
  const document = { format: 1, id: 'live-test', name: 'Live test', styles: {
    qld: await getStyle(s.config, s.providers.qld), nsw: await getStyle(s.config, s.providers.nsw),
  } };
  await fs.writeFile(upload, JSON.stringify(document)); await syncProfile(s.config, upload); await sleep(270);
  const response = await fetch(s.url + '/live-test' + tile);
  assert.equal(response.status, 200); assert.equal(response.headers.get('x-qtopo-profile'), 'live-test');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=0');
  const firstPath = jobs.at(-1).outPath;
  document.styles.qld.layers.find(l => l.id === 'roads-high').paint['line-color'] = '#123456';
  await fs.writeFile(upload, JSON.stringify(document)); await syncProfile(s.config, upload); await sleep(270);
  assert.equal((await fetch(s.url + '/live-test' + tile)).status, 200);
  assert.notEqual(jobs.at(-1).outPath, firstPath);
  assert.equal(jobs.at(-1).style.layers.find(l => l.id === 'qld:roads-high').paint['line-color'], '#123456');
  const count = jobs.length;
  await fs.writeFile(path.join(s.config.profileDir, 'live-test.json'), '{invalid'); await sleep(270);
  assert.equal((await fetch(s.url + '/live-test' + tile)).status, 200);
  await fetch(s.url + '/classic' + tile); await fetch(s.url + tile);
  assert.equal(jobs.length, count, 'invalid upload keeps prior pixels; Classic aliases still hit the Readable cache');
  assert.ok(await fs.stat(classicPath)); assert.ok(await fs.stat(firstPath), 'old profile tiles are retained');
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.ok(catalog.profiles.some(p => p.id === 'live-test' && p.raster === s.url + '/live-test/{z}/{x}/{y}.png'));
  assert.equal((await fetch(s.url + '/api/profiles/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(document) })).status, 404);
});

test('anonymous client queue summaries are opt-in and read-only', async t => {
  let reads=0;
  const renderer={stats:{},close(){},get clientQueues(){reads++;return [{id:'client-1',rendering:{requested:1,neighbours:0,zoom:0},waiting:{requested:0,neighbours:0,zoom:0}}];}};
  const s=await server(t,{renderer});
  const plain=await (await fetch(s.url+'/readyz')).json();
  assert.equal(plain.clientQueues,undefined);assert.equal(reads,0);
  const split=await (await fetch(s.url+'/readyz?clients=1')).json();
  assert.equal(reads,1);assert.deepEqual(split.clientQueues,[{id:'client-1',rendering:{requested:1,neighbours:0,zoom:0},waiting:{requested:0,neighbours:0,zoom:0}}]);
});

test('Global vector hillshade exports a transparent independent overlay using the normal render cache',async t=>{
  const jobs=[];
  const s=await server(t,{renderer:{stats:{},close(){},async render(job,interest){assert.equal(typeof interest.score,'function');assert.equal(interest.score(),2);assert.ok(interest.signal);jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);}}},
    {NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'});
  const endpoint=s.url+'/overlays/hillshade/global-vector-v3/12/3789/2373.png';
  let response=await fetch(endpoint);assert.equal(response.status,200);await response.arrayBuffer();
  assert.equal(jobs.length,1);const style=jobs[0].style;
  assert.deepEqual(validateStyleMin(style),[]);assert.equal(style.layers.length,1);assert.equal(style.layers[0].type,'fill');
  assert.match(style.sources['global-vector-hillshade'].tiles[0],/\/vector\/world-hillshade\//);
  assert.equal(style.sources['world-hillshade'],undefined,'Light is not added to the vector hillshade export');
  response=await fetch(endpoint);assert.equal(response.status,200);await response.arrayBuffer();assert.equal(jobs.length,1);
  response=await fetch(endpoint.replace('global-vector-v3','global-vector-v2'));assert.equal(response.status,200);await response.arrayBuffer();assert.equal(jobs.length,1,'old copy links use the corrected shared render');
  assert.deepEqual(style.layers[0].filter,require('../public/vector-hillshade.json').layers[0].filter);
  assert.equal((await fetch(s.url+'/overlays/hillshade/global-vector-v3/19/1/1.png')).status,400);
});

test('public satellite tiles use shared prefetch priorities and reuse the warmed upstream bytes', async t=>{
  const jpeg=Buffer.from([255,216,255,224,0,0,255,217]), seen=[], reads=[];
  const real=require('../lib/cache').createCache({fetchImpl:async url=>{seen.push(url);return new Response(jpeg);},concurrency:4});
  const cache={get stats(){return real.stats;},close:()=>real.close(),get:async options=>{reads.push(options);return real.get(options);}};
  const env={PREFETCH_RADIUS:'3',PREFETCH_CONCURRENCY:'2',PREFETCH_ZOOM:'1',NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0'};
  const s=await server(t,{cache,renderer:{stats:{},close(){}}},env);
  const get=(source,tile,opts)=>fetch(s.url+'/satellite/'+source+'/'+tile+(source==='best-regional'?'.img':'.jpg'),opts);
  const status=async()=>await(await fetch(s.url+'/readyz')).json();
  assert.equal((await get('world-imagery','13/7550/4748',{method:'HEAD'})).status,200);
  assert.equal((await status()).prefetch.queued,0);
  assert.equal((await get('world-imagery','13/7551/4748',{headers:{'X-QTopo-Priority':'1'}})).status,200);
  assert.equal((await status()).prefetch.queued,0);
  await(await get('best-regional','13/7553/4748')).arrayBuffer();
  let state;
  for(let i=0;i<150;i++){state=await status();if(state.prefetch.completed===13&&!state.prefetch.active&&!state.prefetch.queued)break;await sleep(20);}
  assert.equal(state.settings.satellitePrefetchRadius,1);
  assert.equal(state.prefetch.completed,13);
  assert.equal(state.prefetch.completedZoom,5);
  assert.equal(reads.filter(r=>r.priority===1&&r.provider==='satellite-regional-qld').length,8);
  assert.equal(reads.filter(r=>r.priority===2&&r.provider==='satellite-regional-qld').length,5);
  assert.ok(seen.some(u=>u.includes('LatestStateProgram_AllUsers')&&u.includes('/13/4748/7554')));
  const first=seen.length;
  assert.deepEqual(Buffer.from(await(await get('best-regional','13/7554/4748')).arrayBuffer()),jpeg);
  assert.equal(seen.length,first,'visible request reuses prefetched tile');
});
