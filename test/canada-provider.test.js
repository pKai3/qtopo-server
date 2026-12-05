const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {gunzipSync}=require('node:zlib');
const {validateStyleMin,expression,latest}=require('@maplibre/maplibre-gl-style-spec');
const {loadConfig}=require('../lib/config');
const {createProviders,tileURL}=require('../lib/providers');
const {seedStyles,getStyle,createStyleCache,absoluteStyle}=require('../lib/styles');
const {CANADA_PALETTE,retainCanadaLandFallbacks,normalizeCanadaPalette,canadaGroundColor,orderCanadaIslandRelief}=require('../lib/canada-palette');
const {CANADA_OVERVIEW_SOURCE}=require('../lib/canada-overview');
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

test('Automatic uses Canada’s federal source with a country mask and keeps explicit Canada available',async t=>{
  const {config,providers}=await setup(t),p=providers.canada;
  assert.equal(config.defaultProvider,'qld');assert.equal(p.name,'Canada Topographic (CBMT)');
  assert.equal(p.type,'vector');assert.equal(p.hidden,undefined);assert.equal(p.previewOnly,undefined);
  assert.equal(p.maxzoom,23);assert.match(p.tileMap,/CBMT_CBCT_3857_V_OSM\/VectorTileServer\/tilemap\?f=json$/);
  assert.match(tileURL(p,13,1296,2780),/\/tile\/13\/2780\/1296\.pbf$/);
  assert.match(p.attribution,/OpenStreetMap/);assert.match(p.attribution,/Natural Resources Canada/);assert.match(p.attribution,/Open Government Licence/);
  const auto=(await createStyleCache(config).getAuto(providers,'readable',{browser:true})).style;
  assert.match(auto.sources['canada:esri'].tiles[0],/\/vector\/canada\/.*region=canada/);
  assert.ok(auto.layers.some(l=>l.id.startsWith('canada:')&&l.layout?.['text-font']));
  assert.deepEqual(validateStyleMin(auto),[]);
  assert.ok(auto.sources['world:esri'].tiles.every(url=>url.includes('region=world')&&!url.includes('worldOverview')));
  assert.ok(auto.layers.filter(l=>l.source==='world:esri').every(l=>l.minzoom>=6));
  assert.ok(auto.sources['overview:world:esri'].tiles.every(url=>!url.includes('region=')));
  const overview=auto.layers.filter(l=>l.source==='overview:world:esri');
  assert.ok(auto.sources['overview:world:esri'].maxzoom>=6,'the overview retains the z6 tile detail');
  const cutover=auto.layers.find(l=>l.id==='canada:Background/Waterbody/Oceans/(1-7)/1').minzoom;
  assert.ok(cutover>6&&cutover<6.05,'native z6 overview buckets survive at fractional camera zoom 5.958');
  assert.ok(overview.filter(l=>l.type==='line'||l.type==='symbol').every(l=>l.maxzoom<=cutover));
  assert.ok(overview.some(l=>l.type==='symbol'&&l.maxzoom===cutover));
  const marine=overview.find(l=>l['source-layer']==='Marine area');
  assert.ok(marine.maxzoom>6 && marine.maxzoom<8,'water survives the handoff while detailed tiles arrive');
  assert.ok(auto.layers.indexOf(marine)<auto.layers.findIndex(l=>l.id.startsWith('canada:')&&l.type==='fill'));
  assert.ok(overview.filter(l=>l.maxzoom>cutover).every(l=>l.type==='fill'&&['Land','Marine area','Bathymetry'].includes(l['source-layer'])));
  assert.ok(auto.layers.filter(l=>l.id.startsWith('canada:')).every(l=>l.minzoom>=6));
  const raster=(await createStyleCache(config).getAuto(providers,'readable',{regionDetail:5})).style;
  assert.ok(raster.sources['overview:world:esri'].maxzoom>5,'native PNG retains its original tile detail');
  assert.ok(raster.layers.filter(l=>l.source==='overview:world:esri').every(l=>l.maxzoom<=6));
});

