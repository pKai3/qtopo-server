const {test}=require('node:test');
const assert=require('node:assert/strict');
const world=2*Math.PI*6378137,step=world/(32768*512);
test('processed heatmap displays the exact routing strength, including broad faint traces and cross-tile context',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const {heatmapTileWindow,processedHeatmapPixels}=await import('../tools/route-review/processed-heatmap.mjs');
  const heat={z:15,minX:30100,minY:19000,columns:3,rows:1,tileSize:512,data:new Uint8Array(1536*512)};
  // A broad faint vertical trace crosses the central tile's western seam.
  // Nearby second arm must stay separate. Also exercise the true crop edge.
  for(let y=0;y<512;y++)for(let x=0;x<1536;x++)heat.data[y*1536+x]=Math.round(58*Math.exp(-(((x-512)/6)**2))+120*Math.exp(-(((x-531)/2)**2)));
  const sample=heatmapTraceSamplers(heat),before=heat.data.slice(),crop=heatmapTileWindow(heat,30101,19000);
  const pixels=processedHeatmapPixels(crop,30101,19000,'purple');
  let boosted=false;
  for(const y of [0,1,12,13,200,499,511])for(let x=0;x<35;x++) {
    const mx=((30101*512)+x+.5)*step-world/2,my=world/2-((19000*512)+y+.5)*step;
    const expected=Math.round(sample.travel(mx,my)*255),alpha=pixels[(y*512+x)*4+3];
    assert.equal(alpha,expected,`exact strength at native pixel ${x},${y}`);
    boosted ||= alpha>heat.data[y*1536+512+x];
  }
  assert.ok(boosted,'faint wide trail gains usable strength');
  assert.deepEqual(heat.data,before,'preview cannot mutate routing input');
  assert.equal(pixels[(200*512+300)*4+3],0,'empty terrain stays transparent');
  const other=processedHeatmapPixels(crop,30101,19000,'orange');
  for(let i=3;i<pixels.length;i+=4)assert.equal(pixels[i],other[i],'colour changes preserve strength');
  assert.notDeepEqual(pixels,other);
});
test('processed tile windows retain real study edges and lower zoom parts tile the same surface',async()=>{
  const {heatmapTileWindow,processedTileParts}=await import('../tools/route-review/processed-heatmap.mjs');
  const heat={z:15,minX:30000,minY:19000,columns:4,rows:4,tileSize:512,data:new Uint8Array(2048*2048)};
  const corner=heatmapTileWindow(heat,30000,19000),middle=heatmapTileWindow(heat,30001,19001);
  assert.equal(corner.columns,2);assert.equal(corner.rows,2);assert.equal(corner.minX,heat.minX);assert.equal(corner.minY,heat.minY);
  assert.equal(middle.columns,3);assert.equal(middle.rows,3);
  assert.throws(()=>heatmapTileWindow(heat,29999,19000),/outside/);
  const parts=processedTileParts(heat,14,15000,9500);
  assert.equal(parts.length,4);assert.deepEqual(parts.map(p=>[p.left,p.top,p.size]),[[0,0,256],[256,0,256],[0,256,256],[256,256,256]]);
  assert.deepEqual(processedTileParts(heat,15,30001,19001),[{x:30001,y:19001,left:0,top:0,size:512}]);
  assert.throws(()=>processedTileParts(heat,16,60000,38000),/Invalid/);
});
test('overview pixels preserve narrow faint traces using the strongest actual routing signal',async()=>{
  const {downsampleProcessedHeatmap}=await import('../tools/route-review/processed-heatmap.mjs');
  const pixels=new Uint8ClampedArray(512*512*4);
  for(let y=0;y<512;y++)pixels.set([64,39,124,36],(y*512+255)*4);
  pixels.set([210,138,255,200],(100*512+254)*4);
  for(const size of [256,128,64]) {
    const result=downsampleProcessedHeatmap(pixels,size),scale=512/size,col=Math.floor(255/scale);
    for(let row=0;row<size;row++)assert.equal(result[(row*size+col)*4+3],row===Math.floor(100/scale)?200:36,'a one-pixel trace retains its measured strength');
    assert.equal(result[(50*size+col-1)*4+3],0,'resampling does not draw outside the intersecting footprint');
    assert.deepEqual([...result.slice((Math.floor(100/scale)*size+col)*4,(Math.floor(100/scale)*size+col)*4+4)],[210,138,255,200]);
  }
  assert.strictEqual(downsampleProcessedHeatmap(pixels,512),pixels);
  assert.throws(()=>downsampleProcessedHeatmap(pixels,123),/Invalid/);
});
