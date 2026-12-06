// Rotate a fixed three-on/three-off dash pattern without changing geometry.
// MapLibre dash units follow line width; the halo uses half the values below.
export function pendingDash(phase) {
  const p=((phase%6)+6)%6;
  return p<=3?[3-p,3,p,0]:[0,6-p,3,p-3];
}

export function createPendingRouteAnimation({map,isVisible=()=>true,
  requestFrame=globalThis.requestAnimationFrame,cancelFrame=globalThis.cancelAnimationFrame,
  document=globalThis.document,motion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')}={}) {
  let pending=false,frame=null,lastStep=null,destroyed=false;
  const layers=['attempts-pending','attempts-pending-halo','attempts-provisional','attempts-provisional-halo'];
  const visible=()=>pending&&!destroyed&&!document?.hidden&&isVisible()
    &&layers.some(id=>map.getLayer(id)&&map.getLayoutProperty?.(id,'visibility')!=='none');
  function stop(){if(frame!==null){cancelFrame?.(frame);frame=null;}}
  function paint(step) {
    if(step===lastStep)return;
    const dash=pendingDash(step*6/20);
    for(let i=0;i<layers.length;i++)if(map.getLayer(layers[i]))map.setPaintProperty(layers[i],'line-dasharray',i%2?dash.map(value=>value/2):dash);
    lastStep=step;
  }
  function tick(time) {
    frame=null;
    if(!visible()||motion?.matches){sync();return;}
    // Twenty small steps per cycle keep paint updates bounded at ~17 Hz.
    paint(Math.floor(time/60)%20);frame=requestFrame(tick);
  }
  function sync() {
    if(!visible()){stop();return;}
    if(motion?.matches||!requestFrame){stop();paint(0);return;}
    if(frame===null)frame=requestFrame(tick);
  }
  const restyle=()=>{lastStep=null;sync();};
  function destroy() {
    destroyed=true;stop();map.off?.('style.load',restyle);map.off?.('remove',destroy);
    document?.removeEventListener?.('visibilitychange',sync);motion?.removeEventListener?.('change',sync);
  }
  map.on('style.load',restyle);map.on('remove',destroy);
  document?.addEventListener?.('visibilitychange',sync);motion?.addEventListener?.('change',sync);
  return {setPending(value){pending=!!value;sync();},sync,destroy};
}

// A continuous red base keeps the blocked geometry legible, even with the
// moving white stripe off or when the user has reduced motion enabled.
export function blockedRoutePaint(time) {
  const pulse=(1-Math.cos(2*Math.PI*time/2400))/2;
  return {width:4.25+1.5*pulse,stripe:pendingDash(time/210).map(value=>value*1.8)};
}

export function createBlockedRouteAnimation({map,isVisible=()=>true,
  requestFrame=globalThis.requestAnimationFrame,cancelFrame=globalThis.cancelAnimationFrame,
  document=globalThis.document,motion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')}={}) {
  let active=false,frame=null,lastStep=null,destroyed=false;
  const visible=()=>active&&!destroyed&&!document?.hidden&&isVisible()
    &&map.getLayer('blocked-route')&&map.getLayoutProperty?.('blocked-route','visibility')!=='none';
  function paint(step){
    if(step===lastStep)return;
    lastStep=step;
    const {width,stripe}=blockedRoutePaint(step*75);
    if(map.getLayer('blocked-route'))map.setPaintProperty('blocked-route','line-width',width);
    if(map.getLayer('blocked-route-stripe'))map.setPaintProperty('blocked-route-stripe','line-dasharray',stripe);
  }
  function stop(){
    if(frame!==null){cancelFrame?.(frame);frame=null;}
  }
  function tick(time){
    frame=null;
    if(!visible()||motion?.matches){sync();return;}
    paint(Math.floor(time/75));frame=requestFrame(tick);
  }
  function sync(){
    if(!visible()){stop();return;}
    if(motion?.matches||!requestFrame){stop();paint(0);return;}
    if(frame===null)frame=requestFrame(tick);
  }
  const restyle=()=>{lastStep=null;sync();};
  const destroy=()=>{
    destroyed=true;stop();map.off?.('style.load',restyle);map.off?.('remove',destroy);
    document?.removeEventListener?.('visibilitychange',sync);motion?.removeEventListener?.('change',sync);
  };
  map.on('style.load',restyle);map.on('remove',destroy);
  document?.addEventListener?.('visibilitychange',sync);motion?.addEventListener?.('change',sync);
  return {setActive(value){active=!!value;sync();},sync,destroy};
}
