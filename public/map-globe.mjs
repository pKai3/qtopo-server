// Only the camera projection changes. Tile URLs, study bounds, and routing
// coordinates remain in their original Web Mercator / longitude-latitude form.
const key='qtopo-map-globe';
export function createGlobeControl({mapMode=()=>true,storage,document=globalThis.document}={}){
  if(storage===undefined)try{storage=globalThis.localStorage;}catch{}
  let wanted=true,map,group,button;
  try{wanted=storage?.getItem(key)!=='off';}catch{}
  const click=()=>{
    if(!mapMode())return;
    wanted=!wanted;try{storage?.setItem(key,wanted?'on':'off');}catch{}
    sync();
  };
  function sync(){
    if(!map||!button)return;
    const available=mapMode(),type=available&&wanted?'globe':'mercator';
    group.hidden=!available;
    button.setAttribute('aria-pressed',String(type==='globe'));
    button.title=type==='globe'?'Switch to flat map':'Show globe when zoomed out';
    if(map.getStyle()&&(map.getProjection()?.type??'mercator')!==type)map.setProjection({type});
  }
  return {
    sync,
    onAdd(value){
      map=value;
      group=document.createElement('div');group.className='maplibregl-ctrl maplibregl-ctrl-group qtopo-globe-control';
      button=document.createElement('button');button.type='button';button.setAttribute('aria-label','Globe projection');
      button.innerHTML='<svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"><circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.3" ry="9.5"/><path d="M2.5 12h19M4.5 6.5q7.5 3 15 0m-15 11q7.5-3 15 0"/></svg>';
      group.append(button);button.addEventListener('click',click);
      map.on('style.load',sync);sync();return group;
    },
    onRemove(){
      map?.off('style.load',sync);button?.removeEventListener('click',click);group?.remove();
      button=group=map=null;
    },
  };
}
