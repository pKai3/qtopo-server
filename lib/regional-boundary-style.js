const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isStockCanadaWaterFill } = require('./canada-palette');

const BORDER_SOURCE = 'auto-nsw-state-borders';
const borderBytes = fs.readFileSync(path.join(__dirname, '../assets/nsw-other-state-borders.geojson'));
const BORDER_REVISION = createHash('sha256').update(borderBytes).digest('hex').slice(0, 20);
const BORDER_STYLE_VERSION = 2;
const borderPaint = () => ({
  'line-color': '#8b0000', 'line-dasharray': [4, 2],
  // Dash lengths are multiples of width. Keeping this under a pixel at the
  // overview avoids the old 8-pixel red blocks without hiding the boundary.
  'line-width': { stops: [[0, .35], [3, .55], [6, .8], [10, 1.2], [14, 1.5], [17, 2]] },
});

function automaticBoundaryStyle(style, components) {
  const sea = components.qld?.layers.find(layer => layer.type === 'fill' && layer['source-layer'] === 'Seas');
  // CBMT includes pieces of coastal straits in its unclassified lake/river
  // polygons (e.g. the Strait of Georgia). In Automatic the stock permanent
  // Canadian water fills share the ocean tint; clipping and data stay intact.
  const seaColor = sea?.paint?.['fill-color'] ?? '#add8e6';
  const isNswBorder = layer => layer.id.startsWith('nsw:') && layer['source-layer'] === 'Border' && layer.type === 'line';
  const isVicBorder = layer => layer.id.startsWith('vic:') && layer['source-layer'] === 'State Border' && layer.type === 'line';
  const nswVisible = style.layers.some(layer => isNswBorder(layer) && layer.layout?.visibility !== 'none');
  let qldBorder = false, nswBorder = false, vicBorder = false;
  style.layers = style.layers.flatMap(layer => {
    const provider = layer.id.replace(/^overview:/, '').split(':')[0], sourceLayer = layer['source-layer'];
    if (layer.type === 'fill' && ((provider === 'world' && ['Marine area', 'Bathymetry'].includes(sourceLayer))
      || (provider === 'canada' && isStockCanadaWaterFill(layer))
      || (provider === 'qld' && sourceLayer === 'Seas')
      || (provider === 'nsw' && sourceLayer === 'FuzzyExtentWaterArea' && /\/SeaLike$/.test(layer.id)))) {
      layer.paint = { ...layer.paint, 'fill-color': structuredClone(seaColor) };
      // World is deliberately unmasked below 3 for overview context. Avoid
      // covering its water with QTopo's coarser small-scale offshore polygon.
      if (provider === 'qld') layer.minzoom = Math.max(3, layer.minzoom ?? 0);
    }
    if (provider === 'qld' && sourceLayer === 'State Border' && layer.type === 'line') {
      qldBorder ||= layer.layout?.visibility !== 'none';
      layer.paint = { ...layer.paint, ...borderPaint() };
    }
    return [layer];
  });
  // The publisher's unclassified NSW Border feature includes all state
  // boundaries in one geometry. When QLD draws the common border, replace its
  // drawing with exact ABS arcs for the other borders, preserving Victoria, SA
  // and ACT. A custom profile hiding QLD's stroke still needs the NSW border.
  if (qldBorder) style.layers = style.layers.flatMap(layer => {
    if (!isNswBorder(layer)) return [layer];
    if (nswBorder) return [];
    nswBorder = true;
    const replacement = { ...layer, id: 'auto-nsw-state-borders', source: BORDER_SOURCE,
      paint: { ...layer.paint, ...borderPaint() } };
    delete replacement['source-layer'];
    replacement.filter = ['!=', ['get', 'id'], 'vic-sa'];
    return [replacement];
  });
  // The combined NSW stroke already owns the NSW–Victoria edge. Keep the
  // Victoria/SA edge from the same ABS land data, rather than drawing the
  // native Victoria line (which combines both interstate borders).
  if (nswVisible) style.layers = style.layers.flatMap(layer => {
    if (!isVicBorder(layer) || layer.layout?.visibility === 'none') return [layer];
    if (vicBorder) return [];
    vicBorder = true;
    const replacement = { ...layer, id: 'auto-vic-sa-border', source: BORDER_SOURCE,
      filter: ['==', ['get', 'id'], 'vic-sa'] };
    delete replacement['source-layer'];
    return [replacement];
  });
  if (nswBorder || vicBorder) style.sources[BORDER_SOURCE] = {
    type: 'geojson', data: `/assets/nsw-other-state-borders.geojson?v=${BORDER_REVISION}`,
    maxzoom: 18, tolerance: .1, attribution: 'State borders: Australian Bureau of Statistics, ASGS 2021 (CC BY 4.0)',
  };
  // Later NSW land fills must not paint over the QLD stroke where the two
  // publishers' line coordinates straddle the ownership edge. Raise only
  // these boundary lines, leaving all regional fill/road ordering untouched.
  const borders = style.layers.filter(layer => layer.id === 'auto-nsw-state-borders' || layer.id === 'auto-vic-sa-border'
    || (layer.id.startsWith('qld:') && layer['source-layer'] === 'State Border' && layer.type === 'line'));
  style.layers = style.layers.filter(layer => !borders.includes(layer));
  const labels = style.layers.findIndex(layer => layer.type === 'symbol');
  style.layers.splice(labels < 0 ? style.layers.length : labels, 0, ...borders);
  style.metadata = { ...style.metadata, 'qtopo:regional-boundary-style': BORDER_STYLE_VERSION };
  return style;
}

module.exports = { automaticBoundaryStyle, BORDER_SOURCE, BORDER_REVISION, BORDER_STYLE_VERSION };
