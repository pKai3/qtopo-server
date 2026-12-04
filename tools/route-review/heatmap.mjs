import {trailTiles} from './trails.mjs';
import {heatmapURL,isHeatmapRevision} from './heatmap-options.mjs';
// Blue–red removes low-intensity traces before we receive the image. Purple,
// orange, hot and gray retain the same faint pixels/alpha; use one stable
// palette for routing, independently of the user's display colour.
export const HEATMAP_INPUT_COLOR='purple';
export const HEATMAP_URL=heatmapURL('all',HEATMAP_INPUT_COLOR);
export const HEATMAP_ZOOM=15;
// Recognition is separate from travel intensity. v20's scalar tiles retain
// meaningful lines at the lowest nonzero byte; v19 uses a modest 10% cutoff.
export const HEATMAP_TRACE_THRESHOLD=.1;
export const heatmapTraceThreshold=source=>source==='global-v20'?0:HEATMAP_TRACE_THRESHOLD;
export const isHeatmapTrace=(strength,source)=>strength>0&&strength>=heatmapTraceThreshold(source);
// Keep the existing centre-cost eligibility separate: recognising a faint
// line must not introduce a new additive penalty on its shoulders.
export const HEATMAP_CENTER_THRESHOLD=Math.cbrt(.1);
export const HEATMAP_STRONG_THRESHOLD=Math.cbrt(.85);
export const HEATMAP_REFERENCE_WIDTH_PIXELS=4;
export const HEATMAP_CENTER_FREE_METRES=5;
// Sixteen native-pixel search steps are about 34 m in QLD. Both raw ends
// must have aligned outward continuation and no continued line into the gap.
// Inferred pixels never become anchors, so repeated sampling cannot grow gaps.
export const HEATMAP_MAX_GAP_PIXELS=16;
// Accumulate evidence along an existing narrow ridge, not across its halo.
// This bounded raw-only walk distinguishes a sustained faint line from a dot.
export const HEATMAP_SUPPORT_PIXELS=16;
// The supplied purple tiles encode increasing visual strength in alpha.
// This is relative displayed intensity, not an activity count or ground truth.
export function heatStrength(alpha){return alpha/255;}
// Sharpen only the transverse centre estimate; faint traces still receive the
// full linear travel discount, independently of whether a core is inferred.
export function heatCenterStrength(alpha){return (alpha/255)**3;}
export async function fetchHeatmap(bounds,{signal,onProgress=()=>{},activity='all',source='global',revision='',fetchImpl=fetch}={}) {
  const template=heatmapURL(activity,HEATMAP_INPUT_COLOR,source,revision);
  const tiles=trailTiles(bounds,HEATMAP_ZOOM),tileSize=512;
  if(tiles.length>512)throw new Error('Heatmap routing is limited to 512 tiles per study.');
  const minX=Math.min(...tiles.map(t=>t.x)),minY=Math.min(...tiles.map(t=>t.y));
  const columns=Math.max(...tiles.map(t=>t.x))-minX+1,rows=Math.max(...tiles.map(t=>t.y))-minY+1;
  const width=columns*tileSize,data=new Uint8Array(width*rows*tileSize);
  let next=0,done=0,missing=0,loadedRevision;
  await Promise.all(Array.from({length:Math.min(8,tiles.length)},async()=>{
    while(next<tiles.length){
      const t=tiles[next++],url=template.replace('{z}',t.z).replace('{x}',t.x).replace('{y}',t.y);
      const response=await fetchImpl(url,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(25000)]):AbortSignal.timeout(25000)});
      if(response.status===404&&source!=='global')throw new Error('Selected Strava heatmap source is unavailable. Reload the map or choose another source.');
      if(!response.ok&&response.status!==404)throw new Error('Strava heatmap could not load. Retry or disable heatmap routing.');
      const returnedSource=response.headers.get('X-QTopo-Heatmap-Source'),returnedRevision=response.headers.get('X-QTopo-Heatmap-Revision');
      // Pin every tile, including empty tiles, to one actual source revision.
      // Unversioned global URLs remain compatible with older public servers.
      if(returnedSource||returnedRevision) {
        if(returnedSource!==source||!returnedRevision||!isHeatmapRevision(returnedRevision)||(revision&&returnedRevision!==revision))throw new Error('Strava heatmap source changed while loading. Reload the map and retry.');
      } else if(source!=='global'||revision)throw new Error('Strava heatmap source identity is unavailable. Reload the map and retry.');
      const tileRevision=returnedRevision||'';
      if(loadedRevision!==undefined&&loadedRevision!==tileRevision)throw new Error('Strava heatmap source changed while loading. Reload the map and retry.');
      loadedRevision=tileRevision;
      if(response.status===404||response.status===204||response.headers.get('X-QTopo-Empty')==='1'){missing++;onProgress(++done,tiles.length);continue;}
      const bitmap=await createImageBitmap(await response.blob());
      try{
        if(![256,512].includes(bitmap.width)||bitmap.height!==bitmap.width)throw new Error('Unexpected heatmap tile dimensions');
        const canvas=new OffscreenCanvas(tileSize,tileSize),ctx=canvas.getContext('2d',{willReadFrequently:true});
        ctx.imageSmoothingEnabled=false;ctx.drawImage(bitmap,0,0,tileSize,tileSize);
        const pixels=ctx.getImageData(0,0,tileSize,tileSize).data;
        if(source!=='global') {
          let opaque=true,black=true;
          for(let i=0;i<pixels.length;i+=4){if(pixels[i+3]!==255)opaque=false;if(pixels[i]||pixels[i+1]||pixels[i+2])black=false;}
          // Personal proxies use an opaque black PNG for missing=empty. Its
          // alpha is not a maximum-strength track across the entire tile.
          if(opaque&&black){missing++;onProgress(++done,tiles.length);continue;}
        }
        for(let y=0;y<tileSize;y++)for(let x=0;x<tileSize;x++)data[((t.y-minY)*tileSize+y)*width+(t.x-minX)*tileSize+x]=pixels[(y*tileSize+x)*4+3];
      }finally{bitmap.close();}
      onProgress(++done,tiles.length);
    }
  }));
  return {z:HEATMAP_ZOOM,minX,minY,columns,rows,tileSize,data,missing,total:tiles.length,activity,source,revision:loadedRevision??revision};
}
export function heatmapSampler(heat) {
  if(!heat)return ()=>0;
  const {z,minX,minY,columns,rows,tileSize,data}=heat,width=columns*tileSize,height=rows*tileSize;
  if(z!==HEATMAP_ZOOM||tileSize!==512||![minX,minY,columns,rows].every(Number.isInteger)||minX<0||minY<0||columns<1||rows<1||minX+columns>2**z||minY+rows>2**z||columns*rows>512||!(data instanceof Uint8Array)||data.length!==width*height)throw new Error('Invalid routing heatmap');
  const excluded=heat.excludedPixels;
  if(excluded!==undefined&&(!(excluded instanceof Uint8Array)||excluded.length!==Math.ceil(data.length/8)))throw new Error('Invalid heatmap road exclusion mask');
  const world=2*Math.PI*6378137,scale=2**z*tileSize/world;
  return (x,y)=>{
    const px=Math.floor((x+world/2)*scale-minX*tileSize),py=Math.floor((world/2-y)*scale-minY*tileSize);
    if(px<0||py<0||px>=width||py>=height)return 0;
    const index=py*width+px;
    return excluded&&(excluded[index>>>3]&(1<<(index&7)))?0:heatStrength(data[index]);
  };
}

