const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {expression,validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {defaultHillshade}=require('../lib/default-hillshade');
const {styleRevision}=require('../lib/styles');
const {loadConfig}=require('../lib/config');
const shared=require('../public/vector-hillshade.json');

test('real vector neutral/background polygons are transparent and mountain shadows retain their calibrated strength',async()=>{
  const {VectorTile}=await import('@mapbox/vector-tile'),{PbfReader}=await import('pbf');
  const layer=shared.layers[0],filter=expression.createExpression(layer.filter,'layers[0].filter'),opacity=expression.createExpression(layer.paint['fill-opacity'],'layers[0].paint.fill-opacity');
  assert.equal(filter.result,'success');assert.equal(opacity.result,'success');assert.deepEqual(validateStyleMin(shared),[]);
  const categories=async file=>{
    const tile=new VectorTile(new PbfReader(await fs.readFile(path.join(__dirname,'fixtures',file)))),features=tile.layers.Hillshade;
    return Array.from({length:features.length},(_,i)=>features.feature(i).properties._symbol);
  };
  const neutral=await categories('hillshade-neutral.pbf');assert.deepEqual(new Set(neutral),new Set([6,5,4]));
  for(const symbol of neutral){const f={properties:{_symbol:symbol}};assert.equal(filter.value.evaluate({zoom:13},f),false);assert.equal(opacity.value.evaluate({zoom:13},f),0);}
  const mountain=await categories('hillshade-mountain.pbf');
  for(const [symbol,original]of [[0,.509804],[1,.376471],[2,.313725],[3,.180392]]){
    assert.ok(mountain.includes(symbol));const f={properties:{_symbol:symbol}};
    assert.equal(filter.value.evaluate({zoom:13},f),true);assert.equal(opacity.value.evaluate({zoom:13},f),.4*original);
  }
});

test('baked Default and standalone vector recipes invalidate old tinted render keys and retain shared filters',()=>{
  const base={version:8,sources:{},layers:[{id:'land',type:'background',paint:{'background-color':'#f2eadb'}}]};
  const provider={id:'qld',type:'vector',cacheId:'fixture'},config=loadConfig({});
  const raster=defaultHillshade(base,{id:'readable',rasterLayers:'all'},provider),legacyRaster=structuredClone(raster);
  assert.match(raster.sources['qtopo-default-global-hillshade'].tiles[0],/light-v3/);
  legacyRaster.sources['qtopo-default-global-hillshade'].tiles[0]=legacyRaster.sources['qtopo-default-global-hillshade'].tiles[0].replace('light-v3','light-v2');
  assert.notEqual(styleRevision(raster,config,provider),styleRevision(legacyRaster,config,provider));
  const vector=defaultHillshade(base,{id:'default-vector-hillshade',rasterLayers:'all'},provider),layer=vector.layers.at(-1),legacyVector=structuredClone(vector);
  assert.deepEqual(layer.filter,shared.layers[0].filter,'native and browser vector overlays exclude the same backdrop polygons');
  delete legacyVector.layers.at(-1).filter;
  assert.notEqual(styleRevision(vector,config,provider),styleRevision(legacyVector,config,provider));
  const legacyOverlay=structuredClone(shared);delete legacyOverlay.layers[0].filter;
  assert.notEqual(styleRevision(shared,config,provider),styleRevision(legacyOverlay,config,provider));
});
