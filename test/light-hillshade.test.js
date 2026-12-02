const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { shadowPixels, shadowPng, createLightHillshade } = require('../lib/light-hillshade');
const { createCache } = require('../lib/cache');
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
    assert.equal(request.url, 'https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer/tile/15/19078/30285');
    await atomicWrite(request.file, Buffer.from('source fixture'));
    return { path: request.file, empty: false };
  } };
  const service = createLightHillshade({ resourceDir: root, emptyTTL: 1000 }, cache, { written: bytes => written += bytes }, async (bytes, tile) => {
    conversions++; assert.equal(bytes.toString(), 'source fixture');
    assert.deepEqual(tile, { z: 15, x: 30285, y: 19078, sourceZ: 15 });
    return EMPTY;
  });
  const tile = { z: 15, x: 30285, y: 19078 };
  await atomicWrite(path.join(root, 'v2', 'light-hillshade', 'shadows-v1', '15', '30285', '19078.png'), Buffer.from('old cropped z13 result'));
  const results = await Promise.all(Array.from({ length: 8 }, () => service.readTile(tile, hold)));
  assert.equal(downloads, 1); assert.equal(conversions, 1); assert.equal(written, EMPTY.length);
  assert.match(results[0].path, /shadows-v2/);
  assert(held.has(results[0].path));
  for (const result of results) assert.deepEqual(await fs.readFile(result.path), EMPTY);
  await service.readTile(tile, hold); assert.equal(downloads, 1); assert.equal(conversions, 1);
});

test('overzoomed sibling tiles share one native source download and reuse it for new crops', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-light-source-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const urls = [], transformed = [], held = new Set();
  const cache = createCache({ fetchImpl: async url => { urls.push(url); return new Response(EMPTY); } });
  t.after(() => cache.close());
  const service = createLightHillshade({resourceDir:root, emptyTTL:1000}, cache, {}, async (_, tile) => { transformed.push(tile); return EMPTY; });
  const hold = async file => held.add(file);
  await Promise.all([60570, 60571].map(x => service.readTile({z:16,x,y:38156}, hold)));
  assert.deepEqual(urls, ['https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer/tile/15/19078/30285']);
  await service.readTile({z:16,x:60570,y:38157}, hold);
  assert.equal(urls.length, 1);
  assert.equal(transformed.length, 3);
  assert.ok(transformed.every(tile => tile.sourceZ === 15));
  assert.ok([...held].some(file => file.endsWith('/source/15/30285/19078.jpg')));
});

test('confirmed missing detail falls back only as far as z13 and passes the actual source zoom', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-light-fallback-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const urls = [], transformed = [];
  let coverage = 14;
  const cache = createCache({ fetchImpl: async url => {
    urls.push(url);
    const z = Number(new URL(url).pathname.split('/').at(-3));
    return z === coverage ? new Response(EMPTY) : new Response(null, {status:404});
  }});
  t.after(() => cache.close());
  const service = createLightHillshade({resourceDir:root,emptyTTL:1000}, cache, {}, async (_, tile) => { transformed.push(tile); return EMPTY; });
  const hold = async () => {}, tile = {z:16,x:60570,y:38156};
  assert.equal((await service.readTile(tile, hold)).empty, false);
  assert.deepEqual(urls.map(url => new URL(url).pathname.split('/').slice(-3).join('/')), ['15/19078/30285', '14/9539/15142']);
  assert.deepEqual(transformed, [{...tile, sourceZ:14}]);
  coverage = -1; urls.length = 0;
  const absent = await service.readTile({z:15,x:4,y:8}, hold);
  assert.equal(absent.empty, true);
  assert.deepEqual(urls.map(url => new URL(url).pathname.split('/').slice(-3).join('/')), ['15/8/4','14/4/2','13/2/1']);
  assert.deepEqual(await fs.readFile(absent.path), EMPTY);
  await service.readTile({z:15,x:4,y:8}, hold); assert.equal(urls.length, 3);
  assert.equal(transformed.length, 1);
});

test('outages and invalid images never masquerade as missing coverage or trigger fallback', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-light-outage-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [index, failure] of [502, 429, 'timeout', 'invalid'].entries()) {
    const urls = [];
    const cache = createCache({fetchImpl:async url => {
      urls.push(url);
      if (failure === 'timeout') throw Object.assign(new Error('aborted'), {name:'AbortError'});
      return failure === 'invalid' ? new Response('not an image') : new Response(null, {status:failure});
    }});
    t.after(() => cache.close());
    const service = createLightHillshade({resourceDir:path.join(root,String(index)),emptyTTL:1000}, cache, {}, async () => { throw new Error('Should not transform'); });
    for (let retry = 0; retry < 2; retry++) await assert.rejects(service.readTile({z:15,x:4,y:8}, async () => {}));
    assert.equal(urls.length, 2);
    assert.ok(urls.every(url => url.endsWith('/15/8/4')));
  }
});

let canvas;
try { canvas = require('canvas'); } catch {}
test('shadow rendering crops the actual source tile at native, fallback and overzoom scales', {skip:!canvas}, async () => {
  const image = canvas.createCanvas(256,256), context = image.getContext('2d');
  for (const [x,y,shade] of [[0,0,255],[128,0,192],[0,128,128],[128,128,64]]) {
    context.fillStyle = `rgb(${shade},${shade},${shade})`; context.fillRect(x,y,128,128);
  }
  const bytes = image.toBuffer('image/png');
  const alpha = async tile => {
    const rendered = await canvas.loadImage(await shadowPng(bytes,tile));
    const output = canvas.createCanvas(256,256), drawing = output.getContext('2d');
    drawing.drawImage(rendered,0,0);
    return [...drawing.getImageData(128,128,1,1).data];
  };
  assert.deepEqual(await alpha({z:15,x:0,y:0,sourceZ:15}), [0,0,0,191]);
  assert.deepEqual(await alpha({z:15,x:1,y:0,sourceZ:14}), [0,0,0,63]);
  assert.deepEqual(await alpha({z:16,x:0,y:1,sourceZ:15}), [0,0,0,127]);
  assert.deepEqual(await alpha({z:16,x:3,y:3,sourceZ:13}), [0,0,0,0]);
  assert.deepEqual(await alpha({z:16,x:7,y:7,sourceZ:13}), [0,0,0,191]);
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
