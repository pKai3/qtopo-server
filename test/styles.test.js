const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../lib/config');
const { createProviders, hash } = require('../lib/providers');
const preparedRevision=(style,config,provider)=>provider.type==='raster'?styleRevision(style,config,provider):hash(JSON.stringify({revision:styleRevision(style,config,provider),profile:'readable',recipe:getProfile('readable').revision}));
const { seedStyles, getStyle, styleRevision, createStyleCache } = require('../lib/styles');
const { getProfile, NSW_CONTOUR_SOURCE } = require('../lib/profiles');
const { regionRevision } = require('../lib/vector-regions');
const { validateStyleMin, featureFilter } = require('@maplibre/maplibre-gl-style-spec');

test('native alpha correction invalidates vector PNG recipes without changing passthrough raster identity',()=>{
  const style={version:8,sources:{},layers:[]},config={tilePx:1024,labelScale:1,metatileSize:2,renderBufferPx:64};
  const legacy=provider=>hash(JSON.stringify({version:2,style,pixels:1024,scale:1,upstream:provider.cacheId,
    ...(provider.type==='vector'?{renderVersion:3,metatileSize:2,buffer:64}:{})}));
  for(const type of ['vector','raster']) {
    const provider={type,cacheId:'test-source'};
    if(type==='vector')assert.notEqual(styleRevision(style,config,provider),legacy(provider));
    else assert.equal(styleRevision(style,config,provider),legacy(provider));
  }
});

test('local terrain cache keys preserve source, manual-publication and style-edit isolation',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-local-relief-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir}),providers=createProviders(config);await seedStyles(config,providers);
  const cache=createStyleCache(config),epoch='a'.repeat(32);
  const dataset={tiles:`/relief-auto/qld/${epoch}-1/{z}/{x}/{y}.png`,minzoom:12,maxzoom:17,bounds:[138,-29.5,155,-9],attribution:'Test'};
  const base={...getProfile('hillshade'),reliefDatasets:{qld:dataset}};
  const first=await cache.get(providers.qld,base);
  const prepare=patch=>cache.get(providers.qld,{...base,reliefDatasets:{qld:{...dataset,...patch}}});
  const next=await prepare({tiles:dataset.tiles.replace('-1/','-2/')});
  assert.equal(first.withReliefKey('same').revision,next.withReliefKey('same').revision);
  assert.notEqual(first.withReliefKey('same').revision,next.withReliefKey('changed').revision);
  const sourceURL=prepared=>new URL(prepared.style.sources['qtopo-relief'].tiles[0],'http://local.invalid');
  assert.equal(sourceURL(first).pathname,'/overlays/hillshade/compute-v1/qld/%7Bz%7D/%7Bx%7D/%7By%7D.png');
  assert.equal(sourceURL(first).searchParams.get('mask'),regionRevision);
  assert.equal(sourceURL(first).searchParams.get('qld'),epoch+'-1','cache normalization preserves the actual prepared snapshot');
  assert.equal(sourceURL(next.withReliefKey('same')).searchParams.get('qld'),epoch+'-2','a stable render key must not substitute the snapshot in resource URLs');
  const manual=await prepare({tiles:dataset.tiles+'?base='+'b'.repeat(64)});
  const prepared=await prepare({tiles:`/relief/qld/${'c'.repeat(64)}/{z}/{x}/{y}.png`});
  assert.equal(sourceURL(manual).searchParams.get('qld'),epoch+'-1');
  assert.equal(sourceURL(manual).searchParams.get('qldBase'),'b'.repeat(64));
  assert.notEqual(manual.withReliefKey('same').revision,first.withReliefKey('same').revision);
  assert.notEqual(prepared.revision,first.withReliefKey('same').revision);
  assert.equal(prepared.withReliefKey,undefined,'a fixed published source does not adopt automatic survey snapshots');
  const edited=await cache.get(providers.qld,{...base,token:'edit',styles:{qld:{version:8,sources:{},layers:[{id:'land',type:'background',paint:{'background-color':'#ff0000'}}]}}});
  assert.notEqual(edited.withReliefKey('same').revision,first.withReliefKey('same').revision);
});

