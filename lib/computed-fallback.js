const {createHash}=require('node:crypto');
const {EMPTY}=require('./relief');
const {COMPUTED_ALPHA_SCALE}=require('./computed-hillshade');
const {httpError}=require('./utils');

const VERSION='compute-v1',WORLD=[-180,-85.05112878,180,85.05112878];
const PROVIDERS=['qld','nsw'];
const AUTO=/^[a-f0-9]{32}-\d{1,15}$/,MANUAL=/^[a-f0-9]{64}$/;
const sha=value=>createHash('sha256').update(value).digest('hex');

function preparedReference(dataset,provider) {
  const match=new RegExp(`^/(relief-auto|relief)/${provider}/([^/]+)/`).exec(dataset?.tiles||'');
  if(!match)return null;
  const reference=match[2];
  if(!(match[1]==='relief-auto'?AUTO:MANUAL).test(reference))return null;
  const base=new URL(dataset.tiles,'http://local.invalid').searchParams.get('base');
  return {reference,...(base&&MANUAL.test(base)?{base}:{}),automatic:match[1]==='relief-auto'};
}

function fallbackDataset(datasets={},provider='auto',{regionRevision=''}={}) {
  const sources=Object.fromEntries(PROVIDERS.filter(id=>(provider==='auto'||provider===id)&&preparedReference(datasets[id],id)).map(id=>[id,datasets[id]]));
  const params=new URLSearchParams({mask:regionRevision});
  for(const [id,source]of Object.entries(sources)) {
    const ref=preparedReference(source,id);params.set(id,ref.reference);if(ref.base)params.set(`${id}Base`,ref.base);
  }
  const tiles=`/overlays/hillshade/${VERSION}/${provider}/{z}/{x}/{y}.png?${params}`;
  return {tiles,bounds:[...WORLD],minzoom:0,maxzoom:17,
    revision:sha(JSON.stringify([VERSION,regionRevision,provider,Object.entries(sources).map(([id,s])=>[id,s.revision]),'light-v3'])),
    attribution:[...new Set([...Object.values(sources).map(s=>s.attribution),'Raster fallback: Esri World Hillshade'])].filter(Boolean).join('; '),sources};
}

function fallbackReferences(query={},provider='auto',regionRevision='') {
  if(query.mask!==regionRevision)throw httpError('Computed hillshade boundary revision is stale; reload the style',400);
  const result={};
  for(const id of PROVIDERS) {
    const reference=query[id],base=query[`${id}Base`];
    if(reference===undefined){if(base!==undefined)throw httpError('Invalid computed fallback reference',400);continue;}
    if(typeof reference!=='string'||(!AUTO.test(reference)&&!MANUAL.test(reference))||(base!==undefined&&(typeof base!=='string'||!MANUAL.test(base))))throw httpError('Invalid computed fallback reference',400);
    if(provider==='auto'||provider===id)result[id]={reference,automatic:AUTO.test(reference),...(base?{base}:{})};
  }
  return result;
}

function fallbackSnapshots(dataset) {
  return Object.fromEntries(Object.entries(dataset?.sources||{}).flatMap(([id,source])=>{
    const ref=preparedReference(source,id);return ref?.automatic?[[id,ref.reference]]:[];
  }));
}
function stableFallbackURL(url,snapshots) {
  let stable=url;
  for(const [id,snapshot]of Object.entries(snapshots))stable=stable.replace(`${id}=${snapshot}`,`${id}={snapshot}`);
  return stable;
}

// Coverage is package/tile presence, never nonzero shadow alpha: a lit or flat
// DEM pixel is still valid and must suppress the fallback. Legacy internal
// nodata holes cannot be distinguished from flat pixels and remain unchanged.
function coverageMask(tile,ownership,bounds,size=256) {
  const mask=ownership?Uint8Array.from(ownership):new Uint8Array(size*size).fill(1);
  if(!bounds)return mask;
  const n=2**tile.z;
  for(let y=0;y<size;y++) {
    const lat=Math.atan(Math.sinh(Math.PI*(1-2*(tile.y+(y+.5)/size)/n)))*180/Math.PI;
    for(let x=0;x<size;x++) {
      const lon=(tile.x+(x+.5)/size)/n*360-180;
      if(lon<bounds[0]||lon>bounds[2]||lat<bounds[1]||lat>bounds[3])mask[y*size+x]=0;
    }
  }
  return mask;
}

