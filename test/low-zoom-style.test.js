const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { featureFilter, validateStyleMin } = require('@maplibre/maplibre-gl-style-spec');
const { qldOverviewStyle } = require('../lib/low-zoom-style');
const { combinedGlyphRequest, combineStyles } = require('../lib/combined-style');
const { loadConfig } = require('../lib/config');
const { createProviders } = require('../lib/providers');
const { seedStyles, getStyle, createStyleCache, styleRevision } = require('../lib/styles');
const { createProfileCatalog } = require('../lib/profile-files');

const readable = require('../styles/readable.json');
const active = (layer, zoom, properties = {}) => (layer.minzoom ?? 0) <= zoom && zoom < (layer.maxzoom ?? 24)
  && layer.layout?.visibility !== 'none'
  && (!layer.filter || featureFilter(layer.filter, 'layers[0].filter').filter({ zoom }, { type: 2, properties }));
const face = font => font.replace(/^(?:qld|nsw|local)__/, '');
function place(style, category, zoom) {
  const field = category ? String(category) : '';
  return style.layers.filter(layer => layer['source-layer'] === 'Populated Place' && layer.type === 'symbol'
    && active(layer, zoom, { [`_label_class${field}`]: category, [`_name${field}`]: 'Example' }));
}

test('QLD overview follows NSW feature categories through z6 and restores every original non-city detail at z7', () => {
  const original = readable.styles.qld, before = structuredClone(original), style = qldOverviewStyle(original, readable.styles.nsw);
  assert.deepEqual(validateStyleMin(style), []);
  for (const id of ['mainland', 'island', 'seas', 'national-park', 'nature-refuge', 'conservation-area', 'state-forest', 'vegetation', 'lake-small', 'state-border', 'watercourses-small/qtopo-overview']) {
    assert.ok(active(style.layers.find(layer => layer.id === id), 6), id);
  }
  for (const id of ['urban-area', 'airport-areas', 'sand', 'green-bridges', 'major-dam-wall']) {
    const layer = style.layers.find(layer => layer.id === id);
    assert.ok(!active(layer, 6), id); assert.ok(active(layer, 7), `${id} returns at7`);
  }
  for (const zoom of [2, 3, 6, 6.99]) {
    const roads = style.layers.filter(layer => layer['source-layer'] === 'Roads (Low Detail)');
    assert.ok(roads.some(layer => active(layer, zoom, { _symbol: 0 })), `highway at${zoom}`);
    assert.ok(roads.filter(layer=>layer.id.endsWith('/casing')).every(layer=>!active(layer,zoom,{_symbol:0})), 'overview highways use NSW’s single coloured stroke');
    for (const _symbol of [1, 2, 3, 4, 5]) assert.ok(!roads.some(layer => active(layer, zoom, { _symbol })), `minor road ${_symbol} at${zoom}`);
    assert.ok(!style.layers.some(layer => /Railway/.test(layer['source-layer']) && active(layer, zoom, { _symbol: 0 })));
  }
  for (const source of original.layers.filter(layer => layer['source-layer'] !== 'Populated Place')) {
    const actual = style.layers.find(layer => layer.id === source.id);
    for (const zoom of [7, 8, 9, 12, 15, 18]) for (const _symbol of [0, 1, 2, 3, 4, 5]) {
      assert.equal(Boolean(actual && active(actual, zoom, { _symbol })), active(source, zoom, { _symbol }), `${source.id} at${zoom}/${_symbol}`);
    }
    if (!actual) continue;
    assert.deepEqual(actual.paint, source.paint, source.id);
    const layout = structuredClone(actual.layout);
    if (layout?.['text-font']) layout['text-font'] = layout['text-font'].map(face);
    assert.deepEqual(layout, source.layout, source.id);
  }
  assert.deepEqual(original, before, 'do not rewrite the saved profile');
  assert.deepEqual(qldOverviewStyle(style, readable.styles.nsw), style, 'repeat normalization does not duplicate split city layers');
});

