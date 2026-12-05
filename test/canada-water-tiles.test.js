const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {gzipSync}=require('node:zlib');
const {planTiles,checkedPlan,checkedCoverage,decodeTile,decodePlan,tileBounds,SOURCE_LAYERS,GLACIER_LAYERS}=require('../scripts/canada-water-tiles');
const INDEX_SHA='a'.repeat(64);
function leafIndex({z,x,y},leaf=1) {
  let child=leaf;
  for(let level=z-1;level>=0;level--){const node=[0,0,0,0],scale=2**(z-level-1);node[Math.floor(y/scale)%2*2+Math.floor(x/scale)%2]=child;child=node;}
  return child;
}
function insideBounds(tile) {const [w,s,e,n]=tileBounds(tile),dx=(e-w)*.1,dy=(n-s)*.1;return [w+dx,s+dy,e-dx,n-dy];}
function commands(rings) {
  let x=0,y=0;const result=[],integer=n=>n<0?-2*n-1:2*n;
  for(const ring of rings){const points=ring.slice(0,-1);result.push(9,integer(points[0][0]-x),integer(points[0][1]-y));[x,y]=points[0];result.push((points.length-1)*8+2);
    for(const point of points.slice(1)){result.push(integer(point[0]-x),integer(point[1]-y));[x,y]=point;}result.push(15);}
  return result;
}
async function fixture(layers) {
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  for(const {name,symbol=1,rings,type=3,encoded}of layers)writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);layer.writeStringField(3,'_symbol');
    layer.writeMessage(4,(_,value)=>value.writeVarintField(4,symbol));
    layer.writeMessage(2,(_,feature)=>{feature.writePackedVarint(2,[0,0]);feature.writeVarintField(3,type);feature.writePackedVarint(4,encoded||commands(rings));});
  });
  return Buffer.from(writer.finish());
}
const OUTER=[[-64,-64],[4160,-64],[4160,4160],[-64,4160],[-64,-64]];
const HOLE=[[1024,1024],[1024,3072],[3072,3072],[3072,1024],[1024,1024]];

test('fixed z16 plan deduplicates sparse parents and covers every requested cell',()=>{
  const tile={z:13,x:1296,y:2780},bounds=insideBounds(tile),plan=planTiles(bounds,leafIndex(tile),INDEX_SHA,16);
  assert.equal(plan.tiles.length,1);assert.equal(plan.tiles[0].id,'13/1296/2780');assert.ok(plan.requestedTiles.length>1);
  assert.ok(plan.requestedTiles.every(t=>t.z===16&&t.native===plan.tiles[0].id));assert.deepEqual(plan.tiles[0].clipBounds,bounds);
  assert.deepEqual(checkedPlan(plan),plan);
  const incomplete=structuredClone(plan);incomplete.requestedTiles.pop();assert.throws(()=>checkedPlan(incomplete),/Incomplete/);
  const foreign=structuredClone(plan);foreign.tiles[0].url='https://example.test/tile';assert.throws(()=>checkedPlan(foreign),/identity/);
  assert.throws(()=>planTiles(bounds,leafIndex(tile,0),INDEX_SHA,16),/unavailable/);
  assert.throws(()=>planTiles(bounds,leafIndex(tile,2),INDEX_SHA,16),/Unsupported/);
  assert.throws(()=>planTiles([-139,48,-110,60],1,INDEX_SHA,16),/16384 coverage cells/);
  assert.equal(planTiles(bounds,1,INDEX_SHA,16).tiles[0].z,0,'a sparse leaf zoom is not an assumed geometry resolution');
  let dense=1;for(let z=0;z<16;z++)dense=[dense,dense,dense,dense];
  assert.throws(()=>planTiles([-123.2,49.6,-123,49.8],dense,INDEX_SHA,16),/1024 source tiles/);
});

