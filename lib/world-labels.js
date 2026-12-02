const { convertFilter } = require('@maplibre/maplibre-gl-style-spec');

// Older ArcGIS leaf tiles carry features for later scales, with per-feature
// zoom thresholds in tenths of a zoom level. Esri clients honour these fields;
// MapLibre needs an explicit filter. Preserve the publisher's peak hierarchy,
// typography and collision rules rather than imposing one cutoff on all peaks.
function respectWorldSpotHeightZoom(style) {
  return { ...style, layers: style.layers.map(layer => {
    if (layer.type !== 'symbol' || layer['source-layer'] !== 'Spot elevation'
        || layer.metadata?.['qtopo:world-spot-zoom'] === 1) return layer;
    const zoom = ['*', ['zoom'], 10];
    const limits = [
      ['<=', ['number', ['get', '_minzoom'], 0], zoom],
      ['>', ['number', ['get', '_maxzoom'], 250], zoom],
    ];
    return { ...layer, metadata: { ...layer.metadata, 'qtopo:world-spot-zoom': 1 },
      filter: ['all', ...(layer.filter === undefined ? [] : [convertFilter(layer.filter)]), ...limits] };
  }) };
}

module.exports = { respectWorldSpotHeightZoom };
