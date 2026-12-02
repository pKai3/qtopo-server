import {trailTiles} from './trails.mjs';
import {heatmapURL} from './heatmap-options.mjs';
// Blue–red removes low-intensity traces before we receive the image. Purple,
// orange, hot and gray retain the same faint pixels/alpha; use one stable
// palette for routing, independently of the user's display colour.
export const HEATMAP_INPUT_COLOR='purple';
export const HEATMAP_URL=heatmapURL('all',HEATMAP_INPUT_COLOR);
export const HEATMAP_ZOOM=15;
// Travel starts with displayed opacity. Preserve the former departure boundary
// when no width boost applies; slope exceptions always use raw opacity only.
export const HEATMAP_TRACE_THRESHOLD=Math.cbrt(.1);
export const HEATMAP_STRONG_THRESHOLD=Math.cbrt(.85);
export const HEATMAP_REFERENCE_WIDTH_PIXELS=4;
// Eight native-pixel search steps are about 17 m in QLD; even including
// integer-pixel rounding the connection stays below 24 m on the ground.
// Inferred pixels never become anchors, so repeated sampling cannot grow gaps.
export const HEATMAP_MAX_GAP_PIXELS=8;
// The supplied purple tiles encode increasing visual strength in alpha.
// This is relative displayed intensity, not an activity count or ground truth.
export function heatStrength(alpha){return alpha/255;}
// Sharpen only the transverse centre estimate; faint traces still receive the
// full linear travel discount, independently of whether a core is inferred.
export function heatCenterStrength(alpha){return (alpha/255)**3;}
export async function fetchHeatmap(bounds,{signal,onProgress=()=>{},activity='all'}={}) {
  const template=heatmapURL(activity,HEATMAP_INPUT_COLOR);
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
// Short gaps/dips are joined only between raw-supported, direction-aligned
// trace ends. Raw input remains unchanged, including for slope exceptions.
// Results share a lazy two-byte/pixel cache and reusable scratch arrays.
// Following optionally adds one byte for local tangent and half-pixel offset;
// it never changes the cached travel/centre values or raw slope exceptions.
export function heatmapTraceSamplers(heat,{directions=false}={}) {
  const raw=heatmapSampler(heat);
  if(!heat)return {raw,travel:raw,center:raw,direction:()=>-1,hasHeat:false};
  const {minX,minY,columns,rows,tileSize,data,z}=heat,width=columns*tileSize,height=rows*tileSize;
  let hasHeat=false;
  for(let i=0;i<data.length;i++)if(data[i]){hasHeat=true;break;}
  if(!hasHeat)return {raw,travel:raw,center:()=>0,direction:()=>-1,hasHeat:false};
  const cache=new Uint16Array(data.length),strengths=Array.from({length:256},(_,a)=>heatStrength(a));
  const directionCache=directions?new Uint8Array(data.length):null;
  const centreStrengths=Array.from({length:256},(_,a)=>heatCenterStrength(a));
  const axes=[[1,0],[0,1],[Math.SQRT1_2,Math.SQRT1_2],[Math.SQRT1_2,-Math.SQRT1_2]],radius=12;
  const values=new Float64Array(radius*2+3),centreValues=new Float64Array(values.length);
  const smooth=new Float64Array(radius*2+1),linear=new Float64Array(smooth.length);
  // Small direct-mapped raw-analysis cache: 32 KiB, independent of study area.
  // It avoids recalculating anchor geometry without another byte per pixel.
  const baseKeys=new Uint32Array(4096),baseValues=new Uint32Array(4096);
  // Skip the continuity scan over empty terrain and unchanged plateaus. One
  // byte per 32×32 block adds at most 128 KiB for the largest supported study.
  const blockSize=32,blockColumns=Math.ceil(width/blockSize),blockMax=new Uint8Array(blockColumns*Math.ceil(height/blockSize));
  for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
    const block=(y>>>5)*blockColumns+(x>>>5),a=data[y*width+x];
    if(a>blockMax[block])blockMax[block]=a;
  }
  const inside=(x,y)=>x>=0&&y>=0&&x<width&&y<height;
  function baseScore(x,y) {
    if(!inside(x,y))return (5<<16)|1;
    const index=y*width+x,slot=index&4095;
    if(baseKeys[slot]===index+1)return baseValues[slot];
    if(!data[index])return (5<<16)|1;
    let bestRank=Infinity,bestCenter=0,bestTravel=0,bestDirection=5,validAxes=0,minSpread=Infinity,maxSpread=0;
    for(let axisIndex=0;axisIndex<axes.length;axisIndex++) {
      const [vx,vy]=axes[axisIndex];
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
      if(contains){validAxes++;minSpread=Math.min(minSpread,spread);maxSpread=Math.max(maxSpread,spread);}
      const rank=spread+(contains?0:radius+Math.abs(mean));
      if(rank<bestRank){
        bestRank=rank;bestCenter=Math.min(2,Math.max(0,Math.abs(mean)-.35)/Math.max(1,spread));
        bestDirection=contains?(Math.min(31,Math.round(Math.abs(mean)*2))<<3)|(axisIndex+1):5;
        const background=Math.max(linear[left],linear[right]),peakHeight=linear[peak]-background;
        let opacityMass=0;
        for(let i=left;i<=right;i++)opacityMass+=Math.max(0,linear[i]-background);
        const relativePeak=contains&&peakHeight>0?Math.min(1,Math.max(0,linear[radius]-background)/peakHeight):0;
        bestTravel=Math.min(1,opacityMass/HEATMAP_REFERENCE_WIDTH_PIXELS*relativePeak);
      }
    }
    const travel=Math.max(data[index],Math.round(255*bestTravel));
    const centre=travel/255>=HEATMAP_TRACE_THRESHOLD?bestCenter:0;
    // An isolated roughly round patch has no preferred tangent. It may keep
    // its raw/width utility, but cannot serve as evidence for a new connector.
    const traceAxis=(bestDirection&7)!==5&&(validAxes<4||maxSpread>minSpread*1.25);
    const result=(traceAxis?1<<24:0)|(bestDirection<<16)|(travel<<8)|(1+Math.round(127*centre));
    baseKeys[slot]=index+1;baseValues[slot]=result;return result;
  }
  const tangents=Array.from({length:8},(_,i)=>[Math.cos(i*Math.PI/8),Math.sin(i*Math.PI/8)]);
  const maxSide=HEATMAP_MAX_GAP_PIXELS-1;
  function aligned(value,vx,vy) {
    const axis=((value>>>16)&7)-1;
    return !!(value&(1<<24))&&axis>=0&&axis<axes.length&&Math.abs(vx*axes[axis][0]+vy*axes[axis][1])<=.500001;
  }
  function anchor(x,y,vx,vy,sign,current) {
    let best=null,bestAlpha=current;
    for(let d=1;d<=maxSide;d++) {
      const px=Math.round(x+sign*d*vx),py=Math.round(y+sign*d*vy);
      if(!inside(px,py))return null;
      const alpha=data[py*width+px];
      if(alpha>bestAlpha){bestAlpha=alpha;best={x:px,y:py,d};}
    }
    if(!best)return null;
    // Raster stair-steps can make a farther pixel one alpha unit stronger;
    // at the very end of a diagonal trace they can also skew its normal.
    // Prefer the nearest comparable support with a reliable aligned tangent.
    let value=0;best=null;
    for(let d=1;d<=maxSide;d++) {
      const px=Math.round(x+sign*d*vx),py=Math.round(y+sign*d*vy),alpha=data[py*width+px];
      if(alpha<=current||alpha<bestAlpha*.8)continue;
      value=baseScore(px,py);
      if(aligned(value,vx,vy)){best={x:px,y:py,d};bestAlpha=alpha;break;}
    }
    if(!best)return null;
    // Require continuation beyond both ends, allowing one pixel of bend.
    // A transverse jump between parallel arms fails the tangent check.
    let supported=0,far=null;
    for(let d=1;d<=3;d++) {
      let bestPoint=null,alpha=0;
      for(let offset=-1;offset<=1;offset++) {
        const px=Math.round(best.x+sign*d*vx-offset*vy),py=Math.round(best.y+sign*d*vy+offset*vx);
        if(!inside(px,py))continue;
        const a=data[py*width+px];
        if(a>alpha){alpha=a;bestPoint={x:px,y:py};}
      }
      if(alpha>=bestAlpha*.5){supported++;far=bestPoint;}
    }
    if(supported<2||!far||!aligned(baseScore(far.x,far.y),vx,vy))return null;
    return {...best,value};
  }
  function score(x,y) {
    if(!inside(x,y))return 1;
    const index=y*width+x;if(cache[index])return cache[index];
    let result=baseScore(x,y),travel=(result>>>8)&255;
    const current=data[index];
    let nearbyMaximum=current;
    for(let by=Math.max(0,(y-maxSide)>>5);by<=Math.min((height-1)>>5,(y+maxSide)>>5);by++)
      for(let bx=Math.max(0,(x-maxSide)>>5);bx<=Math.min((width-1)>>5,(x+maxSide)>>5);bx++)nearbyMaximum=Math.max(nearbyMaximum,blockMax[by*blockColumns+bx]);
    if(travel<255&&nearbyMaximum>current)for(const [vx,vy] of tangents) {
      // Cheap raw evidence before computing either anchor's cross-section.
      let a=0,b=0;
      for(let d=1;d<=maxSide;d++) {
        const ax=Math.round(x-d*vx),ay=Math.round(y-d*vy),bx=Math.round(x+d*vx),by=Math.round(y+d*vy);
        if(inside(ax,ay))a=Math.max(a,data[ay*width+ax]);
        if(inside(bx,by))b=Math.max(b,data[by*width+bx]);
      }
      if(Math.min(a,b)<=current)continue;
      const left=anchor(x,y,vx,vy,-1,current),right=anchor(x,y,vx,vy,1,current);
      if(!left||!right||left.d+right.d>HEATMAP_MAX_GAP_PIXELS)continue;
      const candidate=Math.min((left.value>>>8)&255,(right.value>>>8)&255);
      if(candidate<=travel)continue;
      travel=candidate;
      const centre=travel/255>=HEATMAP_TRACE_THRESHOLD?Math.round(((left.value&255)*right.d+(right.value&255)*left.d)/(left.d+right.d)):1;
      const direction=(left.d<=right.d?left.value:right.value)>>>16;
      result=(direction<<16)|(travel<<8)|centre;
    }
    if(directionCache)directionCache[index]=result>>>16;
    cache[index]=result&65535;return cache[index];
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
  const direction=(x,y)=>{
    if(!directionCache)return -1;
    const px=Math.floor((x+world/2)*scale-minX*tileSize),py=Math.floor((world/2-y)*scale-minY*tileSize);
    if(px<0||py<0||px>=width||py>=height)return -1;
    score(px,py);const value=directionCache[py*width+px]&7;return value>=1&&value<=4?value-1:-1;
  };
  const offset=(x,y)=>{
    if(direction(x,y)<0)return Infinity;
    const px=Math.floor((x+world/2)*scale-minX*tileSize),py=Math.floor((world/2-y)*scale-minY*tileSize);
    return (directionCache[py*width+px]>>>3)*.5/scale;
  };
  return {raw,travel,center,direction,offset,hasHeat:true,pixelGrid:{x:minX*tileSize/scale-world/2,y:world/2-minY*tileSize/scale,size:1/scale}};
}
export function heatmapCenterSampler(heat){return heatmapTraceSamplers(heat).center;}
