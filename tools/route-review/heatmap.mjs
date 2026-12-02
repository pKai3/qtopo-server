import {trailTiles} from './trails.mjs';
import {heatmapURL} from './heatmap-options.mjs';
export const HEATMAP_URL=heatmapURL('all','bluered');
export const HEATMAP_ZOOM=15;
// Travel starts with displayed opacity. Preserve the former departure boundary
// when no width boost applies; slope exceptions always use raw opacity only.
export const HEATMAP_TRACE_THRESHOLD=Math.cbrt(.1);
export const HEATMAP_STRONG_THRESHOLD=Math.cbrt(.85);
export const HEATMAP_REFERENCE_WIDTH_PIXELS=4;
// The supplied bluered tiles encode increasing visual strength in alpha.
// This is relative displayed intensity, not an activity count or ground truth.
export function heatStrength(alpha){return alpha/255;}
// Sharpen only the transverse centre estimate; faint traces still receive the
// full linear travel discount, independently of whether a core is inferred.
export function heatCenterStrength(alpha){return (alpha/255)**3;}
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

// Analyse one transverse peak, bounded by its neighbouring valleys so nearby
// switchback arms are not pooled. Linear opacity mass / four reference pixels
// estimates trace strength; relative height above the local background keeps
// the halo weaker than its core. Uniform blobs receive no width boost. Cubed
// opacity is used only to locate the existing centre and choose the cross-axis.
// Both results share a lazy two-byte/pixel cache and reusable scratch arrays.
export function heatmapTraceSamplers(heat) {
  const raw=heatmapSampler(heat);
  if(!heat)return {raw,travel:raw,center:raw,hasHeat:false};
  const {minX,minY,columns,rows,tileSize,data,z}=heat,width=columns*tileSize,height=rows*tileSize;
  let hasHeat=false;
  for(let i=0;i<data.length;i++)if(data[i]){hasHeat=true;break;}
  if(!hasHeat)return {raw,travel:raw,center:()=>0,hasHeat:false};
  const cache=new Uint16Array(data.length),strengths=Array.from({length:256},(_,a)=>heatStrength(a));
  const centreStrengths=Array.from({length:256},(_,a)=>heatCenterStrength(a));
  const axes=[[1,0],[0,1],[Math.SQRT1_2,Math.SQRT1_2],[Math.SQRT1_2,-Math.SQRT1_2]],radius=12;
  const values=new Float64Array(radius*2+3),centreValues=new Float64Array(values.length);
  const smooth=new Float64Array(radius*2+1),linear=new Float64Array(smooth.length);
  function score(x,y) {
    if(x<0||y<0||x>=width||y>=height)return 1;
    const index=y*width+x;if(cache[index])return cache[index];
    if(!data[index]){cache[index]=1;return 1;}
    let bestRank=Infinity,bestCenter=0,bestTravel=0;
    for(const [vx,vy]of axes) {
      let complete=true;
      for(let i=0;i<values.length;i++){
        const px=Math.round(x+(i-radius-1)*vx),py=Math.round(y+(i-radius-1)*vy);
        // Missing context beyond the image is unknown, not a zero-heat valley.
        if(px<0||py<0||px>=width||py>=height){complete=false;break;}
        const a=data[py*width+px];
        values[i]=strengths[a];centreValues[i]=centreStrengths[a];
      }
      if(!complete)continue;
      for(let i=0;i<smooth.length;i++){
        smooth[i]=(centreValues[i]+2*centreValues[i+1]+centreValues[i+2])/4;
        linear[i]=(values[i]+2*values[i+1]+values[i+2])/4;
      }
      let peak=-1;
      for(let i=1;i<smooth.length-1;i++) {
        if(smooth[i]<smooth[i-1])continue;
        let last=i;while(last+1<smooth.length&&smooth[last+1]===smooth[i])last++;
        if(last<smooth.length-1&&smooth[i]>smooth[last+1]){
          const candidate=Math.round((i+last)/2);
          if(peak<0||Math.abs(candidate-radius)<Math.abs(peak-radius))peak=candidate;
        }
        i=last;
      }
      if(peak<0)continue;
      let left=peak,right=peak;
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
      if(rank<bestRank){
        bestRank=rank;bestCenter=Math.min(2,Math.max(0,Math.abs(mean)-.35)/Math.max(1,spread));
        const background=Math.max(linear[left],linear[right]),peakHeight=linear[peak]-background;
        let opacityMass=0;
        for(let i=left;i<=right;i++)opacityMass+=Math.max(0,linear[i]-background);
        const relativePeak=contains&&peakHeight>0?Math.min(1,Math.max(0,linear[radius]-background)/peakHeight):0;
        bestTravel=Math.min(1,opacityMass/HEATMAP_REFERENCE_WIDTH_PIXELS*relativePeak);
      }
    }
    const travel=Math.max(data[index],Math.round(255*bestTravel));
    const centre=travel/255>=HEATMAP_TRACE_THRESHOLD?bestCenter:0;
    cache[index]=(travel<<8)|(1+Math.round(127*centre));return cache[index];
  }
  const world=2*Math.PI*6378137,scale=2**z*tileSize/world;
  const centerScore=(x,y)=>((score(x,y)&255)-1)/127;
  const center=(x,y)=>{
    const px=(x+world/2)*scale-minX*tileSize-.5,py=(world/2-y)*scale-minY*tileSize-.5;
    const ix=Math.floor(px),iy=Math.floor(py),fx=px-ix,fy=py-iy;
    return centerScore(ix,iy)*(1-fx)*(1-fy)+centerScore(ix+1,iy)*fx*(1-fy)+centerScore(ix,iy+1)*(1-fx)*fy+centerScore(ix+1,iy+1)*fx*fy;
  };
  const travel=(x,y)=>{
    const px=Math.floor((x+world/2)*scale-minX*tileSize),py=Math.floor((world/2-y)*scale-minY*tileSize);
    return (score(px,py)>>>8)/255;
  };
  return {raw,travel,center,hasHeat:true};
}
export function heatmapCenterSampler(heat){return heatmapTraceSamplers(heat).center;}
