const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite, cachedRaster, httpError } = require('./utils');
const { EMPTY } = require('./relief');

const TTL = 7 * 24 * 60 * 60 * 1000;
const UPSTREAM = 'https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer/tile';

// Black with inverse-luminance alpha multiplies each basemap colour channel
// equally. White pixels contribute nothing, instead of washing colours out.
function shadowPixels(pixels) {
  for (let i = 0; i < pixels.length; i += 4) {
    const light = (54 * pixels[i] + 183 * pixels[i + 1] + 19 * pixels[i + 2]) / 256;
    pixels[i + 3] = Math.round((255 - light) * pixels[i + 3] / 255);
    pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
  }
  return pixels;
}

async function shadowPng(bytes, { z, x, y }) {
  const { createCanvas, loadImage } = require('canvas');
  const image = await loadImage(bytes);
  if (image.width !== 256 || image.height !== 256) throw httpError('Unexpected Light hillshade tile dimensions');
  const canvas = createCanvas(256, 256), context = canvas.getContext('2d');
  const scale = 2 ** Math.max(0, z - 13), size = 256 / scale;
  context.drawImage(image, x % scale * size, y % scale * size, size, size, 0, 0, 256, 256);
  const pixels = context.getImageData(0, 0, 256, 256);
  shadowPixels(pixels.data);
  context.putImageData(pixels, 0, 0);
  return canvas.toBuffer('image/png');
}

function createLightHillshade(config, cache, files, transform = shadowPng) {
  const pending = new Map();
  return {
    async readTile({ z, x, y }, hold) {
      const root = path.join(config.resourceDir, 'v2', 'light-hillshade');
      const file = path.join(root, 'shadows-v1', String(z), String(x), `${y}.png`);
      const sourceZ = Math.min(z, 13), scale = 2 ** (z - sourceZ);
      const sourceX = Math.floor(x / scale), sourceY = Math.floor(y / scale);
      const source = path.join(root, 'source', String(sourceZ), String(sourceX), `${sourceY}.jpg`);
      // Retain both files until the enclosing HTTP response finishes, including
      // the read/transform gap after the shared downloader releases its hold.
      await hold(file); await hold(source);
      const hit = await cachedRaster(file, TTL, config.emptyTTL);
      if (hit) return { path: file, empty: hit.empty };
      if (!pending.has(file)) {
        const task = (async () => {
          const result = await cache.get({ file: source, provider: 'light-hillshade',
            url: `${UPSTREAM}/${sourceZ}/${sourceY}/${sourceX}`, ttl: TTL, kind: 'image', logTag: 'SHADE' });
          const png = result.empty ? EMPTY : await transform(await fs.readFile(result.path), { z, x, y });
          if (result.empty) await atomicWrite(file + '.empty', '1');
          await atomicWrite(file, png); files.written?.(png.length);
          if (!result.empty) await fs.rm(file + '.empty', { force: true });
          return { path: file, empty: result.empty };
        })().finally(() => pending.delete(file));
        pending.set(file, task);
      }
      return pending.get(file);
    },
  };
}

module.exports = { shadowPixels, shadowPng, createLightHillshade, TTL };
