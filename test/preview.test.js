const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { loadConfig } = require('../lib/config');
const { createProviders } = require('../lib/providers');

test('automatic vector preview keeps all regional providers regardless of camera centre', async () => {
  const { createStateSelector, selectPreview } = await import('../public/preview.mjs');
  const selectState = createStateSelector(JSON.parse(await fs.readFile(require.resolve('../assets/basemap-regions.geojson'), 'utf8')));
  const providers = Object.values(createProviders(loadConfig({})));
  const automatic = { id: 'auto', type: 'vector', raster: '/raster/{z}/{x}/{y}.png' };
  for (const [lng, lat, expected] of [
    [152.5178, -27.8374, 'qld'], [151.933, -28.654, 'qld'],
    [150.31, -33.72, 'nsw'], [152.2, -30.5, 'nsw'], [149.13, -35.28, 'nsw'],
    [11, 47, 'world'], [152.2 + 360, -30.5, 'nsw'], [152.5178 - 360, -27.8374, 'qld'],
  ]) {
    const result = selectPreview(automatic, 'vector', providers, { lng, lat }, selectState);
    assert.equal(result.mode, 'vector'); assert.equal(result.provider.type, 'vector');
    assert.equal(result.provider.id, 'auto');
    assert.equal(selectState({lng,lat}),expected, 'region selection is only used by terrain overlays');
  }
  const raster = selectPreview(automatic, 'raster', providers, { lng: 150.31, lat: -33.72 }, () => assert.fail('raster selection must stay automatic'));
  assert.equal(raster.mode, 'raster'); assert.equal(raster.provider, automatic);
  const sheets = selectPreview(providers.find(p => p.id === 'nsw-topo'), 'vector', providers);
  assert.equal(sheets.mode, 'raster', 'map sheets must honestly report raster mode');
  const qld = providers.find(p => p.id === 'qld');
  assert.equal(selectPreview(qld, 'vector', providers, { lng: 150.31, lat: -33.72 }, selectState).provider, qld, 'explicit state selection stays fixed');
});

const origin='https://topo.example';
test('Automatic keeps one basemap across the Canada border in both preview modes',async()=>{
  const {automaticPreviewProvider,selectPreview}=await import('../public/preview.mjs');
  const auto={id:'auto',type:'vector'},canada={id:'canada',type:'vector'},world={id:'world',type:'vector'},providers=[auto,canada,world];
  for(const mode of ['vector','raster']) {
    for(const lng of [-115.57,244.43])assert.equal(selectPreview(automaticPreviewProvider(auto,providers,{lng,lat:51.18}),mode).provider,auto);
    assert.equal(automaticPreviewProvider(auto,providers,{lng:153,lat:-28}),auto);
    assert.equal(automaticPreviewProvider(auto,providers,{lng:11,lat:47}),auto);
    assert.equal(automaticPreviewProvider(world,providers,{lng:-115.57,lat:51.18}),world,'explicit choices remain fixed');
    assert.equal(automaticPreviewProvider(auto,[auto,world],{lng:-115.57,lat:51.18}),auto,'older catalogs retain the working fallback');
  }
});
const vectorProfile={id:'default-vector-hillshade',name:'Default + vector hillshade',
  raster:`${origin}/default-vector-hillshade/{z}/{x}/{y}.png`,
  rasterNoHillshade:`${origin}/default-no-hillshade/{z}/{x}/{y}.png`,
  rasterNoHillshadeProvider:`${origin}/raster/default-no-hillshade/{provider}/{z}/{x}/{y}.png`,
  hillshadeMode:'global-vector',rasterShade:{mode:'global-vector',opacity:0.7,styleOpacityScale:0.4}};

