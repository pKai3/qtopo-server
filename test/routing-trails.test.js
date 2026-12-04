const {test}=require('node:test');
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {decodeTrails,planTrailTiles}=require('../lib/routing-trails');
const {resolveIndex}=require('../lib/tile-index');
test('Ape Lake keeps every native trail tile while replacing 1170 duplicate cells with 39 downloads',async()=>{
  const fixture=require('./fixtures/canada-ape-trail-index.json');let lookups=0;
  const plan=await planTrailTiles(fixture.bounds,{tileMap:true},(_p,t)=>{lookups++;return resolveIndex(fixture.index,t);});
  assert.equal(plan.candidates,fixture.expectedCandidates);assert.equal(lookups,1170);
  assert.equal(plan.tiles.length,fixture.expectedNativeTiles);assert.deepEqual([...new Set(plan.tiles.map(t=>t.z))].sort(),[13,14]);
  const original=new Set();
  const rad=Math.PI/180,xy=([lon,lat])=>[(lon+180)/360*65536,(1-Math.asinh(Math.tan(lat*rad))/Math.PI)/2*65536];
  const[w,s,e,n]=fixture.bounds,[x0,y1]=xy([w,s]),[x1,y0]=xy([e,n]);
  for(let y=Math.floor(y0);y<=Math.floor(y1);y++)for(let x=Math.floor(x0);x<=Math.floor(x1);x++){
    const z=resolveIndex(fixture.index,{z:16,x,y});if(z!==null)original.add(`${z}/${Math.floor(x/2**(16-z))}/${Math.floor(y/2**(16-z))}`);
  }
  assert.deepEqual(new Set(plan.tiles.map(t=>`${t.z}/${t.x}/${t.y}`)),original,'identical native geometry to the previous z16 endpoint');
  await assert.rejects(()=>planTrailTiles(fixture.bounds,{},()=>16),/too large/,'a non-indexed source retains its 1,024 tile limit');
  await assert.rejects(()=>planTrailTiles(fixture.bounds,{tileMap:true},()=>16),/too large/,'a genuinely large native set remains bounded');
  const {trailTiles}=await import('../tools/route-review/trails.mjs');
  assert.throws(()=>trailTiles(fixture.bounds),/too large/,'explicit tile enumeration remains bounded');
  assert.equal(trailTiles(fixture.bounds,15).length,300,'heatmaps keep their explicit z15 grid');
});
test('trail planning preserves finer native areas and rejects malformed, excessive or aborted work',async()=>{
  const bounds=[0,-.005,.02,.005],seen=[];
  const plan=await planTrailTiles(bounds,{tileMap:true},(_p,t)=>{seen.push(t);return t.x%2?16:14;});
  assert.deepEqual([...new Set(plan.tiles.map(t=>t.z))].sort(),[14,16]);
  assert.equal(plan.tiles.filter(t=>t.z===16).length,seen.filter(t=>t.x%2).length,'fine trail data is never replaced by a coarser fallback');
  for(const bad of [[0,0,0,1],[1,0,0,1],[0,1,1,0],[0,-90,1,1],[0,0,181,1],[0,0,1,Infinity],['0',0,1,1],null])await assert.rejects(()=>planTrailTiles(bad,{tileMap:true},()=>16),/Invalid trail bounds/);
  let calls=0;await assert.rejects(()=>planTrailTiles([-20,-20,20,20],{tileMap:true},()=>{calls++;return 0;}),/too large/);assert.equal(calls,0);
  const controller=new AbortController();controller.abort();await assert.rejects(()=>planTrailTiles(bounds,{tileMap:true},()=>16,{signal:controller.signal}),{name:'AbortError'});
});
test('browser fetches planned native tiles once and preserves geometry and progress',async t=>{
  const {fetchTrails}=await import('../tools/route-review/trails.mjs');
  const fixture=require('./fixtures/canada-ape-trail-index.json'),plan=await planTrailTiles(fixture.bounds,{tileMap:true},(_p,t)=>resolveIndex(fixture.index,t));
  const calls=[],progress=[],feature={type:'Feature',properties:{sourceLayer:'Trail/Long/(13-24)'},geometry:{type:'LineString',coordinates:[[-126.3,52.2],[-126.29,52.21]]}};
  t.mock.method(global,'fetch',async url=>{calls.push(url);return Response.json(url.includes('/plan?')?plan:{type:'FeatureCollection',features:[feature]});});
  const result=await fetchTrails(fixture.bounds,'canada',{onProgress:(done,total)=>progress.push([done,total])});
  assert.equal(calls.length,40);assert.equal(new Set(calls).size,40);assert.deepEqual(progress.at(-1),[39,39]);assert.deepEqual(result.features,[feature]);
  assert.ok(calls.slice(1).every(url=>/\/canada\/1[34]\//.test(url)));
});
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
  const {heatStrength,heatCenterStrength,heatmapSampler,HEATMAP_TRACE_THRESHOLD,HEATMAP_CENTER_THRESHOLD,HEATMAP_STRONG_THRESHOLD}=await import('../tools/route-review/heatmap.mjs');
  assert.equal(heatStrength(0),0);assert.equal(heatStrength(255),1);
  for(let alpha=0;alpha<=255;alpha++){
    assert.equal(heatStrength(alpha),alpha/255,'faint pixels retain their linear travel weight');
    assert.equal(heatCenterStrength(alpha),(alpha/255)**3,'centre estimation keeps its sharper independent contrast');
    assert.equal(heatStrength(alpha)>=HEATMAP_TRACE_THRESHOLD,alpha>=26,'v19 recognition begins at 10% linear intensity');
    assert.equal(heatStrength(alpha)>=HEATMAP_CENTER_THRESHOLD,(alpha/255)**3>=.1,'centre preference retains its independent boundary');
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

test('optional roads include detailed road lines and retain trails while excluding waterways, rail and ferries',async()=>{
  const {PbfWriter}=await import('pbf'),writer=new PbfWriter();
  const definitions=[['Paths',0],['Roads (High Detail)',0],['Road Bridge/Overpass',0],['Roads (Low Detail)',0],['Sports Tracks',0],['RoadAgg_M',8],['RoadAgg_M',7],['RoadSegment Bridge',5],['RoadSegment Tunnel',1],['RoadAgg_M',99],['RoadSegment UnderConstruction',0],['Trail/Long/(13-24)',0],['Road/Large/(10-15)',4],['Road/Large/(15-24)',5],['Road/Tunnel/(12-15)',4],['Road/Tunnel/Large/(15-24)',5],['Road Ferry/(6-24)',0],['Atlas Winter Roads (9-24)',0],['Rail/Track/(13-24)',0],['Stream',0]];
  const grouped=Map.groupBy(definitions,d=>d[0]);
  for(const [name,features]of grouped)writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,4096);layer.writeStringField(3,'_symbol');
    for(const [,symbol]of features)layer.writeMessage(4,(_,v)=>v.writeVarintField(4,symbol));
    features.forEach((_,i)=>layer.writeMessage(2,(_,f)=>{f.writePackedVarint(2,[0,i]);f.writeVarintField(3,2);f.writePackedVarint(4,[9,20,40,10,4,6]);}));
  });
  const bytes=Buffer.from(writer.finish()),coords={z:16,x:32768,y:32768};
  for(const [provider,expected]of [['qld',['Roads (High Detail)','Road Bridge/Overpass']],['nsw',['RoadAgg_M','RoadSegment Bridge','RoadSegment Tunnel']],['canada',['Road/Large/(10-15)','Road/Large/(15-24)','Road/Tunnel/(12-15)','Road/Tunnel/Large/(15-24)']]]){
    const trails=await decodeTrails(bytes,provider,coords),both=await decodeTrails(bytes,provider,coords,{includeRoads:true});
    assert.deepEqual(both.features.filter(f=>f.properties.kind==='road').map(f=>f.properties.sourceLayer),expected);
    assert.deepEqual(both.features.filter(f=>f.properties.kind!=='road'),trails.features,'existing trail-only data is unchanged');
  }
});

