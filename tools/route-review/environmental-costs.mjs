// Numeric Sentinel-2 classifications only; rendered colour imagery is never
// interpreted as routing data. Nearest pixels and exact pixel-edge splits keep
// clouds/nodata unknown without blending them into clear observations.
const R=6378137,WORLD=2*Math.PI*R,CLEAR=new Set([4,5,6]);
const clamp=value=>Math.max(0,Math.min(1,value));
export const COPERNICUS_COST_MODEL=Object.freeze({water:'Outside mapped glaciers: SCL 6, otherwise clamp((NDWI - 0.1) / 0.4, 0, 1)',vegetation:'clamp((NDVI - 0.2) / 0.6, 0, 1)',snow:'SCL 11 is recognized snow/ice; spectral indices are ignored',unknownWeightFraction:0.5,unknownMaxCostPerMetre:2});
export function copernicusInputBytes(input) {return (input?.tiles||[]).reduce((sum,tile)=>sum+(tile.pixels?.byteLength||0),0);}
export function createCopernicusSampler(input) {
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
  function sample(gx,gy) {
    const x=Math.floor(gx),y=Math.floor(gy),tile=index.get(`${Math.floor(x/256)},${Math.floor(y/256)}`);
    if(!tile)return null;
    const offset=((y%256)*256+x%256)*4,p=tile.pixels;
    if(p[offset+3]!==255)return null;
    if(p[offset+2]===11)return {water:0,vegetation:0,snow:true};
    if(!CLEAR.has(p[offset+2]))return null;
    const ndwi=p[offset]*2/255-1,ndvi=p[offset+1]*2/255-1;
    return {water:p[offset+2]===6?1:clamp((ndwi-.1)/.4),vegetation:clamp((ndvi-.2)/.6)};
  }
  function segment(a,b,excludeWater) {
    if(!tiles.length)return {water:0,vegetation:0,known:0,unknown:1,snow:0};
    const from=[(a[0]+WORLD/2)/pixelSize,(WORLD/2-a[1])/pixelSize],to=[(b[0]+WORLD/2)/pixelSize,(WORLD/2-b[1])/pixelSize],cuts=[0,1];
    for(let axis=0;axis<2;axis++) {
      const delta=to[axis]-from[axis];if(!delta)continue;
      const low=Math.min(from[axis],to[axis]),high=Math.max(from[axis],to[axis]);
      if(high-low>65536)throw new Error('Copernicus routing segment exceeds its bounded pixel traversal');
      for(let edge=Math.floor(low)+1;edge<high;edge++)cuts.push((edge-from[axis])/delta);
    }
    cuts.sort((a,b)=>a-b);const result={water:0,vegetation:0,known:0,unknown:0,snow:0};
    for(let i=1;i<cuts.length;i++) {
      const fraction=cuts[i]-cuts[i-1];if(fraction<=0)continue;
      const t=(cuts[i]+cuts[i-1])/2,value=sample(from[0]+(to[0]-from[0])*t,from[1]+(to[1]-from[1])*t);
      if(value){result.known+=fraction;result.snow+=value.snow?fraction:0;
        result.water+=fraction*value.water*(value.water&&excludeWater?1-clamp(excludeWater(cuts[i-1],cuts[i])):1);
        result.vegetation+=fraction*value.vegetation;}else result.unknown+=fraction;
    }
    return result;
  }
  return {segment,tileCount:tiles.length,validPixels,snowPixels,unknownPixels:tiles.length*256*256-validPixels-snowPixels,
    provenance:input?.provenance?structuredClone(input.provenance):null};
}
