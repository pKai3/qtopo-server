const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const GiB = 2 ** 30;
function view() {
  const elements = new Map();
  const element = () => ({ children: [], textContent: '', hidden: false, addEventListener() {},
    replaceChildren(...children) { this.children = children; }, set innerHTML(_) { throw new Error('Plain text only'); } });
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  const context = vm.createContext({ document: { hidden: true, getElementById: get, createElement: element, addEventListener() {} },
    localStorage: { getItem() { return null; } }, matchMedia: () => ({ matches: false }), clearTimeout() {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../admin/status.js'), 'utf8'), context);
  return { get, render: context.renderStorage, values: id => get(id).children.map(e => e.textContent) };
}
const cache = { cacheBytes: 10 * GiB, maxBytes: 20 * GiB, lastScanAt: '2026-01-01T00:00:00Z' };
const retained = { categories: { nswArchives: 28 * GiB, nswPrepared: 33 * GiB, nswPublished: 33 * GiB,
  nswWork: 0, nswOther: 0, routingStudies: 3 * GiB }, bytes: 97 * GiB, complete: true, measuredAt: '2026-01-01T00:00:00Z' };
test('Status clearly separates the cache budget and retained categories, with a scoped tracked sum', () => {
  const v = view(); v.render(cache, retained);
  assert.ok(v.values('storage').includes('10.00 GiB / 20.00 GiB'));
  assert.ok(v.values('data-storage').includes('NSW source archives'));
  assert.ok(v.values('data-storage').includes('28.00 GiB'));
  assert.ok(v.values('data-storage').includes('Saved routing studies'));
  assert.equal(v.get('storage-total').textContent, 'Tracked storage: 107.00 GiB · managed cache + retained data');
  assert.match(fs.readFileSync(path.join(__dirname, '../admin/status.html'), 'utf8'), /Retained NSW datasets and saved routing studies are outside that limit/);
});
test('pending, partial, stale-refresh and overlapping measurements never claim a complete total', () => {
  const v = view(); v.render(cache);
  assert.ok(v.values('data-storage').includes('Checking'));
  assert.match(v.get('storage-total').textContent, /after complete measurements/);
  v.render(cache, { ...retained, complete: false });
  assert.ok(v.values('data-storage').includes('At least 28.00 GiB'));
  assert.match(v.get('data-storage-status').textContent, /Partial measurement/);
  assert.doesNotMatch(v.get('storage-total').textContent, /107/);
  v.render(cache, { ...retained, running: true });
  assert.match(v.get('data-storage-status').textContent, /showing previous measurement/);
  v.render(cache, { ...retained, overlapsCache: true });
  assert.match(v.get('storage-total').textContent, /overlap/);
  v.render({ ...cache, readFailed: true }, retained);
  assert.doesNotMatch(v.get('storage-total').textContent, /107/);
  v.render({ ...cache, sourcePoolPinnedBytes: GiB, pinnedBytes: 2*GiB, evictableBytes: 8*GiB }, retained);
  assert.match(v.get('storage-total').textContent, /overlap/);
  assert.ok(v.values('storage').includes('8.00 GiB / 20.00 GiB'));
  assert.ok(v.values('storage').includes('2.00 GiB'));
});
