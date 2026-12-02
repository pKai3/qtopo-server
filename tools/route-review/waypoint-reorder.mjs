import {normalizeWaypointNames,pruneStraightLegs} from './core.mjs';

// Reorder identities, then use the same naming/override rules as other edits.
// Returning the original section makes a cancelled or unchanged drop a no-op.
export function reorderWaypoints(section,id,beforeId) {
  const original=section?.waypoints||[],index=original.findIndex(w=>w.id===id);
  if(index<0||beforeId===id||(beforeId!==null&&!original.some(w=>w.id===beforeId)))return section;
  const waypoints=original.filter(w=>w.id!==id),position=beforeId===null?waypoints.length:waypoints.findIndex(w=>w.id===beforeId);
  waypoints.splice(position,0,original[index]);
  if(waypoints.every((w,i)=>w===original[i]))return section;
  return normalizeWaypointNames(pruneStraightLegs({...section,waypoints:waypoints.map((w,i)=>
    w.autoSummit&&original[i]!==w?{...w,autoSummit:{...w.autoSummit,edited:true}}:w)}));
}

// Rows stay in place during a drag, so editing controls and model state remain
// untouched. The owner applies a single identity-based edit on a valid drop.
export function createWaypointReorder({container,onReorder,scrollContainer=container,announce=()=>{}}) {
  const document=container.ownerDocument,window=document.defaultView||globalThis,listeners=[];
  const rowSelector='[data-waypoint-id]',handleSelector='[data-waypoint-reorder]';
  const rows=()=>[...container.querySelectorAll(rowSelector)],id=row=>row.dataset.waypointId;
  let active=null,frame=null;
  const on=(target,type,handler,options)=>{if(target?.addEventListener){target.addEventListener(type,handler,options);listeners.push(()=>target.removeEventListener(type,handler,options));}};
  const handleFor=target=>{const handle=target?.closest?.(handleSelector);return handle&&container.contains(handle)&&!handle.disabled?handle:null;};
  const current=()=>active&&rows().length===active.rows.length&&rows().every((row,i)=>row===active.rows[i]&&id(row)===active.ids[i])&&!active.handle.disabled;
  function scrollPort() {
    for(let element=scrollContainer;element;element=element.parentElement) {
      const overflow=window.getComputedStyle?.(element).overflowY;
      if(element.scrollHeight>element.clientHeight+1&&(!overflow||/^(auto|scroll|overlay)$/.test(overflow)))return element;
    }
    const page=document.scrollingElement;
    return page?.scrollHeight>page?.clientHeight+1?page:scrollContainer;
  }
  function viewport(port) {
    if(port===document.scrollingElement)return {top:0,bottom:window.innerHeight||port.clientHeight};
    const bounds=port.getBoundingClientRect();
    return {top:Math.max(0,bounds.top),bottom:Math.min(bounds.bottom,window.innerHeight||bounds.bottom)};
  }
  function clearCues() {
    container.removeAttribute('data-reorder-end');
    for(const row of rows()){row.removeAttribute('data-reorder-active');row.removeAttribute('data-reorder-before');}
  }
  function cleanup() {
    const old=active;active=null;
    if(frame!==null){window.cancelAnimationFrame?.(frame);frame=null;}
    clearCues();
    if(old){old.row.removeAttribute('data-reorder-active');old.handle.setAttribute('aria-pressed','false');
      if(old.kind==='pointer')try{old.handle.releasePointerCapture?.(old.pointerId);}catch{}}
    return old;
  }
  function cancel(message='Reordering cancelled.') {const old=cleanup();if(old?.started&&message)announce(message);}
  function paint() {
    clearCues();if(!active?.started)return;
    active.row.setAttribute('data-reorder-active','');active.handle.setAttribute('aria-pressed','true');
    if(!active.valid)return;
    if(active.beforeId===null)container.setAttribute('data-reorder-end','');
    else active.rows.find(row=>id(row)===active.beforeId)?.setAttribute('data-reorder-before','');
  }
  const position=()=>active.remaining.findIndex(row=>id(row)===active.beforeId);
  function setPosition(index) {
    const beforeId=active.remaining[index]?id(active.remaining[index]):null,changed=beforeId!==active.beforeId;
    active.beforeId=beforeId;paint();
    if(changed)announce(`Waypoint will move to position ${index+1} of ${active.rows.length}.`);
  }
  function begin(handle,kind,event) {
    cancel('');const all=rows(),row=handle.closest(rowSelector),index=all.indexOf(row);
    if(index<0||all.length<2)return false;
    const ids=all.map(id);if(new Set(ids).size!==ids.length||ids.some(value=>!value))return false;
    active={kind,handle,row,rows:all,ids,id:id(row),index,remaining:all.filter(item=>item!==row),beforeId:ids[index+1]??null,scrollPort:scrollPort(),
      valid:true,started:kind==='keyboard',pointerId:event?.pointerId,startX:event?.clientX,startY:event?.clientY,x:event?.clientX,y:event?.clientY};
    handle.focus({preventScroll:true});
    if(kind==='pointer')try{handle.setPointerCapture?.(event.pointerId);}catch{}
    else {paint();announce(`Picked up waypoint ${index+1} of ${all.length}. Use arrow keys to choose a position, Space to drop, or Escape to cancel.`);}
    return true;
  }
  function commit() {
    if(!current()||!active.started||!active.valid){cancel();return;}
    const nextIndex=active.beforeId===null?active.remaining.length:position(),old=cleanup();
    if(nextIndex!==old.index)onReorder({id:old.id,beforeId:old.beforeId});
    announce(`Waypoint ${nextIndex!==old.index?'moved to':'stayed in'} position ${nextIndex+1} of ${old.rows.length}.`);
    rows().find(row=>id(row)===old.id)?.querySelector(handleSelector)?.focus({preventScroll:old.kind!=='keyboard'});
  }
  function updatePointer(x,y) {
    if(!current()){cancel();return;}
    active.x=x;active.y=y;
    if(!active.started&&Math.hypot(x-active.startX,y-active.startY)<4)return;
    active.started=true;
    const box=container.getBoundingClientRect(),view=viewport(active.scrollPort);
    active.valid=box.right>box.left&&view.bottom>view.top&&x>=box.left&&x<=box.right&&y>=view.top&&y<=view.bottom;
    if(!active.valid){paint();return;}
    const index=active.remaining.findIndex(row=>{const bounds=row.getBoundingClientRect();return y<(bounds.top+bounds.bottom)/2;});
    setPosition(index<0?active.remaining.length:index);
  }
  function scrollDelta() {
    if(!active?.valid||!active.started||active.scrollPort.scrollHeight<=active.scrollPort.clientHeight)return 0;
    const bounds=viewport(active.scrollPort),margin=Math.min(32,(bounds.bottom-bounds.top)/4);
    return active.y<bounds.top+margin?-Math.ceil(12*(bounds.top+margin-active.y)/margin)
      :active.y>bounds.bottom-margin?Math.ceil(12*(active.y-bounds.bottom+margin)/margin):0;
  }
  function scheduleScroll() {
    if(frame!==null||!window.requestAnimationFrame||!scrollDelta())return;
    frame=window.requestAnimationFrame(()=>{
      frame=null;if(!active||active.kind!=='pointer'||!current())return cancel();
      const port=active.scrollPort,previous=port.scrollTop;port.scrollTop+=scrollDelta();
      updatePointer(active.x,active.y);
      if(active&&port.scrollTop!==previous)scheduleScroll();
    });
  }
  on(container,'pointerdown',event=>{
    const handle=handleFor(event.target);
    if(!handle||event.isPrimary===false||(event.button!==undefined&&event.button!==0))return;
    if(begin(handle,'pointer',event))event.preventDefault();
  });
  on(document,'pointermove',event=>{
    if(active?.kind!=='pointer'||event.pointerId!==active.pointerId)return;
    event.preventDefault();updatePointer(event.clientX,event.clientY);scheduleScroll();
  },{passive:false});
  on(document,'pointerup',event=>{
    if(active?.kind!=='pointer'||event.pointerId!==active.pointerId)return;
    event.preventDefault();updatePointer(event.clientX,event.clientY);if(active)commit();
  });
  const cancelPointer=event=>{if(active?.kind==='pointer'&&event.pointerId===active.pointerId)cancel();};
  on(document,'pointercancel',cancelPointer);on(container,'lostpointercapture',cancelPointer);
  on(window,'blur',()=>cancel());
  on(window,'resize',()=>cancel());
  on(document,'keydown',event=>{if(active&&event.key==='Escape'){event.preventDefault();cancel();}});
  on(container,'keydown',event=>{
    const handle=handleFor(event.target);if(!handle)return;
    if(event.key==='Tab'){if(active)cancel();return;}
    if(event.key===' '||event.key==='Enter') {
      event.preventDefault();if(event.repeat)return;
      if(active?.kind==='keyboard'&&active.handle===handle)commit();else begin(handle,'keyboard');return;
    }
    if(active?.kind!=='keyboard'||active.handle!==handle||!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
    event.preventDefault();if(!current())return cancel();
    const old=active.beforeId===null?active.remaining.length:position();
    setPosition(event.key==='Home'?0:event.key==='End'?active.remaining.length:Math.max(0,Math.min(active.remaining.length,old+(event.key==='ArrowDown'?1:-1))));
  });
  on(container,'click',event=>{if(handleFor(event.target))event.preventDefault();});
  on(container,'contextmenu',event=>{if(handleFor(event.target))event.preventDefault();});
  function refresh() {
    cancel('');for(const handle of container.querySelectorAll(handleSelector)) {
      handle.style.touchAction='none';handle.setAttribute('aria-pressed','false');
      handle.setAttribute('aria-description','Drag to reorder. Or press Space, use arrow keys, and press Space again to drop. Escape cancels.');
    }
  }
  refresh();return {refresh,cancel,destroy(){cancel('');for(const remove of listeners)remove();},get active(){return !!active;}};
}
