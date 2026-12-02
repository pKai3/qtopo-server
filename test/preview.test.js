const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { loadConfig } = require('../lib/config');
const { createProviders } = require('../lib/providers');

test('automatic vector preview keeps all regional providers regardless of camera centre', async () => {
  const { createStateSelector, selectPreview } = await import('../public/preview.mjs');
  const selectState = createStateSelector(JSON.parse(await fs.readFile(require.resolve('../assets/nsw-coverage.geojson'), 'utf8')));
  const providers = Object.values(createProviders(loadConfig({})));
  const automatic = { id: 'auto', type: 'vector', raster: '/raster/{z}/{x}/{y}.png' };
  for (const [lng, lat, expected] of [
    [152.5178, -27.8374, 'qld'], [151.933, -28.654, 'qld'],
    [150.31, -33.72, 'nsw'], [153.54, -28.186, 'nsw'], [149.13, -35.28, 'nsw'],
    [11, 47, 'world'], [153.54 + 360, -28.186, 'nsw'], [152.5178 - 360, -27.8374, 'qld'],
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
const vectorProfile={id:'default-vector-hillshade',name:'Default + vector hillshade',
  raster:`${origin}/default-vector-hillshade/{z}/{x}/{y}.png`,
  rasterNoHillshade:`${origin}/default-no-hillshade/{z}/{x}/{y}.png`,
  rasterNoHillshadeProvider:`${origin}/raster/default-no-hillshade/{provider}/{z}/{x}/{y}.png`,
  hillshadeMode:'global-vector',rasterShade:{mode:'global-vector',opacity:0.7,styleOpacityScale:0.4}};

test('shaded profiles preview the metadata-supplied unshaded raster for automatic and explicit providers',async()=>{
  const {basemapRasterPreviewURL,basemapCopyLabel}=await import('../public/preview.mjs');
  const original=structuredClone(vectorProfile);
  for(const profile of [vectorProfile,{...vectorProfile,id:'default',hillshadeMode:'light',rasterShade:{mode:'light',opacity:.7}}]) {
    assert.equal(basemapRasterPreviewURL(profile,{id:'auto'},origin),profile.rasterNoHillshade);
    for(const id of ['qld','nsw','world','nsw-topo'])assert.equal(basemapRasterPreviewURL(profile,{id},origin),`${origin}/raster/default-no-hillshade/${id}/{z}/{x}/{y}.png`);
  }
  const custom={id:'my-style',raster:`${origin}/my-style/{z}/{x}/{y}.png`};
  assert.equal(basemapRasterPreviewURL(custom,{id:'auto'},origin),custom.raster);
  assert.equal(basemapRasterPreviewURL(custom,{id:'nsw'},origin),`${origin}/raster/my-style/nsw/{z}/{x}/{y}.png`);
  assert.equal(basemapCopyLabel(vectorProfile),'Copy with vector hillshade · 28%');
  assert.equal(basemapCopyLabel({rasterShade:{mode:'light',opacity:.7}}),'Copy with raster hillshade · 70%');
  assert.equal(basemapCopyLabel(custom),'Copy basemap URL');
  assert.deepEqual(vectorProfile,original,'preview never rewrites the baked copy URL');
});

test('the vector preset changes only shading while other basemaps keep overlay preferences',async()=>{
  const {basemapOverlaySettings}=await import('../public/preview.mjs');
  const {overlaySettings}=await import('../public/heatmap-options.mjs');
  const current=overlaySettings({hillshade:'compute',hillshadeOpacity:.23,heatmap:true,heatmapActivity:'sport_Hike',heatmapColor:'purple',heatmapOpacity:.41});
  const selected=basemapOverlaySettings(vectorProfile,current);
  assert.deepEqual(selected,{...current,hillshade:'global-vector',hillshadeOpacity:.7});
  assert.strictEqual(basemapOverlaySettings({id:'default',hillshadeMode:'light'},current),current);
  assert.strictEqual(basemapOverlaySettings({id:'mobile-2x'},current),current);
  assert.equal(current.hillshade,'compute');assert.equal(current.hillshadeOpacity,.23);
});

test('initial named-profile shading honors explicit URL overrides and keeps Default raster behavior',async()=>{
  const {basemapOverlaySettings}=await import('../public/preview.mjs');
  const {overlaysFromParams}=await import('../public/heatmap-options.mjs');
  const initial=(profile,query,mode)=>{const params=new URLSearchParams(query);return basemapOverlaySettings(profile,overlaysFromParams(params),{initial:true,mode,params});};
  for(const mode of ['vector','raster']) {
    const selected=initial(vectorProfile,'',mode);assert.equal(selected.hillshade,'global-vector');assert.equal(selected.hillshadeOpacity,.7);
    for(const hillshade of ['off','light','compute','global-vector']) {
      const query=`hillshade=${hillshade}&shadeOpacity=23&strava=0&stravaColor=purple`;
      assert.deepEqual(initial(vectorProfile,query,mode),overlaysFromParams(new URLSearchParams(query)));
    }
    const opacityOnly=initial(vectorProfile,'shadeOpacity=12',mode);assert.equal(opacityOnly.hillshade,'global-vector');assert.equal(opacityOnly.hillshadeOpacity,.12);
  }
  const normal={id:'default',hillshadeMode:'light',rasterShade:{mode:'light',opacity:.7}};
  assert.equal(initial(normal,'','vector').hillshade,'off');
  assert.equal(initial(normal,'','raster').hillshade,'light');assert.equal(initial(normal,'','raster').hillshadeOpacity,.7);
  assert.equal(initial(normal,'shadeOpacity=20','raster').hillshadeOpacity,.2);
});
