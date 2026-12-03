const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const HASH = /^[a-f0-9]{64}$/;
const regular = async file => {
  try { const info = await fsp.lstat(file); return info.isFile() ? info : null; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};

// Python acquisition and cache eviction use the same short SQLite transaction.
// The pool owns one hardlink; study-owned links are persistent eviction pins.
function createStudySourceCache(root, { ttl = 0 } = {}) {
  root = path.resolve(root);
  const objects = path.join(root, 'objects'), keys = path.join(root, 'keys');
  async function safeDirectories() {
    for (const directory of [root, objects, keys]) {
      try { if (!(await fsp.lstat(directory)).isDirectory()) throw new Error('Invalid study source cache directory'); }
      catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    }
    return true;
  }
  async function keyObject(file) {
    const info = await regular(file);
    if (!info || info.size > 65536) return null;
    let value;
    try { value = JSON.parse(await fsp.readFile(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
    return value?.version === 1 && HASH.test(value.sha256) ? path.join(objects, `${value.sha256}.blob`) : null;
  }
  async function scan(visit, { expiry = false, now = Date.now() } = {}) {
    let bytes = 0, pinnedBytes = 0, files = 0;
    if (!await safeDirectories()) return { bytes, pinnedBytes, files };
    for (const [directory, suffix] of [[objects, '.blob'], [keys, '.json']]) {
      const entries = await fsp.opendir(directory);
      for await (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(suffix) || !HASH.test(entry.name.slice(0, -suffix.length))) continue;
        const file = path.join(directory, entry.name), info = await regular(file);
        if (!info) continue;
        bytes += info.size; files++;
        const object = suffix === '.blob' ? file : await keyObject(file);
        const source = object === file ? info : object && await regular(object);
        if (source?.nlink > 1) { pinnedBytes += info.size; continue; }
        visit({ file, size: info.size, ino: info.ino, dev: info.dev, mtimeMs: info.mtimeMs,
          expired: !!(expiry && ttl && now - info.mtimeMs > ttl) });
      }
    }
    // The small transaction journal is infrastructure, never an eviction target.
    for (const name of ['pool.sqlite', 'pool.sqlite-journal', 'pool.sqlite-wal', 'pool.sqlite-shm']) {
      const info = await regular(path.join(root, name));
      if (info) { bytes += info.size; files++; }
    }
    return { bytes, pinnedBytes, files };
  }
  async function evict(item) {
    const directory = path.dirname(item.file), name = path.basename(item.file);
    const suffix = directory === objects ? '.blob' : directory === keys ? '.json' : null;
    if (!suffix || !name.endsWith(suffix) || !HASH.test(name.slice(0, -suffix.length)) || !await safeDirectories()) return null;
    const database = path.join(root, 'pool.sqlite');
    const databaseInfo = await regular(database);
    if (!databaseInfo) return null;
    let db, transaction = false;
    try {
      db = new DatabaseSync(database);
      db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE'); transaction = true;
      // No awaits while owning the lock: a worker cannot add a study reference
      // between this final link-count check and unlink.
      const info = fs.lstatSync(item.file);
      if (!info.isFile() || info.ino !== item.ino || info.mtimeMs !== item.mtimeMs || info.nlink > 1) return null;
      if (suffix === '.json') {
        let value;
        if (info.size <= 65536) try { value = JSON.parse(fs.readFileSync(item.file, 'utf8')); } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
        if (value?.version === 1 && HASH.test(value.sha256)) {
          try { if (fs.lstatSync(path.join(objects, `${value.sha256}.blob`)).nlink > 1) return null; }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
      }
      fs.unlinkSync(item.file);
      return { bytes: info.size, files: 1 };
    } catch (error) {
      if (error.code === 'ENOENT' || error.errcode === 5 || /database is locked/i.test(error.message)) return null;
      throw error;
    } finally {
      if (transaction) db.exec('COMMIT');
      db?.close();
    }
  }
  return { id: 'study-sources', root, scan, evict };
}
module.exports = { createStudySourceCache };
