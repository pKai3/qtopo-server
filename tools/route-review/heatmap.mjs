import {trailTiles} from './trails.mjs';
import {heatmapURL} from './heatmap-options.mjs';
export const HEATMAP_URL=heatmapURL('all','bluered');
export const HEATMAP_ZOOM=15;
// The supplied bluered tiles encode increasing visual strength in alpha.
// This is relative displayed intensity, not an activity count or ground truth.
export function heatStrength(alpha){return (alpha/255)**3;}
export async function fetchHeatmap(bounds,{signal,onProgress=()=>{},activity='all'}={}) {
  const template=heatmapURL(activity,'bluered');
  const tiles=trailTiles(bounds,HEATMAP_ZOOM),tileSize=512;
  if(tiles.length>128)throw new Error('Heatmap routing is limited to 128 tiles per study.');
  const minX=Math.min(...tiles.map(t=>t.x)),minY=Math.min(...tiles.map(t=>t.y));
  const columns=Math.max(...tiles.map(t=>t.x))-minX+1,rows=Math.max(...tiles.map(t=>t.y))-minY+1;
  const width=columns*tileSize,data=new Uint8Array(width*rows*tileSize);
  let next=0,done=0,missing=0;
  await Promise.all(Array.from({length:Math.min(8,tiles.length)},async()=>{
    while(next<tiles.length){
      const t=tiles[next++],url=template.replace('{z}',t.z).replace('{x}',t.x).replace('{y}',t.y);
      const response=await fetch(url,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(25000)]):AbortSignal.timeout(25000)});
      if(response.status===404||response.status===204||response.headers.get('X-QTopo-Empty')==='1'){missing++;onProgress(++done,tiles.length);continue;}
      if(!response.ok)throw new Error('Strava heatmap could not load. Retry or disable heatmap routing.');
      const bitmap=await createImageBitmap(await response.blob());
      try{
        if(bitmap.width!==tileSize||bitmap.height!==tileSize)throw new Error('Unexpected heatmap tile dimensions');
        const canvas=new OffscreenCanvas(tileSize,tileSize),ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0);
        const pixels=ctx.getImageData(0,0,tileSize,tileSize).data;
        for(let y=0;y<tileSize;y++)for(let x=0;x<tileSize;x++)data[((t.y-minY)*tileSize+y)*width+(t.x-minX)*tileSize+x]=pixels[(y*tileSize+x)*4+3];
      }finally{bitmap.close();}
      onProgress(++done,tiles.length);
    }
  }));
  return {z:HEATMAP_ZOOM,minX,minY,columns,rows,tileSize,data,missing,total:tiles.length,activity};
}
export function heatmapSampler(heat) {
  if(!heat)return ()=>0;
  const {z,minX,minY,columns,rows,tileSize,data}=heat,width=columns*tileSize,height=rows*tileSize;
  if(z!==HEATMAP_ZOOM||tileSize!==512||![minX,minY,columns,rows].every(Number.isInteger)||minX<0||minY<0||columns<1||rows<1||minX+columns>2**z||minY+rows>2**z||columns*rows>128||!(data instanceof Uint8Array)||data.length!==width*height)throw new Error('Invalid routing heatmap');
  const world=2*Math.PI*6378137,scale=2**z*tileSize/world;
  return (x,y)=>{
    const px=Math.floor((x+world/2)*scale-minX*tileSize),py=Math.floor((world/2-y)*scale-minY*tileSize);
    return px>=0&&py>=0&&px<width&&py<height?heatStrength(data[py*width+px]):0;
  };
}
