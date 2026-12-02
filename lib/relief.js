const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { httpError } = require('./utils');
const REVISION = /^[a-f0-9]{64}$/;
const PROVIDERS = new Set(['qld', 'nsw']);
// Valid, fully transparent 1×1 PNG. Raster sources stretch this harmless empty
// image to the tile extent; unlike 204/404 it also completes Native requests.
const EMPTY = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=', 'base64');
const sha = data => createHash('sha256').update(data).digest('hex');

function validatePublication(value, provider, revision) {
  if (value?.format !== 1 || value.provider !== provider || !REVISION.test(value.revision)
      || (revision && value.revision !== revision) || value.file !== `published/${value.revision}.mbtiles`
      || !Array.isArray(value.bounds) || value.bounds.length !== 4 || !value.bounds.every(Number.isFinite)
      || value.bounds[0] < -180 || value.bounds[2] > 180 || value.bounds[1] < -85.051129 || value.bounds[3] > 85.051129
      || value.bounds[0] >= value.bounds[2] || value.bounds[1] >= value.bounds[3]
      || !Number.isInteger(value.minzoom) || !Number.isInteger(value.maxzoom)
      || value.minzoom < 0 || value.maxzoom > 18 || value.minzoom > value.maxzoom
      || typeof value.attribution !== 'string' || !value.attribution.trim() || value.attribution.length > 4096) {
    throw new Error('Invalid relief publication');
  }
  return value;
}
async function readJson(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid relief manifest file');
  return JSON.parse(await fs.readFile(file, 'utf8'));
}
function createRelief(config, logger = {}) {
  const root = config.reliefDir || path.join(config.dataDir, 'relief');
  const publications = new Map(), databases = new Map(), failures = new Map();
  let checked = 0, pending, stopped = false;
  function failed(key, error) {
    if (!failures.has(key)) logger.warn?.('RELIEF', `${key}: ${error.message}; serving the normal map`);
    failures.delete(key); failures.set(key, Date.now());
    while (failures.size > 64) failures.delete(failures.keys().next().value);
  }
  function trim() {
    for (const [key, entry] of databases) {
      if (databases.size <= 4) break;
      if (!entry.readers && entry.db) { entry.db.close(); databases.delete(key); }
    }
  }
  async function acquire(provider, manifest) {
    const key = `${provider}/${manifest.revision}`;
    let entry = databases.get(key);
    if (!entry) {
      entry = { readers: 0 };
      databases.set(key, entry);
      entry.ready = (async () => {
        const directory = path.join(root, provider), file = path.join(directory, manifest.file);
        const [base, real, stat] = await Promise.all([fs.realpath(directory), fs.realpath(file), fs.lstat(file)]);
        if (!stat.isFile() || stat.size < 512 || path.dirname(real) !== path.join(base, 'published')) throw new Error('Relief database unavailable');
        const db = new DatabaseSync(real, { readOnly: true, enableForeignKeyConstraints: false, allowExtension: false });
        try {
          db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-1024;');
          const metadata = Object.fromEntries(db.prepare('SELECT name, value FROM metadata').all().map(row => [row.name, row.value]));
          if (metadata.format !== 'png' || metadata.qtopo_relief !== '1') throw new Error('Wrong relief database format');
          entry.query = db.prepare('SELECT tile_data, tile_sha256 FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?');
          entry.db = db;
        } catch (error) { db.close(); throw error; }
      })().catch(error => { databases.delete(key); throw error; });
    } else { databases.delete(key); databases.set(key, entry); }
    entry.readers++;
    try { await entry.ready; return entry; }
    catch (error) { entry.readers--; throw error; }
  }
  function release(entry) { entry.readers--; trim(); }
  async function refresh(force = false) {
    if (stopped) return;
    if (pending) return pending;
    if (!force && Date.now() - checked < 1000) return;
    pending = (async () => {
      for (const provider of PROVIDERS) {
        try {
          const manifest = validatePublication(await readJson(path.join(root, provider, 'current.json')), provider);
          if (publications.get(provider)?.revision === manifest.revision) continue;
          const entry = await acquire(provider, manifest);
          publications.set(provider, manifest); release(entry);
          failures.delete(`${provider}/${manifest.revision}`);
          logger.log?.('RELIEF', `${provider} shading ready (${manifest.revision.slice(0, 12)})`);
        } catch (error) { if (error.code !== 'ENOENT') failed(`${provider}/publication`, error); }
      }
      checked = Date.now();
    })().finally(() => { pending = undefined; });
    return pending;
  }
  return {
    refresh,
    get datasets() {
      return Object.fromEntries([...publications].map(([provider, p]) => [provider, {
        revision: p.revision, bounds: [...p.bounds], minzoom: p.minzoom, maxzoom: p.maxzoom,
        attribution: p.attribution, tiles: `/relief/${provider}/${p.revision}/{z}/{x}/{y}.png`,
      }]));
    },
    async readTile(provider, revision, tile, {overzoom=false}={}) {
      if (!PROVIDERS.has(provider) || !REVISION.test(revision)) throw httpError('Invalid relief provider or revision', 400);
      const fallback = { data: EMPTY, immutable: false }, key = `${provider}/${revision}`;
      if (stopped || Date.now() - (failures.get(key) || 0) < 60000) return fallback;
      let entry;
      try {
        const manifest = publications.get(provider)?.revision === revision ? publications.get(provider)
          : validatePublication(await readJson(path.join(root, provider, 'published', `${revision}.json`)), provider, revision);
        const sourceZ=overzoom?Math.min(tile.z,manifest.maxzoom):tile.z,scale=2**(tile.z-sourceZ);
        const sourceTile={z:sourceZ,x:Math.floor(tile.x/scale),y:Math.floor(tile.y/scale)};
        const {z,x,y}=sourceTile;
        if (z < manifest.minzoom || z > manifest.maxzoom) return { data: EMPTY, immutable: true };
        entry = await acquire(provider, manifest);
        const row = entry.query.get(z, x, 2 ** z - 1 - y);
        if (!row) return { data: EMPTY, immutable: true };
        const data = Buffer.from(row.tile_data);
        if (data.length < 33 || data.length > 1024 * 1024 || data.toString('hex', 0, 8) !== '89504e470d0a1a0a'
            || data.readUInt32BE(16) !== 256 || data.readUInt32BE(20) !== 256 || sha(data) !== row.tile_sha256) {
          throw new Error('Damaged relief tile');
        }
        return { data, immutable: true,...(overzoom?{sourceTile,coverageBounds:manifest.bounds}:{}) };
      } catch (error) { failed(key, error); return fallback; }
      finally { if (entry) release(entry); }
    },
    async close() {
      stopped = true; await pending;
      await Promise.allSettled([...databases.values()].map(entry => entry.ready));
      for (const entry of databases.values()) entry.db?.close();
      databases.clear();
    },
  };
}
module.exports = { createRelief, validatePublication, EMPTY };
