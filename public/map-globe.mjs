// Only the camera projection changes. Tile URLs, study bounds, and routing
// coordinates remain in their original Web Mercator / longitude-latitude form.
const key='qtopo-map-globe';
export const FIRST_FLAT_ZOOM=6;
export const GLOBE_MIN_ZOOM=2;
const zoomLimits=new WeakMap();
function limitsFor(map){
  if(!zoomLimits.has(map))zoomLimits.set(map,{basemap:map.getMinZoom(),globe:false});
  return zoomLimits.get(map);
}
export function effectiveMapMinZoom(map,basemap){
  return Math.max(basemap,limitsFor(map).globe?GLOBE_MIN_ZOOM:0);
}
export function setBasemapMinZoom(map,basemap){
  limitsFor(map).basemap=basemap;
  const minimum=effectiveMapMinZoom(map,basemap);
  if(map.getMinZoom()!==minimum)map.setMinZoom(minimum);
}
function setGlobeFloor(map,enabled){
  const limits=limitsFor(map);
  limits.globe=enabled;
  setBasemapMinZoom(map,limits.basemap);
}

// Interpolate in MapLibre instead of replacing the projection at z6.
export const OVERVIEW_PROJECTION=['interpolate',['linear'],['zoom'],5,'vertical-perspective',FIRST_FLAT_ZOOM,'mercator'];
export function createGlobeControl({storage,document=globalThis.document}={}){
  if(storage===undefined)try{storage=globalThis.localStorage;}catch{}
  let wanted=true,map,group,button;
  try{wanted=storage?.getItem(key)!=='off';}catch{}
  const click=()=>{
    wanted=!wanted;try{storage?.setItem(key,wanted?'on':'off');}catch{}
    sync();
    setGlobeFloor(map,wanted);
  };
  function sync(){
    if(!map||!button)return;
    const overview=(map.getZoom?.()??0)<FIRST_FLAT_ZOOM;
    const type=wanted?OVERVIEW_PROJECTION:'mercator';
    button.setAttribute('aria-pressed',String(wanted));
    button.title=wanted?(overview?'Switch to flat map':'Globe on when zoomed out; flat at this zoom'):'Show globe when zoomed out';
    if(map.getStyle()&&JSON.stringify(map.getProjection()?.type??'mercator')!==JSON.stringify(type))map.setProjection({type});
  }
  return {
    onAdd(value){
      map=value;
      group=document.createElement('div');group.className='maplibregl-ctrl maplibregl-ctrl-group qtopo-globe-control';
      button=document.createElement('button');button.type='button';button.setAttribute('aria-label','Globe projection');
      button.innerHTML='<svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"><circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.3" ry="9.5"/><path d="M2.5 12h19M4.5 6.5q7.5 3 15 0m-15 11q7.5-3 15 0"/></svg>';
      group.append(button);button.addEventListener('click',click);
      map.on('style.load',sync);map.on('zoom',sync);sync();setGlobeFloor(map,wanted);return group;
    },
    onRemove(){
      map?.off('style.load',sync);map?.off('zoom',sync);button?.removeEventListener('click',click);group?.remove();
      if(map)setGlobeFloor(map,false);
      button=group=map=null;
    },
  };
}
