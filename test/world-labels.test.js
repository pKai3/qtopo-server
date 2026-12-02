const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {gunzipSync}=require('node:zlib');
const {featureFilter,validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {respectWorldSpotHeightZoom}=require('../lib/world-labels');
const {getStyle,seedStyles,createStyleCache,styleRevision}=require('../lib/styles');
const {loadConfig}=require('../lib/config');
const {createProviders}=require('../lib/providers');
const original=require('../styles/world.style.json');
const matches=layer=>featureFilter(layer.filter,'layers[0].filter').filter;

test('World spot heights obey the published per-feature zoom hierarchy in the reported South Australia tile',async()=>{
  const {VectorTile}=await import('@mapbox/vector-tile'),{PbfReader}=await import('pbf');
  const tile=new VectorTile(new PbfReader(gunzipSync(await fs.readFile(path.join(__dirname,'fixtures/world-sa-spot-heights.pbf')))));
  const points=tile.layers['Spot elevation'],style=respectWorldSpotHeightZoom(original),layer=style.layers.find(l=>l.id==='Spot elevation');
  const filter=matches(layer),features=Array.from({length:points.length},(_,i)=>points.feature(i));
  assert.equal(points.length,328);assert.deepEqual(validateStyleMin(style),[]);
  for(const [zoom,count]of [[9,0],[10,0],[10.43,0],[10.99,0],[11,4],[12,23],[13,102],[14,328],[18,328]]) {
    assert.equal(features.filter(feature=>filter({zoom},feature)).length,count,`z${zoom} retains only the source's intended height points`);
  }
  assert.deepEqual(layer.layout,original.layers.find(l=>l.id===layer.id).layout,'official font, symbol and collision settings are preserved');
  assert.deepEqual(layer.paint,original.layers.find(l=>l.id===layer.id).paint);
  assert.deepEqual(style.layers.filter(l=>l.id!=='Spot elevation'),original.layers.filter(l=>l.id!=='Spot elevation'),'named landforms and other map layers are unchanged');
});

test('World height zoom limits preserve missing metadata and existing filters, and respect maximum zooms',()=>{
  const base=original.layers.find(l=>l.id==='Spot elevation');
  for(const filter of [undefined,['==','kind','peak'],['==',['get','kind'],'peak']]) {
    const layer={...structuredClone(base),...(filter?{filter}:{})},input={version:8,sources:original.sources,layers:[layer]},copy=structuredClone(input);
    const style=respectWorldSpotHeightZoom(input),accept=matches(style.layers[0]);
    const feature=properties=>({type:1,properties:{kind:'peak',...properties}});
    assert.equal(accept({zoom:5},feature({_name:'Prominent summit'})),true,'points without private zoom metadata keep their official layer visibility');
    assert.equal(accept({zoom:5},feature({_name:'Named summit',_minzoom:50})),true);
    assert.equal(accept({zoom:10},feature({_minzoom:110})),false);
    assert.equal(accept({zoom:11},feature({_minzoom:110,_maxzoom:120})),true);
    assert.equal(accept({zoom:12},feature({_minzoom:110,_maxzoom:120})),false);
    if(filter)assert.equal(accept({zoom:16},feature({kind:'other'})),false,'custom feature selection is retained');
    assert.deepEqual(input,copy,'installed style inputs are never mutated');
    assert.deepEqual(respectWorldSpotHeightZoom(style),style,'saved prepared styles do not accumulate filters');
    assert.deepEqual(validateStyleMin(style),[]);
  }
});

test('the World-only repair reaches installed styles, combined browser/PNG profiles and their cache revisions',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-world-labels-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir}),providers=createProviders(config);await seedStyles(config,providers);
  const cache=createStyleCache(config),world=await getStyle(config,providers.world);
  assert.ok(world.layers.find(l=>l.id==='Spot elevation').filter);
  const previous=structuredClone(world),oldLayer=previous.layers.find(l=>l.id==='Spot elevation');delete oldLayer.filter;delete oldLayer.metadata;
  assert.notEqual(styleRevision(world,config,providers.world),styleRevision(previous,config,providers.world),'existing PNG caches are invalidated by the repaired label recipe');
  const qldBefore=await getStyle(config,providers.qld),nswBefore=await getStyle(config,providers.nsw);
  for(const browser of [false,true]) {
    const {style}=await cache.getAuto(providers,'readable',{browser}),layer=style.layers.find(l=>l.id==='world:Spot elevation');
    assert.deepEqual(validateStyleMin(style),[]);assert.equal(matches(layer)({zoom:10},{type:1,properties:{_minzoom:140}}),false);
    assert.equal(matches(layer)({zoom:14},{type:1,properties:{_minzoom:140}}),true);
  }
  assert.deepEqual(await getStyle(config,providers.qld),qldBefore);assert.deepEqual(await getStyle(config,providers.nsw),nswBefore);
  const saved=structuredClone(original),custom=await getStyle(config,providers.world,saved);
  assert.ok(custom.layers.find(l=>l.id==='Spot elevation').filter);assert.deepEqual(saved,original);
});
