const nsw = require('../styles/readable.json').styles.nsw;

// QLD's readable styles retain the publisher's offset place names, but omit
// their marker icons. Use NSW's plain circles at those same anchor points.
function withQldPlaceMarkers(style) {
  const copy = structuredClone(style);
  copy.layers = copy.layers.filter(layer => !layer.metadata?.['qtopo:place-marker']);
  copy.layers = copy.layers.flatMap(layer => {
    if (layer.type !== 'symbol' || layer['source-layer'] !== 'Populated Place'
      || layer.layout?.['text-anchor'] !== 'left' || layer.layout?.['icon-image']) return [layer];
    const role = /Metropolis|City/.test(layer.id) ? 'City_1'
      : /Town/.test(layer.id) ? 'Town' : /Village/.test(layer.id) ? 'Village' : null;
    if (!role) return [layer];
    const reference = nsw.layers.find(item => item.id === `PlacePoint/${role}`);
    const marker = {id:`${layer.id}/marker`,type:'circle',source:layer.source,'source-layer':layer['source-layer'],
      metadata:{'qtopo:place-marker':true},paint:structuredClone(reference.paint)};
    for (const key of ['filter','minzoom','maxzoom']) if (layer[key] !== undefined) marker[key] = structuredClone(layer[key]);
    if (layer.layout?.visibility) marker.layout = {visibility:layer.layout.visibility};
    return [marker,layer];
  });
  return copy;
}

module.exports = {withQldPlaceMarkers};
