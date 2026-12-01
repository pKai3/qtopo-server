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
        const status = await fetchImpl('/api/relief', {cache:'no-store',signal:controller.signal});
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
  if(!status.enabled) return 'Terrain shading where prepared; the usual map elsewhere.';
  const paused = {'daily-limit':'daily download limit reached','retained-limit':'retained data limit reached',
    'waiting-space':'waiting for disk space','waiting-memory':'waiting for memory','waiting-map':'waiting for map rendering',
    'waiting-resources':'waiting for resources'}[status.phase];
  let message = paused ? `Terrain shading: ${paused}. The usual map remains available.`
    : status.active || status.queued ? `Preparing terrain shading · ${status.ready || 0} tiles ready · ${status.queued || 0} queued. Updates automatically.`
    : `Terrain shading loads as you browse · ${status.ready || 0} tiles ready. The usual map shows where elevation is unavailable.`;
  if(status.failed)message+=` ${status.failed} tiles could not prepare elevation; the usual map remains visible.`;
  const zoom=Math.min(Math.round((view.zoom??16)+1),view.provider==='nsw'?15:17);
  const coverage=(status.coverage||[]).filter(c=>c.zoom===zoom && (!view.provider||view.provider==='auto'||view.provider===c.provider));
  if(coverage.length) message+=` Retained at this map scale: ${coverage.map(c=>`${c.areaKm2.toFixed(2)} km² in ${c.provider.toUpperCase()}`).join('; ')}.`;
  if(status.transferredBytes)message+=` Downloaded: ${(status.transferredBytes/1024**2).toFixed(1)} MiB.`;
  if(status.lastTile) {const t=status.lastTile;message+=` Last tile: ${t.areaKm2.toFixed(2)} km² · ${(t.elapsedMs/1000).toFixed(1)} s · ${(t.downloadedBytes/1024**2).toFixed(2)} MiB.`;}
  return message;
}
