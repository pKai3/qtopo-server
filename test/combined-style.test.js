const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../lib/config');
const { createProviders } = require('../lib/providers');
const { seedStyles, getStyle, createStyleCache, absoluteStyle } = require('../lib/styles');
const { getProfile, NSW_CONTOUR_SOURCE } = require('../lib/profiles');
const { createProfileCatalog } = require('../lib/profile-files');
const { combineStyles, combinedGlyphRequest } = require('../lib/combined-style');
const { validateStyleMin } = require('@maplibre/maplibre-gl-style-spec');

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-combined-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = loadConfig({ DATA_DIR: dir }), providers = createProviders(config);
  await seedStyles(config, providers);
  return { config, providers, cache: createStyleCache(config) };
}
const contourDataset = { revision: 'a'.repeat(64), tiles: `/contours/nsw/${'a'.repeat(64)}/{z}/{x}/{y}.pbf`,
  minzoom: 10, maxzoom: 16, bounds: [140.99, -37.6, 159.3, -28.15], attribution: 'Test contours', recipeVersion: 2 };

test('world style binds its two native vector sources separately and removes all vector hillshade', async t => {
  const { config, providers } = await setup(t), style = await getStyle(config, providers.world);
  assert.equal(providers.world.maxzoom, 18); assert.equal(providers.world.nativeMaxzoom, 16);
  assert.match(providers.world.upstream, /World_Basemap_v2/); assert.match(providers['world-contours'].upstream, /World_Contours_v2/);
  assert.deepEqual(Object.keys(style.sources).sort(), ['contours', 'esri']);
  assert.deepEqual(style.sources.esri.tiles, ['/vector/world/{z}/{x}/{y}.pbf']);
  assert.deepEqual(style.sources.contours.tiles, ['/vector/world-contours/{z}/{x}/{y}.pbf']);
  assert.equal(style.sources.esri.maxzoom, 16); assert.equal(style.sources.contours.maxzoom, 16);
  assert.ok(!style.layers.some(l => l.source === 'hillshade'));
  const ground=style.layers.find(l=>l.type==='background');
  assert.equal(ground.paint['background-color'],require('../lib/combined-style').qldBackgroundColor(await getStyle(config,providers.qld)));
  assert.equal(ground.paint['background-opacity']??1,1,'standalone World remains an opaque basemap after removing baked shade');
  assert.equal(style.sprite, '/resources/world/sprites/sprite'); assert.match(providers.world.spriteBase, /d38e980fc20141a49231b9fcea1c9bc0/);
  assert.deepEqual(validateStyleMin(style), []);
});

test('catalogue and live saved profiles without a factor preserve finite world style dimensions', async t => {
  const { config, providers, cache } = await setup(t), catalog = createProfileCatalog(config);
  await catalog.refresh(true);
  const bundled = catalog.get('readable');
  assert.ok(bundled.styles?.qld && bundled.styles?.nsw, 'exercise the actual saved profile format');
  assert.equal(bundled.factor, undefined);
  const originalWorld = await getStyle(config, providers.world);
  const check = async profile => {
    const { style } = await cache.getAuto(providers, profile, { browser: true });
    assert.deepEqual(validateStyleMin(JSON.parse(JSON.stringify(style))), []);
    for (const original of originalWorld.layers) {
      const variants = style.layers.filter(layer => layer.id === `world:${original.id}` || layer.id === `overview:world:${original.id}`);
      if (original.type !== 'background') assert.ok(variants.length, original.id);
      for (const combined of variants) {
        if (original.layout?.['text-size'] !== undefined) assert.deepEqual(combined.layout['text-size'], original.layout['text-size']);
        if (original.paint?.['line-width'] !== undefined) assert.deepEqual(combined.paint['line-width'], original.paint['line-width']);
      }
    }
    return style;
  };
  await check(bundled);
  await fs.writeFile(path.join(config.profileDir, 'readable.json'), JSON.stringify({ format: 1, id: 'readable', name: 'Live profile', styles: bundled.styles }));
  await catalog.refresh(true);
  assert.equal(catalog.get('readable').name, 'Live profile');
  await check(catalog.get('readable'));
});

