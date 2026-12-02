// Move the existing search form instead of creating a second form or losing its
// input, results and event handlers when a phone rotates or a window resizes.
export function attachRoutingLayout({shell,panel,header,tools,drawer,profile,media,onResize=()=>{}}) {
  const home=tools.parentNode,next=tools.nextSibling;
  const headerHome=header.parentNode,headerNext=header.nextSibling;
  let compact=false,desktopProfileOpen=profile.open;
  function restoreHeader() {
    headerHome.insertBefore(header,headerNext?.parentNode===headerHome?headerNext:null);
  }
  function restoreTools() {
    home.insertBefore(tools,next?.parentNode===home?next:null);drawer.hidden=true;
  }
  function beginMapInteraction() {
    if(shell.isPhone||shell.isFullscreen)shell.close({persist:false});
  }
  function sync() {
    if(media.matches) {
      if(!compact){desktopProfileOpen=profile.open;profile.open=false;}
      panel.prepend(header);
      drawer.hidden=false;drawer.append(tools);
    } else {
      restoreHeader();restoreTools();
      if(compact)profile.open=desktopProfileOpen;
    }
    compact=media.matches;onResize();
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
      restoreHeader();restoreTools();if(compact)profile.open=desktopProfileOpen;},
  };
}
