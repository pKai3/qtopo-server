const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createCacheFiles } = require('../lib/cache-files');
const { createCacheStorage } = require('../lib/cache-storage');

async function setup(t, options = {}, diskOptions = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-storage-'));
  const config = { vectorDir: path.join(root, 'vector'), rasterDir: path.join(root, 'raster'), resourceDir: path.join(root, 'resources'),
    vectorTTL: 0, rasterTTL: 0, resourceTTL: 0, emptyTTL: 1000, cleanupInterval: 0,
    cacheMaxBytes: 100, cacheMinFreeBytes: 0, ...options };
  for (const dir of [config.vectorDir, config.rasterDir, config.resourceDir]) await fs.mkdir(path.join(dir, 'v2'), { recursive: true });
  const files = createCacheFiles({ isPinned: options.isPinned });
  const storage = createCacheStorage(config, undefined, { files, autoStart: false, statfs: async () => ({ bavail: 10000, bsize: 1 }), ...diskOptions });
  t.after(async () => { await storage.close(); await fs.rm(root, { recursive: true, force: true }); });
  const put = async (name, size, age = 10000, directory = config.rasterDir) => {
    const file = path.join(directory, 'v2', name); await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, Buffer.alloc(size));
    await fs.utimes(file, new Date(Date.now() - age), new Date(Date.now() - age)); return file;
  };
  return { root, config, files, storage, put };
}
const exists = file => fs.access(file).then(() => true, () => false);

test('maximum cache size evicts oldest files down to a recovery margin', async t => {
  const s = await setup(t);
  const old = await s.put('old.png', 60, 20000), fresh = await s.put('fresh.png', 60, 1000);
  const status = await s.storage.check();
  assert.equal(await exists(old), false); assert.equal(await exists(fresh), true);
  assert.equal(status.cacheBytes, 60); assert.equal(status.removed, 1); assert.equal(status.blocked, false);
});

test('study pins may exceed the ordinary budget and release returns tiles to normal eviction', async t => {
  const pins = new Set();
  const s = await setup(t, { isPinned: file => pins.has(file), rasterTTL: 1000, cleanupInterval: 1 });
  const study = await s.put('study.png', 200, 30000), ordinary = await s.put('ordinary.png', 40, 500);
  pins.add(study);
  const pinned = await s.storage.check();
  assert.equal(pinned.cacheBytes, 240); assert.equal(pinned.pinnedBytes, 200); assert.equal(pinned.evictableBytes, 40);
  assert.equal(pinned.blocked, false); assert.equal(await exists(study), true); assert.equal(await exists(ordinary), true);
  assert.equal(await s.files.evict(study, () => { throw new Error('Pinned study must not be removed'); }), false);
  pins.delete(study);
  assert.equal(await exists(study), true, 'releasing a pin does not delete a tile');
  const released = await s.storage.check();
  assert.equal(released.pinnedBytes, 0); assert.equal(await exists(study), false); assert.equal(await exists(ordinary), true);
});

test('pinned studies do not bypass the physical free-disk floor', async t => {
  const pins = new Set();
  const s = await setup(t, { isPinned: file => pins.has(file), cacheMinFreeBytes: 100 },
    { statfs: async () => ({ bavail: 50, bsize: 1 }) });
  const tile = await s.put('study.png', 200); pins.add(tile);
  const status = await s.storage.check();
  assert.equal(status.pinnedBytes, 200); assert.equal(status.blocked, true); assert.equal(await exists(tile), true);
});

test('source hillshade JPEGs count toward the shared budget and active readers stay protected', async t => {
  const s = await setup(t);
  const source = await s.put('light-hillshade/source/12/100/200.jpg', 120, 30000, s.config.resourceDir);
  const release = await s.files.hold(source);
  const held = await s.storage.check();
  assert.equal(held.cacheBytes, 120); assert.equal(held.blocked, true); assert.equal(await exists(source), true);
  release();
  const reclaimed = await s.storage.check();
  assert.equal(reclaimed.cacheBytes, 0); assert.equal(reclaimed.reclaimedBytes, 120);
  assert.equal(reclaimed.blocked, false); assert.equal(await exists(source), false);
});

