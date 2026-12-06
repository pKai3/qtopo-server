// Mapterhorn's public Terrarium tiles: https://mapterhorn.com/data-access/
export const MAPTERHORN_DEM = Object.freeze({
  type: 'raster-dem', tiles: ['/terrain/mapterhorn/{z}/{x}/{y}.webp'],
  encoding: 'terrarium', tileSize: 512, maxzoom: 16,
  attribution: '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Terrain: Mapterhorn & contributors</a>',
});
export const GLO30_HILLSHADE_SOURCE=Object.freeze({type:'raster',tiles:['/overlays/hillshade/glo30-v1/{z}/{x}/{y}.png'],
  tileSize:256,minzoom:8,maxzoom:12,attribution:'Contains modified Copernicus WorldDEM-30 data © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018; provided under COPERNICUS by the European Union and ESA.'});
// Match the live overlay: its original 40% alpha is the 70% control setting.
export function mapterhornHillshadePaint(opacity) {
  const alpha=Number((opacity*(0.4/0.7)).toFixed(6));
  return {'hillshade-illumination-anchor':'map','hillshade-exaggeration':0.5,
    'hillshade-shadow-color':`rgba(0,0,0,${alpha})`,
    'hillshade-highlight-color':`rgba(255,255,255,${alpha})`,
    'hillshade-accent-color':`rgba(0,0,0,${alpha})`};
}
export const TERRAIN_SOURCE = 'mapterhorn-terrain';
export const TERRAIN_MAX_VIEW_ZOOM = 15;

// A temporary raster-DEM failure leaves the tile in MapLibre's errored state.
// Retry only those tiles, not the whole source, so good terrain stays visible.
export function attachMapterhornRetry(map,{events=globalThis,now=Date.now,schedule=setTimeout,cancel=clearTimeout,delays=[750,2500,6000]}={}) {
  if(typeof map.refreshTiles!=='function')return {handles:()=>false,dispose(){}};
  const ids=new Set([TERRAIN_SOURCE,'mapterhorn-hillshade','mapterhorn-smooth-hillshade']);
  const failed=new Map(), recovering=new WeakSet();
  let timer,disposed=false;
  function key(event) {
    const {sourceId,tile}=event,coords=tile?.tileID?.canonical;
    if(!ids.has(sourceId)||!coords||![coords.z,coords.x,coords.y].every(Number.isInteger))return null;
    return sourceId+'/'+coords.z+'/'+coords.x+'/'+coords.y;
  }
  function arm() {
    if(timer!==undefined){cancel(timer);timer=undefined;}
    if(disposed)return;
    let next=Infinity;
    for(const [id,job]of failed) {
      if(map.getSource(job.sourceId)!==job.source)failed.delete(id);
      else next=Math.min(next,job.due);
    }
    if(Number.isFinite(next))timer=schedule(retry,Math.max(0,next-now()));
  }
  function retry() {
    timer=undefined;
    const time=now(),batches=new Map();
    for(const [id,job]of failed) {
      if(map.getSource(job.sourceId)!==job.source){failed.delete(id);continue;}
      if(job.due>time)continue;
      job.due=Infinity;job.tries++;
      if(!batches.has(job.sourceId))batches.set(job.sourceId,[]);
      batches.get(job.sourceId).push(job.coords);
    }
    for(const [id,coords]of batches)map.refreshTiles(id,coords);
    arm();
  }
  function onError(event) {
    const id=key(event),status=event.error?.status;
    if(!id||event.tile.aborted||event.error?.name==='AbortError'||(status>=400&&status<500&&![408,429].includes(status)))return;
    const source=map.getSource(event.sourceId);
    if(!source)return;
    let job=failed.get(id);
    if(!job||job.source!==source||job.tile.aborted){
      // A new tile object means the user panned away and back.
      job={sourceId:event.sourceId,source,tile:event.tile,coords:event.tile.tileID.canonical,tries:0,due:Infinity};
      failed.delete(id);failed.set(id,job);
      if(failed.size>96)failed.delete(failed.keys().next().value);
    }
    if(job.tries>=delays.length)return;
    recovering.add(event);
    if(!Number.isFinite(job.due)){
      job.due=now()+delays[job.tries];
      arm();
    }
  }
  function onData(event) {
    if(event.sourceDataType!=='content'||event.tile?.state==='errored')return;
    const id=key(event);
    if(id&&failed.delete(id))arm();
  }
  function online() {
    for(const job of failed.values()){job.tries=0;job.due=now()+delays[0];}
    arm();
  }
  function dispose() {
    disposed=true;failed.clear();arm();
    map.off('error',onError);map.off('sourcedata',onData);map.off('styledata',arm);
    events.removeEventListener?.('online',online);
  }
  map.on('error',onError);map.on('sourcedata',onData);map.on('styledata',arm);
  events.addEventListener?.('online',online);
  return {handles:event=>recovering.has(event),dispose};
}


