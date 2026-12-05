const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const zlib=require('node:zlib');
const {loadConfig}=require('../lib/config');
const {createProviders,tileURL}=require('../lib/providers');
const {seedStyles,getStyle,createStyleCache}=require('../lib/styles');
const {validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {atomicWrite}=require('../lib/utils');
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/YYbL4QAAAAASUVORK5CYII=','base64');
const fixturePath=path.join(__dirname,'fixtures/vic-falls-creek.pbf');
async function setup(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-state-providers-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir,PORT:'0',REVIEW_ENABLED:'0',NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0',
    CLEANUP_INTERVAL_MINUTES:'0',CACHE_MAX_GIB:'0',CACHE_MIN_FREE_GIB:'0',PREFETCH_RADIUS:'0'});
  const providers=createProviders(config);await seedStyles(config,providers);return {config,providers};
}
async function listen(t,handler) {
  const server=http.createServer(handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  return `http://127.0.0.1:${server.address().port}`;
}

test('new state previews retain their actual format and only add VIC to the automatic basemap',async t=>{
  const {config,providers}=await setup(t);
  assert.equal(config.defaultProvider,'qld');
  for(const [id,type]of [['vic','vector'],['tas-topo','raster'],['sa-topo','raster']]){
    const provider=providers[id];assert.equal(provider.type,type);assert.equal(provider.previewOnly,true);assert.ok(provider.note);
    assert.ok(provider.bounds[0]<provider.center[0]&&provider.center[0]<provider.bounds[2]);
    assert.ok(provider.bounds[1]<provider.center[1]&&provider.center[1]<provider.bounds[3]);
    assert.match(tileURL(provider,14,14894,9999),/\/tile\/14\/9999\/14894(?:\.pbf)?$/);
    assert.equal(!!provider.bakedHillshade,id!=='vic');
  }
  assert.equal(providers.qld.bakedHillshade,undefined);assert.equal(providers['nsw-topo'].bakedHillshade,undefined,'only verified baked-shade sources suppress live shading');
  const auto=(await createStyleCache(config).getAuto(providers,'readable',{browser:true})).style;
  assert.match(auto.sources['vic:esri'].tiles[0],/\/vector\/vic\/.*region=vic/);
  assert.ok(!JSON.stringify(auto).match(/\/raster\/(?:tas-topo|sa-topo)\//),'raster-only previews do not enter Automatic');
});

test('VIC official style and real tile remain compatible through local source/resource normalization',async t=>{
  const {config,providers}=await setup(t),style=await getStyle(config,providers.vic);
  assert.equal(style.layers.filter(layer=>!layer.id.startsWith('world-contour/')).length,399);assert.ok(style.layers.some(layer=>layer.source==='world-contours'));assert.deepEqual(validateStyleMin(style),[]);
  assert.equal(style.glyphs,'/resources/auto/fonts/{fontstack}/{range}.pbf');assert.equal(style.sprite,'/resources/vic/sprites/sprite');
  assert.deepEqual(style.sources.esri.tiles,['/vector/vic/{z}/{x}/{y}.pbf']);assert.equal(style.sources.esri.url,undefined);
  assert.equal(style.sources.esri.maxzoom,23);assert.match(style.sources.esri.attribution,/State of Victoria/);
  const {VectorTile}=await import('@mapbox/vector-tile'),{PbfReader}=await import('pbf');
  const data=await fs.readFile(fixturePath),decoded=data[0]===0x1f&&data[1]===0x8b?zlib.gunzipSync(data):data;
  const tile=new VectorTile(new PbfReader(decoded)),names=new Set(Object.keys(tile.layers));
  assert.equal(names.size,20);assert.ok(style.layers.some(layer=>names.has(layer['source-layer'])&&layer.type==='symbol'));
  const prepared=await createStyleCache(config).get(providers.vic,'default-no-hillshade');
  assert.deepEqual(validateStyleMin(prepared.style),[]);
  assert.equal(prepared.atZoom(15).style.sources.esri.maxzoom,15);
  assert.ok(!prepared.atZoom(null).style.sources.esri,'missing VIC tile coverage drops only VIC geometry');
  assert.ok(prepared.atZoom(15).style.sources['world-contours'],'World contours retain their own source when VIC is available');
  const edited=JSON.parse(await fs.readFile(providers.vic.stylePath));edited.name='Local VIC edit';
  await fs.writeFile(providers.vic.stylePath,JSON.stringify(edited));await seedStyles(config,providers);
  assert.equal(JSON.parse(await fs.readFile(providers.vic.stylePath)).name,'Local VIC edit','restart never overwrites installed style edits');
});

test('TAS and SA styles contain raster sources with baked labels and no vector masquerade',async t=>{
  const {config,providers}=await setup(t);
  for(const id of ['tas-topo','sa-topo']){
    const style=await getStyle(config,providers[id]);assert.deepEqual(validateStyleMin(style),[]);
    assert.equal(style.sources[id].type,'raster');assert.equal(style.sources[id].tileSize,256);assert.equal(style.sources[id].maxzoom,18);
    assert.deepEqual(style.sources[id].tiles,[`/raster/${id}/{z}/{x}/{y}.png`]);
    assert.deepEqual(style.layers.map(layer=>layer.type),['raster']);
  }
});

test('provider HTTP paths serve VIC features/resources and raster-only TAS/SA from bounded local fixtures',async t=>{
  const {config,providers}=await setup(t),calls=[],jobs=[],pbf=await fs.readFile(fixturePath);
  const upstream=await listen(t,(req,res)=>{
    calls.push(req.url);
    if(req.url.startsWith('/vic/fonts/'))return res.end(Buffer.from([10,0]));
    if(req.url==='/vic/sprites/sprite.json'){res.setHeader('Content-Type','application/json');return res.end('{}');}
    if(req.url.startsWith('/vic/tile/'))return res.end(pbf);
    if(/^\/(tas-topo|sa-topo)\/tile\//.test(req.url)){res.setHeader('Content-Type','image/png');return res.end(PNG);}
    res.writeHead(404);res.end();
  });
  for(const id of ['vic','tas-topo','sa-topo'])providers[id]={...providers[id],upstream:`${upstream}/${id}/tile/{z}/{y}/{x}${id==='vic'?'.pbf':''}`,resourceBase:`${upstream}/${id}`};
  const {createApp}=require('../server');
  const instance=await createApp(config,{providers,nativeZoom:async(p,tile)=>p.id==='vic'?(tile.x===0?null:Math.min(tile.z,15)):tile.z,
    renderer:{stats:{},close(){},async render(job){jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);}}});
  t.after(()=>instance.close());const url=await listen(t,instance.app);instance.app.locals.internalOrigin=url;
  const catalog=await(await fetch(url+'/api/providers')).json();
  for(const id of ['vic','tas-topo','sa-topo']){const p=catalog.providers.find(p=>p.id===id);assert.equal(p.previewOnly,true);assert.equal(p.maxzoom,18);assert.ok(p.note);assert.equal(p.bakedHillshade,id!=='vic');}
  let response=await fetch(url+'/styles/vic.json');assert.equal(response.status,200);
  const style=await response.json();assert.deepEqual(validateStyleMin(style),[]);assert.equal(style.sources.esri.sparse,true);
  assert.equal(style.sources.esri.tiles[0],url+'/vector/vic/{z}/{x}/{y}.pbf?sparse=1');
  response=await fetch(url+'/vector/vic/14/14894/9999.pbf?sparse=1');assert.equal(response.status,200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),pbf[0]===0x1f&&pbf[1]===0x8b?zlib.gunzipSync(pbf):pbf);assert.ok(calls.includes('/vic/tile/14/9999/14894.pbf'));
  const before=calls.length;
  assert.equal((await fetch(url+'/vector/vic/18/238304/159984.pbf?sparse=1')).status,404,'sparse descendants request a true parent');
  assert.equal((await fetch(url+'/vector/vic/14/0/0.pbf?sparse=1')).status,204,'absent branches stay empty');
  assert.equal(calls.length,before,'missing VIC tiles do not become failing upstream requests');
  response=await fetch(url+'/resources/vic/fonts/Corbel%20Regular/0-255.pbf');assert.equal(response.status,200);await response.arrayBuffer();
  response=await fetch(url+'/resources/vic/sprites/sprite.json');assert.equal(response.status,200);assert.deepEqual(await response.json(),{});
  assert.ok(calls.includes('/vic/fonts/Corbel%20Regular/0-255.pbf'));assert.ok(calls.includes('/vic/sprites/sprite.json'));
  for(const id of ['tas-topo','sa-topo']){
    response=await fetch(url+`/raster/${id}/14/14894/9999.png`);assert.equal(response.status,200);await response.arrayBuffer();
    const job=jobs.at(-1);assert.equal(job.kind,'image');assert.equal(job.size,256);assert.equal(job.style,undefined);
    assert.ok(calls.includes(`/${id}/tile/14/9999/14894`));
    assert.equal((await fetch(url+`/raster/${id}/14/14894/9999.png?layers=labels`)).status,400);
    assert.equal((await fetch(url+`/vector/${id}/14/14894/9999.pbf`)).status,404);
  }
  response=await fetch(url+'/raster/default-no-hillshade/vic/18/238304/159984.png');assert.equal(response.status,200);await response.arrayBuffer();
  const rendered=jobs.at(-1);assert.equal(rendered.kind,'vector');assert.equal(rendered.style.sources.esri.maxzoom,15);
  assert.equal(rendered.style.glyphs,url+'/resources/auto/fonts/{fontstack}/{range}.pbf');
  assert.ok(!JSON.stringify(rendered.style.sources).includes('hillshade'),'explicit unshaded rendering contains no baked overlay');
});
