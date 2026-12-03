const { test } = require('node:test');
const assert = require('node:assert/strict');
const { heatmapSources, heatmapCatalog, heatmapTemplate, normalizePersonalHeatmap } = require('../lib/heatmap-sources');
const { loadConfig } = require('../lib/config');
const personal = { id: 'my-tracks', name: 'My tracks', tileSize: 256,
  urlTemplate: 'http://personal-proxy:8080/{color}/{z}/{x}/{y}.png?filter_type={activity}&include_only_me=true&respect_privacy_zones=true&access_token=secret' };

test('personal heatmap configuration retains the global default and publishes only source metadata', () => {
  const global = heatmapSources();
  assert.deepEqual(global.map(source => source.id), ['global', 'global-v20']);
  const sources = loadConfig({ STRAVA_HEATMAP_SOURCES: JSON.stringify([personal, { id: 'unused', enabled: false }]) }).heatmapSources;
  assert.deepEqual(sources[0], global[0]); assert.equal(sources.length, 4);
  assert.equal(sources[1].tileSize, 256); assert.equal(sources[1].ttlHours, 1);
  const catalog = heatmapCatalog(sources), published = JSON.stringify(catalog);
  assert.deepEqual(catalog.map(source => source.id), ['global', 'global-v20', 'combined', 'my-tracks']);
  assert.equal(catalog[3].name, 'My tracks'); assert.match(catalog[3].revision, /^[a-f0-9]{24}$/);
  assert.ok(!published.includes('personal-proxy') && !published.includes('secret') && !published.includes('urlTemplate'));
  assert.equal(heatmapTemplate(sources[1], 'sport_Hike', 'purple'), personal.urlTemplate.replace('{activity}', 'sport_Hike').replace('{color}', 'purple'));
});

test('v20 is an opt-in scalar source while v19 identity and the existing union stay unchanged', () => {
  const sources = heatmapSources(JSON.stringify([personal]));
  const legacy = sources.find(source => source.id === 'global'), v20 = sources.find(source => source.id === 'global-v20');
  assert.equal(legacy.revision, '68aed60b8adeb6091e0ee62b');
  assert.equal(heatmapTemplate(legacy, 'run', 'purple'), 'https://strava.csinger.com/run/purple/{z}/{x}/{y}.png');
  assert.equal(v20.encoding, 'grayscale-v20'); assert.notEqual(v20.revision, legacy.revision);
  assert.equal(heatmapTemplate(v20, 'sport_Hike', 'hot'), 'https://strava.csinger.com/sport_Hike/grayscale/{z}/{x}/{y}.png?v=20');
  assert.equal(heatmapTemplate(v20, 'run', 'hot'), heatmapTemplate(v20, 'run', 'purple'));
  assert.deepEqual(sources.find(source => source.id === 'combined').children.map(source => source.id), ['global', 'my-tracks']);
  assert.throws(() => heatmapSources(JSON.stringify([{ ...personal, id: 'global-v20' }])), /reserved/);
});

test('heatmap source identity changes with owner, privacy filters, dimensions or explicit content revision', () => {
  const revision = value => heatmapSources(JSON.stringify([value]))[1].revision;
  const before = revision(personal);
  assert.equal(revision({ ...personal }), before);
  for (const changed of [{ id: 'friend' }, { urlTemplate: personal.urlTemplate.replace('include_only_me=true', 'include_only_me=false') }, { tileSize: 512 }, { revision: 'new-recordings' }]) {
    assert.notEqual(revision({ ...personal, ...changed }), before);
  }
});

