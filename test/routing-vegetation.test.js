const {test}=require('node:test');
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {planVegetationTiles,decodeVegetation,selectedVegetation,vegetationBounds,LAYERS}=require('../lib/routing-vegetation');
const {resolveIndex}=require('../lib/tile-index');
const {tileBounds}=require('../scripts/canada-water-tiles');

async function fixture(layers) {
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  for(const {name,symbol=0,rings=[],type=3}of layers)writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);layer.writeStringField(3,'_symbol');
    layer.writeMessage(4,(_,value)=>value.writeVarintField(4,symbol));
    let x=0,y=0;const geometry=[],zig=n=>n<0?-2*n-1:2*n;
    for(const ring of rings){const points=ring.slice(0,-1);geometry.push(9,zig(points[0][0]-x),zig(points[0][1]-y));[x,y]=points[0];geometry.push((points.length-1)*8+2);
      for(const p of points.slice(1)){geometry.push(zig(p[0]-x),zig(p[1]-y));[x,y]=p;}geometry.push(15);}
    layer.writeMessage(2,(_,feature)=>{feature.writePackedVarint(2,[0,0]);feature.writeVarintField(3,type);feature.writePackedVarint(4,geometry);});
  });
  return Buffer.from(writer.finish());
}
const outer=[[-64,-64],[4160,-64],[4160,4160],[-64,4160],[-64,-64]],hole=[[1024,1024],[1024,3072],[3072,3072],[3072,1024],[1024,1024]];

test('vegetation selects actual cover classes, never administrative forest or park boundaries',()=>{
  for(const provider of Object.keys(LAYERS))for(const name of LAYERS[provider])assert.equal(selectedVegetation(provider,name,{_symbol:2}),true);
  for(const name of ['StateForest','NationalPark','Land Features/Glacier/(11-24)'])for(const p of Object.keys(LAYERS))assert.equal(selectedVegetation(p,name,{_symbol:2}),false);
  assert.equal(selectedVegetation('nsw','DLSArea',{_symbol:2}),false);
  assert.equal(selectedVegetation('qld','Mangrove'),false);
});

test('Ape Lake vegetation covers every detailed source cell using 39 native downloads',async()=>{
  const f=require('./fixtures/canada-ape-trail-index.json');
  const plan=await planVegetationTiles(f.bounds.join(','),{id:'canada',tileMap:true},(_p,t)=>resolveIndex(f.index,t));
  assert.equal(plan.tiles.length,39);assert.equal(plan.candidates,1170);assert.deepEqual(plan.bounds,f.bounds);
  assert.deepEqual([...new Set(plan.tiles.map(t=>t.z))].sort(),[13,14]);
  await assert.rejects(()=>planVegetationTiles(f.bounds,{id:'canada',tileMap:true},()=>null),/incomplete/);
  await assert.rejects(()=>planVegetationTiles(f.bounds,{id:'world'},()=>16),/unavailable/);
  for(const b of [null,[0,0,0,1],'0,,1,1',[0,-90,1,1]])assert.throws(()=>vegetationBounds(b),/Invalid/);
});

test('Mt Barney vegetation uses the 20 Queensland zoom-14 tiles and the browser accepts the complete plan',async()=>{
  const {fetchVegetation}=await import('../tools/route-review/vegetation.mjs');
  const bounds=[152.6473623930753,-28.30347941035842,152.73789344132206,-28.232602340671495];
  const plan=await planVegetationTiles(bounds,{id:'qld'},()=>assert.fail('Queensland uses direct z14 tiles'));
  assert.equal(plan.tiles.length,20);assert.equal(plan.candidates,20);
  assert.ok(plan.tiles.every(tile=>tile.z===14),'use the Queensland routing ceiling');
  const selected=plan.tiles.find(tile=>tile.x===15141&&tile.y===9534);
  const polygons=await decodeVegetation(await fixture([{name:'Vegetation',rings:[outer,hole]}]),'qld',selected,bounds);
  const seen=new Set();
  const value=await fetchVegetation(bounds,'qld',{fetchImpl:async url=>{
    if(url.includes('/plan?'))return Response.json(plan);
    seen.add(url);return Response.json(url.includes('/14/15141/9534.json')?polygons:{type:'FeatureCollection',features:[]});
  }});
  assert.equal(seen.size,20);assert.equal(value.features.length,1);assert.equal(value.features[0].geometry.coordinates[0].length,2);
  assert.equal(value.provenance.complete,true);assert.equal(value.provenance.tileCount,20);
  await assert.rejects(()=>planVegetationTiles([152,-29,154,-27],{id:'qld'},()=>16),/too large/);
  await assert.rejects(()=>fetchVegetation(bounds,'qld',{fetchImpl:async()=>new Response('',{status:413})}),/too large.*Reduce the terrain area/);
  await assert.rejects(()=>fetchVegetation(bounds,'qld',{fetchImpl:async()=>Response.json({...plan,tiles:Array.from({length:1025},(_,x)=>({z:16,x,y:0}))})}),/Invalid.*plan/);
});

