const INTERNAL_LAYERS = /^(?:routing-evidence-|study-(?:bounds|draft|download|context|terrain-exterior)|qld-context|shared-map-regions|(?:attempts|sections|alternatives|boundary|recorded|gaps|anchor-escapes|overrides|vertices|ends|end-labels|waypoints|waypoint-labels)(?:$|-))/;

function layerName(layer,properties) {
  const parts=layer.id.replace(/^study-base-/, '').replace(/^(?:world|qld|nsw|canada|vic):/, '')
    .split(/\/label(?:\/|$)/i)[0]
    .split('/').filter(part => !/^\d+$|^\(\d+(?:-\d+)?\)$|^label$|^Hydro Features$|^Land Features$/i.test(part));
  if(parts.some(part=>/^Conservation Area$/i.test(part)))return 'Conservation Area';
  if(parts.some(part=>/^Waterbody(?:$| On Island Inside Waterbody$| Hole Fill$)/i.test(part))&&!parts.includes('Background')) {
    if(parts.some(part=>/^Intermittent$/i.test(part)))return 'Waterbody / intermittent';
    if(parts.some(part=>/^Permanent$/i.test(part)))return 'Waterbody / permanent';
    if(parts.some(part=>/^Liquid Waste$/i.test(part)))return 'Waterbody / liquid waste';
    // Native CBMT IDs can omit the class suffix. These two source families
    // use opposite permanent/intermittent codes; never infer it from colour.
    const source=layer['source-layer']||'';
    if(source==='Waterbody/50k/(12-24)') {
      const kind={0:'intermittent',1:'permanent',2:'liquid waste'}[properties?._symbol];
      if(kind)return `Waterbody / ${kind}`;
    } else if(source==='Waterbody On Island Inside Waterbody/(7-9)') {
      const kind={0:'permanent',1:'intermittent'}[properties?._symbol];
      if(kind)return `Waterbody / ${kind}`;
    }
    return 'Waterbody';
  }
  return parts.join(' / ');
}

export function hoveredLayerName(map, point) {
  if (!point) return '';
  // A transparent protected-area fill can be the first rendered feature.
  // Include the physical layers beneath it, deduplicating casing/fill/labels.
  let features;
  try { features = map.queryRenderedFeatures([point.x, point.y]); }
  catch { return ''; } // A replacement style may not be ready yet.
  const zoom = map.getZoom(), names = new Map(), backgrounds = [];
  for (const {layer, properties} of features) {
    if (!layer?.id || INTERNAL_LAYERS.test(layer.id) || INTERNAL_LAYERS.test(layer.source || '')
      || /contour/i.test(`${layer.id} ${layer['source-layer'] || ''} ${layer.source || ''}`)
      || ['background', 'raster', 'hillshade'].includes(layer.type)
      || layer.layout?.visibility === 'none'
      // Retained parent tiles can still appear in feature queries after their
      // layer's zoom interval ends, even though the painter hides that layer.
      || zoom < (layer.minzoom ?? 0) || zoom >= (layer.maxzoom ?? Infinity)) continue;
    const label = layerName(layer,properties);
    if (!label) continue;
    if (layer.type === 'fill' && (/Geopolitical (?:Region|Boundary)/i.test(label) || /^(?:Land$|Background\b)/i.test(label))) {
      backgrounds.push(label);
      continue;
    }
    const protectedArea = /(?:\bpark\b|conservation area|nature reserve|protected area)/i.test(label);
    const entry = names.get(label);
    if (!entry) names.set(label, {label, protectedArea, physical: layer.type !== 'symbol'});
    else {
      entry.physical ||= layer.type !== 'symbol';
    }
  }
  const entries = [...names.values()];
  // Keep the protected area and physical targets ahead of unrelated place
  // labels. Dense labels must not use all the slots above the actual ground.
  const area = entries.find(entry => entry.protectedArea);
  const selected = [...(area ? [area] : []),
    ...entries.filter(entry => entry.physical && !entry.protectedArea),
    ...entries.filter(entry => entry !== area && (!entry.physical || entry.protectedArea))].slice(0, 3);
  if (selected.length) return selected.map(({label}) => label).join(' · ');
  // The Canadian ocean backdrop covers entire tiles, including inland areas;
  // report the overlying land instead when no more specific feature exists.
  return backgrounds.find(label => !/^Background\b/i.test(label)) || backgrounds[0] || '';
}

export async function copyMapCoordinates(position,{clipboard=globalThis.navigator?.clipboard,document=globalThis.document}={}) {
  const lng=position.lng>=-180&&position.lng<=180?position.lng:((position.lng+180)%360+360)%360-180;
  const text=`${position.lat.toFixed(6)}, ${lng.toFixed(6)}`;
  if(clipboard?.writeText) {
    try { await clipboard.writeText(text); return text; } catch { /* Try the LAN-compatible copy path. */ }
  }
  const field=document.createElement('textarea'),focused=document.activeElement,selection=document.getSelection?.();
  const ranges=selection?Array.from({length:selection.rangeCount},(_,i)=>selection.getRangeAt(i).cloneRange()):[];
  field.value=text;field.readOnly=true;field.style.cssText='position:fixed;left:-9999px;top:0;opacity:0';
  document.body.append(field);
  try { field.select();if(!document.execCommand('copy'))throw new Error('Could not copy coordinates'); }
  finally { field.remove();focused?.focus?.({preventScroll:true});if(selection){selection.removeAllRanges();for(const range of ranges)selection.addRange(range);} }
  return text;
}

