const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function view() {
  const elements = new Map();
  const element = () => ({ children: [], textContent: '', hidden: false, addEventListener() {},
    replaceChildren(...children) { this.children = children; }, set innerHTML(_) { throw new Error('Status must render plain text'); } });
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  const context = vm.createContext({ document: { hidden: true, getElementById: get, createElement: element, addEventListener() {} },
    localStorage: { getItem() { return null; } }, matchMedia: () => ({ matches: false }), clearTimeout() {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../admin/status.js'), 'utf8'), context);
  return { get, render: context.renderContours, values: () => get('contours-progress').children.map(e => e.textContent) };
}
const progress = { enabled: true, available: true, phase: 'preparing', completedSheets: 42, totalSheets: 343,
  downloadedBytes: 2 ** 30, totalBytes: 27 * 2 ** 30, downloadWorkers: 2, preparationWorkers: 1, preparationThreads: 8,
  activeDownloads: 1, activeVerifications: 1, activePreparations: 1, activeSheets: [{ id: 'MountLindesay', phase: 'preparing' }] };

test('Status presents NSW sheet progress, actual activity and configured shared download and preparation workers', () => {
  const v = view(); v.render(progress);
  assert.equal(v.get('contours-panel').hidden, false);
  assert.equal(v.get('contours-status').textContent, 'Preparing map sheets');
  assert.match(v.get('contours-availability').textContent, /Published contours remain available/);
  const values = v.values();
  assert.ok(values.includes('42 / 343'));
  assert.ok(values.includes('1 downloading · 1 verifying · 1 preparing'));
  assert.ok(values.includes('2')); assert.ok(values.includes('1 × 8 threads'));
  assert.ok(values.includes('1.00 GiB / 27.00 GiB'));
  assert.equal(v.get('contours-detail').textContent, 'MountLindesay (preparing)');
  v.render({ ...progress, completedSheets: 43, activeDownloads: 0 });
  assert.ok(v.values().includes('43 / 343'));
  assert.ok(v.values().includes('0 downloading · 1 verifying · 1 preparing'));
});

test('paused and error states show valid automatic retry timing and clear stale retry details on recovery', () => {
  const v = view();
  for (const phase of ['waiting-space', 'error']) {
    v.render({ ...progress, phase, nextRetryAt: '2999-01-01T00:00:00Z', activeSheets: [] });
    assert.match(v.get('contours-status').textContent, /^Paused/);
    assert.equal(v.get('contours-retry').hidden, false);
    assert.match(v.get('contours-retry').textContent, /Automatic retry at .*retained/);
  }
  v.render({ ...progress, phase: 'error', nextRetryAt: '2000-01-01T00:00:00Z' });
  assert.match(v.get('contours-retry').textContent, /retry is due/);
  v.render({ ...progress, phase: 'error', nextRetryAt: '<script>invalid</script>' });
  assert.equal(v.get('contours-retry').hidden, true);
  v.render({ ...progress, phase: 'ready', nextRetryAt: '2999-01-01T00:00:00Z' });
  assert.equal(v.get('contours-status').textContent, 'Ready');
  assert.equal(v.get('contours-retry').hidden, true);
});

test('assembly shows measured stage progress without presenting its ETA as the overall completion time', () => {
  const v = view();
  v.render({ ...progress, phase: 'assembling', activeSheets: [], assembly: { stage: 'merging', countersAvailable: true,
    inputTiles: 400, totalInputTiles: 900, etaSeconds: 120 } });
  assert.match(v.get('contours-detail').textContent, /Merging tiles · 400 \/ 900 input tiles processed/);
  assert.match(v.get('contours-detail').textContent, /2 min for this stage; later checks are additional/);
});

test('missing, disabled and malformed status is safe and sheet labels are rendered as text', () => {
  const v = view();
  v.render({ ...progress, activeSheets: [{ id: '<img src=x onerror=alert(1)>', phase: 'preparing' }] });
  assert.match(v.get('contours-detail').textContent, /^<img/);
  v.render({ enabled: true, phase: '<script>bad</script>', activeDownloads: -1 });
  assert.equal(v.get('contours-status').textContent, 'Preparation status unavailable');
  assert.ok(v.values().includes('— downloading · — verifying · — preparing'));
  v.render({ ...progress, enabled: false });
  assert.equal(v.get('contours-progress').hidden, true);
  assert.equal(v.get('contours-detail').hidden, true);
  v.render(undefined);
  assert.equal(v.get('contours-panel').hidden, true);
});
