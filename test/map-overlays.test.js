const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validateStyleMin,expression}=require('@maplibre/maplibre-gl-style-spec');
function fakeMap(){
  const style={version:8,sources:{},layers:[{id:'labels',type:'symbol',source:'base'}]},added=[];
  return {style,added,getStyle:()=>style,getLayer:id=>style.layers.find(l=>l.id===id),getSource:id=>style.sources[id],
    addSource(id,s){style.sources[id]=structuredClone(s);added.push(id);},removeSource(id){delete style.sources[id];},
    addLayer(l,before){const i=style.layers.findIndex(l=>l.id===before);if(i<0)style.layers.push(l);else style.layers.splice(i,0,l);},
    moveLayer(id,before){const layer=this.getLayer(id);this.removeLayer(id);this.addLayer(layer,before);},
    removeLayer(id){style.layers=style.layers.filter(l=>l.id!==id);},setPaintProperty(id,k,v){this.getLayer(id).paint[k]=v;}};
}

function recoveryMap(){
  const listeners=new Map(),timers=new Map(),messages=[],refreshes=[];
  let source={tiles:['/strava/one/{z}/{x}/{y}.png']},serial=0;
  const map={getSource:()=>source,on:(event,fn)=>listeners.set(event,fn),off:event=>listeners.delete(event),refreshTiles:id=>refreshes.push(id)};
  const event=(name,overrides={})=>listeners.get(name)?.({sourceId:'strava-heatmap',source:{tiles:source?.tiles},...overrides});
  return {map,messages,refreshes,listeners,timers,event,get source(){return source;},set source(next){source=next;},
    options:{onStatus:text=>messages.push(text),schedule:(fn,delay)=>{const key=++serial;timers.set(key,{fn,delay});return key;},cancel:key=>timers.delete(key)},
    retry(){const [key,timer]=timers.entries().next().value;timers.delete(key);timer.fn();},
  };
}

test('Strava tile error bursts trigger one bounded retry and successful replacement clears the warning',async()=>{
  const {createHeatmapRecovery}=await import('../public/map-overlays.mjs'),fixture=recoveryMap();
  const control=createHeatmapRecovery(fixture.map,fixture.options);control.update(fixture.source);
  for(const key of [1,2,3])fixture.event('error',{error:{status:502},tile:{tileID:{key}}});
  assert.equal(fixture.timers.size,1);assert.equal([...fixture.timers.values()][0].delay,1000);
  fixture.retry();assert.deepEqual(fixture.refreshes,['strava-heatmap']);
  fixture.event('sourcedata',{sourceDataType:'content',isSourceLoaded:true,tile:{state:'loaded',tileID:{key:3}}});
  assert.equal(fixture.messages.at(-1),'');assert.equal(fixture.timers.size,0);
  control.dispose();assert.equal(fixture.listeners.size,0);
});

test('persistent Strava failures remain visible after two retries and unrelated successful tiles do not hide them',async()=>{
  const {createHeatmapRecovery}=await import('../public/map-overlays.mjs'),fixture=recoveryMap();
  const control=createHeatmapRecovery(fixture.map,fixture.options);control.update(fixture.source);
  for(let attempt=0;attempt<3;attempt++) {
    fixture.event('error',{error:{status:503},tile:{tileID:{key:1}}});
    fixture.event('sourcedata',{sourceDataType:'content',isSourceLoaded:true,tile:{state:'loaded',tileID:{key:2}}});
    assert.notEqual(fixture.messages.at(-1),'');
    if(attempt<2)fixture.retry();
  }
  assert.equal(fixture.refreshes.length,2);assert.equal(fixture.timers.size,0);assert.match(fixture.messages.at(-1),/off and on/);
  fixture.event('sourcedata',{sourceDataType:'content',isSourceLoaded:true,tile:{state:'loaded',tileID:{key:1}}});
  assert.equal(fixture.messages.at(-1),'');control.dispose();
});

test('Strava retries and late errors cannot survive a source change, switching off or style replacement',async()=>{
  const {createHeatmapRecovery}=await import('../public/map-overlays.mjs'),fixture=recoveryMap();
  const control=createHeatmapRecovery(fixture.map,fixture.options);control.update(fixture.source);
  const old=fixture.source;fixture.event('error',{error:{status:502}});assert.equal(fixture.timers.size,1);
  fixture.source={tiles:['/strava/two/{z}/{x}/{y}.png']};control.update(fixture.source);
  assert.equal(fixture.timers.size,0);assert.equal(fixture.messages.at(-1),'');
  fixture.event('error',{source:old,error:{status:502}});assert.equal(fixture.timers.size,0);
  fixture.event('error',{error:{status:502}});control.update(null);
  fixture.event('error',{error:{status:502}});assert.equal(fixture.timers.size,0);assert.equal(fixture.messages.at(-1),'');
  control.update(fixture.source);fixture.event('error',{error:{status:502}});fixture.source=null;fixture.event('styledata');
  assert.equal(fixture.timers.size,0);assert.equal(fixture.messages.at(-1),'');control.dispose();
});

test('Strava authorization failures are reported without automatic retries',async()=>{
  const {createHeatmapRecovery}=await import('../public/map-overlays.mjs'),fixture=recoveryMap();
  const control=createHeatmapRecovery(fixture.map,fixture.options);control.update(fixture.source);
  fixture.event('error',{error:{status:403}});assert.equal(fixture.timers.size,0);assert.match(fixture.messages.at(-1),/selected heatmap source/);
  control.dispose();
});

test('satellite imagery blends above regional fills while contours, routes and labels remain above it',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const map=fakeMap();map.style.metadata={'qtopo:combined':true};
  map.style.sources={base:{type:'vector',tiles:['/base/{z}/{x}/{y}.pbf']},route:{type:'geojson',data:{type:'FeatureCollection',features:[]}}};
  map.style.layers=[{id:'land',type:'fill',source:'base'},{id:'contours',type:'line',source:'base'},
    {id:'regional-land',type:'fill',source:'base'},{id:'roads',type:'line',source:'base'},
    {id:'labels',type:'symbol',source:'base'},{id:'route',type:'line',source:'route'}];
  const original=map.style.layers.map(layer=>layer.id),controller=createMapOverlays(map);
  const sources=[{id:'world-imagery',label:'World Imagery',available:true,tiles:['/satellite/world-imagery/{z}/{x}/{y}.jpg'],tileSize:256,maxzoom:23,attribution:'Esri'},
    {id:'copernicus',label:'Copernicus',available:false,tiles:[]}];
  await controller.update({satellite:'world-imagery',satelliteSources:sources,satelliteOpacity:.45,heatmap:false});
  const source=map.getSource('satellite-imagery');assert.equal(source.maxzoom,17);assert.equal(source.attribution,'Esri');
  assert.deepEqual(map.style.layers.map(layer=>layer.id),['land','regional-land','satellite-imagery','contours','roads','labels','route']);
  assert.equal(map.getLayer('satellite-imagery').paint['raster-opacity'],.45);
  let moves=0;const moveLayer=map.moveLayer;map.moveLayer=function(...args){moves++;return moveLayer.apply(this,args);};
  await controller.update({satelliteOpacity:.25});assert.equal(map.getSource('satellite-imagery'),source,'opacity reuses loaded tiles');assert.equal(moves,0,'opacity changes do not reorder the basemap');
  await controller.update({satellite:'off'});assert.equal(map.getSource('satellite-imagery'),undefined);assert.deepEqual(map.style.layers.map(layer=>layer.id),original);
  await controller.update({satellite:'copernicus'});assert.equal(map.getSource('satellite-imagery'),undefined,'unconfigured Copernicus never falls back silently');
});

