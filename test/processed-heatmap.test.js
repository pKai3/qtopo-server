const {test}=require('node:test');
const assert=require('node:assert/strict');
const world=2*Math.PI*6378137,step=world/(32768*512);
test('effective pixels apply the selected curve to v19 processed and v20 original strength, preserving zero and full strength',async()=>{
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const {processedHeatmapPixels}=await import('../tools/route-review/processed-heatmap.mjs');
  for(const source of ['global','global-v20']) {
    const heat={z:15,minX:30100,minY:19000,columns:1,rows:1,tileSize:512,source,data:new Uint8Array(512*512)};
    for(let y=0;y<512;y++)for(let x=0;x<512;x++)heat.data[y*512+x]=x<128?0:x<256?16:x<384?64:255;
    const before=heat.data.slice(),sample=heatmapTraceSamplers(heat).travel;
    for(const [strengthCurve,curve]of [['linear',x=>x],['sqrt',Math.sqrt],['fourth-root',x=>Math.sqrt(Math.sqrt(x))]]) {
      const pixels=processedHeatmapPixels(heat,heat.minX,heat.minY,'gray',{strengthCurve});
      for(const x of [64,192,320,448]) {
        const mx=(heat.minX*512+x+.5)*step-world/2,my=world/2-(heat.minY*512+256.5)*step;
        const value=curve(sample(mx,my)),index=(256*512+x)*4;
        assert.equal(pixels[index+3],Math.round(value*255),`${source} ${strengthCurve} alpha`);
        if(value)for(let channel=0;channel<3;channel++)assert.equal(pixels[index+channel],Math.round(68+153*value),'palette shows boosted strength too');
        else assert.deepEqual([...pixels.slice(index,index+4)],[0,0,0,0]);
        if(source==='global-v20')assert.equal(pixels[index+3],Math.round(curve(heat.data[256*512+x]/255)*255),'v20 bypasses legacy strengthening');
      }
    }
    assert.deepEqual(heat.data,before);
  }
});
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

function roadScene(source='global') {
  const heat={z:15,minX:30282,minY:19068,columns:3,rows:1,tileSize:512,source,data:new Uint8Array(1536*512)};
  for(let y=0;y<512;y++)for(let x=0;x<1536;x++)heat.data[y*1536+x]=Math.round(120*Math.exp(-(((x-512)/2)**2)));
  const point=(x,y)=>[(heat.minX*512+x+.5)*step-world/2,world/2-(heat.minY*512+y+.5)*step];
  const coordinate=(x,y)=>{const [px,py]=point(x,y);return [px/6378137*180/Math.PI,Math.atan(Math.sinh(py/6378137))*180/Math.PI];};
  const roads={type:'FeatureCollection',features:[{type:'Feature',properties:{kind:'road'},geometry:{type:'LineString',coordinates:[coordinate(0,256),coordinate(1535,256)]}}]};
  return {heat,point,roads};
}

test('processed display applies the routing road mask before tracing and never repairs its excluded gap',async()=>{
  const {excludeHeatmapRoads}=await import('../tools/route-review/heatmap-roads.mjs');
  const {heatmapTraceSamplers}=await import('../tools/route-review/heatmap.mjs');
  const {heatmapTileWindow,processedHeatmapPixels}=await import('../tools/route-review/processed-heatmap.mjs');
  for(const source of ['global','global-v20']) {
    const {heat,point,roads}=roadScene(source),before=heat.data.slice(),window=heatmapTileWindow(heat,heat.minX+1,heat.minY);
    const masked=excludeHeatmapRoads(heat,roads,{bufferMetres:5}).heat,sample=heatmapTraceSamplers(masked);
    const pixels=processedHeatmapPixels(window,heat.minX+1,heat.minY,'purple',{roads,roadBufferMetres:5,strengthCurve:'fourth-root'});
    for(const row of [0,13,240,253,256,259,275,499,511])for(let col=0;col<24;col++) {
      const expected=Math.round(Math.sqrt(Math.sqrt(sample.travel(...point(col+512,row))))*255);
      assert.equal(pixels[(row*512+col)*4+3],expected,`routing/display parity ${source} at ${col},${row}`);
    }
    assert.equal(pixels[(256*512)*4+3],0);assert.ok(pixels[(240*512)*4+3]>0);
    if(source==='global') {
      const unmarked={...masked};delete unmarked.excludedPixels;
      assert.ok(heatmapTraceSamplers(unmarked).travel(...point(512,256))>0,'the unmarked zero band would otherwise be filled by processing');
    }
    assert.deepEqual(heat.data,before);assert.deepEqual(window.data,before,'bounded worker input is not mutated');
  }
});

