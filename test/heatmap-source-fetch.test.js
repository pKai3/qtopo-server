const { test } = require('node:test');
const assert = require('node:assert/strict');

test('routing retains native v20 weak values, blank background and source identity after server colour conversion', async t => {
  let createCanvas, loadImage;
  try { ({ createCanvas, loadImage } = require('canvas')); } catch { t.skip('Native canvas is unavailable'); return; }
  const { colorizeGrayscaleHeatmap } = require('../lib/heatmap-grayscale');
  const { heatmapSources } = require('../lib/heatmap-sources');
  const { fetchHeatmap, heatmapSampler } = await import('../tools/route-review/heatmap.mjs');
  const source = heatmapSources().find(source => source.id === 'global-v20');
  const originals = { createImageBitmap: global.createImageBitmap, OffscreenCanvas: global.OffscreenCanvas };
  t.after(() => Object.assign(global, originals));
  const canvas = createCanvas(512,512), ctx = canvas.getContext('2d'), input = ctx.createImageData(512,512);
  for (let i=3;i<input.data.length;i+=4) input.data[i]=255;
  const levels = [0,1,10,24,38,128,243,255];
  levels.forEach((v,i) => input.data.set([v,v,v,255],i*4)); ctx.putImageData(input,0,0);
  global.createImageBitmap = async blob => { const image = await loadImage(Buffer.from(await blob.arrayBuffer())); image.close=()=>{}; return image; };
  global.OffscreenCanvas = class { constructor(w,h) { return createCanvas(w,h); } };
  const headers = {'X-QTopo-Heatmap-Source':source.id,'X-QTopo-Heatmap-Revision':source.revision};
  let previous;
  for (const color of ['purple','hot']) {
    const bytes = await colorizeGrayscaleHeatmap(canvas.toBuffer('image/png'),color);
    const heat = await fetchHeatmap([152.6957,-28.2703,152.6958,-28.2702], {source:source.id,revision:source.revision,
      fetchImpl:async url=>{ assert.match(url,/\/sources\/global-v20\/all\/purple\//); return new Response(bytes,{headers}); }});
    assert.deepEqual([...heat.data.slice(0,levels.length)],levels);
    assert.ok(heat.data.subarray(levels.length).every(v=>v===0),'black background never becomes maximum strength');
    assert.equal(heat.source,source.id); assert.equal(heat.revision,source.revision); assert.equal(heat.missing,0);
    const world=2*Math.PI*6378137,step=world/(2**15*512);
    const sample=heatmapSampler(heat);
    assert.equal(sample((heat.minX*512+1.5)*step-world/2,world/2-(heat.minY*512+.5)*step),1/255);
    if(previous)assert.deepEqual(heat.data,previous,'display palette cannot change routing strength'); previous=heat.data;
  }
});

test('routing fetch selects the personal source and normalizes 256-pixel tiles to the existing 512 grid', async t => {
  const { fetchHeatmap } = await import('../tools/route-review/heatmap.mjs');
  const old={fetch:global.fetch,createImageBitmap:global.createImageBitmap,OffscreenCanvas:global.OffscreenCanvas},urls=[],draws=[];
  t.after(()=>Object.assign(global,old));
  const rgba=new Uint8ClampedArray(512*512*4);rgba[3]=73;
  const headers=()=>new Headers({'X-QTopo-Heatmap-Source':'mine','X-QTopo-Heatmap-Revision':'a'.repeat(24)});
  global.fetch=async url=>{urls.push(url);return {ok:true,status:200,headers:headers(),blob:async()=>new Blob()};};
  global.createImageBitmap=async()=>({width:256,height:256,close(){}});
  global.OffscreenCanvas=class {getContext(){return {drawImage(...args){draws.push(args);},getImageData(){return {data:rgba};}};}};
  const revision='a'.repeat(24),heat=await fetchHeatmap([152.6957,-28.2703,152.6958,-28.2702],{activity:'sport_Hike',source:'mine',revision});
  assert.ok(urls.every(url=>url.startsWith('/overlays/strava/sources/mine/sport_Hike/purple/')&&url.endsWith('?rev='+revision)));
  assert.equal(heat.source,'mine');assert.equal(heat.revision,revision);assert.equal(heat.tileSize,512);assert.equal(heat.data[0],73);
  assert.deepEqual(draws[0].slice(1),[0,0,512,512]);
  global.fetch=async()=>({ok:false,status:404,headers:new Headers()});
  await assert.rejects(fetchHeatmap([152.6957,-28.2703,152.6958,-28.2702],{source:'mine',revision}),/source is unavailable/);
  global.fetch=async()=>({ok:true,status:200,headers:headers(),blob:async()=>new Blob()});
  global.createImageBitmap=async()=>({width:1024,height:1024,close(){}});
  await assert.rejects(fetchHeatmap([152.6957,-28.2703,152.6958,-28.2702],{source:'mine',revision}),/Unexpected heatmap tile dimensions/);
});

test('routing pins every successful or empty tile to its returned source revision', async t => {
  const {fetchHeatmap}=await import('../tools/route-review/heatmap.mjs'),original=global.fetch;
  t.after(()=>{global.fetch=original;});
  const bounds=[152.69,-28.28,152.72,-28.25],revision='a'.repeat(24);
  const response=(source='mine',rev=revision,status=204)=>new Response(null,{status,headers:{'X-QTopo-Heatmap-Source':source,'X-QTopo-Heatmap-Revision':rev}});
  global.fetch=async()=>response();
  const heat=await fetchHeatmap(bounds,{source:'mine'});
  assert.equal(heat.revision,revision,'unversioned requests record the actual loaded revision');
  assert.ok(heat.total>1);assert.equal(heat.missing,heat.total);
  let count=0;global.fetch=async()=>response('mine',++count===1?revision:'b'.repeat(24));
  await assert.rejects(fetchHeatmap(bounds,{source:'mine'}),/source changed/);
  for(const [source,rev]of [['friend',revision],['mine','b'.repeat(24)],['mine','invalid']]) {
    global.fetch=async()=>response(source,rev);
    await assert.rejects(fetchHeatmap(bounds,{source:'mine',revision}),/source changed/);
  }
  global.fetch=async()=>new Response(null,{status:204});
  await assert.rejects(fetchHeatmap(bounds,{source:'mine'}),/source identity is unavailable/);
  global.fetch=async()=>new Response(null,{status:502,headers:{'X-QTopo-Empty':'1'}});
  await assert.rejects(fetchHeatmap(bounds,{source:'mine'}),/could not load/);
  global.fetch=async()=>new Response(null,{status:404});
  assert.equal((await fetchHeatmap(bounds)).missing,heat.total,'unversioned global empty responses remain compatible');
});

test('personal opaque black empty sentinels cannot become maximum routing heat', async t => {
  const {fetchHeatmap}=await import('../tools/route-review/heatmap.mjs');
  const originals={fetch:global.fetch,createImageBitmap:global.createImageBitmap,OffscreenCanvas:global.OffscreenCanvas};
  t.after(()=>Object.assign(global,originals));
  const rgba=new Uint8ClampedArray(512*512*4);for(let i=3;i<rgba.length;i+=4)rgba[i]=255;
  global.fetch=async()=>({ok:true,status:200,headers:new Headers({'X-QTopo-Heatmap-Source':'mine','X-QTopo-Heatmap-Revision':'a'.repeat(24)}),blob:async()=>new Blob()});
  global.createImageBitmap=async()=>({width:512,height:512,close(){}});
  global.OffscreenCanvas=class{getContext(){return {drawImage(){},getImageData(){return {data:rgba};}};}};
  const bounds=[152.6957,-28.2703,152.6958,-28.2702],blank=await fetchHeatmap(bounds,{source:'mine'});
  assert.equal(blank.missing,blank.total);assert.ok(blank.data.every(value=>value===0));
  rgba[0]=120;const opaque=await fetchHeatmap(bounds,{source:'mine'});
  assert.equal(opaque.missing,0);assert.equal(opaque.data[0],255,'a real fully opaque coloured tile retains its intensity');
});
