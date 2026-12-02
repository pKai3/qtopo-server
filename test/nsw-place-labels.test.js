const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {gunzipSync}=require('node:zlib');
const {featureFilter,validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {loadConfig}=require('../lib/config');
const {createProviders}=require('../lib/providers');
const {getProfile}=require('../lib/profiles');
const {seedStyles,getStyle,createStyleCache,styleRevision}=require('../lib/styles');
const {restoreNswPlaceLabelZoom}=require('../lib/nsw-place-labels');

const ids=['Suburb/label/Polygon','FuzzyExtentLine/label/GeneralLocality',
  ...['Locality','Village','Town','MajorTown','City'].map(name=>`PlacePoint/label/${name} L16 L17 L18 L19`)];
const visible=(layer,z)=>z>=(layer.minzoom??0)&&z<(layer.maxzoom??24)&&layer.layout?.visibility!=='none';
async function setup(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-place-labels-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir}),providers=createProviders(config);await seedStyles(config,providers);
  return {config,providers,cache:createStyleCache(config)};
}
async function warning(filename,sourceLayer,x,y,z){
  const [{VectorTile},{PbfReader}]=await Promise.all([import('@mapbox/vector-tile'),import('pbf')]);
  let bytes=await fs.readFile(path.join(__dirname,'fixtures',filename));if(bytes[0]===31)bytes=gunzipSync(bytes);
  const layer=new VectorTile(new PbfReader(bytes)).layers[sourceLayer];
  for(let i=0;layer&&i<layer.length;i++){
    const feature=layer.feature(i);
    if(Object.values(feature.properties).includes('Mount Warning'))return {...feature.toGeoJSON(x,y,z),type:feature.type};
  }
  assert.fail(`Mount Warning missing from ${filename}`);
}

test('actual Mount Warning polygon label persists in official z14 and z15 tiles; close-zoom locality class exists',async t=>{
  const {config,providers}=await setup(t),saved=require('../styles/readable.json').styles.nsw;
  const style=await getStyle(config,providers.nsw,saved),label=style.layers.find(l=>l.id===ids[0]);
  const points=[];
  for(const [z,x,y]of [[14,15168,9540],[15,30336,19080]]){
    const feature=await warning(`nsw-mount-warning-suburb-z${z}.pbf`,'Suburb/label',x,y,z);
    assert.equal(feature.properties._name,'Mount Warning');points.push(feature.geometry.coordinates);
    assert.equal(visible(label,z),true);
  }
  assert.ok(Math.abs(points[0][0]-points[1][0])<1e-5&&Math.abs(points[0][1]-points[1][1])<1e-5,'same source position across the zoom boundary');
  assert.equal(visible(saved.layers.find(l=>l.id===ids[0]),15),false,'retained profile reproduces the reported cutoff');
  const feature=await warning('nsw-mount-warning-place-z15.pbf','PlacePoint',30335,19081,15);
  const close=style.layers.find(l=>l.id==='PlacePoint/label/Locality L16 L17 L18 L19');
  assert.equal(feature.properties._name11,'Mount Warning');assert.equal(visible(close,15),true);
  assert.equal(featureFilter(close.filter,'layers[0].filter').filter({zoom:15},feature),true);
});

test('saved desktop/mobile NSW labels retain source zoom transitions, custom appearance and cache identity',async t=>{
  const {config,providers,cache}=await setup(t);
  for(const id of ['readable','mobile-2x','mobile-3x','readable-light']){
    const saved=JSON.parse(await fs.readFile(path.join(config.root,'styles',`${id}.json`))),before=structuredClone(saved);
    const fixed=await getStyle(config,providers.nsw,saved.styles.nsw);
    assert.deepEqual(validateStyleMin(fixed),[]);
    for(const original of saved.styles.nsw.layers.filter(l=>ids.includes(l.id))){
      const expected=structuredClone(original);if(expected.maxzoom===15)delete expected.maxzoom;
      assert.deepEqual(fixed.layers.find(l=>l.id===original.id),expected);
      for(const z of [15,16,18,22])assert.equal(visible(expected,z),true,`${id}: ${original.id} z${z}`);
    }
    const old=structuredClone(fixed);for(const layer of old.layers)if(ids.includes(layer.id))layer.maxzoom=15;
    assert.notEqual(styleRevision(old,config,providers.nsw),styleRevision(fixed,config,providers.nsw),'existing raster cache receives a new style recipe');
    const profile={...getProfile('readable'),id,styles:saved.styles};
    for(const rasterLayers of [undefined,'all','labels']){
      const standalone=(await cache.get(providers.nsw,{...profile,rasterLayers})).style;
      const combined=(await cache.getAuto(providers,{...profile,rasterLayers},{browser:rasterLayers===undefined})).style;
      assert.equal(visible(standalone.layers.find(l=>l.id===ids[0]),15),true);
      assert.equal(visible(combined.layers.find(l=>l.id===`nsw:${ids[0]}`),15),true);
    }
    assert.deepEqual(saved,before,'retained user profiles are never rewritten');
  }
});

test('repair only removes the exact legacy cutoff from continuing NSW place-label layers',()=>{
  const original=require('../styles/nsw.style.json');
  for(const layer of original.layers){const copy=structuredClone(layer);restoreNswPlaceLabelZoom(copy);assert.deepEqual(copy,layer,'official zooms unchanged');}
  for(const layer of [
    {id:ids[0],type:'symbol','source-layer':'Suburb/label',maxzoom:17},
    {id:ids[0],type:'line','source-layer':'Suburb/label',maxzoom:15},
    {id:ids[0],type:'symbol','source-layer':'Other',maxzoom:15},
    {id:'custom',type:'symbol',maxzoom:15},
    {id:'PlacePoint/label/Locality L15',type:'symbol','source-layer':'PlacePoint',minzoom:13,maxzoom:15},
  ]){const before=structuredClone(layer);restoreNswPlaceLabelZoom(layer);assert.deepEqual(layer,before);}
  const layer={id:ids[0],type:'symbol','source-layer':'Suburb/label',maxzoom:15,layout:{visibility:'none'}};
  restoreNswPlaceLabelZoom(layer);const once=structuredClone(layer);restoreNswPlaceLabelZoom(layer);assert.deepEqual(layer,once);
  assert.equal(layer.layout.visibility,'none','intentional visibility setting preserved');
});
