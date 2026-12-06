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

export function attachMapTerrain(map, {document = globalThis.document, storage = globalThis.localStorage,
  location = globalThis.location, history = globalThis.history, position = 'top-right'} = {}) {
  const params = new URLSearchParams(location?.search);
  let enabled = params.get('terrain') === 'mapterhorn', button, container, removed = false, initialView = true, ready = false;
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
    onRemove() { removed = true; map.off('movestart', moving); map.off('moveend', stopped); setMotionResolution(false); syncBasemapDetail(false); syncZoomLimit(false); map.off('pitch', pitched); map.off('style.load', loaded); map.off('styledata', changed); container.remove(); },
  };
  map.addControl(control, position);
  return control;
}