test('new Canadian acquisitions use exact z12 but retained z16 proofs remain valid',async t=>{
  const tile={z:12,x:648,y:1390},bounds=insideBounds(tile);
  const deeper={z:13,x:1296,y:2780},plan=planTiles(bounds,leafIndex(deeper),INDEX_SHA);
  assert.equal(plan.recipe,'cbmt-inland-z12-v1');
  assert.equal(plan.requestedZoom,12);
  assert.deepEqual(plan.requestedTiles,[{...tile,native:'12/648/1390'}]);
  assert.deepEqual(checkedPlan(plan),plan);
  const legacy=planTiles(bounds,leafIndex(tile),INDEX_SHA,16);
  assert.deepEqual(checkedPlan(legacy),legacy);
  assert.throws(()=>planTiles(bounds,leafIndex({z:11,x:324,y:695}),INDEX_SHA),/required resolution/);
  assert.throws(()=>planTiles(bounds,1,INDEX_SHA,13),/Unknown.*recipe/);
  for(const forged of [{...plan,recipe:legacy.recipe},{...legacy,requestedZoom:12},{...plan,requestedZoom:13}])
    assert.throws(()=>checkedPlan(forged),/Invalid.*plan/);
  const coarse=planTiles(bounds,1,INDEX_SHA,16);
  const forged={...plan,tiles:coarse.tiles,requestedTiles:plan.requestedTiles.map(cell=>({...cell,native:'0/0/0'}))};
  assert.throws(()=>checkedPlan(forged),/Invalid native/);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'canada-water-recipe-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,plan.tiles[0].file),await fixture([{name:GLACIER_LAYERS[0],rings:[OUTER]}]));
  assert.equal((await decodePlan(plan,root,{kind:'glaciers'})).proof.recipe,'cbmt-glaciers-z12-v1');
  assert.equal((await decodePlan(legacy,root,{kind:'glaciers'})).proof.recipe,'cbmt-glaciers-z16-v1');
});

test('large sparse areas retain detailed coverage above both old limits with bounded native downloads',()=>{
  // Synthetic 20 × 20 source-tile rectangle near the public Banff fixture.
  const nw=tileBounds({z:14,x:2932,y:5471}),se=tileBounds({z:14,x:2951,y:5490});
  const bounds=[nw[0]+1e-8,se[1]+1e-8,se[2]-1e-8,nw[3]-1e-8];
  let index=1;for(let z=0;z<14;z++)index=[index,index,index,index];
  const plan=planTiles(bounds,index,INDEX_SHA,16);
  assert.equal(plan.requestedTiles.length,6400);assert.equal(plan.tiles.length,400);
  assert.ok(plan.tiles.every(tile=>tile.z===14));assert.equal(checkedPlan(plan),plan);
  const proof={complete:true,plan,index:{bytes:100,sha256:INDEX_SHA},tiles:plan.tiles.map(tile=>({id:tile.id,complete:true,bytes:100,sha256:'b'.repeat(64),featureCount:0,vertexCount:0,sourceExtents:{}}))};
  assert.equal(checkedCoverage(proof,bounds),proof);
  proof.tiles.pop();assert.throws(()=>checkedCoverage(proof,bounds),/proof/,'expanded coverage still requires every tile');
});

test('selection matches the maintained basemap inland fill families at view zoom12 and legacy zoom16',()=>{
  const style=require('../styles/canada.style.json');
  for(const zoom of [12,16]) {
    const selected=[...new Set(style.layers.filter(l=>l.type==='fill'&&(l.minzoom??0)<=zoom&&(l.maxzoom??24)>zoom
      &&l.paint?.['fill-color']==='#BFE9FF'&&l['source-layer']?.startsWith('Waterbody')).map(l=>l['source-layer']))];
    assert.deepEqual(selected.sort(),[...SOURCE_LAYERS].sort());
    assert.ok(style.layers.some(l=>l.type==='fill'&&l['source-layer']===GLACIER_LAYERS[0]&&l.minzoom<=zoom));
  }
});