test('Copernicus layers and date/cloud filters change imagery tiles while opacity and basemap changes preserve choices',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const {overlaySettings,overlaysToParams,overlaysFromParams,satelliteTileURLs}=await import('../public/heatmap-options.mjs');
  const {basemapOverlaySettings}=await import('../public/preview.mjs');
  const source={id:'copernicus',label:'Copernicus',available:true,tiles:['/satellite/copernicus/{z}/{x}/{y}.png?v=config'],tileSize:256,minzoom:6,maxzoom:16,
    layers:[{id:'TRUE-COLOR',label:'True colour'},{id:'NDSI',label:'Snow index'}],defaultLayer:'TRUE-COLOR'};
  const value=overlaySettings({satellite:'copernicus',satelliteOpacity:.68,copernicusLayer:'NDSI',copernicusFrom:'2026-06-01',copernicusTo:'2026-08-31',copernicusCloudCover:15});
  assert.deepEqual(overlaysFromParams(overlaysToParams(new URLSearchParams(),value)),value);
  assert.deepEqual(overlaysFromParams(overlaysToParams(new URLSearchParams(),{...value,satellite:'off'})),{...value,satellite:'off'});
  assert.equal(basemapOverlaySettings({id:'default'},value),value);
  const map=fakeMap(),controller=createMapOverlays(map);await controller.update({...value,satelliteSources:[source],heatmap:false});
  const first=map.getSource('satellite-imagery'),url=first.tiles[0];assert.match(url,/v=config/);assert.match(url,/layer=NDSI/);assert.match(url,/from=2026-06-01/);assert.match(url,/to=2026-08-31/);assert.match(url,/cloudCover=15/);
  await controller.update({copernicusLayer:'TRUE-COLOR'});assert.notEqual(map.getSource('satellite-imagery'),first);
  assert.equal(map.style.layers.filter(layer=>layer.id==='satellite-imagery').length,1);
  assert.deepEqual(satelliteTileURLs(source,{...value,copernicusFrom:'2026-09-01'}),[],'reversed ranges cannot send requests');
  assert.deepEqual(satelliteTileURLs(source,{...value,copernicusLayer:'NOT-CONFIGURED'}),[],'only configured layers are requested');
  const latest=satelliteTileURLs(source,{satellite:'copernicus'})[0];assert.match(latest,/layer=TRUE-COLOR/);assert.match(latest,/from=&to=$/,'Latest overrides a server default date window');
});

test('satellite survives style replacement and keeps new shading ordered when it is switched off',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const map=fakeMap(),controller=createMapOverlays(map),satelliteSources=[{id:'world-imagery',available:true,tiles:['/imagery/{z}/{x}/{y}.jpg']}];
  map.style.layers.unshift({id:'land',type:'fill',source:'base'});
  await controller.update({satellite:'world-imagery',satelliteSources,heatmap:false});
  await controller.update({hillshade:'light'});await controller.update({satellite:'off'});
  assert.deepEqual(map.style.layers.map(layer=>layer.id),['land','world-hillshade','labels']);
  await controller.update({satellite:'world-imagery'});
  map.style.sources={};map.style.layers=[{id:'other-land',type:'fill',source:'base'},{id:'other-labels',type:'symbol',source:'base'}];
  await controller.update();assert.ok(map.getLayer('satellite-imagery'));
  await controller.update({satellite:'off'});assert.deepEqual(map.style.layers.map(layer=>layer.id),['other-land','world-hillshade','other-labels']);
});

test('processed Strava and study geometry remain above satellite and restore on Off',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const map=fakeMap(),controller=createMapOverlays(map),satelliteSources=[{id:'world-imagery',available:true,tiles:['/imagery/{z}/{x}/{y}.jpg']}];
  map.style.sources={land:{type:'vector'},'strava-processed':{type:'raster'},'study-downloads':{type:'geojson'}};
  map.style.layers=[{id:'land',type:'fill',source:'land'},{id:'contours',type:'line',source:'land'},
    {id:'strava-processed',type:'raster',source:'strava-processed'},{id:'labels',type:'symbol',source:'land'},
    {id:'study-download-fill',type:'fill',source:'study-downloads'},{id:'study-boundary',type:'line',source:'study-downloads'}];
  const original=map.style.layers.map(layer=>layer.id);
  await controller.update({satellite:'world-imagery',satelliteSources,heatmap:false});
  const ids=map.style.layers.map(layer=>layer.id),image=ids.indexOf('satellite-imagery');
  for(const id of ['contours','strava-processed','labels','study-download-fill','study-boundary'])assert.ok(ids.indexOf(id)>image,id+' stays above satellite');
  await controller.update({satellite:'off'});assert.deepEqual(map.style.layers.map(layer=>layer.id),original);
});

