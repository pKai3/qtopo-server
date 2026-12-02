const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {gunzipSync}=require('node:zlib');
const {validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {loadConfig}=require('../lib/config');
const {createProviders,tileURL}=require('../lib/providers');
const {seedStyles,getStyle,createStyleCache,absoluteStyle}=require('../lib/styles');
const {atomicWrite}=require('../lib/utils');
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/YYbL4QAAAAASUVORK5CYII=','base64');
async function setup(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-canada-'));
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

test('Canada is an explicit federal vector provider with credits and no automatic regional takeover',async t=>{
  const {config,providers}=await setup(t),p=providers.canada;
  assert.equal(config.defaultProvider,'qld');assert.equal(p.name,'Canada Topographic (CBMT)');
  assert.equal(p.type,'vector');assert.equal(p.hidden,undefined);assert.equal(p.previewOnly,undefined);
  assert.equal(p.maxzoom,23);assert.match(p.tileMap,/CBMT_CBCT_3857_V_OSM\/VectorTileServer\/tilemap\?f=json$/);
  assert.match(tileURL(p,13,1296,2780),/\/tile\/13\/2780\/1296\.pbf$/);
  assert.match(p.attribution,/OpenStreetMap/);assert.match(p.attribution,/Natural Resources Canada/);assert.match(p.attribution,/Open Government Licence/);
  const auto=(await createStyleCache(config).getAuto(providers,'readable',{browser:true})).style;
  assert.ok(!JSON.stringify(auto.sources).includes('/canada/'),'Canada remains a user choice; global bounds are not a country mask');
});

test('CBMT styles normalize relative resources, retain published detail and supply opaque ground for PNGs',async t=>{
  const {config,providers}=await setup(t),p=providers.canada;
  const raw=JSON.parse(await fs.readFile(p.stylePath)),relative=structuredClone(raw);
  relative.sources.esri.url='../../';relative.sources.esri.tiles=['../../tile/{z}/{y}/{x}.pbf'];
  relative.glyphs='../fonts/{fontstack}/{range}.pbf';relative.sprite='../sprites/sprite';
  const style=await getStyle(config,p,relative),live=absoluteStyle(style,'https://maps.example');
  assert.deepEqual(validateStyleMin(style),[]);assert.equal(style.layers.length,raw.layers.length+1);
  assert.equal(style.sources.esri.url,undefined);assert.deepEqual(style.sources.esri.tiles,['/vector/canada/{z}/{x}/{y}.pbf']);
  assert.equal(style.sources.esri.maxzoom,23);assert.equal(style.sources.esri.attribution,p.attribution);
  assert.equal(style.sprite,'/resources/canada/sprites/sprite');assert.equal(style.glyphs,'/resources/canada/fonts/{fontstack}/{range}.pbf');
  assert.equal(live.sprite,'https://maps.example/resources/canada/sprites/sprite');
  assert.equal(live.glyphs,'https://maps.example/resources/canada/fonts/{fontstack}/{range}.pbf');
  assert.deepEqual(style.layers[0],{id:'qtopo-canada-background',type:'background',paint:{'background-color':'#F1F1F1'}});
  assert.deepEqual(style.layers.slice(1),raw.layers,'normalization retains original labels, symbols and feature drawing order');
  assert.match(style.metadata['qtopo:provenance'].license,/open-government-licence-canada$/);
  assert.match(style.metadata['qtopo:provenance'].sha256,/^[a-f0-9]{64}$/);
  const prepared=await createStyleCache(config).get(p,'default-no-hillshade');
  assert.deepEqual(validateStyleMin(prepared.style),[]);assert.equal(prepared.atZoom(13).style.sources.esri.maxzoom,13);
  assert.notEqual(prepared.atZoom(13).revision,prepared.atZoom(15).revision,'native parents cannot share rendered cache identities');
  assert.deepEqual(prepared.atZoom(null).style,{version:8,sources:{},layers:[]});
  raw.name='Local Canadian style edit';await fs.writeFile(p.stylePath,JSON.stringify(raw));await seedStyles(config,providers);
  assert.equal(JSON.parse(await fs.readFile(p.stylePath)).name,raw.name,'startup preserves installed style edits');
});

test('real BC and Alberta vector fixtures have contours, labels and trails used by the CBMT style',async t=>{
  const {config,providers}=await setup(t),style=await getStyle(config,providers.canada);
  const {VectorTile}=await import('@mapbox/vector-tile'),{PbfReader}=await import('pbf');
  for(const area of ['garibaldi-z13','banff-z14']) {
    let bytes=await fs.readFile(path.join(__dirname,`fixtures/canada-${area}.pbf`));
    if(bytes[0]===31&&bytes[1]===139)bytes=gunzipSync(bytes);
    const tile=new VectorTile(new PbfReader(bytes));
    for(const [pattern,type]of [[/^Contours\/.*\/Index$/,'line'],[/^Contours\/.*\/Index\/label$/,'symbol'],[/^Trail\//,'line'],[/^Waterbody\/50k/,'fill']]) {
      const names=Object.keys(tile.layers).filter(name=>pattern.test(name)&&tile.layers[name].length);
      assert.ok(names.length,`${area} contains ${pattern}`);
      assert.ok(style.layers.some(layer=>layer.type===type&&names.includes(layer['source-layer'])),`${area} has matching ${type} styling`);
    }
  }
});

test('Canadian HTTP paths use versioned sprites, local glyphs and sparse native parents',async t=>{
  const {config,providers}=await setup(t),calls=[],jobs=[];
  const pbf=await fs.readFile(path.join(__dirname,'fixtures/canada-garibaldi-z13.pbf'));
  const upstream=await listen(t,(req,res)=>{
    calls.push(req.url);
    if(req.url.startsWith('/fonts/'))return res.end(Buffer.from([10,0]));
    if(/^\/sprites\/official-v1(?:@2x)?\.json$/.test(req.url)){res.setHeader('Content-Type','application/json');return res.end('{}');}
    if(/^\/sprites\/official-v1(?:@2x)?\.png$/.test(req.url)){res.setHeader('Content-Type','image/png');return res.end(PNG);}
    if(req.url.startsWith('/tile/'))return res.end(pbf);
    res.writeHead(404);res.end();
  });
  providers.canada={...providers.canada,upstream:`${upstream}/tile/{z}/{y}/{x}.pbf`,resourceBase:upstream,spriteUrl:`${upstream}/sprites/official-v1`};
  const instance=await require('../server').createApp(config,{providers,nativeZoom:async(_p,tile)=>tile.x===0?null:Math.min(tile.z,13),
    renderer:{stats:{},close(){},async render(job){jobs.push(job);for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);}}});
  t.after(()=>instance.close());const url=await listen(t,instance.app);instance.app.locals.internalOrigin=url;
  const catalog=await(await fetch(url+'/api/providers')).json(),entry=catalog.providers.find(p=>p.id==='canada');
  assert.equal(entry.name,'Canada Topographic (CBMT)');assert.equal(entry.maxzoom,18);assert.equal(entry.style,'/styles/canada.json');
  assert.equal(entry.raster,url+'/raster/canada/{z}/{x}/{y}.png');assert.equal(entry.bakedHillshade,false);
  const response=await fetch(url+'/styles/canada.json');assert.equal(response.status,200);const style=await response.json();
  assert.deepEqual(validateStyleMin(style),[]);assert.equal(style.sources.esri.sparse,true);
  assert.equal(style.sources.esri.tiles[0],url+'/vector/canada/{z}/{x}/{y}.pbf?sparse=1');
  let tile=await fetch(url+'/vector/canada/13/1296/2780.pbf?sparse=1');assert.equal(tile.status,200);await tile.arrayBuffer();
  assert.ok(calls.includes('/tile/13/2780/1296.pbf'));
  const before=calls.length;
  assert.equal((await fetch(url+'/vector/canada/14/2592/5560.pbf?sparse=1')).status,404,'browser overzooms true indexed parents');
  assert.equal((await fetch(url+'/vector/canada/14/0/5560.pbf?sparse=1')).status,204);
  assert.equal(calls.length,before);
  for(const file of ['sprite.json','sprite.png','sprite@2x.json','sprite@2x.png']) {
    const response=await fetch(url+'/resources/canada/sprites/'+file);assert.equal(response.status,200);await response.arrayBuffer();
    assert.ok(calls.includes('/sprites/official-v1'+file.slice('sprite'.length)));
  }
  const glyph=await fetch(url+'/resources/canada/fonts/Aboriginal%20Serif%20Bold%20Italic/0-255.pbf');assert.equal(glyph.status,200);await glyph.arrayBuffer();
  assert.ok(calls.includes('/fonts/Aboriginal%20Serif%20Bold%20Italic/0-255.pbf'));
  tile=await fetch(url+'/raster/default-no-hillshade/canada/14/2592/5560.png');assert.equal(tile.status,200);await tile.arrayBuffer();
  const job=jobs.at(-1);assert.equal(job.kind,'vector');assert.equal(job.style.sources.esri.maxzoom,13);
  assert.equal(job.style.glyphs,url+'/resources/canada/fonts/{fontstack}/{range}.pbf');
  assert.equal(job.style.layers[0].paint['background-color'],'#F1F1F1');
  assert.equal(job.style.sprite,url+'/resources/canada/sprites/sprite');
});
