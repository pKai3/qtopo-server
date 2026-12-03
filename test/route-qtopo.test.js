const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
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

async function app(t,{enabled=true,empty=false,networks='',env={}}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-routing-app-')),pack=path.join(dir,'pack');
  await fs.mkdir(path.join(pack,'one'),{recursive:true});
  for(const f of ['elevation.f32','hillshade.png','recorded.geojson','contours.geojson'])await fs.writeFile(path.join(pack,'one',f),'fixture');
  await fs.writeFile(path.join(pack,'manifest.json'),JSON.stringify({version:1,datasetId:'a'.repeat(64),cases:[{id:'one',source:{nativeSpacingMetres:1},files:{}}]}));
  let fetches=0;
  const cache=createCache({fetchImpl:async()=>{fetches++;return new Response(Buffer.from([0x1a,0x00]),{headers:{'Content-Type':'application/x-protobuf'}});}});
  const config=loadConfig({DATA_DIR:path.join(dir,'data'),PORT:'0',CLEANUP_INTERVAL_MINUTES:'0',CACHE_MAX_GIB:'0',CACHE_MIN_FREE_GIB:'0',PREFETCH_RADIUS:'0',NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0',ADMIN_ALLOWED_NETWORKS:networks,REVIEW_ENABLED:enabled?'1':'0',...(enabled&&!empty?{REVIEW_DATA_DIR:pack}:{} ),...env});
  const instance=await createApp(config,{cache,renderer:{stats:{},close(){}}});
  const listener=await new Promise(resolve=>{const s=instance.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const url=`http://127.0.0.1:${listener.address().port}`;instance.app.locals.internalOrigin=url;
  t.after(async()=>{instance.close();listener.closeAllConnections();await new Promise(r=>listener.close(r));await fs.rm(dir,{recursive:true,force:true});});
  return {url,config,fetches:()=>fetches};
}

test('public routing supports studies without management access and shares the normalized tile cache',async t=>{
  const s=await app(t);
  const get=p=>fetch(s.url+p);
  assert.match(await (await get('/')).text(),/routing-link/);
  assert.deepEqual((await (await get('/api/providers')).json()).routing,{href:'/routing/'});
  assert.equal((await get('/api/logs')).status,403,'public routing does not grant access to private logs');
  const redirect=await fetch(s.url+'/routing',{redirect:'manual'});assert.equal(redirect.status,302);assert.equal(redirect.headers.get('location'),'/routing/');
  const page=await get('/routing/');assert.equal(page.status,200);assert.match(await page.text(),/src="\.\/review.mjs"/);
  assert.equal(page.headers.get('access-control-allow-origin'),null);
  const manifest=await (await get('/routing/data/manifest.json')).json();assert.equal(manifest.application.qtopo,true);assert.equal(manifest.datasetId,'a'.repeat(64));
  for(const p of ['asset-checksum.mjs','vendor/hashes/sha2.js','vendor/hashes/_md.js','vendor/hashes/_u64.js','vendor/hashes/utils.js','review.mjs','urls.mjs','qld-context.mjs','studies.mjs','study-map.mjs','study-draft.mjs','map-search.mjs','preview.mjs','routing-worker.mjs','vendor/maplibre-gl.mjs','data/one/elevation.f32'])assert.equal((await get('/routing/'+p)).status,200,p);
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
  assert.equal((await post('delete')).status,200);
  const removed=await(await get('/routing/data/manifest.json')).json();assert.deepEqual(removed.deletedCaseIds,['one']);assert.deepEqual(removed.cases,[]);
  assert.equal(removed.deletedStudies,undefined);assert.equal((await get('/routing/data/one/elevation.f32')).status,404);
  assert.equal((await post('restore')).status,410);
  assert.equal((await post('delete')).status,200,'permanent deletion is idempotent');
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
