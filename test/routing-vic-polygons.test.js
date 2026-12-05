const test=require('node:test');
const assert=require('node:assert/strict');
const {decodeTrails,planMappedLineTiles}=require('../lib/routing-trails');
const {decodeStreams}=require('../lib/routing-streams');
const {mappedPolygonSource,decodeMappedPolygons,planMappedPolygonTiles}=require('../lib/routing-polygons');
const {tileBounds}=require('../scripts/canada-water-tiles');

const tile={z:14,x:14723,y:10015},bounds=tileBounds(tile),vic={id:'vic',tileMap:'test'};
const square=[9,0,0,26,6000,0,0,6000,5999,0,15];
const line=[9,0,0,10,162,162];
const writeGeom=(f,w)=>{w.writeVarintField(2,f[0]);w.writeVarintField(4,f[1]);};
async function fixture(layers){
  const {PbfWriter}=await import('pbf');
  const writeLayer=({name,entries},pbf)=>{
    pbf.writeStringField(1,name);
    for(const [symbol,type] of entries)pbf.writeMessage(2,(_,w)=>{
      w.writePackedVarint(2,[0,symbol]);w.writeVarintField(3,type);w.writePackedVarint(4,type===3?square:line);
    });
    pbf.writeStringField(3,'_symbol');
    for(let symbol=0;symbol<=10;symbol++)pbf.writeMessage(4,writeGeom,[5,symbol]);
    pbf.writeVarintField(5,4096);pbf.writeVarintField(15,2);
  };
  const w=new PbfWriter();
  for(const [name,entries] of Object.entries(layers))w.writeMessage(3,writeLayer,{name,entries});
  return w.finish();
}

test('Vicmap transport excludes label, ferry and rail layers and separates trail from roads/vehicle tracks',async()=>{
  const raw=await fixture({'TR_ROAD':[[8,2],[7,2],[1,2]],Bridges:[[8,2],[5,2]],'TR_ROAD_Tunnels':[[8,2]],
    'Local Roads':[[0,2],[3,2]],Ferry:[[8,2]],'TR_ROAD/label':[[8,2]],Railway:[[8,2]]});
  assert.deepEqual((await decodeTrails(raw,'vic',tile)).features.map(f=>f.properties.sourceLayer),['TR_ROAD','Bridges','TR_ROAD_Tunnels']);
  assert.deepEqual((await decodeTrails(raw,'vic',tile,{includeRoads:true})).features.filter(f=>f.properties.kind==='road').map(f=>f.properties.sourceLayer),['TR_ROAD','TR_ROAD','Bridges','Local Roads']);
});

test('Vicmap uses two detailed stream centreline layers but no generalized duplicate or water area',async()=>{
  const raw=await fixture({'HY_WATERCOURSE (large)':[[0,2]],'HY_WATERCOURSE (no labels)':[[0,2]],
    'HY_WATERCOURSE (large)/label':[[0,2]],'VMLITE_HY_WATERCOURSE':[[0,2]],'HY_WATER_AREA_POLYGON (large)':[[0,3]]});
  assert.deepEqual((await decodeStreams(raw,'vic',tile)).features.map(f=>f.properties.sourceLayer),['HY_WATERCOURSE (large)','HY_WATERCOURSE (no labels)']);
});

test('Vicmap permanent water decodes only true polygon classes and rejects missing coverage',async()=>{
  const raw=await fixture({'HY_WATER_AREA_POLYGON small':[[0,3],[1,3],[0,2]],'Waterbody - Pondage':[[0,3]],
    'HY_WATER_AREA_POLYGON (large)':[[1,3]],Park:[[0,3]]});
  const {features}=await decodeMappedPolygons(raw,'vic',tile,bounds);
  assert.deepEqual(features.map(f=>f.properties.sourceLayer),['HY_WATER_AREA_POLYGON small']);
  assert.equal(features[0].geometry.type,'MultiPolygon');
  assert.equal(mappedPolygonSource('vic','glaciers'),null);
  await assert.rejects(decodeMappedPolygons(Buffer.alloc(0),'vic',tile,bounds),/source tile is unavailable/);
  const inside=[bounds[0]+.005,bounds[1]+.005,bounds[2]-.005,bounds[3]-.005];
  assert.deepEqual((await planMappedPolygonTiles(inside,vic,()=>13)).tiles,[{z:13,x:7361,y:5007}]);
  await assert.rejects(planMappedPolygonTiles(inside,vic,()=>10),/incomplete/);
  await assert.rejects(planMappedLineTiles(inside,vic,()=>12),/Detailed Vicmap/);
});

test('World routing decodes lake water separately from glacier ice and wetlands',async()=>{
  const raw=await fixture({'Water area':[[2,3],[3,3],[6,3],[7,3]],Park:[[7,3]]});
  assert.equal((await decodeMappedPolygons(raw,'world',tile,bounds)).features.length,1);
  assert.equal((await decodeMappedPolygons(raw,'world',tile,bounds,'glaciers')).features.length,1);
});
