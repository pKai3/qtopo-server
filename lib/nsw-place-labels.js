// Saved readability profiles accidentally capped continuing NSW locality/place
// labels at z15, including layers whose minzoom is also 15. The publisher keeps
// these labels at closer zooms. Repair that exact old cutoff, preserving genuine
// L15 → L16 label-class transitions and every typography/visibility edit.
const continuing = new Map([
  ['Suburb/label/Polygon', 'Suburb/label'],
  ['FuzzyExtentLine/label/GeneralLocality', 'FuzzyExtentLine/label'],
  ...['Locality', 'Village', 'Town', 'MajorTown', 'City'].map(name =>
    [`PlacePoint/label/${name} L16 L17 L18 L19`, 'PlacePoint']),
]);

function restoreNswPlaceLabelZoom(layer) {
  if (layer.type === 'symbol' && layer.maxzoom === 15 && continuing.has(layer.id)
      && continuing.get(layer.id) === layer['source-layer']) delete layer.maxzoom;
}

module.exports = { restoreNswPlaceLabelZoom };
