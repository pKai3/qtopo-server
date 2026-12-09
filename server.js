#!/usr/bin/env node
const express = require('express');
const fs = require('node:fs/promises');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const L = require('./lib/logger');
const { loadConfig } = require('./lib/config');
const { heatmapCatalog, heatmapSources } = require('./lib/heatmap-sources');
const { createHeatmapTiles } = require('./lib/heatmap-tiles');
const { createProfileCatalog } = require('./lib/profile-files');
const { usesNswContours, usesRelief, reliefProfiles, isReliefOverlay } = require('./lib/profiles');
const { createProviders, tileURL, parseTile, hash, MAX_MAP_ZOOM } = require('./lib/providers');
const { createCache } = require('./lib/cache');
const {createGlo30Hillshade,MAX_ZOOM:GLO30_MAX_ZOOM,TTL:GLO30_TTL}=require('./lib/glo30-hillshade');
const { createMapterhornTiles, TTL:MAPTERHORN_TTL, MAX_ZOOM:MAPTERHORN_MAX_ZOOM } = require('./lib/mapterhorn');
const {mapterhornExportProfile,mapterhornOpacity,mapterhornRasterRevision,mapterhornRasterStyle,MAPTERHORN_EXPORT_ATTRIBUTION}=require('./lib/mapterhorn-export');
const { createSatelliteTiles } = require('./lib/satellite');
const { createBackroadFire } = require('./lib/backroad-fire');
const { createAccountHttp } = require('./lib/account-http');
const { createAccountMailer } = require('./lib/account-mail');
const { createLightHillshade, TTL:LIGHT_HILLSHADE_TTL } = require('./lib/light-hillshade');
const { createComputedHillshade, computedDatasets, validateComputedRequest, COMPUTED_ALPHA_SCALE, COMPUTED_PRESET_OPACITY } = require('./lib/computed-hillshade');
const {createComputedFallback,fallbackDataset,fallbackReferences}=require('./lib/computed-fallback');
const { VECTOR_PRESET_OPACITY, VECTOR_STYLE_OPACITY_SCALE } = require('./lib/default-hillshade');
const { cachedRaster, httpError } = require('./lib/utils');
const { seedStyles, createStyleCache, absoluteStyle, renderStyle } = require('./lib/styles');
const { rasterLayers } = require('./lib/raster-layers');
const { contourExclusion } = require('./lib/vector-clip');
const { regionCoverage,regionRasterMask,regionRevision } = require('./lib/vector-regions');
const { createVectorTransformPool } = require('./lib/vector-transform');
const { combinedGlyphRequest, REGIONAL_MIN_ZOOM } = require('./lib/combined-style');
const { composedGlyphResource } = require('./lib/glyphs');
const { createRenderer } = require('./lib/render');
const { createCacheFiles } = require('./lib/cache-files');
const { createCacheStorage } = require('./lib/cache-storage');
const { createDataStorage } = require('./lib/data-storage');
const { createCachePins, studyTileIntersects } = require('./lib/cache-pins');
const { createStudySourceCache } = require('./lib/study-source-cache');
const { createRequestLifetime } = require('./lib/request-lifetime');
const { readiness } = require('./lib/readiness');
const { coverage, boundaryRevision } = require('./lib/coverage');
const { createTileIndex } = require('./lib/tile-index');
const { createPrefetch } = require('./lib/prefetch');
const { PRIORITY } = require('./lib/queue');
const { createRequestMetrics } = require('./lib/metrics');
const { metatileLayout } = require('./lib/metatile');
const { createStatusActions } = require('./lib/status-actions');
const { createAdminAccess } = require('./lib/admin-access');
const { listenControl, socketPath } = require('./lib/local-control');
const { createRequestFocus } = require('./lib/request-focus');
const { mergeClientQueues } = require('./lib/client-queues');
const { createRenderFlyby } = require('./lib/render-flyby');
const { createNswContours } = require('./lib/nsw-contours');
const { createRelief,EMPTY:EMPTY_RASTER } = require('./lib/relief');
const { createReliefAuto, createReliefPool } = require('./lib/relief-auto');

