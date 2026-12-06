const fs = require('node:fs/promises');
const path = require('node:path');
const { createCacheFiles } = require('./cache-files');

// A bounded max-heap retains the oldest candidates without indexing the whole
// cache in memory. Expired entries sort before otherwise usable old entries.
function candidates(limit = 4096) {
  const heap = [];
  const compare = (a, b) => Number(b.expired) - Number(a.expired) || a.mtimeMs - b.mtimeMs || a.file.localeCompare(b.file);
  return {
    add(item) {
      if (heap.length < limit) {
        let i = heap.push(item) - 1;
        while (i && compare(heap[i], heap[(i - 1) >> 1]) > 0) {
          const parent = (i - 1) >> 1;
          [heap[i], heap[parent]] = [heap[parent], heap[i]]; i = parent;
        }
      } else if (compare(item, heap[0]) < 0) {
        heap[0] = item;
        let i = 0;
        while (i * 2 + 1 < heap.length) {
          let child = i * 2 + 1;
          if (child + 1 < heap.length && compare(heap[child + 1], heap[child]) > 0) child++;
          if (compare(heap[i], heap[child]) >= 0) break;
          [heap[i], heap[child]] = [heap[child], heap[i]]; i = child;
        }
      }
    },
    sorted: () => heap.sort(compare),
  };
}

// This is intentionally narrower than the pressure cleaner: only known XYZ
// browsing tile layouts. Sprite/font JSON, raw sources and unknown layouts
// remain untouched even when someone places them inside a configured root.
const BROWSING_PROVIDERS = new Set(['auto','qld','nsw','nsw-topo','vic','canada','world','world-contours','world-hillshade','tas-topo','sa-topo']);
function isBrowsingTile(relative, kind) {
  const match = /^(.*)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.(png|jpg|pbf|image)(\.empty)?$/.exec(relative);
  if (!match) return false;
  const [, prefix, z, x, y, type, sidecar] = match;
  if (+z > 23 || +x >= 2 ** +z || +y >= 2 ** +z || sidecar && type !== 'png') return false;
  const [provider, version, extra] = prefix.split('/');
  const recipe = !extra && BROWSING_PROVIDERS.has(provider) && /^[a-f0-9]{12,64}$/.test(version||'');
  if (kind === 'vector') return recipe && type === 'pbf';
  if (kind === 'raster') return recipe && type === 'png';
  if (kind !== 'resource') return false;
  return type === 'image' && (recipe || prefix === 'mapterhorn' || /^satellite\/[a-z0-9-]+\/[a-f0-9]{12,64}$/.test(prefix))
    || type === 'pbf' && /^backroad-status(?:\/[a-z0-9-]+)?$/.test(prefix)
    || type === 'jpg' && prefix === 'light-hillshade/source'
    || type === 'png' && (prefix === 'light-hillshade/shadows-v3'
      || /^(?:strava|satellite\/copernicus-environment)\/[a-f0-9]{12,64}$/.test(prefix));
}