test('pending satellite catalogs self-populate and polling stops when ready or cancelled',async()=>{
  const {watchSatelliteSources}=await import('../public/map-overlays.mjs');
  const queue=[],updates=[],pending=[{id:'copernicus',pending:true,available:false}],ready=[{id:'copernicus',available:true,tiles:['/imagery.png']}];
  const schedule=fn=>{queue.push(fn);return fn;},cancel=fn=>{const index=queue.indexOf(fn);if(index>=0)queue.splice(index,1);};
  watchSatelliteSources(ready,{schedule,cancel});assert.equal(queue.length,0,'ordinary catalogs make no extra requests');
  let attempts=0;watchSatelliteSources(pending,{schedule,cancel,onSources:value=>updates.push(value),fetchCatalog:async()=>({satelliteSources:++attempts===1?pending:ready})});
  assert.equal(queue.length,1);await queue.shift()();assert.equal(queue.length,1);await queue.shift()();assert.equal(queue.length,0);assert.deepEqual(updates,[pending,ready]);
  const watcher=watchSatelliteSources(pending,{schedule,cancel});watcher.stop();assert.equal(queue.length,0);
  watchSatelliteSources(pending,{schedule,cancel,onSources:value=>updates.push(value),fetchCatalog:async()=>{throw Error('offline');}});
  for(let i=0;i<3;i++)await queue.shift()();assert.equal(queue.length,0);assert.equal(updates.at(-1)[0].pending,false);assert.match(updates.at(-1)[0].setupHint,/retry/);
  watchSatelliteSources(ready.map(source=>({...source,pending:true})),{schedule,cancel,onSources:value=>updates.push(value),fetchCatalog:async()=>{throw Error('offline');}});
  for(let i=0;i<3;i++)await queue.shift()();
  assert.equal(updates.at(-1)[0].available,true,'a failed layer refresh does not discard working imagery');assert.equal(updates.at(-1)[0].refreshFailed,true);
});
test('Mapterhorn hillshade caps DEM detail, preserves its cached source and has no raster export URL',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const {overlaySettings,overlaysFromParams,overlaysToParams}=await import('../public/heatmap-options.mjs');
  const map=fakeMap(),controller=createMapOverlays(map);
  await controller.update({hillshade:'mapterhorn',hillshadeOpacity:.7,heatmap:false});
  const source=map.getSource('mapterhorn-hillshade');
  assert.equal(source.encoding,'terrarium');assert.equal(source.tileSize,512);assert.equal(source.maxzoom,16);
  assert.deepEqual(source.tiles,['/terrain/mapterhorn/{z}/{x}/{y}.webp']);
  assert.equal(map.getLayer('mapterhorn-hillshade').type,'hillshade');
  assert.equal(map.getLayer('mapterhorn-hillshade').paint['hillshade-shadow-color'],'rgba(0,0,0,0.4)');
  assert.ok(map.style.layers.indexOf(map.getLayer('mapterhorn-hillshade'))<map.style.layers.indexOf(map.getLayer('labels')));
  await controller.update({hillshadeOpacity:.4});assert.equal(map.getSource('mapterhorn-hillshade'),source);
  assert.equal(map.getLayer('mapterhorn-hillshade').paint['hillshade-shadow-color'],'rgba(0,0,0,0.228571)');
  const restored=overlaysFromParams(overlaysToParams(new URLSearchParams(),overlaySettings({hillshade:'mapterhorn'})));
  assert.equal(restored.hillshade,'mapterhorn');
  await controller.update({hillshade:'light'});assert.equal(map.getSource('mapterhorn-hillshade'),undefined);
});
test('overlay updates during a draft style reload retain settings until the new style is available',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const map=fakeMap(),controller=createMapOverlays(map),addSource=map.addSource;
  let loaded=false;
  map.getStyle=()=>loaded?map.style:undefined;
  map.addSource=function(...args){if(!loaded)throw Error('Style is not done loading.');return addSource.apply(this,args);};
  await controller.update({hillshade:'global-vector',hillshadeOpacity:.35,heatmap:true,heatmapActivity:'sport_Hike',heatmapColor:'purple'});
  await controller.update({heatmapOpacity:.25});
  assert.deepEqual(map.added,[],'camera events cannot add overlay sources to an uninitialized style');
  loaded=true;await controller.update();
  assert.ok(map.getLayer('global-vector-hillshade'));
  assert.equal(map.getLayer('strava-heatmap').paint['raster-opacity'],.25);
  assert.match(map.getSource('strava-heatmap').tiles[0],/sport_Hike\/purple/);
});
test('personal heatmaps use their tile metadata and replace a previous source or revision without stacking',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const map=fakeMap(),controller=createMapOverlays(map),source={id:'my-hikes',name:'My hikes',revision:'a'.repeat(24),tileSize:256,maxzoom:15,attribution:'My Strava activities'};
  await controller.update({heatmap:true,heatmapActivity:'sport_Hike',heatmapColor:'purple'});
  assert.match(map.getSource('strava-heatmap').tiles[0],/^\/overlays\/strava\/sport_Hike/);
  await controller.update({heatmapSources:[source],heatmapSource:source.id,heatmapRevision:source.revision});
  let heat=map.getSource('strava-heatmap');
  assert.match(heat.tiles[0],/^\/overlays\/strava\/sources\/my-hikes\/sport_Hike\/purple/);
  assert.ok(heat.tiles[0].endsWith(`?rev=${source.revision}`));assert.equal(heat.tileSize,256);assert.equal(heat.attribution,source.attribution);
  await controller.update({heatmapRevision:'b'.repeat(24)});
  assert.notEqual(map.getSource('strava-heatmap'),heat);assert.ok(map.getSource('strava-heatmap').tiles[0].endsWith(`?rev=${'b'.repeat(24)}`));
  assert.equal(map.style.layers.filter(layer=>layer.id==='strava-heatmap').length,1);
  const combined={id:'combined',name:'Global + personal heatmaps',revision:'c'.repeat(24),tileSize:512,maxzoom:15,attribution:'Strava global and personal heatmaps'};
  await controller.update({heatmapSources:[source,combined],heatmapSource:'combined',heatmapRevision:combined.revision});
  heat=map.getSource('strava-heatmap');assert.match(heat.tiles[0],/\/sources\/combined\/sport_Hike\/purple/);
  assert.equal(heat.tileSize,512);assert.equal(heat.attribution,combined.attribution);
  assert.equal(map.style.layers.filter(layer=>layer.id==='strava-heatmap').length,1,'the server-combined density is drawn once, without accumulating it again in the browser');
  await controller.update({heatmapSource:'global',heatmapRevision:''});
  heat=map.getSource('strava-heatmap');assert.equal(heat.tileSize,512);assert.equal(heat.attribution,'Strava Global Heatmap');
});
test('overlapping overlay publications keep unapplied changes and clear only relief cache after panning',async t=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const map=fakeMap(),calls=[],pending=[],controller=createMapOverlays(map),oldFetch=globalThis.fetch;
  map.refreshTiles=(...args)=>calls.push(args);
  globalThis.fetch=url=>new Promise(resolve=>pending.push({url,resolve}));t.after(()=>{globalThis.fetch=oldFetch;});
  const profiles=n=>[{id:'hillshade-overlay',relief:{qld:{revision:String(n),tiles:`/relief-auto/qld/abc-${n}/{z}/{x}/{y}.png`,minzoom:12,maxzoom:17}}}];
  await controller.update({profiles:profiles(1),hillshade:'compute',provider:'qld',heatmap:false});
  const a=controller.update({profiles:profiles(2)}),b=controller.update({profiles:profiles(3)});
  assert.match(pending[0].url,/abc-1\/abc-2$/);assert.match(pending[1].url,/abc-1\/abc-3$/);
  const tiles=[{z:16,x:60512,y:38112},{z:16,x:60513,y:38112}];
  pending[0].resolve({ok:true,json:async()=>({tiles:tiles.slice(0,1)})});await a;
  assert.equal(calls.length,0,'superseded response cannot apply a partial change range');
  pending[1].resolve({ok:true,json:async()=>({tiles})});await b;
  assert.deepEqual(calls,[['qtopo-relief',tiles]]);assert.deepEqual(map.added,['qtopo-relief']);
  controller.moved();assert.deepEqual(calls.at(-1),['qtopo-relief']);
  controller.moved();assert.equal(calls.length,2,'a pan without further publications does no extra work');
});
test('normal basemaps create no hillshade sources; explicit overlays have independent opacity and clean removal',async()=>{
  const {createMapOverlays,isBasemap}=await import('../public/map-overlays.mjs');
  const map=fakeMap(),controller=createMapOverlays(map),profiles=[{id:'readable'},{id:'hillshade-overlay',relief:{qld:{tiles:'/relief/{z}/{x}/{y}.png',minzoom:10,maxzoom:17,revision:'1'}}}];
  assert.equal(isBasemap(profiles[0]),true);assert.equal(isBasemap(profiles[1]),false);
  await controller.update({profiles,provider:'qld',heatmap:false});assert.deepEqual(map.added,[]);
  await controller.update({hillshade:'compute',hillshadeOpacity:.25,heatmap:true,heatmapActivity:'sport_Hike',heatmapColor:'purple',heatmapOpacity:.8});
  assert.equal(map.getLayer('qtopo-relief').paint['raster-opacity'],.25);
  assert.equal(map.getLayer('strava-heatmap').paint['raster-opacity'],.8);
  assert.match(map.getSource('strava-heatmap').tiles[0],/sport_Hike\/purple/);
  assert.ok(map.style.layers.indexOf(map.getLayer('qtopo-relief'))<map.style.layers.indexOf(map.getLayer('labels')));
  const count=map.added.length;await controller.update({heatmapOpacity:.3,hillshadeOpacity:.9});assert.equal(map.added.length,count,'opacity changes do not rebuild or redownload sources');
  await controller.update({heatmapColor:'orange'});assert.match(map.getSource('strava-heatmap').tiles[0],/orange/);
  await controller.update({hillshade:'off',heatmap:false});assert.equal(map.getSource('qtopo-relief'),undefined);assert.equal(map.getSource('strava-heatmap'),undefined);
  await controller.update({hillshade:'light'});assert.ok(map.getSource('world-hillshade'));assert.equal(map.getSource('qtopo-relief'),undefined,'ready-made tiles do not use automatic DEM preparation');
  const light=map.getSource('world-hillshade');assert.equal(light.maxzoom,15);assert.equal(light.tiles[0],'/overlays/hillshade/light-v3/{z}/{x}/{y}.png');
  await controller.update({hillshade:'off'});assert.equal(map.getSource('world-hillshade'),undefined);
});

