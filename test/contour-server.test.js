const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { gzipSync } = require('node:zlib');
const { createApp } = require('../server');
const { createNswContours } = require('../lib/nsw-contours');
const { loadConfig } = require('../lib/config');
const { syncProfile } = require('../lib/profile-files');
const { atomicWrite } = require('../lib/utils');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/YYbL4QAAAAASUVORK5CYII=', 'base64');
const TILE_DATA = Buffer.from('local contour tile fixture');
const GZIP_TILE = gzipSync(TILE_DATA);
const SOURCE = 'nsw-2m-contours';
const legacyContour = layer => ['Contours', 'Contours/label'].includes(layer['source-layer']);

function assertContoursOutsidePublication(style, before) {
  const layers = style.layers.filter(legacyContour), sources = [...new Set(layers.map(layer => layer.source))];
  assert.ok(layers.length > 0, 'native NSW lines and labels remain available outside the prepared publication');
  assert.equal(sources.length, 1, 'native lines and labels share one clipped source');
  for (const id of sources) {
    const suffix = '-outside-' + SOURCE;
    assert.ok(id.endsWith(suffix));
    const source = style.sources[id], original = style.sources[id.slice(0, -suffix.length)];
    assert.deepEqual({ ...source, tiles: original.tiles }, original, 'the fallback retains the original provider bounds and zoom limits');
    assert.equal(source.tiles.length, original.tiles.length);
    source.tiles.forEach((tile, index) => {
      const url = new URL(tile), originalURL = new URL(original.tiles[index]);
      assert.deepEqual(url.searchParams.getAll('excludeContours'), [style.sources[SOURCE].bounds.join(',')]);
      url.searchParams.delete('excludeContours');
      assert.equal(url.href, originalURL.href, 'prepared clipping keeps every other provider/query option');
    });
  }
  if (before) {
    const originals = before.layers.filter(legacyContour);
    assert.deepEqual(layers.map(layer => ({ ...layer, source: originals.find(original => original.id === layer.id)?.source })), originals,
      'native contour appearance and labels remain unchanged outside the publication');
    assert.deepEqual(style.layers.filter(layer => layer.source !== SOURCE && !legacyContour(layer)), before.layers.filter(layer => !legacyContour(layer)),
      'other map detail is retained');
  }
}

async function publish(root, digit = 'a') {
  const revision = digit.repeat(64);
  const manifest = { format: 1, revision, file: `published/${revision}.mbtiles`, bounds: [150, -34, 151, -33],
    minzoom: 10, maxzoom: 16, sheets: 1, sourceBytes: 1234, attribution: 'NSW Spatial Services, CC BY 3.0 AU', recipe: { version: 2 } };
  await fs.mkdir(path.join(root, 'published'), { recursive: true });
  const db = new DatabaseSync(path.join(root, manifest.file));
  try {
    db.exec('CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);');
    db.prepare('INSERT INTO metadata VALUES (?, ?)').run('format', 'pbf');
    db.prepare('INSERT INTO metadata VALUES (?, ?)').run('json', JSON.stringify({ vector_layers: [{ id: 'contours', fields: { elevation: 'Number' } }] }));
    db.prepare('INSERT INTO tiles VALUES (?, ?, ?, ?)').run(10, 5, 1024 - 7 - 1, GZIP_TILE);
    db.prepare('INSERT INTO tiles VALUES (?, ?, ?, ?)').run(10, 6, 1024 - 7 - 1, TILE_DATA);
  } finally { db.close(); }
  await fs.writeFile(path.join(root, 'published', `${revision}.json`), JSON.stringify(manifest));
  await fs.writeFile(path.join(root, 'current.json'), JSON.stringify(manifest));
  return manifest;
}

