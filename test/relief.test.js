const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { deflateSync, crc32 } = require('node:zlib');
const { validateStyleMin } = require('@maplibre/maplibre-gl-style-spec');
const { createApp } = require('../server');
const { createRelief, EMPTY, validatePublication } = require('../lib/relief');
const { loadConfig } = require('../lib/config');
const { syncProfile, createProfileCatalog, validateProfile } = require('../lib/profile-files');
const { createProviders } = require('../lib/providers');
const { seedStyles, createStyleCache } = require('../lib/styles');
const { atomicWrite } = require('../lib/utils');
const { main: profileCLI } = require('../scripts/profiles');
const SOURCE = 'qtopo-relief';
const sha = data => createHash('sha256').update(data).digest('hex');
function png() {
  function chunk(type, data) {
    const tag = Buffer.from(type), n = Buffer.alloc(4), crc = Buffer.alloc(4);
    n.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([tag, data])));
    return Buffer.concat([n, tag, data, crc]);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(256); ihdr.writeUInt32BE(256, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Buffer.alloc((1 + 256*4)*256);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) rows[y*1025+1+x*4+3] = 60;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = png();
async function publish(root, digit = 'a', provider = 'qld') {
  const revision = digit.repeat(64), dir = path.join(root, provider), file = `published/${revision}.mbtiles`;
  await fs.mkdir(path.join(dir, 'published'), { recursive: true });
  const db = new DatabaseSync(path.join(dir, file));
  db.exec('CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB, tile_sha256 TEXT, PRIMARY KEY(zoom_level,tile_column,tile_row));');
  for (const entry of [['format', 'png'], ['qtopo_relief', '1']]) db.prepare('INSERT INTO metadata VALUES (?, ?)').run(...entry);
  db.prepare('INSERT INTO tiles VALUES (?, ?, ?, ?, ?)').run(15, 30258, 2**15-19054-1, PNG, sha(PNG));
  db.close();
  const manifest = { format: 1, provider, revision, file, bounds: [152, -29, 154, -27], minzoom: 10, maxzoom: 17, attribution: 'Synthetic DEM' };
  await atomicWrite(path.join(dir, 'published', `${revision}.json`), JSON.stringify(manifest));
  await atomicWrite(path.join(dir, 'current.json'), JSON.stringify(manifest));
  return manifest;
}
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-relief-'));
  const config = loadConfig({ DATA_DIR: dir, RELIEF_AUTO_ENABLED: '0', PORT: '0', NSW_CONTOURS_ENABLED: '0', PREFETCH_RADIUS: '0', PREFETCH_ZOOM: '0',
    CLEANUP_INTERVAL_MINUTES: '0', CACHE_MAX_GIB: '0', CACHE_MIN_FREE_GIB: '0' });
  const messages = [], relief = createRelief(config, { warn: (...args) => messages.push(args) });
  const jobs = [], lookups=[];
  const instance = await createApp(config, { relief, nativeZoom: async (...args) => {lookups.push(args);return 12;},
    cache: { stats: {}, get() { throw new Error('No upstream requests allowed'); }, close() {} },
    renderer: { stats: {}, close() {}, async render(job) {
      jobs.push(job);
      for (const output of job.outputs || [job]) await atomicWrite(output.outPath, PNG);
    } },
  });
  const listener = await new Promise((resolve, reject) => {
    const listener = instance.app.listen(0, '127.0.0.1', () => resolve(listener)); listener.once('error', reject);
  });
  const url = `http://127.0.0.1:${listener.address().port}`;
  instance.app.locals.internalOrigin = url;
  t.after(async () => { listener.closeAllConnections(); await new Promise(r => listener.close(r)); await instance.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return { config, relief, jobs, lookups, messages, url, root: config.reliefDir };
}

test('Hillshade is optional, follows Readable and preserves both browser and native base maps before DEM preparation', async t => {
  const s = await fixture(t);
  const catalog = await (await fetch(s.url + '/api/providers')).json();
  assert.equal(catalog.defaultProfile, 'default');
  assert.equal(catalog.automatic.maxzoom, 18);
  assert.ok(catalog.profiles.some(p => p.id === 'hillshade'));
  for (const provider of ['qld', 'nsw']) {
    const base = await (await fetch(`${s.url}/styles/readable/${provider}.json`)).json();
    const shade = await (await fetch(`${s.url}/styles/hillshade/${provider}.json`)).json();
    const unshaded=structuredClone(shade);delete unshaded.sources[SOURCE];unshaded.layers=unshaded.layers.filter(layer=>layer.source!==SOURCE);
    assert.deepEqual(unshaded, base);
    assert.match(shade.sources[SOURCE].tiles[0],/compute-v1/,'unprepared areas use Raster fallback');
    assert.equal((await fetch(`${s.url}/raster/hillshade/${provider}/15/30258/19054.png`)).status, 200);
    assert.match(s.jobs.at(-1).style.sources[SOURCE].tiles[0],/compute-v1/);
  }
});

test('transparent hillshade profiles contain only relief, bypass vector coverage and export an empty editable base',async t=>{
  const s=await fixture(t);
  for(const id of ['hillshade-overlay']) {
    const catalog=await (await fetch(s.url+'/api/providers')).json(),profile=catalog.profiles.find(p=>p.id===id);
    assert.equal(profile.overlay,true);assert.equal(profile.rasterReady,`${s.url}/ready/${id}/{z}/{x}/{y}.png`);
    for(const provider of ['qld','nsw']) {
      const style=await (await fetch(`${s.url}/styles/${id}/${provider}.json`)).json();
      assert.deepEqual(Object.keys(style.sources),[SOURCE],'unprepared overlay has just the fallback shade, no base map');
      assert.equal(style.layers.length,1);assert.equal(style.layers[0].source,SOURCE);
      assert.match(style.sources[SOURCE].tiles[0],/compute-v1/);
      const response=await fetch(`${s.url}/ready/${id}/${provider}/15/30258/19054.png`);
      assert.equal(response.status,200);assert.equal(response.headers.get('x-qtopo-terrain'),'complete');
      assert.equal(response.headers.get('cache-control'),'public, max-age=0');
      assert.deepEqual(s.jobs.at(-1).style,style);
    }
    const exported=await profileCLI(['export',id,'-'],s.config);await syncProfile(s.config,exported);
    assert.deepEqual(exported.styles.qld,{version:8,sources:{},layers:[]});
    const invalid=structuredClone(exported);invalid.styles.qld.layers.push({id:'opaque',type:'background'});
    assert.throws(()=>validateProfile(invalid),/editable base must be empty/);
  }
  await publish(s.root);await publish(s.root,'b','nsw');await s.relief.refresh(true);
  for(const id of ['hillshade-overlay'])for(const provider of ['qld','nsw']) {
    const style=await (await fetch(`${s.url}/styles/${id}/${provider}.json`)).json();
    assert.deepEqual(validateStyleMin(style),[]);assert.deepEqual(Object.keys(style.sources),[SOURCE]);
    assert.equal(style.layers.length,1);assert.equal(style.layers[0].source,SOURCE);assert.equal(style.layers[0].type,'raster');
    assert.equal(style.sprite,undefined);assert.equal(style.glyphs,undefined);
    assert.equal((await fetch(`${s.url}/ready/${id}/${provider}/15/30258/19054.png`)).status,200);
    assert.equal((await fetch(`${s.url}/raster/${id}/nsw-topo/15/30258/19054.png`)).status,400);
  }
  assert.equal(s.lookups.length,0,'relief-only requests do not need vector tile indexes');
});

test('publishing relief affects only that provider and appearance; original revisions remain available', async t => {
  const s = await fixture(t);
  const style = async (profile, provider = 'qld') => (await fetch(`${s.url}/styles/${profile}/${provider}.json`)).json();
  const raster = (profile, provider = 'qld') => fetch(`${s.url}/raster/${profile}/${provider}/15/30258/19054.png`);
  const base = await style('readable');
  await raster('readable'); const basePath = s.jobs.at(-1).outPath;
  await raster('hillshade'); const oldPath = s.jobs.at(-1).outPath;
  const nsw = await style('hillshade', 'nsw'); await raster('hillshade', 'nsw');
  const nswPath = s.jobs.at(-1).outPath;
  await publish(s.root); await s.relief.refresh(true);
  const shaded = await style('hillshade');
  assert.deepEqual(validateStyleMin(shaded), []);
  assert.deepEqual(shaded.layers.filter(l => l.source !== SOURCE), base.layers);
  const index = shaded.layers.findIndex(l => l.source === SOURCE);
  assert.ok(index > 0);
  assert.ok(shaded.layers.slice(0, index).every(l => ['fill', 'background'].includes(l.type)));
  assert.ok(shaded.layers.slice(index+1).some(l => l.id === 'lake-large'), 'water masks relief');
  assert.equal(shaded.sources[SOURCE].maxzoom, 17);
  await raster('hillshade'); const ready = s.jobs.at(-1);
  assert.notEqual(ready.outPath, oldPath);
  assert.match(ready.style.sources[SOURCE].tiles[0], /a{64}/);
  assert.equal((await raster('hillshade')).headers.get('cache-control'), 'public, max-age=0');
  const count = s.jobs.length;
  await raster('readable'); await raster('hillshade', 'nsw');
  assert.equal(s.jobs.length, count);
  assert.ok(await fs.stat(basePath)); assert.ok(await fs.stat(nswPath)); assert.ok(await fs.stat(oldPath));
  assert.deepEqual(await style('hillshade', 'nsw'), nsw);
  await publish(s.root, 'b'); await s.relief.refresh(true);
  await raster('hillshade'); assert.notEqual(s.jobs.at(-1).outPath, ready.outPath);
  for (const revision of ['a', 'b']) {
    const response = await fetch(`${s.url}/relief/qld/${revision.repeat(64)}/15/30258/19054.png`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);
    assert.match(response.headers.get('cache-control'), /immutable/);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
  }
});

test('absent, stale or damaged relief completes with transparent PNG and bounded failures, never upstream retries', async t => {
  const s = await fixture(t), manifest = await publish(s.root);
  await s.relief.refresh(true);
  const route = revision => `${s.url}/relief/qld/${revision.repeat(64)}/15/30258/19054.png`;
  for (const url of [route('a').replace('30258', '30259'), route('f')]) {
    for (let i=0; i<3; i++) {
      const response = await fetch(url); assert.equal(response.status, 200);
      assert.equal(response.headers.get('retry-after'), null);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), EMPTY);
    }
  }
  assert.equal(s.messages.length, 1, 'negative revision cached, logged once');
  const db = new DatabaseSync(path.join(s.root, 'qld', manifest.file));
  db.exec("UPDATE tiles SET tile_sha256='broken'"); db.close();
  const corrupt = await fetch(route('a'));
  assert.equal(corrupt.status, 200); assert.equal(corrupt.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await corrupt.arrayBuffer()), EMPTY);
  assert.equal((await fetch(s.url + '/raster/hillshade/qld/15/30258/19054.png')).status, 200);
  for (const url of [route('z'), route('a').replace('/qld/', '/invalid/'), route('a').replace('/15/', '/19/')]) {
    assert.equal((await fetch(url)).status, 400);
  }
  await fs.writeFile(path.join(s.root, 'qld/current.json'), '{broken'); await s.relief.refresh(true);
  assert.equal(s.relief.datasets.qld.revision, manifest.revision, 'bad publication keeps previous snapshot');
});