function createCacheStorage(config, logger, { files = createCacheFiles(), stores = [], statfs = fs.statfs, now = Date.now, autoStart = true } = {}) {
  const configuredRoots = [
    [config.vectorDir, config.vectorTTL], [config.rasterDir, config.rasterTTL], [config.resourceDir, config.resourceTTL],
  ].map(([root, ttl]) => ({ root: path.join(root, 'v2'), ttl }));
  const uniqueRoots = new Map();
  for (const entry of configuredRoots) {
    const previous = uniqueRoots.get(entry.root);
    if (previous) previous.ttl = Math.min(previous.ttl || Infinity, entry.ttl || Infinity);
    else uniqueRoots.set(entry.root, entry);
  }
  const roots = [...uniqueRoots.values()].sort((a, b) => b.root.length - a.root.length);
  const satelliteMetadataRoot = path.join(config.resourceDir, 'v2', 'satellite', 'copernicus');
  const managedFile = file => /(?:\.(?:png|jpg|pbf|image|empty|tmp)$|^tilemap\.json$|^sprite(?:@2x)?\.json$)/.test(path.basename(file))
    // These are generated service responses, not editable application metadata.
    || /^[a-f0-9]+\/(?:layers|acquisition)\.json$/.test(path.relative(satelliteMetadataRoot, file).split(path.sep).join('/'));
  const maxBytes = config.cacheMaxBytes ?? 10 * 1024 ** 3;
  const minFreeBytes = config.cacheMinFreeBytes ?? 5 * 1024 ** 3;
  const enabled = !!(maxBytes || minFreeBytes || config.cleanupInterval);
  const state = { enabled, cacheBytes: 0, pinnedBytes: 0, sourcePoolBytes: 0, sourcePoolPinnedBytes: 0, maxBytes, minFreeBytes, freeBytes: null, files: 0,
    running: false, pressure: false, blocked: false, readFailed: false, removed: 0, reclaimedBytes: 0, lastScanAt: null };
  const purgeRoots = [['vector', config.vectorDir], ['raster', config.rasterDir], ['resource', config.resourceDir]]
    .map(([kind, root]) => ({ kind, root: path.resolve(root, 'v2') }));
  const purgeKinds = new Map();
  for(const {kind,root} of purgeRoots){
    if(!purgeKinds.has(root))purgeKinds.set(root,[]);
    purgeKinds.get(root).push(kind);
  }
  const protectedRoots = [config.routeReviewDataDir, config.routeStudiesDir, config.routeStudyCacheDir, config.styleDir, config.reliefDir,
    config.nswContoursDir, config.dataDir && path.join(config.dataDir, 'accounts'), ...stores.map(store => store.root)]
    .filter(Boolean).map(root => path.resolve(root));
  const protectedPath = file => protectedRoots.some(root => file === root || file.startsWith(root + path.sep));
  const lstat = file => fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  const physical = file => fs.realpath(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  const unlink = file => fs.unlink(file).then(() => true).catch(error => { if (error.code !== 'ENOENT') throw error; return false; });
  let purge = { phase: 'idle', removed: 0, bytes: 0, skipped: 0 }, purgeWork;
  let running, usageWork, closed = false, wakeTimer, timer, writes = 0, lastExpiry = -Infinity, lastWarning;
  let headroomBytes = 0, purgeableBytes = 0, usageStale = false, usageReadFailed = false, usageAttemptedAt = -Infinity;
  let devices = new Map();
  async function disks() {
    const result = new Map();
    for (const entry of [...roots, ...stores]) {
      let info;
      try { info = await fs.lstat(entry.root); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (!info.isDirectory()) throw new Error('Cache root must be a directory, not a symlink');
      if (!result.has(info.dev)) {
        const disk = await statfs(entry.root);
        const free = Number(disk.bavail) * Number(disk.bsize);
        if (!Number.isFinite(free) || free < 0) throw new Error('Invalid free disk space reading');
        result.set(info.dev, { root: entry.root, free });
      }
    }
    devices = result;
    state.freeBytes = result.size ? Math.min(...[...result.values()].map(disk => disk.free)) : null;
  }
  const budgetBytes = () => Math.max(0, state.cacheBytes - state.pinnedBytes);
  const snapshot = () => ({ ...state, evictableBytes: budgetBytes() });
  const overLimit = () => !!((maxBytes && budgetBytes() > maxBytes) || (minFreeBytes && [...devices.values()].some(disk => disk.free < minFreeBytes)));
  async function scan(expiry) {
    const oldest = candidates(), byDevice = new Map(), startedWrites = writes;
    const visited = new Set();
    let total = 0, pinned = 0, count = 0, expired = 0, browsing = 0, sourcePoolBytes = 0, sourcePoolPinnedBytes = 0;
    async function walk(dir, ttl, root, kinds) {
      if (visited.has(dir)) return;
      visited.add(dir);
      let directory;
      try {
        if (!(await fs.lstat(dir)).isDirectory()) return;
        directory = await fs.opendir(dir);
      } catch (error) { if (error.code === 'ENOENT') return; throw error; }
      for await (const entry of directory) {
        if (closed) return;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) { await walk(file, ttl, root, kinds); continue; }
        if (!entry.isFile() || !managedFile(file)) continue;
        try {
          const info = await fs.lstat(file);
          if (!info.isFile()) continue;
          let size = info.size, empty = !size, marker = null;
          if (entry.name.endsWith('.empty')) {
            if ((await fs.lstat(file.slice(0, -6)).catch(error => { if (error.code !== 'ENOENT') throw error; }))?.isFile()) continue;
          }
          if (entry.name.endsWith('.png')) {
            marker = await fs.lstat(file + '.empty').catch(error => { if (error.code !== 'ENOENT') throw error; });
            if (marker?.isFile()) { empty = true; size += marker.size; }
          }
          total += size; count++;
          if (files.pinned?.(file)) { pinned += size; continue; }
          const available = !files.busy(file);
          const purgeable = !!kinds.length && available && info.nlink===1 && (!marker || marker.isFile()&&marker.nlink===1)
            && kinds.some(kind=>isBrowsingTile(path.relative(root,file),kind)) && !protectedPath(path.resolve(file));
          if(purgeable)browsing+=size;
          const temporary = /\.(tmp|empty)$/.test(entry.name);
          const age = now() - info.mtimeMs;
          if (temporary && age <= 3600000) continue;
          const lifetime = temporary ? 3600000 : empty ? config.emptyTTL : ttl;
          const item = { file, size, purgeable, ino: info.ino, dev: info.dev, mtimeMs: info.mtimeMs,
            expired: !!(expiry && lifetime && age > lifetime) };
          if (!available) continue;
          if (item.expired) expired++;
          oldest.add(item);
          if (!byDevice.has(item.dev)) byDevice.set(item.dev, candidates());
          byDevice.get(item.dev).add(item);
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
    for (const { root, ttl } of roots) {
      const absolute=path.resolve(root);
      const safe=await physical(absolute)===absolute;
      await walk(root, ttl, absolute, safe?purgeKinds.get(absolute)??[]:[]);
    }
    // Structured caches contribute indivisible entries to the same oldest-first
    // budget. Their adapters protect active work and maintain their own indexes.
    for (const store of stores) {
      const usage = await store.scan(item => {
        oldest.add({...item, store});
        if (!byDevice.has(item.dev)) byDevice.set(item.dev, candidates());
        byDevice.get(item.dev).add({...item, store});
        if (item.expired) expired++;
      }, {expiry, now: now()});
      total += usage.bytes; pinned += usage.pinnedBytes || 0; count += usage.files;
      if (store.id === 'study-sources') { sourcePoolBytes += usage.bytes; sourcePoolPinnedBytes += usage.pinnedBytes || 0; }
    }
    // Writes concurrent with scanning can be counted twice; this conservative
    // estimate is corrected by the next scan, never used to evict a new file.
    state.cacheBytes = total + writes - startedWrites; state.pinnedBytes = pinned; state.files = count;
    state.sourcePoolBytes=sourcePoolBytes;state.sourcePoolPinnedBytes=sourcePoolPinnedBytes;
    purgeableBytes=browsing;usageStale=false;usageReadFailed=false;
    // A full disk must be able to reclaim its own files even if all globally
    // oldest files happen to live on a different, spacious filesystem.
    const items = [...new Map([...oldest.sorted(), ...[...byDevice.values()].flatMap(heap => heap.sorted())]
      .map(item => [item.file, item])).values()].sort((a, b) => Number(b.expired) - Number(a.expired) || a.mtimeMs - b.mtimeMs || a.file.localeCompare(b.file));
    return { items, expired };
  }
  async function maintain() {
    state.running = true;
    const beforeRemoved = state.removed, beforeBytes = state.reclaimedBytes;
    const expiry = !!config.cleanupInterval && now() - lastExpiry >= config.cleanupInterval;
    let targetBytes, targetFree;
    try {
      await disks();
      while (!closed) {
        const found = await scan(expiry);
        if (targetBytes === undefined) {
          targetBytes = maxBytes && budgetBytes() > maxBytes ? maxBytes * 0.9 : maxBytes;
          targetFree = new Map([...devices].map(([dev, disk]) => [dev,
            minFreeBytes && disk.free < minFreeBytes ? minFreeBytes * 1.1 : minFreeBytes]));
        }
        let removed = 0;
        for (const item of found.items) {
          if (closed) break;
          const needsSpace = (maxBytes && budgetBytes() > Math.max(0,targetBytes-headroomBytes)) ||
            (minFreeBytes && devices.get(item.dev)?.free < targetFree.get(item.dev)+headroomBytes);
          if (!item.expired && !needsSpace) continue;
          if (item.store) {
            const reclaimed = await item.store.evict(item);
            if (reclaimed) {
              state.cacheBytes = Math.max(0, state.cacheBytes - reclaimed.bytes);
              if (item.store.id === 'study-sources') state.sourcePoolBytes = Math.max(0, state.sourcePoolBytes - reclaimed.bytes);
              state.files -= reclaimed.files; state.removed++; removed++;
              state.reclaimedBytes += reclaimed.bytes;
              if (item.expired) found.expired--;
              const disk = devices.get(item.dev); if (disk) disk.free += reclaimed.bytes;
            }
            continue;
          }
          await files.evict(item.file, async () => {
            const current = await fs.lstat(item.file).catch(error => { if (error.code !== 'ENOENT') throw error; });
            // A tile refreshed since the scan is no longer an old candidate.
            if (!current?.isFile() || current.ino !== item.ino || current.mtimeMs !== item.mtimeMs) return;
            await fs.unlink(item.file);
            if (item.file.endsWith('.png')) await fs.rm(item.file + '.empty', { force: true });
            state.cacheBytes = Math.max(0, state.cacheBytes - item.size); state.files--;
            if(item.purgeable)purgeableBytes=Math.max(0,purgeableBytes-item.size);
            state.removed++; state.reclaimedBytes += item.size; removed++;
            if (item.expired) found.expired--;
            const disk = devices.get(item.dev);
            if (disk) disk.free += item.size;
          });
        }
        await disks(); // Open files or other processes may consume freed space.
        const needsMore = (maxBytes && budgetBytes() > Math.max(0,targetBytes-headroomBytes)) ||
          (minFreeBytes && [...devices].some(([dev, disk]) => disk.free < targetFree.get(dev)+headroomBytes));
        if ((!needsMore && !found.expired) || !removed) break;
      }
      state.lastScanAt = new Date(now()).toISOString();
      state.readFailed = false; state.pressure = overLimit(); state.blocked = state.pressure;
      if (expiry) lastExpiry = now();
      if (state.removed > beforeRemoved) logger?.log('STORAGE', `Removed ${state.removed - beforeRemoved} cached files, reclaimed ${state.reclaimedBytes - beforeBytes} bytes.`);
      if (state.blocked && lastWarning !== 'pressure') logger?.warn('STORAGE', 'Cache storage limits remain exceeded; active files and non-cache data are protected.');
      lastWarning = state.blocked ? 'pressure' : null;
    } catch (error) {
      state.readFailed = true; state.blocked = true; usageReadFailed=true;usageAttemptedAt=now();
      if (lastWarning !== error.message) logger?.err('STORAGE', error.message);
      lastWarning = error.message;
    } finally { state.running = false; }
    return snapshot();
  }
  async function purgeBrowsingTiles(current, started) {
    const visited = new Set();
    async function walk(dir, root) {
      if (closed || visited.has(dir) || protectedPath(dir)) return;
      visited.add(dir);
      if (!(await lstat(dir))?.isDirectory() || await physical(dir) !== dir) return;
      let directory;
      try { directory = await fs.opendir(dir); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      for await (const entry of directory) {
        if (closed) return;
        const file = path.join(dir, entry.name);
        if (protectedPath(file)) continue;
        if (entry.isDirectory()) { await walk(file, root); continue; }
        if (!entry.isFile() || !root.kinds.some(kind => isBrowsingTile(path.relative(root.root, file), kind))) continue;
        const before = await lstat(file);
        // A hard-linked asset may also back a retained study source. Ignore it
        // and anything refreshed after the administrator requested the purge.
        if (!before?.isFile() || before.nlink !== 1 || Math.max(before.ctimeMs, before.mtimeMs) > started) continue;
        const removed = await files.evict(file, async () => {
          if (closed || await physical(dir) !== dir) return;
          const info = await lstat(file);
          if (!info?.isFile() || info.nlink !== 1 || info.dev !== before.dev || info.ino !== before.ino
            || info.mtimeMs !== before.mtimeMs || info.ctimeMs !== before.ctimeMs) return;
          // PNGs and their emptiness marker share one lease. Do not purge a
          // marker for a current tile by itself, or split a protected pair.
          const marker = file.endsWith('.png') ? await lstat(file + '.empty') : null;
          if (marker && (!marker.isFile() || marker.nlink !== 1 || Math.max(marker.ctimeMs, marker.mtimeMs) > started)) return;
          if (file.endsWith('.png.empty') && (await lstat(file.slice(0, -6)))) return;
          if (!await unlink(file)) return;
          current.removed++; current.bytes += info.size;
          state.cacheBytes = Math.max(0, state.cacheBytes - info.size); state.files = Math.max(0, state.files - 1);
          if (marker && await unlink(file + '.empty')) {
            current.removed++; current.bytes += marker.size;
            state.cacheBytes = Math.max(0, state.cacheBytes - marker.size);
          }
        });
        if (!removed) current.skipped++;
      }
    }
    const byRoot = new Map();
    for (const {kind, root} of purgeRoots) {
      if (!byRoot.has(root)) byRoot.set(root, {root, kinds:[]});
      byRoot.get(root).kinds.push(kind);
    }
    for (const root of [...byRoot.values()].sort((a,b)=>b.root.length-a.root.length)) await walk(root.root, root);
  }
  function startPurge() {
    if (closed) throw Object.assign(new Error('The server is shutting down.'), {status:503});
    if (purgeWork) throw Object.assign(new Error('A browsing cache purge is already running.'), {status:409});
    const started = Date.now(), current = purge = {phase:'queued', startedAt:new Date(started).toISOString(), removed:0, bytes:0, skipped:0};
    const older = running??usageWork;
    purgeWork = Promise.resolve().then(async()=>{
      await older;
      if (!closed) {
        current.phase = 'running';
        await purgeBrowsingTiles(current, started);
      }
      current.phase = closed ? 'stopped' : 'done';
      logger?.log('STORAGE', `Browsing cache purge ${current.phase}: ${current.removed} files, ${current.bytes} bytes; pinned and in-use files retained.`);
    }).catch(error=>{
      current.phase='error';
      logger?.err('STORAGE', 'Browsing cache purge could not finish: '+error.message);
    }).finally(()=>{
      current.finishedAt=new Date().toISOString();
      usageStale=true;usageAttemptedAt=-Infinity;
      purgeWork=null;
    });
    return {...current};
  }
  // On-demand usage reads never invoke the eviction policy. Share the normal
  // maintenance lock and use its snapshot when fresh, including while polling.
  function browsingUsage() {
    const cooldown=config.cacheCheckIntervalMs??30000;
    const measuredAt=state.lastScanAt;
    const old=usageReadFailed||!measuredAt||now()-Date.parse(measuredAt)>=cooldown;
    if(!closed&&!running&&!usageWork&&!purgeWork&&(usageStale||old)&&now()-usageAttemptedAt>=cooldown){
      usageAttemptedAt=now();
      usageWork=Promise.resolve().then(()=>scan(false)).then(()=>{
        if(!closed)state.lastScanAt=new Date(now()).toISOString();
      }).catch(error=>{
        usageReadFailed=true;usageStale=false;
        logger?.err('STORAGE','Could not measure browsing cache: '+error.message);
      }).finally(()=>{usageWork=null;});
    }
    return {phase:running||usageWork||purgeWork?'scanning':usageReadFailed?'unavailable':measuredAt?'ready':'unavailable',
      limitBytes:maxBytes||null,measuredAt,
      usedBytes:measuredAt?budgetBytes():null,protectedBytes:measuredAt?state.pinnedBytes:null,purgeableBytes:measuredAt?purgeableBytes:null};
  }
  function check(options = {}) {
    if (closed || !enabled) return Promise.resolve(snapshot());
    if (purgeWork) return purgeWork.then(() => check(options));
    if (usageWork) return usageWork.then(() => check(options));
    if(Number.isFinite(options.headroomBytes)&&options.headroomBytes>0)headroomBytes=Math.max(headroomBytes,options.headroomBytes);
    if (!running) running = maintain().finally(() => { running = null; headroomBytes=0; });
    return running;
  }
  function wake() {
    if (closed || wakeTimer || running || purgeWork) return;
    wakeTimer = setTimeout(() => { wakeTimer = null; check(); }, 1000); wakeTimer.unref();
  }
  async function probe() {
    if (closed || running || usageWork || purgeWork) return;
    try {
      await disks(); state.pressure = overLimit();
      if (state.pressure || state.blocked || state.readFailed || (config.cleanupInterval && now() - lastExpiry >= config.cleanupInterval)) await check();
    } catch (error) { state.readFailed = true; state.blocked = true; logger?.err('STORAGE', error.message); }
  }
  if (enabled && autoStart) {
    check();
    timer = setInterval(probe, config.cacheCheckIntervalMs ?? 30000); timer.unref();
  }
  return {
    files, check, probe, startPurge, browsingUsage,
    get purgeStatus() { return {...purge}; },
    written(size) {
      if (!enabled || closed) return;
      writes += size; state.cacheBytes += size;
      if (maxBytes && state.cacheBytes > maxBytes) wake();
    },
    get stats() { return snapshot(); },
    async close() { closed = true; clearInterval(timer); clearTimeout(wakeTimer); await Promise.all([running, usageWork, purgeWork]); },
  };
}
module.exports = { createCacheStorage };