export function attachMapTerrain(map, {document = globalThis.document, storage = globalThis.localStorage,
  location = globalThis.location, history = globalThis.history, position = 'top-right'} = {}) {
  const params = new URLSearchParams(location?.search);
  let enabled = params.get('terrain') === 'mapterhorn', button, container, removed = false, initialView = true, ready = false;
  const recovery=attachMapterhornRetry(map);
  const basemapDetail = new Map(), flatMaxZoom = map.getMaxZoom?.();
  let fullPixelRatio, resizingForMotion = false;
  function setMotionResolution(active) {
    // In pinned MapLibre 6.19, setPixelRatio calls resize(), which can call
    // stop() during a direct mouse/touch drag. That resets the gesture and
    // turns its pointer-up into a click. Use the same backing-store resize
    // without the resize lifecycle; fail closed if the internal hook changes.
    if (resizingForMotion || !map.getPixelRatio || typeof map._resizeInternal!=='function') return;
    let ratio;
    if (active) {
      if (fullPixelRatio !== undefined) return;
      fullPixelRatio = map.getPixelRatio();
      ratio = fullPixelRatio * 0.5;
    } else {
      if (fullPixelRatio === undefined) return;
      ratio = fullPixelRatio;
      fullPixelRatio = undefined;
    }
    resizingForMotion = true;
    try {
      map._overridePixelRatio = ratio;
      map._resizeInternal(false);
      map.triggerRepaint?.();
    } finally { resizingForMotion = false; }
  }
  const moving = () => {
    if (!removed && enabled && map.isMoving?.()) setMotionResolution(true);
  };
  const stopped = () => {
    if (!map.isMoving?.()) setMotionResolution(false);
  };
  function syncZoomLimit(active = enabled) {
    if (!Number.isFinite(flatMaxZoom)) return;
    const max = active ? Math.min(flatMaxZoom, TERRAIN_MAX_VIEW_ZOOM) : flatMaxZoom;
    if (map.getMaxZoom() === max) return;
    const zoom = map.getZoom?.();
    map.setMaxZoom(max);
    // MapLibre's zoom buttons update on move, but setMaxZoom emits no move
    // if the camera was already within bounds (notably when returning flat).
    if (!removed && zoom === map.getZoom?.() && Number.isFinite(zoom)) map.fire?.('move');
  }
  if (!params.has('terrain')) try { enabled = storage?.getItem('qtopo-terrain') === 'mapterhorn'; } catch {}
  function syncBasemapDetail(active = enabled) {
    const style = map.getStyle();
    if (!style || !map.setSourceTileLodParams) return;
    // Basemaps change their feature classes and patterns between tile zooms.
    // Mixing those zooms on one tilted surface leaves rectangular changes in
    // glacier/land cover. Keep their polygon sources at one detail level, with
    // MapLibre's normal 3x tile budget. Dedicated contours, DEM and hillshade
    // retain distance-based detail; their thinning is intentional.
    const wanted = new Set(active ? (style.layers || []).filter(layer => layer.type === 'fill'
      && style.sources?.[layer.source]?.type === 'vector').map(layer => layer.source) : []);
    for (const [id, saved] of basemapDetail) {
      if (wanted.has(id) && map.getSource(id) === saved.source) continue;
      // calculateTileZoom is the public Source callback configured by
      // setSourceTileLodParams. Restore the previous policy, including custom
      // policies, without depending on a hard-coded library default.
      if (saved.previous === undefined) delete saved.source.calculateTileZoom;
      else saved.source.calculateTileZoom = saved.previous;
      basemapDetail.delete(id);
    }
    for (const id of wanted) {
      const source = map.getSource(id);
      if (!source || basemapDetail.has(id)) continue;
      basemapDetail.set(id, { source, previous: source.calculateTileZoom });
      map.setSourceTileLodParams(1, 3, id);
    }
  }
  function apply(styleReady = false) {
    if (removed) return;
    syncZoomLimit();
    if (enabled) moving(); else setMotionResolution(false);
    if (!styleReady && (!ready || !map.getStyle())) return;
    syncBasemapDetail();
    if (enabled) {
      if (!map.getSource(TERRAIN_SOURCE)) map.addSource(TERRAIN_SOURCE, structuredClone(MAPTERHORN_DEM));
      if (map.getTerrain()?.source !== TERRAIN_SOURCE) map.setTerrain({source:TERRAIN_SOURCE,exaggeration:1});
    } else {
      if (map.getTerrain()?.source === TERRAIN_SOURCE) map.setTerrain(null);
      if (map.getSource(TERRAIN_SOURCE)) map.removeSource(TERRAIN_SOURCE);
    }
  }
  function sync() {
    button.textContent = '3D';
    button.setAttribute('aria-pressed', String(enabled));
    button.setAttribute('aria-label', enabled ? 'Turn off 3D terrain' : 'Show 3D terrain');
    button.title = enabled ? 'Return to flat map' : '3D terrain · Mapterhorn';
  }
  function remember() {
    try { storage?.setItem('qtopo-terrain', enabled ? 'mapterhorn' : 'off'); } catch {}
    if (location && history) {
      const url = new URL(location.href); url.searchParams.set('terrain', enabled ? 'mapterhorn' : 'off');
      history.replaceState(history.state, '', url);
    }
  }
  function pitched() {
    // Tilt always uses an elevation surface, including restored camera views.
    // Keep the surface while animating back to flat, then release it at zero.
    const next = map.getPitch() > 0;
    if (next === enabled) return;
    enabled = next; sync(); apply(); remember();
  }
  function toggle() {
    const next = !enabled;
    if (next) { enabled = true; sync(); apply(); remember(); }
    map.easeTo({pitch:next ? 55 : 0,duration:500});
    if (!next) pitched();
  }
  const loaded = () => {
    ready = true;
    if (map.getPitch() > 0) enabled = true;
    sync();
    apply(true);
    if (initialView && enabled && map.getPitch() === 0) map.easeTo({pitch:55,duration:500});
    initialView = false;
  };
  const changed = () => { if (!removed && ready) syncBasemapDetail(); };
  const control = {
    isRetryingTile:recovery.handles,
    onAdd() {
      container = document.createElement('div'); container.className = 'maplibregl-ctrl maplibregl-ctrl-group map-terrain-control';
      button = document.createElement('button'); button.type = 'button'; button.onclick = toggle; container.append(button); sync();
      // Circular mouse rotation flips direction above the canvas midpoint.
      // Keep horizontal bearing consistent without changing vertical tilt.
      map.dragRotate?.enable({around:'center',movement:'linear'}); map.touchPitch?.enable();
      map.on('movestart', moving); map.on('moveend', stopped);
      map.on('pitch', pitched); map.on('style.load', loaded); map.on('styledata', changed);
      // A prepared style can emit style.load before this control attaches.
      // isStyleLoaded() still reports false while its tile requests are
      // pending; getStyle() is present as soon as style setters are legal.
      if (map.getStyle()) loaded();
      return container;
    },
    onRemove() { removed = true; recovery.dispose(); map.off('movestart', moving); map.off('moveend', stopped); setMotionResolution(false); syncBasemapDetail(false); syncZoomLimit(false); map.off('pitch', pitched); map.off('style.load', loaded); map.off('styledata', changed); container.remove(); },
  };
  map.addControl(control, position);
  return control;
}

