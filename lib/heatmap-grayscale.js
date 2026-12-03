// Changing the conversion or palette stops requires a new recipe/cache identity.
const GRAYSCALE_RECIPE = 'native-grayscale-times-alpha-fixed-palette-v1';
const MAX_PNG_BYTES = 4 * 1024 * 1024;
const MAX_RGBA_BYTES = 512 * 512 * 4;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  return value >>> 0;
});
// Match the processed heatmap palettes; these fixed stops never depend on the
// tile's range. Native intensity 1 stays 1 even in an otherwise empty tile.
const PALETTES = {
  bluered: ['#2145db', '#ef3434'], hot: ['#6d122c', '#ef7d14', '#fff0a0'],
  mobileblue: ['#203fb5', '#3ecbff'], purple: ['#40277c', '#d28aff'],
  orange: ['#ba4512', '#ffbd59'], gray: ['#444444', '#dddddd'],
};
const TABLES = Object.fromEntries(Object.entries(PALETTES).map(([name, stops]) => {
  const palette = stops.map(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)));
  const table = new Uint8Array(256 * 3);
  for (let intensity = 1; intensity < 256; intensity++) {
    const position = intensity / 255 * (palette.length - 1);
    const first = Math.min(palette.length - 2, Math.floor(position)), fraction = position - first;
    for (let channel = 0; channel < 3; channel++) {
      table[intensity * 3 + channel] = Math.round(palette[first][channel] * (1 - fraction) + palette[first + 1][channel] * fraction);
    }
  }
  return [name, table];
}));

// Pixels are unpremultiplied RGBA. Alpha is coverage, not the heat value:
// opaque grayscale becomes exactly its original byte value; partial opacity
// contributes proportionally. Do not threshold, stretch or gamma-adjust it.
function colorizePixels(pixels, color, premultiplied) {
  if (!Object.hasOwn(TABLES, color)) throw new Error('Unknown grayscale heatmap colour');
  if (!(pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray)
      || !pixels.length || pixels.length % 4 || pixels.length > MAX_RGBA_BYTES) {
    throw new Error('Invalid grayscale heatmap pixels');
  }
  const output = new Uint8ClampedArray(pixels.length), palette = TABLES[color];
  let hasHeat = false;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] !== pixels[i + 1] || pixels[i] !== pixels[i + 2]) throw new Error('Expected neutral grayscale heatmap pixels');
    const alpha = premultiplied ? pixels[i] : Math.round(pixels[i] * pixels[i + 3] / 255);
    if (!alpha) continue;
    hasHeat = true;
    output[i] = palette[alpha * 3]; output[i + 1] = palette[alpha * 3 + 1]; output[i + 2] = palette[alpha * 3 + 2];
    output[i + 3] = alpha;
  }
  return { pixels: output, hasHeat };
}

function colorizeGrayscalePixels(pixels, color) { return colorizePixels(pixels, color, false); }

function checkedDimensions(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || bytes.length > MAX_PNG_BYTES
      || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.readUInt32BE(8) !== 13
      || bytes.toString('ascii', 12, 16) !== 'IHDR') throw new Error('Invalid grayscale heatmap PNG');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (![256, 512].includes(width) || width !== height) throw new Error('Unexpected grayscale heatmap tile dimensions');
  // Some native decoders accept truncated/corrupt input as a blank image.
  // Require a complete static PNG, including every chunk's CRC, so damage
  // cannot be cached as successful empty coverage. All scans are byte-bounded.
  let hasData = false, chunks = 0;
  const decodedChunks = [PNG_SIGNATURE];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset), type = bytes.toString('ascii', offset + 4, offset + 8);
    const end = offset + length + 12;
    if (++chunks > 1024 || end > bytes.length || !/^[A-Za-z]{4}$/.test(type)
        || (type === 'IHDR' && offset !== 8) || ['acTL', 'fcTL', 'fdAT'].includes(type)
        || (/^[A-Z]/.test(type) && !['IHDR', 'PLTE', 'IDAT', 'IEND'].includes(type))) throw new Error('Invalid grayscale heatmap PNG');
    let crc = 0xffffffff;
    for (let i = offset + 4; i < end - 4; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    if (((crc ^ 0xffffffff) >>> 0) !== bytes.readUInt32BE(end - 4)) throw new Error('Invalid grayscale heatmap PNG checksum');
    // Retain pixel/palette/transparency chunks only. Ancillary colour profiles
    // must not alter intensity, and compressed text/profiles must not expand
    // beyond our bounded pixel decode. The validated raw cache stays byte-exact.
    if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(type)) decodedChunks.push(bytes.subarray(offset, end));
    if (type === 'IDAT') hasData = true;
    if (type === 'IEND') {
      if (length || end !== bytes.length || !hasData) throw new Error('Invalid grayscale heatmap PNG');
      return { width, height, decodeBytes: Buffer.concat(decodedChunks) };
    }
    offset = end;
  }
  throw new Error('Incomplete grayscale heatmap PNG');
}

async function decodeGrayscaleHeatmap(bytes) {
  const { width, height, decodeBytes } = checkedDimensions(bytes);
  const { createCanvas, loadImage } = require('canvas');
  const image = await loadImage(decodeBytes);
  if (image.width !== width || image.height !== height) throw new Error('Unexpected decoded grayscale heatmap dimensions');
  const canvas = createCanvas(width, height), context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  // Cairo's raw channels already hold round(gray * sourceAlpha / 255).
  // Unpremultiplying through getImageData and multiplying again loses faint
  // pixels (for example gray 3 at alpha 171 becomes 1 instead of 2).
  // Raw storage is BGRA on little-endian hosts, ARGB on big-endian hosts;
  // neutral RGB makes the B/R order immaterial.
  const pixels = canvas.toBuffer('raw');
  if (require('node:os').endianness() === 'BE') for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i]; pixels[i] = pixels[i + 1]; pixels[i + 1] = pixels[i + 2]; pixels[i + 2] = pixels[i + 3]; pixels[i + 3] = alpha;
  }
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] !== pixels[i + 1] || pixels[i] !== pixels[i + 2]) throw new Error('Expected neutral grayscale heatmap pixels');
  }
  return { canvas, context, pixels };
}

// Validate before publishing the raw cache entry. A damaged or unexpected
// image must remain retryable, not become a long-lived unusable cache hit.
async function validateGrayscaleHeatmap(bytes) {
  await decodeGrayscaleHeatmap(bytes);
  return bytes;
}

async function colorizeGrayscaleHeatmap(bytes, color) {
  if (!Object.hasOwn(TABLES, color)) throw new Error('Unknown grayscale heatmap colour');
  const { canvas, context, pixels } = await decodeGrayscaleHeatmap(bytes);
  const converted = colorizePixels(pixels, color, true);
  if (!converted.hasHeat) return Buffer.alloc(0);
  const output = context.createImageData(canvas.width, canvas.height);
  output.data.set(converted.pixels); context.putImageData(output, 0, 0);
  return canvas.toBuffer('image/png');
}

module.exports = { GRAYSCALE_RECIPE, colorizeGrayscalePixels, colorizeGrayscaleHeatmap, validateGrayscaleHeatmap };
