// Navigation/search stay in the persistent toolbar and study controls stay in
// the drawer. Only the profile preference changes with the compact layout.

// Fit into the largest clear rectangle, rather than assuming that floating
// controls take up a fixed strip. All coordinates are relative to the map.
export function fitPaddingForOverlays({width,height},overlays,margin=20) {
  const inset=Math.min(margin,width/4,height/4);
  const area={left:inset,right:width-inset,top:inset,bottom:height-inset};
  const blocks=overlays.filter(r=>r.right>0&&r.left<width&&r.bottom>0&&r.top<height&&r.right>r.left&&r.bottom>r.top)
    .map(r=>({left:Math.max(area.left,r.left-inset),right:Math.min(area.right,r.right+inset),
      top:Math.max(area.top,r.top-inset),bottom:Math.min(area.bottom,r.bottom+inset)}));
  const edges=[...new Set([area.left,area.right,...blocks.flatMap(r=>[r.left,r.right])])].sort((a,b)=>a-b);
  let best=area,bestSize=0;
  function consider(left,right,top,bottom) {
    const size=(right-left)*(bottom-top);
    if(right>left&&bottom>top&&size>bestSize){best={left,right,top,bottom};bestSize=size;}
  }
  for(let i=0;i<edges.length-1;i++)for(let j=i+1;j<edges.length;j++) {
    const left=edges[i],right=edges[j];let top=area.top;
    const occupied=blocks.filter(r=>r.left<right&&r.right>left).sort((a,b)=>a.top-b.top);
    for(const block of occupied){consider(left,right,top,block.top);top=Math.max(top,block.bottom);}
    consider(left,right,top,area.bottom);
  }
  return {left:best.left,right:width-best.right,top:best.top,bottom:height-best.bottom};
}

export function routingFitPadding(mapElement) {
  const doc=mapElement.ownerDocument,view=doc.defaultView,viewport=mapElement.getBoundingClientRect();
  const selector='#map-toolbar,#map-panel,#route-status,#map-legend-drawer,#elevation-panel,#elevation-panel-toggle,#map-panel-toggle,#map-fullscreen-toggle,#readout,#notice,.maplibregl-ctrl';
  const overlays=[...doc.querySelectorAll(selector)].filter(element=>
    !element.closest('[hidden],[inert],[aria-hidden="true"]')&&element.getClientRects().length&&view.getComputedStyle(element).visibility!=='hidden'
  ).map(element=>{const r=element.getBoundingClientRect();return {
    left:r.left-viewport.left,right:r.right-viewport.left,top:r.top-viewport.top,bottom:r.bottom-viewport.top,
  };});
  return fitPaddingForOverlays(viewport,overlays);
}

// Only vertical overlap matters: the footer's current horizontal position may
// already include this inset and must not feed back into the next measurement.
export function footerInsetForPanel(map,panel,footers,gap=8) {
  return panel&&panel.right>map.left&&panel.left<map.right&&footers.some(footer=>
    footer.height>0&&panel.bottom+gap>footer.top&&panel.top-gap<footer.bottom
  )?Math.max(0,panel.right-map.left):0;
}

export function attachRoutingFooter({map,panel,readout,profile,toolbar,root=panel.ownerDocument.body}) {
  const win=root.ownerDocument.defaultView;
  const info=map.querySelector('.maplibregl-ctrl-attrib-button');
  let frame,inset;
  function measure() {
    frame=null;
    const visible=!panel.inert&&!panel.hidden&&win.getComputedStyle(panel).visibility!=='hidden';
    const next=footerInsetForPanel(map.getBoundingClientRect(),visible?panel.getBoundingClientRect():null,
      [info,readout].filter(Boolean).map(element=>element.getBoundingClientRect()));
    if(next!==inset){inset=next;root.style.setProperty('--routing-footer-left',`${next}px`);}
  }
  function schedule() {if(frame==null)frame=win.requestAnimationFrame(measure);}
  const sizes=new win.ResizeObserver(schedule);
  for(const element of [map,panel,readout,profile,toolbar,info].filter(Boolean))sizes.observe(element);
  const states=new win.MutationObserver(schedule);
  states.observe(root,{attributes:true,attributeFilter:['class','style']});
  states.observe(panel,{attributes:true,attributeFilter:['inert','hidden','class','aria-hidden']});
  panel.addEventListener('transitionend',schedule);
  win.addEventListener('resize',schedule);win.visualViewport?.addEventListener('resize',schedule);
  schedule();
  return ()=>{sizes.disconnect();states.disconnect();win.cancelAnimationFrame(frame);
    panel.removeEventListener('transitionend',schedule);
    win.removeEventListener('resize',schedule);win.visualViewport?.removeEventListener('resize',schedule);
    root.style.removeProperty('--routing-footer-left');};
}