test('generated Copernicus metadata expires without touching unrelated JSON files', async t => {
  const s = await setup(t, { cacheMaxBytes: 0, resourceTTL: 1000, cleanupInterval: 1 });
  const generated = await Promise.all(['layers', 'acquisition'].map(name =>
    s.put(`satellite/copernicus/abcdef0123456789/${name}.json`, 30, 10000, s.config.resourceDir)));
  const unrelated = await s.put('notes/acquisition.json', 500, 10000, s.config.resourceDir);
  const outside = path.join(s.root, 'acquisition.json'); await fs.writeFile(outside, '{}');
  const state = await s.storage.check();
  assert.equal(state.removed, 2); assert.equal(state.reclaimedBytes, 60); assert.equal(state.cacheBytes, 0);
  for (const file of generated) assert.equal(await exists(file), false);
  assert.equal(await exists(unrelated), true); assert.equal(await exists(outside), true);
});

test('bounded terrain admission can reclaim headroom before its download starts', async t => {
  const s=await setup(t);
  const old=await s.put('old.pbf',40,30000,s.config.vectorDir),fresh=await s.put('fresh.png',40,1000);
  const state=await s.storage.check({headroomBytes:30});
  assert.equal(await exists(old),false);assert.equal(await exists(fresh),true);
  assert.equal(state.cacheBytes,40);assert.equal(state.blocked,false);
});

test('minimum free space triggers cleanup independently of the cache-size limit', async t => {
  let s, initial = 0;
  s = await setup(t, { cacheMaxBytes: 0, cacheMinFreeBytes: 80 }, { statfs: async () => {
    let used = 0;
    for (const name of ['old.png', 'new.png', 'newest.png']) used += (await fs.stat(path.join(s.config.rasterDir, 'v2', name)).catch(() => ({ size: 0 }))).size;
    return { bavail: 20 + initial - used, bsize: 1 };
  } });
  const old = await s.put('old.png', 60, 30000), next = await s.put('new.png', 60, 20000), newest = await s.put('newest.png', 60, 1000); initial = 180;
  const status = await s.storage.check();
  assert.equal(await exists(old), false); assert.equal(await exists(next), false); assert.equal(await exists(newest), true);
  assert.ok(status.freeBytes >= 88); assert.equal(status.blocked, false);
});

test('shared readers and PNG sidecars remain protected during eviction', async t => {
  const s = await setup(t);
  const old = await s.put('old.png', 60, 30000), newest = await s.put('new.png', 60, 1000);
  await fs.writeFile(old + '.empty', '1');
  const releaseA = await s.files.hold(old), releaseB = await s.files.hold(old);
  const status = await s.storage.check();
  assert.equal(await exists(old), true); assert.equal(await exists(old + '.empty'), true); assert.equal(await exists(newest), false);
  releaseA();
  assert.equal(await s.files.evict(old, () => assert.fail('second reader still needs the tile')), false);
  releaseB();
  await s.put('extra.png', 80, 500);
  await s.storage.check();
  assert.equal(await exists(old), false); assert.equal(await exists(old + '.empty'), false);
  assert.equal(status.cacheBytes, 61);
});

test('cleanup satisfies both cache size and free disk thresholds before stopping', async t => {
  let s;
  s = await setup(t, { cacheMaxBytes: 120, cacheMinFreeBytes: 80 }, { statfs: async () => {
    let used = 0;
    for (const name of ['old.png', 'middle.png', 'new.png']) used += (await fs.stat(path.join(s.config.rasterDir, 'v2', name)).catch(() => ({ size: 0 }))).size;
    return { bavail: 200 - used, bsize: 1 };
  } });
  await s.put('old.png', 60, 30000); await s.put('middle.png', 60, 20000); const newest = await s.put('new.png', 60, 1000);
  const status = await s.storage.check();
  assert.equal(status.removed, 2); assert.equal(status.cacheBytes, 60); assert.equal(status.freeBytes, 140);
  assert.equal(await exists(newest), true); assert.equal(status.blocked, false);
});

