// Keep the exact camera in share links and in-page Map/Routing transitions.
export function navigationCamera(location=globalThis.location) {
  const raw=new URLSearchParams(location?.search).get('view');
  if(!raw){
    const fields=String(location?.hash||'').replace(/^#/,'').split('/');
    if(fields.length<3||fields.length>5||fields.some(value=>!value.trim()||!Number.isFinite(Number(value))))return null;
    const [zoom,lat,lng,bearing=0,pitch=0]=fields.map(Number);
    return navigationCamera({search:'?view='+[lng,lat,zoom,bearing,pitch].join(',')});
  }
  const values=raw.split(',');
  if(values.length!==5||values.some(value=>!value.trim()||!Number.isFinite(Number(value))))return null;
  const [lng,lat,zoom,bearing,pitch]=values.map(Number);
  if(Math.abs(lng)>180||Math.abs(lat)>85.05112878||zoom<0||zoom>24||Math.abs(bearing)>360||pitch<0||pitch>85)return null;
  return {center:[lng,lat],zoom,bearing,pitch};
}

export function mapNavigationURL(map,href,{location=globalThis.location,newStudy=false}={}) {
  const {lng,lat}=map.getCenter(),url=new URL(href,location.href);
  const view=[lng>=-180&&lng<=180?lng:((lng+180)%360+360)%360-180,lat,map.getZoom(),map.getBearing(),map.getPitch()].join(',');
  url.hash='';url.searchParams.set('view',view);url.searchParams.set('terrain',map.getPitch()>0?'mapterhorn':'off');
  if(newStudy&&url.pathname==='/routing/')url.searchParams.set('new','1');else url.searchParams.delete('new');
  return url.pathname+url.search;
}

const navigationPaths={m:'/',r:'/routing/'};
const editingTarget='input,textarea,select,[role="textbox"]';
const dialogTarget='dialog[open],[role="dialog"][aria-modal="true"]:not([hidden])';

export function attachShiftScrollPan(map,{
  window=globalThis.window,now=()=>performance.now(),
}={}) {
  // Pinned MapLibre 6.19 has no public custom-handler registration. Feed its
  // native gesture manager so one swipe has one movement lifecycle and camera
  // updates run inside its render frame, just like mouse dragging. panBy(0 ms)
  // ends the movement every frame, rebuilding terrain buffers and overlays.
  const manager=map._handlerManager,name='qtopoShiftScrollPan';
  const index=manager?._handlers?.findIndex(entry=>entry.handler===map.scrollZoom)??-1;
  if(index<0||typeof manager._add!=='function'||typeof manager._triggerRenderFrame!=='function')
    throw new Error('Shift panning requires the pinned MapLibre gesture manager');
  let panning=false,lastWheel=-Infinity,dx=0,dy=0,originalEvent,around;
  const reset=()=>{
    panning=false;lastWheel=-Infinity;dx=dy=0;originalEvent=around=undefined;
  };
  const cancel=()=>{
    if(!panning)return;
    reset();manager._triggerRenderFrame();
  };
  const wheel=(e,point)=>{
    const time=now();
    // Pinch zoom and controls retain their normal behavior, including mid-glide.
    if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||
      map.dragPan?.isEnabled()===false||e.target?.isContentEditable||e.target?.closest?.(editingTarget)||
      !Number.isFinite(e.deltaX)||!Number.isFinite(e.deltaY)){
      reset();return;
    }
    // Native momentum belongs to the preceding gesture. Fresh finger movement
    // without Shift must zoom immediately, even while that pan is still coasting.
    const continuing=panning&&time-lastWheel<=200;
    const pan=typeof e.momentum==='boolean'?(e.momentum?continuing:e.shiftKey):e.shiftKey||continuing;
    // Older browsers lack the momentum flag; use an idle boundary only there.
    if(!pan){reset();return;}
    e.preventDefault();
    panning=true;lastWheel=time;originalEvent=e;around=point;
    const canvas=map.getCanvas();
    dx-=e.deltaX*(e.deltaMode===1?16:e.deltaMode===2?canvas.clientWidth:1);
    dy-=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1);
    return {needsRenderFrame:true,timeout:{delay:200,token:e}};
  };
  const handler={
    enable(){},disable:cancel,isEnabled:()=>true,isActive:()=>panning,reset,wheel,
    keydown:e=>{if(!['Shift','Control','Alt','Meta'].includes(e.key))cancel();},
    renderFrame(){
      if(!panning||(!dx&&!dy))return;
      const panDelta=around.clone();panDelta.x=dx;panDelta.y=dy;dx=dy=0;
      // The OS supplies inertia. Do not add MapLibre's mouse-drag fling to it.
      // Native drag anchors at the pointer after its delta. The wheel pointer
      // stays still, so supply that endpoint explicitly (important under pitch).
      return {panDelta,around:around.add(panDelta),originalEvent,noInertia:true};
    },
    onTimeout(token){
      if(token!==originalEvent)return;
      reset();return {needsRenderFrame:true};
    },
  };
  manager._add(name,handler);
  const registration=manager._handlers.pop();
  manager._handlers.splice(index,0,registration);
  const remove=()=>{
    if(panning||manager._eventsInProgress.drag?.handlerName===name)manager.stop(true);
    reset();
    const at=manager._handlers.indexOf(registration);
    if(at>=0)manager._handlers.splice(at,1);
    delete manager._handlersById[name];delete manager._previousActiveHandlers[name];
    map.off('remove',remove);
    window?.removeEventListener('pointerdown',cancel,true);
  };
  map.on('remove',remove);
  window?.addEventListener('pointerdown',cancel,true);
  return remove;
}

