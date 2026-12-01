const { test } = require('node:test');
const assert = require('node:assert/strict');
const modulePromise = import('../public/relief-status.mjs');

test('browser revision and attribution keys isolate states while automatic PNGs follow both', async () => {
  const { reliefKey, reliefAttribution } = await modulePromise;
  const profile = { relief: { qld: { revision: 'a', attribution: 'QLD DEM' }, nsw: { revision: 'b', attribution: 'NSW DEM' } } };
  assert.equal(reliefKey({}, 'qld'), '');
  assert.equal(reliefKey(profile, 'qld'), 'qld:a');
  assert.equal(reliefKey(profile, 'auto'), 'nsw:b,qld:a');
  assert.equal(reliefAttribution(profile, 'nsw'), 'NSW DEM');
  assert.equal(reliefKey(profile, 'nsw-topo'), '');
});

test('browser discovers new relief without changing selection; hidden tabs and failed requests remain quiet', async () => {
  const { attachReliefUpdates } = await modulePromise;
  const timers = new Map(), listeners = new Map(), updates = [];
  let next = 0, requests = 0, fail = false;
  const doc = { hidden: false, addEventListener: (key, fn) => listeners.set(key, fn), removeEventListener: key => listeners.delete(key) };
  const control = attachReliefUpdates({ document: doc, onProfiles: profiles => updates.push(profiles),
    setTimer: (fn, delay) => { const id = ++next; timers.set(id, { fn, delay }); return id; }, clearTimer: id => timers.delete(id),
    fetchImpl: async (_url, options) => {
      requests++; assert.equal(options.cache, 'no-store');
      if (fail) throw new Error('offline');
      return { ok: true, json: async () => ({ profiles: [{ id: 'hillshade', relief: { qld: { revision: 'new' } } }] }) };
    },
  });
  async function tick() { const entry = [...timers.entries()].find(([,t]) => t.delay === 1000); timers.delete(entry[0]); await entry[1].fn(); }
  await tick(); assert.equal(updates[0][0].relief.qld.revision, 'new');
  doc.hidden = true; listeners.get('visibilitychange')(); assert.equal(timers.size, 0);
  assert.equal(requests, 1);
  doc.hidden = false; fail = true; listeners.get('visibilitychange')();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2); assert.equal(updates.length, 1);
  control.destroy(); assert.equal(timers.size, 0); assert.equal(listeners.size, 0);
});

test('automatic preparation and resource limits have useful viewer messages',async()=>{
  const {reliefStatus}=await modulePromise;
  assert.match(reliefStatus({enabled:true,phase:'preparing',active:1,queued:4,ready:10}),/10 tiles ready · 4 queued/);
  assert.match(reliefStatus({enabled:true,phase:'waiting-space'}),/reclaiming cache space/);
  assert.match(reliefStatus({enabled:false}),/where prepared/);
  for(const status of [{enabled:false},{enabled:true,phase:'waiting-space'},{enabled:true,failed:1}]) {
    assert.match(reliefStatus(status,{overlay:true}),/transparent/);
    assert.doesNotMatch(reliefStatus(status,{overlay:true}),/usual map/);
  }
  const text=reliefStatus({enabled:true,transferredBytes:1024**2,coverage:[{provider:'qld',zoom:16,areaKm2:12.3}],
    lastTile:{areaKm2:.29,elapsedMs:2400,downloadedBytes:512*1024}},{provider:'qld',zoom:14.9});
  assert.match(text,/12.30 km² in QLD/);assert.match(text,/Downloaded: 1.0 MiB/);assert.match(text,/0.29 km² · 2.4 s · 0.50 MiB/);
});

test('area progress distinguishes worker concurrency, shared blocks and generated zoom levels',async()=>{
  const {reliefStatus}=await import('../public/relief-status.mjs');
  const text=reliefStatus({enabled:true,active:4,concurrency:4,queued:6,queueUnit:'blocks',ready:21,
    lastBlock:{areaKm2:1.16,tiles:21,elapsedMs:2500,downloadedBytes:5*1024**2}});
  assert.match(text,/4\/4 areas active/);assert.match(text,/Last area: 1.16 km²/);assert.match(text,/21 tiles across zoom levels/);
  assert.match(reliefStatus({enabled:true,active:18,downloading:16,downloadConcurrency:16,processing:2,processingConcurrency:4}),/16\/16 downloading · 2\/4 processing/);
});
