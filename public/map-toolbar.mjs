// The navigation and place search stay visible above the independently moving drawer.
export function attachMapToolbar(toolbar, {document=globalThis.document}={}) {
  const update=()=>document.body.style.setProperty('--map-toolbar-height',`${toolbar.getBoundingClientRect().height}px`);
  const Observer=document.defaultView.ResizeObserver;
  const observer=new Observer(update);observer.observe(toolbar);update();
  return {destroy(){observer.disconnect();document.body.style.removeProperty('--map-toolbar-height');}};
}
