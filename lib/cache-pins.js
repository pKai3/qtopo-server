const fs = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const STUDY_ID = /^[a-z0-9-]{1,100}$/;
const within = (file, root) => file.startsWith(root + path.sep);
const normalize = file => path.resolve(file.replace(/\.empty$/, ''));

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
async function createCachePins({ studiesDir, roots, liveStudyIds, isLiveStudy }) {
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
  const insert = db.prepare('INSERT OR IGNORE INTO pins(study_id,cache_key) VALUES (?,?)');
  const find = db.prepare('SELECT 1 FROM pins WHERE cache_key=? LIMIT 1');
  const owned = db.prepare('SELECT 1 FROM pins WHERE study_id=? AND cache_key=?');
  const remove = db.prepare('DELETE FROM pins WHERE study_id=?');
  const released = new Set();
  let closed = false;
  const live = id => !released.has(id) && STUDY_ID.test(id) && (isLiveStudy ? isLiveStudy(id) : (liveStudyIds?.() || []).includes(id));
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
  // The handler has restored its cases and deletion journal before this runs.
  // Reconcile before starting any cache cleanup, including after an unclean exit.
  db.exec('BEGIN IMMEDIATE');
  try {
    const startupIds = liveStudyIds ? new Set(liveStudyIds()) : null;
    const erase = db.prepare('DELETE FROM pins WHERE study_id=? AND cache_key=?');
    for (const row of db.prepare('SELECT study_id,cache_key FROM pins').iterate()) {
      if (!(startupIds ? startupIds.has(row.study_id) : live(row.study_id)) || !validSavedKey(row.cache_key)) erase.run(row.study_id, row.cache_key);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); db.close(); throw error; }
  return {
    has(file) { const entry = !closed && key(file); return !!(entry && find.get(entry.value)); },
    async pin(studyId, file) {
      if (closed || typeof studyId !== 'string' || !live(studyId)) return false;
      const entry = key(file); if (!entry) return false;
      if (owned.get(studyId, entry.value)) return true;
      // Files may be pinned before their download creates the final path. The
      // nearest existing ancestor must still be inside the configured root.
      let parent = entry.target;
      while (true) {
        try {
          const info = await fs.lstat(parent);
          if (info.isSymbolicLink()) return false;
          const real = await fs.realpath(parent);
          if (real !== entry.root.real && !within(real, entry.root.real)) return false;
          break;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          const next = path.dirname(parent); if (next === parent) return false; parent = next;
        }
      }
      if (closed || !live(studyId)) return false;
      insert.run(studyId, entry.value);
      return true;
    },
    release(studyId) {
      if (closed || typeof studyId !== 'string' || !STUDY_ID.test(studyId)) return;
      released.add(studyId); remove.run(studyId);
    },
    close() { if (!closed) { closed = true; db.close(); } },
  };
}
module.exports = { createCachePins, studyTileIntersects };