function compositePixels(fallback,parts) {
  const pixels=new Uint8ClampedArray(fallback);
  for(const {pixels:dem,mask}of parts) {
    if(dem.length!==pixels.length||mask.length*4!==pixels.length)throw new Error('Computed fallback dimensions do not match');
    for(let p=0;p<mask.length;p++)if(mask[p]) {
      const i=p*4;pixels[i]=dem[i];pixels[i+1]=dem[i+1];pixels[i+2]=dem[i+2];pixels[i+3]=Math.min(255,dem[i+3]*COMPUTED_ALPHA_SCALE);
    }
  }
  return pixels;
}

async function compositePng(fallback,parts,tile) {
  const {createCanvas,loadImage}=require('canvas');
  const canvas=createCanvas(256,256),context=canvas.getContext('2d');
  const decode=async(bytes,sourceTile=tile)=>{
    const image=await loadImage(bytes);
    if(![1,256].includes(image.width)||image.height!==image.width)throw httpError('Unexpected computed fallback tile dimensions');
    context.clearRect(0,0,256,256);
    const scale=2**(tile.z-sourceTile.z),size=image.width/scale;
    context.drawImage(image,tile.x%scale*size,tile.y%scale*size,size,size,0,0,256,256);
    return context.getImageData(0,0,256,256).data;
  };
  const background=await decode(fallback),decoded=[];
  for(const part of parts)decoded.push({mask:part.mask,pixels:await decode(part.data,part.sourceTile)});
  const pixels=context.createImageData(256,256);pixels.data.set(compositePixels(background,decoded));context.putImageData(pixels,0,0);
  return canvas.toBuffer('image/png');
}

function createComputedFallback({readPrepared,readLight,rasterMask,regionRevision='',transform=compositePng,maxBytes=32*1024**2}) {
  const cache=new Map(),pending=new Map();let size=0;
  return {async readTile(provider,tile,references,context={}) {
    const parts=[],covered=new Uint8Array(256*256);let immutable=true;
    for(const [id,reference]of Object.entries(references)) {
      const ownership=provider==='auto'?rasterMask(id,tile,256):undefined;
      if(ownership&&!ownership.some(Boolean))continue;
      const result=await readPrepared(id,reference,tile,context);immutable&&=result.immutable===true;
      if(!result.data||result.data.equals(EMPTY))continue;
      const mask=coverageMask(tile,ownership,result.coverageBounds);
      if(!mask.some(Boolean))continue;
      for(let i=0;i<mask.length;i++)covered[i]|=mask[i];
      parts.push({data:result.data,mask,sourceTile:result.sourceTile||tile});
    }
    const fallback=covered.every(Boolean)?EMPTY:await readLight(tile,context);
    if(!parts.length)return {data:fallback,immutable};
    const key=sha(JSON.stringify([VERSION,regionRevision,provider,tile,sha(fallback),parts.map(p=>[sha(p.data),sha(p.mask),p.sourceTile])]));
    if(cache.has(key)){const data=cache.get(key);cache.delete(key);cache.set(key,data);return {data,immutable};}
    if(!pending.has(key))pending.set(key,Promise.resolve().then(async()=>{
      const data=await transform(fallback,parts,tile);
      if(data.length<=maxBytes){cache.set(key,data);size+=data.length;while(size>maxBytes||cache.size>512){const first=cache.keys().next().value;size-=cache.get(first).length;cache.delete(first);}}
      return data;
    }).finally(()=>pending.delete(key)));
    return {data:await pending.get(key),immutable};
  }};
}

module.exports={fallbackDataset,fallbackReferences,fallbackSnapshots,stableFallbackURL,coverageMask,compositePixels,compositePng,createComputedFallback};
