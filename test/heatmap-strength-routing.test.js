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

const close=(a,b,tolerance=1e-6)=>assert.ok(Math.abs(a-b)<tolerance,`${a} != ${b}`);
const curves={'linear':x=>x,'sqrt':Math.sqrt,'fourth-root':x=>Math.sqrt(Math.sqrt(x))};

test('strength trials default off and validate imported settings without breaking old reviews',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const defaults=routingSettings();
  assert.equal(defaults.heatmapStrengthCurve,'linear');assert.equal(defaults.heatmapStrengthDrop,false);assert.equal(defaults.weights.heatmapDrop,200);
  const old={...defaults,weights:{...defaults.weights}};delete old.weights.heatmapDrop;delete old.heatmapStrengthCurve;delete old.heatmapStrengthDrop;
  assert.deepEqual(routingSettings(old),defaults);
  for(const bad of [{heatmapStrengthCurve:'cube'},{heatmapStrengthDrop:1},{weights:{...defaults.weights,heatmapDrop:-1}}])assert.throws(()=>routingSettings({...defaults,...bad}));
});

test('sqrt and fourth-root modify terrain and vegetation preference after averaging, preserving measured evidence',async()=>{
  const s=scene(x=>Math.abs(x)<1?128:0);
  const vegetation={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[s.coordinate(5,5),s.coordinate(75,5),s.coordinate(75,75),s.coordinate(5,75),s.coordinate(5,5)]]}}]};
  const plain=await score(s,{useVegetation:true,vegetation,weights:{vegetation:3}});
  const mean=plain.metrics.heatmapLength/plain.metrics.length;
  for(const [name,curve] of Object.entries(curves)) {
    const r=await score(s,{heatmapStrengthCurve:name,useVegetation:true,vegetation,weights:{vegetation:3}});
    assert.equal(r.feasible,true);close(r.metrics.heatmapLength,plain.metrics.heatmapLength);
    close(r.metrics.breakdown.distance/(r.metrics.length*3),1-.95*curve(mean));
    close(r.metrics.breakdown.vegetation/(r.metrics.length*3),1-curve(mean));
    assert.equal(r.assumptions.heatmap.strengthCurve,name);
    if(name!=='linear')assert.ok(Math.abs(curve(mean)-mean/(128/255)*curve(128/255))>.03,'curve follows averaging, not the pixels inside the band');
  }
});

test('curves also apply to the selected point field and leave zero/full heat and classification intact',async()=>{
  for(const alpha of [0,64,255]) {
    const s=scene(()=>alpha);
    for(const [name,curve] of Object.entries(curves)) {
      const r=await score(s,{heatmapStrengthCurve:name,heatmapAreaIntegration:false});
      close(r.metrics.cost/r.metrics.length,3*(1-.95*curve(alpha/255)));
      close(r.metrics.heatmapLength/r.metrics.length,alpha/255);
    }
  }
  const {createTerrainRouter}=await modulePromise,s=scene(x=>Math.abs(x)<2?12:0);
  const results=Object.keys(curves).map(heatmapStrengthCurve=>createTerrainRouter(s.grid,s.buffer,options(s,{heatmapStrengthCurve})).route({start:s.coordinate(40,10),end:s.coordinate(40,70)}));
  for(const r of results){assert.equal(r.status,'ok');assert.ok(r.travelSegments.every(segment=>segment.mode==='heatmap'));}
});

test('curves cannot turn weak or neighboring evidence into a raw slope exception',async()=>{
  for(const pattern of [()=>128,x=>Math.abs(x-3)<1?255:0]) {
    const s=scene(pattern,(x,y)=>100+.8*y);
    for(const name of Object.keys(curves)) {
      const r=await score(s,{heatmapStrengthCurve:name,maxRouteSlopeDegrees:10});
      assert.equal(r.feasible,false);assert.ok(r.violations.some(v=>(typeof v==='string'?v:v.kind??v.type)==='route-slope'));
    }
  }
});

test('drop trial charges transformed decreases, not rises or constant heat, with correct reverse breakdown',async()=>{
  const s=scene((x,y)=>y<0?204:51),points=[s.coordinate(40,10),s.coordinate(40,70)];
  for(const [name,curve] of Object.entries(curves)) {
    const settings={heatmapStrengthCurve:name,heatmapStrengthDrop:true,weights:{heatmapDrop:200}};
    const a=await score(s,settings,points),b=await score(s,settings,points.toReversed());
    close(a.metrics.breakdown.heatmapDrop,200*Math.max(0,curve(.8)-curve(.2)-.1));
    close(b.metrics.breakdown.heatmapDrop,0);close(a.metrics.cost-b.metrics.cost,a.metrics.breakdown.heatmapDrop);
    const constant=await score(scene(()=>51),settings);close(constant.metrics.breakdown.heatmapDrop,0);
  }
});

