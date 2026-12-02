const {test}=require('node:test');
const assert=require('node:assert/strict');
const {computedPixels,computedDatasets,computedPng,createComputedHillshade,validateComputedRequest}=require('../lib/computed-hillshade');
const {EMPTY}=require('../lib/relief');
const {createRegionClipper}=require('../lib/vector-regions');

test('Compute doubles shadow alpha before opacity, preserves transparent areas, and caps only the pixel alpha',()=>{
  const rgba=new Uint8ClampedArray([0,0,0,0,0,0,0,60,0,0,0,90,0,0,0,200]);
  computedPixels(rgba);assert.deepEqual([...rgba],[0,0,0,0,0,0,0,120,0,0,0,180,0,0,0,255]);
  assert.equal(rgba[7]*.7,84,'copy70% is the same scaled source at opacity .7, not a second doubling');
  computedPixels(new Uint8ClampedArray([0,0,0,90]),new Uint8Array([0])).forEach(v=>assert.equal(v,0));
});

test('Compute source identities preserve raw snapshots/base references and applying the descriptor twice is idempotent',()=>{
  const original={qld:{revision:'abc',tiles:'/relief-auto/qld/snapshot/{z}/{x}/{y}.png?base=123'}};
  const changed=computedDatasets(original),url=changed.qld.tiles;
  assert.match(url,/shade=alpha-2/);assert.match(url,/base=123/);assert.equal(changed.qld.alphaScale,2);
  assert.notEqual(changed.qld.revision,'abc');assert.deepEqual(computedDatasets(changed),changed);
  assert.equal(original.qld.tiles,'/relief-auto/qld/snapshot/{z}/{x}/{y}.png?base=123');
  assert.throws(()=>validateComputedRequest({shade:['alpha-2','alpha-2']},'rev'),/recipe/);
  assert.throws(()=>validateComputedRequest({shade:'alpha-2',region:'qld',mask:'old'},'rev'),/stale/);
  validateComputedRequest({shade:'alpha-2',region:'qld',mask:'rev'},'rev');
});

test('Compute cache scales each raw tile once, shares concurrent requests, separates masks and retains empty PNGs',async()=>{
  let calls=0;const tile={z:12,x:3000,y:1900};
  const service=createComputedHillshade({maxBytes:8,rasterMask:()=>new Uint8Array([1]),regionRevision:'r',transform:async bytes=>{calls++;await Promise.resolve();return Buffer.from([bytes[0]*2]);}});
  const raw=Buffer.from([60]),options={shade:'alpha-2'};
  const results=await Promise.all([service.readTile(raw,options),service.readTile(raw,options)]);
  assert.equal(calls,1);assert.equal(results[0][0],120);assert.equal(results[1],results[0]);
  assert.equal((await service.readTile(raw,options))[0],120);assert.equal(calls,1);
  await service.readTile(raw,{...options,region:'qld',tile});assert.equal(calls,2);
  await service.readTile(raw,{...options,region:'nsw',tile});assert.equal(calls,3);
  assert.equal(await service.readTile(raw),raw,'legacy raw immutable URL keeps its original bytes');
  assert.equal(await service.readTile(EMPTY,options),EMPTY);assert.equal(calls,3);
});

test('regional shadow masks partition boundary pixels and preserve islands and holes without overlap',()=>{
  const project=([x,y])=>[x*360-180,Math.atan(Math.sinh(Math.PI*(1-2*y)))*180/Math.PI];
  const ring=(l,t,r,b)=>[[l,t],[r,t],[r,b],[l,b],[l,t]].map(project);
  const nsw={type:'Polygon',coordinates:[ring(.25,.25,.75,.75),ring(.4,.4,.6,.6)]};
  const qld={type:'Polygon',coordinates:[ring(.1,.1,.9,.9)]};
  const clipper=createRegionClipper({qld,nsw}),tile={z:0,x:0,y:0},size=32;
  const masks=['qld','nsw','world'].map(id=>clipper.regionRasterMask(id,tile,size));
  for(let i=0;i<size*size;i++)assert.equal(masks.reduce((sum,m)=>sum+m[i],0),1,`pixel ${i} has exactly one owner`);
  assert.equal(masks[0][16*size+16],1,'NSW hole belongs to the remaining QLD polygon');
  assert.equal(masks[1][10*size+10],1);assert.equal(masks[2][0],1);
});

test('actual Compute PNG alpha is doubled once and its transparent fallback is unchanged',async t=>{
  let canvas;try{canvas=require('canvas');}catch{t.skip('Native Canvas is tested in the Docker runtime');return;}
  const c=canvas.createCanvas(256,256),context=c.getContext('2d'),pixels=context.createImageData(256,256);
  for(let i=3;i<pixels.data.length;i+=4)pixels.data[i]=60;
  pixels.data[3]=0;context.putImageData(pixels,0,0);
  const output=await computedPng(c.toBuffer('image/png')),image=await canvas.loadImage(output);
  context.clearRect(0,0,256,256);context.drawImage(image,0,0);
  const actual=context.getImageData(0,0,2,1).data;
  assert.deepEqual([...actual],[0,0,0,0,0,0,0,120]);assert.equal(await computedPng(EMPTY),EMPTY);
});