async function server(t, { ready = false, enabled = true, defaultProfile = 'nsw-2m', status, profiles = [] } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-contour-http-'));
  let instance, listener, contours;
  t.after(async () => {
    if (listener) { listener.closeAllConnections(); await new Promise(resolve => listener.close(resolve)); }
    if (instance) await instance.close(); else await contours?.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const config = loadConfig({ DATA_DIR: dir, PORT: '0', CLEANUP_INTERVAL_MINUTES: '0', CACHE_MAX_GIB: '0', CACHE_MIN_FREE_GIB: '0',
    PREFETCH_RADIUS: '0', PREFETCH_ZOOM: '0', DEFAULT_PROFILE: defaultProfile, NSW_CONTOURS_ENABLED: enabled ? '1' : '0' });
  const root = config.nswContoursDir;
  for (const profile of profiles) await syncProfile(config, profile);
  if (ready) await publish(root);
  if (status) { await fs.mkdir(root, { recursive: true }); await fs.writeFile(path.join(root, 'status.json'), JSON.stringify(status)); }
  let launches = 0;
  contours = createNswContours(config, {}, { spawn() { launches++; throw new Error('Tests must not launch an importer'); } });
  const jobs = [];
  instance = await createApp(config, { contours, nativeZoom: async () => 12,
    cache: { stats: {}, async get() { throw new Error('Tests must not request upstream resources'); } },
    renderer: { stats: {}, close() {}, async render(job) {
      jobs.push(job); for (const output of job.outputs || [job]) await atomicWrite(output.outPath, PNG);
    } },
  });
  listener = await new Promise((resolve, reject) => {
    const pending = instance.app.listen(0, '127.0.0.1', () => resolve(pending)); pending.once('error', reject);
  });
  const url = `http://127.0.0.1:${listener.address().port}`;
  instance.app.locals.internalOrigin = url;
  return { ...instance, config, root, url, contours, jobs, launches: () => launches };
}

function rawGet(url) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk)); response.once('error', reject);
      response.once('end', () => resolve({ status: response.statusCode, headers: response.headers, data: Buffer.concat(chunks) }));
    });
    request.once('error', reject);
  });
}

test('preparation hides the new profile, falls back to Readable and leaves the ordinary map available', async t => {
  const s = await server(t);
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.defaultProfile, 'default');
  assert.ok(catalog.profiles.some(profile => profile.id === 'default'));
  assert.ok(!catalog.profiles.some(profile => profile.id === 'nsw-2m'));
  assert.equal((await fetch(s.url + '/healthz')).status, 200);
  const style = await (await fetch(s.url + '/styles/nsw.json')).json();
  assert.deepEqual(style, await (await fetch(s.url + '/styles/readable/nsw.json')).json());
  assert.equal(style.sources[SOURCE], undefined);
  const fallback = await fetch(s.url + '/raster/nsw/15/30065/19647.png');
  assert.equal(fallback.status, 200); assert.equal(fallback.headers.get('x-qtopo-profile'), 'readable');
  for (const endpoint of ['/styles/nsw-2m/nsw.json', '/raster/nsw-2m/nsw/15/30065/19647.png', '/nsw-2m/15/30065/19647.png']) {
    const response = await fetch(s.url + endpoint);
    assert.equal(response.status, 503, endpoint);
    assert.equal(response.headers.get('retry-after'), '3');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { error: 'Map service temporarily unavailable; please retry.' });
  }
  assert.equal(s.jobs.length, 1);
  assert.equal(s.launches(), 0, 'constructing and requesting the app must not start preparation');
});

