const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHeatmapTiles, combineHeatmapPngs } = require('../lib/heatmap-tiles');
const { heatmapSources } = require('../lib/heatmap-sources');
const { createCache } = require('../lib/cache');
const { createCacheFiles } = require('../lib/cache-files');
const { atomicWrite } = require('../lib/utils');
const entries = ['anna', 'ben'].map(id => ({ id, name: id, tileSize: id === 'anna' ? 256 : 512, ttlHours: 1,
  urlTemplate: `http://${id}-private/{activity}/{color}/{z}/{x}/{y}.png?token=secret` }));
async function fixture(t, cache, combine) {
  const resourceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-combined-heatmap-')), files = createCacheFiles();
  const config = { resourceDir, emptyTTL: 1800000 }, tiles = createHeatmapTiles(config, cache, files, combine), scope = files.scope();
  t.after(async () => { tiles.close(); scope.close(); await fs.rm(resourceDir, { recursive: true, force: true }); });
  const sources = heatmapSources(JSON.stringify(entries)), source = sources.find(s => s.id === 'combined');
  return { config, sources, source, files, tiles, read: (tile = { z: 15, x: 30282, y: 19068 }, selected = source) => tiles.readTile(selected, 'all', 'purple', tile, scope.hold) };
}

test('combined orchestration deduplicates builds, keeps child caches distinct and respects their remaining freshness', async t => {
  const jobs = [], written = new Set(); let builds = 0;
  const cache = { async get(job) {
    jobs.push(job);
    if (!written.has(job.file)) {
      written.add(job.file); await atomicWrite(job.file, job.provider);
      const old = new Date(Date.now() - (job.provider === 'strava:ben' ? 59 * 60000 : 5 * 60000)); await fs.utimes(job.file, old, old);
    }
    return { path: job.file, empty: false };
  } };
  const f = await fixture(t, cache, async inputs => { builds++; let data = ''; for await (const bytes of inputs) data += bytes; return Buffer.from(data); });
  const [a, b] = await Promise.all([f.read(), f.read()]);
  assert.deepEqual(a, b); assert.equal(builds, 1); assert.equal(jobs.length, 3);
  assert.ok(a.maxAgeMs > 50000 && a.maxAgeMs <= 60000, 'a 59 minute old personal tile cannot be recached for another hour');
  const hit = await f.read(); assert.equal(hit.path, a.path); assert.equal(jobs.length, 3); assert.equal(builds, 1);
  assert.equal(new Set(jobs.map(job => job.file)).size, 3); assert.ok(jobs.every(job => job.file !== a.path));
  assert.equal(jobs.find(job => job.provider === 'strava:anna').logTag, undefined);
  assert.equal(jobs.find(job => job.provider === 'strava:anna').transform, require('../lib/heatmap-sources').normalizePersonalHeatmap);
  const changed = heatmapSources(JSON.stringify([entries[0], { ...entries[1], revision: 'new' }])).find(s => s.id === 'combined');
  assert.notEqual((await f.read(undefined, changed)).path, a.path, 'a child revision changes the combined cache identity');
});

test('one unavailable component fails the combined tile without caching partial output, and retry retains valid child files', async t => {
  const written = new Set(); let fail = true, builds = 0;
  const cache = { async get(job) {
    if (job.provider === 'strava:ben' && fail) throw new Error('http://ben-private/token=secret failed');
    if (!written.has(job.file)) { written.add(job.file); await atomicWrite(job.file, job.provider); }
    return { path: job.file };
  } };
  const f = await fixture(t, cache, async inputs => { builds++; for await (const _ of inputs) {} return Buffer.from('complete'); });
  await assert.rejects(f.read(), error => /ben/.test(error.message) && !/secret|private/.test(error.message));
  assert.equal(builds, 0); assert.equal(written.size, 1);
  fail = false; const result = await f.read(); assert.equal(builds, 1); assert.equal(written.size, 3);
  assert.equal(await fs.readFile(result.path, 'utf8'), 'complete');
});

test('empty composite freshness never exceeds the remaining child empty lifetime', async t => {
  const cache = { async get(job) {
    await atomicWrite(job.file, Buffer.alloc(0));
    const old = new Date(Date.now() - 29 * 60000); await fs.utimes(job.file, old, old);
    return { path: job.file, empty: true };
  } };
  let count = 0;
  const f = await fixture(t, cache, async inputs => { for await (const _ of inputs) count++; return Buffer.alloc(0); });
  const result = await f.read(); assert.equal(result.empty, true); assert.equal(count, 0);
  assert.ok(result.maxAgeMs > 50000 && result.maxAgeMs <= 60000);
  assert.ok((await f.read()).maxAgeMs <= result.maxAgeMs);
});

test('concurrent readers wait until the combined content and its remaining lifetime are published together', async t => {
  let release, started; const gate = new Promise(resolve => { release=resolve; }), writing = new Promise(resolve => { started=resolve; });
  const original = fs.utimes;
  fs.utimes = async (file, ...args) => { if (file.endsWith('.tmp')) { assert.ok(f.files.busy(file),'backdated staging files stay protected from old-temp cleanup'); started(); await gate; } return original(file,...args); };
  t.after(() => { fs.utimes=original; release(); });
  const cache = { async get(job) { await atomicWrite(job.file, 'child'); const old = new Date(Date.now()-59*60000); await original(job.file,old,old); return {path:job.file}; } };
  const f = await fixture(t,cache,async inputs => { for await(const _ of inputs) {} return Buffer.from('complete'); });
  const first=f.read(); await writing; let settled=false; const second=f.read().then(result=>{settled=true;return result;});
  await new Promise(resolve=>setImmediate(resolve)); assert.equal(settled,false,'an unfinished publication cannot be mistaken for a fully fresh hit');
  release(); const [a,b]=await Promise.all([first,second]); assert.deepEqual(a,b); assert.ok(a.maxAgeMs<=60000);
});

