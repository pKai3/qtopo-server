// Display preferences are independent of routing data and preparation jobs.
export function routingDisplaySettings({contours,overlays}={}) {
  const object=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  contours=object(contours);
  return {
    contours:{source:contours.source==='base'?'base':'dem',intervals:Object.fromEntries(
      Object.entries(object(contours.intervals)).filter(([,value])=>Number.isFinite(value)&&value>0&&value<=10000))},
    overlays:{hillshade:'mapterhorn',hillshadeOpacity:0.6,...object(overlays)},
  };
}

// One automatic appearance per document. Map and Routing share the document;
// a full load naturally gets a new instance without storing a preference.
export function attachRoutingHelp({dialog,button,hasOtherDialog=()=>false}) {
  let shown=false;
  const open=()=>{
    if(dialog.open||hasOtherDialog())return false;
    dialog.showModal();
    shown=true;
    return true;
  };
  button.addEventListener('click',open);
  dialog.addEventListener('keydown',event=>{
    if(event.key==='Escape')event.stopPropagation(); // Keep native cancel.
  });
  return {
    enter(mode) { return mode==='routing'&&!shown&&open(); },
  };
}
