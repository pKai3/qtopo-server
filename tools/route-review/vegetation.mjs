// Retain complete, bounded polygon inputs for the study, independent of the
// camera and of whether the basemap itself is visible.
const RECIPE='mapped-vegetation-v2';
export const supportsVegetationRouting=provider=>provider==='qld'||provider==='canada';
export async function fetchVegetation(bounds,provider,{signal,onProgress=()=>{},fetchImpl=fetch}={}) {
  if(!supportsVegetationRouting(provider))throw new Error('Mapped vegetation is unavailable for this basemap.');
  const controller=new AbortController(),requestSignal=()=>AbortSignal.any([controller.signal,AbortSignal.timeout(30000),...(signal?[signal]:[])]);
  const query=`bounds=${encodeURIComponent(bounds.join(','))}&recipe=${RECIPE}`;
  const response=await fetchImpl(`/api/routing/vegetation/${provider}/plan?${query}${provider==='qld'?'&sourceZoom=14':''}`,{signal:requestSignal()});
  if(!response.ok)throw new Error(response.status===413?'Mapped vegetation coverage is too large for this study. Reduce the terrain area.':'Mapped vegetation coverage could not load. Retry or turn off mapped vegetation.');
  const plan=await response.json();
  if(plan.recipe!==RECIPE||plan.provider!==provider||JSON.stringify(plan.bounds)!==JSON.stringify(bounds)||!Array.isArray(plan.tiles)||!plan.tiles.length||plan.tiles.length>1024||plan.tiles.some(t=>!Number.isInteger(t.z)||t.z<0||t.z>16||(provider==='qld'&&t.z!==14)||!Number.isInteger(t.x)||!Number.isInteger(t.y)||t.x<0||t.y<0||t.x>=2**t.z||t.y>=2**t.z)||new Set(plan.tiles.map(t=>`${t.z}/${t.x}/${t.y}`)).size!==plan.tiles.length)throw new Error('Invalid mapped vegetation coverage plan.');
  let next=0,done=0,vertices=0,bytes=0,featureCount=0;const results=Array(plan.tiles.length);
  try{await Promise.all(Array.from({length:Math.min(4,plan.tiles.length)},async()=>{
    while(next<plan.tiles.length){
      const index=next++,{z,x,y}=plan.tiles[index],r=await fetchImpl(`/api/routing/vegetation/${provider}/${z}/${x}/${y}.json?${query}`,{signal:requestSignal()});
      if(!r.ok)throw new Error(r.status===413?'Mapped vegetation is too detailed for this study. Reduce the terrain area.':'Mapped vegetation is incomplete. Retry or turn off mapped vegetation.');
      const text=await r.text();bytes+=text.length*2;if(bytes>64*1024**2)throw new Error('Mapped vegetation is too large for this study.');
      const value=JSON.parse(text);if(value.type!=='FeatureCollection'||!Array.isArray(value.features))throw new Error('Invalid mapped vegetation data.');
      featureCount+=value.features.length;if(featureCount>10000)throw new Error('Mapped vegetation exceeds the study feature limit.');
      for(const f of value.features){const g=f?.geometry,parts=g?.type==='Polygon'?[g.coordinates]:g?.type==='MultiPolygon'?g.coordinates:null;
        if(!Array.isArray(parts)||!parts.length)throw new Error('Invalid vegetation polygons.');
        for(const part of parts)for(const ring of part){vertices+=ring.length;if(vertices>500000)throw new Error('Mapped vegetation exceeds the study vertex limit.');}
      }
      results[index]=value.features;onProgress(++done,plan.tiles.length);
    }
  }));}catch(error){controller.abort();throw error;}
  const features=results.flat();
  return {type:'FeatureCollection',features,provenance:{recipe:plan.recipe,provider,bounds:[...bounds],sourceLayers:plan.sourceLayers,tileCount:plan.tiles.length,complete:true},cacheBytes:bytes*2};
}