test('Compute uses one global composite including unsupported regions, without stacking Raster',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const map=fakeMap(),controller=createMapOverlays(map),computed=Object.fromEntries(['auto','qld','world','vic'].map(provider=>[provider,
    {tiles:`/overlays/hillshade/compute-v1/${provider}/{z}/{x}/{y}.png?mask=r`,revision:provider,bounds:[-180,-85,180,85],minzoom:0,maxzoom:17}]));
  const profiles=[{id:'hillshade-overlay',computed,relief:{}}];
  for(const provider of ['auto','world','vic']) {
    await controller.update({profiles,provider,hillshade:'compute',hillshadeOpacity:.7,heatmap:false});
    assert.equal(map.getSource('qtopo-relief').tiles[0],computed[provider].tiles);
    assert.equal(map.getLayer('qtopo-relief').paint['raster-opacity'],.7);
    assert.equal(map.getSource('world-hillshade'),undefined);assert.equal(map.getSource('global-vector-hillshade'),undefined);
    assert.equal(map.style.layers.filter(layer=>layer.type==='raster').length,1);
  }
  await controller.update({hillshade:'off'});assert.equal(map.getSource('qtopo-relief'),undefined);
});
test('TAS and SA baked hillshade suppress live shading and restore the unchanged preference on return',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const {basemapDisplayOverlays}=await import('../public/preview.mjs');
  const {overlaysToParams,overlaysFromParams,overlaySettings}=await import('../public/heatmap-options.mjs');
  const {createProviders}=require('../lib/providers'),{loadConfig}=require('../lib/config'),providers=createProviders(loadConfig({}));
  for(const [hillshade,layer]of [['light','world-hillshade'],['global-vector','global-vector-hillshade'],['compute','qtopo-relief']]) {
    const map=fakeMap(),controller=createMapOverlays(map),saved=overlaySettings({hillshade,hillshadeOpacity:.32,heatmap:true,heatmapColor:'purple'});
    const original=structuredClone(saved),profiles=[{id:'hillshade-overlay',relief:{qld:{tiles:'/relief/{z}/{x}/{y}.png',revision:'1',minzoom:10,maxzoom:17}}}];
    const apply=provider=>controller.update({profiles,provider:provider.id,...basemapDisplayOverlays(provider,saved)});
    await apply(providers.qld);assert.ok(map.getLayer(layer));
    for(const id of ['tas-topo','sa-topo']) {
      await apply(providers[id]);
      for(const shade of ['world-hillshade','global-vector-hillshade','qtopo-relief'])assert.equal(map.getLayer(shade),undefined);
      assert.ok(map.getLayer('strava-heatmap'),'Strava remains visible');
      assert.deepEqual(saved,original);
      assert.deepEqual(overlaysFromParams(overlaysToParams(new URLSearchParams(),saved)),original,'saving a TAS/SA link keeps the chosen overlay for other sources');
    }
    assert.strictEqual(basemapDisplayOverlays(providers.qld,saved),saved);
    assert.strictEqual(basemapDisplayOverlays(providers['nsw-topo'],saved),saved,'ordinary raster sources are unaffected');
    await apply(providers.qld);assert.ok(map.getLayer(layer));
    const opacity=map.getLayer(layer).paint[hillshade==='global-vector'?'fill-opacity':'raster-opacity'];
    assert.equal(hillshade==='global-vector'?opacity[1]:opacity,.32);
  }
});
test('all documented activity and colour options have safe distinct URLs and persist in shared map links',async()=>{
  const {HEATMAP_ACTIVITIES,HEATMAP_COLORS,heatmapURL,overlaySettings,overlaysToParams,overlaysFromParams}=await import('../public/heatmap-options.mjs');
  assert.equal(HEATMAP_COLORS.length,6);assert.equal(HEATMAP_ACTIVITIES.length,47);
  const urls=new Set();for(const a of HEATMAP_ACTIVITIES)for(const c of HEATMAP_COLORS)urls.add(heatmapURL(a.id,c.id));
  assert.equal(urls.size,47*6);assert.throws(()=>heatmapURL('../evil','blue'));assert.throws(()=>heatmapURL('run','../evil'));
  const value=overlaySettings({hillshade:'light',hillshadeOpacity:.23,heatmap:true,heatmapOpacity:.42,heatmapColor:'hot',heatmapActivity:'sport_Hike'});
  const params=new URLSearchParams('profile=readable');overlaysToParams(params,value);assert.deepEqual(overlaysFromParams(params),value);assert.equal(params.get('profile'),'readable');
  const bad=overlaySettings({hillshade:'unknown',heatmapOpacity:Infinity,hillshadeOpacity:-2,heatmapActivity:'../x'});assert.equal(bad.hillshade,'off');assert.equal(bad.hillshadeOpacity,0);assert.equal(bad.heatmapActivity,'all');
  assert.equal(overlaysFromParams(new URLSearchParams('hillshade=mosaic')).hillshade,'off','retired Mosaic links do not start a different DEM download');
});
test('active overlay copy URLs preserve activity and colour and select transparent hillshade endpoints',async()=>{
  const {overlayTileURL}=await import('../public/heatmap-options.mjs');
  const origin='https://topo.example';
  assert.equal(overlayTileURL('hillshade',{},origin),null);
  assert.equal(overlayTileURL('hillshade',{hillshade:'mosaic'},origin),null);
  assert.equal(overlayTileURL('strava',{heatmap:false},origin),null);
  assert.equal(overlayTileURL('strava',{},origin),null);
  assert.equal(overlayTileURL('strava',{heatmap:true},origin),`${origin}/overlays/strava/all/orange/{z}/{x}/{y}.png`);
  for(const [mode,path]of [['light','overlays/hillshade/light-v3'],['global-vector','overlays/hillshade/global-vector-v3'],['compute','ready/hillshade-overlay']])
    assert.equal(overlayTileURL('hillshade',{hillshade:mode},origin+'/'),`${origin}/${path}/{z}/{x}/{y}.png`);
  assert.equal(overlayTileURL('strava',{heatmap:true,heatmapActivity:'sport_Hike',heatmapColor:'orange'},origin),`${origin}/overlays/strava/sport_Hike/orange/{z}/{x}/{y}.png`);
});

