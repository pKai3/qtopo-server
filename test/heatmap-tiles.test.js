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
async function fixture(t, cache, combine, colorize) {
  const resourceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-combined-heatmap-')), files = createCacheFiles();
  const config = { resourceDir, emptyTTL: 1800000 }, tiles = createHeatmapTiles(config, cache, files, combine, colorize), scope = files.scope();
  t.after(async () => { tiles.close(); scope.close(); await fs.rm(resourceDir, { recursive: true, force: true }); });
  const sources = heatmapSources(JSON.stringify(entries)), source = sources.find(s => s.id === 'combined');
  return { config, sources, source, files, tiles, read: (tile = { z: 15, x: 30282, y: 19068 }, selected = source, color = 'purple') => tiles.readTile(selected, 'all', color, tile, scope.hold) };
}

test('v20 caches raw evidence independently of palette, deduplicates conversion and retains source expiry', async t => {
  const jobs = [], rawFiles = new Set(); let downloads = 0, conversions = 0;
  const cache = { async get(job) {
    jobs.push(job);
    if (!rawFiles.has(job.file)) {
      downloads++; rawFiles.add(job.file); await atomicWrite(job.file, 'native grayscale');
      const old = new Date(Date.now() - (168 * 60 - 1) * 60000); await fs.utimes(job.file, old, old);
    }
    return { path: job.file, empty: false };
  } };
  const f = await fixture(t, cache, undefined, async (bytes, color) => { conversions++; assert.equal(bytes.toString(), 'native grayscale'); return Buffer.from(color); });
  const source = f.sources.find(source => source.id === 'global-v20');
  const [a, b] = await Promise.all([f.read(undefined, source), f.read(undefined, source)]);
  assert.deepEqual(a, b); assert.equal(conversions, 1);
  const hot = await f.read(undefined, source, 'hot');
  assert.equal(downloads, 1); assert.equal(conversions, 2); assert.notEqual(hot.path, a.path);
  assert.ok(a.maxAgeMs > 50000 && a.maxAgeMs <= 60000);
  assert.ok(jobs.every(job => job.url.endsWith('/all/grayscale/15/30282/19068.png?v=20')));
  assert.ok(jobs.every(job => job.transform === require('../lib/heatmap-grayscale').validateGrayscaleHeatmap));
  assert.equal(new Set(jobs.map(job => job.file)).size, 1);
  assert.ok(jobs.every(job => job.file !== a.path && job.file !== hot.path));
  assert.equal(await fs.readFile(jobs[0].file, 'utf8'), 'native grayscale');
  assert.equal(await fs.readFile(hot.path, 'utf8'), 'hot');
  await f.read(undefined, source); assert.equal(conversions, 2);
  const changed = await f.read(undefined, { ...source, revision: 'new-recipe' });
  assert.notEqual(changed.path, a.path); assert.equal(downloads, 1); assert.equal(conversions, 3);
});

test('v20 blank and failed conversions never turn into cached opaque backgrounds or reset empty freshness', async t => {
  let convert = 0, empty = true, fail = false;
  const cache = { async get(job) {
    await atomicWrite(job.file, empty ? Buffer.alloc(0) : 'gray');
    const old = new Date(Date.now() - 29 * 60000); await fs.utimes(job.file, old, old);
    return { path: job.file, empty };
  } };
  const f = await fixture(t, cache, undefined, async () => { convert++; if (fail) throw new Error('Invalid grayscale'); return Buffer.alloc(0); });
  const source = f.sources.find(source => source.id === 'global-v20');
  const blank = await f.read(undefined, source);
  assert.equal(blank.empty, true); assert.equal(convert, 0); assert.ok(blank.maxAgeMs <= 60000);
  empty = false; fail = true;
  await assert.rejects(f.read(undefined, source, 'gray'), /Invalid grayscale/);
  fail = false;
  const black = await f.read(undefined, source, 'gray');
  assert.equal(convert, 2, 'retry converts again after failure'); assert.equal(black.empty, true);
});

test('invalid v20 downloads are rejected before raw publication so retry can fetch corrected evidence', async t => {
  let createCanvas; try { ({createCanvas} = require('canvas')); } catch { t.skip('Native canvas is unavailable'); return; }
  const canvas = createCanvas(512,512), ctx = canvas.getContext('2d');
  ctx.fillStyle='black';ctx.fillRect(0,0,512,512);ctx.fillStyle='#808080';ctx.fillRect(0,0,1,1);
  const valid=canvas.toBuffer('image/png');ctx.fillStyle='red';ctx.fillRect(0,0,1,1);const colored=canvas.toBuffer('image/png');
  let payload, downloads=0;
  const cache=createCache({fetchImpl:async()=>{downloads++;return new Response(payload,{headers:{'Content-Type':'image/png'}});}});
  t.after(()=>cache.close());const jobs=[];
  const f=await fixture(t,{get(job){jobs.push(job);return cache.get(job);}});
  const source=f.sources.find(source=>source.id==='global-v20');
  for(const [i,invalid] of [valid.subarray(0,40),colored].entries()) {
    const tile={z:15,x:30282+i,y:19068};payload=invalid;
    await assert.rejects(f.read(tile,source),/could not load/);
    const raw=jobs.at(-1).file;await assert.rejects(fs.stat(raw),{code:'ENOENT'});
    payload=valid;const result=await f.read(tile,source);
    assert.equal(result.empty,false);assert.deepEqual(await fs.readFile(raw),valid,'valid original bytes are retained without conversion');
  }
  assert.equal(downloads,4,'invalid input is downloaded again on retry, not retained for a week');
});

test('v20 global empty HTTP tiles use the bounded empty lifetime without decoding or repeated downloads', async t => {
  let downloads=0, status=404;
  const cache=createCache({fetchImpl:async()=>{downloads++;return new Response(null,{status});}});
  t.after(()=>cache.close());
  const f=await fixture(t,cache,undefined,async()=>{throw new Error('Empty responses must not decode');});
  const source=f.sources.find(source=>source.id==='global-v20');
  for(const [i,emptyStatus] of [404,204].entries()) {
    status=emptyStatus;const tile={z:15,x:30281,y:19070+i};
    const result=await f.read(tile,source);assert.equal(result.empty,true);
    assert.ok(result.maxAgeMs>29*60000&&result.maxAgeMs<=30*60000);
    assert.equal((await f.read(tile,source)).empty,true);
  }
  assert.equal(downloads,2);
});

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
