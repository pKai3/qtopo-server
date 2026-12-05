import {intermittentWaterInputBytes} from './intermittent-water.mjs';

const RECIPE='mapped-routing-polygons-v1';
const providers=Object.freeze({water:['vic','world'],glaciers:['world']});
export const supportsMappedPolygons=(provider,kind='water')=>Object.hasOwn(providers,kind)&&providers[kind].includes(provider);

export async function fetchMappedPolygons(bounds,provider,{kind='water',signal,onProgress=()=>{},fetchImpl=fetch}={}){
  if(!supportsMappedPolygons(provider,kind))throw new Error('This basemap does not provide the requested polygons.');
  const base='/api/routing/polygons/'+provider,query=new URLSearchParams({kind,bounds:bounds.join(',')});
  const timeout=()=>signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000);
  const label=kind==='glaciers'?'Mapped glaciers':'Mapped water';
  const fetchError=()=>new Error(label+' could not load. Retry, or turn off the '+(kind==='glaciers'?'glacier':'water')+' consideration.');
  const response=await fetchImpl(base+'/plan?'+query,{signal:timeout()});
  if(!response.ok)throw response.status===413?new Error(label+' coverage is too large for one study.'):fetchError();
  const plan=await response.json(),min=provider==='vic'?11:14,tiles=plan.tiles;
  if(plan.recipe!==RECIPE||plan.kind!==kind||plan.provider!==provider||JSON.stringify(plan.bounds)!==JSON.stringify(bounds)
    ||!Array.isArray(tiles)||!tiles.length||tiles.length>1024||tiles.some(t=>!t||!Number.isInteger(t.z)||t.z<min||t.z>14||![t.x,t.y].every(n=>Number.isInteger(n)&&n>=0&&n<2**t.z))
    ||new Set(tiles.map(t=>`${t.z}/${t.x}/${t.y}`)).size!==tiles.length)throw new Error('Invalid '+label.toLowerCase()+' tile coverage plan.');
  let next=0,done=0,cacheBytes=0;const collection={type:'FeatureCollection',features:[]};
  await Promise.all(Array.from({length:Math.min(8,tiles.length)},async()=>{
    while(next<tiles.length){
      const {z,x,y}=tiles[next++];signal?.throwIfAborted();
      const r=await fetchImpl(`${base}/${z}/${x}/${y}.json?${query}`,{signal:timeout()});
      if(!r.ok)throw fetchError();
      const tile=await r.json();
      cacheBytes+=intermittentWaterInputBytes(tile);
      if(cacheBytes>160*1024**2)throw new Error(label+' exceed the study memory limit.');
      if(collection.features.length+tile.features.length>10000)throw new Error(label+' exceed the study feature limit.');
      for(const feature of tile.features)collection.features.push(feature);
      onProgress(++done,tiles.length);
    }
  }));
  Object.defineProperty(collection,'cacheBytes',{value:intermittentWaterInputBytes(collection),enumerable:false});
  return collection;
}