test('QLD settlement classes copy NSW size and font transitions without replacing their feature fields or paint', () => {
  const style = qldOverviewStyle(readable.styles.qld, readable.styles.nsw);
  for (const [category, zoom, size, font] of [
    [0, 2, 18.6667, 'Bold'], [0, 3, 18.6667, 'Bold'], [1, 6, 18.6667, 'Bold'], [1, 7, 16, 'Bold'],
    [4, 3, 10.6667, 'Bold'], [4, 7, 13.3333, 'Bold'], [5, 11, 13.3333, 'Bold'],
    [6, 4, 10.6667, 'Bold'], [6, 7, 12, 'Bold'], [7, 12, 12, 'Bold'], [7, 13, 18.6667, 'Regular'],
    [8, 6, 10.6667, 'Bold'], [9, 12, 10.6667, 'Bold'], [9, 13, 18, 'Regular'],
    [11, 12, 10.6667, 'Bold'], [11, 13, 18, 'Regular'], [12, 12, 10.6667, 'Bold'], [12, 13, 16, 'Regular'],
  ]) {
    const matches = place(style, category, zoom);
    assert.equal(matches.length, 1, `one class${category} label at${zoom}`);
    const [actual] = matches;
    assert.equal(actual.layout['text-size'], size);
    assert.deepEqual(actual.layout['text-font'], [`nsw__Public Sans ${font}`]);
    assert.equal(actual.layout['text-field'], `{_name${category || ''}}`);
    const source = readable.styles.qld.layers.find(layer => layer['source-layer'] === 'Populated Place' && layer.layout?.['text-field'] === actual.layout['text-field']);
    assert.deepEqual(actual.filter, source.filter); assert.deepEqual(actual.paint, source.paint);
    assert.equal(actual.layout['text-anchor'], source.layout['text-anchor']);
  }
  for (const id of ['Neighbourhood', 'Suburb', 'Major Suburban Centre']) {
    const source = readable.styles.qld.layers.find(layer => layer.id.endsWith('/' + id));
    const actual = style.layers.find(layer => layer.id === source.id);
    assert.deepEqual(actual.layout['text-size'], source.layout['text-size']);
    assert.deepEqual(actual.layout['text-font'].map(face), source.layout['text-font']);
  }
});

test('standalone and combined QLD route Public Sans to NSW and retain every other original font provider', () => {
  const style = qldOverviewStyle(readable.styles.qld, readable.styles.nsw), combined = combineStyles({ qld: style });
  assert.equal(style.glyphs, '/resources/auto/fonts/{fontstack}/{range}.pbf');
  assert.deepEqual(validateStyleMin(combined), []);
  for (const layer of style.layers.filter(layer => layer.layout?.['text-field'] !== undefined)) {
    const fonts = layer.layout['text-font'], route = combinedGlyphRequest(fonts.join(','));
    const matchedCity = layer['source-layer'] === 'Populated Place' && fonts[0].startsWith('nsw__');
    assert.equal(route.provider, matchedCity ? 'nsw' : 'qld', layer.id);
    assert.deepEqual(combined.layers.find(item => item.id === `qld:${layer.id}`).layout['text-font'], fonts);
  }
  const legacy = qldOverviewStyle({ version: 8, glyphs: '/fonts/{fontstack}/{range}.pbf', sources: {}, layers: [
    { id: 'label', type: 'symbol', layout: { 'text-field': 'Example' } },
  ] });
  assert.equal(combinedGlyphRequest(legacy.layers[0].layout['text-font'].join(',')).provider, 'local');
});