test('reuse prepared styles, revision raster settings, and isolate NSW zoom variants', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-styles-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = loadConfig({ DATA_DIR: dir }), providers = createProviders(config);
  await seedStyles(config, providers);
  const cache = createStyleCache(config);
  for (const provider of Object.values(providers)) {
    const [a, b] = await Promise.all([cache.get(provider), cache.get(provider)]);
    assert.equal(a, b);
    assert.equal(a, await cache.get(provider, 'readable'), 'unspecified and retired Classic profiles use Readable');
    assert.equal(a, await cache.get(provider, 'classic'));
    assert.deepEqual(a.atZoom(null).style, { version: 8, sources: {}, layers: [] }, 'existing providers keep their absent-coverage behavior');
    assert.equal(a.revision, preparedRevision(a.style, { ...config, pngCompression: 6 }, provider), 'lossless compression does not invalidate existing pixels');
    if (provider.type === 'vector') {
      assert.notEqual(a.revision, preparedRevision(a.style, { ...config, metatileSize: 1 }, provider));
      assert.notEqual(a.revision, preparedRevision(a.style, { ...config, renderBufferPx: 0 }, provider));
    }
  }
  const nsw = await cache.get(providers.nsw), original = JSON.stringify(nsw.style);
  const sixteen = nsw.atZoom(16), twelve = nsw.atZoom(12);
  assert.equal(sixteen, nsw.atZoom(16)); assert.notEqual(sixteen.revision, twelve.revision);
  const oldStyle = structuredClone(nsw.style);
  for (const source of Object.values(oldStyle.sources)) if (source.type === 'vector') source.maxzoom = Math.min(source.maxzoom, 16);
  assert.equal(sixteen.revision, preparedRevision(oldStyle, config, providers.nsw));
  assert.equal(JSON.stringify(nsw.style), original);
  assert.deepEqual(nsw.atZoom(null).style, { version: 8, sources: {}, layers: [] });
  assert.equal(cache.stats.loads, Object.keys(providers).length);

  const edited = JSON.parse(await fs.readFile(providers.nsw.stylePath));
  edited.layers.push({ id: 'test-background', type: 'background' });
  await fs.writeFile(providers.nsw.stylePath, JSON.stringify(edited));
  const fresh = await cache.get(providers.nsw);
  assert.notEqual(fresh.revision, nsw.revision); assert.notEqual(fresh.atZoom(16).revision, sixteen.revision);
  await fs.writeFile(providers.nsw.stylePath, '{invalid');
  await assert.rejects(cache.get(providers.nsw), SyntaxError);
  await fs.writeFile(providers.nsw.stylePath, JSON.stringify(edited));
  assert.equal((await cache.get(providers.nsw)).revision, fresh.revision);
});

function contourDataset(character = 'a') {
  const revision = character.repeat(64);
  return { revision, tiles: `/contours/nsw/${revision}/{z}/{x}/{y}.pbf`, bounds: [140.99, -37.6, 159.3, -28.15],
    minzoom: 10, maxzoom: 16, attribution: '© State of New South Wales · CC BY 3.0 AU' };
}
async function contourSetup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-contour-style-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = loadConfig({ DATA_DIR: dir }), providers = createProviders(config);
  await seedStyles(config, providers);
  return { config, providers, cache: createStyleCache(config), profile: { ...getProfile('nsw-2m'), token: 'same-token', contourDataset: contourDataset() } };
}
const legacyContour = layer => ['Contours', 'Contours/label'].includes(layer['source-layer']);

test('2 m style replaces contours only inside its prepared extent and preserves the original map outside', async t => {
  const { providers, cache, profile } = await contourSetup(t);
  const readable = (await cache.get(providers.nsw, 'readable')).style;
  const before = structuredClone(readable), prepared = await cache.get(providers.nsw, profile);
  assert.deepEqual(validateStyleMin(prepared.style), []);
  assert.deepEqual(prepared.style.layers.filter(layer => layer.source !== NSW_CONTOUR_SOURCE&&!legacyContour(layer)), readable.layers.filter(layer => !legacyContour(layer)));
  const fallback=prepared.style.layers.filter(legacyContour);
  assert.deepEqual(fallback.map(layer=>({...layer,source:readable.layers.find(original=>original.id===layer.id).source})),readable.layers.filter(legacyContour),'original line hierarchy, labels and filters stay unchanged outside');
  assert.equal(new Set(fallback.map(layer=>layer.source)).size,1,'linework and labels share one clipped legacy source');
  const legacySource=prepared.style.sources[fallback[0].source],legacyURL=new URL(legacySource.tiles[0],'http://localhost');
  assert.equal(decodeURIComponent(legacyURL.pathname),'/vector/nsw/{z}/{x}/{y}.pbf');
  assert.deepEqual(legacyURL.searchParams.getAll('excludeContours'),[profile.contourDataset.bounds.join(',')]);
  assert.deepEqual(legacySource.bounds,readable.sources.esri.bounds,'fallback source retains original coverage, not the prepared crop');
  for (const key of ['glyphs', 'sprite']) assert.deepEqual(prepared.style[key], readable[key]);
  assert.deepEqual(prepared.style.sources.esri, readable.sources.esri);
  assert.equal(prepared.style.layers.findIndex(layer => layer.id === `${NSW_CONTOUR_SOURCE}-50m`), readable.layers.findIndex(layer => layer['source-layer'] === 'Contours'));
  const preceding = (layers, predicate) => layers.slice(0, layers.findIndex(predicate)).filter(layer => layer.source !== NSW_CONTOUR_SOURCE && !legacyContour(layer));
  assert.deepEqual(preceding(prepared.style.layers, layer => layer.id === `${NSW_CONTOUR_SOURCE}-50m-label`), preceding(readable.layers, layer => layer['source-layer'] === 'Contours/label'));
  assert.deepEqual(readable, before, 'the existing prepared style is not mutated');
  assert.deepEqual(prepared.style.sources[NSW_CONTOUR_SOURCE].tiles, [profile.contourDataset.tiles]);

  const added = prepared.style.layers.filter(layer => layer.source === NSW_CONTOUR_SOURCE);
  assert.deepEqual(added.map(layer => [layer.type, layer.minzoom]), [['line', 10], ['line', 12], ['line', 15], ['symbol', 12], ['symbol', 16]]);
  const drawn = elevation => added.filter((layer, i) => featureFilter(layer.filter, `layers[${i}].filter`).filter({ zoom: 18 }, { type: 2, properties: { elevation } })).map(layer => layer.id);
  assert.deepEqual(drawn(100), [`${NSW_CONTOUR_SOURCE}-50m`, `${NSW_CONTOUR_SOURCE}-50m-label`]);
  assert.deepEqual(drawn(110), [`${NSW_CONTOUR_SOURCE}-10m`, `${NSW_CONTOUR_SOURCE}-10m-label`]);
  assert.deepEqual(drawn(112), [`${NSW_CONTOUR_SOURCE}-2m`]);
  for (const invalid of [undefined, null, '100', 111]) assert.deepEqual(drawn(invalid), [], 'only numeric 2 m contour elevations are drawn');
});

