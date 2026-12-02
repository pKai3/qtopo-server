const STORAGE_KEY='qtopo-route-sidebar-tab-v1';

// Markup owns the controls and panels: switching tabs never rebuilds forms,
// changes route settings, or removes listeners attached by the main viewer.
export function attachSidebarTabs({root=document,storage,storageKey=STORAGE_KEY}={}) {
  const tabs=[...root.querySelectorAll('[data-sidebar-tab]')],panels=[...root.querySelectorAll('[data-sidebar-panel]')];
  const scroll=root.querySelector('#sidebar-content'),positions=new Map(),listeners=[];
  let active=null;
  if(storage===undefined)try{storage=globalThis.localStorage;}catch{}
  const available=id=>tabs.some(tab=>tab.dataset.sidebarTab===id)&&panels.some(panel=>panel.dataset.sidebarPanel===id);
  function select(id,{focus=false,persist=true}={}) {
    if(!available(id))return false;
    if(scroll&&active!==id){if(active)positions.set(active,scroll.scrollTop);scroll.scrollTop=0;}
    for(const tab of tabs){const selected=tab.dataset.sidebarTab===id;tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;}
    for(const panel of panels)panel.hidden=panel.dataset.sidebarPanel!==id;
    if(scroll&&active!==id)scroll.scrollTop=positions.get(id)||0;
    active=id;
    if(persist)try{storage?.setItem(storageKey,id);}catch{}
    if(focus)tabs.find(tab=>tab.dataset.sidebarTab===id).focus({preventScroll:true});
    return true;
  }
  function listen(tab,event,handler){tab.addEventListener(event,handler);listeners.push(()=>tab.removeEventListener(event,handler));}
  tabs.forEach((tab,index)=>{
    listen(tab,'click',()=>select(tab.dataset.sidebarTab));
    listen(tab,'keydown',event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      event.preventDefault();
      const next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
      select(tabs[next].dataset.sidebarTab,{focus:true});
    });
  });
  let saved;try{saved=storage?.getItem(storageKey);}catch{}
  select(available(saved)?saved:available('waypoints')?'waypoints':tabs[0]?.dataset.sidebarTab,{persist:false});
  return {select,get active(){return active;},destroy(){for(const remove of listeners)remove();}};
}