test('shared coverage proof requires exact complete tile identities, byte hashes and containing bounds',()=>{
  const native={z:13,x:1296,y:2780},bounds=insideBounds(native),plan=planTiles(bounds,leafIndex(native),INDEX_SHA,16);
  const proof={complete:true,plan,index:{bytes:100,sha256:INDEX_SHA},tiles:[{id:plan.tiles[0].id,complete:true,bytes:100,
    sha256:'b'.repeat(64),featureCount:0,vertexCount:0,sourceExtents:{}}]};
  assert.equal(checkedCoverage(proof,bounds),proof);
  for(const change of [p=>p.tiles.pop(),p=>p.tiles.push(p.tiles[0]),p=>p.tiles[0].complete=false,p=>p.tiles[0].sha256='bad',
    p=>p.index.sha256='c'.repeat(64),p=>p.tiles[0].id='14/0/0',p=>p.tiles[0].vertexCount=1,p=>p.tiles[0].sourceExtents.Other=4096]) {
    const bad=structuredClone(proof);change(bad);assert.throws(()=>checkedCoverage(bad,bounds));
  }
  assert.throws(()=>checkedCoverage(proof,[bounds[0]-.001,...bounds.slice(1)]),/does not cover/);
});

test('permanent water and holes survive decoding; intermittent and ocean backing do not become barriers',async()=>{
  const tile={z:14,x:2932,y:5471,id:'14/2932/5471',clipBounds:tileBounds({z:14,x:2932,y:5471})};
  const bytes=await fixture([{name:SOURCE_LAYERS[0],rings:[OUTER,HOLE]}, {name:'Background/Waterbody/Oceans/(1-7)',rings:[OUTER]},
    {name:'Waterbody/Large/Sparse/(7-10)',rings:[OUTER]}, {name:'Island/(7-10)',rings:[HOLE.slice().reverse()]},
    {name:'Woods/Island/(9-11)',rings:[HOLE.slice().reverse()]}]);
  const result=await decodeTile(gzipSync(bytes),tile);
  assert.equal(result.features.length,1);assert.equal(result.features[0].geometry.coordinates.length,2);
  assert.equal(result.features[0].properties.sourceLayer,SOURCE_LAYERS[0],'coarse display masks never override detailed routing water or island holes');
  assert.equal(result.proof.vertexCount,10);assert.deepEqual(result.features[0].properties.clipBounds,tile.clipBounds);
  const {createWaterBarrier}=await import('../tools/route-review/water.mjs'),barrier=createWaterBarrier({type:'FeatureCollection',features:result.features});
  const [w,s,e,n]=tileBounds(tile);assert.equal(barrier.pointBlocked([(w+e)/2,(s+n)/2]),false,'island remains land');
  assert.equal(barrier.pointBlocked([w+(e-w)*.1,s+(n-s)*.1]),true);
  const dry=await decodeTile(await fixture([{name:SOURCE_LAYERS[0],symbol:0,rings:[OUTER]},{name:'Background/Waterbody/Oceans/(1-7)',rings:[OUTER]}]),tile);
  assert.equal(dry.features.length,0,'decoded tile without selected water can be empty');
  assert.equal((await decodeTile(await fixture([{name:'Waterbody/USA/(4-24)',rings:[OUTER]}]),tile)).features.length,1,
    'the same basemap’s inland water remains present at the international border');
  await assert.rejects(decodeTile(Buffer.alloc(0),tile),/no decodable layers/);
  await assert.rejects(decodeTile(await fixture([{name:SOURCE_LAYERS[0],symbol:8,rings:[OUTER]}]),tile),/classification/);
  await assert.rejects(decodeTile(gzipSync(Buffer.alloc(32*1024**2+1)),tile),/larger than/,'compressed responses cannot expand past the bound');
  await assert.rejects(decodeTile(await fixture([{name:SOURCE_LAYERS[0],encoded:[9,0,0,2000001*8+2,0,0,15]}]),tile),/vertex limit/,
    'encoded command counts are bounded before allocating millions of coordinates');
});