test('native sampling catches intervening drops and is invariant under arbitrary straight subdivisions',async()=>{
  const s=scene((x,y)=>Math.abs(y)<6?15:180),points=[s.coordinate(40,10),s.coordinate(40,70)];
  const segmented=[points[0],s.coordinate(40,30.23),s.coordinate(40,39.79),s.coordinate(40,50.18),points[1]];
  for(const heatmapAreaIntegration of [false,true])for(const heatmapStrengthCurve of ['linear','fourth-root']) {
    const settings={heatmapStrengthDrop:true,heatmapStrengthCurve,heatmapAreaIntegration};
    const whole=await score(s,settings,points),split=await score(s,settings,segmented),reverse=await score(s,settings,segmented.toReversed());
    assert.ok(whole.metrics.breakdown.heatmapDrop>50,'equal endpoint heat cannot hide the cold gap');
    close(whole.metrics.breakdown.heatmapDrop,split.metrics.breakdown.heatmapDrop);
    close(whole.metrics.breakdown.heatmapDrop,reverse.metrics.breakdown.heatmapDrop);
  }
});

test('disabled and zero-weight drop trials preserve default geometry and scoring exactly',async()=>{
  const {createTerrainRouter}=await modulePromise,s=scene((x,y)=>Math.abs(x)<3?Math.round(80+60*Math.cos(y/9)):0);
  const request={start:s.coordinate(40,10),end:s.coordinate(40,70)};
  const normal=createTerrainRouter(s.grid,s.buffer,options(s)).route(request);
  for(const settings of [{heatmapStrengthCurve:'linear',heatmapStrengthDrop:false},{heatmapStrengthDrop:true,weights:{heatmapDrop:0}}]) {
    const r=createTerrainRouter(s.grid,s.buffer,options(s,settings)).route(request);
    assert.deepEqual(r.points,normal.points);assert.deepEqual(r.metrics,normal.metrics);
  }
  const disabled=await score(s,{useHeatmap:false,heatmapStrengthCurve:'fourth-root',heatmapStrengthDrop:true});
  close(disabled.metrics.breakdown.heatmapDrop,0);close(disabled.metrics.cost,disabled.metrics.length*3);
});

test('routed and smoothed geometry re-scores with identical strength-drop costs in either direction',async()=>{
  const {createTerrainRouter}=await modulePromise;
  const s=scene((x,y)=>Math.abs(x)<8?(y<0?200:60):0);
  for(const reverse of [false,true])for(const smoothing of [false,true]) {
    const router=createTerrainRouter(s.grid,s.buffer,options(s,{smoothing,heatmapStrengthCurve:'sqrt',heatmapStrengthDrop:true,latticeSpacingMetres:4}));
    const anchors=[s.coordinate(40,10),s.coordinate(40,70)];if(reverse)anchors.reverse();
    const r=router.route({start:anchors[0],end:anchors[1]});assert.equal(r.status,'ok',r.message);
    const checked=router.scorePolyline({points:r.points});assert.equal(checked.feasible,true);
    close(r.metrics.breakdown.heatmapDrop,checked.metrics.breakdown.heatmapDrop);
    const withoutTrial=createTerrainRouter(s.grid,s.buffer,options(s,{smoothing,heatmapStrengthCurve:'sqrt',heatmapStrengthDrop:false,latticeSpacingMetres:4})).scorePolyline({points:r.points});
    close(checked.metrics.cost-withoutTrial.metrics.cost,r.metrics.breakdown.heatmapDrop);
    assert.equal(r.metrics.breakdown.heatmapDrop>1e-6,!reverse);
  }
});

