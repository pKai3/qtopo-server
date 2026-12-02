const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../lib/config');
const { createProviders } = require('../lib/providers');
const { getProfile } = require('../lib/profiles');
const { seedStyles, getStyle, createStyleCache } = require('../lib/styles');

const parcelIds = ['Lot/StandardLot/0', 'Lot/StandardPartLot/0', 'Lot/Strata/0', 'Lot/Stratum/0', 'Property_M/0'];
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-parcels-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = loadConfig({ DATA_DIR: dir }), providers = createProviders(config);
  await seedStyles(config, providers);
  return { config, providers, cache: createStyleCache(config) };
}
function assertVisible(style, prefix = '') {
  for (const id of parcelIds) assert.equal(style.layers.find(layer => layer.id === prefix + id)?.layout?.visibility, 'visible', id);
}

test('fresh NSW styles restore cadastral lines and retain their original appearance; QLD is unchanged', async t => {
  const { config, providers } = await setup(t);
  const rawNSW = JSON.parse(await fs.readFile(providers.nsw.stylePath));
  const nsw = await getStyle(config, providers.nsw);
  assertVisible(nsw);
  for (const original of rawNSW.layers) {
    if (['Contours', 'Contours/label'].includes(original['source-layer'])) continue; // Separately tested zero-elevation filter.
    const actual = nsw.layers.find(layer => layer.id === original.id);
    assert.deepEqual(actual, parcelIds.includes(original.id)
      ? { ...original, layout: { ...original.layout, visibility: 'visible' } } : original, original.id);
  }
  for (const id of ['Border', 'NPWSReserve/NationalPark', 'StateForest']) {
    assert.ok(nsw.layers.some(layer => layer.id === id && layer.layout?.visibility !== 'none'), id);
  }
  const rawQLD = JSON.parse(await fs.readFile(providers.qld.stylePath));
  assert.deepEqual((await getStyle(config, providers.qld)).layers, rawQLD.layers);
});

test('saved Default and mobile NSW profiles restore previously hidden parcels in vector, combined and raster styles', async t => {
  const { config, providers, cache } = await setup(t);
  for (const id of ['readable', 'mobile-2x', 'mobile-3x']) {
    const saved = JSON.parse(await fs.readFile(path.join(config.root, 'styles', `${id}.json`)));
    for (const layer of saved.styles.nsw.layers) if (parcelIds.includes(layer.id)) layer.layout.visibility = 'none';
    const before = structuredClone(saved), profile = { ...getProfile(id), styles: saved.styles };
    for (const rasterLayers of [undefined, 'all', 'base']) {
      const variant = { ...profile, rasterLayers };
      assertVisible((await cache.get(providers.nsw, variant)).style);
      for (const browser of [false, true]) assertVisible((await cache.getAuto(providers, variant, { browser })).style, 'nsw:');
    }
    assert.deepEqual(saved, before, 'saved styles are not mutated');
  }
});

test('parcel matching requires the exact NSW line ID and source-layer', async t => {
  const { config, providers } = await setup(t);
  const override = { version: 8, sources: { esri: { type: 'vector', tiles: [] } }, layers: [
    { id: 'Lot/StandardLot/0', type: 'line', source: 'esri', 'source-layer': 'RoadSegment' },
    { id: 'Lot/Strata/0', type: 'symbol', source: 'esri', 'source-layer': 'Lot' },
    { id: 'Other parcel detail', type: 'line', source: 'esri', 'source-layer': 'Lot' },
    { id: 'Other boundary', type: 'line', source: 'esri' },
  ] };
  const nsw = await getStyle(config, providers.nsw, override);
  assert.deepEqual(nsw.layers.filter(layer => layer.type !== 'background'), override.layers);
  override.layers.push({ id: 'Property_M/0', type: 'line', source: 'esri', 'source-layer': 'Property_M' });
  assert.deepEqual((await getStyle(config, providers.qld, override)).layers, override.layers, 'even an identical ID in QLD stays unchanged');
});
