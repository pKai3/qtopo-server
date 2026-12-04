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

test('a faint v20 band remains Strava-guided while zero-heat segments stay off-trail',async()=>{
  const {createTerrainRouter}=await modulePromise;
  for(const alpha of [0,1,12]) {
    const s=scene(x=>Math.abs(x)<2?alpha:0);
    const result=createTerrainRouter(s.grid,s.buffer,options(s,{smoothing:true})).route({start:s.coordinate(40,10),end:s.coordinate(40,70)});
    assert.equal(result.status,'ok',result.message);
    assert.ok(result.travelSegments.every(segment=>segment.mode===(alpha?'heatmap':'bushbash')));
    assert.equal(result.assumptions.heatmap.traceThreshold,0);
    if(alpha)assert.ok(result.metrics.heatmapLength/result.metrics.length<.1,'band intensity remains faint');
  }
});

test('area integration is optional and averages width rather than treating a narrow hot line as a full band',async()=>{
  const narrow=scene(x=>Math.abs(x)<1?255:0),broad=scene(x=>Math.abs(x)<6?255:0);
  const centre=await score(narrow,{heatmapAreaIntegration:false}),band=await score(narrow),wide=await score(broad);
  for(const r of [centre,band,wide])assert.equal(r.status,'ok');
  assert.ok(band.metrics.heatmapLength<centre.metrics.heatmapLength*.75,'a narrow hot stroke occupies only part of the band');
  assert.ok(wide.metrics.heatmapLength>band.metrics.heatmapLength*1.5,'a broad stroke at equal brightness has greater area evidence');
  assert.ok(band.metrics.cost>wide.metrics.cost&&band.metrics.cost>centre.metrics.cost);
});

test('v19 area integration averages the selected Original or Processed field',async()=>{
  // A 1.5 m Gaussian scale leaves cold margin inside the 10 m band even
  // after the legacy processor boosts the core and adds its thin shoulder.
  const s=scene(x=>Math.round(80*Math.exp(-(x*x)/2.25)));s.heat.source='global';
  const source={heatmapSource:'global'},original=await score(s,{...source,heatmapProcessing:'original'}),processed=await score(s,{...source,heatmapProcessing:'processed'});
  const pointOriginal=await score(s,{...source,heatmapProcessing:'original',heatmapAreaIntegration:false}),pointProcessed=await score(s,{...source,heatmapProcessing:'processed',heatmapAreaIntegration:false});
  for(const result of [original,processed,pointOriginal,pointProcessed])assert.equal(result.status,'ok');
  assert.ok(processed.metrics.heatmapLength>original.metrics.heatmapLength*1.5,'selected processing must affect the integrated evidence');
  assert.ok(processed.metrics.cost<original.metrics.cost);
  assert.ok(original.metrics.heatmapLength<pointOriginal.metrics.heatmapLength*.9,'Original still averages the band');
  assert.ok(processed.metrics.heatmapLength<pointProcessed.metrics.heatmapLength*.9,'Processed still averages the band');
});

test('v20 area integration normalizes both input settings to Original and disabled heat contributes nothing',async()=>{
  const s=scene(x=>Math.round(80*Math.exp(-(x*x)/5)));
  const a=await score(s),b=await score(s,{heatmapProcessing:'processed'});
  assert.equal(a.status,'ok');assert.equal(b.status,'ok');
  assert.equal(a.assumptions.heatmap.processing,'original');assert.equal(b.assumptions.heatmap.processing,'original');
  assert.ok(Math.abs(a.metrics.cost-b.metrics.cost)<1e-7);
  assert.ok(Math.abs(a.metrics.heatmapLength-b.metrics.heatmapLength)<1e-7);
  const disabled=await score(s,{useHeatmap:false});
  assert.equal(disabled.metrics.heatmapLength,0);assert.ok(Math.abs(disabled.metrics.cost-disabled.metrics.length*3)<1e-6);
});

