const {test}=require('node:test');
const assert=require('node:assert/strict');
const R=6378137,world=2*Math.PI*R,step=world/(32768*512);

test('centre preference has a five-ground-metre free zone at subpixel positions and different latitudes',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  for(const latitude of [0,-28,50])for(const source of ['global','global-v20'])for(const processing of ['original','processed']) {
    const {heat,point}=fixture(source);
    heat.minY=Math.floor((1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*32768);
    const origin=point(256,256),groundScale=6371008.8/R/Math.cosh(origin[1]/R);
    for(let y=0;y<512;y++)for(let x=0;x<512;x++)heat.data[y*512+x]=Math.round(255*Math.exp(-.5*((x-256)*step*groundScale/8)**2));
    const sampler=heatmapTraceSamplers(heat,{processing});
    for(const offset of [-4.9,-3.1,-.4,0,.4,3.1,4.9])assert.equal(sampler.center(origin[0]+offset/groundScale,origin[1]),0,`${latitude}/${source}/${processing}/${offset}`);
    for(const offset of [-7,7])assert.ok(sampler.center(origin[0]+offset/groundScale,origin[1])>.05,`excess offset is charged at ${offset} m`);
    assert.equal(sampler.raw(...origin),1);assert.equal(sampler.travel(...origin),1);
  }
});
function fixture(source='global') {
  const heat={z:15,minX:5193,minY:11096,columns:1,rows:1,tileSize:512,source,activity:'run',revision:'test',data:new Uint8Array(512*512)};
  for(let y=32;y<480;y++)for(let x=0;x<512;x++)heat.data[y*512+x]=y>=254&&y<=258?0:Math.round(72*Math.exp(-(((x-256)/3)**2)));
  const point=(x,y)=>[(heat.minX*512+x+.5)*step-world/2,world/2-(heat.minY*512+y+.5)*step];
  return {heat,point};
}
test('trace recognition accepts every nonzero v20 byte and v19 intensity from 10%, without changing strength',async()=>{
  const {heatmapTraceSamplers,isHeatmapTrace,heatmapTraceThreshold}=await import('../tools/route-review/heatmap.mjs');
  assert.equal(heatmapTraceThreshold('global'),.1);
  assert.equal(heatmapTraceThreshold('global-v20'),0);
  for(const source of ['global','global-v20'])for(const alpha of [0,1,25,26,118,255]) {
    const {heat,point}=fixture(source);heat.data.fill(0);
    for(let y=32;y<480;y++)heat.data[y*512+256]=alpha;
    const samples=heatmapTraceSamplers(heat,{processing:'original',directions:true}),p=point(256,200);
    const expected=source==='global-v20'?alpha>0:alpha>=26;
    assert.equal(samples.isTrace?.(...p)??false,expected,`${source} byte ${alpha}`);
    assert.equal(isHeatmapTrace(alpha/255,source),expected);
    assert.equal(samples.travel(...p),alpha/255);
    assert.equal(samples.raw(...p),alpha/255,'recognition cannot strengthen raw slope evidence');
  }
  assert.equal(isHeatmapTrace(1e-6,'global-v20'),true,'a fractional band contribution remains meaningful');
  assert.equal(isHeatmapTrace(0,'global-v20'),false,'zero is still empty');
});
test('Original routing keeps source intensity and gaps unchanged for both source formats',async()=>{
  const {heatmapTraceSamplers,heatmapSampler}=await import('../tools/route-review/heatmap.mjs');
  for(const source of ['global','global-v20']) {
    const {heat,point}=fixture(source),before=heat.data.slice(),raw=heatmapSampler(heat);
    const original=heatmapTraceSamplers(heat,{processing:'original',directions:true});
    for(let y=245;y<=265;y++)for(let x=250;x<=263;x++)for(const shift of [0,.25,.75]) {
      const p=point(x+shift,y+shift);
      assert.equal(original.travel(...p),raw(...p),'no inferred strength, shoulder or gap fill');
      assert.equal(original.raw(...p),raw(...p));
    }
    assert.deepEqual(heat.data,before);
  }
  assert.throws(()=>heatmapTraceSamplers(null,{processing:'typo'}),/processing/);
});
test('processing selection changes route scoring while raw slope evidence stays identical',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const {createTerrainRouter}=await import('../tools/route-review/routing.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {heat,point}=fixture(),original=heatmapTraceSamplers(heat,{processing:'original'}),processed=heatmapTraceSamplers(heat);
  assert.equal(original.travel(...point(256,256)),0);
  assert.ok(processed.travel(...point(256,256))>0);
  assert.equal(processed.raw(...point(256,256)),0);
  const [left,top]=point(223.5,191.5),grid={width:64,height:128,transform:[left,step,0,top,0,-step],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new Float32Array(64*128).fill(100).buffer;
  const ll=p=>[p[0]/R*180/Math.PI,Math.atan(Math.sinh(p[1]/R))*180/Math.PI];
  const points=[ll(point(256,220)),ll(point(256,290))];
  const settings=routingSettings();Object.assign(settings,{useTrails:false,useHeatmap:true,useWater:false,useIntermittentWater:false});
  Object.assign(settings.weights,{ascent:0,descent:0,crossSlope:0,gully:0,spur:0,steepGrade:0,leaveHeatmap:0,heatmapCenter:0});
  const scores=['original','processed'].map(heatmapProcessing=>createTerrainRouter(grid,buffer,{...settings,heatmapProcessing,heatmap:heat,scoringOnly:true}).scorePolyline({points}));
  for(const score of scores){assert.equal(score.status,'ok');assert.equal(score.feasible,true);}
  assert.equal(scores[0].metrics.length,scores[1].metrics.length);
  assert.ok(scores[0].metrics.cost>scores[1].metrics.cost);
  assert.ok(scores[0].metrics.heatmapLength<scores[1].metrics.heatmapLength);
});
test('v20 bypasses legacy processing even when a stale caller requests Processed',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const {heat,point}=fixture('global-v20');
  const stale=heatmapTraceSamplers(heat,{processing:'processed',directions:true});
  const original=heatmapTraceSamplers(heat,{processing:'original',directions:true});
  for(let y=245;y<=265;y++)for(let x=250;x<=263;x++) {
    const p=point(x,y);
    assert.equal(stale.travel(...p),original.raw(...p));
    assert.equal(stale.center(...p),original.center(...p));
  }
  assert.equal(stale.travel(...point(256,256)),0,'the legacy gap fill must not invent v20 evidence');
  const v19=heatmapTraceSamplers({...heat,source:'global'},{processing:'processed'});
  assert.ok(v19.travel(...point(256,256))>0,'v19 processing remains available');
});
test('processed display windows keep the source identity used by routing',async()=>{
  const {heatmapTileWindow}=await import('../tools/route-review/processed-heatmap.mjs');
  const {heat}=fixture('global-v20'),window=heatmapTileWindow(heat,heat.minX,heat.minY);
  assert.equal(window.source,'global-v20');assert.equal(window.activity,heat.activity);assert.equal(window.revision,heat.revision);
  assert.deepEqual(window.data,heat.data);
});