test('a file refreshed after scanning is not deleted using its old age', async t => {
  const s = await setup(t), file = await s.put('old.png', 120, 30000);
  const evict = s.files.evict;
  s.files.evict = async (target, remove) => {
    const replacement = target + '.replacement';
    await fs.writeFile(replacement, Buffer.alloc(120)); await fs.rename(replacement, target);
    return evict(target, remove);
  };
  const status = await s.storage.check();
  assert.equal(await exists(file), true); assert.equal(status.removed, 0); assert.equal(status.blocked, true);
});

test('a symlink at a configured cache root cannot cause deletion outside that root', async t => {
  const s = await setup(t), external = path.join(s.root, 'private');
  await fs.mkdir(external); await fs.writeFile(path.join(external, 'keep.png'), Buffer.alloc(1000));
  await fs.rmdir(path.join(s.config.rasterDir, 'v2'));
  await fs.symlink(external, path.join(s.config.rasterDir, 'v2'));
  assert.equal((await s.storage.check()).readFailed, true);
  assert.equal(await exists(path.join(external, 'keep.png')), true);
});

test('a request arriving during deletion waits and observes a normal cache miss', async t => {
  const s = await setup(t), file = await s.put('tile.png', 60);
  let releaseDeletion;
  const gate = new Promise(resolve => { releaseDeletion = resolve; });
  const deletion = s.files.evict(file, async () => { await gate; await fs.unlink(file); });
  let acquired = false;
  const reader = s.files.hold(file).then(release => { acquired = true; return release; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(acquired, false);
  releaseDeletion(); await deletion;
  const release = await reader; assert.equal(await exists(file), false); release();
});

test('unreclaimable pressure is reported without deleting active files, user data or symlink targets', async t => {
  const s = await setup(t);
  const active = await s.put('active.png', 120), release = await s.files.hold(active);
  const userFile = await s.put('notes.png.backup', 500);
  const outside = path.join(s.root, 'styles'); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'keep.png'), Buffer.alloc(500));
  await fs.symlink(outside, path.join(s.config.rasterDir, 'v2', 'linked'));
  const status = await s.storage.check();
  assert.equal(status.blocked, true); assert.equal(status.cacheBytes, 120);
  assert.equal(await exists(active), true); assert.equal(await exists(userFile), true); assert.equal(await exists(path.join(outside, 'keep.png')), true);
  release();
  assert.equal((await s.storage.check()).blocked, false);
});

test('expiry still works without a storage budget and recent temporary writes are retained', async t => {
  const s = await setup(t, { cacheMaxBytes: 0, rasterTTL: 1000, cleanupInterval: 1 });
  const old = await s.put('old.png', 30, 10000), current = await s.put('current.png', 30, 100);
  const temporary = await s.put('current.png.1.id.tmp', 20, 10000);
  await s.storage.check();
  assert.equal(await exists(old), false); assert.equal(await exists(current), true); assert.equal(await exists(temporary), true);
});

test('failed disk readings are visible and a later successful check clears the fault', async t => {
  let fail = true;
  const s = await setup(t, {}, { statfs: async () => { if (fail) throw new Error('disk read failed'); return { bavail: 10000, bsize: 1 }; } });
  assert.equal((await s.storage.check()).readFailed, true);
  fail = false;
  const status = await s.storage.check(); assert.equal(status.readFailed, false); assert.equal(status.blocked, false);
});

test('readiness recovers when another program frees space, even with expiry cleanup disabled', async t => {
  let free = 20;
  const s = await setup(t, { cacheMaxBytes: 0, cacheMinFreeBytes: 80 }, { statfs: async () => ({ bavail: free, bsize: 1 }) });
  assert.equal((await s.storage.check()).blocked, true);
  free = 100;
  await s.storage.probe();
  assert.equal(s.storage.stats.blocked, false); assert.equal(s.storage.stats.pressure, false);
});

