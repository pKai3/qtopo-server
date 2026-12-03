const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { heatmapTemplate, normalizePersonalHeatmap, COMBINATION_RECIPE } = require('./heatmap-sources');
const { hash, tileURL } = require('./providers');
const { cachedFile, httpError } = require('./utils');
const { WorkQueue, PRIORITY } = require('./queue');
const { colorizeGrayscaleHeatmap, validateGrayscaleHeatmap, GRAYSCALE_RECIPE } = require('./heatmap-grayscale');

async function combineHeatmapPngs(inputs) {
  const { createCanvas, loadImage } = require('canvas');
  const canvas = createCanvas(512, 512), context = canvas.getContext('2d');
  const output = context.createImageData(512, 512), target = output.data;
  const remaining = new Float64Array(512 * 512).fill(1), mass = new Uint32Array(target.length);
  context.imageSmoothingEnabled = false;
  let hasHeat = false;
  // Decode one bounded input at a time. Opacity accumulates as independent
  // overlays: 1-product(1-alpha). Round once, and use alpha-weighted RGB so
  // overlapping traces reinforce without source-order-dependent colours.
  for await (const bytes of inputs) {
    if (!bytes.length) continue;
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw httpError('Heatmap source did not return PNG');
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    if (![256,512].includes(width) || width !== height) throw httpError('Unexpected heatmap tile dimensions');
    const image = await loadImage(bytes);
    context.clearRect(0, 0, 512, 512); context.drawImage(image, 0, 0, 512, 512);
    const pixels = context.getImageData(0, 0, 512, 512).data;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i+3]) {
      const alpha = pixels[i+3]; remaining[i/4] *= 1-alpha/255;
      mass[i] += pixels[i]*alpha; mass[i+1] += pixels[i+1]*alpha; mass[i+2] += pixels[i+2]*alpha; mass[i+3] += alpha; hasHeat = true;
    }
  }
  if (!hasHeat) return Buffer.alloc(0);
  for (let i = 0; i < target.length; i += 4) if (mass[i+3]) {
    target[i] = Math.round(mass[i]/mass[i+3]); target[i+1] = Math.round(mass[i+1]/mass[i+3]); target[i+2] = Math.round(mass[i+2]/mass[i+3]);
    target[i+3] = Math.round(255*(1-remaining[i/4]));
  }
  context.putImageData(output, 0, 0);
  return canvas.toBuffer('image/png');
}

async function publishCombined(file, bytes, modified, hold) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  // Backdating can make a staged file look old enough for cleanup before its
  // rename. Keep the temporary path leased as well as its published target.
  await hold(temporary);
  try {
    await fs.writeFile(temporary, bytes); await fs.utimes(temporary, modified, modified);
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

function createHeatmapTiles(config, cache, files, combine = combineHeatmapPngs, colorize = colorizeGrayscaleHeatmap) {
  // Independent from the downloader queue: a composite waiting for its child
  // downloads cannot occupy the slots needed to finish those same downloads.
  const queue = new WorkQueue(2, 64), pending = new Map();
  const root = path.join(config.resourceDir, 'v2', 'strava');
  function sourceRequest(source, activity, color, tile) {
    const template = heatmapTemplate(source, activity, color);
    if (source.encoding === 'grayscale-v20') {
      // Preserve the original scalar evidence once, independently of palette
      // and conversion recipe. Derived colour tiles never overwrite raw heat.
      const identity = hash(JSON.stringify(['grayscale-raw-v20', template]));
      return { file: path.join(root, identity, String(tile.z), String(tile.x), `${tile.y}.png`),
        provider: `strava:${source.id}`, url: tileURL({ upstream: template }, tile.z, tile.x, tile.y),
        // Like the v19 global service, this fixed upstream uses 404 for areas
        // with no heat. Arbitrary configured personal URLs remain 204-only.
        ttl: source.ttlHours * 3600000, kind: 'image', priority: PRIORITY.REQUEST, logTag: 'HEAT', emptyStatuses: [204, 404],
        maxBytes: 4 * 1024 * 1024, transform: validateGrayscaleHeatmap };
    }
    const identity = source.id === 'global' ? hash(template) : hash(JSON.stringify(['personal-empty-v1', source.id, source.revision, template]));
    return { file: path.join(root, identity, String(tile.z), String(tile.x), `${tile.y}.png`),
      provider: source.id === 'global' ? 'strava' : `strava:${source.id}`,
      url: tileURL({ upstream: template }, tile.z, tile.x, tile.y), ttl: source.ttlHours * 3600000, kind: 'image', priority: PRIORITY.REQUEST,
      ...(source.id === 'global' ? { logTag: 'HEAT' } : { emptyStatuses: [204], transform: normalizePersonalHeatmap }) };
  }
  async function single(source, activity, color, tile, hold) {
    const job = sourceRequest(source, activity, color, tile); await hold(job.file);
    return cache.get(job);
  }
  async function readTile(source, activity, color, tile, hold) {
    const grayscale = source.encoding === 'grayscale-v20';
    if (!source.children && !grayscale) return single(source, activity, color, tile, hold);
    const identity = hash(JSON.stringify([grayscale ? GRAYSCALE_RECIPE : COMBINATION_RECIPE, source.id, source.revision, activity, color]));
    const file = path.join(root, identity, String(tile.z), String(tile.x), `${tile.y}.png`), ttl = source.ttlHours * 3600000;
    await hold(file);
    if (pending.has(file)) return pending.get(file);
    const hit = await cachedFile(file, ttl);
    if (pending.has(file)) return pending.get(file);
    if (hit && (hit.size || Date.now() - hit.mtimeMs < config.emptyTTL)) {
      return { path: file, empty: !hit.size, maxAgeMs: Math.max(0, hit.mtimeMs + Math.min(ttl, hit.size ? ttl : config.emptyTTL) - Date.now()) };
    }
    if (!pending.has(file)) {
      const task = queue.run(async () => {
        const scope = files.scope(); await scope.hold(file);
        try {
          const children = []; let expiresAt = Infinity;
          for (const child of grayscale ? [source] : source.children) {
            let result;
            try { result = await single(child, activity, color, tile, scope.hold); }
            catch { throw httpError(`Heatmap could not load ${child.name}; retry or choose another source`); }
            const stat = await fs.stat(result.path), childTTL = Math.min(child.ttlHours * 3600000, result.empty ? config.emptyTTL : Infinity);
            expiresAt = Math.min(expiresAt, stat.mtimeMs + childTTL);
            children.push(result);
          }
          const bytes = grayscale
            ? children[0].empty ? Buffer.alloc(0) : await colorize(await fs.readFile(children[0].path), color)
            : await combine((async function* () {
            for (const child of children) if (!child.empty) yield await fs.readFile(child.path);
          })());
          const effectiveTTL = Math.min(ttl, bytes.length ? ttl : config.emptyTTL);
          expiresAt = Math.min(expiresAt, Date.now() + effectiveTTL);
          // Derived output cannot reset a nearly expired component's lifetime.
          // Publish the correct timestamp atomically with the PNG as well.
          await publishCombined(file, bytes, new Date(expiresAt - effectiveTTL), scope.hold);
          files.written?.(bytes.length);
          return { path: file, empty: !bytes.length, maxAgeMs: Math.max(0, expiresAt - Date.now()) };
        } finally { scope.close(); }
      }).finally(() => pending.delete(file));
      pending.set(file, task);
    }
    return pending.get(file);
  }
  return { readTile, close() { queue.close(); } };
}

module.exports = { createHeatmapTiles, combineHeatmapPngs };