test('raster previews place cached labels above every overlay and retain them while opacity changes', async()=>{
  const {rasterPreviewStyle,splitRasterLabels}=await import('../public/raster-preview.mjs');
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const options={url:'https://topo.example/readable/{z}/{x}/{y}.png?contours=abc',tileSize:512,maxzoom:18};
  const map=fakeMap();Object.assign(map.style,rasterPreviewStyle({...options,splitLabels:true}));
  assert.deepEqual(validateStyleMin(map.style),[]);
  assert.match(map.style.sources.topo.tiles[0],/\?contours=abc&layers=base$/);
  assert.match(map.style.sources['topo-labels'].tiles[0],/\?contours=abc&layers=labels$/);
  const controller=createMapOverlays(map),profiles=[{id:'hillshade-overlay',relief:{qld:{tiles:'/relief/{z}/{x}/{y}.png',revision:'1',minzoom:10,maxzoom:17}}}];
  for(const hillshade of ['light','global-vector','compute','off']) {
    await controller.update({profiles,provider:'qld',hillshade,heatmap:true});
    assert.equal(map.style.layers.at(-1).id,'topographic-labels','text, halos and icons stay above shading and Strava');
  }
  const sources=map.added.length,labels=map.getSource('topo-labels');
  await controller.update({heatmapOpacity:.2,hillshadeOpacity:.9});
  assert.equal(map.getSource('topo-labels'),labels);assert.equal(map.added.length,sources);
  assert.equal(splitRasterLabels({type:'vector'},{hillshade:'light'}),true);
  assert.equal(splitRasterLabels({type:'vector'},{hillshade:'off',heatmap:false}),false);
  assert.equal(splitRasterLabels({type:'vector'},{hillshade:'off',heatmap:false,satellite:'world-imagery'}),true,'satellite alone keeps raster-preview labels above imagery');
  assert.equal(splitRasterLabels({type:'vector'},{hillshade:'off',heatmap:false,satellite:'off'}),false);
  assert.equal(splitRasterLabels({type:'raster'},{hillshade:'light'}),false,'external raster images already contain their labels');
  assert.deepEqual(Object.keys(rasterPreviewStyle(options).sources),['topo'],'no overlay keeps the normal single tile');
});

test('an explicitly selected live vector overlay composes once above an unshaded raster base',async()=>{
  const {basemapRasterPreviewURL,basemapOverlaySettings}=await import('../public/preview.mjs');
  const {rasterPreviewStyle}=await import('../public/raster-preview.mjs');
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const profile={id:'default-vector-hillshade',raster:'https://topo.example/default-vector-hillshade/{z}/{x}/{y}.png',
    rasterNoHillshade:'https://topo.example/default-no-hillshade/{z}/{x}/{y}.png',hillshadeMode:'global-vector',
    rasterShade:{mode:'global-vector',opacity:.7,styleOpacityScale:.4}};
  const map=fakeMap(),settings=basemapOverlaySettings(profile,{heatmap:false,hillshade:'global-vector',hillshadeOpacity:.7});
  Object.assign(map.style,rasterPreviewStyle({url:basemapRasterPreviewURL(profile,{id:'auto'},'https://topo.example'),tileSize:512,maxzoom:18,splitLabels:true}));
  const controller=createMapOverlays(map);await controller.update(settings);await controller.update(settings);
  assert.equal(map.style.layers.filter(layer=>layer.id==='global-vector-hillshade').length,1);
  assert.equal(map.getLayer('world-hillshade'),undefined);assert.equal(map.getSource('qtopo-default-global-hillshade'),undefined);
  assert.ok(Object.values(map.style.sources).filter(source=>source.type==='raster').every(source=>source.tiles[0].includes('/default-no-hillshade/')));
  assert.equal(map.style.layers.at(-1).id,'topographic-labels');
  const parsed=expression.createExpression(map.getLayer('global-vector-hillshade').paint['fill-opacity'],'layers[0].paint.fill-opacity');
  assert.equal(parsed.result,'success');assert.ok(Math.abs(parsed.value.evaluate({zoom:12},{properties:{_symbol:0}})-.7*.4*.509804)<1e-12);
  await controller.update({hillshade:'off'});assert.equal(map.getLayer('global-vector-hillshade'),undefined,'independent overlay controls can remove all preview shade');
});
test('full basemap trails and labels survive prepared and draft styles above terrain overlays',async()=>{
  const {composeReviewStyle,composeDraftStyle}=await import('../tools/route-review/study-map.mjs');
  const empty={type:'FeatureCollection',features:[]},base={version:8,sources:{map:{type:'geojson',data:empty}},layers:[{id:'land',type:'fill',source:'map'},{id:'trail',type:'line',source:'map'},{id:'place',type:'symbol',source:'map'}]};
  const review={version:8,sources:{relief:{type:'raster',tiles:['http://localhost/shade/{z}/{x}/{y}.png']},route:{type:'geojson',data:empty}},layers:[{id:'relief',type:'raster',source:'relief'},{id:'route',type:'line',source:'route'}]};
  const composed=composeReviewStyle(base,review);assert.deepEqual(validateStyleMin(composed),[]);
  assert.ok(composed.layers.findIndex(l=>l.id==='relief')<composed.layers.findIndex(l=>l.id==='study-base-trail'));
  assert.ok(composed.layers.findIndex(l=>l.id==='route')>composed.layers.findIndex(l=>l.id==='study-base-place'));
  const draft=composeDraftStyle(null,composed);assert.ok(draft.sources['study-base-map']);assert.equal(draft.sources.route,undefined);assert.ok(draft.sources['study-draft']);
});