export function attachNavigationShortcuts({
  document=globalThis.document,location=globalThis.location,
  links=[...document.querySelectorAll('.app-navigation a')],
  beforeNavigate=()=>{},tabToSearch=false,
}={}) {
  const shortcuts=new Map();
  for(const link of links){
    const url=new URL(link.href,location.href);
    if(url.origin!==location.origin||!Object.values(navigationPaths).includes(url.pathname))continue;
    const key=url.pathname==='/'?'m':'r';
    if(!shortcuts.has(key)){
      shortcuts.set(key,link);
      link.setAttribute?.('aria-keyshortcuts',key.toUpperCase());
    }
  }
  const visible=node=>node&&!node.hidden&&!node.closest?.('[hidden],[inert]')&&(!node.getClientRects||node.getClientRects().length>0);
  const keydown=event=>{
    if(event.defaultPrevented||event.repeat||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    const key=event.key?.toLowerCase();
    if(key!=='tab'&&!shortcuts.has(key))return;
    if(document.querySelector?.(dialogTarget))return;
    try { if(document.querySelector?.('[popover]:popover-open'))return; }
    catch { /* Older browsers do not recognize :popover-open. */ }
    const target=event.target;
    if(target?.isContentEditable||target?.closest?.(editingTarget))return;
    if(key==='tab'){
      if(!tabToSearch||(target!==document.body&&target!==document.documentElement&&!target?.matches?.('.maplibregl-canvas')))return;
      const search=document.getElementById?.('map-search-input');
      if(!visible(search)||search.disabled||search===document.activeElement)return;
      event.preventDefault();
      search.focus({preventScroll:true});
      return;
    }
    const link=shortcuts.get(key);
    if(!visible(link)||location.pathname===navigationPaths[key])return;
    event.preventDefault();
    beforeNavigate();
    link.click();
  };
  document.addEventListener?.('keydown',keydown);
  return ()=>document.removeEventListener?.('keydown',keydown);
}

export function attachMapNavigation(map,{document=globalThis.document,location=globalThis.location,window=globalThis.window,history=globalThis.history,onNavigate,onError=()=>{},writeMapAddress=!!onNavigate,mayWriteCamera=()=>true}={}) {
  const links=[...document.querySelectorAll('.app-navigation a')].filter(link=>{
    const url=new URL(link.href,location.href);
    return url.origin===location.origin&&['/','/routing/'].includes(url.pathname);
  });
  const mode=()=>location.pathname==='/'?'map':'routing';
  let stopped=false,pending=Promise.resolve();
  const target=(next,newStudy)=>{
    const url=new URL(location.href);url.pathname=next==='map'?'/':'/routing/';
    url.searchParams.delete('account');
    if(!mayWriteCamera()){
      if(newStudy&&next==='routing')url.searchParams.set('new','1');else url.searchParams.delete('new');
      return url.pathname+url.search;
    }
    return mapNavigationURL(map,url.href,{location,newStudy});
  };
  const update=()=>{
    if(writeMapAddress&&mayWriteCamera())history.replaceState(history.state,'',mapNavigationURL(map,location.href,{location,newStudy:new URL(location.href).searchParams.get('new')==='1'}));
    for(const link of links){
      const next=new URL(link.href,location.href).pathname==='/'?'map':'routing';
      link.href=target(next,mode()==='map'&&next==='routing');
      if(onNavigate){if(next===mode())link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');}
    }
  };
  // Serialize transitions so a rapid click cannot reopen an older draft after
  // the user has already returned to Map. The map and its tile cache stay owned
  // by the shared application; this module only changes history and controls.
  const navigate=(next,{newStudy=next==='routing',replace=false,pop=false}={})=>{
    if(!['map','routing'].includes(next))return Promise.reject(new Error('Unknown map view'));
    const work=async()=>{
      if(stopped)return;
      if(!pop&&next===mode())return;
      const before=location.href;
      if(!onNavigate){location.assign(target(next,newStudy));return;}
      if(!pop)history[replace?'replaceState':'pushState']({qtopoMode:next},'',target(next,newStudy));
      try{await onNavigate({mode:next,newStudy:next==='routing'&&newStudy});}
      catch(error){if(!pop)history.replaceState(null,'',before);update();throw error;}
      update();
    };
    const result=pending.then(work);pending=result.catch(()=>{});return result;
  };
  const click=event=>{
    if(!onNavigate||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    const link=event.currentTarget;
    if(link.target&&link.target!=='_self'||link.hasAttribute('download'))return;
    event.preventDefault();
    const next=new URL(link.href,location.href).pathname==='/'?'map':'routing';
    void navigate(next).catch(onError);
  };
  const pop=()=>{
    if(!onNavigate||!['/','/routing/'].includes(location.pathname))return;
    void navigate(mode(),{pop:true,newStudy:mode()==='routing'}).catch(onError);
  };
  map.on('moveend',update);
  for(const link of links){link.addEventListener('pointerdown',update);link.addEventListener('click',click);}
  if(onNavigate)window?.addEventListener('popstate',pop);
  const removeShortcuts=attachNavigationShortcuts({document,location,links,beforeNavigate:update,tabToSearch:true});
  update();
  const remove=()=>{
    stopped=true;removeShortcuts();map.off('moveend',update);
    for(const link of links){link.removeEventListener('pointerdown',update);link.removeEventListener('click',click);}
    window?.removeEventListener('popstate',pop);map.off('remove',remove);
  };
  remove.navigate=navigate;
  map.on('remove',remove);
  return remove;
}
