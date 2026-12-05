// Numeric Sentinel-2 classifications only; rendered colour imagery is never
// interpreted as routing data. Nearest pixels and exact pixel-edge splits keep
// observations unchanged. Cloud and shadow estimates only replace vegetation uncertainty.
const R=6378137,WORLD=2*Math.PI*R,CLEAR=new Set([4,5,6]);
const clamp=value=>Math.max(0,Math.min(1,value));
const INF=1e20,ESTIMATABLE_GAP_CLASSES=[2,3,8,9,10];
const PATCH_MAX_SPAN=112,PATCH_MAX_METRES=1800,TILE_PIXELS=256**2,MIN_SHELL_PIXELS=12;
// Cast shadows can stretch along a valley without obscuring a broad area.
// Keep the previous area budget, but allow a longer connected footprint.
const SHADOW_MAX_SPAN=288,SHADOW_MAX_METRES=4000,SHADOW_MAX_PIXELS=PATCH_MAX_SPAN**2;
const shellRadius=span=>Math.ceil(span/3)+3;
const MAX_SHELL_CELLS=(SHADOW_MAX_SPAN+2*shellRadius(SHADOW_MAX_SPAN))**2;
const vegetationSignal=ndvi=>clamp((ndvi-.2)/.6);
const isEstimatableGap=(p,i)=>p[i+3]===255&&p[i]===0&&p[i+1]===0&&ESTIMATABLE_GAP_CLASSES.includes(p[i+2]);
// Exact squared Euclidean distance transform of a one-dimensional sampled
// field. Retains the nearest seed so margins inherit its water strength.
function distanceTransform(input,distances,nearest,vertices,breaks) {
  let k=-1;
  for(let q=0;q<input.length;q++) {
    if(input[q]>=INF)continue;
    let crossing=-Infinity;
    while(k>=0) {
      const p=vertices[k];crossing=((input[q]+q*q)-(input[p]+p*p))/(2*(q-p));
      if(crossing>breaks[k])break;k--;
    }
    vertices[++k]=q;breaks[k]=k?crossing:-Infinity;breaks[k+1]=Infinity;
  }
  if(k<0){distances.fill(INF);nearest.fill(-1);return;}
  k=0;
  for(let q=0;q<input.length;q++) {
    while(breaks[k+1]<q)k++;
    const p=vertices[k];distances[q]=(q-p)*(q-p)+input[p];nearest[q]=p;
  }
}
export const COPERNICUS_COST_MODEL=Object.freeze({water:'Outside mapped glaciers: SCL 6, otherwise clamp((NDWI - 0.1) / 0.4, 0, 1)',vegetation:'clamp((NDVI - 0.2) / 0.6, 0, 1); bounded cloud or shadow gaps use one estimate from mean raw NDVI of clear land in an outward sample area roughly the size of the gap. A mean at or below 0.2 does not produce a vegetation estimate',snow:'SCL 11 is recognized snow/ice; spectral indices are ignored',unknownWeightFraction:0.5,unknownMaxCostPerMetre:2});
export function copernicusInputBytes(input,{waterBufferMeters=0,estimateVegetation=false}={}) {
  const tiles=input?.tiles||[],bytes=tiles.reduce((sum,tile)=>sum+(tile.pixels?.byteLength||0),0);
  // Scratch queue can grow while the previous buffer is still live, plus one
  // float per source pixel for patch state, plus reusable outward sampling scratch.
  const fill=estimateVegetation&&tiles.length?tiles.length*TILE_PIXELS*12+MAX_SHELL_CELLS*5:0;
  if(!bytes||!(waterBufferMeters>0))return bytes+fill;
  let width=256;
  for(const tile of tiles) {
    const pixelSize=WORLD/(2**tile.z*256),edge=Math.max(Math.abs(WORLD/2-tile.y*256*pixelSize),Math.abs(WORLD/2-(tile.y+1)*256*pixelSize));
    width=Math.max(width,Math.min(2048,256+2*(Math.ceil(waterBufferMeters/(pixelSize/Math.cosh(edge/R)))+1)));
  }
  // Input RGBA + cached Float32 seeds/margins + one distance-transform scratch.
  return bytes*3+width*width*10+width*40+fill;
}
export function createCopernicusSampler(input,{waterBufferMeters=0,excludeWaterPoint,estimateVegetation=true}={}) {
  if(!Number.isFinite(waterBufferMeters)||waterBufferMeters<0||waterBufferMeters>200)throw new Error('Satellite water margin must be between 0 and 200 metres');
  if(excludeWaterPoint!==undefined&&typeof excludeWaterPoint!=='function')throw new Error('Invalid satellite water exclusion');
  const tiles=input?.tiles??[];
  if(!Array.isArray(tiles)||tiles.length>64)throw new Error('Copernicus routing requires at most 64 numeric tiles');
  const zoom=tiles[0]?.z??13,n=2**zoom,pixelSize=WORLD/(n*256),index=new Map();let validPixels=0,snowPixels=0;
  for(const tile of tiles) {
    if(!Number.isInteger(zoom)||zoom<0||zoom>16||tile.z!==zoom||!Number.isInteger(tile.x)||tile.x<0||tile.x>=n
      ||!Number.isInteger(tile.y)||tile.y<0||tile.y>=n||tile.width!==256||tile.height!==256
      ||!(tile.pixels instanceof Uint8Array||tile.pixels instanceof Uint8ClampedArray)||tile.pixels.length!==256*256*4)
      throw new Error('Invalid numeric Copernicus routing tile');
    const key=`${tile.x},${tile.y}`;if(index.has(key))throw new Error('Duplicate numeric Copernicus routing tile');
    index.set(key,tile);
    for(let i=0;i<tile.pixels.length;i+=4)if(tile.pixels[i+3]===255) {
      if(CLEAR.has(tile.pixels[i+2]))validPixels++;else if(tile.pixels[i+2]===11)snowPixels++;
    }
  }
  function rawSample(gx,gy) {
    const x=Math.floor(gx),y=Math.floor(gy),tile=index.get(`${Math.floor(x/256)},${Math.floor(y/256)}`);
    if(!tile)return null;
    const offset=((y%256)*256+x%256)*4,p=tile.pixels;
    if(p[offset+3]!==255)return null;
    if(p[offset+2]===11)return {water:0,vegetation:0,snow:true};
    if(!CLEAR.has(p[offset+2]))return null;
    const ndwi=p[offset]*2/255-1,ndvi=p[offset+1]*2/255-1;
    return {water:p[offset+2]===6?1:clamp((ndwi-.1)/.4),vegetation:vegetationSignal(ndvi)};
  }
  const groundPixelSize=gy=>pixelSize/Math.cosh((WORLD/2-gy*pixelSize)/R),seedTiles=new Map(),marginTiles=new Map();
  // Label connected masked cloud/shadow components across tile edges. Each
  // supported component gets one estimate based on an outward area sample.
  const patchTiles=estimateVegetation?tiles.map(({x,y,pixels},slot)=>({x,y,pixels,slot})):[],
    patchIndex=new Map(patchTiles.map(record=>[`${record.x},${record.y}`,record]));
  for(const record of patchTiles)record.neighbours=[[-1,0],[1,0],[0,-1],[0,1]]
    .map(([dx,dy])=>(patchIndex.get(`${record.x+dx},${record.y+dy}`)?.slot??-1)<<16);
  const patchValues=record=>record.patchValues??=new Float32Array(TILE_PIXELS);
  let queue=null,shellVisited=null,shellQueue=null;
  function estimatePatch(size,minX,minY,maxX,maxY) {
    const spanX=maxX-minX+1,spanY=maxY-minY+1,radius=shellRadius(Math.max(spanX,spanY));
    const left=minX-radius,top=minY-radius,width=spanX+2*radius,height=spanY+2*radius;
    shellVisited??=new Uint8Array(MAX_SHELL_CELLS);
    shellQueue??=new Uint32Array(MAX_SHELL_CELLS);
    shellVisited.fill(0,0,width*height);
    let end=0;
    const add=cell=>{if(!shellVisited[cell]){shellVisited[cell]=1;shellQueue[end++]=cell;}};
    for(let i=0;i<size;i++) {
      const value=queue[i],tile=patchTiles[value>>>16],pixel=value&65535;
      add((tile.y*256+(pixel>>>8)-top)*width+tile.x*256+(pixel&255)-left);
    }
    // Expand by whole rings of equal distance from the component so estimates
    // do not depend on the first pixel sampled or on traversal direction.
    // Include a minimum of 12 positions for isolated or very small gaps.
    const target=Math.max(MIN_SHELL_PIXELS,size);
    let start=0,sampled=0,clear=0,sum=0;
    for(let depth=0;depth<=radius&&sampled<target;depth++) {
      const ringEnd=end;
      for(;start<ringEnd;start++) {
        const cell=shellQueue[start],x=cell%width,y=Math.floor(cell/width);
        if(depth) {
          sampled++;
          const gx=left+x,gy=top+y,tx=Math.floor(gx/256),ty=Math.floor(gy/256);
          const p=index.get(`${tx},${ty}`)?.pixels,o=((gy-ty*256)*256+gx-tx*256)*4;
          if(p?.[o+3]===255&&(p[o+2]===4||p[o+2]===5)) {
            clear++;
            sum+=p[o+1];
          }
        }
        if(depth<radius) {
          if(x>0)add(cell-1);
          if(x<width-1)add(cell+1);
          if(y>0)add(cell-width);
          if(y<height-1)add(cell+width);
        }
      }
    }
    // Unobserved or non-land pixels occupy space in the sample footprint but
    // cannot donate a value or be replaced by a search farther away.
    if(sampled<target||clear<6||clear*3<sampled)return null;
    const signal=vegetationSignal(sum/clear*2/255-1);
    return signal>0?signal:null;
  }
  function identifyPatch(record,first) {
    const limit=patchTiles.length*TILE_PIXELS;
    queue??=new Uint32Array(Math.min(1024,limit));
    let size=0,eligible=true,terrainShadowOnly=true,shortPatch=true;
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    function add(value,values,pixel) {
      if(patchTiles[value>>>16].pixels[pixel*4+2]!==2)terrainShadowOnly=false;
      values[pixel]=-1; // Also marks enqueued pixels, so each is visited once.
      if(size===queue.length){const next=new Uint32Array(Math.min(limit,queue.length*2));next.set(queue);queue=next;}
      queue[size++]=value;
    }
    function visit(value) {
      if(value<0){eligible=false;return;} // The gap itself runs out of the downloaded tiles.
      const other=patchTiles[value>>>16],pixel=value&65535;
      if(!isEstimatableGap(other.pixels,pixel*4))return;
      const values=patchValues(other);
      if(!values[pixel])add(value,values,pixel);
    }
    add((record.slot<<16)|first,patchValues(record),first);
    for(let i=0;i<size;i++) {
      const value=queue[i],tile=patchTiles[value>>>16],pixel=value&65535,x=pixel&255,y=pixel>>>8;
      if(eligible){
        const gx=tile.x*256+x,gy=tile.y*256+y;
        minX=Math.min(minX,gx);maxX=Math.max(maxX,gx);minY=Math.min(minY,gy);maxY=Math.max(maxY,gy);
        const width=maxX-minX+1,height=maxY-minY+1;
        const latitudeSpacing=groundPixelSize(Math.min(maxY+.5,Math.max(minY+.5,n*128)));
        const span=Math.max(width,height);
        if(span>PATCH_MAX_SPAN||span*latitudeSpacing>PATCH_MAX_METRES)shortPatch=false;
        if(!shortPatch&&(!terrainShadowOnly||span>SHADOW_MAX_SPAN||span*latitudeSpacing>SHADOW_MAX_METRES
          ||size>SHADOW_MAX_PIXELS||size*latitudeSpacing**2>PATCH_MAX_METRES**2))eligible=false;
      }
      visit(x?value-1:tile.neighbours[0]|(y*256+255));
      visit(x<255?value+1:tile.neighbours[1]|(y*256));
      visit(y?value-256:tile.neighbours[2]|(65280+x));
      visit(y<255?value+256:tile.neighbours[3]|x);
    }
    if(!eligible)return;
    const estimate=estimatePatch(size,minX,minY,maxX,maxY);
    if(estimate===null)return;
    for(let i=0;i<size;i++){const value=queue[i];patchValues(patchTiles[value>>>16])[value&65535]=1+estimate;}
  }
  function estimatedVegetation(x,y) {
    if(!estimateVegetation)return null;
    const tx=Math.floor(x/256),ty=Math.floor(y/256),tile=patchIndex.get(`${tx},${ty}`);
    const pixel=(y-ty*256)*256+x-tx*256;
    if(!tile||!isEstimatableGap(tile.pixels,pixel*4))return null;
    const cached=patchValues(tile);
    if(!cached[pixel])identifyPatch(tile,pixel);
    return cached[pixel]>0?cached[pixel]-1:null;
  }
  const halos=new Map();let plannedCells=0;
  if(waterBufferMeters)for(const tile of tiles) {
    const spacing=Math.min(groundPixelSize(tile.y*256),groundPixelSize((tile.y+1)*256)),halo=Math.ceil(waterBufferMeters/spacing)+1,width=256+halo*2;
    plannedCells+=width*width;
    if(width>2048||plannedCells>64000000)throw new Error('Satellite water margins exceed the bounded imagery-grid budget');
    halos.set(`${tile.x},${tile.y}`,halo);
  }
  function seedAt(x,y) {
    const tx=Math.floor(x/256),ty=Math.floor(y/256),key=`${tx},${ty}`;
    if(!index.has(key))return 0;
    if(!seedTiles.has(key)) {
      const values=new Float32Array(256*256);
      for(let row=0;row<256;row++)for(let col=0;col<256;col++) {
        const gx=tx*256+col,gy=ty*256+row,value=rawSample(gx,gy)?.water??0;
        if(value&&!(excludeWaterPoint?.([(gx+.5)*pixelSize-WORLD/2,WORLD/2-(gy+.5)*pixelSize])))values[row*256+col]=value;
      }
      seedTiles.set(key,values);
    }
    return seedTiles.get(key)[(y-ty*256)*256+x-tx*256];
  }
  function marginAt(x,y) {
    const tx=Math.floor(x/256),ty=Math.floor(y/256),key=`${tx},${ty}`;
    if(!waterBufferMeters||!index.has(key))return 0;
    if(!marginTiles.has(key)) {
      const halo=halos.get(key),width=256+2*halo,x0=tx*256-halo,y0=ty*256-halo;
      const horizontal=new Float64Array(width*width),nearestX=new Uint16Array(width*width),line=new Float64Array(width),distances=new Float64Array(width),nearest=new Int32Array(width),vertices=new Int32Array(width),breaks=new Float64Array(width+1),values=new Float32Array(256*256);
      for(let row=0;row<width;row++) {
        for(let col=0;col<width;col++)line[col]=seedAt(x0+col,y0+row)>0?0:INF;
        distanceTransform(line,distances,nearest,vertices,breaks);
        horizontal.set(distances,row*width);for(let col=0;col<width;col++)nearestX[row*width+col]=Math.max(0,nearest[col]);
      }
      for(let col=halo;col<halo+256;col++) {
        for(let row=0;row<width;row++)line[row]=horizontal[row*width+col];
        distanceTransform(line,distances,nearest,vertices,breaks);
        for(let row=halo;row<halo+256;row++)if(nearest[row]>=0&&Math.sqrt(distances[row])*groundPixelSize(y0+row+.5)<=waterBufferMeters+1e-6) {
          const sy=nearest[row],sx=nearestX[sy*width+col];values[(row-halo)*256+col-halo]=seedAt(x0+sx,y0+sy);
        }
      }
      marginTiles.set(key,values);
    }
    return marginTiles.get(key)[(y-ty*256)*256+x-tx*256];
  }
  function sample(gx,gy) {
    const value=rawSample(gx,gy),margin=value?.snow?0:marginAt(Math.floor(gx),Math.floor(gy));
    const estimated=value?null:estimatedVegetation(Math.floor(gx),Math.floor(gy));
    return {water:Math.max(value?.water??0,margin),waterMargin:Math.max(0,margin-(value?.water??0)),vegetation:value?.vegetation??estimated??0,vegetationEstimated:estimated!==null,known:!!value,snow:!!value?.snow};
  }
  function sampleProjected(p) {
    const value=sample((p[0]+WORLD/2)/pixelSize,(WORLD/2-p[1])/pixelSize);
    if(excludeWaterPoint?.(p)){value.water=0;value.waterMargin=0;}
    return {...value,unknown:!value.known};
  }
  function segment(a,b,excludeWater,{extraCuts=[],vegetationFactor=()=>1,unknownCost,onWaterInterval,snowOverlap}={}) {
    const from=[(a[0]+WORLD/2)/pixelSize,(WORLD/2-a[1])/pixelSize],to=[(b[0]+WORLD/2)/pixelSize,(WORLD/2-b[1])/pixelSize],cuts=[0,1];
    for(let axis=0;axis<2;axis++) {
      const delta=to[axis]-from[axis];if(!delta)continue;
      const low=Math.min(from[axis],to[axis]),high=Math.max(from[axis],to[axis]);
      if(high-low>65536)throw new Error('Copernicus routing segment exceeds its bounded pixel traversal');
      for(let edge=Math.floor(low)+1;edge<high;edge++)cuts.push((edge-from[axis])/delta);
    }
    cuts.push(...extraCuts);cuts.sort((a,b)=>a-b);const result={water:0,vegetation:0,known:0,unknown:0,snow:0};
    if(unknownCost)result.unknownCost=0;
    if(snowOverlap)result.snowOverlap=0;
    for(let i=1;i<cuts.length;i++) {
      const fraction=cuts[i]-cuts[i-1];if(fraction<=0)continue;
      const t=(cuts[i]+cuts[i-1])/2,value=sample(from[0]+(to[0]-from[0])*t,from[1]+(to[1]-from[1])*t);
      if(value.water>0)onWaterInterval?.(cuts[i-1],cuts[i]);
      if(value.known){result.known+=fraction;result.snow+=value.snow?fraction:0;}else result.unknown+=fraction;
      if(value.snow&&snowOverlap)result.snowOverlap+=fraction*clamp(snowOverlap(cuts[i-1],cuts[i]));
      const excluded=value.water&&(excludeWater?clamp(excludeWater(cuts[i-1],cuts[i])):Number(!!excludeWaterPoint?.([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t])));
      result.water+=fraction*value.water*(1-excluded);
      const factor=clamp(vegetationFactor(t));
      result.vegetation+=fraction*value.vegetation*factor;
      if(unknownCost&&!value.known)result.unknownCost+=fraction*unknownCost(factor,value.vegetationEstimated);
    }
    return result;
  }
  function waterIntervals(a,b,excluded=[]) {
    const intervals=[];
    segment(a,b,undefined,{onWaterInterval(from,to){
      let start=from;
      for(const [low,high]of excluded){if(high<=start)continue;if(low>=to)break;if(low>start)intervals.push([start,Math.min(low,to)]);start=Math.max(start,high);if(start>=to)break;}
      if(start<to)intervals.push([start,to]);
    }});
    const merged=[];for(const interval of intervals){const last=merged.at(-1);if(last&&interval[0]<=last[1]+1e-10)last[1]=Math.max(last[1],interval[1]);else merged.push(interval);}
    return merged;
  }
  return {segment,waterIntervals,sampleProjected,waterBufferMeters,zoom,pixelSize,groundPixelSizeMeters:p=>pixelSize/Math.cosh(p[1]/R),tileCount:tiles.length,validPixels,snowPixels,unknownPixels:tiles.length*256*256-validPixels-snowPixels,
    provenance:input?.provenance?structuredClone(input.provenance):null};
}
