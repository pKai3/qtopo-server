const { createHash } = require('node:crypto');
const { GRAYSCALE_RECIPE } = require('./heatmap-grayscale');

const SOURCE_ID = /^[a-z][a-z0-9-]{0,47}$/;
const COMBINATION_RECIPE = 'accumulated-alpha-weighted-rgb-512-nearest-v1';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
const GLOBAL = {
  id: 'global', name: 'Strava Global Heatmap',
  urlTemplate: 'https://strava.csinger.com/{activity}/{color}/{z}/{x}/{y}.png',
  tileSize: 512, ttlHours: 168, attribution: 'Strava Global Heatmap',
};
const GLOBAL_V20 = {
  id: 'global-v20', name: 'Strava Global Heatmap v20', encoding: 'grayscale-v20',
  urlTemplate: 'https://strava.csinger.com/{activity}/grayscale/{z}/{x}/{y}.png?v=20',
  tileSize: 512, ttlHours: 168, attribution: 'Strava Global Heatmap',
};

function heatmapSources(value) {
  let configured = [];
  if (value != null && value !== '') {
    try { configured = JSON.parse(value); }
    catch { throw new Error('STRAVA_HEATMAP_SOURCES must be a JSON array'); }
  }
  if (!Array.isArray(configured) || configured.length > 16) throw new Error('STRAVA_HEATMAP_SOURCES must contain at most 16 sources');
  const used = new Set(['global', 'global-v20', 'combined']);
  const sources = [{ ...GLOBAL }];
  for (const entry of configured) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !SOURCE_ID.test(entry.id) || used.has(entry.id)) {
      throw new Error('STRAVA_HEATMAP_SOURCES needs unique source IDs; global, global-v20 and combined are reserved');
    }
    used.add(entry.id);
    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') throw new Error('Heatmap source enabled must be true or false');
    if (entry.enabled === false) continue;
    if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 100) throw new Error('Heatmap source needs a name of 1–100 characters');
    const template = entry.urlTemplate;
    if (typeof template !== 'string' || template.length > 8192 || !['z', 'x', 'y'].every(key => template.includes(`{${key}}`))
        || /\{(?!(?:activity|color|z|x|y)\})[^}]*\}/.test(template)) throw new Error('Heatmap urlTemplate requires {z}, {x}, {y} and supports only {activity} and {color} additionally');
    let url;
    try { url = new URL(template); } catch { throw new Error('Heatmap urlTemplate must be an HTTP(S) URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash) {
      throw new Error('Heatmap urlTemplate must be HTTP(S), without userinfo or a fragment');
    }
    const tileSize = entry.tileSize ?? 512, ttlHours = entry.ttlHours ?? 1;
    if (![256, 512].includes(tileSize)) throw new Error('Heatmap tileSize must be 256 or 512');
    if (!Number.isFinite(ttlHours) || ttlHours <= 0 || ttlHours > 168) throw new Error('Heatmap ttlHours must be greater than 0 and at most 168');
    if (entry.revision !== undefined && (typeof entry.revision !== 'string' || entry.revision.length > 100)) throw new Error('Heatmap revision must be a string of at most 100 characters');
    sources.push({ id: entry.id, name: entry.name.trim(), urlTemplate: template, tileSize, ttlHours,
      attribution: 'Strava Personal Heatmap', contentRevision: entry.revision || '' });
  }
  const result = sources.map(source => ({ ...source, maxzoom: 15,
    revision: digest(source.id === 'global' ? source : { ...source, normalization: 'opaque-black-empty-v1' }) }));
  if (result.length > 1) {
    const children = [...result].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    result.push({ id: 'combined', name: 'Global + personal heatmaps', tileSize: 512, maxzoom: 15,
      ttlHours: Math.min(...children.map(source => source.ttlHours)), attribution: 'Strava Global and Personal Heatmaps',
      children, revision: digest([COMBINATION_RECIPE, children.map(({ id, revision }) => [id, revision])]) });
  }
  // The optional format is an alternative global source, never another owner
  // in the existing union. Keep v19 and combined revisions/cache keys intact.
  result.push({ ...GLOBAL_V20, maxzoom: 15, revision: digest([GLOBAL_V20, GRAYSCALE_RECIPE]) });
  return result;
}

function heatmapCatalog(sources) {
  const order = id => id === 'global' ? 0 : id === 'global-v20' ? 1 : id === 'combined' ? 2 : 3;
  return [...sources].sort((a, b) => order(a.id) - order(b.id))
    .map(({ id, name, revision, tileSize, maxzoom, attribution }) => ({ id, name, revision, tileSize, maxzoom, attribution }));
}

function heatmapTemplate(source, activity, color) {
  return source.urlTemplate.replaceAll('{activity}', encodeURIComponent(activity)).replaceAll('{color}', encodeURIComponent(color));
}

async function normalizePersonalHeatmap(bytes) {
  // The personal proxy's missing=empty response is an opaque black grayscale
  // PNG. Normalize it before caching, so display and routing see the same
  // transparent empty tile rather than black paint or maximum heat strength.
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('Personal heatmap did not return PNG');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (![256,512].includes(width) || width !== height) throw new Error('Unexpected personal heatmap tile dimensions');
  const { createCanvas, loadImage } = require('canvas');
  const image = await loadImage(bytes), canvas = createCanvas(width, height), context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height).data;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] || pixels[i+1] || pixels[i+2] || pixels[i+3] !== 255) return bytes;
  return Buffer.alloc(0);
}

module.exports = { heatmapSources, heatmapCatalog, heatmapTemplate, normalizePersonalHeatmap, COMBINATION_RECIPE };
