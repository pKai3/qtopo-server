const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { shadowPixels, createLightHillshade } = require('../lib/light-hillshade');
const { atomicWrite } = require('../lib/utils');
const { EMPTY } = require('../lib/relief');

test('light hillshade removes the pale background and darkens basemap colours without adding grey', () => {
  const pixels = new Uint8ClampedArray([255,255,255,255, 128,128,128,255, 0,0,0,255, 0,0,0,0, 0,0,0,128]);
  shadowPixels(pixels);
  assert.deepEqual([...pixels], [0,0,0,0, 0,0,0,127, 0,0,0,255, 0,0,0,0, 0,0,0,128]);
  const green = [60,150,90], strength = .5, alpha = pixels[7] / 255 * strength;
  const composited = green.map(channel => channel * (1 - alpha));
  assert.ok(Math.abs(composited[0] / composited[1] - green[0] / green[1]) < 1e-12);
  assert.ok(Math.abs(composited[2] / composited[1] - green[2] / green[1]) < 1e-12);
});

test('parallel tile requests share conversion, keep source/output held, and reuse the result', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-light-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let downloads = 0, conversions = 0, written = 0;
  const held = new Set(), hold = async file => held.add(file);
  const cache = { async get(request) {
    downloads++; assert(held.has(request.file));
    assert.equal(request.url, 'https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer/tile/13/4769/7571');
    await atomicWrite(request.file, Buffer.from('source fixture'));
    return { path: request.file, empty: false };
  } };
  const service = createLightHillshade({ resourceDir: root, emptyTTL: 1000 }, cache, { written: bytes => written += bytes }, async (bytes, tile) => {
    conversions++; assert.equal(bytes.toString(), 'source fixture');
    assert.deepEqual(tile, { z: 15, x: 30285, y: 19078 });
    return EMPTY;
  });
  const tile = { z: 15, x: 30285, y: 19078 };
  const results = await Promise.all(Array.from({ length: 8 }, () => service.readTile(tile, hold)));
  assert.equal(downloads, 1); assert.equal(conversions, 1); assert.equal(written, EMPTY.length);
  assert(held.has(results[0].path));
  for (const result of results) assert.deepEqual(await fs.readFile(result.path), EMPTY);
  await service.readTile(tile, hold); assert.equal(downloads, 1); assert.equal(conversions, 1);
});

test('conversion errors leave no cached image and can be retried; absent upstream tiles stay transparent', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-light-failure-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let absent = false, calls = 0;
  const cache = { async get({ file }) { await atomicWrite(file, Buffer.from('fixture')); return { path: file, empty: absent }; } };
  const service = createLightHillshade({ resourceDir: root, emptyTTL: 1000 }, cache, {}, async () => { calls++; throw new Error('Invalid image'); });
  const tile = { z: 12, x: 3785, y: 2384 }, hold = async () => {};
  await assert.rejects(service.readTile(tile, hold), /Invalid image/);
  await assert.rejects(service.readTile(tile, hold), /Invalid image/);
  assert.equal(calls, 2);
  absent = true;
  const result = await service.readTile(tile, hold);
  assert.equal(result.empty, true); assert.deepEqual(await fs.readFile(result.path), EMPTY);
  assert.equal((await service.readTile(tile, hold)).empty, true);
  assert.equal(calls, 2);
});
