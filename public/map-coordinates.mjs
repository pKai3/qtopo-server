export function hoveredLayerName(map, point) {
  if (!point) return '';
  // Rendered features are ordered front to back. Ignore contours and their
  // labels so dense elevation lines don't obscure the landform beneath them.
  let features;
  try { features = map.queryRenderedFeatures([point.x, point.y]); }
  catch { return ''; } // A replacement style may not be ready yet.
  const layer = features.find(({ layer }) => layer
    && !/contour/i.test(`${layer.id} ${layer['source-layer'] || ''} ${layer.source || ''}`))?.layer;
  if (!layer) return '';
  return layer.id.replace(/^study-base-/, '').replace(/^(?:world|qld|nsw|canada|vic):/, '')
    .split('/').filter(part => !/^\d+$|^\(\d+(?:-\d+)?\)$|^label$/i.test(part))
    .join(' / ');
}

export function attachMapCoordinates({ map, element, render }) {
  let pointer;
  const update = () => {
    const position = pointer ? map.unproject(pointer) : map.getCenter();
    const layer = hoveredLayerName(map, pointer);
    if (render) render(position, layer);
    else element.textContent = `${position.lat.toFixed(5)}, ${position.lng.toFixed(5)} · zoom ${map.getZoom().toFixed(1)}${layer ? ` · ${layer}` : ''}`;
  };
  const movedPointer = event => {
    pointer = { x: event.point.x, y: event.point.y };
    update();
  };
  const leftMap = () => { pointer = undefined; update(); };
  map.on('mousemove', movedPointer);
  map.on('mouseout', leftMap);
  // Camera movement includes button/scroll/touch zooms and panning. Reproject
  // the stationary pointer so its coordinate does not refer to the old camera.
  map.on('move', update);
  map.on('resize', update);
  // Refresh a stationary hover after tiles arrive or the basemap changes.
  map.on('idle', update);
  update();
  return () => {
    map.off('mousemove', movedPointer);
    map.off('mouseout', leftMap);
    map.off('move', update);
    map.off('resize', update);
    map.off('idle', update);
  };
}