export function attachRoutingLayout({shell,panel,profile,profileToggle,media,root=panel.ownerDocument.body,onResize=()=>{},ResizeObserver=globalThis.ResizeObserver}) {
  let compact=media.matches,profileOpen=profileToggle.getAttribute('aria-expanded')!=='false',desktopProfileOpen=profileOpen;
  let fullscreen=false,windowedProfileOpen=profileOpen,windowedCompact=compact;
  // The profile floats beside the desktop drawer and below it on phones.
  // Measure its height for phone clearance and map readouts, never the canvas.
  function profileHeight() {
    const height=profile.getBoundingClientRect().height;
    root.style.setProperty('--routing-profile-height',`${profileOpen?height:0}px`);
    profileToggle.hidden=height===0;
  }
  function profileState() {
    root.classList.toggle('elevation-panel-closed',!profileOpen);
    profile.inert=!profileOpen;profile.setAttribute('aria-hidden',String(!profileOpen));
    profileToggle.setAttribute('aria-expanded',String(profileOpen));
    const label=profileOpen?'Hide elevation profile':'Show elevation profile';
    profileToggle.setAttribute('aria-label',label);profileToggle.title=label;
    if(!profileOpen&&profile.contains(root.ownerDocument.activeElement))profileToggle.focus();
    profileHeight();
  }
  function toggleProfile() {profileOpen=!profileOpen;profileState();}
  function syncFullscreen() {
    if(fullscreen===shell.isFullscreen)return;
    fullscreen=shell.isFullscreen;
    if(fullscreen){
      windowedProfileOpen=profileOpen;windowedCompact=compact;
      if(!compact)desktopProfileOpen=profileOpen;
      profileOpen=false;
    } else profileOpen=compact===windowedCompact?windowedProfileOpen:compact?false:desktopProfileOpen;
    profileState();
  }
  profileToggle.addEventListener('click',toggleProfile);
  const profileObserver=new ResizeObserver(profileHeight);
  profileObserver.observe(profile);
  function beginMapInteraction() {
    if(shell.isPhone||shell.isFullscreen)shell.close({persist:false});
  }
  function sync() {
    if(!fullscreen&&media.matches) {
      if(!compact){desktopProfileOpen=profileOpen;profileOpen=false;}
    } else if(!fullscreen) {
      if(compact)profileOpen=desktopProfileOpen;
    }
    compact=media.matches;profileState();onResize();
  }
  const draftMapActions=new Set(['study-kind-endpoints','study-append','study-fit-bounds','study-reset-bounds','study-use-search']);
  function click(event) {
    const button=event.target.closest?.('button');
    // A point's own click handler rebuilds its list before this bubbles. The
    // original event path still identifies a legitimate drawer action.
    if(!button||button.disabled||(!panel.contains(button)&&!event.composedPath?.().includes(panel)))return;
    if(draftMapActions.has(button.id)||button.classList.contains('study-point'))beginMapInteraction();
  }
  media.addEventListener('change',sync);panel.addEventListener('click',click);sync();
  // Each visit starts with the controls and profile visible, including phones.
  shell.open({persist:false});
  return {beginMapInteraction,syncFullscreen,openControls:()=>shell.open({persist:false}),
    openProfile(){profileOpen=true;if(!compact)desktopProfileOpen=true;profileState();},
    destroy(){media.removeEventListener('change',sync);panel.removeEventListener('click',click);
      profileObserver.disconnect();root.style.removeProperty('--routing-profile-height');
      profileToggle.removeEventListener('click',toggleProfile);
      root.classList.remove('elevation-panel-closed');profile.inert=false;profile.removeAttribute('aria-hidden');
      profileToggle.setAttribute('aria-expanded','true');},
  };
}
