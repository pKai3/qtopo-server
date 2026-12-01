// A low-frequency catalog check adopts newly published DEMs while preserving
// the camera and selected appearance. Hidden tabs do no polling or preparation.
export function attachReliefUpdates({ onProfiles, document: doc = globalThis.document, fetchImpl = globalThis.fetch,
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
    } catch { /* Optional relief availability must never interrupt the map. */ }
    finally {
      clearTimer(timeout); controller = null;
      if (!stopped && !doc.hidden) timer = setTimer(refresh, 15000);
    }
  }
  function sync() {
    clearTimer(timer);
    if (doc.hidden) controller?.abort(); else refresh();
  }
  doc.addEventListener('visibilitychange', sync);
  timer = setTimer(refresh, 15000);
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
