export const RASTER_LABEL_LAYER = 'topographic-labels';
export const isRasterLabelLayer=layer=>layer.type==='raster'&&(layer.id===RASTER_LABEL_LAYER||layer.id.endsWith('-'+RASTER_LABEL_LAYER));

export function splitRasterLabels(provider, overlays) {
  return provider.type !== 'raster' && (overlays.hillshade !== 'off' || overlays.heatmap || !!overlays.satellite && overlays.satellite !== 'off');
}

export function rasterPreviewStyle({ url, tileSize, bounds, maxzoom, attribution, glyphs, splitLabels = false }) {
  const source = { type: 'raster', tiles: [url], tileSize, bounds, maxzoom, attribution };
  const style = { version: 8, ...(glyphs ? { glyphs } : {}), sources: { topo: source },
    layers: [{ id: 'topographic-map', type: 'raster', source: 'topo', paint: { 'raster-fade-duration': 0 } }] };
  if (splitLabels) {
    const withLayers = selection => `${url}${url.includes('?') ? '&' : '?'}layers=${selection}`;
    style.sources.topo = { ...source, tiles: [withLayers('base')] };
    style.sources['topo-labels'] = { ...source, tiles: [withLayers('labels')] };
    style.layers.push({ id: RASTER_LABEL_LAYER, type: 'raster', source: 'topo-labels',
      paint: { 'raster-fade-duration': 0 } });
  }
  return style;
}