// Display-only 30 m box average on decoded elevations, before MapLibre shades
// them. Never resize the Terrarium RGB channels: carries between bytes are
// part of the numeric encoding, not colours to interpolate independently.
export const SMOOTH_MAPTERHORN_PROTOCOL='qtopo-mapterhorn-smooth';
export const SMOOTH_MAPTERHORN_ZOOM=14;
const SIZE=512, CIRCUMFERENCE=2*Math.PI*6378137;
const spacing=(z,row)=>CIRCUMFERENCE/(SIZE*2**z)/Math.cosh(Math.PI*(1-2*row/2**z));
export const smoothingRadius=(z,row)=>Math.max(0,Math.round((30/spacing(z,row)-1)/2));
const clamp=(p,low,high)=>Math.min(high,Math.max(low,p));
const wrap=(p,n)=>((p%n)+n)%n;

export function smoothTerrarium({z,y,read,size=SIZE}) {
  const radii=Array.from({length:size},(_,r)=>smoothingRadius(z,y+(r+.5)/size));
  const halo=Math.max(...radii), stride=size+2*halo+1;
  const sums=new Float64Array(stride*stride), counts=new Uint32Array(stride*stride);
  for(let y=0;y<stride-1;y++){
    let sum=0,count=0;
    for(let x=0;x<stride-1;x++){
      const h=read(x-halo,y-halo);
      if(Number.isFinite(h)){sum+=h;count++;}
      const i=(y+1)*stride+x+1;
      sums[i]=sum+sums[i-stride];counts[i]=count+counts[i-stride];
    }
  }
  const output=new Uint8ClampedArray(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const r=radii[y], a=(y+halo-r)*stride+x+halo-r, b=a+2*r+1;
    const c=a+(2*r+1)*stride,d=b+(2*r+1)*stride;
    const n=counts[d]-counts[c]-counts[b]+counts[a];
    const encoded=clamp(Math.round(((n?(sums[d]-sums[c]-sums[b]+sums[a])/n:0)+32768)*256),0,16777215);
    const i=(y*size+x)*4;
    output[i]=encoded>>>16;output[i+1]=(encoded>>>8)&255;output[i+2]=encoded&255;output[i+3]=255;
  }
  return output;
}