test('CBMT styles normalize relative resources, retain published detail and supply opaque ground for PNGs',async t=>{
  const {config,providers}=await setup(t),p=providers.canada;
  const raw=JSON.parse(await fs.readFile(p.stylePath)),relative=structuredClone(raw);
  relative.sources.esri.url='../../';relative.sources.esri.tiles=['../../tile/{z}/{y}/{x}.pbf'];
  relative.glyphs='../fonts/{fontstack}/{range}.pbf';relative.sprite='../sprites/sprite';
  const style=await getStyle(config,p,relative),live=absoluteStyle(style,'https://maps.example');
  assert.deepEqual(validateStyleMin(style),[]);assert.equal(style.layers.length,raw.layers.length+5);
  assert.equal(style.sources.esri.url,undefined);assert.deepEqual(style.sources.esri.tiles,['/vector/canada/{z}/{x}/{y}.pbf']);
  assert.equal(style.sources.esri.maxzoom,23);assert.equal(style.sources.esri.attribution,p.attribution);
  assert.equal(style.sprite,'/resources/canada/sprites/sprite');assert.equal(style.glyphs,'/resources/canada/fonts/{fontstack}/{range}.pbf');
  assert.equal(live.sprite,'https://maps.example/resources/canada/sprites/sprite');
  assert.equal(live.glyphs,'https://maps.example/resources/canada/fonts/{fontstack}/{range}.pbf');
  assert.deepEqual(style.layers[0],{id:'qtopo-canada-background',type:'background',paint:{'background-color':canadaGroundColor()}});
  assert.deepEqual(style.layers.slice(1).filter(layer=>layer.source!==CANADA_OVERVIEW_SOURCE),orderCanadaIslandRelief(normalizeCanadaPalette(retainCanadaLandFallbacks(structuredClone(raw)))).layers,'native detail remains, with known palette, fallback coverage and island relief adjustments');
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
  assert.deepEqual(job.style.layers[0].paint['background-color'],canadaGroundColor());
  assert.equal(job.style.sprite,url+'/resources/canada/sprites/sprite');
});

