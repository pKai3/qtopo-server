const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite, cachedRaster, httpError } = require('./utils');
const { EMPTY } = require('./relief');

const TTL = 7 * 24 * 60 * 60 * 1000;
const MAX_SOURCE_ZOOM = 15;
const GLOBAL_SOURCE_ZOOM = 13;
const UPSTREAM = 'https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer/tile';
// Esri's artistic hillshade uses a warm neutral backdrop, not white. Verified
// flat-ground tiles are RGB(248,247,245), including the full Lake Eyre fixture.
const NEUTRAL_RGB=Object.freeze([248,247,245]);
const NEUTRAL_LUMINANCE=(54*NEUTRAL_RGB[0]+183*NEUTRAL_RGB[1]+19*NEUTRAL_RGB[2])/256;

// Black with inverse-luminance alpha multiplies each basemap colour channel
// equally. Neutral/highlight pixels contribute nothing. Renormalizing against
// the source's neutral luminance removes its veil while black stays fully dark.
function shadowPixels(pixels) {
  for (let i = 0; i < pixels.length; i += 4) {
    const light = (54 * pixels[i] + 183 * pixels[i + 1] + 19 * pixels[i + 2]) / 256;
    pixels[i + 3] = Math.round(Math.max(0,1-light/NEUTRAL_LUMINANCE)*pixels[i + 3]);
    pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
  }
  return pixels;
}

async function shadowPng(bytes, { z, x, y, sourceZ = Math.min(z, MAX_SOURCE_ZOOM) }) {
  const { createCanvas, loadImage } = require('canvas');
  const image = await loadImage(bytes);
  if (image.width !== 256 || image.height !== 256) throw httpError('Unexpected Light hillshade tile dimensions');
  const canvas = createCanvas(256, 256), context = canvas.getContext('2d');
  const scale = 2 ** (z - sourceZ), size = 256 / scale;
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
      const file = path.join(root, 'shadows-v3', String(z), String(x), `${y}.png`);
      const sources = [];
      for (let sourceZ = Math.min(z, MAX_SOURCE_ZOOM); sourceZ >= Math.min(z, GLOBAL_SOURCE_ZOOM); sourceZ--) {
        const scale = 2 ** (z - sourceZ), sourceX = Math.floor(x / scale), sourceY = Math.floor(y / scale);
        sources.push({ sourceZ, file: path.join(root, 'source', String(sourceZ), String(sourceX), `${sourceY}.jpg`),
          url: `${UPSTREAM}/${sourceZ}/${sourceY}/${sourceX}` });
      }
      // Retain both files until the enclosing HTTP response finishes, including
      // the read/transform gap after the shared downloader releases its hold.
      await hold(file);
      for (const source of sources) await hold(source.file);
      const hit = await cachedRaster(file, TTL, config.emptyTTL);
      if (hit) return { path: file, empty: hit.empty };
      if (!pending.has(file)) {
        const task = (async () => {
          let png = EMPTY, empty = true;
          for (const source of sources) {
            // Only confirmed missing coverage falls back. Transport failures,
            // invalid images and upstream errors remain errors and can retry.
            const result = await cache.get({ file: source.file, provider: 'light-hillshade',
              url: source.url, ttl: TTL, kind: 'image', logTag: 'SHADE' });
            if (result.empty) continue;
            png = await transform(await fs.readFile(result.path), { z, x, y, sourceZ: source.sourceZ });
            empty = false;
            break;
          }
          if (empty) await atomicWrite(file + '.empty', '1');
          await atomicWrite(file, png); files.written?.(png.length);
          if (!empty) await fs.rm(file + '.empty', { force: true });
          return { path: file, empty };
        })().finally(() => pending.delete(file));
        pending.set(file, task);
      }
      return pending.get(file);
    },
  };
}

module.exports = { shadowPixels, shadowPng, createLightHillshade, TTL, MAX_SOURCE_ZOOM, NEUTRAL_RGB, NEUTRAL_LUMINANCE };