test('vegetation clips tile buffers and study bounds while retaining holes and rejecting missing coverage',async()=>{
  const tile={z:14,x:2932,y:5471},bounds=tileBounds(tile),[w,s,e,n]=bounds;
  const data=await fixture([{name:LAYERS.canada[0],rings:[outer,hole]},{name:'Administrative/Park',rings:[outer]}]);
  const collection=await decodeVegetation(gzipSync(data),'canada',tile,bounds);
  assert.equal(collection.features.length,1);
  assert.equal(collection.features[0].geometry.coordinates[0].length,2,'the inner clearing is retained');
  for(const [lon,lat]of collection.features[0].geometry.coordinates.flat(2))assert.ok(lon>=w&&lon<=e&&lat>=s&&lat<=n,'no buffered geometry escapes the tile');
  const crop=[w,(s+n)/2,(w+e)/2,n],cropped=await decodeVegetation(data,'canada',tile,crop);
  for(const [lon,lat]of cropped.features[0].geometry.coordinates.flat(2))assert.ok(lon<=crop[2]&&lat>=crop[1]);
  assert.equal((await decodeVegetation(await fixture([{name:'Administrative/Park',rings:[outer]}]),'canada',tile,bounds)).features.length,0,'a decoded tile without vegetation is valid');
  await assert.rejects(()=>decodeVegetation(Buffer.alloc(0),'canada',tile,bounds),/no usable coverage/);
  await assert.rejects(async()=>decodeVegetation(await fixture([{name:LAYERS.canada[0],rings:[outer],type:2}]),'canada',tile,bounds),/polygons/);
  const mangroves=await fixture([{name:'DLSArea',symbol:2,rings:[outer]},{name:'Mangrove',rings:[outer]}]);
  assert.equal((await decodeVegetation(mangroves,'qld',tile,bounds)).features.length,0);
  await assert.rejects(()=>decodeVegetation(mangroves,'nsw',tile,bounds),{status:404});
  await assert.rejects(()=>planVegetationTiles(bounds,{id:'nsw'},()=>assert.fail('NSW has no supported mapped vegetation source')), /unavailable/);
});

test('browser requires every vegetation tile, accepts known empty coverage and rejects partial or mismatched inputs',async()=>{
  const {fetchVegetation}=await import('../tools/route-review/vegetation.mjs'),bounds=[0,0,.01,.01];
  const plan={recipe:'mapped-vegetation-v2',provider:'canada',bounds,tiles:[{z:16,x:32768,y:32767},{z:16,x:32769,y:32767}],sourceLayers:LAYERS.canada};
  const seen=[],progress=[],fetchImpl=async url=>{seen.push(url);return Response.json(url.includes('/plan?')?plan:{type:'FeatureCollection',features:[]});};
  const result=await fetchVegetation(bounds,'canada',{fetchImpl,onProgress:(done,total)=>progress.push([done,total])});
  assert.equal(seen.length,3);assert.equal(result.provenance.complete,true);assert.equal(result.provenance.tileCount,2);assert.equal(result.features.length,0);assert.deepEqual(progress.at(-1),[2,2]);
  await assert.rejects(()=>fetchVegetation(bounds,'canada',{fetchImpl:async url=>url.includes('/plan?')?Response.json(plan):new Response('',{status:502})}),/incomplete/);
  await assert.rejects(()=>fetchVegetation(bounds,'canada',{fetchImpl:async()=>Response.json({...plan,bounds:[1,1,2,2]})}),/Invalid.*plan/);
  await assert.rejects(()=>fetchVegetation(bounds,'canada',{fetchImpl:async()=>Response.json({...plan,tiles:[plan.tiles[0],plan.tiles[0]]})}),/Invalid.*plan/);
});