test('installed Canadian palettes migrate shipped fills without overwriting customized styles or changing water and glacier zoom rules',async t=>{
  const {config,providers}=await setup(t),provider=providers.canada;
  const legacy=JSON.parse(await fs.readFile(provider.stylePath)),layer=id=>legacy.layers.find(l=>l.id===id);
  const ground='Administrative Features/Geopolitical Boundary/(12-24)/Canada',overview='Administrative Features/Geopolitical Region/250K/(10-12)/Canada';
  const wood='Land Features/Wooded Area/(9-24)',customWood='Land Features/Wooded Area/(11-24)',ice='Snow and Ice/Glaciers/(9-24)/2',largeIce='Snow and Ice/Glaciers_Large/(6-9)/2',worldIce='World/Glaciers/World/(5-12)/2';
  for(const id of [ground,ice,largeIce])layer(id).paint['fill-color']='#FAFAF5';
  layer(overview).paint['fill-color']='#D5D7D4';
  layer(worldIce).paint['fill-color']='rgba(250,250,250,0.2)';layer(wood).paint['fill-color']='#E4F1E1';
  layer(customWood).paint['fill-color']='#3B7329';layer(ice).paint['fill-opacity']=.8;
  legacy.layers.unshift({id:'qtopo-canada-background',type:'background',paint:{'background-color':'#F1F1F1'}});
  legacy.name='Installed customized Canadian map';const original=JSON.stringify(legacy);await fs.writeFile(provider.stylePath,original);await seedStyles(config,providers);
  assert.equal(await fs.readFile(provider.stylePath,'utf8'),original,'startup never overwrites the installed file');
  const normalized=await getStyle(config,provider),normalizedLayer=id=>normalized.layers.find(l=>l.id===id);
  assert.deepEqual(validateStyleMin(normalized),[]);assert.equal(normalized.name,legacy.name);
  assert.equal(normalizedLayer(ground).paint['fill-color'],'#EBE8DF');assert.equal(normalizedLayer(overview).paint['fill-color'],'#EBE8DF');
  assert.equal(normalizedLayer(wood).paint['fill-color'],'#B6D7A8');assert.equal(normalizedLayer(customWood).paint['fill-color'],'#3B7329');
  const fade=expression.createPropertyExpression(normalizedLayer(wood).paint['fill-opacity'],'fill-opacity',latest.paint_fill['fill-opacity']).value;
  for(const [zoom,opacity]of [[8.9,0],[9,0],[9.5,.5],[10,1],[11,1]])assert.equal(fade.evaluate({zoom}),opacity);
  assert.equal(normalizedLayer(customWood).paint['fill-opacity'],undefined);
  assert.equal(normalizedLayer('Land Features/Woods/Island/(9-11)').paint['fill-opacity'],undefined);
  for(const id of [ice,largeIce,worldIce])assert.equal(normalizedLayer(id).paint['fill-color'],'#ECF5F8');
  assert.equal(normalizedLayer(ice).paint['fill-opacity'],.8);assert.deepEqual(normalized.layers[0].paint['background-color'],canadaGroundColor());
  assert.deepEqual(normalized.layers.filter(l=>l.source!==CANADA_OVERVIEW_SOURCE).map(l=>[l.id,l.minzoom,l.maxzoom]),orderCanadaIslandRelief(retainCanadaLandFallbacks(structuredClone(legacy))).layers.map(l=>[l.id,l.minzoom,l.maxzoom]),'native-parent fallback extends only its known land masks');
  for(const originalLayer of legacy.layers.filter(l=>/Waterbody|Watercourse/.test(l['source-layer']||'')||l.paint?.['fill-pattern'])){
    const expected=retainCanadaLandFallbacks({layers:[structuredClone(originalLayer)]}).layers[0];
    const actual=structuredClone(normalizedLayer(originalLayer.id));
    // Water colour changes alone; preserve every pattern, filter and range.
    for(const key of ['fill-color','line-color'])if(actual.paint?.[key]!==undefined)actual.paint[key]=expected.paint[key];
    assert.deepEqual(actual,expected);
  }
  const custom=structuredClone(legacy);custom.layers[0].paint['background-color']='#EFEAE0';custom.layers.find(l=>l.id===ground).paint['fill-color']=['case',['has','custom'],'#112233','#445566'];
  const customResult=await getStyle(config,provider,custom);
  assert.deepEqual(customResult.layers.find(l=>l.id===ground).paint,custom.layers.find(l=>l.id===ground).paint);assert.equal(customResult.layers[0].paint['background-color'],'#EFEAE0');
  assert.equal(JSON.stringify(legacy),original,'runtime normalization leaves caller-owned data intact');
  const prepared=await createStyleCache(config).get(provider,'default-no-hillshade');
  assert.equal(prepared.atZoom(8).style.layers.find(l=>l.id===largeIce).maxzoom,9);
  assert.equal(prepared.atZoom(13).style.layers.find(l=>l.id===largeIce).maxzoom,9);
});

