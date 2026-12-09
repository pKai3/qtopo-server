import {repairBcMatte,outlineBcFallback} from './bc-imagery-matte.mjs';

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
    repairBcMatte(pixels.data,edge);
    return pixels;
  } finally {image.close();}
}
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
  const pixels=await read(raw(0,0),signal);
  const sides=[
    ['north',0,-1,(i,d)=>i+d*edge,i=>(edge-1)*edge+i],
    ['south',0,1,(i,d)=>(edge-1-d)*edge+i,i=>i],
    ['west',-1,0,(i,d)=>i*edge+d,i=>i*edge+edge-1],
    ['east',1,0,(i,d)=>i*edge+edge-1-d,i=>i*edge]
  ];
  const neighbors=Object.fromEntries(await Promise.all(sides.map(async([side,dx,dy,here,there])=>{
    for(let i=0;i<edge;i++)if([0,1,2].some(d=>pixels.data[here(i,d)*4+3]===255)){
      const {data}=await read(raw(dx,dy),signal);
      return [side,Uint8Array.from({length:edge},(_,k)=>data[there(k)*4+3])];
    }
    return [side,null];
  })));
  repairBcMatte(pixels.data,edge,false,neighbors);
  const needsWorld=pixels.data.some((value,i)=>i%4===3&&value!==255);
  const stroke=new Uint8ClampedArray(pixels.data.length);
  const outlined=outlineBcFallback(pixels.data,edge,neighbors,stroke,true);
  const canvas=new OffscreenCanvas(edge,edge),ctx=canvas.getContext('2d');
  ctx.putImageData(pixels,0,0);
  if(needsWorld){
    const world=new URL('/satellite/world-imagery/'+z+'/'+x+'/'+y+'.jpg',url);
    const image=await load(world,signal);
    try {ctx.globalCompositeOperation='destination-over';ctx.drawImage(image,0,0,edge,edge);}
    finally {image.close();}
  }
  if(outlined){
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