test('prepared NSW contours follow QLD intervals across zoom boundaries without duplicate lines or orphan labels', async t => {
  const { providers, cache, profile } = await contourSetup(t);
  for (const id of ['readable', 'mobile-2x', 'mobile-3x', 'readable-light', 'mobile-light', 'nsw-2m']) {
    const current = { ...(getProfile(id) ?? profile), id, contourDataset: { ...profile.contourDataset, recipeVersion: 2 } };
    const { style } = await cache.get(providers.nsw, current);
    assert.deepEqual(validateStyleMin(style), [], id);
    const contours = style.layers.filter(layer => layer.source === NSW_CONTOUR_SOURCE).map((layer, i) => ({
      ...layer, matches: featureFilter(layer.filter, `layers[${i}].filter`).filter,
    }));
    for (const [zoom, interval] of [[9.99, null], [10, 80], [10.99, 80], [11, 40], [11.99, 40],
      [12, 20], [12.99, 20], [13, 10], [14.99, 10], [15, 2], [16, 2], [18, 2]]) {
      for (const elevation of [...Array.from({ length: 481 }, (_, i) => i * 2 - 160), undefined, null, '80', 81]) {
        const layers = contours.filter(layer => zoom >= layer.minzoom && zoom < (layer.maxzoom ?? 24)
          && layer.matches({ zoom }, { type: 2, properties: { elevation } }));
        const visible = interval !== null && typeof elevation === 'number' && elevation !== 0 && elevation % interval === 0;
        const description = `${id} z${zoom} elevation ${elevation}`;
        assert.equal(layers.filter(layer => layer.type === 'line').length, visible ? 1 : 0, description);
        const label = visible && elevation % Math.max(interval, 10) === 0;
        assert.equal(layers.filter(layer => layer.type === 'symbol').length, label ? 1 : 0, description);
      }
    }
  }
});

test('old contour publications keep their display until the QLD interval recipe is available', async t => {
  const { providers, cache, profile } = await contourSetup(t);
  const old = await cache.get(providers.nsw, profile);
  const current = await cache.get(providers.nsw, { ...profile, contourDataset: { ...profile.contourDataset, recipeVersion: 2 } });
  assert.notEqual(current.revision, old.revision);
  assert.equal(old.style.layers.find(layer => layer.id === `${NSW_CONTOUR_SOURCE}-50m`).minzoom, 10);
  assert.equal(current.style.layers.find(layer => layer.id === `${NSW_CONTOUR_SOURCE}-50m`).minzoom, 13);
  assert.equal(current.style.layers.find(layer => layer.id === `${NSW_CONTOUR_SOURCE}-80m`).minzoom, 10);
  assert.equal((await cache.get(providers.nsw, profile)).revision, old.revision);
});

