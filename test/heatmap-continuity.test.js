const {test}=require('node:test');
const assert=require('node:assert/strict');
const world=2*Math.PI*6378137,step=world/(32768*512);
const gaussian=value=>Math.exp(-(value**2));
function scene(pattern,{columns=1,minX=30282,minY=19068}={}) {
  const width=columns*512,heat={z:15,minX,minY,columns,rows:1,tileSize:512,data:new Uint8Array(width*512)};
  for(let y=0;y<512;y++)for(let x=0;x<width;x++)heat.data[y*width+x]=pattern(x,y);
  return {heat,point:(x,y)=>[(minX*512+x+.5)*step-world/2,world/2-(minY*512+y+.5)*step]};
}
test('short aligned gaps and dips retain faint linear signal while raw slope input stays untouched',async()=>{
  const {heatmapTraceSamplers,HEATMAP_MAX_GAP_PIXELS}=await import('../tools/route-review/heatmap.mjs');
  assert.equal(HEATMAP_MAX_GAP_PIXELS,16);
  for(const amplitude of [12,48,156])for(const dip of [0,2]) {
    const {heat,point}=scene((x,y)=>Math.round((y>=254&&y<=258?dip:amplitude)*gaussian((x-256)/2))),before=heat.data.slice();
    const sample=heatmapTraceSamplers(heat,{directions:true});
    for(let y=254;y<=258;y++) {
      assert.ok(sample.travel(...point(256,y))>=amplitude/255,`faint ${amplitude} dip ${dip} gap ${y}`);
      assert.equal(sample.raw(...point(256,y)),dip/255,'only measured alpha permits a strong-heat slope exception');
      assert.equal(sample.direction(...point(256,y)),0,'joined vertical trace keeps horizontal normal');
    }
    assert.deepEqual(heat.data,before);
  }
});
test('continuity follows a gentle bend without straightening a long break or extending a dead end',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const curve=y=>256+.0008*(y-256)**2;
  const curved=scene((x,y)=>y>=254&&y<=258?0:Math.round(36*gaussian((x-curve(y))/1.5)));
  const smooth=heatmapTraceSamplers(curved.heat);
  assert.ok(smooth.travel(...curved.point(256,256))>=36/255);
  const long=scene((x,y)=>y>=247&&y<=265?0:Math.round(36*gaussian((x-256)/2)));
  assert.equal(heatmapTraceSamplers(long.heat).travel(...long.point(256,256)),0,'no repeated inferred anchors grow a long bridge');
  const end=scene((x,y)=>y>253?0:Math.round(36*gaussian((x-256)/2)));
  assert.equal(heatmapTraceSamplers(end.heat).travel(...end.point(256,256)),0,'one supported end is insufficient');
});
test('nearby parallel arms, a hairpin interior and isolated speckles do not gain connecting bridges',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const parallel=scene(x=>(x===253||x===259)?96:0),p=heatmapTraceSamplers(parallel.heat);
  for(let x=255;x<=257;x++)for(let y=240;y<=272;y+=2)assert.equal(p.travel(...parallel.point(x,y)),0,`parallel arms gap ${x},${y}`);
  const hairpin=scene((x,y)=>((y>=250&&(x===253||x===259))||(y===250&&x>=253&&x<=259))?96:0),h=heatmapTraceSamplers(hairpin.heat);
  assert.equal(h.travel(...hairpin.point(256,257)),0,'a hairpin does not acquire crossbars');
  const speckles=scene((x,y)=>(y===256&&(x===253||x===259))?156:0);
  assert.equal(heatmapTraceSamplers(speckles.heat).travel(...speckles.point(256,256)),0,'two isolated dots are not a trace');
  const blobs=scene((x,y)=>y>=254&&y<=258?0:Math.round(96*Math.max(Math.exp(-((x-256)**2+(y-251)**2)/9),Math.exp(-((x-256)**2+(y-261)**2)/9))));
  assert.equal(heatmapTraceSamplers(blobs.heat).travel(...blobs.point(256,256)),0,'round patches have no supported trace tangent');
});
test('rotated parallel arms keep a cold separator even when diagonal raster shoulders would overlap',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  for(let heading=0;heading<16;heading++)for(const separation of [4,6,8,10]) {
    const angle=heading*Math.PI/16,vx=Math.cos(angle),vy=Math.sin(angle);
    const {heat,point}=scene((x,y)=>{
      const cross=-(x-256)*vy+(y-256)*vx;
      return Math.abs(cross-separation/2)<.5||Math.abs(cross+separation/2)<.5?156:0;
    }),sample=heatmapTraceSamplers(heat);
    for(let d=-50;d<=50;d++) {
      const middle=point(Math.round(256+d*vx),Math.round(256+d*vy));
      assert.equal(sample.raw(...middle),0);
      assert.equal(sample.travel(...middle),0,`no crossbar at heading ${heading}, arm separation ${separation}, distance ${d}`);
    }
  }
});
test('rotated thin hairpins retain their unheated interior beyond the measured bend',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  for(const angle of [Math.PI/8,Math.PI*3/16,Math.PI*5/16])for(const separation of [4,10]) {
    const vx=Math.cos(angle),vy=Math.sin(angle),half=separation/2;
    const {heat,point}=scene((x,y)=>{
      const cross=-(x-256)*vy+(y-256)*vx,along=(x-256)*vx+(y-256)*vy;
      return (along>=-20?Math.abs(Math.abs(cross)-half)<.5:Math.abs(Math.hypot(along+20,cross)-half)<.5)?156:0;
    }),sample=heatmapTraceSamplers(heat);
    for(let d=-15;d<=30;d++)assert.equal(sample.travel(...point(Math.round(256+d*vx),Math.round(256+d*vy))),0,`hairpin interior at ${angle}, separation ${separation}, distance ${d}`);
  }
});
test('a one-pixel curved trace remains usable between routing samples with a cheaper measured centre',async()=>{
  const {heatmapTraceSamplers,HEATMAP_TRACE_THRESHOLD}=await import('../tools/route-review/heatmap.mjs');
  const curve=y=>Math.round(256+6*Math.sin(y/35)),{heat,point}=scene((x,y)=>x===curve(y)?156:0);
  const sample=heatmapTraceSamplers(heat,{directions:true});
  for(let y=80;y<430;y+=3)for(const side of [-1,1]) {
    const centre=point(curve(y),y),between=point(curve(y)+side,y);
    assert.equal(sample.raw(...between),0);
    assert.ok(sample.travel(...between)>=HEATMAP_TRACE_THRESHOLD,`thin bend shoulder at ${y},${side}`);
    assert.ok(sample.travel(...between)<sample.travel(...centre),'measured centre retains the stronger travel discount');
    assert.equal(sample.center(...between),0,'travel taper supplies thin-trace centre preference without making sampling uncertainty costlier than bush');
    assert.ok(sample.offset(...between)>sample.offset(...centre),'following uses the same inferred centre offset');
  }
});
test('discontinuous thin traces recover bounded gaps at intermediate angles without growing from inferred pixels',async()=>{
  const {heatmapTraceSamplers,HEATMAP_TRACE_THRESHOLD}=await import('../tools/route-review/heatmap.mjs');
  for(const slope of [0,.2,.4,.7,1]) {
    const halfGap=slope===1?4:5,low=256-halfGap,high=256+halfGap;
    const curve=y=>Math.round(256+(y-256)*slope),{heat,point}=scene((x,y)=>y>=low&&y<=high?0:x===curve(y)?156:0);
    const sample=heatmapTraceSamplers(heat,{directions:true});
    for(let y=low;y<=high;y++) {
      assert.equal(sample.raw(...point(curve(y),y)),0);
      assert.ok(sample.travel(...point(curve(y),y))>=HEATMAP_TRACE_THRESHOLD,`bounded gap slope ${slope}, y ${y}`);
    }
    const beyond=point(curve(256)+5,256),first=sample.travel(...beyond);
    for(let y=245;y<=267;y++)sample.travel(...point(curve(y),y));
    assert.equal(sample.travel(...beyond),first,'sampling recovered pixels never makes them new evidence');
    assert.equal(first,0,'a connector does not spread five pixels sideways');
  }
});
test('thin-trace shoulders do not extend dead ends or turn isolated noise into usable corridors',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const end=scene((x,y)=>x===256&&y<=253?156:0),s=heatmapTraceSamplers(end.heat);
  for(let y=254;y<=270;y++)assert.equal(s.travel(...end.point(256,y)),0,`no continuation beyond a measured end at ${y}`);
  const noise=scene((x,y)=>x%9===0&&y%11===0?156:0),n=heatmapTraceSamplers(noise.heat);
  for(let x=251;x<=260;x++)for(let y=251;y<=262;y++)if(!noise.heat.data[y*512+x])assert.equal(n.travel(...noise.point(x,y)),0,'isolated speckles do not get shoulders or bridges');
});
function terrain(heat,elevation=()=>100) {
  const R=6378137,x0=(heat.minX*512+224)*step-world/2,y0=world/2-(heat.minY*512+200)*step;
  const grid={width:128,height:256,transform:[x0,step/2,0,y0,0,-step/2],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new ArrayBuffer(grid.width*grid.height*4),view=new DataView(buffer);
  for(let y=0;y<grid.height;y++)for(let x=0;x<grid.width;x++)view.setFloat32((y*grid.width+x)*4,elevation(x,y),true);
  const coordinate=(x,y)=>[((heat.minX*512+x+.5)*step-world/2)/R*180/Math.PI,Math.atan(Math.sinh((world/2-(heat.minY*512+y+.5)*step)/R))*180/Math.PI];
  return {grid,buffer,coordinate};
}
test('the actual route graph keeps a wispy curved route and its short break classified as heat',async()=>{
  const {createTerrainRouter}=await import('../tools/route-review/routing.mjs');
  const curve=y=>Math.round(256+4*Math.sin((y-200)/25));
  const {heat}=scene((x,y)=>y>=252&&y<=260?0:x===curve(y)?156:0),t=terrain(heat);
  for(const smoothing of [false,true]) {
    const route=createTerrainRouter(t.grid,t.buffer,{heatmap:heat,useHeatmap:true,useTrails:false,smoothing}).route({start:t.coordinate(curve(210)+1,210),end:t.coordinate(curve(310)+1,310)});
    assert.equal(route.status,'ok');if(!smoothing)assert.ok(route.points.length>20);
    assert.deepEqual(route.travelSegments.map(s=>s.mode),['heatmap'],'native lattice samples and the supported break form one continuous heat route, including after smoothing');
    assert.equal(route.metrics.heatmapDepartures,0);
  }
});
test('sustained faint ridges accumulate evidence along the line, without brightening uniform haze or isolated speckles',async()=>{
  const {heatmapTraceSamplers,HEATMAP_TRACE_THRESHOLD}=await import('../tools/route-review/heatmap.mjs');
  for(const amplitude of [12,24,48]) {
    const curve=y=>Math.round(256+4*Math.sin((y-200)/25));
    const {heat,point}=scene((x,y)=>x===curve(y)?amplitude:0),s=heatmapTraceSamplers(heat);
    for(let y=100;y<400;y+=7)assert.ok(s.travel(...point(curve(y),y))>=HEATMAP_TRACE_THRESHOLD,`connected alpha ${amplitude}, row ${y}`);
    assert.equal(s.raw(...point(curve(256),256)),amplitude/255);
    const haze=scene(()=>amplitude),h=heatmapTraceSamplers(haze.heat);
    assert.equal(h.travel(...haze.point(256,256)),amplitude/255,'uniform heat gains no line evidence');
    const dot=scene((x,y)=>x===256&&y===256?amplitude:0),d=heatmapTraceSamplers(dot.heat);
    assert.equal(d.travel(...dot.point(256,256)),amplitude/255,'isolated pixel gains no line evidence');
  }
});
test('routing follows a faint curved strand continuously at the ordinary Strava multiplier',async()=>{
  const {createTerrainRouter}=await import('../tools/route-review/routing.mjs');
  const curve=y=>Math.round(256+4*Math.sin((y-200)/25));
  const {heat}=scene((x,y)=>x===curve(y)?12:0),t=terrain(heat);
  const route=createTerrainRouter(t.grid,t.buffer,{heatmap:heat,useHeatmap:true,useTrails:false,smoothing:true}).route({start:t.coordinate(curve(210),210),end:t.coordinate(curve(310),310)});
  assert.equal(route.status,'ok');
  assert.deepEqual(route.travelSegments.map(s=>s.mode),['heatmap']);
  assert.equal(route.metrics.heatmapDepartures,0);
});
test('even a recovered maximum-strength gap never grants the router a slope exception',async()=>{
  const {createTerrainRouter}=await import('../tools/route-review/routing.mjs');
  const {heat,point}=scene((x,y)=>y>=252&&y<=260?0:x===256?255:0),t=terrain(heat,(x,y)=>100+x*2);
  const {heatmapTraceSamplers,HEATMAP_STRONG_THRESHOLD}=await import('../tools/route-review/heatmap.mjs');
  const sample=heatmapTraceSamplers(heat);
  assert.ok(sample.travel(...point(256,256))>=HEATMAP_STRONG_THRESHOLD);assert.equal(sample.raw(...point(256,256)),0);
  const route=createTerrainRouter(t.grid,t.buffer,{heatmap:heat,useHeatmap:true,useTrails:false,maxSlopeDegrees:35,maxRouteSlopeDegrees:20}).route({start:t.coordinate(256,256),end:t.coordinate(256,280)});
  assert.equal(route.status,'ok');
  assert.equal(route.anchorEscapes[0].reason,'ground-slope','inferred heat cannot silently bypass a blocked anchor; it needs a marked exit');
  assert.ok(route.anchorEscapes[0].length>0);
});
test('directional continuity is not restricted to horizontal and vertical image axes',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  for(const angle of [0,Math.PI/8,Math.PI/4,Math.PI*3/8,Math.PI/2]) {
    const vx=Math.cos(angle),vy=Math.sin(angle);
    const {heat,point}=scene((x,y)=>Math.abs((x-256)*vx+(y-256)*vy)<=2.5?0:Math.round(48*gaussian((-(x-256)*vy+(y-256)*vx)/2)));
    assert.ok(heatmapTraceSamplers(heat).travel(...point(256,256))>=24/255,`trace angle ${angle}`);
  }
});
test('processed pixels include the same inferred gaps as routing across a tile seam',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const {processedHeatmapPixels,heatmapTileWindow}=await import('../tools/route-review/processed-heatmap.mjs');
  const {heat,point}=scene((x,y)=>x>=508&&x<=518?0:y===256?156:0,{columns:2});
  const sample=heatmapTraceSamplers(heat),pixels=processedHeatmapPixels(heatmapTileWindow(heat,heat.minX+1,heat.minY),heat.minX+1,heat.minY,'purple');
  for(let x=512;x<=518;x++)for(let y=255;y<=257;y++) {
    assert.equal(pixels[(y*512+x-512)*4+3],Math.round(sample.travel(...point(x,y))*255));
    assert.ok(pixels[(y*512+x-512)*4+3]>=119,'processed view retains the same usable thin connector and shoulder');
  }
});
test('routing fetch uses the faint-preserving canonical palette independently of display choices',async t=>{
  const {fetchHeatmap,HEATMAP_INPUT_COLOR,HEATMAP_URL}=await import('../tools/route-review/heatmap.mjs');
  assert.equal(HEATMAP_INPUT_COLOR,'purple');assert.match(HEATMAP_URL,/\/purple\//);
  const old={fetch:global.fetch,createImageBitmap:global.createImageBitmap,OffscreenCanvas:global.OffscreenCanvas},urls=[];
  t.after(()=>Object.assign(global,old));
  const rgba=new Uint8ClampedArray(512*512*4);rgba[3]=156;rgba[7]=172;
  global.fetch=async url=>{urls.push(url);return {ok:true,status:200,headers:new Headers(),blob:async()=>new Blob()};};
  global.createImageBitmap=async()=>({width:512,height:512,close(){}});
  global.OffscreenCanvas=class {getContext(){return {drawImage(){},getImageData(){return {data:rgba};}};}};
  const heat=await fetchHeatmap([152.6957,-28.2703,152.6958,-28.2702],{activity:'run'});
  assert.ok(urls.every(url=>url.includes('/run/purple/')));
  assert.equal(heat.data[0],156);assert.equal(heat.data[1],172,'retains the alpha of faint pixels absent from Blue–red');
});
