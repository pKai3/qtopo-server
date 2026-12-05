const RECIPE='mapped-intermittent-water-v3',MAX_VERTICES=500000,MAX_FEATURES=10000,R=6378137,BIN=256;
// Validate before cloning into workers, and budget raw polygons plus the
// projected barrier edges/rows/spatial index each worker constructs.
export function intermittentWaterInputBytes(collection) {
  if(collection==null)return 0;
  if(collection.type!=='FeatureCollection'||!Array.isArray(collection.features)||collection.features.length>MAX_FEATURES)throw new Error('Invalid intermittent-water collection.');
  let vertices=0,entries=0;
  const project=p=>[R*p[0]*Math.PI/180,R*Math.asinh(Math.tan(p[1]*Math.PI/180))];
  for(const feature of collection.features) {
    const g=feature?.geometry,parts=g?.type==='Polygon'?[g.coordinates]:g?.type==='MultiPolygon'?g.coordinates:null;
    if(feature.type!=='Feature'||!Array.isArray(parts)||!parts.length)throw new Error('Invalid intermittent-water polygons.');
    for(const part of parts) {
      if(!Array.isArray(part)||!part.length)throw new Error('Invalid intermittent-water polygon.');
      for(const ring of part) {
        if(!Array.isArray(ring)||ring.length<4)throw new Error('Invalid intermittent-water ring.');
        vertices+=ring.length;if(vertices>MAX_VERTICES)throw new Error('Intermittent water exceeds the study vertex limit.');
        let previous;
        for(const p of ring) {
          if(!Array.isArray(p)||p.length<2||!p.slice(0,2).every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>=85.051129)throw new Error('Invalid intermittent-water coordinate.');
          const point=project(p);
          if(previous){entries+=(Math.floor((Math.max(point[0],previous[0])+1e-6)/BIN)-Math.floor((Math.min(point[0],previous[0])-1e-6)/BIN)+1)*(Math.floor((Math.max(point[1],previous[1])+1e-6)/BIN)-Math.floor((Math.min(point[1],previous[1])-1e-6)/BIN)+1);if(entries>2000000)throw new Error('Intermittent water exceeds the spatial index limit.');}
          previous=point;
        }
        if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])throw new Error('Intermittent-water rings must be closed.');
      }
    }
  }
  return vertices*256+entries*16+collection.features.length*512;
}
const SOURCE_ZOOM=Object.freeze({canada:12,nsw:12,qld:14,vic:14,world:14});
export function vicWetlandCandidate(bounds) {
  if(!Array.isArray(bounds)||bounds.length!==4)return false;
  const [w,s,e,n]=bounds,lng=(w+e)/2,lat=(s+n)/2;
  return lng>=140.94&&lng<=150.05&&lat>=-39.3&&lat<=-33.95;
}
export const supportsTidalRouting=provider=>Object.hasOwn(SOURCE_ZOOM,provider);
// Unsupported is not empty evidence and must not be reported as a download failure.
export function loadOptionalIntermittentWater(bounds,provider,options) {
  return supportsTidalRouting(provider)?fetchIntermittentWater(bounds,provider,options):null;
}
export async function fetchIntermittentWater(bounds,provider,{signal,onProgress=()=>{},fetchImpl=fetch}={}) {
  if(!supportsTidalRouting(provider))throw new Error('Mapped intermittent water is unavailable for this basemap.');
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||bounds[0]>=bounds[2]||bounds[1]>=bounds[3])throw new Error('Invalid intermittent-water bounds.');
  const controller=new AbortController(),requestSignal=()=>AbortSignal.any([controller.signal,AbortSignal.timeout(30000),...(signal?[signal]:[])]),query=`bounds=${encodeURIComponent(bounds.join(','))}&recipe=${RECIPE}`;
  const response=await fetchImpl(`/api/routing/intermittent-water/${provider}/plan?${query}&sourceZoom=${SOURCE_ZOOM[provider]}`,{signal:requestSignal()});
  if(!response.ok)throw new Error(response.status===404?'Mapped intermittent water is unavailable for this basemap.':response.status===413?'Intermittent-water coverage is too large for this study. Reduce the terrain area.':'Intermittent-water coverage could not load. Retry or turn off intermittent water.');
  const plan=await response.json();
  if(plan.recipe!==RECIPE||plan.provider!==provider||JSON.stringify(plan.bounds)!==JSON.stringify(bounds)||!Array.isArray(plan.tiles)||!plan.tiles.length||plan.tiles.length>1024||plan.tiles.some(t=>(!Number.isInteger(t.z)||t.z>SOURCE_ZOOM[provider]||t.z<(provider==='vic'?11:SOURCE_ZOOM[provider]))||!Number.isInteger(t.x)||!Number.isInteger(t.y)||t.x<0||t.y<0||t.x>=2**t.z||t.y>=2**t.z)||new Set(plan.tiles.map(t=>`${t.z}/${t.x}/${t.y}`)).size!==plan.tiles.length)throw new Error('Invalid intermittent-water coverage plan.');
  let next=0,done=0,bytes=0,vertices=0,featureCount=0;const results=Array(plan.tiles.length);
  try{await Promise.all(Array.from({length:Math.min(4,plan.tiles.length)},async()=>{
    while(next<plan.tiles.length) {
      const index=next++,{z,x,y}=plan.tiles[index],r=await fetchImpl(`/api/routing/intermittent-water/${provider}/${z}/${x}/${y}.json?${query}`,{signal:requestSignal()});
      if(!r.ok)throw new Error('Intermittent-water coverage is incomplete. Retry or turn off intermittent water.');
      const text=await r.text();bytes+=text.length*2;if(bytes>64*1024**2)throw new Error('Intermittent water is too large for this study.');
      const value=JSON.parse(text);intermittentWaterInputBytes(value);
      featureCount+=value.features.length;if(featureCount>MAX_FEATURES)throw new Error('Intermittent water exceeds the study feature limit.');
      for(const f of value.features)for(const part of f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates)for(const ring of part){vertices+=ring.length;if(vertices>MAX_VERTICES)throw new Error('Intermittent water exceeds the study vertex limit.');}
      results[index]=value.features;onProgress(++done,plan.tiles.length);
    }
  }));}catch(error){controller.abort();throw error;}
  const collection={type:'FeatureCollection',features:results.flat()};intermittentWaterInputBytes(collection);
  return {...collection,provenance:{recipe:RECIPE,provider,bounds:[...bounds],sourceLayers:plan.sourceLayers,tileCount:plan.tiles.length,complete:true},cacheBytes:bytes*2};
}
