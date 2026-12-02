import {trailTiles} from './trails.mjs';
import {heatmapURL} from './heatmap-options.mjs';
export const HEATMAP_URL=heatmapURL('all','bluered');
export const HEATMAP_ZOOM=15;
export const HEATMAP_TRACE_THRESHOLD=.1;
// The supplied bluered tiles encode increasing visual strength in alpha.
// This is relative displayed intensity, not an activity count or ground truth.
export function heatStrength(alpha){return (alpha/255)**3;}
export async function fetchHeatmap(bounds,{signal,onProgress=()=>{},activity='all'}={}) {
  const template=heatmapURL(activity,'bluered');
  const tiles=trailTiles(bounds,HEATMAP_ZOOM),tileSize=512;
  if(tiles.length>512)throw new Error('Heatmap routing is limited to 512 tiles per study.');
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
  if(z!==HEATMAP_ZOOM||tileSize!==512||![minX,minY,columns,rows].every(Number.isInteger)||minX<0||minY<0||columns<1||rows<1||minX+columns>2**z||minY+rows>2**z||columns*rows>512||!(data instanceof Uint8Array)||data.length!==width*height)throw new Error('Invalid routing heatmap');
  const world=2*Math.PI*6378137,scale=2**z*tileSize/world;
  return (x,y)=>{
    const px=Math.floor((x+world/2)*scale-minX*tileSize),py=Math.floor((world/2-y)*scale-minY*tileSize);
    return px>=0&&py>=0&&px<width&&py<height?heatStrength(data[py*width+px]):0;
  };
}

// A local transverse centre, not the centroid of neighbouring switchback arms.
// Each cross-section stops at its first valley before weighting one peak. The
// narrowest usable section estimates the direction across the trace; uniform
// blobs carry no invented centre. Cache pixel scores and interpolate smoothly.
export function heatmapCenterSampler(heat) {
  if(!heat)return ()=>0;
  heatmapSampler(heat);
  const {minX,minY,columns,rows,tileSize,data,z}=heat,width=columns*tileSize,height=rows*tileSize;
  const cache=new Uint8Array(data.length),strengths=Array.from({length:256},(_,a)=>heatStrength(a));
  const axes=[[1,0],[0,1],[Math.SQRT1_2,Math.SQRT1_2],[Math.SQRT1_2,-Math.SQRT1_2]],radius=12;
  const strength=(x,y)=>x>=0&&y>=0&&x<width&&y<height?strengths[data[y*width+x]]:0;
  function score(x,y) {
    if(x<0||y<0||x>=width||y>=height)return 0;
    const index=y*width+x;if(cache[index])return (cache[index]-1)/127;
    if(strengths[data[index]]<HEATMAP_TRACE_THRESHOLD){cache[index]=1;return 0;}
    let best=null;
    for(const [vx,vy]of axes) {
      const values=Array.from({length:radius*2+3},(_,i)=>strength(Math.round(x+(i-radius-1)*vx),Math.round(y+(i-radius-1)*vy)));
      const smooth=values.slice(1,-1).map((v,i)=>(values[i]+2*v+values[i+2])/4);
      const peaks=[];
      for(let i=1;i<smooth.length-1;i++) {
        if(smooth[i]<smooth[i-1])continue;
        let last=i;while(last+1<smooth.length&&smooth[last+1]===smooth[i])last++;
        if(last<smooth.length-1&&smooth[i]>smooth[last+1])peaks.push(Math.round((i+last)/2));
        i=last;
      }
      peaks.sort((a,b)=>Math.abs(a-radius)-Math.abs(b-radius));
      if(!peaks.length)continue;
      const peak=peaks[0];let left=peak,right=peak;
      while(left>0&&smooth[left-1]<=smooth[left])left--;
      while(right+1<smooth.length&&smooth[right+1]<=smooth[right])right++;
      const floor=Math.max(smooth[left],smooth[right]),prominence=smooth[peak]-floor;
      if(prominence<.15*smooth[peak])continue;
      let mass=0,moment=0,second=0;
      for(let i=left;i<=right;i++){const w=Math.max(0,smooth[i]-floor),t=i-radius;mass+=w;moment+=w*t;second+=w*t*t;}
      if(!mass)continue;
      const mean=moment/mass,spread=Math.sqrt(Math.max(0,second/mass-mean*mean));
      const contains=left<=radius&&right>=radius;
      const rank=spread+(contains?0:radius+Math.abs(mean));
      if(!best||rank<best.rank)best={rank,value:Math.min(2,Math.max(0,Math.abs(mean)-.35)/Math.max(1,spread))};
    }
    cache[index]=1+Math.round(127*(best?.value??0));return (cache[index]-1)/127;
  }
  const world=2*Math.PI*6378137,scale=2**z*tileSize/world;
  return (x,y)=>{
    const px=(x+world/2)*scale-minX*tileSize-.5,py=(world/2-y)*scale-minY*tileSize-.5;
    const ix=Math.floor(px),iy=Math.floor(py),fx=px-ix,fy=py-iy;
    return score(ix,iy)*(1-fx)*(1-fy)+score(ix+1,iy)*fx*(1-fy)+score(ix,iy+1)*(1-fx)*fy+score(ix+1,iy+1)*fx*fy;
  };
}
