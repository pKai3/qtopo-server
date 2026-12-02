// Navigation/search stay in the persistent toolbar and study controls stay in
// the drawer. Only the profile preference changes with the compact layout.
export function attachRoutingLayout({shell,panel,profile,media,root=panel.ownerDocument.body,onResize=()=>{},ResizeObserver=globalThis.ResizeObserver}) {
  let compact=false,desktopProfileOpen=profile.open;
  // The profile floats beside the desktop drawer and below it on phones.
  // Measure its height for phone clearance and map readouts, never the canvas.
  function profileHeight() {
    root.style.setProperty('--routing-profile-height',`${profile.getBoundingClientRect().height}px`);
  }
  const profileObserver=new ResizeObserver(profileHeight);
  profileObserver.observe(profile);
  function beginMapInteraction() {
    if(shell.isPhone||shell.isFullscreen)shell.close({persist:false});
  }
  function sync() {
    if(media.matches) {
      if(!compact){desktopProfileOpen=profile.open;profile.open=false;}
    } else {
      if(compact)profile.open=desktopProfileOpen;
    }
    compact=media.matches;profileHeight();onResize();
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
  return {beginMapInteraction,openControls:()=>shell.open({persist:false}),
    destroy(){media.removeEventListener('change',sync);panel.removeEventListener('click',click);
      profileObserver.disconnect();root.style.removeProperty('--routing-profile-height');
      if(compact)profile.open=desktopProfileOpen;},
  };
}
