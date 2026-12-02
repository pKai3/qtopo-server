const {test}=require('node:test');
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {decodeTrails}=require('../lib/routing-trails');
test('real CBMT trails reach routing without roads, labels or inferred connections',async()=>{
  const fs=require('node:fs/promises'),path=require('node:path');
  for(const [area,z,x,y,expected]of [
    ['garibaldi-z13',13,1296,2780,['Trail/Long/(13-24)']],
    ['banff-z14',14,2932,5471,['Trail/Bridge/(14-24)','Trail/Long/(13-24)','Trail/Short/(14-24)']],
  ]) {
    const bytes=await fs.readFile(path.join(__dirname,`fixtures/canada-${area}.pbf`));
    const trails=await decodeTrails(bytes,'canada',{z,x,y});
    assert.deepEqual([...new Set(trails.features.map(f=>f.properties.sourceLayer))].sort(),expected);
    assert.ok(trails.features.length>0);
    for(const feature of trails.features) {
      assert.ok(['LineString','MultiLineString'].includes(feature.geometry.type));
      assert.ok(feature.geometry.coordinates.flat(Infinity).every(Number.isFinite));
      assert.match(feature.properties.sourceLayer,/^Trail\//);
    }
  }
});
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
test('heatmap sampler uses linear alpha travel strength and preserves separate departure, slope and centre thresholds',async()=>{
  const {heatStrength,heatCenterStrength,heatmapSampler,HEATMAP_TRACE_THRESHOLD,HEATMAP_STRONG_THRESHOLD}=await import('../tools/route-review/heatmap.mjs');
  assert.equal(heatStrength(0),0);assert.equal(heatStrength(255),1);
  for(let alpha=0;alpha<=255;alpha++){
    assert.equal(heatStrength(alpha),alpha/255,'faint pixels retain their linear travel weight');
    assert.equal(heatCenterStrength(alpha),(alpha/255)**3,'centre estimation keeps its sharper independent contrast');
    assert.equal(heatStrength(alpha)>=HEATMAP_TRACE_THRESHOLD,(alpha/255)**3>=.1,'unchanged raw departure boundary');
    assert.equal(heatStrength(alpha)>=HEATMAP_STRONG_THRESHOLD,(alpha/255)**3>=.85,'unchanged raw slope exception');
  }
  const heat={z:15,minX:0,minY:0,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512).fill(128)},sampler=heatmapSampler(heat),world=2*Math.PI*6378137,pixel=world/(2**15*512);
  assert.equal(sampler(-world/2+pixel/2,world/2-pixel/2),heatStrength(128));assert.equal(sampler(0,0),0);
  assert.throws(()=>heatmapSampler({...heat,minX:2**15}),/Invalid routing heatmap/);
});

function heatScene(pattern){
  const heat={z:15,minX:30200,minY:19000,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512)};
  for(let y=0;y<512;y++)for(let x=0;x<512;x++)heat.data[y*512+x]=pattern(x,y);
  const world=2*Math.PI*6378137,pixel=world/(2**15*512);
  const point=(x,y=256)=>[(heat.minX*512+x+.5)*pixel-world/2,world/2-(heat.minY*512+y+.5)*pixel];
  return {heat,point};
}
test('width-aware linear mass equates a broad faint trace with a narrow concentrated trace while weakening its halo',async()=>{
  const {heatmapTraceSamplers,HEATMAP_REFERENCE_WIDTH_PIXELS}=await import('../tools/route-review/heatmap.mjs');
  assert.equal(HEATMAP_REFERENCE_WIDTH_PIXELS,4);
  const narrow=heatScene(x=>x>=254&&x<258?204:0),wide=heatScene(x=>x>=248&&x<264?51:0);
  const a=heatmapTraceSamplers(narrow.heat),b=heatmapTraceSamplers(wide.heat);
  assert.equal(a.raw(...narrow.point(256)),.8);assert.equal(b.raw(...wide.point(256)),.2);
  assert.equal(a.travel(...narrow.point(256)),.8);assert.equal(b.travel(...wide.point(256)),.8,'equal 3.2 opacity-pixel mass gives equal core utility');
  assert.ok(b.travel(...wide.point(252))>.2&&b.travel(...wide.point(252))<.8,'broad faint shoulder is boosted less than its core');
  assert.equal(b.travel(...wide.point(247)),0,'width cannot invent heat outside the trace');
  assert.ok(b.center(...wide.point(252))>b.center(...wide.point(256)),'broad faint traces retain centre preference');
  const cached=b.travel(...wide.point(252));
  b.center(...wide.point(260));assert.equal(b.travel(...wide.point(252)),cached,'centre and travel share stable cached scores');
});
test('uniform heat and shallow variation do not invent a transverse ridge or receive a width boost',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  for(const pattern of [()=>51,(x,y)=>51+((x+y)%3===0?1:0)]){
    const s=heatScene(pattern),sample=heatmapTraceSamplers(s.heat);
    for(const [x,y]of [[256,256],[100,200],[300,300],[0,0],[1,1],[5,5],[506,506],[511,511],[256,5]]){
      assert.equal(sample.travel(...s.point(x,y)),sample.raw(...s.point(x,y)));
      assert.equal(sample.center(...s.point(x,y)),0);
    }
  }
});
test('nearby switchback arms keep separate transverse mass and centres',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const first=x=>x>=248&&x<252,second=x=>x>=260&&x<264;
  const one=heatScene(x=>first(x)?204:0),two=heatScene(x=>first(x)||second(x)?204:0);
  const a=heatmapTraceSamplers(one.heat),b=heatmapTraceSamplers(two.heat);
  for(const x of [248,249,250,251]){
    assert.equal(b.travel(...two.point(x)),a.travel(...one.point(x)),'the neighbouring arm adds no opacity mass');
    assert.equal(b.center(...two.point(x)),a.center(...one.point(x)),'the centre is not averaged between arms');
  }
  assert.equal(b.travel(...two.point(256)),0,'the gap stays unheated');
  assert.equal(b.travel(...two.point(262)),b.travel(...two.point(250)));
});
