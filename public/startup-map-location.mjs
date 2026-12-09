// MapLibre uses its normal flight timing up to this limit. If the calculated
// flight would take longer, maxDuration makes it jump rather than fly.
export function createFindMyLocationControl(GeolocateControl){
  return new GeolocateControl({
    positionOptions:{enableHighAccuracy:true},trackUserLocation:true,
    fitBoundsOptions:{maxZoom:15,maxDuration:3000},
  });
}

const isMapPage=location=>['/','/index.html'].includes(location?.pathname);

// Use the fix as a camera only on a fresh, plain browsing Map URL.
export function shouldCenterOnOpen(location=globalThis.location,performance=globalThis.performance){
  if(!isMapPage(location)||location.search||location.hash)return false;
  const type=performance?.getEntriesByType?.('navigation')?.[0]?.type;
  if(type!==undefined)return type==='navigate';
  return ![1,2].includes(performance?.navigation?.type); // Legacy reload / back-forward.
}

export function createStartupMapLocation({
  location=globalThis.location,performance=globalThis.performance,
  geolocation=globalThis.navigator?.geolocation,permissions=globalThis.navigator?.permissions,
}={}){
  const available=isMapPage(location)&&typeof geolocation?.getCurrentPosition==='function';
  const enabled=available&&shouldCenterOnOpen(location,performance);
  let mayCenter=enabled,started=false,cancelled=false,privateCamera=false,detach=()=>{};
  function cancel(){cancelled=true;}
  function cameraInput(){
    // Normal user-directed camera changes can update browse/share links again.
    privateCamera=false;
    mayCenter=false;
  }
  function attach(map,{isBrowsing=()=>true}={}){
    if(started||!available||cancelled)return;
    started=true;
    const container=map.getContainer(),inputs=['pointerdown','touchstart','wheel','keydown'];
    const manual=event=>{if(event.originalEvent)cameraInput();};
    if(enabled){
      for(const type of inputs)container.addEventListener(type,cameraInput,{capture:true,passive:true});
      map.on('movestart',manual);
    }
    const dispose=()=>{
      cancel();
      if(enabled){
        for(const type of inputs)container.removeEventListener(type,cameraInput,true);
        map.off('movestart',manual);
      }
      map.off('remove',dispose);
    };
    detach=dispose;
    map.on('remove',dispose);

    void (async()=>{
      let permission;
      try{permission=(await permissions?.query?.({name:'geolocation'}))?.state;}
      catch{/* Some browsers expose geolocation but not its permission query. */}
      if(cancelled||!isBrowsing()||permission==='denied'||(!enabled&&permission==='granted'))return;
      try{
        geolocation.getCurrentPosition(position=>{
          if(!mayCenter||cancelled||!isBrowsing())return;
          mayCenter=false;
          const {longitude,latitude}=position?.coords||{};
          if(!Number.isFinite(longitude)||!Number.isFinite(latitude)||Math.abs(longitude)>180||Math.abs(latitude)>85.05112878)return;
          // The automatic fix is not a share link. Do not persist its camera
          // coordinates in the URL while the user hasn't chosen a camera.
          privateCamera=true;
          map.jumpTo({center:[longitude,latitude],zoom:Math.max(map.getZoom(),13)});
        },()=>{mayCenter=false;},{enableHighAccuracy:false,maximumAge:0,timeout:10000});
      }catch{mayCenter=false;}
    })();
  }
  return {enabled,attach,cancel,cameraInput,mayWriteCamera:()=>!privateCamera,dispose:()=>detach()};
}