test('cached Canadian parent tiles keep land above their ocean until detailed children replace them',async t=>{
  const {config,providers}=await setup(t),raw=JSON.parse(await fs.readFile(providers.canada.stylePath)),style=await getStyle(config,providers.canada);
  const ocean=raw.layers.find(layer=>layer.id==='Background/Waterbody/Oceans/(1-7)/1');
  const liveOcean=style.layers.find(layer=>layer.id===ocean.id);
  const ids=['Canada/(0-2)','Small/(2-3)/Canada','Small/(2-3)/International','Medium/(5-7)/Canada',
    'Medium/(5-7)/International','Large/(7-10)/Canada','Large/(7-10)/International','250K/(10-12)/Canada'];
  // Model the renderer's two zooms using synthetic native tile coverage: buckets
  // are built at the parent tile zoom, then filtered at the newer camera zoom.
  const visible=(layer,zoom)=>(layer.minzoom??0)<=zoom&&(layer.maxzoom??24)>zoom&&layer.layout?.visibility!=='none';
  const colorAt=(color,zoom)=>Array.isArray(color)?expression.createPropertyExpression(color,'fill-color',latest.paint_fill['fill-color']).value.evaluate({zoom}).toString():color;
  const painted=(layers,tile,point,tileZoom,cameraZoom)=>layers.filter(layer=>layer.type==='fill'&&visible(layer,tileZoom)&&visible(layer,cameraZoom)
    &&tile[layer['source-layer']]?.some(feature=>(!layer.filter||feature.symbol===layer.filter[2])&&feature.contains(point))).map(layer=>colorAt(layer.paint['fill-color'],cameraZoom)).at(-1);
  const landPoint=[1,1],seaPoint=[7,1],whole=()=>true,coast=([x])=>x<4;
  for(const suffix of ids) {
    const original=raw.layers.find(layer=>layer.id==='Administrative Features/Geopolitical Region/'+suffix),updated=style.layers.find(layer=>layer.id===original.id);
    const parentZoom=original.minzoom??0,cameraZoom=original.maxzoom+1.2;
    const tile={[ocean['source-layer']]:[{contains:whole}],[original['source-layer']]:[{symbol:original.filter?.[2],contains:coast}]};
    assert.equal(painted([ocean,original],tile,landPoint,parentZoom,cameraZoom),'#BFE9FF',`${suffix}: old parent exposes full-tile ocean`);
    assert.equal(painted([liveOcean,updated],tile,landPoint,parentZoom,cameraZoom),colorAt(updated.paint['fill-color'],cameraZoom),`${suffix}: parent preserves inland land mask`);
    assert.notEqual(painted([liveOcean,updated],tile,landPoint,parentZoom,cameraZoom),'#BFE9FF');
    assert.equal(painted([liveOcean,updated],tile,seaPoint,parentZoom,cameraZoom),colorAt(liveOcean.paint['fill-color'],cameraZoom),`${suffix}: actual sea stays blue`);
    assert.equal(updated.minzoom,original.minzoom===7?6:original.minzoom,'only the z7 lower land gate overlaps');
  }
  const parent=style.layers.find(layer=>layer.id.endsWith('Region/Large/(7-10)/Canada'));
  const native7=raw.layers.find(layer=>layer.id===parent.id);
  const lake7=style.layers.find(layer=>layer.id==='Hydro Features/Waterbody/Large/Sparse/(7-10)');
  const island7=style.layers.find(layer=>layer.id==='Land Features/Island/(7-10)');
  const tile7={[ocean['source-layer']]:[{contains:whole}],[parent['source-layer']]:[{symbol:0,contains:coast}],
    [lake7['source-layer']]:[{symbol:lake7.filter?.[2],contains:([x])=>x===2||x===3}],
    [island7['source-layer']]:[{symbol:island7.filter?.[2],contains:([x])=>x===3}]};
  assert.equal(painted([ocean,native7],tile7,landPoint,7,6.997),'#BFE9FF','z7 child formerly exposed ocean just below z7');
  assert.notEqual(painted([liveOcean,parent,lake7,island7],tile7,landPoint,7,6.997),'#BFE9FF');
  assert.equal(painted([liveOcean,parent,lake7,island7],tile7,[2,1],7,6.997),colorAt(lake7.paint['fill-color'],6.997));
  assert.notEqual(painted([liveOcean,parent,lake7,island7],tile7,[3,1],7,6.997),colorAt(lake7.paint['fill-color'],6.997),'island stays visible');
  assert.equal(painted([liveOcean,parent,lake7,island7],tile7,seaPoint,7,6.997),colorAt(liveOcean.paint['fill-color'],6.997),'ocean stays blue');
  const detailed=style.layers.find(layer=>layer.id.endsWith('Region/250K/(10-12)/Canada'));
  const highRes=style.layers.find(layer=>layer.id.endsWith('Geopolitical Boundary/(12-24)/Canada'));
  const stockHighRes=raw.layers.find(layer=>layer.id===highRes.id);
  const highResTile={[ocean['source-layer']]:[{contains:whole}],[highRes['source-layer']]:[{contains:coast}]};
  assert.equal(painted([ocean,stockHighRes],highResTile,landPoint,12,11.995),'#BFE9FF','z12 tile with a camera just below z12 formerly exposed ocean');
  assert.equal(painted([liveOcean,highRes],highResTile,landPoint,12,11.995),CANADA_PALETTE.land);
  assert.equal(painted([liveOcean,highRes],highResTile,seaPoint,12,11.995),colorAt(liveOcean.paint['fill-color'],11.995),'real water remains blue');
  const lake=style.layers.find(layer=>layer.id==='Hydro Features/Waterbody/50k/(12-24)/Permanent');
  highResTile[lake['source-layer']]=[{symbol:1,contains:([x])=>x===2}];
  assert.equal(painted([liveOcean,highRes,lake],highResTile,[2,1],12,11.995),colorAt(lake.paint['fill-color'],11.995),'inland lakes are distinct from land at the handoff');
  assert.equal(painted([liveOcean,highRes,lake],highResTile,landPoint,12,11.995),CANADA_PALETTE.land);
  const point=[3,1],old={[ocean['source-layer']]:[{contains:whole}],[parent['source-layer']]:[{symbol:0,contains:coast}]};
  const child={[ocean['source-layer']]:[{contains:whole}],[detailed['source-layer']]:[{contains:([x])=>x<2}]};
  assert.equal(painted([liveOcean,parent,detailed],old,point,8,11.2),'rgba(235,232,223,1)');
  assert.equal(painted([liveOcean,parent,detailed],child,point,11,11.2),colorAt(liveOcean.paint['fill-color'],11.2),'child tile replaces coarse coastline; parent geometry is not retained');
  assert.ok(style.layers.indexOf(detailed)>style.layers.indexOf(parent),'native finer-over-coarser drawing order remains');
  assert.deepEqual({...liveOcean,paint:ocean.paint},ocean,'only the ocean colour changes, not coverage or layer rules');
  assert.deepEqual(validateStyleMin(style),[]);
});