async function createApp(config = loadConfig(), dependencies = {}) {
  const {isHeatmapActivity,isHeatmapColor}=await import('./public/heatmap-options.mjs');
  const {BACKROAD_MIN_ZOOM,BACKROAD_MAX_ZOOM,backroadTileIntersects}=await import('./public/backroad-status.mjs');
  const {BACKROAD_CONTEXT}=await import('./public/backroad-context.mjs');
  const stravaSources = config.heatmapSources || heatmapSources();
  const admin = createAdminAccess(config);
  process.umask(0o002);
  const providers = dependencies.providers || createProviders(config);
  const automaticProvider={id:'auto',type:'vector',maxzoom:MAX_MAP_ZOOM,cacheId:regionRevision};
  await seedStyles(config, providers);
  const profileCatalog = createProfileCatalog(config, L);
  await profileCatalog.refresh(true);
  if (!profileCatalog.get(config.defaultProfile)) throw new Error(`Unknown DEFAULT_PROFILE: ${config.defaultProfile}`);
  const contours = dependencies.contours || createNswContours(config, L);
  await contours.refresh();
  const relief = dependencies.relief || createRelief(config, L);
  await relief.refresh();
  const reliefPool=createReliefPool();
  const openRelief=options=>createReliefAuto(options,L,{pool:reliefPool,reclaimMemory:()=>renderer.releaseIdleForTerrain?.()}).catch(async error=>{
    L.warn('RELIEF', `Automatic DEM index unavailable: ${error.message}; using prepared relief/base map`);
    const fallback=await createReliefAuto({...options,reliefAutoEnabled:false},L,{pool:reliefPool});
    if(options.reliefAutoEnabled)fallback.acquireMap=async()=>{throw httpError('Terrain preparation is unavailable',503);};
    return fallback;
  });
  const automaticRelief=dependencies.automaticRelief||await openRelief(config);
  const computedHillshade = createComputedHillshade({ rasterMask:regionRasterMask, regionRevision, ...(dependencies.computedTransform ? {transform:dependencies.computedTransform} : {}) });
  function currentProfile(id) {
    let profile = profileCatalog.get(id);
    if (usesRelief(profile?.id)) {
      const reliefDatasets = computedDatasets(automaticRelief.datasets(relief.datasets));
      profile = { ...profile, reliefDatasets, prefetchToken:profile.token, token: hash(`${profile.token}/${JSON.stringify(reliefDatasets)}`) };
    }
    if (!usesNswContours(profile?.id)) return profile;
    const contourDataset = contours.dataset;
    return contourDataset ? { ...profile, contourDataset, token: hash(`${profile.token}/${contourDataset.revision}`),
      ...(profile.prefetchToken?{prefetchToken:hash(`${profile.prefetchToken}/${contourDataset.revision}`)}:{}) }
      : profile.id === 'nsw-2m' ? undefined : profile;
  }
  const styles = createStyleCache(config), requests = createRequestMetrics();
  const vectorTransforms=dependencies.vectorTransforms||createVectorTransformPool({workers:config.vectorTransformWorkers,queueLimit:128});
  const startedAt = new Date().toISOString();
  for (const dir of [config.vectorDir, config.rasterDir, config.resourceDir]) await fs.mkdir(path.join(dir, 'v2'), { recursive: true });
  if (config.clearRaster) await fs.rm(path.join(config.rasterDir, 'v2'), { recursive: true, force: true });
  let cachePins, storage, storageCheckQueued=false, storageCheckAgain=false, storageClosing=false;
  function storageChanged() {
    storageCheckAgain=true;
    if(storageCheckQueued||storageClosing||!storage)return;
    storageCheckQueued=true;
    setImmediate(async()=>{
      try {
        // First settle an older scan; then scan the released/adopted files.
        await storage.check?.();
        while(storageCheckAgain&&!storageClosing){storageCheckAgain=false;await storage.check?.();}
      }catch{ /* The storage controller exposes failed checks in readiness. */ }
      finally{storageCheckQueued=false;}
    });
  }
  const files = createCacheFiles({ isPinned: file => cachePins?.has(file) }), fileScopes = new AsyncLocalStorage();
  const cache = dependencies.cache || createCache({ timeoutMs: config.upstreamTimeoutMs, emptyTTL: config.emptyTTL, concurrency: config.upstreamConcurrency, logger: L, files });
  const heatmapTiles = createHeatmapTiles(config, cache, files);
  const glo30Hillshade=createGlo30Hillshade(config,files,{render:dependencies.glo30HillshadeRender});
  const lightHillshade = createLightHillshade(config, cache, files, dependencies.lightHillshadeTransform);
  const mapterhorn = createMapterhornTiles(config, cache);
  const satellite = createSatelliteTiles(config, cache, dependencies.satelliteOptions);
  const backroadFire=dependencies.backroadFire||createBackroadFire();
  const computedFallback=createComputedFallback({regionRevision,rasterMask:regionRasterMask,
    ...(dependencies.computedFallbackTransform?{transform:dependencies.computedFallbackTransform}:{}),
    readPrepared:async(provider,reference,tile,context)=>{
      if(!reference.automatic)return relief.readTile(provider,reference.reference,tile,{overzoom:true});
      const z=Math.min(tile.z,provider==='qld'?17:15),scale=2**(tile.z-z),sourceTile={z,x:Math.floor(tile.x/scale),y:Math.floor(tile.y/scale)};
      const result=await automaticRelief.readTile(provider,reference.reference,sourceTile,{base:reference.base,priority:context.priority,
        enqueue:context.enqueue,manual:{readTile:(id,revision,requested)=>relief.readTile(id,revision,requested,{overzoom:true})}});
      return {...result,sourceTile:result.sourceTile||sourceTile};
    },
    readLight:async(tile)=>{const result=await lightHillshade.readTile(tile,holdFile);return fs.readFile(result.path);},
  });
  const flyby = dependencies.flyby || createRenderFlyby();
  const renderer = dependencies.renderer || createRenderer(config, undefined, flyby, {}, files);
  const requestFocus = createRequestFocus({ distance: config.requestPanThreshold, reprioritize: config.requestReprioritize });
  const nativeZoom = dependencies.nativeZoom || createTileIndex(config, cache, files);
  const app = express();
  const accountHttp=config.accountsEnabled?createAccountHttp(config,{mailer:dependencies.accountMailer??createAccountMailer(process.env,{publicUrl:config.publicUrl}),logger:L,studies:()=>routeReview,cachePins:()=>cachePins,browsingCache:()=>storage}):null;
  if(accountHttp){
    app.use('/api/account',accountHttp.router);
    const accountRedirect=(_req,res)=>res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}).redirect(302,'/?account=1');
    app.get(['/account','/account-page.html'],accountRedirect);
    app.get('/account/embed',(req,res)=>{
      if(req.get('Sec-Fetch-Dest')==='document')return accountRedirect(req,res);
      res.set({
        'Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'self'; frame-ancestors 'self'; form-action 'self'; base-uri 'none'",
        'X-Frame-Options':'SAMEORIGIN','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        'Cross-Origin-Resource-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp',
      }).sendFile(path.join(config.root,'public','account-page.html'));
    });
  }else app.get('/api/account/session',(_req,res)=>res.set('Cache-Control','no-store').json({enabled:false,username:null}));
  const routeReview=config.routeReviewEnabled?require('./scripts/route-review-server').createReviewHandler({
    dataDir:config.routeReviewDataDir||path.join(config.dataDir,'routing/base'),initializeEmpty:!config.routeReviewDataDir,
    studiesDir:config.routeStudiesDir,studyCacheDir:config.routeStudyCacheDir,fetcherDir:config.routeFetcherDir,studyIdentity:req=>accountHttp?.studyIdentity(req),studyFolders:username=>accountHttp?.studyFolders(username),
    requireStudyAccount:!!accountHttp,setStudySources:(id,files,options)=>cachePins?.setStudySources(id,files,options)??true,
    admitRawStudyBytes:(username,bytes)=>accountHttp?.admitRawStudyBytes(username,bytes)??true,
    maxRetainedBytes:config.routeStudiesMaxBytes,minFreeBytes:config.routeStudiesMinFreeBytes,embedded:true,
    onStudyDeleted: id => {accountHttp?.removeStudy(id);cachePins?.release(id);storageChanged();},
    onStudyReleased: id => {cachePins?.clearStudy(id);storageChanged();}, onStorageChanged: storageChanged,
  }):null;
  if (routeReview) cachePins = await createCachePins({ studiesDir: config.routeStudiesDir,
    roots: { vector: path.join(config.vectorDir, 'v2'), raster: path.join(config.rasterDir, 'v2'), resources: path.join(config.resourceDir, 'v2') },
    liveStudyIds: routeReview.cacheStudyIds, isLiveStudy: routeReview.isLiveStudy, studyOwner:routeReview.ownerOfStudy,
    allowanceFor:username=>accountHttp?.storageLimit(username)??(accountHttp?null:0) });
  routeReview?.restoreStudySources();
  const studySourceCache = createStudySourceCache(config.routeStudyCacheDir || path.join(path.dirname(config.routeStudiesDir), 'study-cache'), { ttl: config.resourceTTL });
  const cacheStores = [automaticRelief.cacheStore, studySourceCache].filter(Boolean);
  storage = dependencies.storage || createCacheStorage(config, L, { files, stores: cacheStores });
  if(storageCheckAgain)storageChanged();
  const dataStorage = dependencies.dataStorage || createDataStorage(config, { managedRoots: cacheStores.map(store => store.root) });
  automaticRelief.attachStorage?.(storage);
  files.written = size => storage.written?.(size);
  const interruptedResponses = new WeakSet();
  app.set('trust proxy', admin.trustProxy);
  let activeRasterRequests = 0;
  let stopping = false, healthSignature;
  function requestStudy(req) {
    const id=req.headers['x-qtopo-study'];
    if(typeof id!=='string'||!routeReview?.isLiveStudy(id)||!routeReview.canReadStudy(id,accountHttp?.studyIdentity(req)))return null;
    if(accountHttp&&!routeReview.ownerOfStudy(id)&&!accountHttp.studyIdentity(req)?.admin)return null;
    if(['z','x','y'].every(key=>req.params[key]!==undefined)&&!studyTileIntersects(routeReview.cacheStudyBounds(id),req.params))return null;
    return id;
  }
  async function withFiles(work, studyId) {
    const scope = files.scope(),held=new Set();
    const context = { async hold(file) { await scope.hold(file); if(cachePins)held.add(file); } };
    try { return await fileScopes.run(context, work); }
    finally {
      try {
        for(const file of held){
          if(studyId)await cachePins.pin(studyId,file);
          else if(cachePins.has(file))await cachePins.refresh(file);
        }
      }catch(error){L.warn('CACHE', 'Could not account for a saved-study cache file.');}
      finally { scope.close(); }
    }
  }
  const holdFile = file => fileScopes.getStore()?.hold(file);
  function fileRequest(handler) {
    return async (req, res) => {
      const lifetime = createRequestLifetime(req, res, config.requestTimeoutMs);
      res.vary('X-QTopo-Study');
      try { await lifetime.wait(withFiles(() => handler(req, res, lifetime.signal), requestStudy(req))); }
      finally { lifetime.close(); }
    };
  }
  const satellitePrefetchRadius = Math.min(1, config.prefetchRadius);
  const prefetch = createPrefetch({
    radius: config.prefetchRadius, zoom: config.prefetchZoom, concurrency: config.prefetchConcurrency,
    limit: config.prefetchQueueLimit, logger: L,
    radiusFor: source => source.startsWith('satellite:') ? satellitePrefetchRadius : source.startsWith('vector:') ? config.vectorPrefetchRadius : config.prefetchRadius,
    zoomRange: source => {
      const [kind, id] = source.split(':');
      if (kind === 'satellite') return { minzoom: 0, maxzoom: id === 'world-imagery' ? 17 : 20 };
      const p = id === 'auto' ? { minzoom: 0, maxzoom: providers.qld.maxzoom } : providers[id];
      const maxzoom = kind === 'vector' ? (p.nativeMaxzoom ?? p.maxzoom) : p.maxzoom;
      return { minzoom: p.minzoom, maxzoom: Math.min(MAX_MAP_ZOOM, maxzoom) };
    },
    groupKey: (source, tile) => {
      if (source.startsWith('vector:')) return;
      const [profile, id, layers = 'all'] = source.split(':');
      // Group QLD siblings within each endpoint. Automatic and standalone QLD
      // have different styles and render jobs, so neither can borrow the other's slot.
      // NSW variants, border composites and image tiles retain per-tile slots.
      if (id !== 'qld' && !(id === 'auto' && coverage(tile).region === 'qld')) return;
      const layout = metatileLayout(tile, config);
      return `${profile}/${layers}/${id}/${tile.z}/${layout.x}/${layout.y}`;
    },
    render: async (source, tile, priority, rank, interest) => {
      const [key, id, layers = 'all'] = source.split(':');
      if (key === 'satellite') {
        await withFiles(() => satellite.readTile(id, tile, holdFile, layers==='regional-only'?{worldFallback:'0'}:{}, priority));
        return;
      }
      if (key === 'vector') {
        const p = providers[id];
        // A sparse child should be served from its ancestor, not downloaded
        // speculatively from an upstream that may error on missing tiles.
        if (p.tileMap && await nativeZoom(p, tile) !== tile.z) return;
        await withFiles(() => vectorTile(p, tile, priority));
        return;
      }
      const [profileId, token] = key.split('@');
      const profile = currentProfile(profileId);
      if (!profile || (profile.prefetchToken||profile.token) !== token) return; // Superseded style edits.
      await withFiles(async () => {
        const selected = { ...profile, rasterLayers: layers };
        const result = await (id === 'auto' ? automaticRasterFile(tile, priority, rank, interest, selected) : rasterFile(providers[id], tile, priority, rank, interest, selected));
        requests.prefetched(result);
      });
    },
  });
  const actions = createStatusActions({
    origin: () => app.locals.internalOrigin, rasterDir: path.join(config.rasterDir, 'v2'), maxzoom: MAX_MAP_ZOOM,
    busy: () => { const render = renderer.stats; return activeRasterRequests || render?.active || render?.queued || prefetch.stats.active; },
    pause: () => prefetch.pause(), resume: () => { prefetch.resume(); storage.check?.(); }, logger: L,
    readStatus: () => status(),
  });
  app.disable('x-powered-by');
  const shortTile = /^\/(\d+)\/(\d+)\/(\d+)\.png$/;
  const profileTile = /^\/([a-z][a-z0-9-]*)\/(\d+)\/(\d+)\/(\d+)\.png$/;
  // Public map data can be used directly by Gaia and other browser clients.
  // Keep status/log endpoints outside this policy, and never enable credentials.
  app.use(['/satellite', '/overlays', '/raster', '/export/mapterhorn', '/export/glo30', ...reliefProfiles.map(id=>`/ready/${id}`), '/vector', '/contours', '/relief', '/relief-auto', '/api/relief', '/tiles_raster', '/tiles_vector', '/styles', '/style.json', '/fonts', '/resources', '/assets', '/api/providers', '/api/contours', shortTile, profileTile], (req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Expose-Headers', 'ETag, Retry-After, X-QTopo-Profile, X-QTopo-Terrain, X-QTopo-Layers, X-QTopo-Hillshade, Link');
    if (req.method === 'OPTIONS') {
      res.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Accept, Content-Type, If-None-Match, If-Modified-Since, Range');
      res.set('Access-Control-Max-Age', '600');
      return res.status(204).end();
    }
    next();
  });
  app.use((req, res, next) => {
    if (shortTile.test(req.path) || profileTile.test(req.path) || /^\/(raster|ready|vector|tiles_raster|tiles_vector|export\/mapterhorn)\//.test(req.path)) {
      const started = Date.now();
      L.log('REQ', `${req.method} ${req.path}`);
      res.once('finish', () => L.log('RES', `${res.statusCode} ${req.path} (${Date.now() - started} ms)`));
      res.once('close', () => {
        if (!res.writableFinished) L.warn('RES', `Disconnected: ${req.path} (${Date.now() - started} ms)`);
      });
    }
    next();
  });
  const origin = req => config.publicUrl || `${req.protocol}://${req.get('host')}`;
  const resourcePriority = req => {
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    const priority = Number(req.get('X-QTopo-Priority'));
    return local && [PRIORITY.NEIGHBOUR, PRIORITY.ZOOM].includes(priority) ? priority : PRIORITY.REQUEST;
  };
  function providerFor(req, type) {
    const id = req.params.provider || 'qld';
    const p = Object.hasOwn(providers, id) ? providers[id] : null;
    if (!p || (type && p.type !== type)) throw httpError('Unknown map provider', 404);
    return p;
  }
  async function profileFor(req) {
    await Promise.all([profileCatalog.refresh(), contours.refresh(), relief.refresh()]);
    const defaultId = config.defaultProfile === 'nsw-2m' && !contours.dataset ? 'readable' : config.defaultProfile;
    const id = req.params.profile || defaultId;
    const profile = currentProfile(id);
    if (id === 'nsw-2m' && !profile) throw httpError('NSW 2 m contours are still being prepared', 503);
    if (!profile) throw httpError('Unknown map profile', 404);
    return profile;
  }
  function coordinates(req, p) {
    const tile = parseTile(req.params, p.maxzoom);
    if (!tile) throw httpError('Invalid tile coordinates or zoom', 400);
    return tile;
  }
  function headers(res, seconds = 3600) { res.set('Cache-Control', `public, max-age=${seconds}`); }
  function sendFile(res, file, type) {
    res.type(type);
    return new Promise((resolve, reject) => res.sendFile(file, err => {
      if (!err) return resolve();
      if ((res.destroyed || res.req.aborted || res.req.socket.destroyed) && ['ECONNABORTED', 'ECONNRESET', 'EPIPE'].includes(err.code)) interruptedResponses.add(err);
      reject(err);
    }));
  }
  async function vectorTile(p,{z,x,y},priority=PRIORITY.REQUEST) {
    const file=path.join(config.vectorDir,'v2',p.id,p.cacheId,String(z),String(x),`${y}.pbf`);
    await holdFile(file);
    return cache.get({file,provider:p.id,url:tileURL(p,z,x,y),ttl:config.vectorTTL,logTag:'PBF',priority});
  }
  function regionDetail(req) {
    const value=req.query.regionDetail;
    if(value===undefined)return null;
    if(typeof value!=='string'||!/^\d{1,2}$/.test(value)||Number(value)>22)throw httpError('Invalid regional display zoom',400);
    return Number(value);
  }
  const vector = fileRequest(async (req, res, signal) => {
    const p = providerFor(req, 'vector');
    const { z, x, y } = coordinates(req, p);
    const exclusion=contourExclusion(req.query.excludeContours);
    const requestedRegion=req.query.region;
    const detail=regionDetail(req);
    const overview=req.query.worldOverview;
    if (overview !== undefined && (overview !== '1' || requestedRegion !== 'world' || !['world','world-contours'].includes(p.id))) {
      throw httpError('Invalid World overview tile',400);
    }
    const region=overview==='1' && z<REGIONAL_MIN_ZOOM ? undefined : requestedRegion;
    if(region!==undefined&&!['qld','nsw','vic','world','canada'].includes(region))throw httpError('Invalid vector region',400);
    if(region&&!regionCoverage({z,x,y},{buffer:1}).regions.includes(region)){
      headers(res,3600);return res.status(204).end();
    }
    if (p.tileMap && req.query.sparse === '1') {
      const availableZoom = await nativeZoom(p, { z, x, y });
      signal.throwIfAborted();
      if (availableZoom === null || availableZoom < z) {
        headers(res, Math.floor(config.emptyTTL / 1000));
        // MapLibre 6.19's sparse source uses 404 to fetch and correctly slice an
        // ancestor. A truly empty branch must stay empty, without that fallback.
        // NSW returns 500 for missing descendants, so consult its index first.
        return res.status(availableZoom === null ? 204 : 404).end();
      }
    }
    // The native PNG renderer already schedules its own neighbourhood. Its
    // internal PBF reads must not seed a second round of speculative work.
    const finish = req.method === 'GET' && req.get('X-QTopo-Priority') == null && config.vectorPrefetchRadius
      ? prefetch.begin('vector:' + p.id, {z,x,y}, requestFocus.observe(req.ip, {z,x,y}))
      : () => {};
    let success = false;
    try {
      const result = await vectorTile(p,{z,x,y},resourcePriority(req));
      signal.throwIfAborted();
      headers(res, result.empty ? Math.floor(config.emptyTTL / 1000) : 3600);
      if (result.empty) return res.status(204).end();
      if (region || exclusion || (p.id === 'qld' && req.query.values === '2')) {
        let data = await fs.readFile(result.path);
        signal.throwIfAborted();
        data=await vectorTransforms.transform(data,{region,regionDetail:detail,tile:{z,x,y},normalize:p.id==='qld'&&req.query.values==='2',exclusion},{signal});
        signal.throwIfAborted();
        if(data[0]===0x1f&&data[1]===0x8b)res.set('Content-Encoding','gzip');
        res.type('application/x-protobuf').send(data);
        success = true;
        return;
      }
      await sendFile(res, result.path, 'application/x-protobuf');
      success = true;
    } finally { finish(success); }
  });
  const rasterFootprints = new Map();
  function rasterFootprint(tile) {
    const layout = metatileLayout(tile, config), key = `${tile.z}/${layout.x}/${layout.y}`;
    if (rasterFootprints.has(key)) return rasterFootprints.get(key);
    // renderBufferPx is measured in MapLibre's 512 logical pixels, independent
    // of the output PNG density. Every sibling and the complete padded viewport
    // must use the same regional source selection.
    const logicalTileSize = 512, buffer = config.renderBufferPx / logicalTileSize;
    const regions = [...new Set(layout.tiles.flatMap(t => regionCoverage(t, { buffer }).regions))];
    const n = 2 ** tile.z, nswTiles = [], vicTiles = [];
    const left = Math.max(0, Math.floor(layout.x - layout.left / logicalTileSize));
    const top = Math.max(0, Math.floor(layout.y - layout.top / logicalTileSize));
    const right = Math.min(n - 1, Math.ceil(layout.x + (layout.width - layout.left) / logicalTileSize) - 1);
    const bottom = Math.min(n - 1, Math.ceil(layout.y + (layout.height - layout.top) / logicalTileSize) - 1);
    if (regions.includes('nsw') || regions.includes('vic')) for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) {
      const candidate = { z: tile.z, x, y };
      const overlap=regionCoverage(candidate).regions;
      if (overlap.includes('nsw')) nswTiles.push(candidate);
      if (overlap.includes('vic')) vicTiles.push(candidate);
    }
    const footprint = { region: regions.length === 1 ? regions[0] : 'border', regions, nswTiles, vicTiles };
    rasterFootprints.set(key, footprint);
    if (rasterFootprints.size > 128) rasterFootprints.delete(rasterFootprints.keys().next().value);
    return footprint;
  }
  async function styleForRaster(p, tile, profile) {
    if(p.id==='auto') {
      const footprint = rasterFootprint(tile);
      const availableZoom = async (provider,tiles)=> {
        const available=(await Promise.all(tiles.map(t=>nativeZoom(provider,t)))).filter(z=>z!==null);
        return available.length?Math.min(...available):null;
      };
      const [nswZoom,vicZoom]=await Promise.all([availableZoom(providers.nsw,footprint.nswTiles),
        tile.z>=REGIONAL_MIN_ZOOM?availableZoom(providers.vic,footprint.vicTiles):null]);
      const variant = await styles.getAuto(providers,profile,{nswZoom,vicZoom,regionDetail:tile.z});
      if (variant.reliefSnapshots) {
        const keys = Object.fromEntries(Object.entries(variant.reliefSnapshots).map(([id,snapshot]) =>
          [id,automaticRelief.renderKey?.(id,snapshot,metatileLayout(tile,config)) || snapshot]));
        return variant.withReliefKeys(keys);
      }
      return variant;
    }
    const prepared = await styles.get(p, p.id==='canada'?{...profile,renderedPng:true}:profile);
    const variant=p.tileMap && !isReliefOverlay(profile.id) ? prepared.atZoom(await nativeZoom(p, tile)) : prepared;
    if(variant.reliefSnapshot) {
      const key=automaticRelief.renderKey?.(p.id,variant.reliefSnapshot,metatileLayout(tile,config));
      if(key)return variant.withReliefKey(key);
    }
    return variant;
  }
  const renderTag = priority => ['RDR', 'PREFETCH', 'PREFETCH-Z'][priority];
  async function rasterFile(p, tile, priority = PRIORITY.REQUEST, rank = 0, interest, profile = profileCatalog.get(config.defaultProfile)) {
    interest?.signal?.throwIfAborted();
    if(priority===PRIORITY.REQUEST && usesRelief(profile.id)) {
      for (const id of p.id === 'auto' ? rasterFootprint(tile).regions : [p.id]) if (['qld','nsw'].includes(id)) automaticRelief.requestMap(id,tile);
    }
    const {style,revision:baseRevision}=await styleForRaster(p,tile,profile);
    const shadeMode=profile.glo30Opacity!==undefined?'glo30':profile.mapterhornOpacity!==undefined?'mapterhorn':null;
    const shadeOpacity=profile.glo30Opacity??profile.mapterhornOpacity;
    const revision=shadeMode?mapterhornRasterRevision(baseRevision,shadeOpacity,shadeMode):baseRevision;
    interest?.signal?.throwIfAborted();
    const outPath = path.join(config.rasterDir, 'v2', p.id, revision, String(tile.z), String(tile.x), `${tile.y}.png`);
    await holdFile(outPath);
    let cached = await cachedRaster(outPath, config.rasterTTL, config.emptyTTL);
    const hit = !!cached;
    if (!cached) {
      L.log(renderTag(priority), `Generating tile: ${outPath}`);
      const job = { ...tile, outPath, priority, rank, profile: profile.id, styleKey: revision, size: p.type === 'raster' ? 256 : config.tilePx };
      if (p.type === 'raster') {
        const file = path.join(config.resourceDir, 'v2', p.id, p.cacheId, String(tile.z), String(tile.x), `${tile.y}.image`);
        await holdFile(file);
        const image = await cache.get({ file, provider: p.id,
          url: tileURL(p, tile.z, tile.x, tile.y), ttl: config.rasterTTL, kind: 'image', logTag: 'IMG', priority,
        });
        Object.assign(job, { kind: 'image', inputPath: image.empty ? null : image.path });
      } else {
        const internalOrigin = app.locals.internalOrigin;
        if (!internalOrigin) throw httpError('Renderer not ready', 503);
        const layout = metatileLayout(tile, config);
        // Sparse NSW coverage can change source zoom within a grid. Only save
        // siblings that use this exact style variant; never cache reduced detail
        // under another tile's higher-resolution revision.
        const variants = p.tileMap||p.id==='auto' ? await Promise.all(layout.tiles.map(t => styleForRaster(p, t, profile))) : layout.tiles.map(() => ({ revision:baseRevision }));
        const outputs = layout.tiles.filter((_, i) => variants[i].revision === baseRevision).map(t => ({
          ...t, outPath: path.join(config.rasterDir, 'v2', p.id, revision, String(t.z), String(t.x), `${t.y}.png`),
        }));
        Object.assign(job, { kind: 'vector', layout, outputs,
          renderKey: path.join(config.rasterDir, 'v2', p.id, revision, 'metatile', String(tile.z), `${layout.x}-${layout.y}`),
          origin: internalOrigin, style: absoluteStyle(renderStyle(shadeMode?mapterhornRasterStyle(style,shadeOpacity,p.id==='auto',shadeMode):style,config.labelScale,p.id==='qld'),internalOrigin),
        });
      }
      interest?.signal?.throwIfAborted();
      await renderer.render(job, interest);
      cached = await cachedRaster(outPath, config.rasterTTL, config.emptyTTL);
    } else if (priority === PRIORITY.REQUEST) L.log('RDR', `Cached tile: ${outPath}`);
    if (!cached) throw httpError('Rendered tile is unavailable');
    return { path: outPath, empty: cached.empty, hit };
  }
  async function deliverRaster(res, result, profile) {
    if (result.empty) L.log('RDR', `Empty tile: ${result.path}`);
    headers(res, profile.styles || usesNswContours(profile.id) || usesRelief(profile.id) ? 0 : result.empty ? Math.floor(config.emptyTTL / 1000) : 3600);
    res.set('X-QTopo-Profile', profile.id);
    res.set('X-QTopo-Layers', profile.rasterLayers || 'all');
    if(profile.mapterhornOpacity!==undefined){
      res.set('X-QTopo-Hillshade',`mapterhorn; opacity=${profile.mapterhornOpacity}`);
      if(profile.mapterhornOpacity)res.append('Link',`<${MAPTERHORN_EXPORT_ATTRIBUTION}>; rel="attribution"`);
    }
    if(profile.glo30Opacity!==undefined){
      res.set('X-QTopo-Hillshade',`glo30; opacity=${profile.glo30Opacity}`);
      if(profile.glo30Opacity)res.append('Link','<https://registry.opendata.aws/copernicus-dem/>; rel="attribution"');
    }
    await sendFile(res, result.path, 'image/png');
  }
  async function raster(req, res) {
    const p = providerFor(req);
    await serveRaster(req, res, p);
  }
  async function automaticRaster(req, res) {
    await serveRaster(req, res);
  }
  async function serveRaster(req, res, p) {
    res.vary('X-QTopo-Study');
    // Listen before style discovery can yield: the client may disconnect while
    // the live catalog is being read, before any rendering has started.
    const measured = requests.begin();
    res.once('finish', () => measured.finish(res.statusCode, false, res.statusCode === 304 ? 0 : res.getHeader('content-length')));
    res.once('close', () => { if (!res.writableFinished) measured.finish(res.statusCode, true); });
    const lifetime = createRequestLifetime(req, res, config.requestTimeoutMs);
    const terrainLeases=[];
    try {
      await lifetime.wait(withFiles(async () => {
        const layers = rasterLayers(req.query.layers);
        if (p?.type === 'raster' && layers !== 'all') throw httpError('This provider supplies labels baked into its images', 400);
        let profile = { ...await profileFor(req), rasterLayers: layers };
        if(req.mapterhornOpacity!==undefined){
          if(p?.type==='raster'||!mapterhornExportProfile(profile))throw httpError('Mapterhorn export is not available for this basemap',400);
          profile={...profile,noHillshade:true,mapterhornOpacity:req.mapterhornOpacity};
        }
        if(req.glo30Opacity!==undefined){
          if(p?.type==='raster'||!mapterhornExportProfile(profile))throw httpError('GLO-30 export is not available for this basemap',400);
          profile={...profile,noHillshade:true,glo30Opacity:req.glo30Opacity};
        }
        lifetime.signal.throwIfAborted();
        if (actions.cacheBusy) throw httpError('Rendered tiles are being cleared; please retry shortly.', 503);
        const tile = coordinates(req, p || providers.qld);
        L.log('PROFILE', `${profile.id} ${tile.z}/${tile.x}/${tile.y}`);
        if(req.terrainComplete) {
          const terrainProviders=p?[p]:rasterFootprint(tile).regions.map(id=>providers[id]);
          const cancel=new AbortController(),signal=AbortSignal.any([lifetime.signal,cancel.signal]);
          const settled=await Promise.allSettled(terrainProviders.filter(p=>p?.type==='vector'&&['qld','nsw'].includes(p.id)).map(async provider=>{
            try {
              const release=await automaticRelief.acquireMap(provider.id,tile,{signal});
              if(signal.aborted){release();signal.throwIfAborted();}
              terrainLeases.push(release);
            }catch(error){cancel.abort(error);throw error;}
          }));
          const failed=settled.find(r=>r.status==='rejected');if(failed)throw failed.reason;
          lifetime.signal.throwIfAborted();
          // Waiting does not occupy a render slot or trigger the foreground
          // pressure gate. Capture the completed DEM snapshot only afterward.
          profile={...await profileFor(req),rasterLayers:layers};
          lifetime.signal.throwIfAborted();
        }
        activeRasterRequests++;
        const focus = requestFocus.observe(req.ip, tile), interest = { ...focus.forTile(tile), signal: lifetime.signal };
        const finish = (req.mapterhornOpacity!==undefined||req.glo30Opacity!==undefined)?()=>{}:prefetch.begin(`${profile.noHillshade?'default-no-hillshade':profile.id}@${profile.prefetchToken||profile.token}:${p?.id || 'auto'}:${layers}`, tile, focus);
        let success = false;
        try {
          const result = await (p ? rasterFile(p, tile, PRIORITY.REQUEST, 0, interest, profile) : automaticRasterFile(tile, PRIORITY.REQUEST, 0, interest, profile));
          lifetime.signal.throwIfAborted();
          if(req.terrainComplete)res.set('X-QTopo-Terrain','complete');
          measured.ready(result);
          await deliverRaster(res, result, profile);
          success = true;
        } finally { activeRasterRequests--; finish(success); }
      }, requestStudy(req)));
    } finally { lifetime.close(); for(const release of terrainLeases)release(); }
  }
  async function automaticRasterFile(tile, priority = PRIORITY.REQUEST, rank = 0, interest, profile = profileCatalog.get(config.defaultProfile)) {
    // Automatic cartography has its own background, ocean palette, boundary
    // strokes and layer order. Switching to a standalone regional style inside
    // a metatile makes those choices jump at region edges and between zooms.
    if(providers.world)return rasterFile(automaticProvider,tile,priority,rank,interest,profile);
    const area = coverage(tile);
    if (priority === PRIORITY.REQUEST) L.log('AUTO', `${tile.z}/${tile.x}/${tile.y}: ${area.region === 'border' ? 'QLD + NSW border' : area.region.toUpperCase()} vectors`);
    if (area.region === 'qld') return rasterFile(providers.qld, tile, priority, rank, interest, profile);
    if (area.region === 'nsw') return rasterFile(providers.nsw, tile, priority, rank, interest, profile);
    const [qldStyle, nswStyle] = await Promise.all([styleForRaster(providers.qld, tile, profile), styleForRaster(providers.nsw, tile, profile)]);
    const revision = hash(JSON.stringify({ version: 2, boundaryRevision, qld: qldStyle.revision, nsw: nswStyle.revision }));
    const outPath = path.join(config.rasterDir, 'v2', 'auto', revision, String(tile.z), String(tile.x), `${tile.y}.png`);
    await holdFile(outPath);
    let cached = await cachedRaster(outPath, config.rasterTTL, config.emptyTTL);
    const hit = !!cached;
    if (!cached) {
      L.log(renderTag(priority), `Generating border tile: ${outPath}`);
      const [backgroundPath, foregroundPath] = await Promise.all([rasterFile(providers.qld, tile, priority, rank, interest, profile), rasterFile(providers.nsw, tile, priority, rank, interest, profile)]);
      const rect = [0, 0, config.tilePx, config.tilePx];
      await renderer.render({ ...tile, outPath, priority, rank, profile: profile.id, size: config.tilePx, kind: 'composite', backgroundPath: backgroundPath.path, images: [{ path: foregroundPath.path, source: rect, destination: rect }], clip: area.rings }, interest);
      cached = await cachedRaster(outPath, config.rasterTTL, config.emptyTTL);
    } else if (priority === PRIORITY.REQUEST) L.log('RDR', `Cached border tile: ${outPath}`);
    if (!cached) throw httpError('Rendered border tile is unavailable');
    return { path: outPath, empty: cached.empty, hit };
  }

  app.get('/api/providers', async (req, res) => {
    await Promise.all([profileCatalog.refresh(), contours.refresh(), relief.refresh()]);
    const available = profileCatalog.list().map(p => currentProfile(p.id)).filter(Boolean);
    const hidden = new Set(['classic', 'size-2x', 'size-3x', 'mobile-2x', 'mobile-light', 'readable-light', 'nsw-2m']);
    res.set('Cache-Control', 'no-cache').json({
      backroadStatus: { enabled: config.backroadStatusEnabled === true },
      heatmapSources: heatmapCatalog(stravaSources),
      satelliteSources: await satellite.catalog(origin(req),{refresh:req.query.refreshSatellite==='1'}),
      routing: routeReview?{href:'/routing/'}:null,
      defaultProvider: config.defaultProvider, defaultProfile: ['readable','classic','default-no-hillshade'].includes(config.defaultProfile)||(config.defaultProfile === 'nsw-2m' && !contours.dataset) ? 'default' : config.defaultProfile,
      profiles: available.filter(p => !p.copyOnly && (p.id !== 'mobile-3x' || !available.some(other => other.id === 'mobile'))).map(p => {
        const id = p.id === 'mobile-3x' ? 'mobile' : p.id==='readable'?'default':p.id;
        return { id, name: id === 'mobile' ? 'Mobile' : id==='default'?'Default':p.name, aliases: p.id === 'mobile-3x' ? ['mobile-3x'] : id==='default'?['readable','classic','default-no-hillshade']:[],
          hidden: hidden.has(id), factor: p.factor, refined: p.refined, raster: `${origin(req)}/${id}/{z}/{x}/{y}.png`,
          ...(mapterhornExportProfile(p)?{
            rasterGlo30Hillshade:`${origin(req)}/export/glo30/v1/{opacity}/${id}/{z}/{x}/{y}.png`,
            rasterGlo30HillshadeProvider:`${origin(req)}/export/glo30/v1/{opacity}/${id}/{provider}/{z}/{x}/{y}.png`,
            rasterMapterhornHillshade:`${origin(req)}/export/mapterhorn/v1/{opacity}/${id}/{z}/{x}/{y}.png`,
            rasterMapterhornHillshadeProvider:`${origin(req)}/export/mapterhorn/v1/{opacity}/${id}/{provider}/{z}/{x}/{y}.png`,
          }:{}),
          ...(id==='default'?{
            rasterComputeHillshade:`${origin(req)}/ready/default-computed-hillshade/{z}/{x}/{y}.png`,
            rasterComputeHillshadeProvider:`${origin(req)}/ready/default-computed-hillshade/{provider}/{z}/{x}/{y}.png`,
            rasterComputeShade:{mode:'compute',opacity:COMPUTED_PRESET_OPACITY,alphaScale:COMPUTED_ALPHA_SCALE},
          }:{}),
          ...(['default','default-vector-hillshade'].includes(id)?{
            rasterNoHillshade:`${origin(req)}/default-no-hillshade/{z}/{x}/{y}.png`,
            rasterNoHillshadeProvider:`${origin(req)}/raster/default-no-hillshade/{provider}/{z}/{x}/{y}.png`,
            hillshadeMode:id==='default'?'light':'global-vector',
            rasterShade:id==='default'?{mode:'light',opacity:0.7}:{mode:'global-vector',opacity:VECTOR_PRESET_OPACITY,styleOpacityScale:VECTOR_STYLE_OPACITY_SCALE},
          }:{}),
          ...(p.contourDataset ? { contourRevision: p.contourDataset.revision } : {}),
          ...(p.reliefDatasets ? { relief: p.reliefDatasets } : {}),
          ...(usesRelief(p.id)?{rasterReady:`${origin(req)}/ready/${id}/{z}/{x}/{y}.png`,overlay:isReliefOverlay(p.id),reliefSource:'survey',
            computed:Object.fromEntries(['auto',...Object.values(providers).filter(provider=>provider.type==='vector'&&!provider.hidden).map(provider=>provider.id)].map(provider=>[provider,fallbackDataset(p.reliefDatasets,provider,{regionRevision})]))}:{} ) };
      }),
      automatic: { style:'/styles/auto.json', raster: `${origin(req)}/raster/{z}/{x}/{y}.png`, tileSize: config.tilePx, maxzoom: Math.min(MAX_MAP_ZOOM, providers.qld.maxzoom), bounds: [-180,-85.05112878,180,85.05112878], attribution: `${providers.qld.attribution}; ${providers.nsw.attribution}; ${providers.world?.attribution||'Esri'}`,
        renderGrid:{metatileSize:config.metatileSize,bufferPx:config.renderBufferPx} },
      providers: Object.values(providers).filter(p=>!p.hidden).map(p => ({
        id: p.id, name: p.name, type: p.type, bounds: p.bounds, center: p.center, zoom: p.zoom,
        ...(p.previewOnly ? { previewOnly: true, note: p.note } : {}),
        minzoom: p.minzoom, maxzoom: Math.min(MAX_MAP_ZOOM, p.maxzoom), tileSize: p.type === 'raster' ? 256 : config.tilePx,
        bakedHillshade: !!p.bakedHillshade,
        attribution: p.attribution, style: `/styles/${p.id}.json`,
        raster: `${origin(req)}/raster/${p.id}/{z}/{x}/{y}.png`,
      })),
    });
  });
  app.get('/api/contours', async (_req, res) => {
    await contours.refresh();
    res.set('Cache-Control', 'no-store').json(contours.status());
  });
  async function style(req, res) {
    if(req.params.provider==='auto') {
      const prepared=await styles.getAuto(providers,await profileFor(req),{browser:true});
      return res.set('Cache-Control','no-cache').json(absoluteStyle(prepared.style,origin(req)));
    }
    const p = providerFor(req);
    const browserStyle = absoluteStyle((await styles.get(p, await profileFor(req))).style, origin(req));
    // Bypass previously cached raw Esri tiles without invalidating PNG caches.
    if (p.id === 'qld') for (const source of Object.values(browserStyle.sources || {})) {
      if (source.type === 'vector') source.tiles = source.tiles.map(url => {
        const [pathname,query]=url.split('?');
        if(!pathname.startsWith(`${origin(req)}/vector/qld/`))return url;
        const params=new URLSearchParams(query||'');params.set('values','2');
        return `${pathname}?${params}`;
      });
    }
    if (p.tileMap) for (const source of Object.values(browserStyle.sources || {})) {
      // Only the provider's base tiles are sparse; prepared 2 m contours have
      // their own complete pyramid. Keep this browser option out of native
      // rendering styles and their existing cache revisions.
      const tiles = `${origin(req)}/vector/${p.id}/{z}/{x}/{y}.pbf`;
      if (source.type === 'vector' && source.tiles?.length && source.tiles.every(url => url.split('?')[0] === tiles)) {
        source.sparse = true;
        source.tiles = source.tiles.map(url => {
          const query = new URLSearchParams(url.split('?')[1] || ''); query.set('sparse', '1');
          // Keep XYZ template braces intact and retain prepared/study contour
          // exclusions when a native source is cloned for fallback coverage.
          return `${tiles}?${query}`;
        });
      }
    }
    res.set('Cache-Control', 'no-cache').json(browserStyle);
  }
  app.get('/style.json', style);
  app.get('/styles/:provider.json', style);
  app.get('/styles/:profile/:provider.json', style);
  app.get('/contours/nsw/:revision/:z/:x/:y.pbf', fileRequest(async (req, res, signal) => {
    const tile = parseTile(req.params, 22);
    if (!tile) throw httpError('Invalid contour tile coordinates', 400);
    const exclusion=contourExclusion(req.query.excludeContours);
    const region=req.query.region;
    const detail=regionDetail(req);
    if(region!==undefined&&region!=='nsw')throw httpError('Invalid contour region',400);
    const original = await contours.readTile(req.params.revision, tile);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    if (!original) return res.status(204).end();
    const data=region||exclusion?await vectorTransforms.transform(original,{region,regionDetail:detail,tile,exclusion},{signal}):original;
    signal.throwIfAborted();
    res.type('application/x-protobuf');
    if (data[0] === 0x1f && data[1] === 0x8b) res.set('Content-Encoding', 'gzip');
    res.send(data);
  }));
  app.get('/api/relief', (req,res) => {
    if (['hillshade-mosaic', 'hillshade-mosaic-overlay'].includes(req.query.profile)) throw httpError('Mosaic hillshade has been removed',404);
    res.set('Cache-Control','no-store').json(automaticRelief.status());
  });
  app.get('/api/relief/changes/:provider/:from/:to', (req,res) => res.set('Cache-Control','no-store')
    .json(automaticRelief.changes?.(req.params.provider,req.params.from,req.params.to)||{tiles:null}));
  app.get('/overlays/hillshade/compute-v1/:provider/:z/:x/:y.png',fileRequest(async(req,res,signal)=>{
    const tile=parseTile(req.params,MAX_MAP_ZOOM),provider=req.params.provider;
    if(!tile)throw httpError('Invalid computed fallback tile coordinates',400);
    if(provider!=='auto')providerFor(req,'vector');
    const references=fallbackReferences(req.query,provider,regionRevision);
    const result=await computedFallback.readTile(provider,tile,references,{priority:resourcePriority(req),enqueue:req.get('X-QTopo-Priority')==null});
    signal.throwIfAborted();res.set('Cache-Control',result.immutable?'public, max-age=604800':'no-store');res.type('image/png').send(result.data);
  }));
  app.get('/relief-auto/:provider/:snapshot/:z/:x/:y.png', async (req,res) => {
    const tile = parseTile(req.params, MAX_MAP_ZOOM);
    if (!tile) throw httpError('Invalid relief tile coordinates',400);
    validateComputedRequest(req.query,regionRevision);
    if(req.query.region && req.query.region !== req.params.provider)throw httpError('Computed hillshade region must match its provider',400);
    const result = await automaticRelief.readTile(req.params.provider,req.params.snapshot,tile,
      // Native metatile buffers are speculative. rasterFile already queues
      // the requested map footprint; browser source requests queue themselves.
      {base:req.query.base,priority:resourcePriority(req),enqueue:req.get('X-QTopo-Priority')==null,manual:relief});
    res.set('Cache-Control',result.immutable?'public, max-age=31536000, immutable':'no-store');
    res.type('image/png').send(await computedHillshade.readTile(result.data,{...req.query,tile}));
  });
  app.get('/relief/:provider/:revision/:z/:x/:y.png', async (req, res) => {
    const tile = parseTile(req.params, MAX_MAP_ZOOM);
    if (!tile) throw httpError('Invalid relief tile coordinates', 400);
    validateComputedRequest(req.query,regionRevision);
    if(req.query.region && req.query.region !== req.params.provider)throw httpError('Computed hillshade region must match its provider',400);
    const result = await relief.readTile(req.params.provider, req.params.revision, tile);
    // Even absent/corrupt relief is a valid transparent raster, never a native
    // renderer error or a sparse-source ancestor retry. Faults are not immutable.
    res.set('Cache-Control', result.immutable ? 'public, max-age=31536000, immutable' : 'no-store');
    res.type('image/png').send(await computedHillshade.readTile(result.data,{...req.query,tile}));
  });
  app.get('/satellite/:source/:z/:x/:y.:format', fileRequest(async (req, res, signal) => {
    const source = req.params.source;
    if (!['world-imagery','best-regional','copernicus','copernicus-environment'].includes(source)) throw httpError('Unknown satellite imagery source',404);
    const environment=source==='copernicus-environment';
    const acquisition=source==='copernicus'&&req.params.format==='json';
    const fallbackLabel=source==='best-regional'&&req.params.format==='json';
    if (!acquisition&&!fallbackLabel&&req.params.format !== (source === 'copernicus'||environment ? 'png' : source==='best-regional'?'img':'jpg')) throw httpError('Invalid satellite tile format',400);
    const tile = parseTile(req.params, environment?13:source === 'copernicus'?16:23);
    if (!tile) throw httpError('Invalid satellite tile coordinates',400);
    if(environment) {
      const result=await satellite.readEnvironment(tile,holdFile,req.query);
      signal.throwIfAborted();headers(res,3600);
      res.set('X-QTopo-Environment',JSON.stringify(result.provenance));
      return sendFile(res,result.path,result.contentType);
    }
    if(acquisition) {
      const result=await satellite.readAcquisition(tile,holdFile,req.query);
      signal.throwIfAborted();headers(res,3600);
      if(result.status==='unavailable')res.set('Cache-Control','no-store');
      return res.json(result);
    }
    if(fallbackLabel) {
      const result=req.query.worldFallback==='0'?{anchor:null}:await satellite.readFallbackLabel(tile,holdFile,resourcePriority(req));
      signal.throwIfAborted();headers(res,60);
      return res.json(result);
    }
    if(source==='best-regional'&&req.query.rawBc==='1'){
      const result=await satellite.readBrowserRegional(tile,holdFile,resourcePriority(req));
      signal.throwIfAborted();
      headers(res,result?3600:30);
      if(!result)return res.status(204).end();
      return res.type('image/png').send(result.bytes);
    }
    // Don't speculate on Copernicus (which can consume account quota), study
    // imagery calculations, inspection HEADs, or other background requests.
    const prefetchable = source === 'world-imagery' || source === 'best-regional';
    const finish = prefetchable && satellitePrefetchRadius && req.method === 'GET' && req.get('X-QTopo-Priority') == null
      ? prefetch.begin('satellite:'+source+(source==='best-regional'&&req.query.worldFallback==='0'?':regional-only':''), tile, requestFocus.observe(req.ip, tile))
      : () => {};
    let success = false;
    try {
      const result = await satellite.readTile(source,tile,holdFile,req.query,resourcePriority(req));
      signal.throwIfAborted(); headers(res, (result.empty ? config.emptyTTL : Math.min(result.ttl,3600000)) / 1000);
      if (result.empty) return res.status(404).end();
      if (result.data) res.type(result.contentType).send(result.data);
      else await sendFile(res,result.path,result.contentType);
      success = true;
    } finally { finish(success); }
  }));
  app.get('/overlays/backroad-status/:z/:x/:y.mvt', fileRequest(async (req,res,signal)=>{
    if(!config.backroadStatusEnabled)throw httpError('Backroad Status is disabled',404);
    const tile=parseTile(req.params,BACKROAD_MAX_ZOOM);
    if(!tile||tile.z<BACKROAD_MIN_ZOOM||Object.keys(req.query).length)throw httpError('Invalid Backroad Status tile request',400);
    if(!backroadTileIntersects(tile)){headers(res,300);return res.status(204).end();}
    const {z,x,y}=tile;
    // The documented .mvt URL redirects to this canonical path on the same host.
    const url='https://tiles.backroadstatus.com/roads/'+z+'/'+x+'/'+y;
    const file=path.join(config.resourceDir,'v2','backroad-status',String(z),String(x),y+'.pbf');
    await holdFile(file);
    const result=await cache.get({file,url,ttl:3600000,kind:'pbf',maxBytes:2*1024**2,emptyStatuses:[204,404],logTag:'BACKROAD'});
    signal.throwIfAborted();
    headers(res,300);
    if(result.empty)return res.status(204).end();
    await sendFile(res,result.path,'application/vnd.mapbox-vector-tile');
  }));
  app.get('/overlays/backroad-status/:layer/:z/:x/:y.mvt',fileRequest(async(req,res,signal)=>{
    if(!config.backroadStatusEnabled)throw httpError('Backroad Status is disabled',404);
    const {layer}=req.params,entry=Object.hasOwn(BACKROAD_CONTEXT,layer)?BACKROAD_CONTEXT[layer]:null;
    if(!entry||layer==='fire')throw httpError('Unknown vector context layer',404);
    const tile=parseTile(req.params,entry.maxzoom);
    if(!tile||tile.z<entry.minzoom||Object.keys(req.query).length)throw httpError('Invalid Backroad context tile',400);
    if(!backroadTileIntersects(tile,entry.bounds)){headers(res,300);return res.status(204).end();}
    const {z,x,y}=tile;
    const url=layer==='closures'?'https://backroadstatus.com/api/zones/tiles/'+z+'/'+x+'/'+y+'.mvt':'https://tiles.backroadstatus.com/cutblocks/'+z+'/'+x+'/'+y;
    const file=path.join(config.resourceDir,'v2','backroad-status',layer,String(z),String(x),y+'.pbf');
    await holdFile(file);
    const result=await cache.get({file,url,ttl:layer==='closures'?300000:3600000,kind:'pbf',maxBytes:4*1024**2,emptyStatuses:[204,404],logTag:'BACKROAD'});
    signal.throwIfAborted();
    headers(res,layer==='closures'?60:300);
    if(result.empty)return res.status(204).end();
    await sendFile(res,result.path,'application/vnd.mapbox-vector-tile');
  }));
  app.get('/overlays/backroad-status/fire/:z/:x/:y.geojson',fileRequest(async(req,res,signal)=>{
    if(!config.backroadStatusEnabled)throw httpError('Backroad Status is disabled',404);
    const tile=parseTile(req.params,14);
    if(!tile||tile.z<8||Object.keys(req.query).length)throw httpError('Invalid wildfire tile request',400);
    const result=backroadTileIntersects(tile,BACKROAD_CONTEXT.fire.bounds)?await backroadFire.readTile(tile):{type:'FeatureCollection',features:[]};
    signal.throwIfAborted();headers(res,60);res.type('application/geo+json').send(JSON.stringify(result));
  }));
  app.get('/terrain/mapterhorn/:z/:x/:y.webp', fileRequest(async (req, res, signal) => {
    const tile = parseTile(req.params, MAPTERHORN_MAX_ZOOM);
    if (!tile) throw httpError('Invalid Mapterhorn tile coordinates', 400);
    const result = await mapterhorn.readTile(tile, holdFile);
    signal.throwIfAborted(); headers(res, (result.empty ? config.emptyTTL : MAPTERHORN_TTL) / 1000);
    // A real 404 lets MapLibre use an ancestor where fine coverage is absent.
    if (result.empty) return res.status(404).end();
    await sendFile(res, result.path, 'image/webp');
  }));
  app.get('/overlays/hillshade/glo30-v1/:z/:x/:y.png',fileRequest(async(req,res,signal)=>{
    const tile=parseTile(req.params,GLO30_MAX_ZOOM);
    if(!tile)throw httpError('Invalid GLO-30 hillshade tile',400);
    const file=await glo30Hillshade.readTile(tile,holdFile);
    signal.throwIfAborted();headers(res,GLO30_TTL/1000);await sendFile(res,file,'image/png');
  }));
  app.get(['/overlays/hillshade/light-v1/:z/:x/:y.png','/overlays/hillshade/light-v2/:z/:x/:y.png','/overlays/hillshade/light-v3/:z/:x/:y.png'], fileRequest(async (req, res, signal) => {
    const tile = parseTile(req.params, MAX_MAP_ZOOM);
    if (!tile) throw httpError('Invalid Light hillshade tile', 400);
    const result = await lightHillshade.readTile(tile, holdFile);
    signal.throwIfAborted(); headers(res, (result.empty ? config.emptyTTL : LIGHT_HILLSHADE_TTL) / 1000);
    await sendFile(res, result.path, 'image/png');
  }));
  app.get(['/overlays/hillshade/global-vector-v2/:z/:x/:y.png','/overlays/hillshade/global-vector-v3/:z/:x/:y.png'], fileRequest(async (req,res,signal) => {
    const tile=parseTile(req.params,MAX_MAP_ZOOM);
    if(!tile)throw httpError('Invalid global vector hillshade tile',400);
    if(actions.cacheBusy)throw httpError('Rendered tiles are being cleared; please retry shortly.',503);
    const profile={id:'global-vector-hillshade',name:'Global vector hillshade',factor:1,revision:3,noHillshade:true};
    const interest={...requestFocus.observe(req.ip,tile).forTile(tile),signal};
    activeRasterRequests++;
    try {
      const result=await rasterFile(providers['world-hillshade'],tile,PRIORITY.REQUEST,0,interest,profile);
      signal.throwIfAborted();await deliverRaster(res,result,profile);
    } finally {activeRasterRequests--;}
  }));
  const stravaTile=fileRequest(async(req,res,signal)=>{
    const tile=parseTile(req.params,15);if(!tile)throw httpError('Invalid heatmap tile',400);
    const {activity='all',color='bluered'}=req.params;
    if(!isHeatmapActivity(activity)||!isHeatmapColor(color))throw httpError('Unknown Strava activity or colour',400);
    const source = stravaSources.find(item => item.id === (req.params.source || 'global'));
    if (!source) throw httpError('Unknown Strava heatmap source',404);
    if (req.query.rev !== undefined && req.query.rev !== source.revision) throw httpError('Heatmap source changed; reload the map',409);
    const result=await heatmapTiles.readTile(source,activity,color,tile,holdFile);
    signal.throwIfAborted();headers(res,Math.floor((result.maxAgeMs ?? (result.empty?config.emptyTTL:source.ttlHours*3600000))/1000));
    res.set('X-QTopo-Heatmap-Source',source.id).set('X-QTopo-Heatmap-Revision',source.revision);
    if(result.empty)return res.set('X-QTopo-Empty','1').type('image/png').send(EMPTY_RASTER);
    await sendFile(res,result.path,'image/png');
  });
  app.get('/overlays/strava/sources/:source/:activity/:color/:z/:x/:y.png',stravaTile);
  app.get('/overlays/strava/:activity/:color/:z/:x/:y.png',stravaTile);
  app.get('/overlays/strava/:z/:x/:y.png',stravaTile);
  if(routeReview)app.get('/api/routing/trails/:provider/plan',fileRequest(async(req,res,signal)=>{
    const p=providerFor(req,'vector');
    if(!require('./lib/routing-trails').supportsMappedLines(p.id))throw httpError('Unknown routing trail provider',404);
    if(typeof req.query.bounds!=='string'||req.query.bounds.length>160||!req.query.bounds.split(',').every(value=>value.trim()!==''))throw httpError('Invalid trail bounds',400);
    const plan=await require('./lib/routing-trails').planMappedLineTiles(req.query.bounds.split(',').map(Number),p,nativeZoom,{signal});
    signal.throwIfAborted();headers(res,3600);res.json(plan);
  }));
  if(routeReview)app.get('/api/routing/trails/:provider/:z/:x/:y.json',fileRequest(async(req,res,signal)=>{
    if(Object.keys(req.query).some(key=>key!=='roads')||(req.query.roads!==undefined&&!['0','1'].includes(req.query.roads)))throw httpError('Invalid roads option',400);
    const p=providerFor(req,'vector');let tile=coordinates(req,p);
    const {routingVectorZoom,supportsMappedLines,strictMappedLines}=require('./lib/routing-trails');
    if(!supportsMappedLines(p.id))throw httpError('Unknown routing trail provider',404);
    const routingZoom=routingVectorZoom(p);
    if(tile.z>routingZoom||(p.id==='vic'&&tile.z<13)||(!p.tileMap&&tile.z!==routingZoom))throw httpError('Invalid routing trail zoom',400);
    if(p.tileMap) {
      const z=await nativeZoom(p,tile);signal.throwIfAborted();
      if(p.id==='vic'&&(z===null||z<13))throw httpError('Detailed Vicmap trail coverage is unavailable for this tile',422);
      if(z===null)return res.json({type:'FeatureCollection',features:[]});
      if(z<tile.z)tile={z,x:Math.floor(tile.x/2**(tile.z-z)),y:Math.floor(tile.y/2**(tile.z-z))};
    }
    const result=await vectorTile(p,tile);signal.throwIfAborted();
    if(result.empty&&strictMappedLines(p.id))throw httpError('Mapped trail source tile is unavailable',422);
    const data=result.empty?{type:'FeatureCollection',features:[]}:await require('./lib/routing-trails').decodeTrails(await fs.readFile(result.path),p.id,tile,{includeRoads:req.query.roads==='1'});
    signal.throwIfAborted();headers(res,result.empty?Math.floor(config.emptyTTL/1000):3600);res.json(data);
  }));
  if(routeReview)app.get('/api/routing/streams/:provider/plan',fileRequest(async(req,res,signal)=>{
    const p=providerFor(req,'vector');
    if(!require('./lib/routing-trails').supportsMappedLines(p.id))throw httpError('Unknown routing stream provider',404);
    if(typeof req.query.bounds!=='string'||req.query.bounds.length>160||!req.query.bounds.split(',').every(value=>value.trim()!==''))throw httpError('Invalid stream bounds',400);
    const plan=await require('./lib/routing-streams').planStreamTiles(req.query.bounds.split(',').map(Number),p,nativeZoom,{signal});
    signal.throwIfAborted();headers(res,3600);res.json(plan);
  }));
  if(routeReview)app.get('/api/routing/streams/:provider/:z/:x/:y.json',fileRequest(async(req,res,signal)=>{
    if(Object.keys(req.query).length)throw httpError('Invalid stream tile options',400);
    const p=providerFor(req,'vector');if(!require('./lib/routing-trails').supportsMappedLines(p.id))throw httpError('Unknown routing stream provider',404);let tile=coordinates(req,p);
    const maxZoom=require('./lib/routing-streams').streamZoom(p);
    if(tile.z>maxZoom||(p.id==='vic'&&tile.z<12)||(p.id==='canada'&&tile.z!==maxZoom)||(!p.tileMap&&tile.z!==maxZoom))throw httpError('Invalid routing stream zoom',400);
    if(p.tileMap) {
      const z=await nativeZoom(p,tile);signal.throwIfAborted();
      if(p.id==='canada'&&z!==maxZoom)throw httpError('Canadian stream coverage changed; reload and retry',409);
      if(p.id==='vic'&&(z===null||z<12))throw httpError('Detailed Vicmap stream coverage is unavailable for this tile',422);
      if(z===null)return res.json({type:'FeatureCollection',features:[]});
      if(z<tile.z)tile={z,x:Math.floor(tile.x/2**(tile.z-z)),y:Math.floor(tile.y/2**(tile.z-z))};
    }
    const result=await vectorTile(p,tile);signal.throwIfAborted();
    if(result.empty&&['canada','vic','world'].includes(p.id))throw httpError('Mapped stream source tile is unavailable',422);
    const data=result.empty?{type:'FeatureCollection',features:[]}:await require('./lib/routing-streams').decodeStreams(await fs.readFile(result.path),p.id,tile);
    signal.throwIfAborted();headers(res,result.empty?Math.floor(config.emptyTTL/1000):3600);res.json(data);
  }));
  if(routeReview)app.get('/api/routing/region',fileRequest(async(req,res)=>{
    const [w,s,e,n]=require('./lib/routing-polygons').mappedPolygonBounds(req.query.bounds);
    const lng=(w+e)/2,lat=(s+n)/2,z=22,dim=2**z;
    const x=Math.floor((lng+180)/360*dim),y=Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*dim);
    const {region,regions}=regionCoverage({z,x,y});
    // A boundary pixel can meet two sources; prefer the mapped side over
    // World for routing evidence. Study display keeps its own source policy.
    res.json({provider:region==='border'?regions.find(id=>id!=='world')||'world':region});
  }));
  if(routeReview)app.get('/api/routing/polygons/:provider/plan',fileRequest(async(req,res,signal)=>{
    if(Object.keys(req.query).some(key=>!['bounds','kind'].includes(key)))throw httpError('Invalid mapped polygon options',400);
    const p=providerFor(req,'vector'),{kind='water'}=req.query;
    const {planMappedPolygonTiles}=require('./lib/routing-polygons');
    const plan=await planMappedPolygonTiles(req.query.bounds,p,nativeZoom,{kind,signal});
    signal.throwIfAborted();headers(res,3600);res.json(plan);
  }));
  if(routeReview)app.get('/api/routing/polygons/:provider/:z/:x/:y.json',fileRequest(async(req,res,signal)=>{
    if(Object.keys(req.query).some(key=>!['bounds','kind'].includes(key)))throw httpError('Invalid mapped polygon options',400);
    const p=providerFor(req,'vector'),tile=coordinates(req,p),{kind='water'}=req.query;
    const {mappedPolygonSource,mappedPolygonBounds,decodeMappedPolygons,MAX_ZOOM}=require('./lib/routing-polygons');
    const source=mappedPolygonSource(p.id,kind);
    if(!source)throw httpError('Mapped polygon source is unavailable',404);
    if(tile.z>MAX_ZOOM||tile.z<source.minZoom)throw httpError('Invalid mapped polygon zoom',400);
    const bounds=mappedPolygonBounds(req.query.bounds);
    if(p.tileMap&&await nativeZoom(p,tile)!==tile.z)throw httpError('Mapped polygon coverage changed; reload and retry',409);
    const result=await vectorTile(p,tile);signal.throwIfAborted();
    if(result.empty)throw httpError('Mapped polygon source tile is unavailable',422);
    const data=await decodeMappedPolygons(await fs.readFile(result.path),p.id,tile,bounds,kind);
    signal.throwIfAborted();headers(res,3600);res.json(data);
  }));
  if(routeReview)app.get('/api/routing/intermittent-water/region',fileRequest(async(req,res)=>{
    const [w,s,e,n]=require('./lib/routing-intermittent-water').intermittentWaterBounds(req.query.bounds);
    const lng=(w+e)/2,lat=(s+n)/2,z=22,dim=2**z;
    const x=Math.floor((lng+180)/360*dim),y=Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*dim);
    res.json({provider:regionCoverage({z,x,y}).region==='vic'?'vic':null});
  }));
  if(routeReview)app.get('/api/routing/intermittent-water/:provider/plan',fileRequest(async(req,res,signal)=>{
    const p=providerFor(req,'vector'),{intermittentWaterBounds,planIntermittentWaterTiles}=require('./lib/routing-intermittent-water');
    const bounds=intermittentWaterBounds(req.query.bounds),plan=await planIntermittentWaterTiles(bounds,p,nativeZoom,{signal});
    signal.throwIfAborted();headers(res,3600);res.json(plan);
  }));
  if(routeReview)app.get('/api/routing/intermittent-water/:provider/:z/:x/:y.json',fileRequest(async(req,res,signal)=>{
    const p=providerFor(req,'vector'),tile=coordinates(req,p),{intermittentWaterBounds,decodeIntermittentWater,TIDAL_SOURCES}=require('./lib/routing-intermittent-water');
    const source=TIDAL_SOURCES[p.id];
    if(!source)throw httpError('Mapped intermittent water is unavailable for this basemap',404);
    const bounds=intermittentWaterBounds(req.query.bounds);
    if(tile.z>source.zoom||tile.z<(source.minZoom??source.zoom))throw httpError('Invalid intermittent-water zoom',400);
    if(p.tileMap&&await nativeZoom(p,tile)!==tile.z)throw httpError('Intermittent-water coverage changed; reload and retry',409);
    const result=await vectorTile(p,tile);signal.throwIfAborted();
    if(result.empty)throw httpError('Mapped intermittent-water tile is unavailable',422);
    const data=await decodeIntermittentWater(await fs.readFile(result.path),tile,bounds,p.id);
    signal.throwIfAborted();headers(res,3600);res.json(data);
  }));
  if(routeReview)app.get('/api/routing/vegetation/:provider/plan',fileRequest(async(req,res,signal)=>{
    const p=providerFor(req,'vector'),{vegetationBounds,planVegetationTiles}=require('./lib/routing-vegetation');
    const bounds=vegetationBounds(req.query.bounds),plan=await planVegetationTiles(bounds,p,nativeZoom,{signal});
    signal.throwIfAborted();headers(res,3600);res.json(plan);
  }));
  if(routeReview)app.get('/api/routing/vegetation/:provider/:z/:x/:y.json',fileRequest(async(req,res,signal)=>{
    const p=providerFor(req,'vector'),tile=coordinates(req,p),{vegetationBounds,decodeVegetation,LAYERS}=require('./lib/routing-vegetation');
    const bounds=vegetationBounds(req.query.bounds);
    const routingZoom=require('./lib/routing-trails').routingVectorZoom(p);
    if(!LAYERS[p.id]||tile.z>routingZoom||(!p.tileMap&&tile.z!==routingZoom))throw httpError('Invalid vegetation source or zoom',400);
    if(p.tileMap&&await nativeZoom(p,tile)!==tile.z)throw httpError('Vegetation coverage changed; reload and retry',409);
    const result=await vectorTile(p,tile);signal.throwIfAborted();
    if(result.empty)throw httpError('Mapped vegetation tile is unavailable',422);
    const data=await decodeVegetation(await fs.readFile(result.path),p.id,tile,bounds);
    signal.throwIfAborted();headers(res,3600);res.json(data);
  }));
  app.get('/vector/:provider/:z/:x/:y.pbf', vector);
  app.get('/vector/:z/:x/:y.pbf', vector);
  function exportMapterhorn(req,res){
    if(Object.keys(req.query).length)throw httpError('Unexpected parameters on Mapterhorn export',400);
    req.mapterhornOpacity=mapterhornOpacity(req.params.opacity);
    return req.params.provider?raster(req,res):automaticRaster(req,res);
  }
  app.get(['/export/mapterhorn/v1/:opacity/:profile/:provider/:z/:x/:y.png','/export/mapterhorn/v1/:opacity/:profile/:z/:x/:y.png'],exportMapterhorn);
  app.get(['/export/glo30/v1/:opacity/:profile/:provider/:z/:x/:y.png','/export/glo30/v1/:opacity/:profile/:z/:x/:y.png'],(req,res)=>{
    if(Object.keys(req.query).length)throw httpError('Unexpected parameters on GLO-30 export',400);
    req.glo30Opacity=mapterhornOpacity(req.params.opacity,'GLO-30');
    return req.params.provider?raster(req,res):automaticRaster(req,res);
  });
  app.get('/raster/:profile/:provider/:z/:x/:y.png', raster);
  for(const profile of reliefProfiles) {
    app.get(`/ready/${profile}/:provider/:z/:x/:y.png`, (req,res)=>{
      req.params.profile=profile;req.terrainComplete=true;return raster(req,res);
    });
    app.get(`/ready/${profile}/:z/:x/:y.png`, (req,res)=>{
      req.params.profile=profile;req.terrainComplete=true;return automaticRaster(req,res);
    });
  }
  app.get('/raster/:provider/:z/:x/:y.png', raster);
  app.get('/raster/:z/:x/:y.png', automaticRaster);
  app.get(shortTile, (req, res) => {
    req.params = { z: req.params[0], x: req.params[1], y: req.params[2] };
    return automaticRaster(req, res);
  });
  app.get(profileTile, (req, res) => {
    req.params = { profile: req.params[0], z: req.params[1], x: req.params[2], y: req.params[3] };
    if(req.params.profile==='default-computed-hillshade')req.terrainComplete=true;
    return automaticRaster(req, res);
  });
  for (const [old, current, extension] of [['tiles_raster', 'raster', 'png'], ['tiles_vector', 'vector', 'pbf']]) {
    app.get(`/${old}/:z/:x/:y.${extension}`, (req, res) => {
      if (!parseTile(req.params)) throw httpError('Invalid tile coordinates', 400);
      res.redirect(308, `/${current}/${req.params.z}/${req.params.x}/${req.params.y}.${extension}`);
    });
  }
  app.use('/fonts', express.static(config.fontDir));
  app.get('/resources/:provider/fonts/:fontstack/:range.pbf', fileRequest(async (req, res, signal) => {
    const {range}=req.params;
    let fontstack=req.params.fontstack,providerId=req.params.provider;
    if(providerId==='auto') {
      const resolved=fontstack==='Open Sans Regular,Arial Unicode MS Regular'?{provider:'local',fontstack}:combinedGlyphRequest(fontstack);
      if(!resolved)throw httpError('Invalid combined font resource',400);
      providerId=resolved.provider;fontstack=resolved.fontstack;
    }
    const p=providerId==='local'?null:providerFor({...req,params:{...req.params,provider:providerId}},'vector');
    const match = /^(\d+)-(\d+)$/.exec(range);
    if (!match || Number(match[1]) % 256 || Number(match[2]) !== Number(match[1]) + 255 || Number(match[2]) > 65535 || !/^[\p{L}\p{N} ,_-]{1,200}$/u.test(fontstack)) throw httpError('Invalid font resource', 400);
    // Review contour labels share the basemap's glyph URL. Their bundled font
    // is not present in the state publisher's font service.
    if(providerId==='local'||fontstack==='Open Sans Regular,Arial Unicode MS Regular') {
      const bundled=path.join(config.fontDir,fontstack,`${range}.pbf`);
      if(await fs.stat(bundled).then(s=>s.isFile()).catch(()=>false)){headers(res);return sendFile(res,bundled,'application/x-protobuf');}
      if(providerId==='local')throw httpError('Bundled font resource unavailable',404);
    }
    if(p.id==='world'&&fontstack.includes(',')) {
      const result=await composedGlyphResource({fontstack,range,provider:p,cache,resourceDir:config.resourceDir,
        ttl:config.resourceTTL,priority:resourcePriority(req),holdFile,written:files.written});
      signal.throwIfAborted();headers(res);return sendFile(res,result.path,'application/x-protobuf');
    }
    const url = `${p.resourceBase}/fonts/${encodeURIComponent(fontstack)}/${range}.pbf`;
    const file = path.join(config.resourceDir, 'v2', p.id, hash(url), `${range}.pbf`);
    await holdFile(file);
    const result = await cache.get({ file, provider: p.id, url, ttl: config.resourceTTL, allowEmpty: false, priority: resourcePriority(req) });
    signal.throwIfAborted();
    headers(res); await sendFile(res, result.path, 'application/x-protobuf');
  }));
  app.get('/resources/:provider/sprites/:file', fileRequest(async (req, res, signal) => {
    const p = providerFor(req, 'vector');
    const name = req.params.file;
    if (!/^sprite(@2x)?\.(png|json)$/.test(name)) throw httpError('Invalid sprite resource', 400);
    const url = p.spriteUrl ? p.spriteUrl + name.slice('sprite'.length) : `${p.spriteBase||p.resourceBase+'/sprites'}/${name}`;
    const kind = name.endsWith('.png') ? 'image' : 'json';
    const file = path.join(config.resourceDir, 'v2', p.id, hash(url), name);
    await holdFile(file);
    const result = await cache.get({ file, provider: p.id, url, ttl: config.resourceTTL, kind, allowEmpty: false, priority: resourcePriority(req) });
    signal.throwIfAborted();
    headers(res); await sendFile(res, result.path, kind === 'image' ? 'image/png' : 'application/json');
  }));
  app.use('/assets', express.static(path.join(config.root, 'assets')));
  app.use('/vendor/maplibre', express.static(path.join(config.root, 'node_modules/maplibre-gl/dist'), { maxAge: '1d', index: false }));
  app.get('/healthz', (_req, res) => res.set('Cache-Control', 'no-store').type('text/plain').send('ok'));
  function status() {
    const renderStats = renderer.stats, cacheStats = cache.stats, storageStats = storage.stats;
    const health = readiness({ renderer: renderStats, cache: cacheStats, storage: storageStats,
      stopping, maintenance: actions.cacheBusy, requestTimeoutMs: config.requestTimeoutMs });
    const signature = health.reasons.map(reason => reason.code).join(',');
    if (signature !== healthSignature) {
      if (signature) L.warn('HEALTH', health.reasons.map(reason => reason.message).join(' '));
      else if (healthSignature) L.log('HEALTH', 'Service readiness recovered.');
      healthSignature = signature;
    }
    return {
      status: health.status, health, storage: storageStats, dataStorage: dataStorage.stats, startedAt, version: require('./package.json').version,
      revision: process.env.BUILD_REVISION || 'development',
      settings: { defaultProfile: config.defaultProfile, tilePx: config.tilePx, metatileSize: config.metatileSize, renderBufferPx: config.renderBufferPx, pngCompression: config.pngCompression, renderConcurrency: config.renderConcurrency, renderQueueLimit: config.renderQueueLimit,
        renderMemoryGuard: config.renderMemoryGuard, renderMemoryHeadroomMb: config.renderMemoryHeadroomMb, renderMemoryHeadroomPercent: config.renderMemoryHeadroomPercent, renderMemoryInitialWorkerMb: config.renderMemoryInitialWorkerMb, renderWorkerMaxRssMb: config.renderWorkerMaxRssMb,
        requestReprioritize: config.requestReprioritize, requestPanThreshold: config.requestPanThreshold, prefetchPreempt: config.prefetchPreempt,
        requestTimeoutSeconds: config.requestTimeoutMs / 1000, cacheMaxBytes: config.cacheMaxBytes, cacheMinFreeBytes: config.cacheMinFreeBytes,
        upstreamConcurrency: config.upstreamConcurrency, vectorTransformWorkers:config.vectorTransformWorkers, prefetchConcurrency: config.prefetchConcurrency, prefetchQueueLimit: config.prefetchQueueLimit, prefetchRadius: config.prefetchRadius, vectorPrefetchRadius: config.vectorPrefetchRadius, satellitePrefetchRadius, prefetchZoom: config.prefetchZoom },
      providers: Object.keys(providers), renderer: renderStats, vectorTransforms:vectorTransforms.stats, cache: cacheStats, prefetch: prefetch.stats,
      requests: requests.stats, styles: styles.stats, contours: contours.status(), relief: automaticRelief.status(),
    };
  }
  app.use(['/status', '/status.html', '/status.js', '/status.css', '/readyz'], (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.get('/readyz', (req, res) => {
    const data = status();
    // Aggregate activity is public; individual tile locations and test areas
    // must not be disclosed through the read-only dashboard.
    const { lastRender, ...renderStats } = data.renderer || {};
    if (req.query.clients === '1') data.clientQueues = mergeClientQueues(renderer.clientQueues || [], prefetch.clientQueues || []);
    res.status(data.health.ready ? 200 : 503).json({ ...data, renderer: renderStats, logsAvailable: admin.canReadLogs(req), flybyAvailable: true });
  });
  // Retired web controls fail for every client, including localhost and
  // trusted proxies. Maintenance is exposed only on the private Unix socket.
  app.use('/api/actions', (_req, res) => res.status(404).set('Cache-Control', 'no-store').json({ error: 'Web controls are unavailable. Use the container CLI.' }));
  for (const [routes, file] of [[['/status', '/status.html'], 'status.html'], ['/status.js', 'status.js'], ['/status.css', 'status.css']]) {
    app.get(routes, (_req, res) => res.sendFile(path.join(config.root, 'admin', file), { cacheControl: false }));
  }
  app.get('/api/logs', admin.authorize, (req, res) => {
    const after = req.query.after ?? '0', session = req.query.session;
    if (typeof after !== 'string' || !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after)) || (session != null && (typeof session !== 'string' || session.length > 64))) throw httpError('Invalid log cursor', 400);
    res.set('Cache-Control', 'no-store').json(L.read(Number(after), session));
  });
  app.get('/api/render-flyby', (req, res) => {
    const after = req.query.after ?? '0', session = req.query.session;
    if (typeof after !== 'string' || !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after)) || (session != null && (typeof session !== 'string' || session.length > 64))) throw httpError('Invalid preview cursor', 400);
    res.set('Cache-Control', 'no-store').json(flyby.read(Number(after), session));
  });
  if(routeReview) {
    app.get('/',routeReview.handle);
    app.get(/^\/routing$/,(_req,res)=>res.redirect(302,'/routing/'));
    app.use('/routing',routeReview.handle);
  }
  app.get('/raster', (_req, res) => res.redirect(302, '/?mode=raster'));
  app.get('/classic', (_req, res) => res.redirect(302,'/?profile=readable'));
  app.use(express.static(path.join(config.root, 'public')));
  app.use((err, req, res, next) => {
    // A cancelled map download is already counted/logged by the close handler.
    // Do not send another response or ask Express to print a duplicate stack.
    if (interruptedResponses.has(err) || (err.status === 499 && (req.aborted || res.destroyed))) return;
    L.err('HTTP', `${req.method} ${req.path}: ${err.message}`);
    if (req.aborted || res.destroyed || res.writableEnded) return;
    if (res.headersSent) return next(err);
    res.set('Cache-Control', 'no-store');
    const status = err.status && err.status >= 400 && err.status <= 599 ? err.status : 502;
    if (status === 503 || status === 504) res.set('Retry-After', '3');
    res.status(status).json({ error: status === 400 || status === 404 ? err.message : 'Map service temporarily unavailable; please retry.' });
  });
  const healthTimer = setInterval(status, 5000); healthTimer.unref();
  return { app, providers, actions, storage, start: () => {
    automaticRelief.start(() => activeRasterRequests > 0 || renderer.stats?.queuedByPriority?.requested > 0 || renderer.stats?.activeByPriority?.requested > 0);
    return contours.start();
  }, async close() {
    stopping = true; storageClosing=true; clearInterval(healthTimer); actions.close(); prefetch.close(); renderer.close(); heatmapTiles.close(); cache.close?.();routeReview?.close();accountHttp?.close();
    await dataStorage.close();
    await storage.close(); // Finish structured-cache eviction before closing its index.
    cachePins?.close();
    return Promise.all([vectorTransforms.close(),satellite.close(),contours.close(), relief.close(), automaticRelief.close()]);
  } };
}
async function main() {
  const config = loadConfig();
  const instance = await createApp(config);
  const control = await listenControl(instance.actions, socketPath(config.port));
  const server = instance.app.listen(config.port, '0.0.0.0', () => {
    instance.app.locals.internalOrigin = `http://127.0.0.1:${server.address().port}`;
    instance.start().catch(error => L.err('CONTOURS', `Background preparation could not start: ${error.message}`));
    L.sys(`Listening on port ${server.address().port}; /raster/{z}/{x}/{y}.png serves QLD + NSW vectors automatically (${config.tilePx}px)`);
    L.sys(`Render concurrency ${config.renderConcurrency}; prefetch ${config.prefetchRadius ? `up to ${config.prefetchConcurrency} tiles, radius ${config.prefetchRadius}, zoom ${config.prefetchZoom ? '±1' : 'off'}` : 'off'}`);
    L.sys(`Vector renders ${config.metatileSize}×${config.metatileSize} tiles with ${config.renderBufferPx}px logical padding; each output remains ${config.tilePx}px`);
    L.sys('Status is public and read-only. Tests and rendered-cache clearing use the container CLI; browsing tile purge requires a site administrator.');
  });
  let stopping = false;
  const stop = () => {
    if (stopping) return; stopping = true;
    Promise.all([instance.close(), new Promise(resolve => control.close(resolve)), new Promise(resolve => server.close(resolve))])
      .then(() => process.exit(0), error => { L.err('STOP', error.message); process.exit(1); });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}
if (require.main === module) main().catch(err => { L.err('BOOT', err.stack); process.exit(1); });
module.exports = { createApp };