test('original display road masks match native routing cells across tile seams without changing input heat',async()=>{
  const {excludeHeatmapRoads}=await import('../tools/route-review/heatmap-roads.mjs');
  const {heatmapTileWindow,roadHeatmapMaskPixels}=await import('../tools/route-review/processed-heatmap.mjs');
  const {heat,roads}=roadScene(),before=heat.data.slice(),excluded=excludeHeatmapRoads(heat,roads,{bufferMetres:30}).heat.excludedPixels;
  for(const tile of [heat.minX,heat.minX+1,heat.minX+2]) {
    const window=heatmapTileWindow(heat,tile,heat.minY),mask=roadHeatmapMaskPixels(window,tile,heat.minY,{roads,roadBufferMetres:30});
    for(let y=0;y<512;y++)for(let x=0;x<512;x++) {
      const index=y*1536+(tile-heat.minX)*512+x,target=(y*512+x)*4;
      assert.equal(mask[target+3],excluded[index>>>3]&(1<<(index&7))?255:0);
      assert.equal(mask[target]+mask[target+1]+mask[target+2],0,'mask colour is irrelevant and remains black');
    }
  }
  assert.deepEqual(heat.data,before);
});

test('overview road masks hide mixed pixels conservatively and empty/non-road collections are transparent',async()=>{
  const {roadHeatmapMaskPixels,downsampleProcessedHeatmap}=await import('../tools/route-review/processed-heatmap.mjs');
  const {heat,roads}=roadScene(),mask=roadHeatmapMaskPixels(heat,heat.minX+1,heat.minY,{roads,roadBufferMetres:0});
  for(const size of [256,128,16,1]) {
    const result=downsampleProcessedHeatmap(mask,size),factor=512/size;
    for(let y=0;y<size;y++)for(let x=0;x<size;x++) {
      let marked=false;
      for(let dy=0;dy<factor&&!marked;dy++)for(let dx=0;dx<factor;dx++)if(mask[((y*factor+dy)*512+x*factor+dx)*4+3]){marked=true;break;}
      assert.equal(result[(y*size+x)*4+3],marked?255:0);
    }
  }
  for(const collection of [{type:'FeatureCollection',features:[]},{type:'FeatureCollection',features:roads.features.map(f=>({...f,properties:{kind:'trail'}}))}]) {
    assert.ok(roadHeatmapMaskPixels(heat,heat.minX+1,heat.minY,{roads:collection}).every(value=>value===0));
  }
  assert.throws(()=>roadHeatmapMaskPixels(heat,heat.minX,heat.minY),/road data has not loaded/);
});

test('a null road filter preserves the existing processed display exactly',async()=>{
  const {processedHeatmapPixels}=await import('../tools/route-review/processed-heatmap.mjs');
  const {heat}=roadScene();
  const normal=processedHeatmapPixels(heat,heat.minX+1,heat.minY,'hot');
  assert.deepEqual(processedHeatmapPixels(heat,heat.minX+1,heat.minY,'hot',{roads:null,roadBufferMetres:30}),normal);
});

test('display worker dispatches processed and road-mask modes with the requested output size and reports invalid modes',async t=>{
  const originals={self:global.self,OffscreenCanvas:global.OffscreenCanvas,ImageData:global.ImageData};
  const output=[],images=[];
  global.self={postMessage:(message,transfer)=>output.push({message,transfer})};
  global.ImageData=class {constructor(data,width,height){this.data=data;this.width=width;this.height=height;}};
  global.OffscreenCanvas=class {constructor(width,height){this.width=width;this.height=height;}getContext(){return {putImageData:(image)=>images.push(image)};}async convertToBlob(){return {arrayBuffer:async()=>new ArrayBuffer(4)};}};
  t.after(()=>{for(const [key,value] of Object.entries(originals)){if(value===undefined)delete global[key];else global[key]=value;}});
  await import('../tools/route-review/processed-heatmap-worker.mjs?road-filter-test');
  const {heat,roads}=roadScene('global-v20'),base={heat,roads,roadBufferMetres:5,x:heat.minX+1,y:heat.minY,size:256};
  await self.onmessage({data:{...base,id:1,mode:'road-mask'}});
  assert.equal(output[0].message.id,1);assert.equal(output[0].message.error,undefined);assert.deepEqual(output[0].transfer,[output[0].message.bytes]);
  assert.equal(images[0].width,256);assert.equal(images[0].data[(128*256)*4+3],255);assert.equal(images[0].data[(100*256)*4+3],0);
  await self.onmessage({data:{...base,id:2,mode:'processed',color:'orange'}});
  assert.equal(output[1].message.error,undefined);assert.equal(images[1].data[(128*256)*4+3],0);assert.ok(images[1].data[(100*256)*4+3]>0);
  await self.onmessage({data:{...base,id:3,mode:'unknown'}});assert.equal(output[2].message.id,3);assert.match(output[2].message.error,/Unknown/);
  await self.onmessage({data:{...base,id:4,mode:'processed',color:'orange',strengthCurve:'fourth-root'}});
  assert.equal(output[3].message.error,undefined);assert.equal(images[2].data[(128*256)*4+3],0);
  assert.ok(images[2].data[(100*256)*4+3]>images[1].data[(100*256)*4+3],'worker receives and applies the strength curve');
});
