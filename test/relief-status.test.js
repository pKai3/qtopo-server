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

test('hillshade summary is compact and detailed metrics remain separate',async()=>{
  const {reliefStatus,reliefDetails}=await modulePromise;
  const status={enabled:true,active:18,downloading:16,downloadConcurrency:32,processing:2,processingConcurrency:4,queued:50,ready:1303,
    transferredBytes:1024**2,coverage:[{provider:'qld',zoom:16,areaKm2:12.3}],lastBlock:{areaKm2:1.16,elapsedMs:2500,timings:{exportSeconds:2,localPreparationSeconds:.5}}};
  assert.equal(reliefStatus(status),'16 downloading · 2 processing · 50 queued');
  const details=Object.fromEntries(reliefDetails(status,{provider:'qld',zoom:14.9}));
  assert.equal(details['Download workers'],'16 / 32');assert.equal(details['Transferred'],'1.0 MiB');
  assert.equal(details['QLD at this scale'],'12.30 km²');assert.equal(details['Service / download'],'2.0 s');
  assert.equal(reliefStatus({enabled:true,phase:'waiting-space'}),'Reclaiming cache space');
  assert.match(reliefStatus({enabled:false},{overlay:true}),/raster hillshade elsewhere/);
  assert.equal(reliefStatus({...status,phase:'waiting-memory'}),'16 downloading · 2 processing · waiting for memory');
  const memory=Object.fromEntries(reliefDetails({...status,memory:{workingBytes:3*1024**3,limitBytes:6*1024**3,reservedBytes:2*1024**3,processingReserveBytes:256*1024**2,headroomBytes:512*1024**2}}));
  assert.equal(memory['Memory at last admission check'],'3.00 GiB / 6.00 GiB');assert.equal(memory['Worker growth reserved'],'2.00 GiB');
});

test('a stale Mosaic view polls only the retained relief status endpoint',async()=>{
  const {attachReliefUpdates}=await modulePromise;
  for(const profile of ['hillshade','hillshade-mosaic','hillshade-mosaic-overlay']) {
    const timers=new Map(),requests=[],summary={textContent:''},values={replaceChildren(){}},doc={hidden:false,addEventListener(){},removeEventListener(){}};
    const element={ownerDocument:{createElement:()=>({})},querySelector:selector=>selector==='.relief-summary'?summary:values};
    let next=0;
    const control=attachReliefUpdates({document:doc,element,getView:()=>({profile,provider:'qld'}),onProfiles:()=>{},
      setTimer:(fn,delay)=>{const id=++next;timers.set(id,{fn,delay});return id;},clearTimer:id=>timers.delete(id),
      fetchImpl:async url=>{requests.push(url);return {ok:true,json:async()=>url==='/api/providers'?{profiles:[]}:{enabled:true,ready:2}};}});
    try {
      const tick=[...timers.values()].find(timer=>timer.delay===1000);await tick.fn();
      assert.deepEqual(requests,['/api/providers','/api/relief']);assert.equal(summary.textContent,'Shading ready');
    } finally {control.destroy();}
  }
});