test('combined heatmap identity includes every enabled source and is independent of configuration order', () => {
  const friend = { ...personal, id: 'friend', name: 'Friend', ttlHours: .5 };
  const combined = entries => heatmapSources(JSON.stringify(entries)).find(source => source.id === 'combined');
  const source = combined([personal, friend]);
  assert.deepEqual(source.children.map(child => child.id), ['friend', 'global', 'my-tracks']);
  assert.equal(source.tileSize, 512); assert.equal(source.maxzoom, 15); assert.equal(source.ttlHours, .5);
  assert.equal(source.revision, combined([friend, personal]).revision);
  assert.notEqual(source.revision, combined([personal]).revision);
  assert.notEqual(source.revision, combined([personal, { ...friend, revision: 'new-recordings' }]).revision);
  assert.equal(combined([{ ...friend, enabled: false }]), undefined);
  assert.equal(combined([personal, { ...friend, enabled: false }]).revision, combined([personal]).revision);
  const catalog = JSON.stringify(heatmapCatalog(heatmapSources(JSON.stringify([personal, friend]))));
  for (const secret of ['children', 'urlTemplate', 'secret', 'personal-proxy']) assert.ok(!catalog.includes(secret));
});

test('invalid heatmap settings fail without echoing upstream credentials', () => {
  for (const value of ['{secret', '{}', JSON.stringify([personal, personal]), JSON.stringify([{ ...personal, id: 'global' }]), JSON.stringify([{ ...personal, id: 'combined' }]),
    ...[{ id: '../secret' }, {id:['mine']}, {id:['global']}, { urlTemplate: 'file:///secret/{z}/{x}/{y}' }, { urlTemplate: 'http://user:secret@proxy/{z}/{x}/{y}' },
      { urlTemplate: 'http://proxy/{z}/{x}/{y}?token={secret}' }, { urlTemplate: 'http://proxy/{z}/{x}' }, { tileSize: 1024 }, { ttlHours: 0 }, { enabled: 'yes' }].map(patch => JSON.stringify([{ ...personal, ...patch }]))]) {
    assert.throws(() => heatmapSources(value), error => !error.message.includes('secret'));
  }
});

test('personal opaque black PNG sentinels normalize to empty while real transparent and opaque pixels are preserved', async t => {
  let createCanvas;try {({createCanvas}=require('canvas'));} catch {t.skip('Native canvas is unavailable');return;}
  for (const size of [256,512]) {
    const canvas=createCanvas(size,size),ctx=canvas.getContext('2d');ctx.fillStyle='black';ctx.fillRect(0,0,size,size);
    assert.equal((await normalizePersonalHeatmap(canvas.toBuffer('image/png'))).length,0);
    ctx.fillStyle='purple';ctx.fillRect(0,0,1,1);const opaque=canvas.toBuffer('image/png');
    assert.equal(await normalizePersonalHeatmap(opaque),opaque);
    ctx.clearRect(0,0,size,size);ctx.fillStyle='rgba(120,50,200,.3)';ctx.fillRect(1,1,2,2);const trace=canvas.toBuffer('image/png');
    assert.equal(await normalizePersonalHeatmap(trace),trace);
  }
});

test('source selection round-trips shared URLs and distinguishes routing input identity', async () => {
  const { heatmapURL, overlaySettings, overlaysToParams, overlaysFromParams, heatmapInputKey } = await import('../public/heatmap-options.mjs');
  const value = overlaySettings({ heatmapSource: 'my-tracks', heatmapRevision: 'a'.repeat(24), heatmapActivity: 'sport_Hike' });
  assert.deepEqual(overlaysFromParams(overlaysToParams(new URLSearchParams(), value)), value);
  assert.equal(heatmapURL('all', 'purple'), '/overlays/strava/all/purple/{z}/{x}/{y}.png');
  assert.equal(heatmapURL('sport_Hike', 'purple', value.heatmapSource, value.heatmapRevision), `/overlays/strava/sources/my-tracks/sport_Hike/purple/{z}/{x}/{y}.png?rev=${'a'.repeat(24)}`);
  for (const patch of [{ heatmapSource: 'friend' }, { heatmapSource: 'global-v20' }, { heatmapRevision: 'b'.repeat(24) }, { heatmapActivity: 'all' }]) {
    assert.notEqual(heatmapInputKey({ ...value, ...patch }), heatmapInputKey(value));
  }
  assert.equal(heatmapInputKey({ ...value, heatmapColor: 'hot', heatmapOpacity: .2 }), heatmapInputKey(value));
  assert.throws(() => heatmapURL('all', 'purple', '../private'));
});
