const { test } = require('node:test');
const assert = require('node:assert/strict');

function fixture() {
  const listeners = new Map();
  return {
    element: { textContent: '' }, features: [], zoom: 11, center: { lat: -33.72, lng: 150.31 }, ground: { lat: -33.73, lng: 150.32 },
    getCenter() { return this.center; }, getZoom() { return this.zoom; },
    unproject(point) { this.projectedPoint = { ...point }; return this.ground; },
    queryRenderedFeatures(point) { assert.ok(Array.isArray(point), 'MapLibre requires an [x, y] query, not an options object'); this.queriedPoint = [...point]; return this.features; },
    on(event, fn) { listeners.set(event, fn); }, off(event) { listeners.delete(event); },
    fire(event, data) { listeners.get(event)?.(data); },
  };
}

test('coordinate readout updates at the map centre during button or touch camera movement before a pointer arrives', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture();
  attachMapCoordinates({ map, element: map.element });
  assert.equal(map.element.textContent, '-33.72000, 150.31000 · zoom 11.0');
  map.zoom = 12.5; map.center = { lat: -34, lng: 151 };
  map.fire('move');
  assert.equal(map.element.textContent, '-34.00000, 151.00000 · zoom 12.5');
  assert.equal(map.projectedPoint, undefined);
});

test('hover identifies the topmost landform beneath contour lines and labels', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture();
  map.features = [
    { layer: { id: 'study-base-world:Contours/Contour_11_main/0', type: 'line' } },
    { layer: { id: 'height-label', type: 'symbol', 'source-layer': 'Contour (Large Scale)/label' } },
    { layer: { id: 'study-base-Landform/(10-24)/Moraine/1', type: 'fill' } },
    { layer: { id: 'Land', type: 'fill' } },
  ];
  attachMapCoordinates({ map, element: map.element });
  assert.equal(map.queriedPoint, undefined, 'no feature is guessed before hovering');
  map.fire('mousemove', { point: { x: 120, y: 80 } });
  assert.equal(map.element.textContent, '-33.73000, 150.32000 · zoom 11.0 · Landform / Moraine');
  assert.deepEqual(map.queriedPoint, [120, 80]);
  map.features.unshift({ layer: { id: 'canada:Hydro Features/Stream/(12-24)/0', type: 'line' } });
  map.fire('mousemove', { point: { x: 122, y: 80 } });
  assert.ok(map.element.textContent.endsWith(' · Hydro Features / Stream'), 'streams are still eligible');
});

test('stationary hover refreshes on camera and tile changes and clears when leaving or over no feature', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture(), stop = attachMapCoordinates({ map, element: map.element });
  map.features = [{ layer: { id: 'world:Special area of interest/Rock or gravel', type: 'fill' } }];
  map.fire('mousemove', { point: { x: 120, y: 80 } });
  assert.ok(map.element.textContent.endsWith(' · Special area of interest / Rock or gravel'));
  map.features = [{ layer: { id: 'Snow and Ice/Glaciers/(9-24)/2', type: 'fill' } }];
  map.fire('move');
  assert.ok(map.element.textContent.endsWith(' · Snow and Ice / Glaciers'));
  map.features = [{ layer: { id: 'labels', source: 'nsw-2m-contours', type: 'symbol' } }];
  map.fire('idle');
  assert.ok(map.element.textContent.endsWith(' · zoom 11.0'));
  map.features = [];
  map.fire('idle');
  assert.ok(map.element.textContent.endsWith(' · zoom 11.0'));
  map.features = [{ layer: { id: 'Lake', type: 'fill' } }];
  map.fire('idle');
  assert.ok(map.element.textContent.endsWith(' · Lake'));
  map.fire('mouseout');
  assert.equal(map.element.textContent, '-33.72000, 150.31000 · zoom 11.0');
  stop(); map.features = []; map.fire('idle'); map.fire('mousemove', { point: { x: 10, y: 10 } });
  assert.equal(map.element.textContent, '-33.72000, 150.31000 · zoom 11.0');
});

test('a changing style or raster-only map leaves the layer blank, including in a custom routing readout', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture();
  let shown;
  attachMapCoordinates({ map, render: (position, layer) => { shown = { position, layer }; } });
  map.queryRenderedFeatures = () => { throw new Error('Style is not done loading'); };
  map.fire('mousemove', { point: { x: 120, y: 80 } });
  assert.deepEqual(shown, { position: map.ground, layer: '' });
});

test('a stationary pointer is reprojected when the map zooms, pans or resizes', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture(), stop = attachMapCoordinates({ map, element: map.element });
  const point = { x: 100, y: 200 };
  map.fire('mousemove', { point });
  assert.equal(map.element.textContent, '-33.73000, 150.32000 · zoom 11.0');
  point.x = 0;
  map.zoom = 18; map.ground = { lat: -33.725, lng: 150.315 };
  map.fire('move');
  assert.deepEqual(map.projectedPoint, { x: 100, y: 200 });
  assert.equal(map.element.textContent, '-33.72500, 150.31500 · zoom 18.0');
  map.ground = { lat: -33.726, lng: 150.316 };
  map.fire('resize');
  assert.equal(map.element.textContent, '-33.72600, 150.31600 · zoom 18.0');
  stop(); map.zoom = 10; map.fire('move');
  assert.equal(map.element.textContent, '-33.72600, 150.31600 · zoom 18.0');
});
