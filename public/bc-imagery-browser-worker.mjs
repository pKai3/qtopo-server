import {createBcMatteProcessor} from './bc-imagery-matte.mjs';

const edge=256;
async function load(url,signal) {
  const result=await fetch(url,{signal});
  if(!result.ok||result.status===204)throw new Error('No browser imagery');
  return createImageBitmap(await result.blob());
}
async function read(url,signal) {
  const image=await load(url,signal);
  try {
    if(image.width!==edge||image.height!==edge)throw new Error('Unexpected imagery size');
    const canvas=new OffscreenCanvas(edge,edge),ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0);
    const pixels=ctx.getImageData(0,0,edge,edge);
    return pixels;
  } finally {image.close();}
}
const rawCache=new Map(),processor=createBcMatteProcessor();
let generation=0;
async function processTile(original,signal) {
  const url=new URL(original),match=/\/satellite\/best-regional\/(\d+)\/(\d+)\/(\d+)\.img$/.exec(url.pathname);
  if(!match)throw new Error('Not a regional tile');
  const [z,x,y]=match.slice(1).map(Number);
  if(z<12||z>17)throw new Error('Unsupported browser zoom');
  const raw=(dx,dy)=>{
    const next=new URL(url);
    next.pathname=next.pathname.replace(/\d+\/\d+\/\d+\.img$/,z+'/'+(x+dx)+'/'+(y+dy)+'.img');
    next.searchParams.set('rawBc','1');
    return next;
  };
  const inputs=await Promise.all(Array.from({length:9},async(_,i)=>{
    const next=raw(i%3-1,Math.floor(i/3)-1),cached=rawCache.get(next.href);
    if(cached&&cached.until>Date.now()){rawCache.delete(next.href);rawCache.set(next.href,cached);return {pixels:cached.data.slice(),key:cached.key};}
    const {data}=await read(next,signal);
    if(rawCache.size>=18)rawCache.delete(rawCache.keys().next().value);
    const key=String(++generation);
    rawCache.set(next.href,{data,key,until:Date.now()+30_000});
    return {pixels:data.slice(),key};
  }));
  const {pixels,stroke}=processor.process(inputs.map(input=>input.pixels),edge,inputs.map(input=>input.key));
  const needsWorld=pixels.some((value,i)=>i%4===3&&value!==255);
  const canvas=new OffscreenCanvas(edge,edge),ctx=canvas.getContext('2d');
  ctx.putImageData(new ImageData(pixels,edge,edge),0,0);
  if(needsWorld){
    const world=new URL('/satellite/world-imagery/'+z+'/'+x+'/'+y+'.jpg',url);
    const image=await load(world,signal);
    try {ctx.globalCompositeOperation='destination-over';ctx.drawImage(image,0,0,edge,edge);}
    finally {image.close();}
  }
  if(stroke){
    const overlay=new OffscreenCanvas(edge,edge);
    overlay.getContext('2d').putImageData(new ImageData(stroke,edge,edge),0,0);
    ctx.globalCompositeOperation='source-over';
    ctx.drawImage(overlay,0,0);
  }
  return (await canvas.convertToBlob({type:'image/png'})).arrayBuffer();
}
let controller;
self.onmessage=async({data})=>{
  if(!data.url){controller?.abort();return;}
  controller=new AbortController();
  try {
    const bytes=await processTile(data.url,AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]));
    self.postMessage({bytes},[bytes]);
  } catch {self.postMessage({});}
  finally {controller?.abort();controller=null;}
};