export function setCoordinateReadout(element,position,detail='',overlay='') {
  const coordinates=`${position.lat.toFixed(5)}, ${position.lng.toFixed(5)}`,suffix=detail?` · ${detail}`:'';
  const doc=element.ownerDocument;
  if(!doc){element.textContent=coordinates+suffix+(overlay?' · '+overlay:'');return;}
  let value=element.querySelector('.map-coordinate-value'),rest=element.querySelector('.map-coordinate-detail');
  if(!value||!rest) {
    value=doc.createElement('span');value.className='map-coordinate-value';
    rest=doc.createElement('span');rest.className='map-coordinate-detail';element.replaceChildren(value,rest);
  }
  value.textContent=coordinates;rest.textContent=suffix;
  let line=element.querySelector('.map-coordinate-overlays');
  if(overlay&&!line){line=doc.createElement('span');line.className='map-coordinate-overlays';element.append(line);}
  if(line){line.textContent=overlay;line.hidden=!overlay;}

}

export function attachMapCoordinates({ map, element, render, canCopy=()=>true, copy=copyMapCoordinates, onCopy,
  reducedMotion=()=>globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches===true,
  schedule=setTimeout,cancel=clearTimeout, overlayReadout }) {
  let pointer,toast,status,wave,timer,disposed=false,copyRevision=0;
  const clearFeedback=()=>{
    cancel(timer);timer=undefined;toast?.remove();wave?.remove();wave=null;
    element?.classList?.remove('map-coordinates-copied');
  };
  const draw=(position,point)=>{
    const layer=hoveredLayerName(map,point);
    const overlay=overlayReadout?.(point?position:null)||'';
    if(render)render(position,layer,overlay);
    else setCoordinateReadout(element,position,`zoom ${map.getZoom().toFixed(1)}${layer?` · ${layer}`:''}`,overlay);
  };
  const copied=async event=>{
    const original=event.originalEvent;
    if(event.defaultPrevented||original?.defaultPrevented||(original?.button??0)!==0||original?.ctrlKey||original?.metaKey||original?.altKey||original?.shiftKey||!canCopy(event))return;
    const revision=++copyRevision;
    let message,success=false;
    try { message=`Copied ${await copy(event.lngLat)}`;success=true; }
    catch { message='Could not copy coordinates'; }
    if(disposed||revision!==copyRevision)return;
    clearFeedback();
    const container=map.getContainer?.(),doc=container?.ownerDocument;
    if(success) {
      const point=map.project?.(event.lngLat)||event.point;
      if(point)pointer={x:point.x,y:point.y};
      draw(event.lngLat,point);
      element?.classList?.add('map-coordinates-copied');
      if(container&&point&&!reducedMotion()) {
        wave=doc.createElement('div');wave.className='map-copy-wave';wave.setAttribute('aria-hidden','true');
        wave.style.left=`${point.x}px`;wave.style.top=`${point.y}px`;container.append(wave);
      }
      if(container&&!onCopy){status||=doc.createElement('div');status.className='map-copy-status';status.setAttribute('role','status');status.textContent=message;container.append(status);}
      timer=schedule(clearFeedback,1000);
    } else if(container&&!onCopy) {
      toast||=doc.createElement('div');toast.className='map-copy-notice';toast.setAttribute('role','status');toast.textContent=message;
      container.append(toast);timer=schedule(clearFeedback,2000);
    }
    onCopy?.(message);
  };
  map.on('click',copied);
  const update = () => {
    const position = pointer ? map.unproject(pointer) : map.getCenter();
    draw(position,pointer);
  };
  const movedPointer = event => {
    pointer = { x: event.point.x, y: event.point.y };
    update();
  };
  const leftMap = () => { pointer = undefined; update(); };
  map.on('mousemove', movedPointer);
  map.on('mouseout', leftMap);
  // Camera movement includes button/scroll/touch zooms and panning. Reproject
  // the stationary pointer so its coordinate does not refer to the old camera.
  map.on('move', update);
  map.on('resize', update);
  // Refresh a stationary hover after tiles arrive or the basemap changes.
  map.on('idle', update);
  map.on('overlayreadout', update);
  update();
  return () => {
    disposed=true;copyRevision++;clearFeedback();status?.remove();map.off('click',copied);
    map.off('mousemove', movedPointer);
    map.off('mouseout', leftMap);
    map.off('move', update);
    map.off('resize', update);
    map.off('idle', update);
    map.off('overlayreadout', update);
  };
}
