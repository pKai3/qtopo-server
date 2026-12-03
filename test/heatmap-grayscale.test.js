const { test } = require('node:test');
const assert = require('node:assert/strict');
const { deflateSync } = require('node:zlib');
const { GRAYSCALE_RECIPE, colorizeGrayscalePixels, colorizeGrayscaleHeatmap, validateGrayscaleHeatmap } = require('../lib/heatmap-grayscale');
const colors = ['bluered', 'hot', 'mobileblue', 'purple', 'orange', 'gray'];

test('every native grayscale intensity survives all palettes unchanged as alpha', () => {
  const input = new Uint8Array(256 * 4);
  for (let value = 0; value < 256; value++) input.set([value, value, value, 255], value * 4);
  const before = input.slice(), outputs = [];
  for (const color of colors) {
    const { pixels, hasHeat } = colorizeGrayscalePixels(input, color);
    assert.equal(hasHeat, true);
    for (let value = 0; value < 256; value++) assert.equal(pixels[value * 4 + 3], value, `${color} intensity ${value}`);
    assert.deepEqual([...pixels.slice(0, 4)], [0, 0, 0, 0]);
    outputs.push(pixels);
  }
  assert.deepEqual(input, before, 'conversion does not alter raw source evidence');
  assert.equal(new Set(outputs.map(pixels => Buffer.from(pixels).toString('hex'))).size, colors.length);
  assert.match(GRAYSCALE_RECIPE, /grayscale/);
});

test('source opacity combines with intensity once, without thresholding or local contrast changes', () => {
  const input = new Uint8Array(256 * 256 * 4);
  for (let value = 0; value < 256; value++) for (let opacity = 0; opacity < 256; opacity++) {
    input.set([value, value, value, opacity], (value * 256 + opacity) * 4);
  }
  const { pixels } = colorizeGrayscalePixels(input, 'purple');
  for (let value = 0; value < 256; value++) for (let opacity = 0; opacity < 256; opacity++) {
    assert.equal(pixels[(value * 256 + opacity) * 4 + 3], Math.round(value * opacity / 255));
  }
  const faint = new Uint8Array([1, 1, 1, 255]), bright = new Uint8Array([...faint, 255, 255, 255, 255]);
  assert.deepEqual(colorizeGrayscalePixels(faint, 'orange').pixels, colorizeGrayscalePixels(bright, 'orange').pixels.slice(0, 4));
  assert.equal(colorizeGrayscalePixels(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 0]), 'gray').hasHeat, false);
});

test('fixed palette endpoints match the processed heatmap and invalid pixels fail explicitly', () => {
  const endpoints = { bluered: [239, 52, 52], hot: [255, 240, 160], mobileblue: [62, 203, 255],
    purple: [210, 138, 255], orange: [255, 189, 89], gray: [221, 221, 221] };
  for (const [color, rgb] of Object.entries(endpoints)) {
    assert.deepEqual([...colorizeGrayscalePixels(new Uint8Array([255, 255, 255, 255]), color).pixels], [...rgb, 255]);
  }
  for (const input of [[], new Float64Array(4), new Uint8Array(0), new Uint8Array(3), new Uint8Array(512 * 512 * 4 + 4)]) {
    assert.throws(() => colorizeGrayscalePixels(input, 'purple'), /Invalid.*pixels/);
  }
  for (const input of [[5, 6, 5, 255], [0, 0, 1, 1]]) assert.throws(() => colorizeGrayscalePixels(new Uint8Array(input), 'purple'), /neutral grayscale/);
  assert.throws(() => colorizeGrayscalePixels(new Uint8Array(4), 'toString'), /Unknown/);
});

// Construct raw PNGs without a canvas round-trip. In particular this retains
// exact low intensities and partial alpha before the production decoder runs.
function png(width, height, colorType, pixels, ancillary = []) {
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType], stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row++) raw.set(pixels.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type), data]); let crc = 0xffffffff;
    for (const byte of body) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
    const output = Buffer.alloc(data.length + 12); output.writeUInt32BE(data.length, 0); body.copy(output, 4);
    output.writeUInt32BE((crc ^ 0xffffffff) >>> 0, output.length - 4); return output;
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = colorType;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    ...ancillary.map(([type, data]) => chunk(type, data)), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function native(t) {
  try { return require('canvas'); } catch { t.skip('Native canvas is unavailable'); return null; }
}
async function decoded(bytes, canvas) {
  const image = await canvas.loadImage(bytes), surface = canvas.createCanvas(image.width, image.height), context = surface.getContext('2d');
  context.drawImage(image, 0, 0); return { width: image.width, height: image.height, pixels: context.getImageData(0, 0, image.width, image.height).data };
}

test('native PNG conversion retains every 8-bit grayscale level at both supported tile sizes and every palette', async t => {
  const canvas = native(t); if (!canvas) return;
  for (const size of [256, 512]) {
    const values = new Uint8Array(size * size); for (let i = 0; i < values.length; i++) values[i] = i % 256;
    const source = png(size, size, 0, values), before = Buffer.from(source);
    for (const color of colors) {
      const output = await decoded(await colorizeGrayscaleHeatmap(source, color), canvas);
      assert.equal(output.width, size); assert.equal(output.height, size);
      for (let i = 0; i < values.length; i++) assert.equal(output.pixels[i * 4 + 3], values[i], `${size} ${color} pixel ${i}`);
    }
    assert.deepEqual(source, before);
  }
});