test('published contours appear in browser and native styles without inheriting the basemap zoom limit', async t => {
  const s = await server(t, { ready: true });
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.defaultProfile, 'nsw-2m');
  assert.ok(catalog.profiles.some(profile => profile.id === 'nsw-2m'));
  const browserStyle = await (await fetch(s.url + '/styles/nsw-2m/nsw.json')).json();
  const expected = `${s.url}/contours/nsw/${'a'.repeat(64)}/{z}/{x}/{y}.pbf`;
  assert.deepEqual(browserStyle.sources[SOURCE].tiles, [expected]);
  assert.deepEqual(browserStyle.sources[SOURCE].bounds, [150, -34, 151, -33]);
  assert.equal(browserStyle.sources[SOURCE].minzoom, 10);
  assert.equal(browserStyle.sources[SOURCE].maxzoom, 16);
  assert.ok(browserStyle.layers.some(layer => layer.source === SOURCE && layer['source-layer'] === 'contours'));
  assertContoursOutsidePublication(browserStyle);
  const response = await fetch(s.url + '/raster/nsw-2m/nsw/15/30065/19647.png');
  assert.equal(response.status, 200); assert.equal(response.headers.get('x-qtopo-profile'), 'nsw-2m');
  const firstJob = s.jobs[0];
  assert.equal(firstJob.kind, 'vector');
  assert.deepEqual(firstJob.style.sources[SOURCE].tiles, [expected]);
  assert.equal(firstJob.style.sources[SOURCE].maxzoom, 16);
  assertContoursOutsidePublication(firstJob.style);
  assert.ok(Object.entries(firstJob.style.sources).filter(([id]) => id !== SOURCE).every(([, source]) => source.maxzoom === 12));
  await publish(s.root, 'b'); await s.contours.refresh(true);
  assert.equal((await fetch(s.url + '/raster/nsw-2m/nsw/15/30065/19647.png')).status, 200);
  assert.equal(s.jobs.length, 2, 'a new contour revision must not reuse an older rendered tile');
  assert.notEqual(s.jobs[1].outPath, firstJob.outPath);
  assert.match(s.jobs[1].style.sources[SOURCE].tiles[0], new RegExp('b'.repeat(64)));
  assert.equal((await fetch(s.url + `/contours/nsw/${'a'.repeat(64)}/10/5/7.pbf`)).status, 200, 'an in-flight older style remains usable');
  assert.equal(s.launches(), 0);
});

test('Readable automatically adopts completed contours in default browser and GPS routes with fresh cache identities', async t => {
  const s = await server(t, { defaultProfile: 'readable' });
  const nswRoute = '/raster/nsw/15/30065/19647.png', qldRoute = '/raster/qld/15/30258/19054.png';
  const before = await (await fetch(s.url + '/styles/nsw.json')).json();
  const qld = await (await fetch(s.url + '/styles/qld.json')).json();
  const fallback = await fetch(s.url + nswRoute);
  assert.equal(fallback.status, 200);
  assert.equal(fallback.headers.get('cache-control'), 'public, max-age=0');
  assert.equal(before.sources[SOURCE], undefined);
  assert.equal((await fetch(s.url + qldRoute)).status, 200);
  const oldNsw = s.jobs[0];
  await publish(s.root); await s.contours.refresh(true);
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.defaultProfile, 'default');
  assert.equal(catalog.profiles.find(p => p.id === 'default').contourRevision, 'a'.repeat(64));
  const after = await (await fetch(s.url + '/styles/nsw.json')).json();
  assert.deepEqual(after, await (await fetch(s.url + '/styles/readable/nsw.json')).json());
  assert.equal(after.sources[SOURCE].maxzoom, 16);
  assertContoursOutsidePublication(after, before);
  assert.deepEqual(await (await fetch(s.url + '/styles/qld.json')).json(), qld);
  assert.equal((await fetch(s.url + qldRoute)).status, 200);
  assert.equal(s.jobs.length, 2, 'QLD keeps its existing rendered cache');
  for (const route of [nswRoute, '/raster/readable/nsw/15/30065/19647.png', '/15/30065/19647.png']) {
    const response = await fetch(s.url + route);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-qtopo-profile'), 'readable');
  }
  const readyNsw = s.jobs.find(job => job.style.sources[SOURCE]);
  assert.ok(readyNsw);
  assert.notEqual(readyNsw.outPath, oldNsw.outPath, 'the original contour tile cannot survive as a cache hit');
  assert.equal(readyNsw.style.sources[SOURCE].maxzoom, 16);
  await publish(s.root, 'b'); await s.contours.refresh(true);
  assert.equal((await fetch(s.url + nswRoute)).status, 200);
  assert.notEqual(s.jobs.at(-1).outPath, readyNsw.outPath);
  assert.match(s.jobs.at(-1).style.sources[SOURCE].tiles[0], new RegExp('b'.repeat(64)));
});

