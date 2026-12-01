const {test}=require('node:test');
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {decodeTrails}=require('../lib/routing-trails');
test('routing extracts only mapped walking trails from the normal QLD and NSW vector classes',async()=>{
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  for(const [name,symbol]of [['Paths',0],['QPWS Trails',0],['Sports Tracks',0],['RoadAgg_M',8],['RoadSegment Bridge',8],['RoadSegment Tunnel',1]])writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);layer.writeStringField(3,'_symbol');layer.writeMessage(4,(_,v)=>v.writeVarintField(4,symbol));
    layer.writeMessage(2,(_,f)=>{f.writePackedVarint(2,[0,0]);f.writeVarintField(3,2);f.writePackedVarint(4,[9,20,40,10,4,6]);});
  });
  const tile=Buffer.from(writer.finish()),coords={z:16,x:60512,y:38112};
  const qld=await decodeTrails(gzipSync(tile),'qld',coords),nsw=await decodeTrails(tile,'nsw',coords);
  assert.deepEqual(qld.features.map(f=>f.properties.sourceLayer),['Paths','QPWS Trails']);
  assert.deepEqual(nsw.features.map(f=>f.properties.sourceLayer),['RoadAgg_M','RoadSegment Bridge']);
  for(const f of [...qld.features,...nsw.features]){assert.equal(f.geometry.type,'LineString');assert.equal(f.geometry.coordinates.length,2);assert.ok(f.geometry.coordinates.flat().every(Number.isFinite));}
});
test('heatmap sampler preserves alpha strength and rejects invalid data extents',async()=>{
  const {heatStrength,heatmapSampler}=await import('../tools/route-review/heatmap.mjs');
  assert.equal(heatStrength(0),0);assert.equal(heatStrength(255),1);assert.ok(heatStrength(128)<.13);
  const heat={z:15,minX:0,minY:0,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512).fill(128)},sampler=heatmapSampler(heat),world=2*Math.PI*6378137,pixel=world/(2**15*512);
  assert.equal(sampler(-world/2+pixel/2,world/2-pixel/2),heatStrength(128));assert.equal(sampler(0,0),0);
  assert.throws(()=>heatmapSampler({...heat,minX:2**15}),/Invalid routing heatmap/);
});
