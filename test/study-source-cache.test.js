const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { createStudySourceCache } = require('../lib/study-source-cache');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-source-pool-'));
  await fs.mkdir(path.join(root, 'objects')); await fs.mkdir(path.join(root, 'keys'));
  const db = new DatabaseSync(path.join(root, 'pool.sqlite')); db.exec('CREATE TABLE pool_metadata (version INTEGER NOT NULL)'); db.close();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const data = Buffer.from('checked immutable source tile'), sha = createHash('sha256').update(data).digest('hex');
  const object = path.join(root, 'objects', `${sha}.blob`), key = path.join(root, 'keys', `${'1'.repeat(64)}.json`);
  await fs.writeFile(object, data); await fs.writeFile(key, JSON.stringify({version:1,sha256:sha,bytes:data.length}));
  const store = createStudySourceCache(root, { ttl: 1 });
  const candidates = async () => { const items = []; const usage = await store.scan(item => items.push(item), {expiry:true,now:Date.now()+1000}); return {items,usage}; };
  return { root, object, key, store, candidates, data };
}

test('shared source links survive restart and deletion only returns the last reference to the pool', async t => {
  const f = await fixture(t), first = path.join(f.root, 'study-a.tile'), second = path.join(f.root, 'study-b.tile');
  await fs.link(f.object, first); await fs.link(f.object, second);
  let result = await f.candidates();
  assert.equal(result.items.length, 0); assert.ok(result.usage.pinnedBytes >= f.data.length);
  const restarted = createStudySourceCache(f.root), entries = [];
  assert.ok((await restarted.scan(item => entries.push(item))).pinnedBytes >= f.data.length);
  await fs.unlink(first); result = await f.candidates(); assert.equal(result.items.length, 0);
  await fs.unlink(second); assert.deepEqual(await fs.readFile(f.object), f.data, 'last study removal does not remove cached bytes');
  result = await f.candidates(); assert.equal(result.usage.pinnedBytes, 0); assert.equal(result.items.length, 2);
  const item = result.items.find(item => item.file === f.object);
  assert.deepEqual(await f.store.evict(item), {bytes:f.data.length,files:1});
  await assert.rejects(fs.stat(f.object), {code:'ENOENT'});
});

test('a reference acquired after scanning wins over eviction and metadata remains pinned', async t => {
  const f = await fixture(t), { items } = await f.candidates();
  await fs.link(f.object, path.join(f.root, 'new-study.tile'));
  for (const item of items) assert.equal(await f.store.evict(item), null);
  assert.deepEqual(await fs.readFile(f.object), f.data);
});

test('Python acquisition transaction blocks eviction without blocking the server', async t => {
  const f = await fixture(t), { items } = await f.candidates();
  // The same BEGIN IMMEDIATE protocol is used by Python's sqlite3 connection.
  const acquisition = new DatabaseSync(path.join(f.root, 'pool.sqlite')); acquisition.exec('BEGIN IMMEDIATE');
  try { assert.equal(await f.store.evict(items.find(item => item.file === f.object)), null); }
  finally { acquisition.exec('COMMIT'); acquisition.close(); }
  assert.ok(await f.store.evict(items.find(item => item.file === f.object)));
});

test('source cache ignores unrelated files and refuses directory symlinks', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.root, 'objects', 'notes.txt'), 'keep');
  assert.equal(await f.store.evict({file:path.join(f.root, 'objects', 'notes.txt')}), null);
  await fs.rename(path.join(f.root, 'objects'), path.join(f.root, 'real-objects'));
  await fs.symlink(path.join(f.root, 'real-objects'), path.join(f.root, 'objects'));
  await assert.rejects(f.store.scan(() => {}), /Invalid study source cache directory/);
});