test('state preview choices keep raster-only sources out of vector mode and export the selected source',async()=>{
  const {previewProviders,providerForPreviewMode,basemapRasterPreviewURL,basemapRasterExportURL}=await import('../public/preview.mjs');
  const providers=[{id:'auto',type:'vector'},{id:'vic',type:'vector'},{id:'tas-topo',type:'raster',raster:'https://tas.example/tile/{z}/{y}/{x}'}];
  assert.deepEqual(previewProviders(providers,'vector').map(p=>p.id),['auto','vic']);
  assert.deepEqual(previewProviders(providers,'raster'),providers);
  assert.equal(providerForPreviewMode(providers,providers[2],'vector').id,'auto');
  assert.equal(providerForPreviewMode(providers,providers[1],'raster').id,'vic');
  assert.equal(basemapRasterPreviewURL(vectorProfile,providers[2],origin),providers[2].raster);
  assert.equal(basemapRasterExportURL(vectorProfile,providers[2],origin),providers[2].raster);
  assert.equal(basemapRasterExportURL(vectorProfile,providers[1],origin),`${origin}/raster/default-vector-hillshade/vic/{z}/{x}/{y}.png`);
  assert.equal(basemapRasterExportURL(vectorProfile,providers[1],origin,{unshaded:true}),`${origin}/raster/default-no-hillshade/vic/{z}/{x}/{y}.png`);
});

test('regional clipping uses camera detail and refreshes sparse native tiles only at shared detail changes',async()=>{
  const {regionalTileURL,attachRegionalTileRefresh}=await import('../public/preview.mjs');
  const tiles=region=>`${origin}/vector/${region}/4/14/8.pbf?region=${region}&values=2&mask=revision`;
  for(const region of ['qld','nsw','world']) {
    const url=new URL(regionalTileURL(tiles(region),8.01));
    assert.equal(url.searchParams.get('regionDetail'),'9');assert.equal(url.searchParams.get('mask'),'revision');
  }
  const overview=new URL(regionalTileURL(tiles('world'),2.9));
  assert.equal(overview.searchParams.has('region'),false);assert.equal(overview.searchParams.has('mask'),false);assert.equal(overview.searchParams.get('values'),'2');
  assert.equal(regionalTileURL('/strava/4/14/8.png',9),'/strava/4/14/8.png');
  const handlers={},calls=[];let zoom=2;
  const sources={qld:{type:'vector',tiles:[tiles('qld')]},nsw:{type:'vector',tiles:[tiles('nsw')]},world:{type:'vector',tiles:[tiles('world')]},terrain:{type:'raster'},route:{type:'geojson'},vic:{type:'vector',tiles:['/vector/vic/{z}/{x}/{y}.pbf']}};
  const map={getZoom:()=>zoom,getStyle:()=>({sources}),refreshTiles:id=>calls.push(id),on:(event,fn)=>{handlers[event]=fn;},off:event=>{delete handlers[event];}};
  attachRegionalTileRefresh(map);
  const move=value=>{zoom=value;handlers.zoomend();};
  move(2.9);assert.deepEqual(calls,[]);
  for(const [value,expected]of [[3,3],[5,3],[5.1,6],[7,6],[8.1,9],[11.1,12],[18,12],[8,15]]){move(value);assert.equal(calls.length,expected);}
  assert.deepEqual([...new Set(calls)],['qld','nsw','world']);
  handlers.remove();assert.deepEqual(handlers,{});
});

test('shaded profiles preview the metadata-supplied unshaded raster for automatic and explicit providers',async()=>{
  const {basemapRasterPreviewURL,basemapCopyLabel}=await import('../public/preview.mjs');
  const original=structuredClone(vectorProfile);
  for(const profile of [vectorProfile,{...vectorProfile,id:'default',hillshadeMode:'light',rasterShade:{mode:'light',opacity:.7}}]) {
    assert.equal(basemapRasterPreviewURL(profile,{id:'auto'},origin),profile.rasterNoHillshade);
    for(const id of ['qld','nsw','world','canada','nsw-topo'])assert.equal(basemapRasterPreviewURL(profile,{id},origin),`${origin}/raster/default-no-hillshade/${id}/{z}/{x}/{y}.png`);
  }
  const custom={id:'my-style',raster:`${origin}/my-style/{z}/{x}/{y}.png`};
  assert.equal(basemapRasterPreviewURL(custom,{id:'auto'},origin),custom.raster);
  assert.equal(basemapRasterPreviewURL(custom,{id:'nsw'},origin),`${origin}/raster/my-style/nsw/{z}/{x}/{y}.png`);
  assert.equal(basemapCopyLabel(vectorProfile),'Copy with vector hillshade');
  assert.equal(basemapCopyLabel({rasterShade:{mode:'light',opacity:.7}}),'Copy with raster hillshade · 70%');
  assert.equal(basemapCopyLabel(custom),'Copy basemap URL');
  assert.deepEqual(vectorProfile,original,'preview never rewrites the baked copy URL');
});