test('roads use a distinct request URL so cached trail-only data cannot mask them',async t=>{
  const {fetchTrails}=await import('../tools/route-review/trails.mjs'),urls=[];
  t.mock.method(global,'fetch',async url=>{urls.push(url);return Response.json(url.includes('/plan?')?{tiles:[{z:16,x:32768,y:32768}]}:{type:'FeatureCollection',features:[]});});
  await fetchTrails([0,-.01,.01,0],'canada');await fetchTrails([0,-.01,.01,0],'canada',{includeRoads:true});
  assert.equal(urls[1],'/api/routing/trails/canada/16/32768/32768.json');assert.equal(urls[3],urls[1]+'?roads=1');
});

test('road exclusion preserves coincident road/trail identities and reports road-load failures',async()=>{
  const {fetchTrails}=await import('../tools/route-review/trails.mjs');
  const geometry={type:'LineString',coordinates:[[0,0],[.01,0]]};
  const trail={type:'Feature',properties:{},geometry},road={...trail,properties:{kind:'road'}};
  const fetchImpl=async url=>Response.json(url.includes('/plan?')?{tiles:[{z:16,x:32768,y:32768}]}:{type:'FeatureCollection',features:[trail,road,road]});
  const result=await fetchTrails([0,-.01,.01,0],'canada',{includeRoads:true,roadExclusion:true,fetchImpl});
  assert.deepEqual(result.features,[trail,road]);
  await assert.rejects(()=>fetchTrails([0,-.01,.01,0],'canada',{includeRoads:true,roadExclusion:true,fetchImpl:async()=>new Response('',{status:503})}),/Mapped roads could not load.*Strava road exclusion/);
});

test('road coverage surrounds every loaded heat tile even outside the study boundary',async()=>{
  const {heatmapRoadBounds,trailTiles}=await import('../tools/route-review/trails.mjs');
  for(const bounds of [[152.70,-28.30,152.71,-28.29],[-122.94,50.11,-122.93,50.12],[179.99,84.99,180,85]]) {
    const covered=heatmapRoadBounds(bounds),n=2**15,rad=Math.PI/180;
    for(const {x,y}of trailTiles(bounds,15)) {
      const west=x/n*360-180,east=(x+1)/n*360-180;
      const north=Math.atan(Math.sinh(Math.PI*(1-2*y/n)))/rad,south=Math.atan(Math.sinh(Math.PI*(1-2*(y+1)/n)))/rad;
      assert.ok(covered[0]<=west&&covered[2]>=Math.min(180,east));
      assert.ok(covered[1]<south&&covered[3]>north);
    }
    assert.ok(covered[0]>=-180&&covered[2]<=180&&covered[1]>-85.05112878&&covered[3]<85.05112878);
  }
});
