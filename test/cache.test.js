const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { createCache } = require('../lib/cache');
const { PRIORITY } = require('../lib/queue');

test('provider readiness records actual fetch failures and clears only after a successful fetch', async t => {
  const dir = await setup(t); let fail = true;
  const cache = createCache({ fetchImpl: async () => fail ? new Response('offline', { status: 503 }) : pbf() });
  t.after(() => cache.close());
  const opts = { file: path.join(dir, 'tile.pbf'), provider: 'nsw', url: 'https://example.test/tile' };
  for (let i = 0; i < 3; i++) await assert.rejects(cache.get(opts));
  assert.equal(cache.stats.providers.nsw.consecutiveFailures, 3);
  assert.equal(cache.stats.providers.nsw.lastSuccessAt, null);
  fail = false; await cache.get(opts);
  assert.equal(cache.stats.providers.nsw.consecutiveFailures, 0);
  assert.ok(cache.stats.providers.nsw.lastSuccessAt);
});
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
const pbf = () => new Response(Buffer.from([26, 0]), { headers: { 'content-type': 'application/x-protobuf' } });
test('deduplicate one tile while isolating different providers at identical coordinates', async t => {
  const dir = await setup(t); let calls = 0;
  const cache = createCache({ fetchImpl: async () => { calls++; await new Promise(r => setTimeout(r, 5)); return pbf(); } });
  const a = { file: path.join(dir, 'qld/3/4/5.pbf'), url: 'https://example.test/qld' };
  const b = { file: path.join(dir, 'nsw/3/4/5.pbf'), url: 'https://example.test/nsw' };
  const results = await Promise.all([cache.get(a), cache.get(a), cache.get(b)]);
  assert.equal(calls, 2); assert.equal(results[0].path, results[1].path); assert.notEqual(results[0].path, results[2].path);
  assert.equal(cache.stats.peakDownloads, 2); assert.equal(cache.stats.activeDownloads, 0);
});
test('404 and 204 empty results are cached briefly, then retried', async t => {
  const dir = await setup(t);
  for (const status of [404, 204]) {
    let calls = 0;
    const cache = createCache({ emptyTTL: 1000, fetchImpl: async () => { calls++; return new Response(null, { status }); } });
    const opts = { file: path.join(dir, status + '.pbf'), url: 'https://example.test/empty' };
    assert.equal((await cache.get(opts)).empty, true); await cache.get(opts); assert.equal(calls, 1);
    await fs.utimes(opts.file, new Date(0), new Date(0));
    await cache.get(opts); assert.equal(calls, 2);
  }
});
test('temporary upstream failures never poison the cache', async t => {
  const dir = await setup(t); let calls = 0;
  const cache = createCache({ fetchImpl: async () => ++calls === 1 ? new Response('down', { status: 503 }) : pbf() });
  const opts = { file: path.join(dir, 'tile.pbf'), url: 'https://example.test/tile' };
  await assert.rejects(cache.get(opts), /503/);
  await assert.rejects(fs.stat(opts.file), { code: 'ENOENT' });
  assert.equal((await cache.get(opts)).empty, false); assert.equal(calls, 2);
});
test('personal proxy missing routes fail without caching while explicit empty responses stay cacheable', async t => {
  const dir = await setup(t); let status = 404, calls = 0;
  const cache = createCache({fetchImpl:async()=>{calls++;return new Response(null,{status});}});
  t.after(()=>cache.close());
  const opts = {file:path.join(dir,'personal.png'),url:'http://fixture/personal',kind:'image',emptyStatuses:[204]};
  await assert.rejects(cache.get(opts), /Upstream HTTP 404/);
  await assert.rejects(fs.stat(opts.file), {code:'ENOENT'});
  status = 204;
  assert.equal((await cache.get(opts)).empty,true);
  assert.equal((await cache.get(opts)).empty,true);
  assert.equal(calls,2);
});
test('image normalization runs once before caching and can publish a transparent empty result', async t => {
  const dir = await setup(t); let calls = 0, transforms = 0;
  const png = Buffer.from('89504e470d0a1a0a','hex');
  const cache = createCache({fetchImpl:async()=>{calls++;return new Response(png);}});
  t.after(()=>cache.close());
  const opts = {file:path.join(dir,'personal.png'),url:'http://fixture/personal',kind:'image',transform:bytes=>{transforms++;assert.deepEqual(bytes,png);return Buffer.alloc(0);}};
  assert.equal((await cache.get(opts)).empty,true);
  assert.equal((await cache.get(opts)).empty,true);
  assert.equal(calls,1);assert.equal(transforms,1);assert.equal((await fs.stat(opts.file)).size,0);
});
test('reject error documents and decompress raw gzip without caching partial responses', async t => {
  const dir = await setup(t);
  const opts = { file: path.join(dir, 'tile.pbf'), url: 'https://example.test/tile' };
  const bad = createCache({ fetchImpl: async () => new Response('{"error":"not a tile"}', { headers: { 'content-type': 'application/json' } }) });
  await assert.rejects(bad.get(opts), /error document/);
  const good = createCache({ fetchImpl: async () => new Response(gzipSync(Buffer.from([26, 0]))) });
  await good.get(opts); assert.deepEqual(await fs.readFile(opts.file), Buffer.from([26, 0]));
  assert.deepEqual((await fs.readdir(dir)).sort(), ['tile.pbf']);
});
test('timeout aborts a hung request and permits a later retry', async t => {
  const dir = await setup(t); let calls = 0;
  const cache = createCache({ timeoutMs: 10, fetchImpl: (_url, { signal }) => {
    if (++calls > 1) return Promise.resolve(pbf());
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error(), { name: 'AbortError' }))));
  } });
  const opts = { file: path.join(dir, 'tile.pbf'), url: 'https://example.test/tile' };
  await assert.rejects(cache.get(opts), { status: 504 });
  assert.equal(cache.stats.activeDownloads, 0);
  await cache.get(opts); assert.equal(calls, 2);
});
test('expired positive files refresh on access even before cleanup', async t => {
  const dir = await setup(t); let calls = 0;
  const cache = createCache({ fetchImpl: async () => { calls++; return pbf(); } });
  const opts = { file: path.join(dir, 'tile.pbf'), url: 'https://example.test/tile', ttl: 1000 };
  await cache.get(opts); await fs.utimes(opts.file, new Date(0), new Date(0)); await cache.get(opts);
  assert.equal(calls, 2);
});
test('upstream downloads are bounded and reserve capacity for foreground requests', async t => {
  const dir = await setup(t), seen = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const cache = createCache({ concurrency: 4, fetchImpl: async url => { seen.push(url); await gate; return pbf(); } });
  t.after(() => { release(); cache.close(); });
  const background = Array.from({ length: 5 }, (_, i) => cache.get({ file: path.join(dir, `${i}.pbf`), url: `https://example.test/${i}`, priority: PRIORITY.NEIGHBOUR }));
  for (let i = 0; i < 100 && seen.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(seen.length, 2, 'prefetch uses only half the download capacity');
  const foreground = cache.get({ file: path.join(dir, 'requested.pbf'), url: 'https://example.test/requested' });
  for (let i = 0; i < 100 && !seen.includes('https://example.test/requested'); i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.ok(seen.includes('https://example.test/requested'), 'foreground starts without waiting for prefetch downloads');
  assert.equal(cache.stats.activeDownloads, 3);
  release(); await Promise.all([...background, foreground]);
  assert.ok(cache.stats.peakDownloads <= 4);
});

test('interactive metadata takes the next free download slot and promotes an existing queued request',async t=>{
  const dir=await setup(t),seen=[],release=new Map();
  const cache=createCache({concurrency:1,fetchImpl:async url=>{seen.push(url);await new Promise(resolve=>release.set(url,resolve));return pbf();}});
  t.after(()=>{for(const resolve of release.values())resolve();cache.close();});
  const opts=name=>({file:path.join(dir,name+'.pbf'),url:'https://example.test/'+name});
  const active=cache.get(opts('active'));
  const until=async predicate=>{for(let i=0;i<100&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,2));assert.ok(predicate());};
  await until(()=>seen.length===1);
  const ordinary=cache.get(opts('ordinary')),metadata=cache.get(opts('metadata'));
  await until(()=>cache.stats.downloads.queued===2);
  const promoted=cache.get({...opts('metadata'),interactive:true});
  release.get(opts('active').url)();await active;await until(()=>seen.length===2);
  assert.equal(seen[1],opts('metadata').url,'a queued metadata lookup precedes ordinary viewport tiles');
  assert.equal(cache.stats.peakDownloads,1,'priority does not create extra workers');
  release.get(opts('metadata').url)();await Promise.all([metadata,promoted]);await until(()=>seen.length===3);
  release.get(opts('ordinary').url)();await ordinary;
  assert.equal(seen.filter(url=>url===opts('metadata').url).length,1,'promotion retains request deduplication');
});