test('basemap changes preserve live overlay preferences including legacy copy-only profiles',async()=>{
  const {basemapOverlaySettings}=await import('../public/preview.mjs');
  const {overlaySettings}=await import('../public/heatmap-options.mjs');
  const current=overlaySettings({hillshade:'compute',hillshadeOpacity:.23,heatmap:true,heatmapActivity:'sport_Hike',heatmapColor:'purple',heatmapOpacity:.41});
  const selected=basemapOverlaySettings(vectorProfile,current);
  assert.strictEqual(selected,current);
  assert.strictEqual(basemapOverlaySettings({id:'default',hillshadeMode:'light'},current),current);
  assert.strictEqual(basemapOverlaySettings({id:'mobile-2x'},current),current);
  assert.equal(current.hillshade,'compute');assert.equal(current.hillshadeOpacity,.23);
});

test('legacy profile links keep explicit URL overlays and use Default defaults without a preset',async()=>{
  const {basemapOverlaySettings}=await import('../public/preview.mjs');
  const {overlaysFromParams}=await import('../public/heatmap-options.mjs');
  const initial=(profile,query,mode)=>{const params=new URLSearchParams(query);return basemapOverlaySettings(profile,overlaysFromParams(params),{initial:true,mode,params});};
  for(const mode of ['vector','raster']) {
    const selected=initial(vectorProfile,'',mode);assert.equal(selected.hillshade,'mapterhorn');
    assert.equal(selected.hillshadeOpacity,.6);
    for(const hillshade of ['off','light','compute','global-vector']) {
      const query=`hillshade=${hillshade}&shadeOpacity=23&strava=0&stravaColor=purple`;
      assert.deepEqual(initial(vectorProfile,query,mode),overlaysFromParams(new URLSearchParams(query)));
    }
    const opacityOnly=initial(vectorProfile,'shadeOpacity=12',mode);assert.equal(opacityOnly.hillshade,'mapterhorn');assert.equal(opacityOnly.hillshadeOpacity,.12);
  }
  const normal={id:'default',hillshadeMode:'light',rasterShade:{mode:'light',opacity:.7}};
  assert.equal(initial(normal,'','vector').hillshade,'mapterhorn');
  assert.equal(initial(normal,'','raster').hillshade,'mapterhorn');assert.equal(initial(normal,'','raster').hillshadeOpacity,.6);
  assert.equal(initial(normal,'shadeOpacity=20','raster').hillshadeOpacity,.2);
});

test('copy-only recipes are absent from choices and catalog refresh while remaining available for copying',async()=>{
  const {liveBasemapId,isCopyOnlyBasemap,vectorHillshadeCopyProfile,basemapRasterExportURL}=await import('../public/preview.mjs');
  const {addAvailableProfiles}=await import('../public/contour-status.mjs');
  const normal={id:'default',name:'Default',raster:`${origin}/default/{z}/{x}/{y}.png`,aliases:['readable']};
  const custom={id:'custom',name:'Custom'},computed={id:'default-computed-hillshade',name:'Computed'};
  const profiles=[normal,vectorProfile,custom,computed];
  assert.deepEqual(profiles.filter(p=>!isCopyOnlyBasemap(p)).map(p=>p.id),['default','custom']);
  for(const id of ['default-vector-hillshade','default-computed-hillshade'])assert.equal(liveBasemapId(id),'default');
  assert.equal(liveBasemapId('custom'),'custom');assert.equal(liveBasemapId('default'),'default');
  assert.strictEqual(vectorHillshadeCopyProfile(profiles,normal),vectorProfile);
  assert.strictEqual(vectorHillshadeCopyProfile(profiles,vectorProfile),vectorProfile);
  assert.equal(vectorHillshadeCopyProfile(profiles,custom),undefined);
  assert.equal(basemapRasterExportURL(vectorHillshadeCopyProfile(profiles,normal),{id:'auto'},origin),vectorProfile.raster);
  assert.equal(basemapRasterExportURL(vectorHillshadeCopyProfile(profiles,normal),{id:'qld'},origin),`${origin}/raster/default-vector-hillshade/qld/{z}/{x}/{y}.png`);
  const added=[],select={value:'default',ownerDocument:{createElement:()=>({})},add:option=>added.push(option)};
  const refreshed=addAvailableProfiles(select,[normal],profiles.map(p=>isCopyOnlyBasemap(p)?{...p,hidden:true}:p));
  assert.deepEqual(added.map(p=>p.value),['custom']);assert.equal(select.value,'default');
  assert.equal(vectorHillshadeCopyProfile(refreshed,normal).raster,vectorProfile.raster,'a late catalog update keeps the external recipe available');
});

