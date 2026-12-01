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
  async function tick() { const entry = [...timers.entries()].find(([,t]) => t.delay === 15000); timers.delete(entry[0]); await entry[1].fn(); }
  await tick(); assert.equal(updates[0][0].relief.qld.revision, 'new');
  doc.hidden = true; listeners.get('visibilitychange')(); assert.equal(timers.size, 0);
  assert.equal(requests, 1);
  doc.hidden = false; fail = true; listeners.get('visibilitychange')();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2); assert.equal(updates.length, 1);
  control.destroy(); assert.equal(timers.size, 0); assert.equal(listeners.size, 0);
});