test('strength curves discount all terrain components consistently without altering water costs',async()=>{
  const s=scene(()=>64,(x,y)=>100+.2*y+.025*(x-42)**2);
  const patch={weights:{ascent:10,descent:4,crossSlope:4,spur:8,gully:8,water:50}};
  const water={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[s.coordinate(5,5),s.coordinate(75,5),s.coordinate(75,75),s.coordinate(5,75),s.coordinate(5,5)]]}}]};
  const plain=await score(s,{...patch,water,useHeatmap:false});
  for(const [name,curve] of Object.entries(curves)) {
    const r=await score(s,{...patch,water,heatmapStrengthCurve:name});
    for(const key of ['distance','ascent','crossSlope','spur','gully']) {
      assert.ok(plain.metrics.breakdown[key]>0,`${key} is meaningful`);
      close(r.metrics.breakdown[key]/plain.metrics.breakdown[key],1-.95*curve(64/255));
    }
    close(r.metrics.breakdown.water,plain.metrics.breakdown.water);
  }
});

test('fixed native profile variation is additive for oblique collinear subdivisions and reversal',async()=>{
  const {heatmapStrengthVariation}=await import('../tools/route-review/heatmap-strength.mjs');
  const from=[421.17,711.41],to=[452.77,688.21],middle=from.map((v,i)=>v+(to[i]-v)*.371);
  const options={spacing:.7,origin:[400,600],sample:(x,y)=>.5+.3*Math.sin(x*.7+y*.4)};
  const whole=heatmapStrengthVariation(from,to,options),a=heatmapStrengthVariation(from,middle,options),b=heatmapStrengthVariation(middle,to,options),reverse=heatmapStrengthVariation(to,from,options);
  close(whole.forward,a.forward+b.forward);close(whole.reverse,a.reverse+b.reverse);close(whole.forward,reverse.reverse);close(whole.reverse,reverse.forward);
});

test('reverse edge-cost reuse matches a fresh directed search with both ascent and strength drops',async()=>{
  const {createTerrainRouter}=await modulePromise,s=scene((x,y)=>y<0?200:60,(x,y)=>x<37||x>43?-9999:100+.1*y);
  const settings=options(s,{heatmapStrengthDrop:true,heatmapStrengthCurve:'fourth-root',weights:{ascent:10,descent:4}});
  const reused=createTerrainRouter(s.grid,s.buffer,settings),a=s.coordinate(40,10),b=s.coordinate(40,70);
  for(const [start,end] of [[a,b],[b,a],[a,b]]) {
    const warm=reused.route({start,end}),fresh=createTerrainRouter(s.grid,s.buffer,settings).route({start,end});
    assert.equal(warm.status,'ok',warm.message);assert.deepEqual(warm.points,fresh.points);assert.deepEqual(warm.metrics,fresh.metrics);
  }
});

test('mapped trail edges retain their own terrain multiplier without a strength-drop penalty',async()=>{
  const s=scene((x,y)=>y<0?200:60),points=[s.coordinate(40,10),s.coordinate(40,70)];
  const trails={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:points}}]};
  const r=await score(s,{useTrails:true,trails,heatmapStrengthDrop:true,heatmapStrengthCurve:'sqrt',weights:{trailCost:.5}},points);
  assert.equal(r.feasible,true);close(r.metrics.trailLength,r.metrics.length);close(r.metrics.breakdown.heatmapDrop,0);close(r.metrics.breakdown.distance,r.metrics.length*1.5);
});

test('ten-point allowance covers a whole fall, including plateaus and arbitrarily short edges',async()=>{
  const {heatmapStrengthVariation}=await import('../tools/route-review/heatmap-strength.mjs');
  for(const amplitude of [.05,.1,.3,.8])for(const stepped of [false,true]) {
    const sample=x=>x<0?0:x>100?0:.9-amplitude*Math.min(1,Math.max(0,(stepped?Math.floor(x/5)*5:x)-10)/50);
    const options={sample,spacing:.5},from=[10,0],to=[60,0];
    const whole=heatmapStrengthVariation(from,to,options),expected=Math.max(0,amplitude-.1);
    close(whole.forward,expected);close(whole.reverse,0);
    let split=0;
    for(let x=10;x<60;x+=.125)split+=heatmapStrengthVariation([x,0],[x+.125,0],options).forward;
    close(split,expected);
    close(heatmapStrengthVariation(to,from,options).reverse,expected);
  }
});

test('small repeated dips are free but distinct larger falls each pay their excess',async()=>{
  const {heatmapStrengthVariation}=await import('../tools/route-review/heatmap-strength.mjs');
  for(const amplitude of [.09,.3]) {
    const sample=x=>.8-amplitude*(1-Math.cos(x*Math.PI/10))/2;
    const r=heatmapStrengthVariation([0,0],[40,0],{sample,spacing:.5});
    close(r.forward,2*Math.max(0,amplitude-.1));close(r.reverse,r.forward);
  }
});