// Analyse one transverse peak, bounded by its neighbouring valleys so nearby
// switchback arms are not pooled. Linear opacity mass / four reference pixels
// estimates trace strength; relative height above the local background keeps
// the halo weaker than its core. Uniform blobs receive no width boost. Cubed
// opacity is used only to locate the existing centre and choose the cross-axis.
// Narrow ridges also accumulate evidence along their raw-connected length,
// independently of width. This makes sustained faint strands usable without
// boosting isolated speckles or turning inferred connectors into evidence.
// Thin coherent traces gain a one-pixel shoulder so a raster line between
// routing samples remains usable. Its centre stays cheaper than the shoulder.
// Short gaps/dips are joined only between raw-supported, direction-aligned
// trace ends. Raw input remains unchanged, including for slope exceptions.
// Results share a lazy two-byte/pixel cache and reusable scratch arrays.
// Following optionally adds one byte for local tangent and half-pixel offset;
// it never changes the cached travel/centre values or raw slope exceptions.
export function heatmapTraceSamplers(heat,{directions=false,processing='processed'}={}) {
  if(!['original','processed'].includes(processing))throw new Error('Unknown heatmap processing mode');
  // v20 is a scalar source with different radiometry. The legacy width/ridge
  // processor is calibrated for v19; retain original intensity for v20.
  const processed=processing==='processed'&&heat?.source!=='global-v20';
  const raw=heatmapSampler(heat);
  if(!heat)return {raw,travel:raw,center:raw,direction:()=>-1,hasHeat:false};
  const {minX,minY,columns,rows,tileSize,data,z}=heat,width=columns*tileSize,height=rows*tileSize;
  const excluded=heat.excludedPixels;
  const excludedAt=(x,y)=>excluded&&x>=0&&y>=0&&x<width&&y<height&&(excluded[(y*width+x)>>>3]&(1<<((y*width+x)&7)));
  function crossesExclusion(a,b) {
    const dx=b.x-a.x,dy=b.y-a.y,sx=Math.sign(dx),sy=Math.sign(dy);
    let x=a.x,y=a.y;
    const stepX=dx?1/Math.abs(dx):Infinity,stepY=dy?1/Math.abs(dy):Infinity;
    let tx=stepX*.5,ty=stepY*.5;
    while(true) {
      if(excludedAt(x,y))return true;
      const next=Math.min(tx,ty);if(next>1)return false;
      const crossX=tx<=next+1e-12,crossY=ty<=next+1e-12;
      // A diagonal touching a marked cell corner cannot bridge that barrier.
      if(crossX&&crossY&&(excludedAt(x+sx,y)||excludedAt(x,y+sy)))return true;
      if(crossX){x+=sx;tx+=stepX;}if(crossY){y+=sy;ty+=stepY;}
    }
  }
  let hasHeat=false;
  for(let i=0;i<data.length;i++)if(data[i]){hasHeat=true;break;}
  if(!hasHeat)return {raw,travel:raw,center:()=>0,direction:()=>-1,hasHeat:false};
  const cache=new Uint16Array(data.length),strengths=Array.from({length:256},(_,a)=>heatStrength(a));
  const directionCache=directions?new Uint8Array(data.length):null;
  const centreStrengths=Array.from({length:256},(_,a)=>heatCenterStrength(a));
  const axes=[[1,0],[0,1],[Math.SQRT1_2,Math.SQRT1_2],[Math.SQRT1_2,-Math.SQRT1_2]],radius=12;
  const values=new Float64Array(radius*2+3),centreValues=new Float64Array(values.length);
  const smooth=new Float64Array(radius*2+1),linear=new Float64Array(smooth.length);
  const localSeen=new Uint8Array(81),localQueue=new Uint8Array(81);
  // Fixed direct-mapped raw-analysis cache: 256 KiB, independent of study area.
  // It avoids recalculating anchor geometry without another byte per pixel.
  const baseKeys=new Uint32Array(32768),baseValues=new Uint32Array(32768);
  // Fixed 256 KiB geometry cache, not additional storage per heat pixel. Keep
  // signed offsets/widths so the free zone is applied at the actual query
  // position, rather than interpolating positive costs into the free zone.
  const baseMeans=new Float32Array(32768),baseSpreads=new Float32Array(32768);
  const world=2*Math.PI*6378137,scale=2**z*tileSize/world;
  const groundPixel=y=>6371008.8/6378137/Math.cosh((world/2-(minY*tileSize+y+.5)/scale)/6378137)/scale;
  // Skip the continuity scan over empty terrain and unchanged plateaus. One
  // byte per 32×32 block adds at most 128 KiB for the largest supported study.
  const blockSize=32,blockColumns=Math.ceil(width/blockSize),blockMax=new Uint8Array(blockColumns*Math.ceil(height/blockSize));
  for(let y=0;y<height;y++)for(let x=0;x<width;x++) {
    const block=(y>>>5)*blockColumns+(x>>>5),a=data[y*width+x];
    if(a>blockMax[block])blockMax[block]=a;
  }
  const inside=(x,y)=>x>=0&&y>=0&&x<width&&y<height;
  function ridgeSupport(x,y,vx,vy,alpha) {
    const originX=x,originY=y,minimum=Math.max(4,alpha*.25);
    let length=0,mass=0;
    for(let step=0;step<HEATMAP_SUPPORT_PIXELS;step++) {
      let best=null,rank=0;
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++) {
        if(!dx&&!dy||!inside(x+dx,y+dy))continue;
        const distance=Math.hypot(dx,dy),alignment=(dx*vx+dy*vy)/distance;
        if(alignment<.5)continue;
        const a=data[(y+dy)*width+x+dx];if(a<minimum)continue;
        const candidate=a*(.5+.5*alignment);
        if(candidate>rank){rank=candidate;best={dx,dy,distance,a};}
      }
      if(!best)break;
      x+=best.dx;y+=best.dy;
      // A ridge must retain transverse contrast. Broad blobs cannot supply
      // longitudinal support merely because their pixels happen to touch.
      const nx=-vy,ny=vx;
      const at=sign=>{
        const px=Math.round(x+sign*3*nx),py=Math.round(y+sign*3*ny);
        return inside(px,py)?data[py*width+px]:best.a;
      };
      if(best.a<=Math.min(at(-1),at(1))*1.2)break;
      length+=best.distance;mass+=best.a*best.distance;
      const tx=best.dx/best.distance,ty=best.dy/best.distance;
      const norm=Math.hypot(vx+tx,vy+ty);vx=(vx+tx)/norm;vy=(vy+ty)/norm;
      if(Math.hypot(x-originX,y-originY)<length*.65)break;
    }
    return {length,mass};
  }
  function baseScore(x,y) {
    if(!inside(x,y))return (5<<16)|1;
    // Mix the row bits: power-of-two tile widths otherwise evict the same
    // columns every few rows while examining opposite ends of a thin gap.
    const index=y*width+x,slot=(index^(index>>>15))&32767;
    if(baseKeys[slot]===index+1)return baseValues[slot];
    if(!data[index])return (5<<16)|1;
    let bestRank=Infinity,bestCenter=0,bestMean=0,bestSpread=0,bestTravel=0,bestDirection=5,validAxes=0,minSpread=Infinity,maxSpread=0;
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
        bestRank=rank;bestMean=mean;bestSpread=Math.max(1,spread);
        bestCenter=Math.min(2,Math.max(0,Math.abs(mean)-HEATMAP_CENTER_FREE_METRES/groundPixel(y))/bestSpread);
        bestDirection=contains?(Math.min(31,Math.round(Math.abs(mean)*2))<<3)|(axisIndex+1):5;
        const background=Math.max(linear[left],linear[right]),peakHeight=linear[peak]-background;
        let opacityMass=0;
        for(let i=left;i<=right;i++)opacityMass+=Math.max(0,linear[i]-background);
        const relativePeak=contains&&peakHeight>0?Math.min(1,Math.max(0,linear[radius]-background)/peakHeight):0;
        bestTravel=Math.min(1,opacityMass/HEATMAP_REFERENCE_WIDTH_PIXELS*relativePeak);
      }
    }
    let travel=processed?Math.max(data[index],Math.round(255*bestTravel)):data[index];
    // An isolated roughly round patch has no preferred tangent. It may keep
    // its raw/width utility, but cannot serve as evidence for a new connector.
    let traceAxis=(bestDirection&7)!==5&&(validAxes<4||maxSpread>minSpread*1.25),fineTangent=0;
    const thin=traceAxis&&minSpread<=1.25;
    if(thin) {
      // A one-pixel diagonal cuts every transverse axis in one pixel. Width
      // ties therefore cannot identify its tangent. Use the local raw trace's
      // principal direction, without letting an inferred shoulder vote.
      // Follow only this connected raw ridge. An adjacent parallel arm inside
      // the four-pixel window must not rotate the endpoint's measured tangent.
      let mass=0,mx=0,my=0,xx=0,xy=0,yy=0,next=0,count=1;
      localSeen.fill(0);localSeen[40]=1;localQueue[0]=40;
      while(next<count) {
        const local=localQueue[next++],dx=local%9-4,dy=Math.floor(local/9)-4;
        const w=centreStrengths[data[(y+dy)*width+x+dx]];
        mass+=w;mx+=w*dx;my+=w*dy;xx+=w*dx*dx;xy+=w*dx*dy;yy+=w*dy*dy;
        for(let sy=-1;sy<=1;sy++)for(let sx=-1;sx<=1;sx++) {
          const ax=dx+sx,ay=dy+sy;if(ax*ax+ay*ay>16||!inside(x+ax,y+ay))continue;
          const key=(ay+4)*9+ax+4;if(localSeen[key])continue;localSeen[key]=1;
          if(data[(y+ay)*width+x+ax]>=data[index]*.5)localQueue[count++]=key;
        }
      }
      xx-=mx*mx/mass;xy-=mx*my/mass;yy-=my*my/mass;
      const anisotropy=Math.hypot(xx-yy,2*xy),total=xx+yy;
      traceAxis=total>0&&anisotropy>total*.5;
      if(traceAxis) {
        const angle=.5*Math.atan2(2*xy,xx-yy),vx=Math.cos(angle),vy=Math.sin(angle);
        fineTangent=(Math.round(angle*32/Math.PI)+32)%32;
        let normal=0,alignment=Infinity;
        for(let i=0;i<axes.length;i++){const dot=Math.abs(vx*axes[i][0]+vy*axes[i][1]);if(dot<alignment){alignment=dot;normal=i;}}
        bestDirection=(bestDirection&248)|(normal+1);
        if(processed&&data[index]>=8) {
          const a=ridgeSupport(x,y,vx,vy,data[index]),b=ridgeSupport(x,y,-vx,-vy,data[index]);
          // Evidence comes from both directions on measured, connected pixels.
          // Its strength rises gradually with supported length and opacity;
          // neither an inferred gap nor a shoulder can seed another boost.
          if(Math.min(a.length,b.length)>=3) {
            const length=a.length+b.length,opacity=Math.min(data[index],(a.mass+b.mass)/length)/255;
            const evidence=1-Math.pow(1-opacity,1+Math.max(0,length-8)/1.5);
            travel=Math.max(travel,Math.round(255*evidence));
          }
        }
      }
    }
    // Below a few pixels wide, the transverse centre is under-resolved. The
    // shoulder's travel taper supplies centre preference; an extra distance
    // penalty would make a one-pixel sampling offset costlier than bare bush.
    const centre=!thin&&travel/255>=HEATMAP_CENTER_THRESHOLD?bestCenter:0;
    const result=(fineTangent<<26)|(traceAxis?1<<24:0)|(traceAxis&&thin?1<<25:0)|(bestDirection<<16)|(travel<<8)|(1+Math.round(127*centre));
    baseMeans[slot]=bestMean;baseSpreads[slot]=!thin&&travel/255>=HEATMAP_CENTER_THRESHOLD?bestSpread:0;
    baseKeys[slot]=index+1;baseValues[slot]=result;return result;
  }
  const tangents=Array.from({length:16},(_,i)=>[Math.cos(i*Math.PI/16),Math.sin(i*Math.PI/16)]);
  const fineTangents=Array.from({length:32},(_,i)=>[Math.cos(i*Math.PI/32),Math.sin(i*Math.PI/32)]);
  const maxSide=HEATMAP_MAX_GAP_PIXELS-1;
  const rays=tangents.map(([vx,vy])=>[-1,1].map(sign=>{
    const points=[],seen=new Set();
    for(let d=1;d<=maxSide;d++)for(const offset of [0,-.5,.5,-1,1]) {
      const dx=Math.round(sign*d*vx-offset*vy),dy=Math.round(sign*d*vy+offset*vx),key=dy*width+dx;
      if(seen.has(key))continue;seen.add(key);points.push({dx,dy,index:key,d});
    }
    return {vx,vy,sign,points};
  }));
  function aligned(value,vx,vy) {
    const axis=((value>>>16)&7)-1;
    if(!(value&(1<<24))||axis<0||axis>=axes.length)return false;
    const [tx,ty]=tangent(value);
    return Math.abs(vx*tx+vy*ty)>=Math.cos(Math.PI/6)-1e-6;
  }
  function tangent(value) {
    if(value&(1<<25))return fineTangents[value>>>26];
    const [nx,ny]=axes[((value>>>16)&7)-1];return [-ny,nx];
  }
  function continuation(x,y,vx,vy,sign,alpha,steps=3) {
    let supported=0,far=null;
    for(let d=1;d<=steps;d++) {
      let bestPoint=null,strongest=0;
      for(let offset=-1;offset<=1;offset++) {
        const px=Math.round(x+sign*d*vx-offset*vy),py=Math.round(y+sign*d*vy+offset*vx);
        if(!inside(px,py))continue;
        const a=data[py*width+px];
        if(a>strongest){strongest=a;bestPoint={x:px,y:py};}
      }
      if(strongest>=alpha*.5){supported++;far=bestPoint;}
    }
    return supported>=2&&far&&aligned(baseScore(far.x,far.y),vx,vy);
  }
  function rawMaximum(x,y,index,points,interior) {
    let maximum=0;
    for(const point of points)if(interior||inside(x+point.dx,y+point.dy))maximum=Math.max(maximum,data[index+point.index]);
    return maximum;
  }
  function betweenArms(x,y,value,alpha) {
    const [vx,vy]=tangent(value);let left=0,right=0;
    // Widening must leave a cold separator between close parallel arms. In
    // the raster a diagonal one-pixel shoulder can otherwise touch the other
    // arm's shoulder, despite neither individual gap connector crossing it.
    for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++) {
      const across=dx*-vy+dy*vx,along=dx*vx+dy*vy;
      if(Math.abs(across)<.75||Math.abs(along)>1.5||dx*dx+dy*dy>10||!inside(x+dx,y+dy))continue;
      if(data[(y+dy)*width+x+dx]<alpha*.5||!aligned(baseScore(x+dx,y+dy),vx,vy))continue;
      const side=along<-.25?1:along>.25?2:0;
      if(across<0)left|=side;else right|=side;
      if(left===3&&right===3)return true;
    }
    return false;
  }
  function anchor(x,y,ray,current,bestAlpha) {
    const {vx,vy,sign,points}=ray;
    // Raster stair-steps can make a farther pixel one alpha unit stronger;
    // at the very end of a diagonal trace they can also skew its normal.
    // Prefer the nearest comparable support with a reliable aligned tangent.
    let value=0,best=null;
    for(const point of points) {
      const px=x+point.dx,py=y+point.dy;if(!inside(px,py))continue;
      const alpha=data[py*width+px];
      if(alpha<=current||alpha<bestAlpha*.8)continue;
      value=baseScore(px,py);
      if(aligned(value,vx,vy)){best={x:px,y:py,d:point.d};bestAlpha=alpha;break;}
    }
    if(!best)return null;
    // Check continuation along the endpoint's measured tangent. A proposed
    // connector can cut away from an intact slanted rail in just a few pixels;
    // probing along that connector would mistake the rail for a dead end.
    const [tx,ty]=tangent(value),outward=(tx*vx+ty*vy>=0?1:-1)*sign;
    if(!continuation(best.x,best.y,tx,ty,outward,bestAlpha))return null;
    // A long oblique ray may hit two intact parallel arms. Those are not
    // endpoints: their raw continuation towards the candidate vetoes a join.
    if(continuation(best.x,best.y,tx,ty,-outward,bestAlpha,Math.min(3,best.d-1)))return null;
    return {...best,value};
  }
  function shoulder(x,y,current) {
    let result=0,travel=current;
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++) {
      if(!dx&&!dy||!inside(x+dx,y+dy))continue;
      const alpha=data[(y+dy)*width+x+dx];if(alpha<=current)continue;
      const value=baseScore(x+dx,y+dy);if(!(value&(1<<25)))continue;
      const axis=((value>>>16)&7)-1,[vx,vy]=tangent(value);
      if(Math.abs(dx*vx+dy*vy)>.75)continue;
      if(!continuation(x+dx,y+dy,vx,vy,-1,alpha)||!continuation(x+dx,y+dy,vx,vy,1,alpha))continue;
      const distance=Math.hypot(dx,dy),candidate=Math.round(((value>>>8)&255)*(1-.12*distance));
      if(candidate<=travel)continue;
      if(betweenArms(x,y,value,alpha))continue;
      travel=candidate;
      const centre=1;
      const offset=Math.min(31,(value>>>19&31)+Math.round(2*distance));
      result=(((offset<<3)|(axis+1))<<16)|(travel<<8)|centre;
    }
    return result;
  }
  function score(x,y) {
    if(!inside(x,y)||excludedAt(x,y))return 1;
    const index=y*width+x;if(cache[index])return cache[index];
    let result=baseScore(x,y),travel=(result>>>8)&255;
    // Original input keeps the measured scalar unchanged. Transverse centre
    // and tangent analysis still supplies the separate centre/exit controls,
    // but no width/ridge boost, shoulder or gap fill changes travel strength.
    if(!processed) {
      if(directionCache)directionCache[index]=result>>>16;
      cache[index]=result&65535;return cache[index];
    }
    const current=data[index];
    const widened=shoulder(x,y,travel);
    if(widened){result=widened;travel=(widened>>>8)&255;}
    let nearbyMaximum=current;
    for(let by=Math.max(0,(y-maxSide)>>5);by<=Math.min((height-1)>>5,(y+maxSide)>>5);by++)
      for(let bx=Math.max(0,(x-maxSide)>>5);bx<=Math.min((width-1)>>5,(x+maxSide)>>5);bx++)nearbyMaximum=Math.max(nearbyMaximum,blockMax[by*blockColumns+bx]);
    const interior=x>maxSide&&y>maxSide&&x<width-maxSide-1&&y<height-maxSide-1;
    if(travel<255&&nearbyMaximum>current)for(const [leftRay,rightRay] of rays) {
      // Cheap raw evidence before computing either anchor's cross-section.
      const a=rawMaximum(x,y,index,leftRay.points,interior);if(a<=current)continue;
      const b=rawMaximum(x,y,index,rightRay.points,interior);
      if(Math.min(a,b)<=current)continue;
      const left=anchor(x,y,leftRay,current,a),right=anchor(x,y,rightRay,current,b);
      if(!left||!right||left.d+right.d>HEATMAP_MAX_GAP_PIXELS)continue;
      const dx=right.x-left.x,dy=right.y-left.y,length=Math.hypot(dx,dy);
      if(!length||length>HEATMAP_MAX_GAP_PIXELS+1||!aligned(left.value,dx/length,dy/length)||!aligned(right.value,dx/length,dy/length))continue;
      // An explicitly excluded road corridor is not a missing-pixel gap.
      // Never let the legacy connector infer heat across its marked cells.
      if(excluded&&crossesExclusion(left,right))continue;
      const distance=Math.abs((x-left.x)*dy-(y-left.y)*dx)/length;
      const candidate=Math.round(Math.min((left.value>>>8)&255,(right.value>>>8)&255)*(1-.12*distance));
      if(candidate<=travel)continue;
      if(betweenArms(x,y,left.value,Math.min(data[left.y*width+left.x],data[right.y*width+right.x])))continue;
      travel=candidate;
      const thin=(left.value&(1<<25))&&(right.value&(1<<25));
      const centre=!thin&&travel/255>=HEATMAP_CENTER_THRESHOLD?Math.min(255,Math.round(((left.value&255)*right.d+(right.value&255)*left.d)/(left.d+right.d)+127*.65*Math.max(0,distance-HEATMAP_CENTER_FREE_METRES/groundPixel(y)))):1;
      const nearest=left.d<=right.d?left.value:right.value;
      const direction=(nearest>>>16&7)|(Math.min(31,(nearest>>>19&31)+Math.round(2*distance))<<3);
      result=(direction<<16)|(travel<<8)|centre;
    }
    if(directionCache)directionCache[index]=result>>>16;
    cache[index]=result&65535;return cache[index];
  }
  const centerScore=(x,y)=>((score(x,y)&255)-1)/127;
  const center=(x,y)=>{
    if(excludedAt(Math.floor((x+world/2)*scale-minX*tileSize),Math.floor((world/2-y)*scale-minY*tileSize)))return 0;
    const px=(x+world/2)*scale-minX*tileSize-.5,py=(world/2-y)*scale-minY*tileSize-.5;
    const nx=Math.round(px),ny=Math.round(py);
    if(inside(nx,ny)&&data[ny*width+nx]) {
      const value=baseScore(nx,ny),axis=(value>>>16&7)-1,index=ny*width+nx,slot=(index^(index>>>15))&32767;
      if(axis>=0&&axis<axes.length&&baseSpreads[slot]>0) {
        const [vx,vy]=axes[axis],offset=Math.abs(baseMeans[slot]-(px-nx)*vx-(py-ny)*vy);
        return Math.min(2,Math.max(0,offset-HEATMAP_CENTER_FREE_METRES/groundPixel(py))/baseSpreads[slot]);
      }
    }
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
  return {raw,travel,center,direction,offset,isTrace:(x,y)=>isHeatmapTrace(travel(x,y),heat.source),hasHeat:true,pixelGrid:{x:minX*tileSize/scale-world/2,y:world/2-minY*tileSize/scale,size:1/scale}};
}
export function heatmapCenterSampler(heat){return heatmapTraceSamplers(heat).center;}
