const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { validateStyleMin, createFunction, latest } = require('@maplibre/maplibre-gl-style-spec');
const { combineStyles } = require('../lib/combined-style');
const { absoluteStyle } = require('../lib/styles');
const { BORDER_SOURCE, BORDER_REVISION, BORDER_STYLE_VERSION } = require('../lib/regional-boundary-style');
const { buildNswBorderLines } = require('../scripts/build-nsw-border-lines');
const { createRegionClipper } = require('../lib/vector-regions');
const { fields } = require('../lib/vector-values');

const component = (provider, layers) => ({ version: 8, glyphs: '/fonts/{fontstack}/{range}.pbf',
  sources: { base: { type: 'vector', tiles: [`/vector/${provider}/{z}/{x}/{y}.pbf`] } },
  layers: layers.map(layer => ({ source: 'base', ...layer })) });
const components = () => ({
  qld: component('qld', [
    { id: 'mainland', type: 'fill', 'source-layer': 'Mainland', paint: { 'fill-color': '#f2eadb' } },
    { id: 'seas', type: 'fill', 'source-layer': 'Seas', paint: { 'fill-color': '#add8e6' } },
    { id: 'state-border', type: 'line', 'source-layer': 'State Border', paint: { 'line-color': '#8b0000', 'line-width': 2, 'line-dasharray': [4, 2] } },
    { id: 'reef', type: 'line', 'source-layer': 'Reef', paint: { 'line-color': '#555555' } },
  ]),
  nsw: component('nsw', [
    { id: 'land', type: 'fill', 'source-layer': 'Land', paint: { 'fill-color': '#f2eadb' } },
    { id: 'FuzzyExtentWaterArea/SeaLike', type: 'fill', 'source-layer': 'FuzzyExtentWaterArea', filter: ['==', '_symbol', 2], minzoom: 3, paint: { 'fill-color': '#BEE8FF' } },
    { id: 'Border', type: 'line', 'source-layer': 'Border', minzoom: 3, paint: { 'line-color': '#000000', 'line-width': 1.3333, 'line-dasharray': [10, 3, 3, 3] } },
    { id: 'city', type: 'symbol', 'source-layer': 'PlacePoint', layout: { 'text-field': '{name}', 'text-font': ['Open Sans Regular'] } },
  ]),
  world: component('world', [
    { id: 'marine', type: 'fill', 'source-layer': 'Marine area', paint: { 'fill-color': '#c4eaf9' } },
    { id: 'bathymetry', type: 'fill', 'source-layer': 'Bathymetry', paint: { 'fill-color': '#9fddf4' } },
    { id: 'lake', type: 'fill', 'source-layer': 'Water area', paint: { 'fill-color': '#abe1f6' } },
  ]),
});

test('automatic ocean has one color across the native offshore edge on both sides of zoom 3', () => {
  const source = components(), original = structuredClone(source), style = combineStyles(source);
  assert.deepEqual(validateStyleMin(style), []);
  for (const id of ['world:marine', 'world:bathymetry', 'qld:seas', 'nsw:FuzzyExtentWaterArea/SeaLike']) {
    assert.equal(style.layers.find(l => l.id === id).paint['fill-color'], '#add8e6');
  }
  const sea = style.layers.find(l => l.id === 'qld:seas');
  assert.equal(sea.minzoom, 3, 'unmasked World provides overview water at 2.5; native sea returns in the same color at 3 and 5');
  assert.equal(style.layers.find(l => l.id === 'world:lake').paint['fill-color'], '#abe1f6', 'inland water is not reclassified as sea');
  assert.deepEqual(style.layers.find(l => l.id === 'qld:reef').paint, original.qld.layers.find(l => l.id === 'reef').paint);
  assert.equal(new URL(style.sources['qld:base'].tiles[0], 'http://localhost').searchParams.get('region'), 'qld');
  assert.deepEqual(source, original, 'standalone provider styling and marine coverage are untouched');
});