test('Canadian land fallback repair honors customized ranges, sources, colors and visibility',()=>{
  const id='Administrative Features/Geopolitical Region/Large/(7-10)/Canada';
  const native={id,type:'fill',source:'esri','source-layer':'Geopolitical Region/Large/(7-10)',minzoom:7,maxzoom:10,
    filter:['==','_symbol',0],layout:{visibility:'none'},paint:{'fill-color':'#123456','fill-opacity':.6}};
  for(const change of [{minzoom:8},{maxzoom:11},{source:'custom'},{'source-layer':'custom'},{type:'line'},{id:id+' custom'}]) {
    const layer={...structuredClone(native),...change},before=structuredClone(layer);
    retainCanadaLandFallbacks({layers:[layer]});assert.deepEqual(layer,before,'custom source and zoom choices remain untouched');
  }
  const style={layers:[structuredClone(native)]};retainCanadaLandFallbacks(style);
  const expected=structuredClone(native);delete expected.maxzoom;expected.minzoom=6;
  assert.deepEqual(style.layers[0],expected,'only the shipped zoom windows change, retaining local paint, filter and visibility');
  retainCanadaLandFallbacks(style);assert.deepEqual(style.layers[0],expected,'normalization is idempotent');
});

test('Canadian lake islands share the land palette and remain below every browser and PNG hillshade mode',async t=>{
  const {config,providers}=await setup(t),raw=JSON.parse(await fs.readFile(providers.canada.stylePath)),style=await getStyle(config,providers.canada);
  const islandId='Land Features/Island/(7-10)',woodsId='Land Features/Woods/Island/(9-11)';
  const island=style.layers.find(layer=>layer.id===islandId),woods=style.layers.find(layer=>layer.id===woodsId);
  assert.deepEqual(island.paint['fill-color'],canadaGroundColor());assert.equal(woods.paint['fill-color'],'#B6D7A8');
  assert.equal(island.maxzoom,10,'native water/island replacement hierarchy is retained');
  assert.deepEqual(style.layers.filter(layer=>layer.source==='esri'&&layer.type==='fill').map(layer=>layer.id),
    raw.layers.filter(layer=>layer.source==='esri'&&layer.type==='fill').map(layer=>layer.id),'water stays below islands and nested island lakes stay above');
  const once=structuredClone(style);orderCanadaIslandRelief(style);assert.deepEqual(style,once);
  const legacy=structuredClone(raw);legacy.layers.find(layer=>layer.id===islandId).paint['fill-color']='#FAFAFA';
  legacy.layers.find(layer=>layer.id===woodsId).paint['fill-color']='#E4F1E1';normalizeCanadaPalette(legacy);
  assert.deepEqual(legacy.layers.find(layer=>layer.id===islandId).paint,island.paint);
  assert.deepEqual(legacy.layers.find(layer=>layer.id===woodsId).paint,woods.paint);
  const custom=structuredClone(raw);custom.layers.find(layer=>layer.id===islandId).paint['fill-color']='#123456';
  normalizeCanadaPalette(custom);assert.equal(custom.layers.find(layer=>layer.id===islandId).paint['fill-color'],'#123456');
  const earlyDetails=raw.layers.slice(0,raw.layers.findIndex(layer=>layer.id===islandId)).filter(layer=>['line','symbol'].includes(layer.type)).map(layer=>layer.id);
  function assertShading(layers,shade) {
    const index=id=>layers.findIndex(layer=>layer.id===id),shadeIndex=index(shade);
    assert.ok(index(islandId)<shadeIndex);assert.ok(index(woodsId)<shadeIndex);
    for(const id of earlyDetails)assert.ok(index(id)>shadeIndex,`${id} remains above ${shade}`);
  }
  for(const id of ['readable','default-vector-hillshade','default-computed-hillshade']) {
    const dataset={tiles:'/relief/{z}/{x}/{y}.png',revision:'test',bounds:[-180,-85,180,85],minzoom:0,maxzoom:17};
    const profile=id==='default-computed-hillshade'?{id,rasterLayers:'all',reliefDatasets:{canada:dataset}}:{id,rasterLayers:'all'};
    const prepared=await createStyleCache(config).get(providers.canada,profile);
    const shade=prepared.style.layers.find(layer=>layer.id==='qtopo-default-global-hillshade'||layer.id==='qtopo-relief');
    assert.ok(shade,`${id} contains shading`);assertShading(prepared.style.layers,shade.id);
  }
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  for(const [mode,id]of [['light','world-hillshade'],['global-vector','global-vector-hillshade'],['mapterhorn','mapterhorn-hillshade'],['compute','qtopo-relief']]) {
    const current=structuredClone(style),map={getStyle:()=>current,getLayer:id=>current.layers.find(layer=>layer.id===id),getSource:id=>current.sources[id],
      addSource(id,source){current.sources[id]=source;},removeSource(id){delete current.sources[id];},removeLayer(id){current.layers=current.layers.filter(layer=>layer.id!==id);},
      addLayer(layer,before){const i=current.layers.findIndex(value=>value.id===before);current.layers.splice(i<0?current.layers.length:i,0,layer);},
      setPaintProperty(id,key,value){this.getLayer(id).paint[key]=value;}};
    const overlay=createMapOverlays(map);await overlay.update({hillshade:mode,provider:'canada',heatmap:false,
      profiles:[{id:'hillshade-overlay',relief:{canada:{tiles:'/relief/{z}/{x}/{y}.png',revision:'test',minzoom:0,maxzoom:17}}}]});
    assertShading(current.layers,id);assert.deepEqual(validateStyleMin(current),[]);
  }
});

