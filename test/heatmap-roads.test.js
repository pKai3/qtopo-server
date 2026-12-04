const {test}=require('node:test');
const assert=require('node:assert/strict');
const modulePromise=import('../tools/route-review/routing.mjs');
const R=6378137,EARTH=6371008.8,WORLD=2*Math.PI*R,HEAT_PIXEL=WORLD/(32768*512);
function scene(pattern,elevation=()=>100,latitude=50.114){
  const minX=5193,minY=Math.floor((1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*32768);
  const centreX=(minX*512+256.5)*HEAT_PIXEL-WORLD/2,centreY=WORLD/2-(minY*512+256.5)*HEAT_PIXEL;
  const scale=EARTH/R/Math.cosh(centreY/R),native=1/scale;
  const grid={width:81,height:81,transform:[centreX-40.5*native,native,0,centreY+40.5*native,0,-native],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const data=new Float32Array(81*81);for(let y=0;y<81;y++)for(let x=0;x<81;x++)data[y*81+x]=elevation(x,y);
  const heat={z:15,minX,minY,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512),source:'global-v20'};
  for(let y=0;y<512;y++)for(let x=0;x<512;x++)heat.data[y*512+x]=pattern((x-256)*HEAT_PIXEL*scale,(y-256)*HEAT_PIXEL*scale);
  const coordinate=(x,y)=>{const px=grid.transform[0]+(x+.5)*native,py=grid.transform[3]-(y+.5)*native;return [px/R*180/Math.PI,Math.atan(Math.sinh(py/R))*180/Math.PI];};
  return {grid,buffer:data.buffer,heat,coordinate};
}
const base={useTrails:false,useHeatmap:true,heatmapSource:'global-v20',heatmapProcessing:'original',heatmapAreaIntegration:true,heatmapIntegrationWidthMetres:10,smoothing:false,maxSlopeDegrees:80,maxRouteSlopeDegrees:60,
  weights:{distance:3,ascent:0,descent:0,crossSlope:0,spur:0,gully:0,steepGrade:0,heatmapCost:.05,heatmapCenter:0,leaveHeatmap:0}};
const options=(s,patch={})=>({...base,heatmap:s.heat,...patch,weights:{...base.weights,...patch.weights}});
async function score(s,patch={},points=[s.coordinate(40,10),s.coordinate(40,70)]){
  const {createTerrainRouter}=await modulePromise;
  return createTerrainRouter(s.grid,s.buffer,options(s,patch)).scorePolyline({points});
}

const roads=(coordinates,kind='road')=>({type:'FeatureCollection',features:[{type:'Feature',properties:{kind},geometry:{type:'LineString',coordinates}}]});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
function heatScene({latitude=50.114,columns=1,pattern=()=>128}={}) {
  const minX=5193,minY=Math.floor((1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*32768),width=columns*512;
  const cx=(minX*512+width/2+.5)*HEAT_PIXEL-WORLD/2,cy=WORLD/2-(minY*512+256.5)*HEAT_PIXEL;
  const scale=EARTH/R/Math.cosh(cy/R),heat={z:15,minX,minY,columns,rows:1,tileSize:512,source:'global',data:new Uint8Array(width*512)};
  for(let y=0;y<512;y++)for(let x=0;x<width;x++)heat.data[y*width+x]=pattern((x-width/2)*HEAT_PIXEL*scale,(y-256)*HEAT_PIXEL*scale);
  const projected=(x,y)=>[cx+x/scale,cy+y/scale];
  const coordinate=(x,y)=>{const [px,py]=projected(x,y);return [px/R*180/Math.PI,Math.atan(Math.sinh(py/R))*180/Math.PI];};
  return {heat,projected,coordinate,scale};
}

test('road-exclusion settings preserve old reviews and reject invalid input',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs'),defaults=routingSettings();
  assert.equal(defaults.heatmapExcludeRoads,false);assert.equal(defaults.heatmapRoadBufferMetres,30);
  const old={...defaults};delete old.heatmapExcludeRoads;delete old.heatmapRoadBufferMetres;assert.deepEqual(routingSettings(old),defaults);
  for(const bad of [{heatmapExcludeRoads:1},{heatmapRoadBufferMetres:-1},{heatmapRoadBufferMetres:101},{heatmapRoadBufferMetres:NaN}])assert.throws(()=>routingSettings({...defaults,...bad}));
});

test('road buffers use ground metres at several latitudes and leave source heat untouched',async()=>{
  const {excludeHeatmapRoads,heatmapRoadExclusionBytes}=await import('../tools/route-review/heatmap-roads.mjs');
  const {heatmapSampler}=await import('../tools/route-review/heatmap.mjs');
  for(const latitude of [0,-28.3,50.1,70]) {
    const s=heatScene({latitude}),before=s.heat.data.slice();
    const masked=excludeHeatmapRoads(s.heat,roads([s.coordinate(0,-100),s.coordinate(0,100)]));
    assert.notEqual(masked.heat.data,s.heat.data);assert.deepEqual(s.heat.data,before);
    assert.equal(masked.heat.data.byteLength+masked.heat.excludedPixels.byteLength,heatmapRoadExclusionBytes(before.length));
    const at=heatmapSampler(masked.heat);
    for(const x of [-28,0,28])assert.equal(at(...s.projected(x,0)),0);
    for(const x of [-35,35])assert.equal(at(...s.projected(x,0)),128/255);
    assert.ok(masked.excludedPixels>0);assert.equal(masked.roadSegments,1);
  }
});

test('only road-tagged lines are excluded, with missing data rejected and valid empty collections accepted',async()=>{
  const {excludeHeatmapRoads}=await import('../tools/route-review/heatmap-roads.mjs'),s=heatScene();
  for(const collection of [roads([s.coordinate(0,-100),s.coordinate(0,100)],'trail'),{type:'FeatureCollection',features:[]}]) {
    const result=excludeHeatmapRoads(s.heat,collection);assert.equal(result.heat,s.heat);assert.equal(result.excludedPixels,0);
  }
  assert.throws(()=>excludeHeatmapRoads(s.heat,undefined),/road data has not loaded/);
  assert.throws(()=>excludeHeatmapRoads(s.heat,roads([[NaN,0],[0,0]])),/coordinates/);
  const bad=roads([s.coordinate(0,0),s.coordinate(0,1)]);bad.features[0].geometry.type='Polygon';assert.throws(()=>excludeHeatmapRoads(s.heat,bad),/must be a line/);
});

test('road segment endpoints use a round buffer and corridors remain continuous across heat tile seams',async()=>{
  const {excludeHeatmapRoads}=await import('../tools/route-review/heatmap-roads.mjs'),{heatmapSampler}=await import('../tools/route-review/heatmap.mjs');
  const s=heatScene({columns:2}),r=excludeHeatmapRoads(s.heat,roads([s.coordinate(0,-60),s.coordinate(0,60)])),at=heatmapSampler(r.heat);
  for(const x of [-15,15])for(const y of [-55,0,55])assert.equal(at(...s.projected(x,y)),0,'both sides of the tile seam are excluded');
  assert.equal(at(...s.projected(18,78)),0,'round endpoint cap');assert.equal(at(...s.projected(30,90)),128/255,'outside the end cap');
  const multi=roads([s.coordinate(-150,-100),s.coordinate(-150,100)]);multi.features[0].geometry={type:'MultiLineString',coordinates:[[s.coordinate(-150,-100),s.coordinate(-150,100)],[s.coordinate(0,-100),s.coordinate(0,100)]]};
  assert.equal(heatmapSampler(excludeHeatmapRoads(s.heat,multi).heat)(...s.projected(0,0)),0);
});

test('diagonal road rasterization matches conservative native-cell segment distances',async()=>{
  const {excludeHeatmapRoads}=await import('../tools/route-review/heatmap-roads.mjs'),{heatmapSampler}=await import('../tools/route-review/heatmap.mjs');
  const s=heatScene(),r=excludeHeatmapRoads(s.heat,roads([s.coordinate(-160,-80),s.coordinate(160,80)]),{bufferMetres:10}),at=heatmapSampler(r.heat);
  for(let along=-100;along<=100;along+=10) {
    const x=along,y=along/2;
    assert.equal(at(...s.projected(x,y)),0);
    assert.equal(at(...s.projected(x-20/Math.sqrt(5),y+40/Math.sqrt(5))),128/255);
  }
  assert.ok(r.excludedPixels<5000,'thin diagonal corridor does not mask its bounding rectangle');
});

test('corridor pruning matches a brute-force geometric mask for reversed, horizontal, vertical and clipped roads',async()=>{
  const {excludeHeatmapRoads}=await import('../tools/route-review/heatmap-roads.mjs');
  const s=heatScene(),centre=s.projected(0,0);
  for(const [a,b] of [[[140,70],[-140,-70]],[[-120,90],[120,-90]],[[0,-600],[0,600]],[[-600,0],[600,0]],[[300,-600],[300,600]],[[15,15],[15,15]]]) {
    const bufferMetres=17,result=excludeHeatmapRoads(s.heat,roads([s.coordinate(...a),s.coordinate(...b)]),{bufferMetres});
    const pa=s.projected(...a),pb=s.projected(...b),vx=pb[0]-pa[0],vy=pb[1]-pa[1],length2=vx*vx+vy*vy;
    for(let y=0;y<512;y++)for(let x=0;x<512;x++) {
      const px=centre[0]+(x-256)*HEAT_PIXEL,py=centre[1]-(y-256)*HEAT_PIXEL;
      const t=length2?Math.max(0,Math.min(1,((px-pa[0])*vx+(py-pa[1])*vy)/length2)):0;
      const groundScale=EARTH/R/Math.cosh(py/R),distance=Math.hypot(px-pa[0]-t*vx,py-pa[1]-t*vy);
      const expected=distance<=bufferMetres/groundScale+HEAT_PIXEL/Math.SQRT2+1e-7,index=y*512+x;
      const actual=!!(result.heat.excludedPixels?.[index>>>3]&(1<<(index&7)));
      assert.equal(actual,expected,`road ${a} to ${b}, native cell ${x},${y}`);
    }
  }
});

test('explicit road gaps cannot be repaired by legacy processing or contribute centre/following evidence',async()=>{
  const {excludeHeatmapRoads}=await import('../tools/route-review/heatmap-roads.mjs'),{heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const s=heatScene({pattern:x=>Math.round(180*Math.exp(-(x*x)/5))});
  const masked=excludeHeatmapRoads(s.heat,roads([s.coordinate(-100,0),s.coordinate(100,0)]),{bufferMetres:3});
  const artificiallyCold={...masked.heat};delete artificiallyCold.excludedPixels;
  const unmarked=heatmapTraceSamplers(artificiallyCold,{directions:true});
  assert.ok(unmarked.travel(...s.projected(0,0))>0,'fixture is a gap the legacy processor would otherwise reconnect');
  for(const processing of ['original','processed']) {
    const sample=heatmapTraceSamplers(masked.heat,{processing,directions:true});
    for(const y of [-2,0,2]) {
      const point=s.projected(0,y);
      assert.equal(sample.raw(...point),0);assert.equal(sample.travel(...point),0);assert.equal(sample.center(...point),0);assert.equal(sample.direction(...point),-1);assert.equal(sample.isTrace(...point),false);
    }
    assert.ok(sample.travel(...s.projected(0,30))>0,'useful heat outside the road corridor remains');
  }
});

test('band integration cannot borrow masked road heat from an outside route or outside heat at an excluded route centre',async()=>{
  const {excludeHeatmapRoads}=await import('../tools/route-review/heatmap-roads.mjs'),{heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs'),{createHeatmapBandSampler}=await import('../tools/route-review/heatmap-area.mjs');
  const s=heatScene({pattern:x=>Math.abs(x)<2?255:0}),road=roads([s.coordinate(0,-100),s.coordinate(0,100)]),masked=excludeHeatmapRoads(s.heat,road,{bufferMetres:2});
  const original=createHeatmapBandSampler(s.heat,{widthMetres:20}),processed=heatmapTraceSamplers(masked.heat,{processing:'processed'}),band=createHeatmapBandSampler(masked.heat,{widthMetres:20,strengthAt:processed.travel});
  assert.ok(original(...s.projected(7,0),0,1,s.scale)>0);assert.equal(band(...s.projected(7,0),0,1,s.scale),0);
  const outside=heatScene({pattern:x=>Math.abs(x-7)<2?255:0}),m=excludeHeatmapRoads(outside.heat,roads([outside.coordinate(0,-100),outside.coordinate(0,100)]),{bufferMetres:2});
  assert.equal(createHeatmapBandSampler(m.heat,{widthMetres:20})(...outside.projected(0,0),0,1,outside.scale),0);
});

test('routing exclusion removes travel, classification, centre and departures independently of mapped-trail routing',async()=>{
  const s=scene(x=>Math.abs(x)<5?255:0),trails=roads([s.coordinate(40,0),s.coordinate(40,80)]);
  const patch={trails,heatmapExcludeRoads:true,heatmapRoadBufferMetres:30,weights:{heatmapCenter:6,leaveHeatmap:400}};
  for(const source of ['global','global-v20'])for(const heatmapProcessing of ['original','processed']) {
    s.heat.source=source;
    const r=await score(s,{...patch,heatmapSource:source,heatmapProcessing});assert.equal(r.feasible,true);
    assert.equal(r.metrics.heatmapLength,0);near(r.metrics.cost,r.metrics.length*3);assert.equal(r.metrics.breakdown.heatmapCenter,0);assert.equal(r.metrics.heatmapDepartures,0);
    const {createTerrainRouter}=await modulePromise,router=createTerrainRouter(s.grid,s.buffer,options(s,{...patch,heatmapSource:source,heatmapProcessing}));
    const route=router.route({start:s.coordinate(40,10),end:s.coordinate(40,70)});assert.equal(route.status,'ok');assert.ok(route.travelSegments.every(segment=>segment.mode==='bushbash'));
  }
  const included=await score(s,{...patch,useTrails:true,includeRoads:true,weights:{trailCost:.5}});
  near(included.metrics.trailLength,included.metrics.length);near(included.metrics.cost,included.metrics.length*1.5);
});

test('masked hot roads cannot supply a slope exception and opt-out preserves existing behavior',async()=>{
  const s=scene(()=>255,(x,y)=>100+.8*y),trails=roads([s.coordinate(40,0),s.coordinate(40,80)]);
  const normal=await score(s,{maxRouteSlopeDegrees:10,trails}),explicitOff=await score(s,{maxRouteSlopeDegrees:10,trails,heatmapExcludeRoads:false});
  assert.equal(normal.feasible,true);assert.deepEqual(explicitOff.metrics,normal.metrics);
  const masked=await score(s,{maxRouteSlopeDegrees:10,trails,heatmapExcludeRoads:true});assert.equal(masked.feasible,false);
  assert.ok(masked.violations.some(v=>v.kind==='route-slope'));assert.equal(masked.metrics.heatmapLength,0);
  const {createTerrainRouter}=await modulePromise;
  assert.throws(()=>createTerrainRouter(s.grid,s.buffer,options(s,{heatmapExcludeRoads:true})),/road data has not loaded/);
});

