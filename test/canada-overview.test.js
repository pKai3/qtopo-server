const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {gunzipSync}=require('node:zlib');
const {validateStyleMin,expression,latest}=require('@maplibre/maplibre-gl-style-spec');
const {loadConfig}=require('../lib/config');
const {createProviders}=require('../lib/providers');
const {seedStyles,getStyle,createStyleCache}=require('../lib/styles');
const {CANADA_OVERVIEW_SOURCE,addCanadaOverview}=require('../lib/canada-overview');
const {atomicWrite}=require('../lib/utils');
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/YYbL4QAAAAASUVORK5CYII=','base64');
async function setup(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-canada-overview-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir,PORT:'0',REVIEW_ENABLED:'0',NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0',
    CLEANUP_INTERVAL_MINUTES:'0',CACHE_MAX_GIB:'0',CACHE_MIN_FREE_GIB:'0',PREFETCH_RADIUS:'0'});
  const providers=createProviders(config);await seedStyles(config,providers);return {config,providers};
}
const valueAt=(layer,key,zoom)=>{
  const parsed=expression.createPropertyExpression(layer.paint[key],key,latest[`paint_${layer.type}`][key]);
  assert.equal(parsed.result,'success');return parsed.value.evaluate({zoom});
};
async function listen(t,handler) {
  const server=http.createServer(handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  return `http://127.0.0.1:${server.address().port}`;
}

test('Canadian overview uses actual world vegetation classes and separate park polygons below native detail',async t=>{
  const {config,providers}=await setup(t),style=await getStyle(config,providers.canada);
  assert.deepEqual(validateStyleMin(style),[]);
  const overview=style.layers.filter(layer=>layer.source===CANADA_OVERVIEW_SOURCE);
  assert.equal(overview.length,4);assert.ok(overview.every(layer=>layer.type==='fill'));
  // Public World_Basemap_v2 tile 6/21/9, retrieved 2026-12-03:
  // https://basemaps.arcgis.com/arcgis/rest/services/World_Basemap_v2/VectorTileServer/tile/6/21/9.pbf
  // Broad Vancouver Island overview; no study or user-specific coordinates.
  let bytes=await fs.readFile(path.join(__dirname,'fixtures/world-canada-overview-z6.pbf'));
  if(bytes[0]===31&&bytes[1]===139)bytes=gunzipSync(bytes);
  const {VectorTile}=await import('@mapbox/vector-tile'),{PbfReader}=await import('pbf');
  const tile=new VectorTile(new PbfReader(bytes));
  for(const layer of overview) {
    const native=tile.layers[layer['source-layer']];assert.ok(native?.length,layer['source-layer']);
    let matches=0;
    for(let i=0;i<native.length;i++)if(!layer.filter||native.feature(i).properties._symbol===layer.filter[2])matches++;
    assert.ok(matches,`${layer.id} matches published features`);
    assert.ok(valueAt(layer,'fill-opacity',6)>0);
    const end=layer['source-layer']==='Vegetation small scale'?9:10;
    assert.equal(layer.maxzoom,end);assert.equal(valueAt(layer,'fill-opacity',end),0);
  }
  const lastOverview=Math.max(...overview.map(layer=>style.layers.indexOf(layer)));
  for(const id of ['Land Features/Wooded Area/(9-24)','Snow and Ice/Glaciers_Large/(6-9)/2','Hydro Features/Waterbody/Medium/(5-7)']) {
    assert.ok(style.layers.findIndex(layer=>layer.id===id)>lastOverview,`${id} retains precedence`);
  }
  const source=style.sources[CANADA_OVERVIEW_SOURCE];
  assert.deepEqual(source.tiles,['/vector/world/{z}/{x}/{y}.pbf']);assert.equal(source.maxzoom,9);
  assert.match(source.attribution,/Esri/);assert.equal(source.sparse,undefined);assert.equal(source.url,undefined);
  assert.equal(style.sprite,'/resources/canada/sprites/sprite');assert.equal(style.glyphs,'/resources/canada/fonts/{fontstack}/{range}.pbf');
  assert.deepEqual(style.sources.esri.tiles,['/vector/canada/{z}/{x}/{y}.pbf']);
  const before=structuredClone(style);addCanadaOverview(style);assert.deepEqual(style,before,'repeated normalization is idempotent');
});

test('overview ground blends into detailed land while custom styles stay intact',async t=>{
  const {config,providers}=await setup(t),style=await getStyle(config,providers.canada);
  const land=style.layers.find(layer=>layer.id==='Administrative Features/Geopolitical Region/Large/(7-10)/Canada');
  assert.equal(valueAt(land,'fill-color',6).toString(),'rgba(244,243,236,1)');
  assert.equal(valueAt(land,'fill-color',9).toString(),'rgba(235,232,223,1)');
  assert.equal(valueAt(land,'fill-color',15).toString(),'rgba(235,232,223,1)');
  assert.equal(land.maxzoom,undefined,'cached native land remains usable above its old range');
  const ground=style.layers.find(layer=>layer.id==='Administrative Features/Geopolitical Boundary/(12-24)/Canada');
  assert.equal(ground.paint['fill-color'],'#EBE8DF');
  assert.equal(style.layers.find(layer=>layer.id==='Snow and Ice/Glaciers/(9-24)/2').paint['fill-color'],'#ECF5F8');
  assert.equal(valueAt(style.layers.find(layer=>layer.id==='Background/Waterbody/Oceans/(1-7)/1'),'fill-color',13).toString(),'rgba(171,225,246,1)');
  land.paint['fill-color']='#123456';style.layers[0].paint['background-color']='#654321';
  const vegetation=style.layers.find(layer=>layer.source===CANADA_OVERVIEW_SOURCE);vegetation.paint['fill-color']='#987654';
  style.sources[CANADA_OVERVIEW_SOURCE].url='https://untrusted.invalid/tiles';
  style.sources[CANADA_OVERVIEW_SOURCE].tiles=['https://untrusted.invalid/{z}/{x}/{y}.pbf'];
  const custom=await getStyle(config,providers.canada,style);
  assert.equal(custom.layers.find(layer=>layer.id===land.id).paint['fill-color'],'#123456');
  assert.equal(custom.layers[0].paint['background-color'],'#654321');
  assert.equal(custom.layers.find(layer=>layer.id===vegetation.id).paint['fill-color'],'#987654');
  assert.deepEqual(custom.sources[CANADA_OVERVIEW_SOURCE].tiles,['/vector/world/{z}/{x}/{y}.pbf']);
  assert.equal(custom.sources[CANADA_OVERVIEW_SOURCE].url,undefined,'generated source is always the fixed local proxy');
  const minimal={version:8,sources:{},layers:[{id:'custom',type:'background',paint:{'background-color':'white'}}]};
  assert.deepEqual(addCanadaOverview(structuredClone(minimal)),minimal,'entirely custom styles do not gain unsolicited layers');
  const prepared=await createStyleCache(config).get(providers.canada,'default-no-hillshade');
  assert.equal(prepared.atZoom(5).style.sources.esri.maxzoom,5);
  assert.equal(prepared.atZoom(5).style.sources[CANADA_OVERVIEW_SOURCE].maxzoom,9,'CBMT parent selection cannot cap world data');
  assert.deepEqual(prepared.atZoom(null).style,{version:8,sources:{},layers:[]},'no-CBMT-coverage raster behavior remains unchanged');
});

test('browser and raster overview tiles share the existing world proxy and raw cache',async t=>{
  const {config,providers}=await setup(t),calls=[],jobs=[];
  const bytes=await fs.readFile(path.join(__dirname,'fixtures/world-canada-overview-z6.pbf'));
  const decoded=bytes[0]===31&&bytes[1]===139?gunzipSync(bytes):bytes;
  const upstream=await listen(t,(req,res)=>{calls.push(req.url);if(req.url==='/world/6/21/9.pbf')return res.end(bytes);res.writeHead(404);res.end();});
  providers.world={...providers.world,upstream:`${upstream}/world/{z}/{y}/{x}.pbf`};
  const instance=await require('../server').createApp(config,{providers,nativeZoom:async()=>5,
    renderer:{stats:{},close(){},async render(job){jobs.push(job);
      const template=job.style.sources[CANADA_OVERVIEW_SOURCE].tiles[0];
      const response=await fetch(template.replace('{z}','6').replace('{x}','9').replace('{y}','21'));
      assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),decoded);
      for(const output of job.outputs||[job])await atomicWrite(output.outPath,PNG);
    }}});
  t.after(()=>instance.close());const url=await listen(t,instance.app);instance.app.locals.internalOrigin=url;
  const response=await fetch(url+'/styles/default-no-hillshade/canada.json');assert.equal(response.status,200);
  const style=await response.json(),source=style.sources[CANADA_OVERVIEW_SOURCE];
  assert.deepEqual(validateStyleMin(style),[]);assert.equal(style.sources.esri.sparse,true);
  assert.equal(source.sparse,undefined);assert.deepEqual(source.tiles,[url+'/vector/world/{z}/{x}/{y}.pbf']);
  const tile=await fetch(source.tiles[0].replace('{z}','6').replace('{x}','9').replace('{y}','21'));
  assert.equal(tile.status,200);assert.deepEqual(Buffer.from(await tile.arrayBuffer()),decoded);
  const raster=await fetch(url+'/raster/default-no-hillshade/canada/6/9/21.png');assert.equal(raster.status,200);await raster.arrayBuffer();
  assert.equal(jobs.length,1);assert.equal(jobs[0].style.sources.esri.maxzoom,5);
  assert.equal(jobs[0].style.sources[CANADA_OVERVIEW_SOURCE].maxzoom,9);
  assert.deepEqual(calls,['/world/6/21/9.pbf'],'browser and renderer reuse one world download');
});
