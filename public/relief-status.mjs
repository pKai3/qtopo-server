// A bounded catalog check adopts newly published DEMs while preserving
// the camera and selected appearance. Hidden tabs do no polling or preparation.
export function attachReliefUpdates({ onProfiles, element, getView=()=>({}), document: doc = globalThis.document, fetchImpl = globalThis.fetch,
  setTimer = globalThis.setTimeout, clearTimer = globalThis.clearTimeout } = {}) {
  let stopped = false, timer, controller;
  async function refresh() {
    clearTimer(timer);
    if (stopped || doc.hidden || controller) return;
    controller = new AbortController();
    const timeout = setTimer(() => controller?.abort(), 10000);
    try {
      const response = await fetchImpl('/api/providers', { cache: 'no-store', signal: controller.signal });
      if (response.ok) {
        const catalog = await response.json();
        if (!stopped && !doc.hidden && !controller.signal.aborted && Array.isArray(catalog.profiles)) onProfiles(catalog.profiles);
      }
      if(element) {
        const view=getView(),source=['hillshade-mosaic','hillshade-mosaic-overlay'].includes(view.profile)&&view.provider!=='nsw'?'?profile=hillshade-mosaic':'';
        const status = await fetchImpl('/api/relief'+source, {cache:'no-store',signal:controller.signal});
        if(status.ok && !stopped && !doc.hidden) renderReliefStatus(element,await status.json(),getView());
      }
    } catch { /* Optional relief availability must never interrupt the map. */ }
    finally {
      clearTimer(timeout); controller = null;
      if (!stopped && !doc.hidden) timer = setTimer(refresh, 1000);
    }
  }
  function sync() {
    clearTimer(timer);
    if (doc.hidden) controller?.abort(); else refresh();
  }
  doc.addEventListener('visibilitychange', sync);
  timer = setTimer(refresh, 1000);
  return { destroy() { stopped = true; clearTimer(timer); controller?.abort(); doc.removeEventListener('visibilitychange', sync); } };
}

export function reliefKey(profile, provider) {
  return Object.entries(profile.relief || {}).filter(([id]) => provider === 'auto' || provider === id)
    .sort(([a], [b]) => a.localeCompare(b)).map(([id, data]) => `${id}:${data.revision}`).join(',');
}
export function reliefAttribution(profile, provider) {
  return Object.entries(profile.relief || {}).filter(([id]) => provider === 'auto' || provider === id)
    .map(([, data]) => data.attribution).join('; ');
}

export function reliefStatus(status,view={}) {
  if(!status.enabled)return view.overlay?'Shading where prepared; transparent elsewhere.':'Shading where prepared.';
  const paused={'waiting-space':'Reclaiming cache space','waiting-memory':'Waiting for memory','waiting-map':'Waiting for map rendering','waiting-resources':'Waiting for resources'}[status.phase];
  if(paused)return status.active?`${status.downloading??0} downloading · ${status.processing||0} processing · ${paused.toLowerCase()}`:paused;
  if(status.active||status.queued)return `${status.downloading??status.active??0} downloading · ${status.processing||0} processing · ${status.queued||0} queued`;
  return status.failed?'Shading ready · some areas unavailable':'Shading ready';
}
export function reliefDetails(status,view={}) {
  const rows=[];
  if(status.downloading!=null)rows.push(['Download workers',`${status.downloading} / ${status.downloadConcurrency}`],['Processing workers',`${status.processing} / ${status.processingConcurrency}`]);
  if(status.memory){const m=status.memory,gib=bytes=>(bytes/1024**3).toFixed(2)+' GiB';
    rows.push(['Memory at last admission check',`${gib(m.workingBytes)} / ${gib(m.limitBytes)}`],['Worker growth reserved',gib(m.reservedBytes)],
      ['Shading capacity reserved',gib(m.processingReserveBytes)],['Memory headroom',gib(m.headroomBytes)]);}
  rows.push(['Cached tiles',String(status.ready||0)]);
  if(status.failed)rows.push(['Unavailable areas',String(status.failed)]);
  if(status.prefetchQueued||status.prefetchActive)rows.push(['Nearby areas',`${status.prefetchActive||0} active · ${status.prefetchQueued||0} queued`]);
  if(status.cacheBytes!=null)rows.push(['Shared cache',`${(status.cacheBytes/1024**3).toFixed(2)}${status.maxCacheBytes?` / ${(status.maxCacheBytes/1024**3).toFixed(0)}`:''} GiB`]);
  const zoom=Math.min(Math.round((view.zoom??16)+1),view.provider==='nsw'?15:17);
  for(const c of status.coverage||[])if(c.zoom===zoom&&(!view.provider||view.provider==='auto'||view.provider===c.provider))rows.push([`${c.provider.toUpperCase()} at this scale`,`${c.areaKm2.toFixed(2)} km²`]);
  if(status.transferredBytes)rows.push(['Transferred',`${(status.transferredBytes/1024**2).toFixed(1)} MiB`]);
  const b=status.lastBlock||status.lastTile;
  if(b){rows.push(['Last area',`${b.areaKm2.toFixed(2)} km² · ${(b.elapsedMs/1000).toFixed(1)} s`]);
    if(b.timings)rows.push(['Service / download',`${((b.timings.metadataSeconds||0)+(b.timings.exportSeconds||0)).toFixed(1)} s`],['Local preparation',`${(b.timings.localPreparationSeconds||0).toFixed(1)} s`]);}
  return rows;
}
export function renderReliefStatus(element,status,view={}) {
  const doc=element.ownerDocument;
  if(!element.querySelector('.relief-summary')){
    const line=doc.createElement('div');line.className='relief-summary';
    const details=doc.createElement('details'),summary=doc.createElement('summary'),values=doc.createElement('dl');
    summary.textContent='Details';details.append(summary,values);element.replaceChildren(line,details);
  }
  element.querySelector('.relief-summary').textContent=reliefStatus(status,view);
  element.querySelector('dl').replaceChildren(...reliefDetails(status,view).flatMap(([label,value])=>{
    const term=doc.createElement('dt'),description=doc.createElement('dd');term.textContent=label;description.textContent=value;return [term,description];
  }));
}