const installed=new WeakSet();
export function installMapterhornSmoothing(maplibre) {
  if(installed.has(maplibre))return;
  const decoded=new Map();
  function acquire(z,x,y,signal) {
    signal.throwIfAborted();
    const key=`${z}/${x}/${y}`;
    let entry=decoded.get(key);
    if(!entry){
      const controller=new AbortController();
      entry={controller,users:0,settled:false};
      entry.promise=(async()=>{
        const response=await fetch(`/terrain/mapterhorn/${key}.webp`,{signal:controller.signal});
        if(!response.ok)throw Object.assign(new Error('Mapterhorn elevation tile unavailable'),{status:response.status});
        const bitmap=await createImageBitmap(await response.blob(),{colorSpaceConversion:'none'});
        try {
          if(bitmap.width!==SIZE||bitmap.height!==SIZE)throw new Error('Unexpected Mapterhorn tile size');
          const canvas=new OffscreenCanvas(SIZE,SIZE),context=canvas.getContext('2d');
          context.drawImage(bitmap,0,0);
          return context.getImageData(0,0,SIZE,SIZE).data;
        } finally {bitmap.close();}
      })().then(data=>{entry.settled=true;return data;},error=>{
        if(decoded.get(key)===entry)decoded.delete(key);
        throw error;
      });
    }
    decoded.delete(key);decoded.set(key,entry);
    for(const [old,item]of decoded){
      if(decoded.size<=32)break;
      if(item.settled&&!item.users)decoded.delete(old);
    }
    entry.users++;
    return new Promise((resolve,reject)=>{
      const release=()=>{
        signal.removeEventListener('abort',onAbort);
        if(--entry.users===0&&!entry.settled){
          if(decoded.get(key)===entry)decoded.delete(key);
          entry.controller.abort();
        }
      };
      const onAbort=()=>{release();reject(signal.reason);};
      signal.addEventListener('abort',onAbort,{once:true});
      entry.promise.then(data=>{if(!signal.aborted){release();resolve(data);}},
        error=>{if(!signal.aborted){release();reject(error);}});
    });
  }
  maplibre.addProtocol(SMOOTH_MAPTERHORN_PROTOCOL,async({url},{signal})=>{
    const coords=new RegExp('^'+SMOOTH_MAPTERHORN_PROTOCOL+'://(\\d+)/(\\d+)/(\\d+)\\.webp$').exec(url);
    if(!coords)throw new Error('Invalid Mapterhorn tile URL');
    const [z,x,y]=coords.slice(1).map(Number), n=2**z;
    if(z>SMOOTH_MAPTERHORN_ZOOM||x>=n||y>=n)throw new Error('Invalid Mapterhorn tile coordinates');
    if(!smoothingRadius(z,y)&&!smoothingRadius(z,y+1)){
      const response=await fetch(`/terrain/mapterhorn/${z}/${x}/${y}.webp`,{signal});
      if(!response.ok)throw Object.assign(new Error('Mapterhorn elevation tile unavailable'),{status:response.status});
      return {data:await response.arrayBuffer()};
    }
    const tiles=await Promise.all([-1,0,1].flatMap(dy=>[-1,0,1].map(dx=>
      acquire(z,wrap(x+dx,n),clamp(y+dy,0,n-1),signal))));
    signal.throwIfAborted();
    const output=smoothTerrarium({z,y,read:(px,py)=>{
      py=clamp(py,-y*SIZE,(n-y)*SIZE-1);
      const dx=Math.floor(px/SIZE),dy=Math.floor(py/SIZE);
      const data=tiles[(dy+1)*3+dx+1],i=(wrap(py,SIZE)*SIZE+wrap(px,SIZE))*4;
      return data[i+3]?data[i]*256+data[i+1]+data[i+2]/256-32768:NaN;
    }});
    const canvas=new OffscreenCanvas(SIZE,SIZE);
    canvas.getContext('2d').putImageData(new ImageData(output,SIZE,SIZE),0,0);
    return {data:canvas.transferToImageBitmap()};
  });
  installed.add(maplibre);
}
