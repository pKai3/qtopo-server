const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EMPTY}=require('../lib/relief');
const {fallbackDataset,fallbackReferences,fallbackSnapshots,stableFallbackURL,coverageMask,compositePixels,compositePng,createComputedFallback}=require('../lib/computed-fallback');
const epoch='a'.repeat(32),manual='b'.repeat(64),tile={z:0,x:0,y:0};
const source=n=>({revision:String(n),tiles:`/relief-auto/qld/${epoch}-${n}/{z}/{x}/{y}.png?base=${manual}&shade=alpha-2`,attribution:'QLD'});

test('fallback descriptors preserve source snapshots, global coverage and stable native dependency keys',()=>{
  const first=fallbackDataset({qld:source(1)},'auto',{regionRevision:'mask'}),next=fallbackDataset({qld:source(2)},'auto',{regionRevision:'mask'});
  assert.equal(first.minzoom,0);assert.equal(first.maxzoom,17);assert.equal(first.bounds[0],-180);
  assert.notEqual(first.revision,next.revision);assert.equal(first.sources.qld.tiles,source(1).tiles);
  const query=Object.fromEntries(new URL(first.tiles,'http://localhost').searchParams);
  assert.deepEqual(fallbackReferences(query,'auto','mask'),{qld:{reference:epoch+'-1',base:manual,automatic:true}});
  assert.deepEqual(fallbackSnapshots(first),{qld:epoch+'-1'});
  assert.equal(stableFallbackURL(first.tiles,fallbackSnapshots(first)),stableFallbackURL(next.tiles,fallbackSnapshots(next)));
  for(const provider of ['world','vic'])assert.deepEqual(fallbackDataset({qld:source(1)},provider).sources,{});
  assert.throws(()=>fallbackReferences({...query,qld:'https://other.invalid'},'auto','mask'),/reference/);
  assert.throws(()=>fallbackReferences({...query,mask:'old'},'auto','mask'),/stale/);
});

test('DEM coverage replaces Raster even on valid transparent flats; only DEM alpha doubles',()=>{
  const rgba=alphas=>new Uint8ClampedArray(alphas.flatMap(alpha=>[0,0,0,alpha]));
  const actual=compositePixels(rgba([40,50,60,70]),[{pixels:rgba([0,60,90,200]),mask:new Uint8Array([1,1,0,0])}]);
  assert.deepEqual([...actual].filter((_,i)=>i%4===3),[0,120,60,70]);
  assert.deepEqual([...compositePixels(rgba([50]),[{pixels:rgba([200]),mask:new Uint8Array([1])}])],[0,0,0,255]);
});

test('package bounds and regional ownership limit coverage independently of shadow alpha',()=>{
  const left=coverageMask(tile,null,[-180,-85.05112878,0,85.05112878]);
  assert.equal(left.reduce((a,b)=>a+b,0),256*128);
  const ownership=new Uint8Array(256*256);ownership.fill(1,0,256*128);
  const quarter=coverageMask(tile,ownership,[-180,-85.05112878,0,85.05112878]);
  assert.equal(quarter.reduce((a,b)=>a+b,0),128*128);
});

test('missing packages and unsupported regions return existing Raster without a DEM read or preparation',async()=>{
  const light=Buffer.from('light'),reads=[];
  const service=createComputedFallback({readPrepared:async id=>{reads.push(id);return {data:EMPTY,immutable:false};},readLight:async()=>light,rasterMask:()=>new Uint8Array(256*256),transform:()=>assert.fail('a pure fallback needs no compositor')});
  for(const provider of ['world','vic'])assert.equal((await service.readTile(provider,tile,{})).data,light);
  assert.deepEqual(reads,[]);
  assert.equal((await service.readTile('qld',tile,{qld:{reference:epoch+'-1'}})).data,light);
  assert.deepEqual(reads,['qld'],'supported source checks/preparation remain available');
  assert.equal((await service.readTile('auto',tile,{qld:{reference:epoch+'-1'}})).data,light);
  assert.deepEqual(reads,['qld'],'an outside-region tile never asks the QLD source to prepare');
});

test('mixed regional coverage has one compositor, no doubled fallback and shared cached work',async()=>{
  const half=new Uint8Array(256*256);for(let y=0;y<256;y++)half.fill(1,y*256,y*256+128);
  let lightReads=0,transforms=0;const calls=[],raw=Buffer.from('prepared');
  const service=createComputedFallback({rasterMask:id=>id==='qld'?half:Uint8Array.from(half,n=>1-n),
    readPrepared:async(id,ref,requested,context)=>{calls.push([id,context.enqueue]);return {data:id==='qld'?raw:EMPTY,immutable:id==='qld'};},
    readLight:async()=>{lightReads++;return Buffer.from('light');},transform:async(fallback,parts)=>{
      transforms++;assert.equal(fallback.toString(),'light');assert.equal(parts.length,1);assert.equal(parts[0].mask.reduce((a,b)=>a+b,0),256*128);return Buffer.from('composite');
    }});
  const refs={qld:{reference:epoch+'-1'},nsw:{reference:epoch+'-2'}};
  const [a,b]=await Promise.all([service.readTile('auto',tile,refs,{enqueue:true}),service.readTile('auto',tile,refs,{enqueue:true})]);
  assert.equal(a.data,b.data);assert.equal(a.data.toString(),'composite');assert.equal(a.immutable,false);assert.equal(transforms,1);
  assert.equal(lightReads,2);assert.ok(calls.every(([,enqueue])=>enqueue===true));
});

test('a complete legacy prepared tile suppresses Raster without inspecting its alpha',async()=>{
  const raw=Buffer.from('valid flat tile');let transforms=0;
  const service=createComputedFallback({readPrepared:async()=>({data:raw,immutable:true}),readLight:async()=>assert.fail('covered flat terrain must not load Raster'),
    transform:async(fallback,parts)=>{transforms++;assert.equal(fallback,EMPTY);assert.ok(parts[0].mask.every(Boolean));return Buffer.from('transparent flat');}});
  const result=await service.readTile('qld',tile,{qld:{reference:epoch+'-1'}});
  assert.equal(result.data.toString(),'transparent flat');assert.equal(result.immutable,true);assert.equal(transforms,1);
});

test('native composite overzooms prepared PNGs and retains transparent valid pixels',async t=>{
  let canvas;try{canvas=require('canvas');}catch{t.skip('Native Canvas is covered in the Docker runtime');return;}
  const image=canvas.createCanvas(256,256),ctx=image.getContext('2d'),pixels=ctx.createImageData(256,256);
  for(let y=0;y<256;y++)for(let x=0;x<256;x++)pixels.data[(y*256+x)*4+3]=x<128?0:60;
  ctx.putImageData(pixels,0,0);const png=image.toBuffer('image/png'),mask=new Uint8Array(256*256).fill(1);
  for(const [x,alpha]of [[0,0],[3,120]]) {
    const result=await compositePng(EMPTY,[{data:png,mask,sourceTile:{z:0,x:0,y:0}}],{z:2,x,y:0});
    const decoded=await canvas.loadImage(result);ctx.clearRect(0,0,256,256);ctx.drawImage(decoded,0,0);
    assert.equal(ctx.getImageData(128,128,1,1).data[3],alpha);
  }
});