test('maintained Mobile and Light styles adopt new contour revisions, including stored label sizes', async t => {
  const source = {
    qld: structuredClone(require('../styles/readable.json').styles.qld),
    nsw: structuredClone(require('../styles/nsw.style.json')),
  };
  for (const layer of source.nsw.layers.filter(layer => layer['source-layer'] === 'Contours/label')) {
    layer.layout['text-size'] = 24;
    layer.layout['symbol-spacing'] = 1800;
    layer.paint['text-halo-width'] = 3;
  }
  const profileIds = ['readable-light', 'mobile-light'];
  const s = await server(t, { defaultProfile: 'mobile', profiles: profileIds.map(id => ({ format: 1, id, name: id, styles: source })) });
  const nsw = '15/30065/19647.png', qld = '15/30258/19054.png';
  const ids = ['mobile', 'mobile-2x', ...profileIds];
  const style = async (id, provider) => (await fetch(`${s.url}/styles/${id}/${provider}.json`)).json();
  const raster = (id, provider, tile) => fetch(`${s.url}/raster/${id}/${provider}/${tile}`);
  const before = new Map();
  for (const id of ids) {
    const nswStyle = await style(id, 'nsw');
    assert.equal(nswStyle.sources[SOURCE], undefined, id);
    assert.ok(nswStyle.layers.some(layer => layer['source-layer'] === 'Contours/label'), id);
    const response = await raster(id, 'nsw', nsw);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=0');
    before.set(id, { path: s.jobs.at(-1).outPath, style: nswStyle, qldStyle: await style(id, 'qld') });
    assert.equal((await raster(id, 'qld', qld)).status, 200);
  }
  await publish(s.root); await s.contours.refresh(true);
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  for (const id of ids) {
    assert.equal(catalog.profiles.find(profile => profile.id === id).contourRevision, 'a'.repeat(64));
    const nswStyle = await style(id, 'nsw');
    assert.equal(nswStyle.sources[SOURCE].maxzoom, 16);
    assert.equal(nswStyle.layers.find(layer => layer.id === SOURCE + '-80m').minzoom, 10);
    assert.equal(nswStyle.layers.find(layer => layer.id === SOURCE + '-10m').minzoom, 13);
    assertContoursOutsidePublication(nswStyle, before.get(id).style);
    const label = nswStyle.layers.find(layer => layer.id === SOURCE + '-10m-label');
    const legacy = before.get(id).style.layers.find(layer => layer.id === 'Contours/label/Contour 10m');
    assert.equal(label.layout['text-size'], id === 'readable-light' ? 9.33333 : legacy.layout['text-size']);
    assert.equal(label.layout['symbol-spacing'], id === 'readable-light' ? 1000 : legacy.layout['symbol-spacing']);
    const qldContours = before.get(id).qldStyle.layers;
    for (const [interval, scale, role] of [[50, 'Small', 'Index'], [10, 'Small', 'Intermediate'], [2, 'Large', 'Intermediate']]) {
      const reference = qldContours.find(layer => layer.type === 'line' && layer['source-layer'] === `Contour (${scale} Scale)` && layer.id.includes(`/${role} Contour`));
      assert.deepEqual(nswStyle.layers.find(layer => layer.id === `${SOURCE}-${interval}m`).paint, reference.paint,
        `${id}: ${interval} m lines follow the companion Queensland stroke, not just its label styling`);
    }
    assert.deepEqual(await style(id, 'qld'), before.get(id).qldStyle);
    const count = s.jobs.length;
    assert.equal((await raster(id, 'qld', qld)).status, 200);
    assert.equal(s.jobs.length, count, 'QLD tile remains cached');
    assert.equal((await raster(id, 'nsw', nsw)).status, 200);
    assert.notEqual(s.jobs.at(-1).outPath, before.get(id).path);
    assert.equal(s.jobs.at(-1).style.sources[SOURCE].maxzoom, 16);
  }
  assert.deepEqual(await style('classic', 'nsw'), await style('readable','nsw'),'retired Classic follows Readable including prepared contours');
  assert.deepEqual(await style('mobile-3x', 'nsw'), await style('mobile', 'nsw'));
  const count = s.jobs.length;
  assert.equal((await raster('mobile-3x', 'nsw', nsw)).headers.get('x-qtopo-profile'), 'mobile-3x');
  assert.equal(s.jobs.length, count, 'the Mobile alias shares the raster cache');
});

