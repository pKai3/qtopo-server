const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {loadConfig}=require('../lib/config');
const {createProviders}=require('../lib/providers');
const {createProfileCatalog,syncProfile,validateProfile}=require('../lib/profile-files');
const {createStyleCache,seedStyles}=require('../lib/styles');
const {usesNswContours}=require('../lib/profiles');
const shared=require('../public/vector-hillshade.json');
const id='default-vector-hillshade',shadeId='qtopo-default-global-hillshade';
const dataset={revision:'a'.repeat(64),tiles:`/contours/nsw/${'a'.repeat(64)}/{z}/{x}/{y}.pbf`,
  bounds:[150,-34,151,-33],minzoom:10,maxzoom:16,attribution:'Test',recipeVersion:2};
async function setup(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-vector-default-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir}),providers=createProviders(config);await seedStyles(config,providers);
  const catalog=createProfileCatalog(config);await catalog.refresh(true);
  return {config,providers,catalog,cache:createStyleCache(config)};
}
function withoutShade(style){const copy=structuredClone(style);delete copy.sources[shadeId];copy.layers=copy.layers.filter(l=>l.id!==shadeId);return copy;}
function checkShade(style){
  assert.deepEqual(validateStyleMin(style),[]);
  const layers=style.layers.filter(l=>l.id===shadeId);assert.equal(layers.length,1);
  const layer=layers[0];assert.equal(layer.type,'fill');
  assert.deepEqual(style.sources[layer.source],shared.sources[shared.layers[0].source]);
  assert.deepEqual(layer.paint,{...shared.layers[0].paint,'fill-opacity':['*',0.7,shared.layers[0].paint['fill-opacity']]});
  assert.ok(!Object.values(style.sources).some(s=>s.type==='raster'),'the preset introduces no intermediate raster render or Light source');
  assert.ok(style.layers.findIndex(l=>l.type==='symbol')>style.layers.indexOf(layer));
}

test('vector Default follows the live Default snapshot, keeps independent tokens, and rejects a divergent editable copy',async t=>{
  const {config,providers,catalog,cache}=await setup(t);
  const original=catalog.get('readable'),variant=catalog.get(id);
  assert.equal(variant.styles,original.styles);assert.notEqual(variant.token,original.token);assert.ok(usesNswContours(id));
  const before=await cache.get(providers.qld,{...variant,rasterLayers:'all'});
  const edited={format:1,id:'readable',name:'Edited default',styles:structuredClone(original.styles)};
  edited.styles.qld.layers.find(l=>l.type==='line').paint['line-color']='#123456';
  await syncProfile(config,edited);await catalog.refresh(true);
  const current=catalog.get(id);assert.equal(current.name,'Default + vector hillshade');assert.equal(current.styles,catalog.get('readable').styles);
  assert.notEqual(current.token,variant.token);assert.notEqual((await cache.get(providers.qld,{...current,rasterLayers:'all'})).revision,before.revision);
  assert.deepEqual((await cache.get(providers.qld,current)).style,(await cache.get(providers.qld,catalog.get('readable'))).style,'browser style uses the same unshaded saved map');
  assert.throws(()=>validateProfile({...edited,id}),/reserved/);
});

test('vector Default shades each standalone and combined native map exactly once without changing cartography or sparse source zooms',async t=>{
  const {providers,catalog,cache}=await setup(t),base={...catalog.get('readable'),contourDataset:dataset,rasterLayers:'all'},variant={...catalog.get(id),contourDataset:dataset,rasterLayers:'all'};
  const unchanged=JSON.stringify(shared);
  for(const provider of [providers.qld,providers.nsw,providers.world]) {
    const plain=await cache.get(provider,{...base,noHillshade:true}),light=await cache.get(provider,base),vector=await cache.get(provider,variant);
    checkShade(vector.style);assert.deepEqual(withoutShade(vector.style),plain.style);
    assert.equal(new Set([plain.revision,light.revision,vector.revision]).size,3);
    assert.ok(vector.style.layers.findIndex(l=>l.id===shadeId)<vector.style.layers.findIndex(l=>l.type==='line'));
    assert.equal((await cache.get(provider,{...variant,rasterLayers:'labels'})).style.sources[shadeId],undefined);
    assert.equal(vector.atZoom(12).style.sources[shadeId].maxzoom,16,'global shade never inherits the sparse NSW parent zoom');
  }
  for(const nswZoom of [undefined,12,null]) {
    const options={nswZoom},plain=await cache.getAuto(providers,{...base,noHillshade:true},options),light=await cache.getAuto(providers,base,options),vector=await cache.getAuto(providers,variant,options);
    checkShade(vector.style);assert.deepEqual(withoutShade(vector.style),plain.style);
    assert.equal(new Set([plain.revision,light.revision,vector.revision]).size,3);
    assert.equal(vector.style.layers.findIndex(l=>l.id===shadeId)+1,vector.style.layers.findIndex(l=>l.type==='symbol'),'combined water/fill order is preserved and every label stays above shade');
    assert.equal(vector.style.sources[shadeId].tiles[0],'/vector/world-hillshade/{z}/{x}/{y}.pbf','one global source is never clipped to any state');
  }
  const labels=await cache.getAuto(providers,{...variant,rasterLayers:'labels'});assert.equal(labels.style.sources[shadeId],undefined);
  assert.ok(labels.style.layers.every(l=>l.type==='symbol'));
  assert.equal(JSON.stringify(shared),unchanged,'the separately selectable overlay keeps its original shared strength');
});