test('study contours replace only the crop and restore full basemap lines at lower zooms or when disabled',async()=>{
  const {composeReviewStyle,syncStudyContours}=await import('../tools/route-review/study-map.mjs');
  const base={sources:{qld:{type:'vector',tiles:['http://localhost/vector/qld/{z}/{x}/{y}.pbf?values=2']}},layers:[{id:'contours',source:'qld',type:'line','source-layer':'Contours'},
    {id:'height-labels',source:'qld',type:'symbol','source-layer':'Contour',layout:{visibility:'none'}},
    {id:'paths',source:'qld',type:'line','source-layer':'Paths'}]};
  const style=composeReviewStyle(base,undefined,{contourBounds:[152,-28.1,152.1,-28]}),changes=[];
  const map={getStyle:()=>style,setLayoutProperty:(...args)=>changes.push(args)};
  assert.equal(style.sources['study-base-qld-outside-contours'].tiles[0],'http://localhost/vector/qld/{z}/{x}/{y}.pbf?values=2&excludeContours=152,-28.1,152.1,-28');
  assert.equal(style.layers.find(l=>l.id==='study-base-paths').source,'study-base-qld','roads and trails remain on the unmodified source');
  syncStudyContours(map,true);
  assert.deepEqual(changes,[['study-base-contours','visibility','none'],['study-base-contours-outside-study','visibility','visible'],['study-base-height-labels','visibility','none'],['study-base-height-labels-outside-study','visibility','none']]);
  changes.length=0;syncStudyContours(map,false);
  assert.deepEqual(changes,[['study-base-contours','visibility','visible'],['study-base-contours-outside-study','visibility','none'],['study-base-height-labels','visibility','none'],['study-base-height-labels-outside-study','visibility','none']]);
});

test('loading-to-ready style diffs hide original contours even when MapLibre retains loading metadata',async()=>{
  const {composeReviewStyle,syncStudyContours}=await import('../tools/route-review/study-map.mjs');
  const base={sources:{qld:{type:'vector',tiles:['http://localhost/vector/qld/{z}/{x}/{y}.pbf?values=2']}},layers:[
    {id:'contours',type:'line',source:'qld','source-layer':'Contour (Medium Scale)'},
    {id:'labels',type:'symbol',source:'qld','source-layer':'Contour (Medium Scale)/label'},
  ]};
  const loading=composeReviewStyle(base),ready=composeReviewStyle(base,undefined,{contourBounds:[152,-28.1,152.1,-28]});
  // MapLibre's style diff changes layout/paint/sources but not existing metadata.
  for(const layer of ready.layers){const previous=loading.layers.find(l=>l.id===layer.id);if(previous)layer.metadata=previous.metadata;}
  const map={getStyle:()=>ready,setLayoutProperty:(id,key,value)=>{const layer=ready.layers.find(l=>l.id===id);layer.layout={...layer.layout,[key]:value};}};
  syncStudyContours(map,true);
  for(const id of ['contours','labels']) {
    assert.equal(ready.layers.find(l=>l.id==='study-base-'+id).layout.visibility,'none');
    assert.equal(ready.layers.find(l=>l.id==='study-base-'+id+'-outside-study').layout.visibility,'visible');
  }
  syncStudyContours(map,false);
  assert.equal(ready.layers.find(l=>l.id==='study-base-contours').layout.visibility,'visible');
  assert.equal(ready.layers.find(l=>l.id==='study-base-contours-outside-study').layout.visibility,'none');
});

test('local study contour exclusion preserves prepared NSW clipping and sparse provider query options',async()=>{
  const {composeReviewStyle,withStudyContourExclusion}=await import('../tools/route-review/study-map.mjs');
  const prepared=[152.5,-28.4999,153,-27.9999],local=[152.9,-28.4,153.1,-28.3];
  const url=`http://localhost/vector/nsw/{z}/{x}/{y}.pbf?values=2&region=nsw&sparse=1&excludeContours=${prepared.join(',')}`;
  const base={sources:{legacy:{type:'vector',tiles:[url]}},layers:[
    {id:'contours',source:'legacy',type:'line','source-layer':'Contours'},
    {id:'labels',source:'legacy',type:'symbol','source-layer':'Contours/label'},
  ]},original=structuredClone(base),style=composeReviewStyle(base,undefined,{contourBounds:local});
  const clippedSources=Object.entries(style.sources).filter(([id])=>id.endsWith('-outside-contours'));
  assert.equal(clippedSources.length,1,'lines and labels use the same clipped source');
  const [sourceId,source]=clippedSources[0],query=new URL(source.tiles[0]).searchParams;
  assert.deepEqual(query.getAll('excludeContours'),[prepared.join(','),local.join(',')]);
  assert.equal(query.get('region'),'nsw');assert.equal(query.get('sparse'),'1');assert.equal(query.get('values'),'2');
  assert.equal(style.layers.filter(layer=>layer.source===sourceId).length,2);
  assert.deepEqual(base,original,'composition does not mutate the shared basemap');
  assert.equal(withStudyContourExclusion(url,prepared),url,'an identical prepared/study rectangle is requested only once');
});

test('Strava defaults off while explicit choices survive URL and saved-settings round trips',async()=>{
  const {overlaySettings,overlaysFromParams,overlaysToParams}=await import('../public/heatmap-options.mjs');
  const defaults=overlaySettings();assert.equal(defaults.heatmap,false);assert.equal(defaults.heatmapActivity,'all');assert.equal(defaults.heatmapColor,'orange');
  assert.deepEqual(overlaysFromParams(new URLSearchParams()),defaults);
  for(const heatmap of [false,true]) {
    const saved=overlaySettings({heatmap,heatmapColor:'bluered'}),params=overlaysToParams(new URLSearchParams(),saved);
    assert.equal(params.get('strava'),heatmap?'1':'0');assert.deepEqual(overlaysFromParams(params),saved);
    assert.deepEqual(overlaySettings(JSON.parse(JSON.stringify(saved))),saved);
  }
  const {createMapOverlays}=await import('../public/map-overlays.mjs'),map=fakeMap();
  await createMapOverlays(map).update();assert.equal(map.getSource('strava-heatmap'),undefined,'a clean display never requests Strava tiles');
});

test('Global vector hillshade switches cleanly, preserves labels and updates opacity without new tiles',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const spec=require('../public/vector-hillshade.json');
  assert.deepEqual(validateStyleMin(spec),[]);
  assert.equal(spec.layers.some(l=>l.type==='background'),false,'exported overlay stays transparent');
  assert.equal(spec.layers[0].paint['fill-color'],'#000000');
  const map=fakeMap(),controller=createMapOverlays(map);
  await controller.update({hillshade:'light',heatmap:false});
  await controller.update({hillshade:'global-vector',hillshadeOpacity:.7});
  assert.equal(map.getSource('world-hillshade'),undefined);
  const layer=map.getLayer('global-vector-hillshade'),count=map.added.length;
  assert.equal(layer.paint['fill-opacity'][1],.7);assert.ok(map.style.layers.indexOf(layer)<map.style.layers.indexOf(map.getLayer('labels')));
  await controller.update({hillshadeOpacity:.3});assert.equal(map.added.length,count);assert.equal(layer.paint['fill-opacity'][1],.3);
  for(const slider of [0,.5,1]) {
    await controller.update({hillshadeOpacity:slider});
    const parsed=expression.createExpression(layer.paint['fill-opacity'],'layers[0].paint.fill-opacity');assert.equal(parsed.result,'success');
    assert.equal(parsed.value.evaluate({zoom:12},{properties:{_symbol:0}}),slider*.4*.509804,'slider maximum is 40% of the original shading strength');
  }
  const exported=expression.createExpression(spec.layers[0].paint['fill-opacity'],'layers[0].paint.fill-opacity');assert.equal(exported.result,'success');
  assert.equal(exported.value.evaluate({zoom:12},{properties:{_symbol:0}}),.4*.509804,'copied overlay uses the same capped maximum');
  await controller.update({hillshade:'off'});assert.equal(map.getSource('global-vector-hillshade'),undefined);assert.equal(map.getLayer('global-vector-hillshade'),undefined);
});

