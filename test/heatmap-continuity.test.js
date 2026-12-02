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
  assert.equal(HEATMAP_MAX_GAP_PIXELS,8);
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
  const long=scene((x,y)=>y>=250&&y<=262?0:Math.round(36*gaussian((x-256)/2)));
  assert.equal(heatmapTraceSamplers(long.heat).travel(...long.point(256,256)),0,'no repeated inferred anchors grow a long bridge');
  const end=scene((x,y)=>y>253?0:Math.round(36*gaussian((x-256)/2)));
  assert.equal(heatmapTraceSamplers(end.heat).travel(...end.point(256,256)),0,'one supported end is insufficient');
});
test('nearby parallel arms, a hairpin interior and isolated speckles do not gain connecting bridges',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const parallel=scene(x=>(x===253||x===259)?96:0),p=heatmapTraceSamplers(parallel.heat);
  for(let x=254;x<=258;x++)assert.equal(p.travel(...parallel.point(x,256)),0,`parallel arms gap ${x}`);
  const hairpin=scene((x,y)=>((y>=250&&(x===253||x===259))||(y===250&&x>=253&&x<=259))?96:0),h=heatmapTraceSamplers(hairpin.heat);
  assert.equal(h.travel(...hairpin.point(256,257)),0,'a hairpin does not acquire crossbars');
  const speckles=scene((x,y)=>(y===256&&(x===253||x===259))?156:0);
  assert.equal(heatmapTraceSamplers(speckles.heat).travel(...speckles.point(256,256)),0,'two isolated dots are not a trace');
  const blobs=scene((x,y)=>y>=254&&y<=258?0:Math.round(96*Math.max(Math.exp(-((x-256)**2+(y-251)**2)/9),Math.exp(-((x-256)**2+(y-261)**2)/9))));
  assert.equal(heatmapTraceSamplers(blobs.heat).travel(...blobs.point(256,256)),0,'round patches have no supported trace tangent');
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
  const {heat,point}=scene((x,y)=>x>=510&&x<=514?0:Math.round(60*gaussian((y-256)/2)),{columns:2});
  const sample=heatmapTraceSamplers(heat),pixels=processedHeatmapPixels(heatmapTileWindow(heat,heat.minX+1,heat.minY),heat.minX+1,heat.minY,'purple');
  for(let x=512;x<=514;x++) {
    assert.equal(pixels[(256*512+x-512)*4+3],Math.round(sample.travel(...point(x,256))*255));
    assert.ok(pixels[(256*512+x-512)*4+3]>=60);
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
