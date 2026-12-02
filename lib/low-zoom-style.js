const { convertFilter } = require('@maplibre/maplibre-gl-style-spec');
const { glyphNamespace, fontValue } = require('./combined-style');
const nswDefault = require('../styles/nsw.style.json');

const DETAIL_ZOOM = 7;
const VERSION = 2;
// NSW's z3–6 overview is protected areas, major water, state borders,
// highways/motorways and settlements. Match QLD's equivalent source classes,
// retaining its own geometry, colours and its complete z7+ detail.
const overviewFills = new Set(['Mainland', 'Island', 'Seas', 'National Park', 'Nature Refuge',
  'Conservation Area', 'State Forest', 'Forest Plantation', 'Vegetation', 'Rainforest', 'Mangrove',
  'Lake (Small Scale)', 'Watercourse Areas', 'Pondage Areas']);
const overviewLines = new Set(['State Border', 'Coastline', 'Shoreline', 'Watercourse (Small Scale)']);
const classRank = new Map([[0, 'capital'], [1, 'capital'], [2, 'capital'], [4, 'city'], [5, 'city'],
  [6, 'major-town'], [7, 'major-town'], [8, 'town'], [9, 'town'], [10, 'village'], [11, 'village'],
  [12, 'locality'], [13, 'locality']]);
const firstOverviewClasses = new Set([0, 4, 6, 8]);

function labelClass(layer) {
  const field = layer.layout?.['text-field'];
  const match = typeof field === 'string' ? /^\{_name(\d*)\}$/.exec(field)
    : Array.isArray(field) && field[0] === 'get' ? /^_name(\d*)$/.exec(field[1]) : null;
  return match ? Number(match[1] || 0) : null;
}
function nswRank(layer) {
  if (layer.type !== 'symbol' || !layer['source-layer']?.startsWith('PlacePoint')) return null;
  const name = layer.id.split('/label/')[1] || '';
  if (/^(Capital City|Cap City|CapCity)\b/.test(name)) return 'capital';
  if (/^(Major City|Medium City|City)\b/.test(name)) return 'city';
  if (/^MajorTown\b/.test(name)) return 'major-town';
  if (/^Town\b/.test(name)) return 'town';
  if (/^Village\b/.test(name)) return 'village';
  if (/^Locality\b/.test(name)) return 'locality';
  return null;
}
function typography(layers, rank, zoom) {
  const z = Math.max(3, zoom);
  const active = item => (item.minzoom ?? 0) <= z && z < (item.maxzoom ?? 24);
  const find = tier => layers.find(layer => nswRank(layer) === tier && active(layer));
  // NSW calls its small-scale regional centres cities/towns; the large-town
  // tier starts at7, and capitals use the city tier at the closest scales.
  const layer = find(rank) || (rank === 'major-town' ? find('town') : rank === 'capital' ? find('city') : null)
    || nswDefault.layers.find(layer => nswRank(layer) === (rank === 'capital' && z >= 13 ? 'city' : rank) && active(layer));
  if (!layer?.layout) return null;
  return { 'text-font': structuredClone(layer.layout['text-font']), 'text-size': structuredClone(layer.layout['text-size']) };
}

function settlementLayers(layer, templates) {
  const category = labelClass(layer), rank = classRank.get(category);
  if (!rank) return [layer]; // Suburbs/neighbourhoods keep their QLD typography.
  const min = firstOverviewClasses.has(category) && (layer.minzoom ?? 0) <= 6 ? Math.min(layer.minzoom ?? 0, 2) : layer.minzoom ?? 0;
  const max = layer.maxzoom ?? 24;
  if (min >= max) return [layer]; // Preserve intentionally hidden saved layers.
  const boundaries = [...new Set([min, max, ...templates.flatMap(item => [item.minzoom ?? 0, item.maxzoom ?? 24]),
    ...nswDefault.layers.flatMap(item => [item.minzoom ?? 0, item.maxzoom ?? 24])])]
    .filter(z => z >= min && z <= max).sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const from = boundaries[i], to = boundaries[i + 1], type = typography(templates, rank, from);
    if (!type) continue;
    const previous = parts.at(-1);
    if (previous && JSON.stringify(previous.typography) === JSON.stringify(type)) previous.to = to;
    else parts.push({ from, to, typography: type });
  }
  if (!parts.length) return [layer];
  return parts.map((part, index) => {
    const result = { ...layer, id: index ? `${layer.id}/qtopo-nsw-type-${part.from}` : layer.id,
      minzoom: part.from, layout: { ...layer.layout, ...part.typography,
        'text-font': fontValue(part.typography['text-font'], 'nsw') } };
    if (part.to < 24 || layer.maxzoom !== undefined) result.maxzoom = part.to;
    else delete result.maxzoom;
    return result;
  });
}

