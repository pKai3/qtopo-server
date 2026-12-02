const { createHash } = require('node:crypto');
const { httpError } = require('./utils');
const { EMPTY } = require('./relief');

// The retained DEM recipe stores black shadow pixels with alpha <= 90. Change
// display strength, not elevations or the immutable preparation output. This
// versioned URL also separates HTTP, Native and prefetch cache identities.
const COMPUTED_ALPHA_SCALE = 2;
const COMPUTED_PRESET_OPACITY = 0.7;
const COMPUTED_SHADE_VERSION = 'alpha-2';
function computedDatasets(datasets) {
  return Object.fromEntries(Object.entries(datasets).map(([provider, dataset]) => {
    const [base, query] = dataset.tiles.split('?'), params = new URLSearchParams(query || '');
    if (params.get('shade') === COMPUTED_SHADE_VERSION && dataset.alphaScale === COMPUTED_ALPHA_SCALE) return [provider, dataset];
    params.set('shade', COMPUTED_SHADE_VERSION);
    return [provider, { ...dataset, tiles:`${base}?${params}`,
      revision:createHash('sha256').update(`${dataset.revision}/${COMPUTED_SHADE_VERSION}`).digest('hex'),
      alphaScale:COMPUTED_ALPHA_SCALE }];
  }));
}
function validateComputedRequest({ shade, region, mask } = {}, revision) {
  if (shade !== undefined && shade !== COMPUTED_SHADE_VERSION) throw httpError('Invalid computed hillshade recipe', 400);
  if (region !== undefined && !['qld', 'nsw'].includes(region)) throw httpError('Invalid computed hillshade region', 400);
  if (region && !shade) throw httpError('Regional computed shade requires the current recipe', 400);
  if (region && mask !== revision) throw httpError('Computed hillshade boundary revision is stale; reload the style', 400);
}
function computedPixels(pixels, mask) {
  if (mask && mask.length * 4 !== pixels.length) throw new Error('Computed shade mask dimensions do not match');
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = mask && !mask[(i - 3) / 4] ? 0 : Math.min(255, pixels[i] * COMPUTED_ALPHA_SCALE);
  return pixels;
}
async function computedPng(bytes, { mask } = {}) {
  if (bytes.equals(EMPTY)) return bytes;
  const { createCanvas, loadImage } = require('canvas');
  const image = await loadImage(bytes);
  if (image.width !== 256 || image.height !== 256) throw httpError('Unexpected computed hillshade tile dimensions');
  const canvas = createCanvas(256, 256), context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, 256, 256);
  computedPixels(pixels.data, mask);
  context.putImageData(pixels, 0, 0);
  return canvas.toBuffer('image/png');
}
function createComputedHillshade({ transform = computedPng, rasterMask, regionRevision = '', maxBytes = 16 * 1024 ** 2 } = {}) {
  const cache = new Map(), pending = new Map(); let size = 0;
  return {
    async readTile(bytes, { shade, region, tile } = {}) {
      if (shade !== undefined && shade !== COMPUTED_SHADE_VERSION) throw httpError('Invalid computed hillshade recipe', 400);
      if (region !== undefined && !['qld', 'nsw'].includes(region)) throw httpError('Invalid computed hillshade region', 400);
      if (region && !shade) throw httpError('Regional computed shade requires the current recipe', 400);
      if (!shade || bytes.equals(EMPTY)) return bytes;
      const key = createHash('sha256').update(bytes).update(JSON.stringify([COMPUTED_SHADE_VERSION, region || null,
        region ? [tile.z, tile.x, tile.y, regionRevision] : null])).digest('hex');
      if (cache.has(key)) { const result = cache.get(key); cache.delete(key); cache.set(key, result); return result; }
      if (!pending.has(key)) pending.set(key, Promise.resolve().then(async () => {
        const result = await transform(bytes, { mask:region ? rasterMask(region, tile, 256) : undefined });
        if (result.length <= maxBytes) {
          cache.set(key, result); size += result.length;
          while (size > maxBytes || cache.size > 512) { const first = cache.keys().next().value; size -= cache.get(first).length; cache.delete(first); }
        }
        return result;
      }).finally(() => pending.delete(key)));
      return pending.get(key);
    },
  };
}
module.exports = { COMPUTED_ALPHA_SCALE, COMPUTED_PRESET_OPACITY, COMPUTED_SHADE_VERSION, computedDatasets, computedPixels, computedPng, createComputedHillshade, validateComputedRequest };
