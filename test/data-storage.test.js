const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createDataStorage } = require('../lib/data-storage');

async function fixture(t, options = {}, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-footprint-'));
  const config = { dataDir: root, nswContoursDir: path.join(root, 'nsw'), routeStudiesDir: path.join(root, 'studies'),
    vectorDir: path.join(root, 'vector'), ...overrides };
  const storage = createDataStorage(config, { autoStart: false, ...options });
  t.after(async () => { await storage.close(); await fs.rm(root, { recursive: true, force: true }); });
  const write = async (name, size) => { const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, Buffer.alloc(size)); return file; };
  return { root, config, storage, write };
}

test('retained inventory separates NSW stages and saved studies without exposing names or paths', async t => {
  const f = await fixture(t);
  for (const [name, size] of [['nsw/archives/source.zip', 11], ['nsw/prepared/sheet.mbtiles', 23],
    ['nsw/published/map.mbtiles', 31], ['nsw/work/partial.mbtiles', 7], ['nsw/current.json', 3],
    ['studies/private-study/revisions/private-revision/terrain.bin', 41], ['vector/v2/tile.pbf', 17]]) await f.write(name, size);
  assert.equal(f.storage.stats.bytes, null);
  await f.storage.scan();
  const result = f.storage.stats;
  assert.deepEqual(result.categories, { nswArchives: 11, nswPrepared: 23, nswPublished: 31, nswWork: 7, nswOther: 3, routingStudies: 41 });
  assert.equal(result.bytes, 116); assert.equal(result.complete, true);
  assert.equal(result.overlapsCache, false);
  assert.doesNotMatch(JSON.stringify(result), /private-study|private-revision|terrain\.bin|qtopo-footprint|source\.zip/);
  result.categories.nswArchives = 900;
  assert.equal(f.storage.stats.categories.nswArchives, 11);
});

test('nested configured roots and hardlinked retained files are counted only once', async t => {
  const f = await fixture(t);
  const original = await f.write('nsw/archives/map.bin', 17);
  await fs.mkdir(path.join(f.root, 'nsw/prepared'), { recursive: true });
  await fs.link(original, path.join(f.root, 'nsw/prepared/map.bin'));
  await f.write('nsw/saved/secret-study/terrain.bin', 23);
  const storage = createDataStorage({ ...f.config, routeStudiesDir: path.join(f.root, 'nsw/saved') }, { autoStart: false });
  t.after(() => storage.close()); await storage.scan();
  assert.equal(storage.stats.bytes, 40); assert.equal(storage.stats.categories.routingStudies, 23);
  assert.equal(storage.stats.categories.nswArchives + storage.stats.categories.nswPrepared, 17);
  assert.equal(storage.stats.categories.nswOther, 0); assert.equal(storage.stats.complete, true);
});

test('symlinks are never followed and overlapping managed cache areas suppress a combined total', async t => {
  const f = await fixture(t);
  const secret = await f.write('elsewhere/private.bin', 200);
  await f.write('nsw/archives/source.zip', 11);
  await fs.symlink(path.dirname(secret), path.join(f.root, 'nsw/archives/linked'));
  await fs.symlink(secret, path.join(f.root, 'nsw/archives/linked-file'));
  await f.storage.scan();
  assert.equal(f.storage.stats.bytes, 11); assert.equal(f.storage.stats.skippedSymlinks, 2);
  assert.equal(f.storage.stats.complete, false);
  const storage = createDataStorage({ ...f.config, routeStudiesDir: path.join(f.config.vectorDir, 'v2/studies') }, { autoStart: false });
  t.after(() => storage.close()); await storage.scan(); assert.equal(storage.stats.overlapsCache, true);
});

test('configured ancestor aliases cannot duplicate retained files or conceal cache overlap', async t => {
  const f = await fixture(t);
  await f.write('nsw/saved/study.bin', 23);
  await fs.symlink(f.root, path.join(f.root, 'alias'));
  const storage = createDataStorage({ ...f.config, routeStudiesDir: path.join(f.root, 'alias/nsw/saved') }, { autoStart: false });
  t.after(() => storage.close()); await storage.scan();
  assert.equal(storage.stats.bytes, 23); assert.equal(storage.stats.categories.routingStudies, 23);
  assert.equal(storage.stats.complete, true);
  const cached = createDataStorage({ ...f.config, routeStudiesDir: path.join(f.root, 'alias/nsw/saved') },
    { autoStart: false, managedRoots: [path.join(f.root, 'nsw/saved')] });
  t.after(() => cached.close()); await cached.scan(); assert.equal(cached.stats.overlapsCache, true);
});

test('missing directories are empty, while read failures and entry limits are explicitly partial', async t => {
  const f = await fixture(t); await f.storage.scan();
  assert.equal(f.storage.stats.bytes, 0); assert.equal(f.storage.stats.complete, true);
  await f.write('nsw/archives/source.zip', 12);
  const bounded = createDataStorage(f.config, { autoStart: false, maxEntries: 2 });
  t.after(() => bounded.close()); await bounded.scan();
  assert.equal(bounded.stats.limited, true); assert.equal(bounded.stats.complete, false);
  const failed = createDataStorage(f.config, { autoStart: false, io: { ...fs,
    async lstat(file) { if (file === f.config.routeStudiesDir) throw Object.assign(new Error('private path'), { code: 'EACCES' }); return fs.lstat(file); } } });
  t.after(() => failed.close()); await failed.scan();
  assert.equal(failed.stats.bytes, 12); assert.equal(failed.stats.readFailed, true);
  assert.equal(failed.stats.complete, false); assert.doesNotMatch(JSON.stringify(failed.stats), /private path/);
});

test('time and depth budgets bound inventory work', async t => {
  const f = await fixture(t); await f.write('nsw/archives/deep/source.zip', 12);
  for (const options of [{ maxDepth: 1 }, { maxDurationMs: 3, now: (() => { let tick = 0; return () => tick++; })() }]) {
    const storage = createDataStorage(f.config, { autoStart: false, ...options });
    t.after(() => storage.close()); await storage.scan();
    assert.equal(storage.stats.limited, true); assert.equal(storage.stats.complete, false);
  }
});

test('status reads never scan, simultaneous scans coalesce, and close stops future work', async t => {
  let release, entered, calls = 0;
  const blocked = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const f = await fixture(t, { io: { ...fs, async lstat(file) { calls++; entered(); await blocked; return fs.lstat(file); } } });
  const first = f.storage.scan(); await started;
  for (let i = 0; i < 50; i++) assert.equal(f.storage.stats.running, true);
  assert.equal(calls, 1); assert.equal(f.storage.scan(), first);
  const closing = f.storage.close(); release(); await closing;
  assert.equal(calls, 1); await f.storage.scan(); assert.equal(calls, 1);
});
