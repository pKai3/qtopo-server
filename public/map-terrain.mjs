// Mapterhorn's public Terrarium tiles: https://mapterhorn.com/data-access/
export const MAPTERHORN_DEM = Object.freeze({
  type: 'raster-dem', tiles: ['/terrain/mapterhorn/{z}/{x}/{y}.webp'],
  encoding: 'terrarium', tileSize: 512, maxzoom: 16,
  attribution: '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Terrain: Mapterhorn & contributors</a>',
});
export const TERRAIN_SOURCE = 'mapterhorn-terrain';

export function attachMapTerrain(map, {document = globalThis.document, storage = globalThis.localStorage,
  location = globalThis.location, history = globalThis.history} = {}) {
  const params = new URLSearchParams(location?.search);
  let enabled = params.get('terrain') === 'mapterhorn', button, container, removed = false, initialView = true, ready = false;
  if (!params.has('terrain')) try { enabled = storage?.getItem('qtopo-terrain') === 'mapterhorn'; } catch {}
  function apply(styleReady = false) {
    if (removed || !styleReady && (!ready || !map.getStyle())) return;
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
    pitched();
  }
  const loaded = () => {
    ready = true;
    if (map.getPitch() > 0) enabled = true;
    sync();
    apply(true);
    if (initialView && enabled && map.getPitch() === 0) map.easeTo({pitch:55,duration:500});
    initialView = false;
  };
  const control = {
    onAdd() {
      container = document.createElement('div'); container.className = 'maplibregl-ctrl maplibregl-ctrl-group map-terrain-control';
      button = document.createElement('button'); button.type = 'button'; button.onclick = toggle; container.append(button); sync();
      map.dragRotate?.enable(); map.touchPitch?.enable();
      map.on('pitch', pitched); map.on('style.load', loaded);
      if (map.isStyleLoaded()) loaded(); return container;
    },
    onRemove() { removed = true; map.off('pitch', pitched); map.off('style.load', loaded); container.remove(); },
  };
  map.addControl(control, 'top-right');
  return control;
}