test('pan refreshes preserve computed satellite images and water margins above imagery without restacking',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const {createRoutingEvidenceDisplay}=await import('../tools/route-review/routing-evidence-display.mjs');
  const map=fakeMap(),workers=[],empty={type:'FeatureCollection',features:[]};
  map.style.sources.water={type:'geojson',data:empty};
  map.style.layers.unshift({id:'land',type:'fill',source:'base'},
    {id:'water-fill',type:'fill',source:'water'}, {id:'water-shore',type:'line',source:'water'},
    {id:'boundary',type:'line',source:'water'});
  map.setLayoutProperty=(id,key,value)=>{const layer=map.getLayer(id);(layer.layout||={})[key]=value;};
  const overlays=createMapOverlays(map),evidence=createRoutingEvidenceDisplay(map,{
    makeWorker(){const worker={postMessage(){},terminate(){}};workers.push(worker);return worker;},
    urls:{createObjectURL:()=>`blob:${workers.length}`,revokeObjectURL(){assert.fail('Pan must retain computed images');}},
  });
  const settings={satellite:'world-imagery',heatmap:false,satelliteSources:[{id:'world-imagery',available:true,tiles:['/imagery/{z}/{x}/{y}.jpg']}]};
  const context={key:'same-study',bounds:[0,-1,1,0],water:empty,copernicus:{tiles:[]},
    settings:{useWater:true,waterBufferMeters:30,useCopernicusWater:true,useCopernicusVegetation:true,useCopernicusSnow:true},display:{}};
  await overlays.update(settings);evidence.update(context);
  workers[0].onmessage({data:{images:Object.fromEntries(['waterMargin','satelliteWater','satelliteVegetation','satelliteSnow'].map(key=>[key,{}])),coordinates:[[0,0],[1,0],[1,-1],[0,-1]]}});
  // Settle the imagery controller's order after the evidence first arrives.
  await overlays.update(settings);evidence.update(context);
  const before=map.style.layers.map(layer=>layer.id),images=Object.values(map.style.sources).filter(source=>source.type==='image');
  let moves=0;const move=map.moveLayer;map.moveLayer=function(...args){moves++;return move.apply(this,args);};
  for(let pan=0;pan<4;pan++){await overlays.update(settings);evidence.update(context);}
  assert.equal(moves,0,'unchanged overlays must not invalidate layer order after every pan');
  assert.equal(workers.length,1,'panning must not rebuild evidence pixels');
  assert.deepEqual(Object.values(map.style.sources).filter(source=>source.type==='image'),images);
  assert.deepEqual(map.style.layers.map(layer=>layer.id),before);
  const imagery=before.indexOf('satellite-imagery'),boundary=before.indexOf('boundary');
  for(const id of ['water-fill','routing-evidence-waterMargin','routing-evidence-satelliteVegetation','routing-evidence-satelliteWater','routing-evidence-satelliteSnow']){
    assert.ok(before.indexOf(id)>imagery&&before.indexOf(id)<boundary,`${id} remains above imagery and below route geometry`);
  }
});

test('prefixed raster labels stay above hillshade when injected late and after satellite restores the basemap',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const {rasterPreviewStyle}=await import('../public/raster-preview.mjs');
  const {composeReviewStyle}=await import('../tools/route-review/study-map.mjs');
  const base=rasterPreviewStyle({url:'/base/{z}/{x}/{y}.png',splitLabels:true});
  const local={sources:{relief:{type:'image',url:'/shade.png',coordinates:[[0,1],[1,1],[1,0],[0,0]]}},
    layers:[{id:'relief',type:'raster',source:'relief'}]};
  const map=fakeMap(),controller=createMapOverlays(map);
  Object.assign(map.style,composeReviewStyle(base,local));
  const label='study-base-topographic-labels',ids=()=>map.style.layers.map(l=>l.id);
  assert.ok(ids().indexOf('relief')<ids().indexOf(label),'study shade is beneath raster labels');
  const satelliteSources=[{id:'world-imagery',available:true,tiles:['/imagery/{z}/{x}/{y}.jpg']}];
  for(const [hillshade,id] of [['light','world-hillshade'],['global-vector','global-vector-hillshade'],['mapterhorn','mapterhorn-hillshade']]){
    await controller.update({hillshade,heatmap:false});
    assert.ok(ids().indexOf(id)<ids().indexOf(label));
    map.moveLayer(label,id);
    await controller.update();
    assert.ok(ids().indexOf(id)<ids().indexOf(label),'late labels are restored above existing shade');
    await controller.update({satellite:'world-imagery',satelliteSources});
    assert.ok(ids().indexOf(id)<ids().indexOf('satellite-imagery'));
    assert.ok(ids().indexOf('satellite-imagery')<ids().indexOf(label));
    await controller.update({satellite:'off'});
    assert.ok(ids().indexOf(id)<ids().indexOf(label));
  }
});


test('raster previews queue live hillshade before labels and reuse it when controls attach',async()=>{
  const {rasterPreviewStyle}=await import('../public/raster-preview.mjs');
  const {composeReviewStyle}=await import('../tools/route-review/study-map.mjs');
  const {createMapOverlays,withRasterHillshade}=await import('../public/map-overlays.mjs');
  const base=rasterPreviewStyle({url:'/base/{z}/{x}/{y}.png',splitLabels:true});
  for(const style of [base,composeReviewStyle(base)])for(const [mode,id] of [['light','world-hillshade'],['glo30','glo30-hillshade'],['mapterhorn','mapterhorn-hillshade']]){
    const settings={hillshade:mode,hillshadeOpacity:.6};
    const seeded=withRasterHillshade(style,settings),map=fakeMap();
    assert.equal(style.sources[id],undefined,'do not modify the reusable basemap style');
    const sourceIds=Object.keys(seeded.sources),label=sourceIds.find(key=>key.endsWith('topo-labels'));
    assert.ok(sourceIds.indexOf(id)<sourceIds.indexOf(label),'queue shade before the labels require a server render');
    assert.deepEqual(validateStyleMin(seeded),[]);
    assert.ok(seeded.layers.findIndex(layer=>layer.id===id)>seeded.layers.findIndex(layer=>layer.id.endsWith('topographic-map')));
    assert.ok(seeded.layers.findIndex(layer=>layer.id===id)<seeded.layers.findIndex(layer=>layer.id.endsWith('topographic-labels')));
    Object.assign(map.style,seeded);
    const controller=createMapOverlays(map);
    await controller.update(settings);
    assert.deepEqual(map.added,[],'startup does not issue duplicate requests');
    await controller.update({hillshade:'off'});
    assert.equal(map.getLayer(id),undefined);
  }
  assert.equal(withRasterHillshade(base,{hillshade:'compute'}),base,'study DEM is not baked into the initial view');
});