test('contour tile HTTP routes preserve gzip, cache immutable revisions and distinguish empty from invalid requests', async t => {
  const s = await server(t, { ready: true });
  const base = `${s.url}/contours/nsw/${'a'.repeat(64)}`;
  const compressed = await rawGet(base + '/10/5/7.pbf');
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers['content-encoding'], 'gzip');
  assert.match(compressed.headers['content-type'], /application\/x-protobuf/);
  assert.equal(compressed.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(compressed.headers['access-control-allow-origin'], '*');
  assert.deepEqual(compressed.data, GZIP_TILE);
  assert.deepEqual(Buffer.from(await (await fetch(base + '/10/5/7.pbf')).arrayBuffer()), TILE_DATA);
  const uncompressed = await rawGet(base + '/10/6/7.pbf');
  assert.equal(uncompressed.headers['content-encoding'], undefined);
  assert.deepEqual(uncompressed.data, TILE_DATA);
  const missing = await rawGet(base + '/10/7/7.pbf');
  assert.equal(missing.status, 204); assert.equal(missing.data.length, 0);
  assert.equal((await fetch(base + '/9/5/7.pbf')).status, 204);
  for (const suffix of ['/10/1024/7.pbf', '/-1/5/7.pbf', '/10/5/NaN.pbf']) assert.equal((await fetch(base + suffix)).status, 400);
  assert.equal((await fetch(`${s.url}/contours/nsw/invalid/10/5/7.pbf`)).status, 400);
  assert.equal((await fetch(`${s.url}/contours/nsw/${'f'.repeat(64)}/10/5/7.pbf`)).status, 404);
});

test('public progress excludes internal errors and path-like sheet identifiers', async t => {
  const s = await server(t, { status: { phase: 'waiting-space', completedSheets: 2, totalSheets: 343,
    downloadedBytes: 10_000, totalBytes: 20_000, currentSheet: '/private/data/secret-sheet.zip',
    message: '/private/data: failed while using secret-token', traceback: 'private traceback' } });
  const response = await fetch(s.url + '/api/contours');
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  const status = await response.json();
  assert.equal(status.available, false); assert.equal(status.phase, 'waiting-space');
  assert.equal(status.completedSheets, 2); assert.equal(status.totalSheets, 343);
  assert.equal(status.downloadedBytes, 10_000); assert.equal(status.totalBytes, 20_000);
  assert.equal(status.currentSheet, null);
  assert.doesNotMatch(JSON.stringify(status), /secret|private|traceback|message/);
});

test('disabled startup does not launch preparation and retained data stays unavailable', async t => {
  const s = await server(t, { ready: true, enabled: false });
  await s.start(); await s.start();
  const status = await (await fetch(s.url + '/api/contours')).json();
  assert.equal(status.enabled, false); assert.equal(status.available, false); assert.equal(status.phase, 'disabled');
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.defaultProfile, 'default');
  assert.ok(!catalog.profiles.some(profile => profile.id === 'nsw-2m'));
  assert.equal((await (await fetch(s.url + '/styles/readable/nsw.json')).json()).sources[SOURCE], undefined);
  assert.equal((await fetch(s.url + `/contours/nsw/${'a'.repeat(64)}/10/5/7.pbf`)).status, 503);
  assert.equal(s.launches(), 0);
});
