const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {gunzipSync}=require('node:zlib');
const {featureFilter,validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {loadConfig}=require('../lib/config');
const {createProviders}=require('../lib/providers');
const {seedStyles,getStyle,createStyleCache}=require('../lib/styles');
const {getProfile,NSW_CONTOUR_SOURCE}=require('../lib/profiles');
async function setup(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-zero-contours-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir}),providers=createProviders(config);await seedStyles(config,providers);
  const revision='a'.repeat(64),contourDataset={revision,tiles:`/contours/nsw/${revision}/{z}/{x}/{y}.pbf`,
    bounds:[151.5,-33.5,151.75,-33],minzoom:10,maxzoom:16,attribution:'NSW Spatial Services, CC BY 3.0 AU',recipeVersion:2};
  return {config,providers,cache:createStyleCache(config),contourDataset};
}
const matches=(layer,properties)=>featureFilter(layer.filter,'layers[0].filter').filter({zoom:16},{type:2,properties});
async function pulbahFeatures() {
  const {VectorTile}=await import('@mapbox/vector-tile'),{PbfReader}=await import('pbf');
  let bytes=await fs.readFile(path.join(__dirname,'fixtures/nsw-pulbah-prepared-z14.pbf'));
  if(bytes[0]===31&&bytes[1]===139)bytes=gunzipSync(bytes);
  const layer=new VectorTile(new PbfReader(bytes)).layers.contours;
  return Array.from({length:layer.length},(_,i)=>layer.feature(i).toGeoJSON(15090,9790,14));
}

test('Pulbah zero-elevation triangles originate in the official source and no longer match map lines or labels',async t=>{
  const features=await pulbahFeatures(),zeros=features.filter(f=>f.properties.elevation===0);
  assert.equal(zeros.length,32);
  const source=JSON.parse(await fs.readFile(path.join(__dirname,'fixtures/nsw-pulbah-official-zero.geojson'))).features[0];
  assert.equal(source.properties.Elevation,0);
  const lines=geometry=>geometry.type==='LineString'?[geometry.coordinates]:geometry.coordinates;
  const longest=features=>Math.max(...features.flatMap(f=>lines(f.geometry)).flatMap(line=>line.slice(1).map((p,i)=>Math.hypot((p[0]-line[i][0])*93300,(p[1]-line[i][1])*111000))));
  assert.ok(longest([source])>875,'the original source already contains the long straight artifact');
  assert.ok(Math.abs(longest(zeros)-longest([source]))<1,'tiling retained that original segment within quantization');
  const {providers,cache,contourDataset}=await setup(t);
  for(const id of ['readable','mobile-2x','mobile-3x','nsw-2m'])for(const rasterLayers of [undefined,'all','base','labels']) {
    const profile={...getProfile(id),contourDataset,rasterLayers},prepared=await cache.get(providers.nsw,profile);
    assert.deepEqual(validateStyleMin(prepared.style),[]);
    const layers=prepared.style.layers.filter(layer=>layer.source===NSW_CONTOUR_SOURCE);
    assert.ok(layers.length);
    for(const layer of layers)assert.equal(matches(layer,{elevation:0}),false,`${id}/${rasterLayers}/${layer.id}`);
    assert.ok(features.filter(f=>f.properties.elevation!==0).every(f=>layers.some(layer=>matches(layer,f.properties))),'actual 10/20 m land detail remains');
    for(const elevation of [-100,-20,20,100])assert.ok(layers.some(layer=>matches(layer,{elevation})),`keep ${elevation} m contours`);
  }
});

test('native NSW fallback excludes explicit zero heights and labels without confusing symbol class zero with elevation',async t=>{
  const {config,providers}=await setup(t),style=await getStyle(config,providers.nsw);
  const line=style.layers.find(layer=>layer.id==='Contours/Contour Line, Intermediate');
  assert.equal(matches(line,{_symbol:0}),true,'the publisher omits height on native lines; preserve intermediate class zero');
  for(const field of ['elevation','Elevation']) {
    for(const value of [0,'0','0.0'])assert.equal(matches(line,{_symbol:0,[field]:value}),false);
    for(const value of [-20,20,null,undefined,''])assert.equal(matches(line,{_symbol:0,[field]:value}),true);
  }
  for(const label of style.layers.filter(layer=>layer['source-layer']==='Contours/label')) {
    const labelClass=label.id.endsWith('Index')?0:1;
    for(const name of [0,'0','0.0','0.00'])assert.equal(matches(label,{_label_class:labelClass,_name:name}),false);
    for(const name of ['-20','20','100'])assert.equal(matches(label,{_label_class:labelClass,_name:name}),true);
  }
  assert.deepEqual(validateStyleMin(style),[]);
  const normalizedAgain=await getStyle(config,providers.nsw,style);
  assert.deepEqual(normalizedAgain.layers,style.layers,'exported/reloaded profiles do not accumulate duplicate guards');
});
