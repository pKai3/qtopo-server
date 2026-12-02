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
const {usesNswContours,RELIEF_SOURCE}=require('../lib/profiles');
const id='default-computed-hillshade';
const reliefDatasets=Object.fromEntries(['qld','nsw'].map(p=>[p,{revision:'a'.repeat(64),tiles:`/relief-auto/${p}/${'a'.repeat(32)}-1/{z}/{x}/{y}.png`,bounds:[138,-38,154,-9],minzoom:12,maxzoom:17,attribution:'Test'}]));
async function setup(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-computed-default-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir}),providers=createProviders(config);await seedStyles(config,providers);
  const catalog=createProfileCatalog(config);await catalog.refresh(true);
  return {config,providers,catalog,cache:createStyleCache(config)};
}
function withoutShade(style){const copy=structuredClone(style);for(const key of Object.keys(copy.sources))if(key.endsWith(RELIEF_SOURCE))delete copy.sources[key];copy.layers=copy.layers.filter(l=>!l.id.endsWith(RELIEF_SOURCE));return copy;}

test('computed copy recipe follows live Default, is reserved and uses the same prepared contours',async t=>{
  const {config,providers,catalog,cache}=await setup(t),before=catalog.get(id);
  assert.equal(before.styles,catalog.get('readable').styles);assert.equal(before.copyOnly,true);assert.ok(usesNswContours(id));
  const edited={format:1,id:'readable',name:'Edited default',styles:structuredClone(before.styles)};
  edited.styles.qld.layers.find(l=>l.type==='line').paint['line-color']='#123456';
  await syncProfile(config,edited);await catalog.refresh(true);
  const current=catalog.get(id);assert.notEqual(current.token,before.token);assert.equal(current.styles,catalog.get('readable').styles);
  assert.throws(()=>validateProfile({...edited,id}),/reserved/);
  const fallback=(await cache.get(providers.qld,current)).style;
  assert.deepEqual(withoutShade(fallback),(await cache.get(providers.qld,catalog.get('readable'))).style,'fallback preserves Default cartography');
  assert.match(fallback.sources[RELIEF_SOURCE].tiles[0],/compute-v1\/qld/);
});

test('computed preset uses one scaled source at70%, exact Default geometry and disjoint combined regions',async t=>{
  const {providers,catalog,cache}=await setup(t),base={...catalog.get('readable'),noHillshade:true,rasterLayers:'all'},recipe={...catalog.get(id),reliefDatasets,rasterLayers:'all'};
  for(const provider of [providers.qld,providers.nsw,providers.world,providers.vic]){
    const plain=await cache.get(provider,base),computed=await cache.get(provider,recipe);
    assert.deepEqual(validateStyleMin(computed.style),[]);assert.deepEqual(withoutShade(computed.style),plain.style);
    const layers=computed.style.layers.filter(l=>l.id===RELIEF_SOURCE);
    assert.equal(layers.length,1,'prepared DEM and global Raster share one composite layer');
    assert.equal(layers[0].paint['raster-opacity'],.7);assert.match(computed.style.sources[RELIEF_SOURCE].tiles[0],new RegExp(`compute-v1/${provider.id}/`));
    assert.equal(computed.style.sources['qtopo-default-global-hillshade'],undefined);
    assert.notEqual(computed.revision,plain.revision);
  }
  for(const nswZoom of [undefined,12,null]){
    const options={nswZoom,regionDetail:14},plain=await cache.getAuto(providers,base,options),computed=await cache.getAuto(providers,recipe,options);
    assert.deepEqual(validateStyleMin(computed.style),[]);assert.deepEqual(withoutShade(computed.style),plain.style);
    const layers=computed.style.layers.filter(l=>l.id.endsWith(RELIEF_SOURCE));assert.equal(layers.length,1);
    for(const layer of layers){const url=new URL(computed.style.sources[layer.source].tiles[0],'http://localhost');assert.equal(layer.paint['raster-opacity'],.7);assert.match(url.pathname,/compute-v1\/auto\//);assert.equal(url.searchParams.get('qld'),'a'.repeat(32)+'-1');assert.equal(url.searchParams.get('nsw'),'a'.repeat(32)+'-1');assert.ok(url.searchParams.get('mask'));}
    assert.ok(computed.style.layers.indexOf(layers.at(-1))<computed.style.layers.findIndex(l=>l.type==='symbol'));
    assert.deepEqual(computed.reliefSnapshots,{qld:'a'.repeat(32)+'-1',nsw:'a'.repeat(32)+'-1'});
    const stable=computed.withReliefKeys({qld:'same',nsw:'same'}).revision;
    const next={...recipe,reliefDatasets:Object.fromEntries(Object.entries(reliefDatasets).map(([key,d])=>[key,{...d,tiles:d.tiles.replace('-1/','-2/'),revision:'b'.repeat(64)}]))};
    const fresh=await cache.getAuto(providers,next,options);assert.equal(fresh.withReliefKeys({qld:'same',nsw:'same'}).revision,stable);
    assert.notEqual(fresh.withReliefKeys({qld:'changed',nsw:'same'}).revision,stable);
  }
  const labels=await cache.getAuto(providers,{...recipe,rasterLayers:'labels'});assert.ok(labels.style.layers.every(l=>l.type==='symbol'));assert.ok(Object.keys(labels.style.sources).every(key=>!key.endsWith(RELIEF_SOURCE)));
});
