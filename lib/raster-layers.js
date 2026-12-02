const { httpError } = require('./utils');

function rasterLayers(value = 'all') {
  if (!['all', 'base', 'labels'].includes(value)) throw httpError('Unknown raster layer selection', 400);
  return value;
}

function rasterLayerStyle(style, selection = 'all') {
  if (rasterLayers(selection) === 'all') return style;
  const copy = structuredClone(style);
  copy.layers = copy.layers.filter(layer => (layer.type === 'symbol') === (selection === 'labels'));
  const sources = new Set(copy.layers.map(layer => layer.source));
  for (const id of Object.keys(copy.sources)) if (!sources.has(id)) delete copy.sources[id];
  return copy;
}

module.exports = { rasterLayers, rasterLayerStyle };