test('computed copies use finished metadata URLs for automatic and explicit providers without changing live settings',async()=>{
  const {computedHillshadeCopyURL,basemapOverlaySettings}=await import('../public/preview.mjs');
  const profile={id:'default',rasterComputeHillshade:`${origin}/ready/default-computed-hillshade/{z}/{x}/{y}.png`,
    rasterComputeHillshadeProvider:`${origin}/ready/default-computed-hillshade/{provider}/{z}/{x}/{y}.png`};
  const current={hillshade:'global-vector',hillshadeOpacity:.33,heatmap:true};
  assert.equal(computedHillshadeCopyURL(profile),profile.rasterComputeHillshade);
  for(const id of ['qld','nsw','world','vic'])assert.equal(computedHillshadeCopyURL(profile,{id,type:'vector'}),`${origin}/ready/default-computed-hillshade/${id}/{z}/{x}/{y}.png`);
  assert.equal(computedHillshadeCopyURL(profile,{id:'tas-topo',type:'raster'}),undefined,'baked raster basemaps do not offer unsupported variants');
  assert.equal(computedHillshadeCopyURL({id:'custom'}),undefined);
  assert.strictEqual(basemapOverlaySettings(profile,current),current);assert.deepEqual(current,{hillshade:'global-vector',hillshadeOpacity:.33,heatmap:true});
});

test('main and routing copy menus expose accessible vector, computed and unshaded actions',async()=>{
  for(const [file,prefix]of [['../public/index.html','copy-'],['../tools/route-review/index.html','routing-copy-']]) {
    const html=await fs.readFile(require.resolve(file),'utf8');
    for(const label of ['Copy with vector hillshade','Copy with computed hillshade','Copy without hillshade'])assert.ok(html.includes(`type="button" hidden>${label}</button>`));
    assert.ok(html.includes(`id="${prefix}${prefix==='copy-'?'computed-shade-url':'computed-shade'}"`));
  }
});