function qldOverviewStyle(style, nswStyle = nswDefault) {
  const copy = structuredClone(style);
  if (copy.metadata?.['qtopo:qld-overview'] === VERSION) {
    copy.glyphs = '/resources/auto/fonts/{fontstack}/{range}.pbf';
    return copy;
  }
  // Exported v1 profiles already route every font to its original publisher.
  // getStyle resets their glyph URL while importing, so use the saved format
  // marker rather than prefixing those font names a second time during upgrade.
  const namespace = copy.metadata?.['qtopo:qld-overview'] === 1 ? 'auto' : glyphNamespace(style);
  const templates = nswStyle.layers.filter(layer => nswRank(layer));
  copy.layers = copy.layers.flatMap(layer => {
    const sourceLayer = layer['source-layer']?.trim();
    const vector = copy.sources[layer.source]?.type === 'vector';
    if (layer.layout?.['text-field'] !== undefined) {
      layer.layout['text-font'] = fontValue(layer.layout['text-font'] || ['Open Sans Regular', 'Arial Unicode MS Regular'], namespace);
    }
    if (!vector) return [layer];
    if (sourceLayer === 'Populated Place' && layer.type === 'symbol' && layer.layout?.['text-field'] !== undefined) {
      return settlementLayers(layer, templates);
    }
    if ((layer.minzoom ?? 0) >= DETAIL_ZOOM) return [layer];
    if (sourceLayer === 'Watercourse (Small Scale)' && layer.type === 'line') {
      const overview = nswStyle.layers.find(item=>item.id==='NamedWatercourse')?.paint;
      if (overview?.['line-width'] !== undefined) {
        // Native QLD rivers first appear at z6. Use NSW's overview emphasis,
        // retaining QLD's exact original stroke from z7 onwards.
        const detail={...structuredClone(layer),minzoom:DETAIL_ZOOM};
        layer.maxzoom=Math.min(layer.maxzoom??24,DETAIL_ZOOM);
        layer.paint={...layer.paint,'line-width':structuredClone(overview['line-width'])};
        layer.id=`${layer.id}/qtopo-overview`;
        return [layer,detail];
      }
    }
    if (sourceLayer === 'Roads (Low Detail)' && layer.type === 'line') {
      // Preserve arbitrary existing filters and every road class at z7+.
      // At overview zooms only the QLD highway/motorway class is eligible.
      layer.filter = ['all', ...(layer.filter ? [convertFilter(layer.filter)] : []),
        layer.id.endsWith('/casing') ? ['>=', ['zoom'], DETAIL_ZOOM]
          : ['any', ['>=', ['zoom'], DETAIL_ZOOM], ['==', ['get', '_symbol'], 0]]];
      layer.minzoom = Math.min(layer.minzoom ?? 0, 2);
      return [layer];
    }
    const keep = layer.type === 'background' || (layer.type === 'fill' && overviewFills.has(sourceLayer))
      || (layer.type === 'line' && overviewLines.has(sourceLayer))
      || (sourceLayer === 'Populated Place' && ['circle', 'symbol'].includes(layer.type));
    if (!keep) {
      if ((layer.maxzoom ?? 24) <= DETAIL_ZOOM) return [];
      layer.minzoom = DETAIL_ZOOM;
    }
    return [layer];
  });
  copy.glyphs = '/resources/auto/fonts/{fontstack}/{range}.pbf';
  copy.metadata = { ...copy.metadata, 'qtopo:qld-overview': VERSION };
  return copy;
}

module.exports = { qldOverviewStyle, DETAIL_ZOOM };