test('real Garibaldi and Banff CBMT fixtures retain published water polygons and native coordinate extents',async()=>{
  for(const [area,z,x,y,count,extent]of [['garibaldi-z13',13,1296,2780,1,524288],['banff-z14',14,2932,5471,4,4096]]) {
    const tile={z,x,y,id:`${z}/${x}/${y}`,clipBounds:tileBounds({z,x,y})};
    const bytes=await fs.readFile(path.join(__dirname,`fixtures/canada-${area}.pbf`)),result=await decodeTile(bytes,tile);
    assert.equal(result.features.length,count);assert.equal(result.proof.sourceExtents[SOURCE_LAYERS[0]],extent);
    assert.ok(result.features.every(f=>f.geometry.type==='Polygon'&&f.properties.sourceLayer===SOURCE_LAYERS[0]));
    assert.equal(result.proof.bytes,bytes.length);assert.match(result.proof.sha256,/^[a-f0-9]{64}$/);
  }
});

test('glacier polygons remain separate from water and keep their native outlines',async()=>{
  const tile={z:13,x:1297,y:2780,id:'13/1297/2780',clipBounds:tileBounds({z:13,x:1297,y:2780})};
  const bytes=await fixture([{name:SOURCE_LAYERS[0],rings:[OUTER,HOLE]},{name:GLACIER_LAYERS[0],symbol:2,rings:[HOLE.slice().reverse()]}]);
  const water=await decodeTile(bytes,tile),ice=await decodeTile(bytes,tile,{kind:'glaciers'});
  assert.deepEqual(water.features.map(f=>f.properties.sourceLayer),SOURCE_LAYERS.slice(0,1));
  assert.deepEqual(ice.features.map(f=>f.properties.sourceLayer),GLACIER_LAYERS);
  assert.equal(water.proof.sha256,ice.proof.sha256,'both collections come from exactly the same bytes');
  const {createWaterBarrier}=await import('../tools/route-review/water.mjs');
  const [w,s,e,n]=tileBounds(tile),point=[(w+e)/2,(s+n)/2];
  assert.equal(createWaterBarrier({type:'FeatureCollection',features:water.features}).pointBlocked(point),false,'glacier inside island hole does not become water');
  const real=await decodeTile(await fs.readFile(path.join(__dirname,'fixtures/canada-garibaldi-islands-z13.pbf')),tile,{kind:'glaciers'});
  assert.equal(real.features.length,1);assert.equal(real.proof.vertexCount,58);
  assert.equal(real.proof.sourceExtents[GLACIER_LAYERS[0]],524288);
  const style=require('../styles/canada.style.json');
  assert.ok(style.layers.some(l=>l.type==='fill'&&l['source-layer']===GLACIER_LAYERS[0]&&l.minzoom<=16));
});

test('actual island rings and a decoded empty tile survive the Garibaldi and divide cases',async()=>{
  for(const [area,x,y,count,holes]of [['garibaldi-islands',1297,2780,6,1],['divide',1450,2725,2,1],['divide-dry',1449,2725,0,0]]) {
    const tile={z:13,x,y,id:`13/${x}/${y}`,clipBounds:tileBounds({z:13,x,y})};
    const result=await decodeTile(await fs.readFile(path.join(__dirname,`fixtures/canada-${area}-z13.pbf`)),tile);
    assert.equal(result.features.length,count);
    assert.equal(result.features.reduce((sum,f)=>sum+(f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates)
      .reduce((n,rings)=>n+rings.length-1,0),0),holes);
  }
});

test('decode requires every planned tile and preserves original buffers for per-tile GEOS clipping',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'canada-water-tiles-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const tile={z:13,x:1296,y:2780},plan=planTiles(insideBounds(tile),leafIndex(tile),INDEX_SHA,16);
  await assert.rejects(decodePlan(plan,root),/ENOENT/);
  await fs.writeFile(path.join(root,plan.tiles[0].file),await fixture([{name:SOURCE_LAYERS[0],rings:[OUTER]}]));
  const result=await decodePlan(plan,root),ring=result.collection.features[0].geometry.coordinates[0];
  assert.ok(Math.min(...ring.map(p=>p[0]))<plan.tiles[0].bounds[0],'original buffered rings are not repaired or simplified');
  assert.deepEqual(result.collection.features[0].properties.clipBounds,plan.bounds);
  assert.equal(result.proof.tiles.length,1);
});