test('area sampling cannot borrow a nearby hot stripe to bypass raw route-slope limits',async()=>{
  const coldCentre=scene(x=>Math.abs(x-3)<1?255:0,(x,y)=>100+.8*y);
  const r=await score(coldCentre,{maxRouteSlopeDegrees:10});
  assert.equal(r.status,'ok');assert.equal(r.feasible,false);assert.ok(r.violations.some(v=>(typeof v==='string'?v:v.kind??v.type)==='route-slope'));
  assert.ok(r.metrics.heatmapLength>0,'nearby heat can discount travel without becoming raw passability evidence');
  const hotCentre=scene(x=>Math.abs(x)<1?255:0,(x,y)=>100+.8*y),allowed=await score(hotCentre,{maxRouteSlopeDegrees:10});
  assert.equal(allowed.feasible,true,'the unchanged raw centre pixel still supplies its existing strong-heat exception');
  assert.ok(allowed.metrics.heatmapLength/allowed.metrics.length<.947,'the exception is not based on the weaker averaged heat');
});

test('area averages preserve reverse symmetry and directional ascent/descent costs',async()=>{
  const s=scene((x,y)=>Math.round((120+30*Math.sin(y/9))*Math.exp(-(x*x)/10)),(x,y)=>100+.2*y);
  const points=[s.coordinate(40,10),s.coordinate(40,70)],a=await score(s,{weights:{ascent:10,descent:4}},points),b=await score(s,{weights:{ascent:10,descent:4}},points.slice().reverse());
  assert.equal(a.feasible,true);assert.equal(b.feasible,true);
  assert.ok(Math.abs(a.metrics.heatmapLength-b.metrics.heatmapLength)<1e-6);
  assert.ok(Math.abs(a.metrics.breakdown.distance-b.metrics.breakdown.distance)<1e-6);
  assert.ok(Math.abs(a.metrics.breakdown.ascent/10-b.metrics.breakdown.descent/4)<1e-6);
});

test('area heat is integrated along the full edge without discounting a long unsupported gap',async()=>{
  const continuous=scene(x=>Math.abs(x)<2?180:0),gapped=scene((x,y)=>Math.abs(x)<2&&Math.abs(y)>12?180:0);
  const a=await score(continuous),b=await score(gapped);
  assert.ok(b.metrics.heatmapLength<a.metrics.heatmapLength*.75);
  assert.ok(b.metrics.cost>a.metrics.cost,'end-point heat cannot discount the intervening cold terrain');
});

test('area travel consistently discounts terrain and vegetation components on the same edge',async()=>{
  const s=scene(x=>Math.abs(x)<1?180:0,(x,y)=>100+.2*y+.025*(x-42)**2);
  const vegetation={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[s.coordinate(5,5),s.coordinate(75,5),s.coordinate(75,75),s.coordinate(5,75),s.coordinate(5,5)]]}}]};
  const settings={useVegetation:true,vegetation,weights:{ascent:10,descent:4,crossSlope:4,spur:8,gully:8,vegetation:3}};
  const band=await score(s,settings),plain=await score(s,{...settings,useHeatmap:false});
  assert.equal(band.feasible,true);assert.equal(plain.feasible,true);
  const strength=band.metrics.heatmapLength/band.metrics.length,factor=1-(1-base.weights.heatmapCost)*strength;
  for(const field of ['distance','ascent','crossSlope','spur','gully']){
    assert.ok(plain.metrics.breakdown[field]>0,`${field} fixture is meaningful`);
    assert.ok(Math.abs(band.metrics.breakdown[field]/plain.metrics.breakdown[field]-factor)<1e-5,`${field} must use the band strength rather than the centre pixel`);
  }
  assert.ok(Math.abs(band.metrics.breakdown.vegetation/plain.metrics.breakdown.vegetation-(1-strength))<1e-5);
});

test('area integration does not override water or missing DEM along the route centre',async()=>{
  const heat=x=>Math.abs(x)<8?255:0,nodata=scene(heat,(x,y)=>y===40?-9999:100);
  const absent=await score(nodata);
  assert.notEqual(absent.feasible,true);
  const s=scene(heat),water={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[s.coordinate(5,35),s.coordinate(75,35),s.coordinate(75,45),s.coordinate(5,45),s.coordinate(5,35)]]}}]};
  const blocked=await score(s,{useWater:true,water});
  assert.equal(blocked.feasible,false);assert.ok(blocked.violations.some(v=>(typeof v==='string'?v:v.kind??v.type)==='water'));
});