test('explicit regional basemap fits its coverage and releases the zoom floor for global sources', async () => {
  const {applyBasemapRegionView}=await import('../public/preview.mjs');
  const calls=[];
  let floor=0, center={lng:153,lat:-27}, done, constrain;
  class LngLat {constructor(lng,lat){this.lng=lng;this.lat=lat;}}
  const events=new Map();
  const map={getMinZoom:()=>floor,getMaxZoom:()=>24,setTransformConstrain:fn=>{constrain=fn;},setMinZoom:z=>{calls.push(['min',z]);floor=z;},
    getContainer:()=>({clientWidth:800,clientHeight:600}),getCenter:()=>center,
    cameraForBounds:bounds=>{calls.push(['fit',bounds]);return {center:[-99,66],zoom:1.75};},
    jumpTo:camera=>{calls.push(['jump',camera]);center={lng:camera.center[0],lat:camera.center[1]};},
    once:(event,callback)=>events.set(event,callback),off:event=>events.delete(event),
    stop:()=>{done=undefined;},
    flyTo:camera=>{calls.push(['fly',camera]);done=()=>{center={lng:camera.center[0],lat:camera.center[1]};
      const arrive=events.get('moveend');events.delete('moveend');arrive?.();};}
  };
  const canada={id:'canada',bounds:[-180,-85,180,85]};
  applyBasemapRegionView(map,canada,{recenter:true});
  assert.deepEqual(calls[0],['fit',[[-141.25,41.5],[-52,84]]]);
  assert.deepEqual(calls[1],['fly',{center:[-107.29558233224446,58.43889349408698],zoom:3.5127700712211753,bearing:0,pitch:0,duration:1000}]);
  assert.equal(floor,0,'zoom floor stays free during the flight');
  done();
  assert.equal(floor,1.75,'Canada can still zoom out to the full extent');
  assert.deepEqual(constrain(new LngLat(-150,88),0),{center:new LngLat(-141.25,84),zoom:1.75});
  assert.deepEqual(constrain(new LngLat(-90,60),7),{center:new LngLat(-90,60),zoom:7});
  calls.length=0;
  applyBasemapRegionView(map,canada);
  assert.deepEqual(calls.map(call=>call[0]),['fit'],'resize or restoring a valid share link should not recenter');
  applyBasemapRegionView(map,{id:'world',bounds:[-180,-85,180,85]},{recenter:true});
  assert.equal(floor,0);
  assert.deepEqual(calls.at(-1),['min',0]);
  assert.equal(constrain,null);
  applyBasemapRegionView(map,canada,{recenter:true});
  const cancelled = done;
  applyBasemapRegionView(map,{id:'auto'},{recenter:true});
  cancelled();
  assert.equal(floor,0,'previous flight cannot restore a regional limit after switching to Automatic');
});

test('source picker keeps regional names short without changing provider IDs or catalogue names', async () => {
  const {basemapSourceLabel}=await import('../public/preview.mjs');
  const providers=createProviders(loadConfig({}));
  assert.equal(basemapSourceLabel(providers.nsw),'NSW');
  assert.equal(basemapSourceLabel(providers['nsw-topo']),'NSW (map sheets)');
  assert.equal(basemapSourceLabel(providers.vic),'Victoria');
  assert.equal(basemapSourceLabel(providers.canada),'Canada');
  assert.equal(basemapSourceLabel(providers.world),'World');
  assert.equal(basemapSourceLabel({id:'auto',name:'Automatic regional maps'}),'Automatic regional maps');
});


test('World stays complete at the fractional globe edge and masks at camera z6, including native parents', async () => {
  const {regionalTileURL,attachRegionalTileRefresh}=await import('../public/preview.mjs');
  const world=z=>`${origin}/vector/world/${z}/58/36.pbf?region=world&worldOverview=1&mask=national`;
  for (const native of [5,6]) {
    const below=new URL(regionalTileURL(world(native),5.95161289005447));
    assert.equal(below.search,'','World has no regional hole while regional layers are hidden');
    const at=new URL(regionalTileURL(world(native),6));
    assert.equal(at.searchParams.get('region'),'world');
    assert.equal(at.searchParams.get('regionDetail'),'6');
    assert.equal(at.searchParams.get('mask'),'national');
    assert.equal(at.searchParams.has('worldOverview'),false);
  }
  const canada=`${origin}/vector/canada/5/4/10.pbf?region=canada&mask=national`;
  assert.equal(new URL(regionalTileURL(canada,6)).searchParams.get('regionDetail'),'6');
  const handlers={}, calls=[];
  let zoom=5.95161289005447;
  const sources={world:{type:'vector',tiles:[world(6)]},canada:{type:'vector',tiles:[canada]}};
  attachRegionalTileRefresh({getZoom:()=>zoom,getStyle:()=>({sources}),refreshTiles:id=>calls.push(id),on:(e,f)=>{handlers[e]=f;},off:()=>{}});
  zoom=5.99;handlers.zoomend();assert.deepEqual(calls,[]);
  zoom=6;handlers.zoomend();assert.deepEqual(calls,['world']);
  zoom=6.1;handlers.zoomend();assert.deepEqual(calls,['world']);
  zoom=5.95;handlers.zoomend();assert.deepEqual(calls,['world','world']);
  zoom=8.1;handlers.zoomend();assert.deepEqual(calls,['world','world','world','canada']);
});
