const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');

const IDS = ['nswArchives', 'nswPrepared', 'nswPublished', 'nswWork', 'nswOther', 'routingStudies'];
const inside = (file, root) => file === root || file.startsWith(root + path.sep);

// Read-only, infrequent inventory. Status requests only read the cached result;
// they never start filesystem work. These files are not managed cache entries.
function createDataStorage(config, { autoStart = true, intervalMs = 300000, maxEntries = 250000,
  maxDurationMs = 30000, maxDepth = 32, maxHardlinks = 20000, now = Date.now,
  io = fs, yieldWork = () => pause(5), managedRoots = [] } = {}) {
  const nsw = path.resolve(config.nswContoursDir || path.join(config.dataDir, 'contours/nsw'));
  const studies = path.resolve(config.routeStudiesDir || path.join(config.dataDir, 'routing/studies'));
  const cacheRoots = [...managedRoots, ...[config.vectorDir, config.rasterDir, config.resourceDir]
    .filter(Boolean).map(root => path.join(root, 'v2'))].map(root => path.resolve(root));
  const overlap = (roots, caches) => roots.some(root => caches.some(cache => inside(root, cache) || inside(cache, root)));
  let state = { categories: Object.fromEntries(IDS.map(id => [id, null])), bytes: null, complete: false,
    measuredAt: null, limited: false, readFailed: false, skippedSymlinks: 0, overlapsCache: overlap([nsw, studies], cacheRoots) };
  let running, timer, closed = false;

  async function measure() {
    const started = now(), values = Object.fromEntries(IDS.map(id => [id, 0]));
    const links = new Set();
    let entries = 0, limited = false, readFailed = false, skippedSymlinks = 0;
    function stopped() {
      if (entries >= maxEntries || now() - started >= maxDurationMs) limited = true;
      return closed || limited;
    }
    async function canonical(root, retained = true) {
      if (stopped()) return;
      try {
        if (retained && (await io.lstat(root)).isSymbolicLink()) { skippedSymlinks++; return; }
        return await io.realpath(root);
      } catch (error) {
        if (error.code === 'ENOENT') return root;
        readFailed = true;
      }
    }
    // Canonicalize configured ancestors as well: two differently named roots
    // can refer to the same directory through an administrator's symlink.
    const realNsw = await canonical(nsw), realStudies = await canonical(studies), realCaches = [];
    for (const root of cacheRoots) { const real = await canonical(root, false); if (real) realCaches.push(real); }
    const categories = [
      ...(realNsw ? [['nswArchives', path.join(realNsw, 'archives')], ['nswPrepared', path.join(realNsw, 'prepared')],
        ['nswPublished', path.join(realNsw, 'published')], ['nswWork', path.join(realNsw, 'work')], ['nswOther', realNsw]] : []),
      ...(realStudies ? [['routingStudies', realStudies]] : []),
    ].sort((a, b) => b[1].length - a[1].length);
    const candidates = [...new Set([realNsw, realStudies].filter(Boolean))];
    const roots = candidates.filter(root => !candidates.some(other => other !== root && inside(root, other)));
    const overlapsCache = overlap(roots, realCaches);
    async function walk(file, depth = 0) {
      if (stopped()) return;
      if (depth > maxDepth) { limited = true; return; }
      entries++;
      if (entries % 128 === 0) { await yieldWork(); if (stopped()) return; }
      let info;
      try { info = await io.lstat(file); }
      catch (error) { if (error.code !== 'ENOENT') readFailed = true; return; }
      if (info.isSymbolicLink()) { skippedSymlinks++; return; }
      if (info.isFile()) {
        if (info.nlink > 1) {
          const key = `${info.dev}:${info.ino}`;
          if (links.has(key)) return;
          if (links.size >= maxHardlinks) { limited = true; return; }
          links.add(key);
        }
        const category = categories.find(([, root]) => inside(file, root));
        if (category) values[category[0]] += info.size;
      } else if (info.isDirectory()) {
        try {
          // opendir streams entries instead of allocating a whole directory list.
          const directory = await io.opendir(file);
          for await (const entry of directory) {
            if (stopped()) break;
            await walk(path.join(file, entry.name), depth + 1);
          }
        } catch (error) { if (error.code !== 'ENOENT') readFailed = true; }
      }
    }
    for (const root of roots) await walk(root);
    if (!closed) state = { categories: values, bytes: Object.values(values).reduce((a, b) => a + b, 0),
      complete: !limited && !readFailed && !skippedSymlinks, measuredAt: new Date(now()).toISOString(),
      limited, readFailed, skippedSymlinks, overlapsCache };
  }
  function scan() {
    if (closed) return Promise.resolve();
    if (running) return running;
    clearTimeout(timer);
    running = measure().finally(() => {
      running = undefined;
      if (!closed && autoStart) { timer = setTimeout(scan, intervalMs); timer.unref?.(); }
    });
    return running;
  }
  if (autoStart) { timer = setTimeout(scan, 0); timer.unref?.(); }
  return {
    get stats() { return { ...state, categories: { ...state.categories }, running: !!running }; },
    scan,
    async close() { closed = true; clearTimeout(timer); await running; },
  };
}

module.exports = { createDataStorage };
