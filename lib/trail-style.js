// Apply to bundled and live profiles alike, so installed styles gain the same
// trail contrast as fresh installations. Preserve their geometry and filters.
function improveTrailVisibility(style, provider, scaleValue) {
  if (!['qld', 'nsw'].includes(provider.id)) return style;
  const layers = [];
  for (const original of style.layers) {
    if (original.metadata?.['qtopo:trail-original']) continue;
    const trail = original.type === 'line' && (provider.id === 'qld'
      ? ['Paths', 'QPWS Trails'].includes(original['source-layer'])
      : /\/Path(?:\/0)?$/.test(original.id));
    if (!trail) { layers.push(original); continue; }
    if (original.metadata?.['qtopo:trail-contrast'] === 1) {
      const outline=style.layers.find(l=>l.metadata?.['qtopo:trail-original']===original.id);
      if(outline) { layers.push(outline,original); continue; }
    }
    const layer = structuredClone(original), width = layer.paint?.['line-width'] ?? 1;
    const stroke = typeof width === 'number' ? Math.max(1.7, width * 1.3) : scaleValue(width, 1.3);
    const halo = structuredClone(layer);
    halo.id = 'qtopo-trail-outline-' + layer.id;
    halo.metadata = { ...halo.metadata, 'qtopo:trail-original': layer.id };
    halo.paint = { ...halo.paint, 'line-color': '#fff9ed', 'line-width': scaleValue(stroke, 1.9), 'line-opacity': 0.85 };
    layer.paint = { ...layer.paint, 'line-color': '#31574d', 'line-width': stroke, 'line-opacity': 1 };
    layer.metadata = { ...layer.metadata, 'qtopo:trail-contrast': 1 };
    layers.push(halo, layer);
  }
  return { ...style, layers };
}
module.exports = { improveTrailVisibility };