test('Canada shares World Topo water colours in explicit, automatic and raster styles',async t=>{
  const {config,providers}=await setup(t),cache=createStyleCache(config);
  const world=await getStyle(config,providers.world),canada=await getStyle(config,providers.canada);
  const find=(style,id)=>style.layers.find(layer=>layer.id===id);
  const ocean='Background/Waterbody/Oceans/(1-7)/1',lake='Hydro Features/Waterbody/50k/(12-24)/Permanent',river='Hydro Features/Watercourse/50K/(12-24)';
  const worldRamp=find(world,'Marine area/bathymetry depth 1').paint['fill-color'].stops;
  const ramp=['interpolate',['linear'],['zoom'],...worldRamp.flat()];
  assert.deepEqual(find(canada,ocean).paint['fill-color'],ramp);
  assert.deepEqual(find(canada,lake).paint['fill-color'],ramp);
  const colour=find(world,'Water line large scale').paint['line-color'];
  assert.equal(find(canada,river).paint['line-color'].at(-1),colour);
  assert.equal(find(canada,'Hydro Features/Waterbody/50k/(12-24)/Intermittent/2').paint['fill-color'],'#EDFAFF');
  for(const style of [(await cache.getAuto(providers,'readable',{browser:true})).style,(await cache.getAuto(providers,'readable',{regionDetail:13})).style]){
    assert.equal(find(style,'canada:'+lake).paint['fill-color'],find(style,'canada:'+ocean).paint['fill-color']);
    assert.equal(find(style,'canada:World/Waterbody/World/Lakes/(5-11)').paint['fill-color'],find(style,'canada:'+ocean).paint['fill-color'],'coarse Strait of Georgia uses the same fill in both water families');
    assert.equal(find(style,'canada:Hydro Features/Waterbody/250k/(10-12)').paint['fill-color'],find(style,'canada:'+ocean).paint['fill-color'],'detailed Strait of Georgia also uses the same colour');
    assert.equal(find(style,'overview:world:Marine area/bathymetry depth 1').paint['fill-color'],find(style,'canada:'+ocean).paint['fill-color']);
    assert.deepEqual(find(style,'canada:'+ocean).paint['fill-color'],find(style,'world:Marine area/bathymetry depth 1').paint['fill-color']);
  }
  const custom=JSON.parse(await fs.readFile(providers.canada.stylePath));
  find(custom,lake).paint['fill-color']='#1255aa';
  assert.equal(find(await getStyle(config,providers.canada,custom),lake).paint['fill-color'],'#1255aa');
});

test('Canadian woodland is baked at one-third opacity at the first PNG zoom',async t=>{
  const {config,providers}=await setup(t),cache=createStyleCache(config),wood='Land Features/Wooded Area/(9-24)';
  const look=(style,id)=>style.layers.find(l=>l.id===id);
  const native=(await cache.get(providers.canada,{...require('../lib/profiles').getProfile('readable'),renderedPng:true})).style;
  const explicit=(await cache.get(providers.canada,'readable')).style;
  const autoNative=(await cache.getAuto(providers,'readable',{regionDetail:9})).style;
  const autoBrowser=(await cache.getAuto(providers,'readable',{browser:true})).style;
  for(const [layer,first]of [[look(native,wood),.33],[look(explicit,wood),0],[look(autoNative,'canada:'+wood),.33],[look(autoBrowser,'canada:'+wood),0]]) {
    const opacity=expression.createPropertyExpression(layer.paint['fill-opacity'],'fill-opacity',latest.paint_fill['fill-opacity']).value;
    assert.equal(layer.minzoom,9);
    assert.equal(opacity.evaluate({zoom:9}),first);
    assert.equal(opacity.evaluate({zoom:10}),1);
  }
});