test('combined browser style namespaces resources, clips detailed vector sources and keeps every symbol above geometry', async t => {
  const { providers, cache } = await setup(t), profile = { ...getProfile('readable'), contourDataset };
  const { style } = await cache.getAuto(providers, profile, { browser: true });
  assert.deepEqual(validateStyleMin(style), []);
  assert.deepEqual(style.sprite.map(s => s.id), ['world', 'qld', 'nsw', 'vic', 'canada']);
  assert.equal(new Set(style.layers.map(l => l.id)).size, style.layers.length);
  const firstLabel = style.layers.findIndex(l => l.type === 'symbol');
  assert.ok(style.layers.slice(firstLabel).every(l => l.type === 'symbol'));
  assert.equal(style.layers.filter(l => l.type === 'background').length, 1);
  for (const [id, source] of Object.entries(style.sources)) if (source.type === 'vector') {
    const url = new URL(source.tiles[0], 'http://localhost'), region = id.split(':')[0];
    assert.equal(url.searchParams.get('region'), region === 'overview' ? null : region);
    assert.equal(url.searchParams.get('mask'), region === 'overview' ? null : require('../lib/vector-regions').regionRevision, 'only clipped tiles depend on regional boundaries');
    assert.equal(source.sparse === true, /^\/vector\/(?:nsw|vic)\//.test(url.pathname));
    if (id === 'qld:qld') assert.equal(url.searchParams.get('values'), '2');
  }
  const prepared = style.sources[`nsw:${NSW_CONTOUR_SOURCE}`];
  assert.match(prepared.tiles[0], /\?region=nsw&mask=[a-f0-9]+$/); assert.ok(!prepared.sparse);
  assert.ok(!style.layers.some(l => l.type === 'raster' || l.type === 'hillshade'));
  for (const layer of style.layers) {
    if (layer.layout?.['text-font']) {
      const spec = layer.layout['text-font'];
      const stacks = spec[0]==='step' ? [spec[2][1],spec.at(-1)[1]] : [spec];
      const qldFont = layer['source-layer'] === 'Populated Place' ? 'nsw' : 'local';
      const vicSettlement = layer.id.startsWith('vic:') && ['Towns','AD_LOCALITY_AREA_POLYGON/label'].includes(layer['source-layer']);
      for(const stack of stacks) assert.equal(combinedGlyphRequest(stack.join(',')).provider, layer.id.startsWith('qld:') ? qldFont : layer.source==='vic:world-contours' ? 'world' : vicSettlement ? 'nsw' : layer.id.replace(/^overview:/, '').split(':')[0],layer.id);
    }
    if (typeof layer.layout?.['icon-image'] === 'string') assert.ok(layer.layout['icon-image'].startsWith(layer.id.replace(/^overview:/, '').split(':')[0] + ':'));
  }
  const absolute = absoluteStyle(style, 'https://map.example');
  assert.ok(absolute.sprite.every(s => s.url.startsWith('https://map.example/')));
  assert.equal(absolute.glyphs, 'https://map.example/resources/auto/fonts/{fontstack}/{range}.pbf');
});

test('native NSW availability never removes world, QLD or prepared contours, and revisions include all sources', async t => {
  const { providers, cache } = await setup(t), profile = { ...getProfile('readable'), contourDataset };
  const original = await cache.getAuto(providers, profile), twelve = original.atZoom(12), absent = original.atZoom(null);
  assert.strictEqual(await cache.getAuto(providers, profile), original);
  assert.strictEqual(await cache.getAuto(providers, profile, { nswZoom: 12 }), twelve);
  assert.equal(twelve.style.sources['nsw:esri'].maxzoom, 12);
  assert.equal(original.style.sources['nsw:esri'].maxzoom, 22);
  assert.equal(twelve.style.sources[`nsw:${NSW_CONTOUR_SOURCE}`].maxzoom, 16);
  assert.ok(!absent.style.sources['nsw:esri']);
  for (const id of ['world:esri', 'world:contours', 'qld:qld', `nsw:${NSW_CONTOUR_SOURCE}`]) assert.ok(absent.style.sources[id]);
  assert.notEqual(original.revision, twelve.revision); assert.notEqual(twelve.revision, absent.revision);
  assert.ok(Object.values(original.style.sources).every(source => !source.sparse));
  assert.match(original.style.sources['qld:qld'].tiles[0], /values=2/);
  const changed = { ...providers, 'world-contours': { ...providers['world-contours'], cacheId: 'changed-upstream' } };
  assert.notEqual((await cache.getAuto(changed, profile)).revision, original.revision);
});

test('native combined styles use the display zoom for every region even when NSW overzooms an older source', async t => {
  const { providers, cache } = await setup(t), profile = { ...getProfile('readable'), contourDataset };
  const low = await cache.getAuto(providers, profile, { nswZoom: 5, regionDetail: 5 });
  const high = await cache.getAuto(providers, profile, { nswZoom: 5, regionDetail: 14 });
  for (const [prepared, detail] of [[low, '5'], [high, '14']]) for (const source of Object.values(prepared.style.sources)) for (const url of source.tiles || []) {
    const query = new URLSearchParams(url.split('?')[1]);
    if (query.has('region')) assert.equal(query.get('regionDetail'), detail);
  }
  assert.equal(high.style.sources['nsw:esri'].maxzoom, 5); assert.notEqual(low.revision, high.revision);
  const overview = await cache.getAuto(providers, profile, { nswZoom: 2, regionDetail: 2 });
  for (const [id, source] of Object.entries(overview.style.sources)) for (const url of source.tiles || []) {
    const query = new URLSearchParams(url.split('?')[1]);
    if (id.startsWith('overview:world:')) assert.equal(query.has('region'), false, 'World overview is unmasked');
  }
  assert.equal(new URLSearchParams(overview.style.sources['qld:qld'].tiles[0].split('?')[1]).get('regionDetail'), '2');
  await assert.rejects(cache.getAuto(providers, profile, { regionDetail: 3.5 }), /display zoom/);
});

test('default native raster adds Light once under labels; unshaded and split variants stay independent', async t => {
  const { providers, cache } = await setup(t), base = { ...getProfile('readable'), rasterLayers: 'all' };
  const shaded = await cache.getAuto(providers, base), plain = await cache.getAuto(providers, { ...base, noHillshade: true });
  const shade = shaded.style.layers.find(l => l.id === 'qtopo-default-global-hillshade');
  assert.equal(shaded.style.layers.filter(l => l.id === shade.id).length, 1);
  assert.equal(shade.paint['raster-opacity'], 0.7);
  assert.equal(shaded.style.layers.indexOf(shade) + 1, shaded.style.layers.findIndex(l => l.type === 'symbol'));
  assert.ok(!plain.style.layers.some(l => l.id === shade.id)); assert.notEqual(plain.revision, shaded.revision);
  assert.strictEqual(await cache.getAuto(providers, base), shaded);
  const labels = await cache.getAuto(providers, { ...base, rasterLayers: 'labels' });
  assert.ok(labels.style.layers.every(l => l.type === 'symbol'));
  assert.ok(!labels.style.sources[shade.source]);
  const geometry = await cache.getAuto(providers, { ...base, rasterLayers: 'base' });
  assert.ok(!geometry.style.layers.some(l => l.type === 'symbol')); assert.ok(geometry.style.sources[shade.source]);
});

test('expression image names, patterns and camera font outputs use the corresponding sprite/font namespace', () => {
  const style = { version: 8, glyphs: '/resources/nsw/fonts/{fontstack}/{range}.pbf', sprite: '/sprite', sources: {}, layers: [
    { id: 'label', type: 'symbol', layout: { 'text-field': 'name',
      'text-font': ['step', ['zoom'], ['literal', ['A Regular']], 10, ['literal', ['B Bold']]],
      'icon-image': ['coalesce', ['image', ['get', 'icon']], ['image', 'fallback']] } },
    { id: 'fill', type: 'fill', paint: { 'fill-pattern': { stops: [[0, 'small'], [10, 'large']] } } },
  ] };
  const combined = combineStyles({ nsw: style }), label = combined.layers.find(l => l.id === 'nsw:label');
  assert.deepEqual(label.layout['icon-image'], ['coalesce', ['image', ['concat', 'nsw:', ['get', 'icon']]], ['image', 'nsw:fallback']]);
  assert.deepEqual(label.layout['text-font'], ['step', ['zoom'], ['literal', ['nsw__A Regular']], 10, ['literal', ['nsw__B Bold']]]);
  assert.deepEqual(combined.layers.find(l => l.id === 'nsw:fill').paint['fill-pattern'].stops, [[0, 'nsw:small'], [10, 'nsw:large']]);
  assert.deepEqual(combinedGlyphRequest('nsw__Public Sans Bold,nsw__Arial Unicode MS Regular'), { provider: 'nsw', fontstack: 'Public Sans Bold,Arial Unicode MS Regular' });
  for (const value of ['Arial', 'qld__Arial,nsw__Arial', 'unknown__Font', 'nsw__../../secrets', 'nsw__']) assert.throws(() => combinedGlyphRequest(value), e => e.status === 400);
});

test('QLD ground colour is preserved and shared by NSW and combined vector/raster profiles', async t => {
  const { config, providers, cache } = await setup(t), catalog = createProfileCatalog(config);
  await catalog.refresh(true);
  const base = catalog.get('readable'), originalQld = structuredClone(base.styles.qld);
  const ground = style => style.layers.find(layer => layer.type === 'background').paint['background-color'];
  for (const rasterLayers of [undefined, 'all', 'base']) {
    const profile = { ...base, noHillshade: true, rasterLayers };
    const qld = (await cache.get(providers.qld, profile)).style;
    const nsw = (await cache.get(providers.nsw, profile)).style;
    const combined = (await cache.getAuto(providers, profile, { browser: !rasterLayers })).style;
    const mainland = qld.layers.find(layer => layer['source-layer'] === 'Mainland').paint['fill-color'];
    assert.equal(mainland, '#f2eadb'); assert.equal(ground(nsw), mainland); assert.equal(ground(combined), mainland);
    assert.deepEqual(combined.layers.find(layer => layer.id === 'qld:mainland').paint, qld.layers.find(layer => layer.id === 'mainland').paint);
    assert.deepEqual(validateStyleMin(combined), []);
  }
  assert.deepEqual(base.styles.qld, originalQld);
  const edited = structuredClone(base); edited.token = 'edited-qld-ground';
  edited.styles.qld.layers.find(layer => layer['source-layer'] === 'Mainland').paint['fill-color'] = '#e8dac2';
  assert.equal(ground((await cache.get(providers.nsw, edited)).style), ground(edited.styles.nsw), 'standalone editable profiles retain an explicit NSW background');
  assert.equal(ground((await cache.getAuto(providers, edited)).style), '#e8dac2');
});

test('native renderer loads distinct namespaced sprite sheets and renders all three icon images', { skip: process.env.RUN_NATIVE_STYLE_TEST !== '1' }, async () => {
  const mbgl = require('@maplibre/maplibre-gl-native'), { createCanvas } = require('canvas'), requested = new Set();
  const styles = {};
  for (const [index, id] of ['world', 'qld', 'nsw'].entries()) styles[id] = { version: 8, glyphs: '/fonts/{fontstack}/{range}.pbf', sprite: `https://test.invalid/${id}/sprite`,
    sources: { points: { type: 'geojson', data: { type: 'Feature', geometry: { type: 'Point', coordinates: [(index - 1) * 30, 0] }, properties: {} } } },
    layers: [{ id: 'icon', type: 'symbol', source: 'points', layout: { 'icon-image': 'marker', 'icon-allow-overlap': true, 'icon-ignore-placement': true } }] };
  const colors = { world: [255, 0, 0], qld: [0, 255, 0], nsw: [0, 0, 255] };
  const map = new mbgl.Map({ ratio: 1, request(req, done) {
    const id = new URL(req.url).pathname.split('/')[1]; requested.add(id);
    if (req.url.endsWith('.json')) return done(null, { data: Buffer.from(JSON.stringify({ marker: { x: 0, y: 0, width: 8, height: 8, pixelRatio: 1 } })) });
    if (req.url.endsWith('.png')) { const canvas = createCanvas(8, 8), context = canvas.getContext('2d'); context.fillStyle = `rgb(${colors[id]})`; context.fillRect(0, 0, 8, 8); return done(null, { data: canvas.toBuffer('image/png') }); }
    done(new Error(`Unexpected native resource: ${req.url}`));
  } });
  try {
    map.load(combineStyles(styles));
    const pixels = await new Promise((resolve, reject) => map.render({ width: 128, height: 64, zoom: 0, center: [0, 0] }, (err, data) => err ? reject(err) : resolve(data)));
    assert.deepEqual(requested, new Set(['qld', 'nsw', 'world']));
    for (const rgb of Object.values(colors)) { let count = 0; for (let i = 0; i < pixels.length; i += 4) if (rgb.every((n, j) => pixels[i + j] === n) && pixels[i + 3] === 255) count++; assert.ok(count >= 16, `native sprite ${rgb} was not painted`); }
  } finally { map.release(); }
});

test('Automatic and explicit Victoria share independently overzoomed, VIC-clipped World contours', async t=>{
  const {providers,cache}=await setup(t);
  const explicit=(await cache.get(providers.vic,'readable')).style;
  const auto=(await cache.getAuto(providers,'readable',{browser:true})).style;
  const native=(await cache.getAuto(providers,'readable',{vicZoom:8,regionDetail:12})).style;
  for(const [style,base,contour] of [
    [explicit,'esri','world-contours'],
    [auto,'vic:esri','vic:world-contours'],
    [native,'vic:esri','vic:world-contours'],
  ]) {
    assert.deepEqual(validateStyleMin(style),[]);
    assert.ok(style.sources[base]);
    assert.equal(style.sources[contour].maxzoom,16);
    assert.match(style.sources[contour].tiles[0], /^\/vector\/world-contours\/.*[?&]region=vic(?:&|$)/);
    assert.equal(style.sources[contour].sparse,undefined);
    const layers=style.layers.filter(l=>l.source===contour);
    assert.ok(layers.some(l=>l.type==='line'));
    assert.ok(layers.some(l=>l.type==='symbol'&&l.layout['text-field']));
    assert.ok(layers.every(l=>l.type==='line'||(l.type==='symbol'&&l.layout['text-font'][0].startsWith('world__'))));
  }
  for (const [style,prefix] of [[explicit,''],[auto,'vic:'],[native,'vic:']]) {
    for (const id of ['Towns/label/Major City','Towns/label/Class 1']) {
      const city=style.layers.find(l=>l.id===prefix+id);
      assert.deepEqual(city?.layout['text-font'],['nsw__Public Sans Bold']);
      assert.equal(combinedGlyphRequest(city.layout['text-font'][0]).provider,'nsw');
    }
    const ordinary=style.layers.filter(l=>l['source-layer']==='Towns'&&l.layout?.['text-field']!==undefined
      && ![prefix+'Towns/label/Major City',prefix+'Towns/label/Class 1'].includes(l.id));
    assert.ok(ordinary.length>=6);
    for(const layer of ordinary) assert.deepEqual(layer.layout['text-font'],
      ['step',['zoom'],['literal',['nsw__Public Sans Bold']],15,['literal',['nsw__Public Sans Regular']]]);
    assert.deepEqual(style.layers.find(l=>l.id===prefix+'AD_LOCALITY_AREA_POLYGON/label/Class 1')?.layout['text-font'],['nsw__Public Sans Bold']);
    const mountain=style.layers.find(l=>l.id===prefix+'Natural Features/Mountains/label/mountain');
    assert.ok(mountain?.layout['text-font'].every(font=>font.startsWith('vic__')));
  }
  assert.equal(native.sources['vic:esri'].maxzoom,8);
  assert.equal(auto.sources['vic:esri'].sparse,true);
  assert.ok(auto.layers.filter(l=>l.id.startsWith('vic:')).every(l=>l.minzoom>=6));
  assert.ok(auto.layers.some(l=>l.id.startsWith('overview:world:')&&l.maxzoom>6&&l.maxzoom<6.05));
  assert.ok(!auto.sources['overview:world:esri'].tiles[0].includes('region='));
  assert.ok(auto.sources['world:esri'].tiles[0].includes('region=world'));
  const outside=(await cache.getAuto(providers,'readable',{vicZoom:null,regionDetail:12})).style;
  assert.ok(!outside.sources['vic:esri']);
  assert.ok(outside.sources['world:contours']);
});

test('Automatic draws one World international border over CBMT and preserves standalone provinces', async t => {
  const {providers,cache} = await setup(t);
  for (const browser of [true, false]) {
    const {style} = await cache.getAuto(providers,'readable',{browser,regionDetail:12});
    const world = style.layers.filter(l => /^world:Boundary line\/Admin0\//.test(l.id));
    const canadianFills = style.layers.filter(l => l.type === 'fill' && l.id.startsWith('canada:'));
    assert.ok(world.length && canadianFills.length);
    assert.ok(world.every(l => style.layers.indexOf(l) > style.layers.indexOf(canadianFills.at(-1))));
    assert.ok(!style.layers.some(l => l.id.startsWith('canada:') && l.id.includes('International Boundary or Exclusive Economic Zone')));
    assert.ok(style.layers.some(l => l.id.startsWith('canada:') && l.type === 'line' && l.id.includes('Provincial or Territorial Boundary')));
  }
  const {style:explicit} = await cache.get(providers.canada,'readable');
  assert.ok(explicit.layers.some(l => l.type === 'line' && l.id.includes('International Boundary or Exclusive Economic Zone')));
});