test('the automatic common border has one dark short-dashed owner above both states fills', () => {
  const style = combineStyles(components()), border = style.layers.find(l => l.id === 'qld:state-border');
  assert.equal(style.layers.filter(l => l['source-layer'] === 'State Border').length, 1);
  assert.ok(!style.layers.some(l => l['source-layer'] === 'Border'), 'NSW no longer draws the common stroke a second time');
  assert.equal(border.paint['line-color'], '#8b0000'); assert.deepEqual(border.paint['line-dasharray'], [4, 2]);
  const width = createFunction(border.paint['line-width'], latest.paint_line['line-width']);
  for (const zoom of [2.5, 3, 5]) assert.ok(width.evaluate({ zoom }) > .3 && width.evaluate({ zoom }) < 1);
  assert.equal(width.evaluate({ zoom: 17 }), 2);
  const southern = style.layers.find(l => l.source === BORDER_SOURCE);
  assert.ok(southern && southern.minzoom === 3, 'NSW southern/western and ACT borders remain visible');
  assert.deepEqual(southern.paint, border.paint);
  assert.ok(style.layers.indexOf(border) > style.layers.findIndex(l => l.id === 'nsw:land'));
  assert.ok(style.layers.indexOf(border) < style.layers.findIndex(l => l.type === 'symbol'));
  assert.deepEqual(validateStyleMin(style), []);
  const data = absoluteStyle(style, 'https://map.example').sources[BORDER_SOURCE].data;
  assert.equal(data, `https://map.example/assets/nsw-other-state-borders.geojson?v=${BORDER_REVISION}`);
  assert.equal(new URL(style.sources['qld:base'].tiles[0], 'http://localhost').searchParams.get('boundaryStyle'), String(BORDER_STYLE_VERSION));
});

test('replacement NSW boundaries reproduce existing ABS vertices without a common-border or marine arc', () => {
  const source = fs.readFileSync(path.join(__dirname, '../assets/basemap-land-regions.geojson'));
  const stored = JSON.parse(fs.readFileSync(path.join(__dirname, '../assets/nsw-other-state-borders.geojson')));
  const exclusions = fs.readFileSync(path.join(__dirname, '../assets/basemap-land-exclusions.geojson'));
  assert.deepEqual(buildNswBorderLines(source, exclusions), stored, 'asset is reproducible from the unchanged land source');
  assert.equal(stored.sourceSha256, createHash('sha256').update(source).digest('hex'));
  const [other, act, vicSa] = stored.features;
  assert.equal(vicSa.properties.id, 'vic-sa');
  assert.ok(vicSa.geometry.coordinates.flat().some(([, lat]) => lat < -38));
  assert.ok(vicSa.geometry.coordinates.flat().every(([lon, lat]) => lon < 141.01 && lat < -33.95));
  assert.deepEqual(other.geometry.coordinates[0], [140.999265, -28.9991]);
  assert.deepEqual(other.geometry.coordinates.at(-1), [149.976192, -37.505159]);
  assert.ok(other.geometry.coordinates.some(([lon, lat]) => lon < 141.01 && lat < -33.9), 'western SA boundary retained');
  assert.ok(other.geometry.coordinates.some(([lon, lat]) => lon > 148 && lat < -36), 'Victoria boundary retained');
  assert.ok(other.geometry.coordinates.every(([lon, lat]) => lon <= 150 && lat <= -28.99), 'no northern QLD or eastern marine ownership line');
  const original = JSON.parse(source), nsw = original.features.find(f => f.properties.state_code_2021 === '1');
  const points = new Set(nsw.geometry.coordinates.flat(2).map(p => JSON.stringify(p)));
  assert.ok(other.geometry.coordinates.every(p => points.has(JSON.stringify(p))), 'no replacement/simplified coordinates');
  assert.deepEqual(act.geometry.coordinates, original.features.find(f => f.properties.state_code_2021 === '8').geometry.coordinates);
});

