const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { getProfile } = require('./profiles');
const { validProfileId } = require('./profile-files');
const { heatmapSources } = require('./heatmap-sources');
function text(v, fallback) { return v == null || v === '' ? fallback : v.trim().replace(/^(['"])(.*)\1$/, '$2'); }
function number(env, name, fallback, min, max, integer = false) {
  const v = Number(text(env[name], String(fallback)));
  if (!Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v))) throw new Error(`${name} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max}`);
  return v;
}
function canonicalDirectory(directory) {
  let ancestor = directory;
  const missing = [];
  for (;;) {
    let info;
    try { info = fs.lstatSync(ancestor); }
    catch (error) {
      if (error.code !== 'ENOENT' || path.dirname(ancestor) === ancestor) throw error;
      missing.unshift(path.basename(ancestor));
      ancestor = path.dirname(ancestor);
      continue;
    }
    // Resolve the nearest existing ancestor before appending absent children.
    // A dangling/cyclic link is an error, not an absent ordinary directory.
    const resolved = fs.realpathSync(ancestor);
    if (!(info.isDirectory() || info.isSymbolicLink()) || !fs.statSync(resolved).isDirectory()) {
      throw new Error('Storage directory has a non-directory ancestor');
    }
    return path.join(resolved, ...missing);
  }
}
function loadConfig(env = process.env) {
  const root = path.resolve(__dirname, '..');
  const dataDir = path.resolve(text(env.DATA_DIR, '/data'));
  const styleDir = path.resolve(text(env.STYLE_DIR, path.join(dataDir, 'styles')));
  const tilePx = number(env, 'TILE_PX', 1024, 256, 1024, true);
  if (![256, 512, 1024].includes(tilePx)) throw new Error('TILE_PX must be 256, 512 or 1024');
  const publicUrl = text(env.PUBLIC_URL, '').replace(/\/$/, '');
  if (publicUrl && !/^https?:\/\/[^/]+(?:\/[^?#]*)?$/.test(publicUrl)) throw new Error('PUBLIC_URL must be an HTTP(S) URL');
  const prefetchRadius = number(env, 'PREFETCH_RADIUS', 1, 0, 10, true);
  const vectorPrefetchRadius = number(env, 'VECTOR_PREFETCH_RADIUS', Math.min(10, prefetchRadius + 1), 0, 10, true);
  const renderConcurrency = number(env, 'RENDER_CONCURRENCY', 8, 1, 24, true);
  const renderBufferPx = number(env, 'RENDER_BUFFER_PX', 64, 0, 256, true);
  if (renderBufferPx % 2) throw new Error('RENDER_BUFFER_PX must be an even number');
  const defaultProfile = text(env.DEFAULT_PROFILE, 'readable');
  if (!getProfile(defaultProfile) && !validProfileId(defaultProfile)) throw new Error(`Unknown DEFAULT_PROFILE: ${defaultProfile}`);
  const vectorDir = path.resolve(text(env.VECTOR_DIR, path.join(dataDir, 'vector')));
  const rasterDir = path.resolve(text(env.RASTER_DIR, path.join(dataDir, 'raster')));
  const resourceDir = path.join(dataDir, 'resources');
  const nswContoursDir = path.resolve(text(env.NSW_CONTOURS_DIR, path.join(dataDir, 'contours/nsw')));
  const reliefDir = path.resolve(text(env.RELIEF_DIR, path.join(dataDir, 'relief')));
  const routeStudiesDir = path.resolve(text(env.REVIEW_STUDIES_DIR, path.join(dataDir, 'routing/studies')));
  const routeStudyCacheDir = path.resolve(text(env.QTOPO_STUDY_CACHE_DIR, path.join(path.dirname(routeStudiesDir), 'study-cache')));
  const contains = (parent, child) => { const relative = path.relative(parent, child); return !relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)); };
  const separationRules = [
    [nswContoursDir, [vectorDir, rasterDir, resourceDir], 'NSW_CONTOURS_DIR must be separate from disposable tile/resource cache directories'],
    [reliefDir, [vectorDir, rasterDir, resourceDir, nswContoursDir, styleDir], 'RELIEF_DIR must be separate from styles, contours and disposable cache directories'],
    [routeStudyCacheDir, [routeStudiesDir, vectorDir, rasterDir, resourceDir, nswContoursDir, styleDir, reliefDir], 'QTOPO_STUDY_CACHE_DIR must be separate from studies, styles and other cache directories'],
  ];
  // Retain the explicit path checks, then reject aliases of overlapping roots.
  // This runs once at startup and does not create any configured directories.
  const canonical = new Map();
  const physical = directory => {
    if (!canonical.has(directory)) canonical.set(directory, canonicalDirectory(directory));
    return canonical.get(directory);
  };
  for (const resolve of [directory => directory, physical]) {
    for (const [directory, others, message] of separationRules) {
      const resolved = resolve(directory);
      if (others.some(other => contains(resolve(other), resolved) || contains(resolved, resolve(other)))) throw new Error(message);
    }
  }
  const reliefQldSource = text(env.RELIEF_QLD_SOURCE, 'survey');
  if (reliefQldSource === 'mosaic') throw new Error('Mosaic hillshade has been removed; remove RELIEF_QLD_SOURCE=mosaic to use the survey source');
  if (reliefQldSource !== 'survey') throw new Error('RELIEF_QLD_SOURCE must be survey');
  const copernicusInstanceId = text(env.COPERNICUS_INSTANCE_ID, '');
  if (copernicusInstanceId && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(copernicusInstanceId)) throw new Error('COPERNICUS_INSTANCE_ID must be the configuration instance UUID');
  const copernicusLayer = text(env.COPERNICUS_LAYER, 'TRUE-COLOR');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(copernicusLayer)) throw new Error('COPERNICUS_LAYER must be a single layer ID');
  const copernicusTime = text(env.COPERNICUS_TIME, '');
  if (copernicusTime) {
    const dates = copernicusTime.split('/');
    if (dates.length !== 2 || dates.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) || dates[0] > dates[1]) throw new Error('COPERNICUS_TIME must be an ordered YYYY-MM-DD/YYYY-MM-DD range');
  }
  let copernicusLayers = [];
  if (text(env.COPERNICUS_LAYERS, '')) {
    try { copernicusLayers = JSON.parse(text(env.COPERNICUS_LAYERS, '')); } catch { throw new Error('COPERNICUS_LAYERS must be a JSON array of layer IDs or {id,label} objects'); }
    if (!Array.isArray(copernicusLayers) || copernicusLayers.length > 128) throw new Error('COPERNICUS_LAYERS must be a JSON array with at most 128 layers');
    copernicusLayers = copernicusLayers.map(layer => typeof layer === 'string' ? {id:layer,label:layer} : layer);
    if (copernicusLayers.some(layer => !layer || typeof layer.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(layer.id) || typeof layer.label !== 'string' || !layer.label.trim() || layer.label.length > 200) || new Set(copernicusLayers.map(layer=>layer.id)).size !== copernicusLayers.length) throw new Error('COPERNICUS_LAYERS must contain unique layer IDs and short labels');
    copernicusLayers = copernicusLayers.map(({id,label})=>({id,label:label.trim()}));
  }
  return {
    reliefDir, reliefQldSource,
    reliefAutoEnabled: number(env, 'RELIEF_AUTO_ENABLED', 1, 0, 1, true) === 1,
    reliefQueueLimit: number(env, 'RELIEF_QUEUE_LIMIT', 64, 1, 256, true),
    reliefConcurrency: number(env, 'RELIEF_CONCURRENCY', 4, 1, 4, true),
    reliefDownloadConcurrency: number(env, 'RELIEF_DOWNLOAD_CONCURRENCY', 32, 1, 64, true),
    reliefPrefetchRadius: number(env, 'RELIEF_PREFETCH_RADIUS', 1, 0, 2, true),
    reliefJobMaxBytes: 32 * 1024 ** 2,
    reliefJobTimeoutMs: number(env, 'RELIEF_JOB_TIMEOUT_SECONDS', 120, 10, 300) * 1000,
    root, dataDir, styleDir, publicUrl, defaultProfile,
    accountsEnabled: number(env, 'ACCOUNTS_ENABLED', 0, 0, 1, true) === 1,
    backroadStatusEnabled: number(env, 'BACKROAD_STATUS_ENABLED', 1, 0, 1, true) === 1,
    heatmapSources: heatmapSources(env.STRAVA_HEATMAP_SOURCES),
    nswRegionalImagery: number(env, 'NSW_REGIONAL_IMAGERY_ENABLED', 0, 0, 1, true) === 1,
    bcRegionalImagery: number(env, 'BC_REGIONAL_IMAGERY_ENABLED', 0, 0, 1, true) === 1,
    vicRegionalImagery: number(env, 'VIC_REGIONAL_IMAGERY_ENABLED', 0, 0, 1, true) === 1,
    copernicus: { instanceId: copernicusInstanceId, layer: copernicusLayer, layers: copernicusLayers, time: copernicusTime,
      maxCloudCover: number(env, 'COPERNICUS_MAX_CLOUD', 5, 0, 100) },
    routeReviewEnabled: number(env, 'REVIEW_ENABLED', 1, 0, 1, true) === 1,
    routeReviewDataDir: text(env.REVIEW_DATA_DIR, '') ? path.resolve(text(env.REVIEW_DATA_DIR, '')) : '',
    routeStudiesDir, routeStudyCacheDir,
    routeFetcherDir: path.resolve(text(env.REVIEW_DEM_FETCHER_DIR, path.join(root, 'scripts'))),
    routeStudiesMaxBytes: number(env, 'REVIEW_STUDIES_MAX_BYTES', 20 * 1024 ** 3, 1, Number.MAX_SAFE_INTEGER, true),
    routeStudiesMinFreeBytes: number(env, 'REVIEW_STUDIES_MIN_FREE_BYTES', 5 * 1024 ** 3, 0, Number.MAX_SAFE_INTEGER, true),
    profileDir: path.resolve(text(env.PROFILE_DIR, styleDir)),
    stylePath: path.resolve(text(env.STYLE_PATH, path.join(styleDir, 'style.json'))),
    vectorDir, rasterDir, resourceDir,
    vectorTransformWorkers:number(env,'VECTOR_TRANSFORM_WORKERS',Math.min(4,os.availableParallelism()),1,16,true),
    nswContoursEnabled: number(env, 'NSW_CONTOURS_ENABLED', 1, 0, 1, true) === 1,
    nswContoursDir,
    nswContoursCatalog: path.resolve(text(env.NSW_CONTOURS_CATALOG, path.join(root, 'assets/nsw-contours-catalog.json'))),
    nswContoursThreads: number(env, 'NSW_CONTOURS_THREADS', 8, 1, 8, true),
    nswContoursDownloadWorkers: number(env, 'NSW_CONTOURS_DOWNLOAD_WORKERS', 2, 1, 4, true),
    nswContoursRetryMs: number(env, 'NSW_CONTOURS_RETRY_SECONDS', 60, 5, 3600) * 1000,
    fontDir: path.resolve(text(env.FONT_DIR, path.join(root, 'assets/fonts'))),
    port: number(env, 'PORT', 8080, 0, 65535, true),
    adminAllowedNetworks: text(env.ADMIN_ALLOWED_NETWORKS, ''),
    adminAllowedHosts: text(env.ADMIN_ALLOWED_HOSTS, 'localhost,127.0.0.1,[::1]'),
    trustedProxies: text(env.TRUSTED_PROXIES, ''),
    tilePx, labelScale: number(env, 'LABEL_SCALE', 1, 0.5, 3),
    metatileSize: number(env, 'METATILE_SIZE', 2, 1, 2, true), renderBufferPx,
    pngCompression: number(env, 'PNG_COMPRESSION_LEVEL', 3, 0, 9, true),
    renderConcurrency,
    renderMemoryGuard: number(env, 'RENDER_MEMORY_GUARD', 1, 0, 1, true) === 1,
    renderMemoryHeadroomMb: number(env, 'RENDER_MEMORY_HEADROOM_MB', 512, 0, 65536, true),
    renderMemoryHeadroomPercent: number(env, 'RENDER_MEMORY_HEADROOM_PERCENT', 12.5, 0, 50),
    renderMemoryInitialWorkerMb: number(env, 'RENDER_MEMORY_INITIAL_WORKER_MB', 512, 128, 4096, true),
    renderWorkerMaxRssMb: number(env, 'RENDER_WORKER_MAX_RSS_MB', 384, 64, 4096, true),
    requestReprioritize: number(env, 'REQUEST_REPRIORITIZE', 1, 0, 1, true) === 1,
    requestPanThreshold: number(env, 'REQUEST_PAN_THRESHOLD', 8, 1, Number.MAX_SAFE_INTEGER, true),
    renderQueueLimit: number(env, 'RENDER_QUEUE_LIMIT', 64, 1, 1000, true),
    prefetchRadius, vectorPrefetchRadius: prefetchRadius ? vectorPrefetchRadius : 0,
    prefetchZoom: number(env, 'PREFETCH_ZOOM', 1, 0, 1, true) === 1,
    prefetchPreempt: number(env, 'PREFETCH_PREEMPT', 1, 0, 1, true) === 1,
    prefetchConcurrency: Math.min(number(env, 'PREFETCH_CONCURRENCY', Math.max(1, renderConcurrency - 1), 1, 24, true), Math.max(1, renderConcurrency - 1)),
    prefetchQueueLimit: number(env, 'PREFETCH_QUEUE_LIMIT', 64, 1, 1000, true),
    renderTimeoutMs: number(env, 'RENDER_TIMEOUT_SECONDS', 60, 1, 300) * 1000,
    requestTimeoutMs: number(env, 'REQUEST_TIMEOUT_SECONDS', 120, 1, 900) * 1000,
    upstreamTimeoutMs: number(env, 'UPSTREAM_TIMEOUT_SECONDS', 20, 1, 120) * 1000,
    upstreamConcurrency: number(env, 'UPSTREAM_CONCURRENCY', 16, 1, 64, true),
    vectorTTL: number(env, 'VECTOR_TTL_HOURS', 168, 0, 87600) * 3600000,
    rasterTTL: number(env, 'RASTER_TTL_HOURS', 72, 0, 87600) * 3600000,
    resourceTTL: number(env, 'RESOURCE_TTL_HOURS', 168, 0, 87600) * 3600000,
    emptyTTL: number(env, 'EMPTY_TILE_TTL_MINUTES', 30, 1, 1440) * 60000,
    cacheMaxBytes: number(env, 'CACHE_MAX_GIB', 10, 0, 1048576) * 1024 ** 3,
    cacheMinFreeBytes: number(env, 'CACHE_MIN_FREE_GIB', 5, 0, 1048576) * 1024 ** 3,
    cacheCheckIntervalMs: number(env, 'CACHE_CHECK_INTERVAL_SECONDS', 30, 1, 3600) * 1000,
    cleanupInterval: env.CLEANUP_INTERVAL_MINUTES != null
      ? number(env, 'CLEANUP_INTERVAL_MINUTES', 15, 0, 10080) * 60000
      : number(env, 'CLEANER_INTERVAL_HOURS', 0.25, 0, 168) * 3600000,
    clearRaster: text(env.CLEAR_RASTER_ON_BOOT, '') === '1',
    defaultProvider: text(env.DEFAULT_PROVIDER, 'qld'),
    qldUpstream: text(env.VECTOR_UPSTREAM, ''),
  };
}
module.exports = { loadConfig };