test('a failed timestamp publication leaves no cacheable combined result', async t => {
  const original=fs.utimes; let fail=true, builds=0;
  fs.utimes=async(file,...args)=>{if(fail&&file.endsWith('.tmp'))throw new Error('timestamp write failed');return original(file,...args);};
  t.after(()=>{fs.utimes=original;});
  const cache={async get(job){await atomicWrite(job.file,'child');return {path:job.file};}};
  const f=await fixture(t,cache,async inputs=>{for await(const _ of inputs){}builds++;return Buffer.from('complete');});
  await assert.rejects(f.read(),/timestamp write failed/); fail=false; await f.read(); assert.equal(builds,2,'retry rebuilds rather than returning a failed publication');
});

test('combined work cannot deadlock a one-slot downloader queue', async t => {
  let fetches = 0;
  const cache = createCache({ concurrency: 1, fetchImpl: async () => { fetches++; return new Response(null, { status: 204 }); } });
  t.after(() => cache.close());
  const f = await fixture(t, cache, async inputs => { for await (const _ of inputs) {} return Buffer.alloc(0); });
  const results = await Promise.all(Array.from({ length: 4 }, (_,i) => f.read({ z: 15, x: 30282+i, y: 19068 })));
  assert.ok(results.every(result => result.empty)); assert.equal(fetches, 12); assert.equal(cache.stats.peakDownloads, 1);
});

test('native combination reinforces overlapping alpha, scales256px by nearest neighbour, and normalizes personal empty sentinels first', async t => {
  let createCanvas, loadImage; try { ({ createCanvas, loadImage } = require('canvas')); } catch { t.skip('Native canvas is unavailable'); return; }
  const png = (size, pixels) => { const c = createCanvas(size, size), ctx = c.getContext('2d'), image = ctx.createImageData(size,size);
    for (const [x,y,rgba] of pixels) image.data.set(rgba, (y*size+x)*4); ctx.putImageData(image,0,0); return c.toBuffer('image/png'); };
  const global = png(512, [[10,10,[255,0,0,100]],[20,20,[255,0,0,220]]]);
  const anna = png(256, [[5,5,[0,255,0,156]],[15,15,[0,255,0,120]]]);
  const ben = png(512, [[10,10,[0,0,255,200]],[20,20,[0,0,255,100]],[40,40,[0,0,255,180]]]);
  const bytes = await combineHeatmapPngs([global, anna, ben]), c = createCanvas(512,512), ctx = c.getContext('2d'); ctx.drawImage(await loadImage(bytes),0,0);
  const pixel = (x,y) => [...ctx.getImageData(x,y,1,1).data];
  const accumulated = (...alphas) => Math.round(255*(1-alphas.reduce((remaining, alpha) => remaining*(1-alpha/255),1)));
  assert.equal(pixel(10,10)[3],accumulated(100,156,200)); assert.equal(pixel(20,20)[3],accumulated(220,100));
  const expectedRgb = [100,156,200].map(alpha => Math.round(255*alpha/(100+156+200)));
  pixel(10,10).slice(0,3).forEach((channel,i) => assert.ok(Math.abs(channel-expectedRgb[i])<=1,'overlap uses alpha-weighted colour'));
  assert.deepEqual(pixel(11,11),[0,255,0,156]); assert.deepEqual(pixel(30,30),[0,255,0,120]);
  assert.deepEqual(pixel(40,40),[0,0,255,180]); assert.equal(pixel(100,100)[3],0);
  assert.deepEqual(await combineHeatmapPngs([ben, anna, global]),bytes,'source order cannot change density or colour');
  const repeated = png(512,[[0,0,[120,60,180,156]],[1,0,[255,0,0,255]]]);
  ctx.clearRect(0,0,512,512); ctx.drawImage(await loadImage(await combineHeatmapPngs([repeated,repeated])),0,0);
  assert.equal(pixel(0,0)[3],217,'two156alpha traces reinforce to217'); assert.equal(pixel(1,0)[3],255,'reinforcement stays bounded');
  const black = createCanvas(256,256), blackCtx = black.getContext('2d'); blackCtx.fillStyle='black'; blackCtx.fillRect(0,0,256,256);
  const cache = createCache({ concurrency: 1, fetchImpl: async url => new Response(url.includes('anna-private') ? black.toBuffer('image/png') : url.includes('ben-private') ? ben : global, { headers: { 'Content-Type':'image/png' } }) });
  t.after(() => cache.close()); const f = await fixture(t, cache);
  const result = await f.read(); ctx.clearRect(0,0,512,512); ctx.drawImage(await loadImage(await fs.readFile(result.path)),0,0);
  assert.equal(pixel(100,100)[3],0,'opaque black missing personal tiles do not flood the union'); assert.equal(pixel(40,40)[3],180);
  assert.equal((await combineHeatmapPngs([png(512,[])])).length,0);
  await assert.rejects(combineHeatmapPngs([png(2,[])]),/dimensions/);
});
