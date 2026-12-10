const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readiness } = require('../lib/readiness');

test('idle and briefly busy services are ready without requiring live upstream probes', () => {
  assert.equal(readiness().ready, true);
  assert.equal(readiness({ renderer: { consecutiveFailures: 2, queued: 5, oldestRequestedQueuedMs: 500 } }).ready, true);
});
test('repeated rendering and provider failures are distinguished and clear after success', () => {
  const data = { renderer: { consecutiveFailures: 3 }, cache: { providers: { nsw: { consecutiveFailures: 3 }, qld: { consecutiveFailures: 0 } } } };
  assert.deepEqual(readiness(data).reasons.map(reason => reason.code), ['render-failures', 'resources-nsw']);
  data.renderer.consecutiveFailures = 0; data.cache.providers.nsw.consecutiveFailures = 0;
  assert.equal(readiness(data).ready, true);
});
test('regional imagery failures warn while the World Imagery fallback remains ready', () => {
  const bc = { consecutiveFailures: 3, optional: true };
  const cache = { providers: { 'satellite-regional-canada': bc } };
  let result = readiness({ cache });
  assert.equal(result.ready, true);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.reasons, []);
  assert.equal(result.warnings[0].code, 'resources-satellite-regional-canada');
  assert.match(result.warnings[0].message, /British Columbia.*World Imagery/);
  cache.providers['satellite-world-imagery'] = { consecutiveFailures: 3 };
  result = readiness({ cache });
  assert.equal(result.ready, false, 'failure of the fallback is still a readiness fault');
  assert.deepEqual(result.reasons.map(reason => reason.code), ['resources-satellite-world-imagery']);
  bc.consecutiveFailures = 0;
  assert.deepEqual(readiness({ cache }).warnings, []);
});
test('storage, memory, prolonged queue stalls and maintenance report actionable degradation', () => {
  const result = readiness({ storage: { pressure: true }, renderer: { memory: { readFailed: true }, queued: 1, oldestRequestedQueuedMs: 120000 }, maintenance: true });
  assert.equal(result.ready, false);
  assert.deepEqual(result.reasons.map(reason => reason.code), ['maintenance', 'storage-pressure', 'memory-check-failed', 'render-queue-stalled']);
  assert.equal(readiness({ storage: { readFailed: true } }).reasons[0].code, 'storage-check-failed');
});
