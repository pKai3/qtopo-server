const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash, webcrypto} = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');

const checksum = import('../tools/route-review/asset-checksum.mjs');
const loadFallback = () => import('@noble/hashes/sha2.js');
const expected = bytes => createHash('sha256').update(bytes).digest('hex');

test('plain HTTP waypoint and profile IDs remain random UUIDs', async () => {
  const {reviewId} = await import('../tools/route-review/core.mjs');
  const httpCrypto = {getRandomValues:bytes => webcrypto.getRandomValues(bytes)};
  const ids = Array.from({length:100}, () => reviewId(httpCrypto));
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(reviewId({randomUUID:() => 'native ID'}), 'native ID');
});

test('plain HTTP fallback matches SHA-256 across padding and chunk boundaries', async () => {
  const {sha256Hex} = await checksum;
  for (const size of [0, 1, 55, 56, 63, 64, 65, 1024 ** 2 - 1, 1024 ** 2, 1024 ** 2 + 1, 3 * 1024 ** 2 + 17]) {
    const bytes = Uint8Array.from({length:size}, (_, i) => (i * 31 + (i >> 8)) & 255);
    let yields = 0;
    assert.equal(await sha256Hex(bytes.buffer, {subtle:null, loadFallback, yieldTask:async () => {yields++;}}), expected(bytes));
    assert.equal(yields, Math.max(0, Math.ceil(size / 1024 ** 2) - 1));
  }
});

test('secure contexts retain native SHA-256 without loading the fallback', async () => {
  const {sha256Hex} = await checksum, bytes = new TextEncoder().encode('terrain pack');
  assert.equal(await sha256Hex(bytes.buffer, {subtle:webcrypto.subtle, loadFallback:() => assert.fail('native path')}), expected(bytes));
  await assert.rejects(sha256Hex(bytes.buffer, {subtle:{digest:async () => {throw Error('native failure');}}, loadFallback:() => assert.fail('do not hide validation failures')}), /native failure/);
});

test('plain HTTP hashing yields to the event loop and cancellation stops large assets', async () => {
  const {sha256Hex} = await checksum, controller = new AbortController();
  const scheduled = setTimeout(() => controller.abort(), 0);
  try {
    await assert.rejects(sha256Hex(new ArrayBuffer(8 * 1024 ** 2), {subtle:null, loadFallback, signal:controller.signal}), {name:'AbortError'});
  } finally { clearTimeout(scheduled); }
  await assert.rejects(sha256Hex(new ArrayBuffer(1), {subtle:null, loadFallback:() => assert.fail('already cancelled'), signal:controller.signal}), {name:'AbortError'});
});

test('plain HTTP preparation completes without timer delivery and remains cancellable through scheduler tasks', async () => {
  const {sha256Hex,yieldAssetTask} = await checksum, bytes = new Uint8Array(3 * 1024 ** 2 + 17);
  const timers = () => assert.fail('background timer delivery is unavailable');
  let yields = 0;
  const scheduler = {async yield() {yields++;}};
  const yieldTask = () => yieldAssetTask({scheduler,MessageChannel:null,setTimer:timers});
  assert.equal(await sha256Hex(bytes.buffer,{subtle:null,loadFallback,yieldTask}),expected(bytes));
  assert.equal(yields,3);
  const controller = new AbortController();
  scheduler.yield = async () => {controller.abort();};
  await assert.rejects(sha256Hex(bytes.buffer,{subtle:null,loadFallback,yieldTask,signal:controller.signal}),{name:'AbortError'});
});

test('message tasks continue preparation without scheduler support or background timers and close both ports', async () => {
  const {sha256Hex,yieldAssetTask} = await checksum, bytes = new Uint8Array(2 * 1024 ** 2 + 1);
  const {MessageChannel} = require('node:worker_threads');
  let created = 0, closed = 0;
  class ObservedChannel {
    constructor() {
      const channel = new MessageChannel();created++;
      for (const key of ['port1','port2']) {
        this[key] = channel[key];
        const close = this[key].close.bind(this[key]);
        this[key].close = () => {closed++;close();};
      }
    }
  }
  const yieldTask = () => yieldAssetTask({scheduler:null,MessageChannel:ObservedChannel,setTimer:() => assert.fail('background timer delivery is unavailable')});
  assert.equal(await sha256Hex(bytes.buffer,{subtle:null,loadFallback,yieldTask}),expected(bytes));
  assert.equal(created,2);assert.equal(closed,4);
});

test('plain HTTP asset loading still rejects altered bytes or an incorrect manifest size', async () => {
  const {sha256Hex} = await checksum, bytes = new TextEncoder().encode('checked terrain');
  const source = fs.readFileSync(require.resolve('../tools/route-review/review.mjs'), 'utf8');
  const fetchAsset = vm.runInNewContext(source.slice(source.indexOf('async function fetchAsset('), source.indexOf('async function loadData(')) + '\nfetchAsset', {
    fetch:async () => ({ok:true, arrayBuffer:async () => bytes.buffer}),
    reviewPath:value => value, caseAssetBase:() => '/study',
    sha256Hex:(buffer, options) => sha256Hex(buffer, {...options, subtle:null, loadFallback}),
  });
  const c = {files:{'elevation.f32':{bytes:bytes.length, sha256:expected(bytes)}}};
  assert.equal(await fetchAsset(c, 'elevation.f32'), bytes.buffer);
  bytes[0] ^= 1;
  await assert.rejects(fetchAsset(c, 'elevation.f32'), /checksum mismatch/);
  c.files['elevation.f32'].sha256 = expected(bytes);c.files['elevation.f32'].bytes++;
  await assert.rejects(fetchAsset(c, 'elevation.f32'), /checksum mismatch/);
});
