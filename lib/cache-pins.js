const fs = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const STUDY_ID = /^[a-z0-9-]{1,100}$/;
const DEFAULT_STUDY_CACHE_BYTES = 5 * 1024 ** 3;
const within = (file, root) => file.startsWith(root + path.sep);
const normalize = file => path.resolve(file.replace(/\.empty$/, ''));
const SOURCE_PREFIX = 'study-source/';
const INODE_KEY = /^[0-9]+:[0-9]+$/;

function studyTileIntersects(bounds, {z,x,y}) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) return false;
  [z,x,y]=[z,x,y].map(Number); const n=2**z;
  if(!Number.isInteger(z)||z<0||z>24||![x,y].every(value=>Number.isInteger(value)&&value>=0&&value<n))return false;
  const latitude=row=>Math.atan(Math.sinh(Math.PI*(1-2*row/n)))*180/Math.PI;
  return x/n*360-180<bounds[2] && (x+1)/n*360-180>bounds[0] && latitude(y)>bounds[1] && latitude(y+1)<bounds[3];
}

// Only server-resolved cache files enter this index. Requests supply a live
// study ID, never a path. References survive restarts; releasing one reference
// never removes the underlying tile or another study's reference.
async function createCachePins({ studiesDir, roots, liveStudyIds, isLiveStudy, studyOwner = () => null, allowanceFor = () => undefined }) {
  const allowed = [];
  for (const [id, root] of Object.entries(roots)) {
    if (!/^[a-z]+$/.test(id)) throw new Error('Invalid cache root identifier');
    const lexical = path.resolve(root);
    await fs.mkdir(lexical, { recursive: true });
    if (!(await fs.lstat(lexical)).isDirectory()) throw new Error('Cache root must be a directory');
    allowed.push({ id, lexical, real: await fs.realpath(lexical) });
  }
  allowed.sort((a, b) => b.lexical.length - a.lexical.length);
  const directory = path.join(studiesDir, '.cache-pins');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(directory)).isDirectory()) throw new Error('Study cache index must be a directory');
  const database = path.join(directory, 'pins.sqlite');
  for (const file of [database, database + '-wal', database + '-shm']) {
    const previous = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (previous && !previous.isFile()) throw new Error('Study cache index must be a regular file');
  }
  const db = new DatabaseSync(database);
  await fs.chmod(database, 0o600);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS pins (study_id TEXT NOT NULL, cache_key TEXT NOT NULL, PRIMARY KEY(study_id,cache_key)); CREATE INDEX IF NOT EXISTS pins_cache_key ON pins(cache_key)');
  // Keep the original pins schema: old deployments can still read tile refs.
  // Totals and refcounts make checking a new tile independent of study size.
  db.exec(`
    CREATE TABLE IF NOT EXISTS pin_sizes (cache_key TEXT PRIMARY KEY, bytes INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pin_studies (study_id TEXT PRIMARY KEY, owner TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS pin_studies_owner ON pin_studies(owner);
    CREATE TABLE IF NOT EXISTS pin_owner_keys (owner TEXT NOT NULL, cache_key TEXT NOT NULL, refs INTEGER NOT NULL, PRIMARY KEY(owner,cache_key));
    CREATE INDEX IF NOT EXISTS pin_owner_keys_cache_key ON pin_owner_keys(cache_key);
    CREATE TABLE IF NOT EXISTS pin_usage (owner TEXT PRIMARY KEY, bytes INTEGER NOT NULL);
  `);
  const insert = db.prepare('INSERT OR IGNORE INTO pins(study_id,cache_key) VALUES (?,?)');
  const find = db.prepare('SELECT 1 FROM pins WHERE cache_key=? LIMIT 1');
  const owned = db.prepare('SELECT 1 FROM pins WHERE study_id=? AND cache_key=?');
  const erase = db.prepare('DELETE FROM pins WHERE study_id=? AND cache_key=?');
  const keysForStudy = db.prepare('SELECT cache_key FROM pins WHERE study_id=?');
  const sourceKeysForStudy = db.prepare("SELECT cache_key FROM pins WHERE study_id=? AND cache_key LIKE 'study-source/%'");
  const studiesForKey = db.prepare('SELECT s.study_id,s.owner FROM pins p JOIN pin_studies s USING(study_id) WHERE p.cache_key=?');
  const bytesForStudy = db.prepare('SELECT p.cache_key AS key, z.bytes FROM pins p JOIN pin_sizes z USING(cache_key) WHERE p.study_id=?');
  const readSize = db.prepare('SELECT bytes FROM pin_sizes WHERE cache_key=?');
  const setSize = db.prepare('INSERT INTO pin_sizes VALUES (?,?) ON CONFLICT(cache_key) DO UPDATE SET bytes=excluded.bytes');
  const dropSize = db.prepare('DELETE FROM pin_sizes WHERE cache_key=?');
  const readOwner = db.prepare('SELECT owner FROM pin_studies WHERE study_id=?');
  const insertOwner = db.prepare('INSERT OR IGNORE INTO pin_studies VALUES (?,?)');
  const eraseOwner = db.prepare('DELETE FROM pin_studies WHERE study_id=?');
  const refs = db.prepare('SELECT refs FROM pin_owner_keys WHERE owner=? AND cache_key=?');
  const addRef = db.prepare('INSERT INTO pin_owner_keys VALUES (?,?,1) ON CONFLICT(owner,cache_key) DO UPDATE SET refs=refs+1');
  const dropRef = db.prepare('DELETE FROM pin_owner_keys WHERE owner=? AND cache_key=?');
  const decrementRef = db.prepare('UPDATE pin_owner_keys SET refs=refs-1 WHERE owner=? AND cache_key=?');
  const readUsage = db.prepare('SELECT bytes FROM pin_usage WHERE owner=?');
  const addUsage = db.prepare('INSERT INTO pin_usage VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET bytes=bytes+excluded.bytes');
  const adjustUsage = db.prepare('UPDATE pin_usage SET bytes=bytes+? WHERE owner IN (SELECT owner FROM pin_owner_keys WHERE cache_key=?)');
  const byStudy = db.prepare(`
    SELECT s.study_id AS id, COALESCE(SUM(z.bytes),0) AS bytes FROM pin_studies s
    LEFT JOIN pins p ON p.study_id=s.study_id LEFT JOIN pin_sizes z ON z.cache_key=p.cache_key
    WHERE s.owner=? GROUP BY s.study_id ORDER BY s.study_id
  `);
  const released = new Set();
  const generations = new Map();
  let closed = false;
  const live = id => !released.has(id) && STUDY_ID.test(id) && (isLiveStudy ? isLiveStudy(id) : (liveStudyIds?.() || []).includes(id));
  const ownerFor = id => studyOwner(id) || null;
  const limitFor = owner => {
    if (!owner) return null;
    const limit = allowanceFor(owner);
    return limit === null ? null : Number.isSafeInteger(limit) && limit >= 0 ? limit : DEFAULT_STUDY_CACHE_BYTES;
  };
  const used = owner => readUsage.get(owner)?.bytes ?? 0;
  function transaction(operation, { rejectFalse = false } = {}) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec(rejectFalse && result === false ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function accountSize(key, bytes) {
    const prior = readSize.get(key)?.bytes;
    if (prior === bytes) return;
    if (prior !== undefined) adjustUsage.run(bytes - prior, key);
    setSize.run(key, bytes);
  }
  function addPin(id, owner, key, bytes) {
    accountSize(key, bytes);
    if (!insert.run(id, key).changes || !owner) return;
    insertOwner.run(id, owner);
    if (!refs.get(owner, key)) addUsage.run(owner, bytes);
    addRef.run(owner, key);
  }
  function erasePin(id, owner, key) {
    if (!erase.run(id, key).changes) return;
    if (owner) {
      if (refs.get(owner, key)?.refs === 1) {
        dropRef.run(owner, key);
        addUsage.run(owner, -(readSize.get(key)?.bytes ?? 0));
      } else decrementRef.run(owner, key);
    }
    if (!find.get(key)) dropSize.run(key);
  }
  function clearStudy(studyId) {
    if (closed || typeof studyId !== 'string' || !STUDY_ID.test(studyId)) return;
    transaction(() => {
      const owner = readOwner.get(studyId)?.owner;
      for (const row of keysForStudy.all(studyId)) erasePin(studyId, owner, row.cache_key);
      eraseOwner.run(studyId);
    });
    generations.set(studyId, (generations.get(studyId) ?? 0) + 1);
  }
  function reconcileTileSize(key, bytes) {
    const prior = readSize.get(key)?.bytes ?? 0;
    if (bytes > prior) {
      // A mutable tile can grow when it refreshes. Owners who have no room for
      // the new bytes lose only this tile's protection, not the saved study.
      const privateRefs = studiesForKey.all(key);
      const over = new Set();
      for (const row of privateRefs) {
        const limit = limitFor(row.owner);
        if (limit !== null && used(row.owner) + bytes - prior > limit) over.add(row.owner);
      }
      for (const row of privateRefs) if (over.has(row.owner)) erasePin(row.study_id, row.owner, key);
    }
    if (find.get(key)) accountSize(key, bytes);
  }
  function key(file) {
    if (typeof file !== 'string' || file.includes('\0')) return null;
    const target = normalize(file), root = allowed.find(item => within(target, item.lexical) || within(target, item.real));
    if (!root) return null;
    const relative = path.relative(within(target, root.lexical) ? root.lexical : root.real, target);
    if (!relative || relative.split(path.sep).some(part => !part || part === '..' || part === '.') || relative.includes('\\')) return null;
    return { value: `${root.id}/${relative.split(path.sep).join('/')}`, target, root };
  }
  function validSavedKey(value) {
    if (typeof value !== 'string' || value.length > 4096 || value.includes('\\') || value.includes('\0')) return false;
    const [id, ...parts] = value.split('/');
    return allowed.some(root => root.id === id) && parts.length > 0 && parts.every(part => part && part !== '.' && part !== '..');
  }
  function savedEntry(value) {
    const [id, ...parts] = value.split('/');
    const root = allowed.find(item => item.id === id);
    return { root, target: path.join(root.lexical, ...parts) };
  }
  async function checkedFile(entry) {
    // An empty marker occupies the same logical cache key as a data file.
    for (const file of [entry.target, entry.target + '.empty']) {
      try {
        const info = await fs.lstat(file);
        if (!info.isFile()) return null;
        const real = await fs.realpath(file);
        return within(real, entry.root.real) ? { bytes: info.size } : null;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    // Unlimited public cases historically pinned planned download paths. Check
    // the nearest existing ancestor before allowing a missing path.
    let parent = path.dirname(entry.target);
    while (within(parent, entry.root.lexical) || within(parent, entry.root.real) ||
      parent === entry.root.lexical || parent === entry.root.real) {
      try {
        const info = await fs.lstat(parent);
        if (!info.isDirectory()) return null;
        const real = await fs.realpath(parent);
        return real === entry.root.real || within(real, entry.root.real) ? { bytes: 0, missing: true } : null;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      parent = path.dirname(parent);
    }
    return null;
  }
  // The handler has restored its cases and deletion journal before this runs.
  // Reconcile before starting any cache cleanup, including after an unclean exit.
  try {
    const startupIds = liveStudyIds ? new Set(liveStudyIds()) : null;
    const rows = db.prepare('SELECT study_id,cache_key FROM pins').all();
    const owners = new Map(), sizes = new Map(), invalid = [];
    for (const row of rows) {
      const {study_id:id, cache_key:key} = row;
      if ((startupIds && !startupIds.has(id)) || !live(id) || !validSavedKey(key)) { invalid.push(row); continue; }
      if (!owners.has(id)) owners.set(id, ownerFor(id));
      if (!sizes.has(key)) sizes.set(key, null);
    }
    // This is before the cache eviction controller starts. Read each existing
    // protected cache file once and preserve genuine old pins, even over quota.
    const keys = [...sizes.keys()];
    for (let index = 0; index < keys.length; index += 64) {
      await Promise.all(keys.slice(index, index + 64).map(async key => {
        sizes.set(key, await checkedFile(savedEntry(key)));
      }));
    }
    transaction(() => {
      db.exec('DELETE FROM pin_sizes; DELETE FROM pin_studies; DELETE FROM pin_owner_keys; DELETE FROM pin_usage');
      for (const row of invalid) erase.run(row.study_id, row.cache_key);
      for (const [id, owner] of owners) if (owner) insertOwner.run(id, owner);
      for (const row of rows) {
        const {study_id:id, cache_key:key} = row;
        if (owners.get(id) && (!sizes.get(key) || sizes.get(key).missing)) erase.run(id, key);
      }
      for (const [key, info] of sizes) if (info && !info.missing) setSize.run(key, info.bytes);
      db.exec(`
        INSERT INTO pin_owner_keys SELECT s.owner,p.cache_key,COUNT(*) FROM pin_studies s JOIN pins p USING(study_id) GROUP BY s.owner,p.cache_key;
        INSERT INTO pin_usage SELECT o.owner,COALESCE(SUM(z.bytes),0) FROM pin_owner_keys o LEFT JOIN pin_sizes z USING(cache_key) GROUP BY o.owner;
      `);
    });
  } catch (error) { db.close(); throw error; }
  return {
    has(file) { const entry = !closed && key(file); return !!(entry && find.get(entry.value)); },
    async pin(studyId, file) {
      if (closed || typeof studyId !== 'string' || !live(studyId)) return false;
      const entry = key(file); if (!entry) return false;
      const owner = ownerFor(studyId);
      const generation = generations.get(studyId);
      const info = await checkedFile(entry);
      if (closed || !live(studyId) || generations.get(studyId) !== generation ||
        owner !== ownerFor(studyId) || !info || (owner && info.missing)) return false;
      return transaction(() => {
        const current = readOwner.get(studyId)?.owner;
        if (current && current !== owner) return false;
        // Cache refresh can change the real length of a previously pinned tile.
        if (find.get(entry.value)) reconcileTileSize(entry.value, info.bytes);
        if (owned.get(studyId, entry.value)) return true;
        const limit = limitFor(owner);
        if (limit !== null && !refs.get(owner, entry.value) && used(owner) + info.bytes > limit) return false;
        addPin(studyId, owner, entry.value, info.bytes);
        return true;
      });
    },
    async refresh(file) {
      const entry = !closed && key(file);
      if (!entry || !find.get(entry.value)) return;
      const info = await checkedFile(entry);
      if (info && !closed) transaction(() => reconcileTileSize(entry.value, info.bytes));
    },
    // Raw terrain/water sources are protected by filesystem hardlinks rather
    // than has(). The trusted route job admission path supplies their inodes.
    // Startup reconstructs these references from the restored study jobs.
    setStudySources(studyId, descriptors, { restore = false } = {}) {
      if (closed || typeof studyId !== 'string' || !live(studyId)) return false;
      const owner = ownerFor(studyId);
      const next = new Map();
      for (const descriptor of descriptors) {
        const {key, bytes} = descriptor;
        if (typeof key !== 'string' || !INODE_KEY.test(key) || !Number.isSafeInteger(bytes) || bytes < 0) throw new Error('Invalid retained study source');
        const qualified = SOURCE_PREFIX + key;
        if (next.has(qualified) && next.get(qualified) !== bytes) throw new Error('Inconsistent retained study source size');
        next.set(qualified, bytes);
      }
      return transaction(() => {
        const current = readOwner.get(studyId)?.owner;
        if (current && current !== owner) return false;
        const before = used(owner);
        for (const row of sourceKeysForStudy.all(studyId)) if (!next.has(row.cache_key)) erasePin(studyId, owner, row.cache_key);
        for (const [key, bytes] of next) addPin(studyId, owner, key, bytes);
        const limit = limitFor(owner);
        return restore || limit === null || used(owner) <= Math.max(before, limit);
      }, { rejectFalse: true });
    },
    usage(owner) {
      if (closed) throw new Error('Study cache index is closed');
      return { usedBytes: used(owner), limitBytes: limitFor(owner), studies: byStudy.all(owner).map(row => ({...row})) };
    },
    publicUsage(studyIds) {
      if (closed) throw new Error('Study cache index is closed');
      const shared=new Map(), studies=[];
      for (const id of new Set(studyIds)) {
        if (!live(id) || ownerFor(id)) continue;
        let bytes=0;
        for (const row of bytesForStudy.all(id)) {
          shared.set(row.key,row.bytes);
          bytes+=row.bytes;
        }
        studies.push({id,bytes});
      }
      return {usedBytes:[...shared.values()].reduce((sum,bytes)=>sum+bytes,0),studies};
    },
    clearStudy,
    release(studyId) {
      if (closed || typeof studyId !== 'string' || !STUDY_ID.test(studyId)) return;
      clearStudy(studyId);
      released.add(studyId);
    },
    close() { if (!closed) { closed = true; db.close(); } },
  };
}
module.exports = { createCachePins, studyTileIntersects, DEFAULT_STUDY_CACHE_BYTES };