test('imported v1 overview profiles upgrade without adding a second font namespace', async () => {
  const config = loadConfig({}), providers = createProviders(config);
  // The old exported format stores routed font names even though getStyle
  // restores the provider glyph URL when it imports the editable profile.
  const saved = {
    version: 8, metadata: { 'qtopo:qld-overview': 1 },
    glyphs: '/resources/auto/fonts/{fontstack}/{range}.pbf', sprite: '/resources/qld/sprites/sprite',
    sources: { qld: { type: 'vector', tiles: ['/vector/qld/{z}/{x}/{y}.pbf'] } },
    layers: ['qld', 'local', 'nsw'].map(provider => ({
      id: `${provider}-label`, type: 'symbol', source: 'qld', 'source-layer': 'Localities', minzoom: 7,
      layout: { 'text-field': '{name}', 'text-font': [`${provider}__Noto Sans Regular`] },
    })),
  };
  const before = structuredClone(saved), imported = await getStyle(config, providers.qld, saved);
  assert.equal(imported.glyphs, '/resources/qld/fonts/{fontstack}/{range}.pbf');
  const upgraded = qldOverviewStyle(imported), combined = combineStyles({ qld: upgraded });
  assert.deepEqual(validateStyleMin(upgraded), []);
  assert.notEqual(upgraded.metadata['qtopo:qld-overview'], 1);
  assert.equal(upgraded.glyphs, '/resources/auto/fonts/{fontstack}/{range}.pbf');
  for (const original of saved.layers) {
    const actual = upgraded.layers.find(layer => layer.id === original.id);
    assert.deepEqual(actual.layout['text-font'], original.layout['text-font']);
    assert.deepEqual(combinedGlyphRequest(actual.layout['text-font'].join(',')), {
      provider: original.id.split('-')[0], fontstack: 'Noto Sans Regular',
    });
    assert.deepEqual(combined.layers.find(layer => layer.id === `qld:${original.id}`).layout['text-font'], original.layout['text-font']);
  }
  assert.deepEqual(qldOverviewStyle(upgraded), upgraded, 'the next load does not migrate the profile again');
  assert.deepEqual(saved, before, 'migration leaves the editable profile unchanged');
});

test('saved Default and Mobile profiles share the NSW typography scale in browser and raster styles with new cache revisions', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-low-zoom-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = loadConfig({ DATA_DIR: dir }), providers = createProviders(config), cache = createStyleCache(config), catalog = createProfileCatalog(config);
  await seedStyles(config, providers); await catalog.refresh(true);
  for (const id of ['readable', 'mobile-2x', 'mobile-3x']) {
    const profile = catalog.get(id), before = structuredClone(profile.styles), expected = profile.styles.nsw.layers.find(layer => layer.id.includes('Capital City L4')).layout['text-size'];
    for (const rasterLayers of [undefined, 'all']) {
      const prepared = await cache.get(providers.qld, { ...profile, rasterLayers });
      assert.deepEqual(validateStyleMin(prepared.style), []);
      assert.equal(place(prepared.style, 0, 3)[0].layout['text-size'], expected, id);
      const combined = await cache.getAuto(providers, { ...profile, rasterLayers }, { browser: !rasterLayers });
      assert.deepEqual(validateStyleMin(combined.style), []);
      assert.ok(!combined.style.layers.some(layer => layer.id === 'qld:readability/Populated Place/label/Metropolis Small Scale'), 'Automatic uses World, not QLD, at small-scale label zooms');
      assert.ok(combined.style.layers.some(layer => layer.id.startsWith('overview:world:')&&layer.type==='symbol'));
    }
    assert.deepEqual(profile.styles, before);
    const raw = await getStyle(config, providers.qld, profile.styles.qld), changed = qldOverviewStyle(raw, profile.styles.nsw);
    assert.notEqual(styleRevision(raw, config, providers.qld), styleRevision(changed, config, providers.qld));
  }
  const custom = structuredClone(catalog.get('readable')); custom.token = 'edited-city-font';
  custom.styles.nsw.layers.find(layer => layer.id.includes('Capital City L4')).layout['text-size'] = 19.25;
  assert.equal(place((await cache.get(providers.qld, custom)).style, 0, 3)[0].layout['text-size'], 19.25);
});