test('independent contours retain full detail and labels when the NSW basemap is sparse or absent', async t => {
  const { providers, cache, profile } = await contourSetup(t);
  const prepared = await cache.get(providers.nsw, profile), contourLayers = prepared.style.layers.filter(layer => layer.source === NSW_CONTOUR_SOURCE);
  const twelve = prepared.atZoom(12);
  for(const layer of twelve.style.layers.filter(legacyContour))assert.equal(twelve.style.sources[layer.source].maxzoom,12);
  assert.equal(twelve.style.sources.esri.maxzoom, 12);
  assert.deepEqual(twelve.style.sources[NSW_CONTOUR_SOURCE], prepared.style.sources[NSW_CONTOUR_SOURCE]);
  assert.deepEqual(twelve.style.layers.filter(layer => layer.source === NSW_CONTOUR_SOURCE), contourLayers);
  const absent = prepared.atZoom(null);
  assert.equal(absent.style.layers.some(legacyContour),false,'native contour fallback follows native coverage availability');
  assert.ok(!Object.hasOwn(absent.style.sources, 'esri'));
  assert.ok(!absent.style.layers.some(layer => layer.source === 'esri'));
  assert.deepEqual(absent.style.layers.filter(layer => layer.source === NSW_CONTOUR_SOURCE), contourLayers);
  assert.ok(absent.style.layers.some(layer => layer.type === 'background'));
  assert.deepEqual(absent.style.sources[NSW_CONTOUR_SOURCE], prepared.style.sources[NSW_CONTOUR_SOURCE]);
  assert.deepEqual(validateStyleMin(absent.style), []);
  assert.notEqual(absent.revision, twelve.revision);
  assert.equal(prepared.style.sources.esri.maxzoom, 22);
});

test('dataset publication changes NSW cache identities without changing QLD pixels or earlier snapshots', async t => {
  const { providers, cache, profile } = await contourSetup(t);
  const old = await cache.get(providers.nsw, profile), oldQLD = await cache.get(providers.qld, profile);
  assert.equal(await cache.get(providers.nsw, profile), old);
  assert.deepEqual(oldQLD.style, (await cache.get(providers.qld, 'readable')).style);
  const nextProfile = { ...profile, contourDataset: contourDataset('b') };
  const next = await cache.get(providers.nsw, nextProfile);
  assert.notEqual(next.revision, old.revision, 'a new dataset invalidates PNGs even with an unchanged caller token');
  assert.notEqual(next.atZoom(null).revision, old.atZoom(null).revision);
  assert.deepEqual(old.style.sources[NSW_CONTOUR_SOURCE].tiles, [profile.contourDataset.tiles]);
  assert.equal(await cache.get(providers.qld, nextProfile), oldQLD);
  assert.equal((await cache.get(providers.nsw, profile)).revision, old.revision, 'an in-flight old profile still selects the old immutable data');
});

test('contours cannot load before publication or from an unapproved URL or malformed dataset', async t => {
  const { providers, cache, profile } = await contourSetup(t);
  await assert.rejects(cache.get(providers.nsw, 'nsw-2m'), { status: 503 });
  for (const patch of [
    { revision: '../escape' }, { revision: [profile.contourDataset.revision] },
    { tiles: 'https://example.invalid/private' }, { tiles: profile.contourDataset.tiles + '?redirect=1' },
    { bounds: [150, -34, 149, -33] }, { bounds: [150, NaN, 151, -33] }, { bounds: [150, -90, 151, -33] },
    { minzoom: 17 }, { maxzoom: 23 }, { minzoom: 10.5 }, { attribution: '' },
  ]) {
    await assert.rejects(cache.get(providers.nsw, { ...profile, contourDataset: { ...profile.contourDataset, ...patch } }), { status: 503 });
  }
  assert.equal(cache.stats.loads, 0, 'no incomplete or unsafe style enters the prepared cache');
});

test('custom basemap aliases remain proxied and their generated contours are independent', async t => {
  const { config, providers, cache, profile } = await contourSetup(t);
  const base = await getStyle(config, providers.nsw);
  base.sources.map = { ...base.sources.esri, tiles: ['https://example.invalid/private/{z}/{x}/{y}.pbf'] };
  delete base.sources.esri;
  for (const layer of base.layers) if (layer.source === 'esri') layer.source = 'map';
  const custom = await cache.get(providers.nsw, { ...profile, styles: { nsw: base } });
  assert.deepEqual(custom.style.sources.map.tiles, ['/vector/nsw/{z}/{x}/{y}.pbf']);
  assert.deepEqual(custom.style.sources[NSW_CONTOUR_SOURCE].tiles, [profile.contourDataset.tiles]);
  assert.equal(custom.atZoom(12).style.sources.map.maxzoom, 12);
  assert.ok(!custom.atZoom(null).style.sources.map);
  assert.ok(custom.atZoom(null).style.sources[NSW_CONTOUR_SOURCE]);
  base.sources[NSW_CONTOUR_SOURCE] = { type: 'vector', tiles: ['https://example.invalid/private'] };
  await assert.rejects(getStyle(config, providers.nsw, base), /reserved/);
});
