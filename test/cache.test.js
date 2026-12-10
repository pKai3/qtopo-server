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
test('optional provider cooldown preserves cached tiles, isolates providers and admits one recovery probe', async t => {
  const dir = await setup(t), seen = [];
  let clock = Date.now(), mode = 'ok', releaseProbe;
  const cache = createCache({ now: () => clock, fetchImpl: async url => {
    seen.push(url);
    if (url.includes('/world/')) return pbf();
    if (mode === 'probe') await new Promise(resolve => { releaseProbe = resolve; });
    return mode === 'offline' ? new Response('offline', { status: 503 }) : pbf();
  } });
  t.after(() => { releaseProbe?.(); cache.close(); });
  const opts = (id, provider = 'regional') => ({ file: path.join(dir, provider, id), url: `https://example.test/${provider}/${id}`,
    provider, optional: provider === 'regional', failureCooldownMs: provider === 'regional' ? 60_000 : 0 });
  await cache.get(opts('retained'));
  mode = 'offline';
  for (let i = 0; i < 3; i++) await assert.rejects(cache.get(opts('failed-' + i)), /503/);
  const state = cache.stats.providers.regional;
  assert.equal(state.optional, true);
  assert.equal(state.retryAt, new Date(clock + 60_000).toISOString());
  assert.equal(state.consecutiveFailures, 3);
  assert.equal((await cache.get(opts('retained'))).empty, false, 'cached imagery remains usable during an outage');
  assert.equal(cache.stats.providers.regional.consecutiveFailures, 3, 'a cache hit is not proof of upstream recovery');
  await Promise.all(Array.from({ length: 40 }, (_, i) => assert.rejects(cache.get(opts('paused-' + i)), /retry paused/)));
  assert.equal(seen.length, 4, 'different viewport tiles share the provider cooldown');
  assert.equal(cache.stats.errors, 3, 'skipped downloads do not count as new upstream failures');
  assert.equal((await cache.get(opts('independent', 'world'))).empty, false);
  clock += 59_999;
  await assert.rejects(cache.get(opts('too-early')), /retry paused/);
  clock++;
  mode = 'probe';
  const probe = cache.get(opts('recovery'));
  await waitUntil(() => !!releaseProbe);
  assert.equal(cache.stats.providers.regional.retrying, true);
  await Promise.all(Array.from({ length: 20 }, (_, i) => assert.rejects(cache.get(opts('while-probing-' + i)), /retry paused/)));
  assert.equal(seen.length, 6, 'only one recovery request reaches the provider');
  releaseProbe(); await probe;
  assert.equal(cache.stats.providers.regional.consecutiveFailures, 0);
  assert.equal(cache.stats.providers.regional.retryAt, undefined);
  mode = 'ok'; await cache.get(opts('resumed'));
  assert.equal(seen.length, 7);
  assert.equal(await fs.stat(opts('failed-0').file).catch(() => null), null, 'outages never become cached missing coverage');
});
test('queued work and late successful responses cannot reopen an optional provider cooldown', async t => {
  const dir = await setup(t), requests = [], release = new Map();
  let clock = Date.now();
  const cache = createCache({ concurrency: 4, now: () => clock, fetchImpl: async url => {
    requests.push(url); return new Promise(resolve => release.set(url, resolve));
  } });
  t.after(() => { for (const resolve of release.values()) resolve(pbf()); cache.close(); });
  const opts = id => ({ file: path.join(dir, String(id)), url: `https://example.test/${id}`, provider: 'regional', optional: true, failureCooldownMs: 60_000 });
  const pending = Array.from({ length: 4 }, (_, i) => cache.get(opts(i)).then(() => 'ok', () => 'failed'));
  await waitUntil(() => requests.length === 4);
  for (let i = 0; i < 3; i++) { release.get(opts(i).url)(new Response('offline', { status: 503 })); await pending[i]; }
  release.get(opts(3).url)(pbf()); await pending[3];
  await assert.rejects(cache.get(opts(4)), /retry paused/, 'an older successful request cannot undo the cooldown');
  clock += 60_000;
  const retry = cache.get(opts(4)).catch(error => error);
  await waitUntil(() => requests.length === 5);
  release.get(opts(4).url)(new Response('offline', { status: 503 }));
  assert.match((await retry).message, /503/);
  assert.equal(cache.stats.providers.regional.retryAt, new Date(clock + 60_000).toISOString(), 'a failed probe starts another cooldown');

  const serial = createCache({ concurrency: 1, fetchImpl: async () => new Response('offline', { status: 503 }) });
  t.after(() => serial.close());
  const results = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => serial.get(opts('queued-' + i))));
  assert.ok(results.every(result => result.status === 'rejected'));
  assert.equal(serial.stats.errors, 3, 'queued requests recheck the cooldown before contacting upstream');
});
test('HTTP 200 WMS errors trigger cooldown but genuine missing tiles do not', async t => {
  const dir = await setup(t); let calls = 0, status = 404;
  const cache = createCache({ fetchImpl: async () => {
    calls++; return status === 200 ? new Response('<ServiceException>License limit</ServiceException>') : new Response(null, { status });
  } });
  t.after(() => cache.close());
  const opts = id => ({ file: path.join(dir, String(id)), url: `https://example.test/${id}`, kind: 'image', provider: 'regional', optional: true, failureCooldownMs: 60_000 });
  for (let i = 0; i < 4; i++) assert.equal((await cache.get(opts(i))).empty, true);
  status = 204; assert.equal((await cache.get(opts(4))).empty, true);
  assert.equal(cache.stats.providers.regional.consecutiveFailures, 0);
  status = 200;
  for (let i = 5; i < 8; i++) await assert.rejects(cache.get(opts(i)), /PNG or JPEG/);
  await assert.rejects(cache.get(opts(8)), /retry paused/);
  assert.equal(calls, 8);
  assert.equal(await fs.stat(opts(5).file).catch(() => null), null);
});
async function waitUntil(predicate) {
  for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.ok(predicate());
}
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