test('Hillshade inherits live Readable edits, exports only its base and respects an explicit override', async t => {
  const s = await fixture(t), catalog = createProfileCatalog(s.config), providers = createProviders(s.config);
  await seedStyles(s.config, providers);
  const base = { format: 1, id: 'readable', name: 'My Readable', styles: { qld: require('../styles/style.json'), nsw: require('../styles/nsw.style.json') } };
  await syncProfile(s.config, base); await catalog.refresh(true);
  const profile = catalog.get('hillshade'); assert.deepEqual(profile.styles, base.styles);
  const exported = await profileCLI(['export', 'hillshade', '-'], s.config);
  assert.equal(exported.id, 'hillshade'); assert.equal(exported.styles.qld.sources[SOURCE], undefined);
  await syncProfile(s.config, { ...exported, name: 'My relief' });
  await catalog.refresh(true); assert.equal(catalog.get('hillshade').name, 'My relief');
  const token = catalog.get('hillshade').token;
  await syncProfile(s.config, { ...base, name: 'New base' }); await catalog.refresh(true);
  assert.equal(catalog.get('hillshade').token, token);
  const malicious = structuredClone(base); malicious.styles.qld.layers.push({ id: SOURCE, type: 'background' });
  assert.throws(() => validateProfile(malicious), /reserved/);
  assert.throws(() => loadConfig({ RELIEF_DIR: '/data/raster/relief' }), /separate/);
  assert.throws(() => validatePublication({ revision: '../x' }, 'qld'), /Invalid/);
  await publish(s.root, 'c', 'nsw'); await s.relief.refresh(true);
  const prepared = await createStyleCache(s.config).get(providers.nsw, { ...profile, reliefDatasets: s.relief.datasets });
  assert.equal(prepared.atZoom(null).style.sources[SOURCE].maxzoom, 17, 'DEM survives sparse NSW base branches');
});

test('retired Mosaic profile IDs cannot be imported or revived by retained profile files',async t=>{
  const s=await fixture(t),catalog=createProfileCatalog(s.config);
  const base={format:1,name:'Retained profile',styles:{qld:require('../styles/style.json'),nsw:require('../styles/nsw.style.json')}};
  await fs.mkdir(s.config.profileDir,{recursive:true});
  for(const id of ['hillshade-mosaic','hillshade-mosaic-overlay']) {
    const document={...base,id},bytes=JSON.stringify(document),file=path.join(s.config.profileDir,`${id}.json`);
    await fs.writeFile(file,bytes);await catalog.refresh(true);
    assert.equal(catalog.get(id),undefined);assert.ok(catalog.list().every(p=>p.id!==id));
    assert.throws(()=>validateProfile(document),/reserved/);
    await assert.rejects(syncProfile(s.config,document),/reserved/);
    await assert.rejects(profileCLI(['export',id,'-'],s.config),/Unknown/);
    assert.equal(await fs.readFile(file,'utf8'),bytes,'retained user files are neither migrated nor deleted');
  }
  assert.ok(catalog.get('hillshade'));assert.ok(catalog.get('hillshade-overlay'));
});
