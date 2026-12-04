const {test}=require('node:test');
const assert=require('node:assert/strict');
const world=2*Math.PI*6378137,pixel=world/(32768*512);
function fixture() {
  const heat={z:15,minX:5193,minY:11096,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512)};
  const point=(x,y)=>[(heat.minX*512+x+.5)*pixel-world/2,world/2-(heat.minY*512+y+.5)*pixel];
  return {heat,point};
}
test('band integral counts actual pixel area, favouring a broad band over a narrow trace',async()=>{
  const {createHeatmapBandSampler}=await import('../tools/route-review/heatmap-area.mjs');
  const {heat,point}=fixture(),at=createHeatmapBandSampler(heat,{widthMetres:10}),p=point(256,256),scale=.64;
  const fill=n=>{heat.data.fill(0);for(let y=0;y<512;y++)for(let x=256-n;x<=256+n;x++)heat.data[y*512+x]=255;};
  fill(0);const narrow=at(...p,0,1,scale),h=pixel*scale/2/5;
  assert.ok(Math.abs(narrow-(2*h-h*h))<1e-8,'exact triangular integral over the central native pixel');
  fill(2);const broad=at(...p,0,1,scale);
  assert.ok(broad>narrow*2);
  assert.ok(broad>at(...point(258,256),0,1,scale),'centre has more surrounding heat than the fringe');
  fill(0);
  for(let i=0;i<heat.data.length;i++)if(heat.data[i])heat.data[i]=8;
  const faint=at(...p,0,1,scale);
  assert.ok(faint>0);assert.ok(Math.abs(faint-narrow*8/255)<1e-10,'faint information keeps proportional weight');
});
test('width means ground metres, reverses symmetrically, and has finite transverse reach',async()=>{
  const {createHeatmapBandSampler}=await import('../tools/route-review/heatmap-area.mjs');
  const {heat,point}=fixture();for(let y=0;y<512;y++)heat.data[y*512+256]=255;
  const p=point(256,256),at=createHeatmapBandSampler(heat,{widthMetres:10});
  for(const scale of [1,.64,.25]) {
    const h=pixel*scale/10,expected=2*h-h*h;
    assert.ok(Math.abs(at(...p,0,1,scale)-expected)<1e-8);
    assert.ok(Math.abs(at(...p,0,1,scale)-at(...p,0,-1,scale))<1e-8);
    assert.equal(at(p[0]+5/scale+pixel,p[1],0,1,scale),0);
  }
  assert.ok(createHeatmapBandSampler(heat,{widthMetres:20})(...p,0,1,.64)<at(...p,0,1,.64));
});
test('diagonal pixel traversal agrees with dense numerical integration without mutating raw heat',async()=>{
  const {createHeatmapBandSampler}=await import('../tools/route-review/heatmap-area.mjs');
  const {heatmapSampler}=await import('../tools/route-review/heatmap.mjs');
  const {heat,point}=fixture();
  for(let y=245;y<268;y++)for(let x=245;x<268;x++)heat.data[y*512+x]=(x*53+y*97)%256;
  const before=heat.data.slice(),raw=heatmapSampler(heat),at=createHeatmapBandSampler(heat,{widthMetres:30}),p=point(255.15,256.3),scale=.64;
  for(const angle of [.15,Math.PI/4,1.2]) {
    const east=Math.cos(angle),north=Math.sin(angle),n=20000;
    let sum=0;
    for(let i=0;i<n;i++) {const u=-1+(i+.5)*2/n;sum+=raw(p[0]-north*15/scale*u,p[1]+east*15/scale*u)*(1-Math.abs(u))*2/n;}
    assert.ok(Math.abs(at(...p,east,north,scale)-sum)<.0002);
    assert.ok(Math.abs(at(...p,east,north,scale)-at(...p,-east,-north,scale))<1e-9);
  }
  assert.deepEqual(heat.data,before);
});
test('uniform heat remains uniform; missing footprint is zero without edge renormalisation',async()=>{
  const {createHeatmapBandSampler}=await import('../tools/route-review/heatmap-area.mjs');
  const {heat,point}=fixture();heat.data.fill(102);
  const at=createHeatmapBandSampler(heat,{widthMetres:10});
  assert.ok(Math.abs(at(...point(256,256),1,0,.64)-.4)<1e-10);
  assert.ok(Math.abs(at(...point(-.5,256),0,1,.64)-.2)<1e-8);
  assert.equal(at(...point(-100,256),0,1,.64),0);
  assert.equal(createHeatmapBandSampler(null)(0,0,1,0,1),0);
  for(const widthMetres of [0,31,NaN,Infinity])assert.throws(()=>createHeatmapBandSampler(heat,{widthMetres}),/width/);
});
