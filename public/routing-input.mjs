import {fetchRoutingEnvironment,routingEnvironmentIdentity} from './satellite-environment.mjs';

export const satelliteRoutingEnabled=settings=>settings?.useCopernicusWater===true||settings?.useCopernicusVegetation===true||settings?.useCopernicusSnow===true;
export const copernicusInputSettings=(overlays={})=>({from:overlays.copernicusFrom||'',to:overlays.copernicusTo||'',cloudCover:overlays.copernicusCloudCover??5});
export function releaseCopernicusInput(data) {
  data.copernicusController?.abort();data.copernicusRequest=null;data.copernicusStatus=undefined;
  data.cacheBytes=Math.max(0,(data.cacheBytes||0)-(data.copernicusBytes||0));
  data.copernicusBytes=0;data.copernicus=null;
}

// Each terrain pack owns its input and request generation. Late replies cannot
// replace a newer date selection, including a request with the same dates.
export function loadCopernicusInput(data,{bounds,settings,selection,source,pending=false,onChange=()=>{},fetchInput=fetchRoutingEnvironment,fetchImpl,identity=routingEnvironmentIdentity}) {
  if(!satelliteRoutingEnabled(settings)) {
    if(data.copernicusStatus==='loading') {
      data.copernicusController?.abort();data.copernicusRequest=null;data.copernicusStatus=undefined;
    }
    return;
  }
  let key,error;
  try{key=pending?'pending':identity(selection,source);}catch(cause){key=JSON.stringify(['unavailable',selection,source?.routingEnvironment]);error=cause;}
  if(data.copernicusKey!==key) {
    releaseCopernicusInput(data);
    data.copernicusKey=key;data.copernicusStatus=undefined;data.copernicus=null;data.copernicusProgress='';
  }
  if(pending){data.copernicusStatus='loading';data.copernicusProgress='checking available layers…';return;}
  if(error){data.copernicusStatus='error';data.copernicusError=error.message;return;}
  if(['ready','error','loading'].includes(data.copernicusStatus))return;
  const controller=new AbortController(),request={};
  data.copernicusController=controller;data.copernicusRequest=request;data.copernicusStatus='loading';
  const current=()=>data.copernicusRequest===request;
  data.copernicusPromise=Promise.resolve().then(()=>fetchInput(bounds,{...selection,source,signal:controller.signal,fetchImpl,
    onProgress:(done,total)=>{if(current()){data.copernicusProgress=`${done}/${total} tiles`;onChange(false);}}
  })).then(value=>{
    if(!current())return;
    data.copernicusBytes=(value.tiles||[]).reduce((sum,tile)=>sum+(tile.pixels?.byteLength||0),0);
    data.cacheBytes=(data.cacheBytes||0)+data.copernicusBytes;
    data.copernicus=value;data.copernicusStatus='ready';data.preferenceRevision=(data.preferenceRevision||0)+1;
  }).catch(cause=>{
    if(!current())return;
    data.copernicusStatus='error';data.copernicusError=cause.message;
  }).finally(()=>{if(current()){data.copernicusRequest=null;onChange(true);}});
}
