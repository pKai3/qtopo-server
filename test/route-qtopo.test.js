const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {setTimeout:delay}=require('node:timers/promises');
const {validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {createApp}=require('../server');
const {loadConfig}=require('../lib/config');
const {createCache}=require('../lib/cache');
const context=import('../tools/route-review/qld-context.mjs');

test('Queensland context reuses the QTopo style without replacing terrain or leaking to other providers',async()=>{
  const {qldContextApplies,qldContextStyle,QLD_CONTEXT_SOURCE}=await context;
  for(const url of ['https://spatial.information.qld.gov.au/service','https://spatial-gis.information.qld.gov.au/service'])assert.equal(qldContextApplies({source:{url}}),true);
  for(const url of [undefined,'invalid','https://qld.gov.au.evil.example','https://maps.six.nsw.gov.au/service','https://maps.gov.bc.ca/service'])assert.equal(qldContextApplies({source:{url}}),false);
  const style=JSON.parse(await fs.readFile(path.join(__dirname,'../styles/style.json'))),before=JSON.stringify(style);
  const built=qldContextStyle(style,'https://map.example');
  assert.equal(JSON.stringify(style),before);
  assert.deepEqual(built.source.tiles,['https://map.example/vector/qld/{z}/{x}/{y}.pbf?values=2']);
  assert.equal(built.source.maxzoom,18);
  assert.deepEqual(validateStyleMin({version:8,glyphs:'https://map.example/routing/fonts/{fontstack}/{range}.pbf',sources:{[QLD_CONTEXT_SOURCE]:built.source},layers:built.layers}),[]);
  for(const category of ['Rainforest','Vegetation','Forest Plantation','Mangrove','Watercourse (Large Scale)','Lake (Large Scale)'])assert.ok(built.layers.some(l=>l.metadata['qtopo:category']===category),category);
  for(const l of built.layers){
    assert.equal(l.source,QLD_CONTEXT_SOURCE);
    assert.doesNotMatch(l['source-layer'],/Contour|Road|State Forest|Reserve/);
    const original=style.layers.find(o=>o['source-layer']===l['source-layer']&&o.type===l.type&&JSON.stringify(o.filter)===JSON.stringify(l.filter));
    assert.ok(original);assert.equal(l.minzoom,original.minzoom);assert.equal(l.maxzoom,original.maxzoom);
    assert.equal(Object.keys(l.layout).some(k=>k.startsWith('icon-')),false);
    assert.equal(Object.keys(l.paint).some(k=>k.endsWith('-pattern')),false);
  }
  assert.throws(()=>qldContextStyle({version:8,layers:[],sources:{}},'https://map.example'),/no Queensland/);
});

test('water and vegetation toggle independently without rebuilding the map or route',async()=>{
  const {qldContextStyle,applyQldContext}=await context;
  const c=qldContextStyle(JSON.parse(await fs.readFile(path.join(__dirname,'../styles/style.json'))),'http://localhost');
  const sources=new Map(),layers=new Map(),order=[];
  const map={getSource:id=>sources.get(id),getLayer:id=>layers.get(id),
    addSource(id,source){assert.equal(sources.has(id),false);sources.set(id,source);},
    addLayer(layer,before){assert.equal(layers.has(layer.id),false);layers.set(layer.id,layer);order.push(before);},
    setLayoutProperty(id,key,value){layers.get(id).layout[key]=value;}};
  applyQldContext(map,c,{water:true,vegetation:true});
  applyQldContext(map,c,{water:false,vegetation:true});
  assert.equal(sources.size,1);assert.equal(layers.size,c.layers.length);
  for(const l of layers.values())assert.equal(l.layout.visibility,l.metadata['qtopo:group']==='water'?'none':'visible');
  applyQldContext(map,c,{water:true,vegetation:false});
  for(const l of layers.values())assert.equal(l.layout.visibility,l.metadata['qtopo:group']==='water'?'visible':'none');
  assert.ok(order.every(p=>['water-fill','boundary'].includes(p)));
  assert.ok(c.layers.every(l=>!l.layout.visibility||l.layout.visibility==='visible'),'stored styles are not mutated by toggles');
});

test('private asset paths work at the QTopo mount and standalone development root',async()=>{
  const {reviewPath}=await import('../tools/route-review/urls.mjs');
  for(const p of ['/data/manifest.json','/api/studies','data/case/revisions/v1/contours/{z}/{x}/{y}.pbf']){
    assert.equal(reviewPath(p,'/routing/'),'/routing/'+p.replace(/^\//,''));
    assert.equal(reviewPath(p,'/'),'/'+p.replace(/^\//,''));
  }
});

async function app(t,{enabled=true,empty=false,networks='',env={},tileBytes=Buffer.from([0x1a,0x00]),nativeZoom}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-routing-app-')),pack=path.join(dir,'pack');
  await fs.mkdir(path.join(pack,'one'),{recursive:true});
  for(const f of ['elevation.f32','hillshade.png','recorded.geojson','contours.geojson'])await fs.writeFile(path.join(pack,'one',f),'fixture');
  await fs.writeFile(path.join(pack,'manifest.json'),JSON.stringify({version:1,datasetId:'a'.repeat(64),cases:[{id:'one',bounds:[151,-29,153,-27],source:{nativeSpacingMetres:1},files:{}}]}));
  let fetches=0;
  const cache=createCache({fetchImpl:async()=>{fetches++;return new Response(tileBytes,{headers:{'Content-Type':'application/x-protobuf'}});}});
  const config=loadConfig({DATA_DIR:path.join(dir,'data'),PORT:'0',CLEANUP_INTERVAL_MINUTES:'0',CACHE_MAX_GIB:'0',CACHE_MIN_FREE_GIB:'0',PREFETCH_RADIUS:'0',NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0',ADMIN_ALLOWED_NETWORKS:networks,REVIEW_ENABLED:enabled?'1':'0',...(enabled&&!empty?{REVIEW_DATA_DIR:pack}:{} ),...env});
  const instance=await createApp(config,{cache,renderer:{stats:{},close(){}},...(nativeZoom?{nativeZoom}:{})});
  const listener=await new Promise(resolve=>{const s=instance.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const url=`http://127.0.0.1:${listener.address().port}`;instance.app.locals.internalOrigin=url;
  t.after(async()=>{instance.close();listener.closeAllConnections();await new Promise(r=>listener.close(r));await fs.rm(dir,{recursive:true,force:true});});
  return {url,config,storage:instance.storage,fetches:()=>fetches};
}

async function waitForStudyCleanup(url) {
  const expiry=Date.now()+5000;
  do {
    const {deletionCleanup}=await (await fetch(url+'/routing/api/studies')).json();
    assert.equal(deletionCleanup.failed,0,'deletion remains retryable if disk cleanup fails');
    if(!deletionCleanup.pending)return;
    await delay(25);
  }while(Date.now()<expiry);
  assert.fail('Study cleanup did not finish in time');
}

test('saved-study HTTP tiles stay protected through cleanup and deletion only releases their reference',async t=>{
  const s=await app(t,{env:{CACHE_MAX_GIB:String(1/1024**3)}});
  await s.storage.check();
  const tile='/vector/qld/16/60500/37950.pbf';
  const response=await fetch(s.url+tile,{headers:{'X-QTopo-Study':'one'}});
  assert.equal(response.status,200);await response.arrayBuffer();
  assert.match(response.headers.get('vary'),/X-QTopo-Study/);
  const before=await s.storage.check();
  assert.equal(before.pinnedBytes,2);assert.equal(before.cacheBytes,2);
  assert.equal(before.evictableBytes,0);assert.equal(before.removed,0);
  const outside=await fetch(s.url+'/vector/qld/16/1/1.pbf',{headers:{'X-QTopo-Study':'one'}});await outside.arrayBuffer();
  assert.equal((await s.storage.check()).pinnedBytes,2,'outside-study requests cannot grow pinned storage');
  const deletion=await fetch(s.url+'/routing/api/studies/delete',{method:'POST',headers:{Origin:s.url,'Content-Type':'application/json'},body:JSON.stringify({caseId:'one'})});
  assert.equal(deletion.status,202);
  assert.deepEqual(await deletion.json(),{id:'one',deleted:true,permanent:true,pending:true});
  await waitForStudyCleanup(s.url);
  const files=await fs.readdir(path.join(s.config.vectorDir,'v2/qld'));
  const file=path.join(s.config.vectorDir,'v2/qld',files[0],'16/60500/37950.pbf');
  // Release queues ordinary cleanup even when scheduled expiry is disabled.
  // The file may already have been reclaimed by the time this HTTP call ends.
  const after=await s.storage.check();assert.equal(after.pinnedBytes,0);assert.equal(after.cacheBytes,0);
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  const stale=await fetch(s.url+tile,{headers:{'X-QTopo-Study':'one'}});assert.equal(stale.status,200);await stale.arrayBuffer();
  assert.equal((await s.storage.check()).pinnedBytes,0,'deleted study header cannot recreate a pin');
});

test('public routing supports studies without management access and shares the normalized tile cache',async t=>{
  const s=await app(t);
  const get=p=>fetch(s.url+p);
  const mapPage=await (await get('/')).text();
  assert.match(mapPage,/src="\/routing\/review.mjs"/);
  assert.doesNotMatch(mapPage,/src="\/viewer.js"/);
  assert.deepEqual((await (await get('/api/providers')).json()).routing,{href:'/routing/'});
  assert.equal((await get('/api/logs')).status,403,'public routing does not grant access to private logs');
  const redirect=await fetch(s.url+'/routing',{redirect:'manual'});assert.equal(redirect.status,302);assert.equal(redirect.headers.get('location'),'/routing/');
  const page=await get('/routing/');assert.equal(page.status,200);assert.match(await page.text(),/src="\/routing\/review.mjs"/);
  assert.equal(page.headers.get('access-control-allow-origin'),null);
  const manifest=await (await get('/routing/data/manifest.json')).json();assert.equal(manifest.application.qtopo,true);assert.equal(manifest.datasetId,'a'.repeat(64));
  for(const p of ['map-navigation.mjs','map-coordinates.mjs','asset-checksum.mjs','route-storage.mjs','route-edge-cache.mjs','vendor/hashes/sha2.js','vendor/hashes/_md.js','vendor/hashes/_u64.js','vendor/hashes/utils.js','review.mjs','account-autosave.mjs','urls.mjs','qld-context.mjs','studies.mjs','study-map.mjs','study-draft.mjs','map-search.mjs','preview.mjs','routing-worker.mjs','vendor/maplibre-gl.mjs','data/one/elevation.f32'])assert.equal((await get('/routing/'+p)).status,200,p);
  for(const module of ['map-search.mjs','preview.mjs'])assert.equal(await (await get('/routing/'+module)).text(),await (await get('/'+module)).text(),'both pages share search and state selection');
  assert.equal((await get('/data/one/elevation.f32')).status,404);
  assert.equal((await get('/routing/data/one/contours.mbtiles')).status,404);
  const jobs=await (await get('/routing/api/studies')).json();assert.equal(jobs.enabled,true);assert.equal(jobs.fetchingConfigured,true);
  const bad=await fetch(s.url+'/routing/api/studies',{method:'POST',headers:{Origin:s.url,'Content-Type':'application/json'},body:'{}'});
  assert.equal(bad.status,400,'valid same-origin request reaches the study validator');
  for(const headers of [{Origin:'https://foreign.example'},{Origin:s.url,'Sec-Fetch-Site':'cross-site'}]){
    const r=await new Promise((resolve,reject)=>{
      const req=http.request(s.url+'/routing/api/studies',{method:'POST',headers:{...headers,'Content-Type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve(res));});
      req.on('error',reject);req.end('{}');
    });
    assert.equal(r.statusCode,403,JSON.stringify(headers));assert.equal(r.headers['access-control-allow-origin'],undefined);
  }
  const rejected=await fetch(s.url+'/routing/api/studies',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(rejected.status,403);
  const post=(action,origin=s.url)=>fetch(s.url+'/routing/api/studies/'+action,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({caseId:'one'})});
  assert.equal((await post('delete','https://foreign.example')).status,403);
  const deletion=await post('delete');assert.equal(deletion.status,202);assert.equal((await deletion.json()).pending,true);
  const removed=await(await get('/routing/data/manifest.json')).json();assert.deepEqual(removed.deletedCaseIds,['one']);assert.deepEqual(removed.cases,[]);
  assert.equal(removed.deletedStudies,undefined);assert.equal((await get('/routing/data/one/elevation.f32')).status,404);
  assert.equal((await post('restore')).status,410);
  await waitForStudyCleanup(s.url);
  assert.equal((await post('delete')).status,200,'completed permanent deletion is idempotent');
  const style=await (await get('/styles/readable/qld.json')).json(),{qldContextStyle}=await context;
  const c=qldContextStyle(style,s.url),raw='/vector/qld/14/15162/9531.pbf';
  assert.equal((await get(raw)).status,200);
  const tile=await fetch(c.source.tiles[0].replace('{z}','14').replace('{x}','15162').replace('{y}','9531'));
  assert.equal(tile.status,200);await tile.arrayBuffer();assert.equal(s.fetches(),1,'map and routing use the same retained source tile');
  assert.deepEqual(validateStyleMin({version:8,glyphs:s.url+'/routing/fonts/{fontstack}/{range}.pbf',sources:{'qld-context':c.source},layers:c.layers}),[]);
});

test('routing can be disabled without affecting public status or private log restrictions',async t=>{
  const disabled=await app(t,{enabled:false});
  assert.equal((await fetch(disabled.url+'/routing/')).status,404);
  assert.equal((await (await fetch(disabled.url+'/api/providers')).json()).routing,null);
  assert.equal((await fetch(disabled.url+'/status')).status,200);
  assert.equal((await fetch(disabled.url+'/api/logs')).status,403);
});

test('public routing works behind HTTPS proxies without allowing private logs or cross-origin writes',async t=>{
  const s=await app(t,{env:{TRUSTED_PROXIES:'127.0.0.1/32'}});
  const headers={Host:'topo.example.test','X-Forwarded-For':'192.0.2.42','X-Forwarded-Proto':'https'};
  // Node fetch controls Host itself; use HTTP so this models the proxy's
  // actual forwarded hostname and HTTPS origin rather than localhost.
  const request=(p,options={})=>new Promise((resolve,reject)=>{
    const req=http.request(s.url+p,{...options,headers:{...headers,...options.headers}},res=>{
      res.resume();res.on('end',()=>resolve(res));
    });
    req.on('error',reject);req.end(options.method==='POST'?'{}':undefined);
  });
  for(const p of ['/routing/','/routing/data/manifest.json','/routing/api/studies','/routing/review.mjs']) {
    const response=await request(p);assert.equal(response.statusCode,200,p);
    assert.equal(response.headers['access-control-allow-origin'],undefined);
  }
  assert.equal((await request('/routing/',{headers:{'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'navigate'}})).statusCode,200,'links from other sites can open public routing');
  assert.equal((await request('/api/logs')).statusCode,403);
  assert.equal((await request('/routing/data/one/original.gpx')).statusCode,404);
  assert.equal((await request('/routing/data/one/worker.log')).statusCode,404);
  const post=origin=>request('/routing/api/studies',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'}});
  assert.equal((await post('https://topo.example.test')).statusCode,400,'public same-origin submission reaches study validation');
  assert.equal((await post('https://foreign.example')).statusCode,403);
});

test('a fresh install starts with an empty public library whose identity survives restarts',async t=>{
  const s=await app(t,{empty:true});
  const manifest=await(await fetch(s.url+'/routing/data/manifest.json')).json();
  assert.equal(manifest.version,2);assert.deepEqual(manifest.cases,[]);assert.match(manifest.datasetId,/^[a-f0-9]{64}$/);
  assert.deepEqual((await(await fetch(s.url+'/api/providers')).json()).routing,{href:'/routing/'});
  const jobs=await(await fetch(s.url+'/routing/api/studies')).json();
  assert.equal(jobs.enabled,true);assert.equal(jobs.fetchingConfigured,true);assert.deepEqual(jobs.jobs,[]);
  const {createReviewHandler}=require('../scripts/route-review-server');
  const dataDir=path.join(s.config.dataDir,'routing/base');
  const next=createReviewHandler({dataDir,initializeEmpty:true});next.close();
  assert.equal(JSON.parse(await fs.readFile(path.join(dataDir,'manifest.json'))).datasetId,manifest.datasetId);
  assert.deepEqual((await fs.readdir(dataDir)).sort(),['manifest.json'],'initialization leaves no partial files');
  assert.throws(()=>createReviewHandler({dataDir:path.join(s.config.dataDir,'missing-explicit-pack')}),/ENOENT/,'explicit missing packs are not replaced');
});

test('roads option reaches extraction and shares the basemap tile cache without polluting trail-only responses',async t=>{
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  for(const name of ['Paths','Roads (High Detail)','Sports Tracks'])writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);
    layer.writeMessage(2,(_,f)=>{f.writeVarintField(3,2);f.writePackedVarint(4,[9,20,40,10,4,6]);});
  });
  const s=await app(t,{tileBytes:Buffer.from(writer.finish())}),url=s.url+'/api/routing/trails/qld/14/15128/9528.json';
  const trail=await(await fetch(url)).json(),roads=await(await fetch(url+'?roads=1')).json();
  assert.deepEqual(trail.features.map(f=>f.properties.sourceLayer),['Paths']);
  assert.deepEqual(roads.features.map(f=>f.properties.sourceLayer),['Paths','Roads (High Detail)']);assert.equal(roads.features[1].properties.kind,'road');
  assert.equal(s.fetches(),1,'road extraction reuses the same downloaded basemap tile');
  assert.deepEqual(await(await fetch(url+'?roads=0')).json(),trail);
  for(const query of ['roads=yes','roads=1&roads=0','roads[]=1'])assert.equal((await fetch(url+'?'+query)).status,400,query);
});

test('stream routing reads hydrographic centre lines from the shared native basemap cache',async t=>{
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  for(const name of ['Paths','Watercourse (Large Scale)','Watercourse (Small Scale)'])writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);
    layer.writeMessage(2,(_,f)=>{f.writeVarintField(3,2);f.writePackedVarint(4,[9,20,40,10,4,6]);});
  });
  const s=await app(t,{tileBytes:Buffer.from(writer.finish())}),suffix='/qld/14/15128/9528.json';
  await fetch(s.url+'/api/routing/trails'+suffix);
  const response=await fetch(s.url+'/api/routing/streams'+suffix);assert.equal(response.status,200);
  const streams=await response.json();assert.deepEqual(streams.features.map(f=>f.properties.sourceLayer),['Watercourse (Large Scale)']);assert.equal(streams.features[0].properties.kind,'stream');
  assert.equal(s.fetches(),1,'stream extraction reuses the basemap tile already downloaded for trails');
  assert.equal((await fetch(s.url+'/api/routing/streams'+suffix+'?roads=1')).status,400);
  assert.equal((await fetch(s.url+'/api/routing/streams/qld/15/1/1.json')).status,400);
});

test('intermittent-water routing reuses a cached Canadian native tile without changing permanent water',async t=>{
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,'Waterbody/50k/(12-24)');layer.writeVarintField(15,2);layer.writeVarintField(5,4096);layer.writeStringField(3,'_symbol');
    for(const symbol of [0,1])layer.writeMessage(4,(_,value)=>value.writeVarintField(4,symbol));
    for(const symbol of [0,1])layer.writeMessage(2,(_,f)=>{f.writePackedVarint(2,[0,symbol]);f.writeVarintField(3,3);f.writePackedVarint(4,[9,0,0,26,8192,0,0,8192,8191,0,15]);});
  });
  const s=await app(t,{tileBytes:Buffer.from(writer.finish()),nativeZoom:async(_p,t)=>Math.min(t.z,13)}),bounds=require('../scripts/canada-water-tiles').tileBounds({z:16,x:12000,y:20000}),query='?bounds='+encodeURIComponent(bounds.join(','));
  const planResponse=await fetch(s.url+'/api/routing/intermittent-water/canada/plan'+query);assert.equal(planResponse.status,200);const plan=await planResponse.json();assert.equal(plan.tiles.length,1);
  const {z,x,y}=plan.tiles[0];await(await fetch(`${s.url}/vector/canada/${z}/${x}/${y}.pbf?sparse=1`)).arrayBuffer();const before=s.fetches();
  const response=await fetch(`${s.url}/api/routing/intermittent-water/canada/${z}/${x}/${y}.json${query}`);assert.equal(response.status,200);const value=await response.json();assert.equal(value.features.length,1);assert.equal(value.features[0].properties.kind,'intermittent-water');assert.equal(s.fetches(),before,'existing basemap bytes satisfy optional input extraction');
  assert.equal((await fetch(s.url+'/api/routing/intermittent-water/world-contours/plan'+query)).status,404);
  const wetlandRegion=async bounds=>(await(await fetch(s.url+'/api/routing/intermittent-water/region?bounds='+bounds.join(','))).json()).provider;
  assert.equal(await wetlandRegion([145,-38,145.1,-37.9]),'vic');
  assert.equal(await wetlandRegion([149,-36,149.1,-35.9]),null);
  assert.equal(await wetlandRegion([146,-40,146.1,-39.9]),null);
  assert.equal((await fetch(`${s.url}/api/routing/intermittent-water/canada/14/${x*2}/${y*2}.json${query}`)).status,400,'requests must use the advertised source zoom');
});

test('Queensland tidal mangroves reuse shared z14 vector tiles; the vegetation endpoint excludes them',async t=>{
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  for(const name of ['Mangrove','Vegetation','Tidal Reef'])writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);
    layer.writeMessage(2,(_,f)=>{f.writeVarintField(3,3);f.writePackedVarint(4,[9,0,0,26,8192,0,0,8192,8191,0,15]);});
  });
  const appState=await app(t,{tileBytes:Buffer.from(writer.finish()),nativeZoom:()=>assert.fail('Queensland uses direct source tiles')});
  const tile={z:14,x:15141,y:9534},[w,s,e,n]=require('../scripts/canada-water-tiles').tileBounds(tile);
  const query='?bounds='+[(3*w+e)/4,(3*s+n)/4,(w+3*e)/4,(s+3*n)/4].join(',');
  const response=await fetch(appState.url+'/api/routing/intermittent-water/qld/plan'+query);
  assert.equal(response.status,200);assert.deepEqual((await response.json()).tiles,[tile]);
  const endpoint=kind=>fetch(appState.url+`/api/routing/${kind}/qld/14/15141/9534.json`+query).then(async r=>{assert.equal(r.status,200);return (await r.json()).features.map(f=>f.properties.sourceLayer);});
  assert.deepEqual(await endpoint('intermittent-water'),['Mangrove']);
  assert.deepEqual(await endpoint('vegetation'),['Vegetation']);
  assert.equal(appState.fetches(),1);
});

test('Vicmap routing resolves the actual region and shares raw tiles across water, wetlands, streams and trails',async t=>{
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  for(const [name,type,symbols] of [['HY_WATER_AREA_POLYGON (large)',3,[0,1]],['HY_WATERCOURSE (large)',2,[0]],['TR_ROAD',2,[1,8]]])writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);layer.writeStringField(3,'_symbol');
    for(const symbol of symbols)layer.writeMessage(4,(_,v)=>v.writeVarintField(4,symbol));
    for(let i=0;i<symbols.length;i++)layer.writeMessage(2,(_,f)=>{
      f.writePackedVarint(2,[0,i]);f.writeVarintField(3,type);
      f.writePackedVarint(4,type===3?[9,0,0,26,8192,0,0,8192,8191,0,15]:[9,20,40,10,4,6]);
    });
  });
  const fixture=await app(t,{tileBytes:Buffer.from(writer.finish()),nativeZoom:async(_p,t)=>Math.min(t.z,14)});
  const tile={z:14,x:14737,y:10038},[w,s,e,n]=require('../scripts/canada-water-tiles').tileBounds(tile);
  const query='?bounds='+[(3*w+e)/4,(3*s+n)/4,(w+3*e)/4,(s+3*n)/4].join(',');
  const base=fixture.url+'/api/routing/',path='vic/14/14737/10038.json';
  const region=async q=>(await(await fetch(base+'region'+q)).json()).provider;
  assert.equal(await region(query),'vic');
  assert.equal(await region('?bounds=-84.68,44.39,-84.66,44.41'),'world','Michigan is not misclassified by the old Canada box');
  assert.equal(await region('?bounds=-123.09,49.22,-123.07,49.24'),'canada');
  assert.equal((await fetch(fixture.url+'/routing/mapped-polygons.mjs')).status,200,'the browser module is mounted');
  for(const kind of ['polygons','intermittent-water','trails','streams']){
    const plan=await fetch(base+kind+'/vic/plan'+query);
    assert.equal(plan.status,200,kind);
    assert.deepEqual((await plan.json()).tiles,[tile],kind);
  }
  const data=async(kind,params='')=>{
    const r=await fetch(base+kind+'/'+path+params);
    assert.equal(r.status,200,kind);
    return (await r.json()).features;
  };
  assert.deepEqual((await data('polygons',query)).map(f=>f.properties.kind),['water']);
  assert.deepEqual((await data('intermittent-water',query)).map(f=>f.properties.kind),['wetland']);
  assert.deepEqual((await data('streams')).map(f=>f.properties.kind),['stream']);
  assert.deepEqual((await data('trails','?roads=1')).map(f=>f.properties.kind??'trail'),['road','trail']);
  assert.equal(fixture.fetches(),1,'all mapped evidence is extracted from the same cached native tile');
  assert.equal((await fetch(base+'polygons/vic/plan'+query+'&kind=glaciers')).status,404);
});
