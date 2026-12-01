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
        if(status.ok && !stopped && !doc.hidden) element.textContent = reliefStatus(await status.json(),getView());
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
  if(!status.enabled) return view.overlay?'Terrain shading where prepared; transparent elsewhere.':'Terrain shading where prepared; the usual map elsewhere.';
  const paused = {'waiting-space':'reclaiming cache space','waiting-memory':'waiting for memory','waiting-map':'waiting for map rendering',
    'waiting-resources':'waiting for resources'}[status.phase];
  const active=status.downloading!=null?`${status.downloading}/${status.downloadConcurrency} downloading · ${status.processing}/${status.processingConcurrency} processing · `
    : status.queueUnit==='blocks'?`${status.active || 0}/${status.concurrency} areas active · `:'';
  let message = paused ? `Terrain shading: ${paused}. ${view.overlay?'Unprepared areas stay transparent.':'The usual map remains available.'}`
    : status.active || status.queued ? `Preparing terrain shading · ${active}${status.ready || 0} tiles ready · ${status.queued || 0} queued. Updates automatically.`
    : `Terrain shading loads as you browse · ${status.ready || 0} tiles ready. ${view.overlay?'Areas without elevation stay transparent.':'The usual map shows where elevation is unavailable.'}`;
  if(status.failed)message+=` ${status.failed} ${status.queueUnit==='blocks'?(status.failed===1?'area':'areas'):(status.failed===1?'tile':'tiles')} could not prepare elevation; ${view.overlay?'those areas stay transparent':'the usual map remains visible'}.`;
  if(status.prefetchQueued||status.prefetchActive)message+=` Nearby prefetch: ${status.prefetchActive||0} active, ${status.prefetchQueued||0} queued.`;
  if(status.cachePolicy==='shared'&&status.cacheBytes!=null)message+=` Shared map cache: ${(status.cacheBytes/1024**3).toFixed(2)}${status.maxCacheBytes?` / ${(status.maxCacheBytes/1024**3).toFixed(0)}`:''} GiB; older areas are evicted as needed.`;
  const zoom=Math.min(Math.round((view.zoom??16)+1),view.provider==='nsw'?15:17);
  const coverage=(status.coverage||[]).filter(c=>c.zoom===zoom && (!view.provider||view.provider==='auto'||view.provider===c.provider));
  if(coverage.length) message+=` Retained at this map scale: ${coverage.map(c=>`${c.areaKm2.toFixed(2)} km² in ${c.provider.toUpperCase()}`).join('; ')}.`;
  if(status.transferredBytes)message+=` Downloaded: ${(status.transferredBytes/1024**2).toFixed(1)} MiB.`;
  if(status.lastBlock){const b=status.lastBlock;message+=` Last area: ${b.areaKm2.toFixed(2)} km² · ${b.tiles} tiles across zoom levels · ${(b.elapsedMs/1000).toFixed(1)} s · ${(b.downloadedBytes/1024**2).toFixed(2)} MiB.`;
    if(b.timings?.localPreparationSeconds!=null)message+=` Service/download: ${((b.timings.metadataSeconds||0)+(b.timings.exportSeconds||0)).toFixed(1)} s; local preparation: ${b.timings.localPreparationSeconds.toFixed(1)} s.`;}
  else if(status.lastTile) {const t=status.lastTile;message+=` Last tile: ${t.areaKm2.toFixed(2)} km² · ${(t.elapsedMs/1000).toFixed(1)} s · ${(t.downloadedBytes/1024**2).toFixed(2)} MiB.`;}
  return message;
}