test('a custom profile hiding QLD boundaries retains its visible NSW common border', () => {
  const source = components();
  source.qld.layers.find(layer => layer['source-layer'] === 'State Border').layout = { visibility: 'none' };
  const style = combineStyles(source);
  const nsw = style.layers.find(layer => layer.id === 'nsw:Border');
  assert.ok(nsw, 'NSW remains the visible common-border owner when QLD is hidden');
  assert.deepEqual(nsw.paint, source.nsw.layers.find(layer => layer.id === 'Border').paint);
  assert.equal(style.layers.find(layer => layer.id === 'qld:state-border').layout.visibility, 'none');
  assert.ok(!style.sources[BORDER_SOURCE], 'no orphaned replacement source is added');
  assert.deepEqual(validateStyleMin(style), []);
});

test('only QLD native state-border lines bypass ownership clipping; ordinary crossing lines still clip', async () => {
  const { PbfWriter } = await import('pbf');
  const writer = new PbfWriter(), points = [[4950, 5000], [5050, 5000], [4975, 5000], [5025, 5000]];
  for (const name of ['State Border', 'road']) writer.writeMessage(3, (_, layer) => {
    layer.writeStringField(1, name); layer.writeVarintField(15, 2); layer.writeVarintField(5, 10000);
    layer.writeMessage(2, (_, feature) => {
      feature.writeVarintField(3, 2);
      let x = 0, y = 0; const commands = [];
      const point = p => { for (const d of [p[0] - x, p[1] - y]) commands.push(d < 0 ? -2 * d - 1 : 2 * d); [x, y] = p; };
      commands.push(9); point(points[0]); commands.push((points.length - 1) * 8 + 2);
      for (const p of points.slice(1)) point(p);
      feature.writePackedVarint(4, commands);
    });
  });
  const bytes = Buffer.from(writer.finish()), tile = { z: 0, x: 0, y: 0 };
  const clipper = createRegionClipper({ qldBounds: [-10, -10, 10, 10], nsw: { type: 'Polygon', coordinates: [[[0, -10], [10, -10], [10, 10], [0, 10], [0, -10]]] } });
  const layers = b => Object.fromEntries(fields(b).filter(f => f.key === 26).map(f => [fields(f.body).find(e => e.key === 10).body.toString(), f.raw]));
  const original = layers(bytes), qld = layers(clipper.clipRegionTile(bytes, 'qld', tile)), nsw = layers(clipper.clipRegionTile(bytes, 'nsw', tile));
  assert.deepEqual(qld['State Border'], original['State Border'], 'the full winding border remains coherent across the mask');
  assert.notDeepEqual(qld.road, original.road);
  assert.notDeepEqual(nsw['State Border'], original['State Border'], 'the exception is confined to QLD ownership');
});

test('Victoria uses only the SA replacement when NSW already draws their shared edge', () => {
  const source = components();
  source.vic = component('vic', [
    { id: 'State Border', type: 'line', 'source-layer': 'State Border', maxzoom: 12, paint: { 'line-color': '#686868', 'line-width': 1.33333 } },
    { id: 'airport', type: 'line', 'source-layer': 'Airport Boundary' },
  ]);
  for (const browser of [false, true]) {
    const style = combineStyles(source, { browser });
    assert.ok(!style.layers.some(l => l.id === 'vic:State Border'));
    const nsw = style.layers.find(l => l.id === 'auto-nsw-state-borders');
    const vic = style.layers.find(l => l.id === 'auto-vic-sa-border');
    assert.deepEqual(nsw.filter, ['!=', ['get', 'id'], 'vic-sa']);
    assert.deepEqual(vic.filter, ['==', ['get', 'id'], 'vic-sa']);
    assert.equal(vic.maxzoom, 12);
    assert.ok(style.layers.some(l => l.id === 'vic:airport'));
    assert.deepEqual(validateStyleMin(style), []);
  }
  source.nsw.layers.find(l => l.id === 'Border').layout = { visibility: 'none' };
  const hidden = combineStyles(source);
  assert.ok(hidden.layers.some(l => l.id === 'vic:State Border'));
  assert.ok(!hidden.layers.some(l => l.id === 'auto-vic-sa-border'));
});