test('Strava sits above glacier, vegetation and late terrain evidence but below route lines',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const {createRoutingEvidenceDisplay}=await import('../tools/route-review/routing-evidence-display.mjs');
  const map=fakeMap(),empty={type:'FeatureCollection',features:[]};
  const workers=[];
  map.style.layers.push({id:'boundary',type:'line'},{id:'attempts',type:'line'},{id:'waypoint-labels',type:'symbol'});
  map.setLayoutProperty=(id,key,value)=>{(map.getLayer(id).layout||={})[key]=value;};
  const view=createRoutingEvidenceDisplay(map,{
    makeWorker(){const worker={postMessage(){},terminate(){}};workers.push(worker);return worker;},
    urls:{createObjectURL:()=> 'blob:test',revokeObjectURL(){}},
  });
  const overlays=createMapOverlays(map);
  const check=id=>{
    const ids=map.style.layers.map(layer=>layer.id),heat=ids.indexOf(id);assert.ok(heat>=0);
    for(const kind of ['glaciers','vegetation','satelliteVegetation','satelliteSnow']){
      const i=ids.indexOf('routing-evidence-'+kind);assert.ok(i>=0&&i<heat,kind);
    }
    assert.ok(heat<ids.indexOf('labels'),'basemap labels stay legible');
    assert.ok(heat<ids.indexOf('boundary')&&heat<ids.indexOf('attempts')&&heat<ids.indexOf('waypoint-labels'));
  };
  const context={key:'same-study',bounds:[0,0,1,1],vegetation:empty,glaciers:empty,copernicus:{tiles:[]},
    settings:{useVegetation:true,useGlaciers:true,useCopernicusVegetation:true,useCopernicusSnow:true},display:{}};
  await overlays.update({heatmap:true,heatmapBeforeId:'boundary'});
  view.update(context);
  workers[0].onmessage({data:{images:{satelliteVegetation:{},satelliteSnow:{}},coordinates:[[0,1],[1,1],[1,0],[0,0]]}});
  check('strava-heatmap');
  await overlays.update({heatmap:false});view.sync();
  map.addLayer({id:'strava-processed',type:'raster'},'labels');view.sync();
  check('strava-processed');
  view.update(context);assert.equal(workers.length,1,'restacking only changes display');
});

test('imagery-only hides cartography and late overlays, then restores display and opacity',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const {overlaysFromParams,overlaysToParams}=await import('../public/heatmap-options.mjs');
  const map=fakeMap(),listeners=new Map();
  map.on=(event,fn)=>listeners.set(event,[...(listeners.get(event)||[]),fn]);
  map.getLayoutProperty=(id,key)=>map.getLayer(id).layout?.[key];
  map.setLayoutProperty=(id,key,value)=>((map.getLayer(id).layout||={})[key]=value);
  map.style.layers.push({id:'hidden-route',type:'line',source:'base',layout:{visibility:'none'}},{id:'background',type:'background'});
  const ctl=createMapOverlays(map),source={id:'world-imagery',available:true,tiles:['/imagery/{z}/{x}/{y}.jpg']};
  await ctl.update({satellite:source.id,satelliteSources:[source],satelliteOpacity:.41,satelliteView:'imagery'});
  assert.equal(map.getLayoutProperty('labels','visibility'),'none');
  assert.equal(map.getLayoutProperty('background','visibility'),undefined);
  assert.equal(map.getLayer('satellite-imagery').paint['raster-opacity'],1);
  assert.equal(map.getLayoutProperty('satellite-imagery','visibility'),undefined);
  map.addLayer({id:'late',type:'line',source:'base'});
  for(const listener of listeners.get('styledata'))listener();
  await Promise.resolve();
  assert.equal(map.getLayoutProperty('late','visibility'),'none');
  await ctl.update({satelliteView:'map'});
  assert.equal(map.getLayoutProperty('labels','visibility'),'visible');
  assert.equal(map.getLayoutProperty('late','visibility'),'visible');
  assert.equal(map.getLayoutProperty('hidden-route','visibility'),'none');
  assert.equal(map.getLayer('satellite-imagery').paint['raster-opacity'],.41);
  const params=overlaysToParams(new URLSearchParams(),{satellite:source.id,satelliteView:'imagery'});
  assert.equal(overlaysFromParams(params).satelliteView,'imagery');
  await ctl.update({satelliteView:'imagery'});
  await ctl.update({satellite:'off'});
  assert.equal(map.getLayoutProperty('labels','visibility'),'visible');
});

test('fallback labels in imagery-only mode toggle without changing or moving the raster source',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const map=fakeMap(),id='satellite-fallback-labels',ctl=createMapOverlays(map);
  map.getLayoutProperty=(id,key)=>map.getLayer(id).layout?.[key];
  map.setLayoutProperty=(id,key,value)=>((map.getLayer(id).layout||={})[key]=value);
  const regional={id:'best-regional',available:true,tiles:['/regional/{z}/{x}/{y}.img?v=1'],fallbackLabelUrl:'/regional/{z}/{x}/{y}.json?v=1'};
  await ctl.update({satellite:regional.id,satelliteSources:[regional],satelliteView:'imagery'});
  const raster=map.getSource('satellite-imagery');assert.equal(map.getLayer(id),undefined);
  let moves=0;const move=map.moveLayer.bind(map);map.moveLayer=(...args)=>{moves++;return move(...args);};
  await ctl.update({fallbackLabels:true});
  assert.equal(map.getSource('satellite-imagery'),raster);
  assert.equal(map.getSource(id).type,'geojson');
  assert.equal(map.getLayer(id).type,'symbol');
  assert.equal(map.getLayoutProperty(id,'visibility'),'visible');
  await ctl.update({fallbackLabels:false});
  assert.equal(map.getLayoutProperty(id,'visibility'),'none');
  assert.equal(map.getSource('satellite-imagery'),raster);
  assert.equal(moves,0);
});

test('fallback label points use actual visible raster tiles and are cached across toggles',async()=>{
  const {createFallbackLabels}=await import('../public/satellite-fallback-labels.mjs');
  const events=new Map(),sets=[],urls=[],source={setData:data=>sets.push(data)};
  const map={getSource:()=>source,on:(e,fn)=>events.set(e,fn),
    getStyle:()=>({sources:{'satellite-imagery':{tileSize:256,maxzoom:20}}}),
    coveringTiles:options=>{assert.equal(options.roundZoom,true);assert.equal(options.tileSize,256);return [
      {canonical:{z:1,x:0,y:0}},{canonical:{z:1,x:1,y:0}},{canonical:{z:1,x:0,y:0}},
    ];}};
  const labels=createFallbackLabels(map,{fetchTile:async url=>{urls.push(url);return {anchor:url==='/label/1/0/0.json'?[128,128]:null};}});
  labels.update('/label/{z}/{x}/{y}.json',true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(urls,['/label/1/0/0.json','/label/1/1/0.json']);
  assert.equal(sets.at(-1).features.length,1);
  assert.equal(sets.at(-1).features[0].geometry.coordinates[0],-90);
  labels.update('/label/{z}/{x}/{y}.json',false);
  labels.update('/label/{z}/{x}/{y}.json',true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(urls.length,2);
});