test('native grayscale and RGBA transparency combines opacity once and empty tiles remain empty', async t => {
  const canvas = native(t); if (!canvas) return;
  for (const colorType of [4, 6]) {
    const channels = colorType === 4 ? 2 : 4, values = new Uint8Array(256 * 256 * channels);
    for (let value = 0; value < 256; value++) for (let opacity = 0; opacity < 256; opacity++) {
      const offset = (value * 256 + opacity) * channels;
      values.fill(value, offset, offset + channels - 1); values[offset + channels - 1] = opacity;
    }
    const output = await decoded(await colorizeGrayscaleHeatmap(png(256, 256, colorType, values), 'purple'), canvas);
    for (let value = 0; value < 256; value++) for (let opacity = 0; opacity < 256; opacity++) {
      assert.equal(output.pixels[(value * 256 + opacity) * 4 + 3], Math.round(value * opacity / 255), `${colorType}: ${value} × ${opacity}`);
    }
  }
  for (const size of [256, 512]) {
    assert.equal((await colorizeGrayscaleHeatmap(png(size, size, 0, new Uint8Array(size * size)), 'purple')).length, 0);
    assert.equal((await colorizeGrayscaleHeatmap(png(size, size, 6, new Uint8Array(size * size * 4)), 'orange')).length, 0);
  }
});

test('invalid PNGs and dimensions are rejected before native decoding', async () => {
  for (const bytes of [Buffer.alloc(0), Buffer.from('not a PNG'), Buffer.alloc(4 * 1024 * 1024 + 1), new Uint8Array(33)]) {
    await assert.rejects(colorizeGrayscaleHeatmap(bytes, 'purple'), /Invalid.*PNG/);
  }
  for (const [width, height] of [[1, 1], [256, 512], [513, 513]]) {
    await assert.rejects(colorizeGrayscaleHeatmap(png(width, height, 0, new Uint8Array(width * height)), 'purple'), /dimensions/);
  }
  await assert.rejects(colorizeGrayscaleHeatmap(Buffer.alloc(0), 'unknown'), /Unknown/);
  const valid = png(256, 256, 0, new Uint8Array(256 * 256));
  for (const length of [33, 40, valid.length - 1, valid.length - 12]) {
    await assert.rejects(colorizeGrayscaleHeatmap(valid.subarray(0, length), 'purple'), /PNG/);
  }
  const damaged = Buffer.from(valid); damaged[damaged.length - 13] ^= 1;
  await assert.rejects(colorizeGrayscaleHeatmap(damaged, 'purple'), /checksum/);
  await assert.rejects(colorizeGrayscaleHeatmap(Buffer.concat([valid, Buffer.from('extra')]), 'purple'), /PNG/);
});

test('native decoding rejects colored images and corrupt PNG data', async t => {
  const canvas = native(t); if (!canvas) return;
  const pixels = new Uint8Array(256 * 256 * 3); pixels.set([120, 121, 120], 100 * 3);
  await assert.rejects(colorizeGrayscaleHeatmap(png(256, 256, 2, pixels), 'purple'), /neutral grayscale/);
  const valid = png(256, 256, 0, new Uint8Array(256 * 256));
  await assert.rejects(colorizeGrayscaleHeatmap(valid.subarray(0, 40), 'purple'));
});

test('raw cache validation preserves the exact original PNG and rejects unusable responses', async t => {
  const canvas = native(t); if (!canvas) return;
  const values = new Uint8Array(256 * 256); values[300] = 10;
  const valid = png(256, 256, 0, values), before = Buffer.from(valid);
  assert.strictEqual(await validateGrayscaleHeatmap(valid), valid);
  assert.deepEqual(valid, before);
  const blank = png(256, 256, 0, new Uint8Array(256 * 256));
  assert.strictEqual(await validateGrayscaleHeatmap(blank), blank, 'valid blank raw input stays a reusable PNG');
  const colored = new Uint8Array(256 * 256 * 3); colored.set([255, 0, 0], 0);
  await assert.rejects(validateGrayscaleHeatmap(png(256, 256, 2, colored)), /neutral grayscale/);
  for (const invalid of [Buffer.from('not a PNG'), valid.subarray(0, valid.length - 1), Buffer.alloc(4 * 1024 * 1024 + 1)]) {
    await assert.rejects(validateGrayscaleHeatmap(invalid), /PNG/);
  }
});

test('ancillary gamma and compressed metadata cannot alter or inflate the pixel decode', async t => {
  const canvas = native(t); if (!canvas) return;
  const values = new Uint8Array(256 * 256); for (let i = 0; i < values.length; i++) values[i] = i % 256;
  const gamma = Buffer.alloc(4); gamma.writeUInt32BE(100000);
  const plain = png(256, 256, 0, values);
  // Deliberately invalid compressed metadata: it is irrelevant to native
  // intensity and must never be sent to the image decoder for expansion.
  const decorated = png(256, 256, 0, values, [['gAMA', gamma], ['zTXt', Buffer.from('note\0\0invalid-zlib')]]);
  assert.strictEqual(await validateGrayscaleHeatmap(decorated), decorated);
  assert.deepEqual(await colorizeGrayscaleHeatmap(decorated, 'purple'), await colorizeGrayscaleHeatmap(plain, 'purple'));
});