test('administrator purge removes only ordinary XYZ files and skips study pins, active leases and private source packages', async t => {
  const pins=new Set(),resourceDir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-purge-resources-'));
  t.after(()=>fs.rm(resourceDir,{recursive:true,force:true}));
  const packageDir=path.join(resourceDir,'v2','mapterhorn','10','1');
  const recipe='0'.repeat(20),tile=(n,suffix='png')=>`world/${recipe}/10/1/${n}.${suffix}`;
  const s=await setup(t,{isPinned:file=>pins.has(file),cacheMaxBytes:0,cacheMinFreeBytes:0,resourceDir,routeStudyCacheDir:packageDir},
    {stores:[{root:path.join(resourceDir,'structured'),scan:()=>assert.fail('the purge must not read or evict a structured source store')}]});
  const raster=await s.put(tile(2),17),marker=await s.put(tile(2)+'.empty',1);
  const vector=await s.put(tile(3,'pbf'),31,100,s.config.vectorDir);
  const shade=await s.put('light-hillshade/source/10/1/8.jpg',11,100,s.config.resourceDir);
  const demo=await s.put(tile(4),20),privateStudy=await s.put(tile(5,'pbf'),30,100,s.config.vectorDir);
  pins.add(demo);pins.add(privateStudy);
  const active=await s.put(tile(6),33),hold=await s.files.hold(active);
  const hardlinked=await s.put(tile(7),12),retained=path.join(s.root,'mnt-terrain-copy');
  await fs.link(hardlinked,retained);
  const original=await s.put('mapterhorn/10/1/2.image',45,100,s.config.resourceDir);
  const json=await s.put(`world/${recipe}/sprite.json`,22,100,s.config.resourceDir);
  const appdata=await s.put('accounts/heads.png',14),sqlite=await s.put('private.sqlite',61);
  const dir=path.dirname(raster),linked=path.join(dir,'9.png');
  await fs.symlink(retained,linked);
  const outsideDir=path.join(s.root,'raw-original');
  await fs.mkdir(outsideDir);
  const outside=path.join(outsideDir,'8.png');await fs.writeFile(outside,'user original');
  await fs.symlink(outsideDir,path.join(s.config.rasterDir,'v2','world',recipe,'10','4'));
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(s.storage.startPurge().phase,'queued');
  assert.throws(()=>s.storage.startPurge(),{status:409});
  for(let i=0;i<100&&['queued','running'].includes(s.storage.purgeStatus.phase);i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(s.storage.purgeStatus.phase,'done');
  assert.deepEqual([s.storage.purgeStatus.removed,s.storage.purgeStatus.bytes,s.storage.purgeStatus.skipped],[4,60,3]);
  hold();
  for(const file of [raster,marker,vector,shade])assert.equal(await exists(file),false,file);
  for(const file of [demo,privateStudy,active,hardlinked,original,json,appdata,sqlite,linked,outside])assert.equal(await exists(file),true,file);
  assert.equal(await fs.readFile(outside,'utf8'),'user original');
  assert.equal(await fs.readFile(retained).then(b=>b.length),12);
});

test('browsing purge stays queued behind maintenance without blocking its active readers',async t=>{
  let ready;
  const wait=new Promise(resolve=>{ready=resolve;});
  const s=await setup(t,{cacheMaxBytes:100},{statfs:async()=>{await wait;return {bavail:10000,bsize:1};}});
  const tile=await s.put('qld/1234567890abcdef/9/3/4.png',40);
  await new Promise(resolve=>setTimeout(resolve,10));
  const maintenance=s.storage.check();
  const started=s.storage.startPurge();
  assert.equal(started.phase,'queued');
  await Promise.resolve();assert.equal(await exists(tile),true);
  ready();await maintenance;
  for(let i=0;i<100&&['queued','running'].includes(s.storage.purgeStatus.phase);i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal(s.storage.purgeStatus.phase,'done');
  assert.equal(await exists(tile),false);
});

async function untilUsage(storage,predicate) {
  for(let i=0;i<200;i++){
    const value=storage.browsingUsage();if(predicate(value))return value;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.fail('Timed out waiting for browsing cache measurements');
}
test('browsing usage reports ordinary budget, protected cache and only the administrator purge subset',async t=>{
  const pins=new Set();
  let scans=0;
  const pool=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-source-usage-'));
  t.after(()=>fs.rm(pool,{recursive:true,force:true}));
  const s=await setup(t,{isPinned:file=>pins.has(file),cacheMaxBytes:42},{stores:[{id:'study-sources',root:pool,
    async scan(){scans++;return {bytes:35,pinnedBytes:20,files:2};}
  }]});
  const recipe='a'.repeat(20),tile=n=>`world/${recipe}/10/1/${n}.png`;
  const first=await s.put(tile(3),30),sidecar=await s.put(tile(3)+'.empty',2);
  const protectedTile=await s.put(tile(4),40);pins.add(protectedTile);
  const active=await s.put(tile(5),15),release=await s.files.hold(active);
  const unknown=await s.put('account-data-like.png',10);
  const pending=s.storage.browsingUsage();
  assert.deepEqual(pending,{phase:'scanning',limitBytes:42,measuredAt:null,usedBytes:null,protectedBytes:null,purgeableBytes:null});
  const measured=await untilUsage(s.storage,usage=>usage.phase==='ready');
  assert.deepEqual([measured.usedBytes,measured.protectedBytes,measured.purgeableBytes],[72,60,32]);
  assert.equal(measured.usedBytes,s.storage.stats.evictableBytes);
  assert.equal(scans,1);
  for(let i=0;i<30;i++)s.storage.browsingUsage();
  assert.equal(scans,1);
  assert.ok(await exists(first),'reading usage above the quota does not run eviction');
  await new Promise(resolve=>setTimeout(resolve,10));
  s.storage.startPurge();
  const cleaned=await untilUsage(s.storage,usage=>s.storage.purgeStatus.phase==='done'&&usage.phase==='ready');
  assert.equal(scans,2,'completion triggers one fresh usage measurement');
  assert.deepEqual([cleaned.usedBytes,cleaned.protectedBytes,cleaned.purgeableBytes],[40,60,0]);
  assert.equal(cleaned.limitBytes,42);
  assert.ok(await exists(unknown));
  assert.ok(await exists(protectedTile));
  assert.ok(await exists(active));
  assert.ok(!await exists(first)&&!await exists(sidecar));
  release();
});
test('unlimited cache with automatic maintenance disabled can still be measured, with errors reported separately',async t=>{
  let fail=true,clock=Date.now(),scans=0;
  const pool=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-unknown-usage-'));
  t.after(()=>fs.rm(pool,{recursive:true,force:true}));
  const s=await setup(t,{cacheMaxBytes:0,cacheMinFreeBytes:0,cacheCheckIntervalMs:1000},{now:()=>clock,
    stores:[{root:pool,async scan(){scans++;if(fail)throw Error('test unreadable');return {bytes:0,files:0};}}]});
  await s.put('world/1234567890abcdef/9/3/4.png',25);
  const missing=await untilUsage(s.storage,v=>v.phase==='unavailable');
  assert.equal(missing.limitBytes,null);assert.equal(missing.usedBytes,null);
  for(let i=0;i<5;i++)s.storage.browsingUsage();
  assert.equal(scans,1,'ordinary status polls do not retry a failed crawl immediately');
  fail=false;clock+=1001;
  const ready=await untilUsage(s.storage,v=>v.phase==='ready');
  assert.deepEqual([ready.limitBytes,ready.usedBytes,ready.purgeableBytes],[null,25,25]);
});
