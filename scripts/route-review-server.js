#!/usr/bin/env node
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream');
const { createHash, randomBytes } = require('node:crypto');
const {createStudyJobs,readStudyBody,hasProvisionedNswLidar} = require('./route-study-jobs');
const {createCorridorChecks} = require('./route-corridor');
const {sanitizeDemoSnapshot}=require('../lib/demo-study');
const {maxCells} = require('../tools/route-review/limits.json');
const {createMapterhornCoverage}=require('../lib/mapterhorn-coverage');
const {createRegionalDemCoverage}=require('../lib/regional-dem-coverage');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.geojson': 'application/geo+json', '.png': 'image/png', '.ico': 'image/x-icon', '.pbf': 'application/x-protobuf', '.f32': 'application/octet-stream' };

function hashFile(file) {
  const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(8*1024**2),fd=fs.openSync(file,'r');
  try{let bytes;while((bytes=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,bytes));}
  finally{fs.closeSync(fd);}
  return hash.digest('hex');
}

function createReviewHandler({ dataDir, vendorDir = path.join(ROOT, 'node_modules/maplibre-gl/dist'), fontDir = path.join(ROOT, 'assets/fonts'),
  studiesDir, studyCacheDir, workerScript, fetcherDir, maxRetainedBytes, minFreeBytes, studyRunner, studyStatfs, embedded = false, initializeEmpty = false, hashAsset = hashFile, terrainFetch = fetch, coverageFetch = fetch, corridorRunner, studyIdentity=()=>null, studyFolders=()=>null, requireStudyAccount=false, onStudyDeleted = () => {}, onStudyReleased = () => {}, onStorageChanged = () => {}, setStudySources=()=>true, admitRawStudyBytes=()=>true }) {
  if(initializeEmpty) {
    fs.mkdirSync(dataDir,{recursive:true,mode:0o700});
    const target=path.join(dataDir,'manifest.json');
    if(!fs.existsSync(target)) {
      const datasetId=randomBytes(32).toString('hex'),temporary=path.join(dataDir,`.manifest-${datasetId}.tmp`);
      fs.writeFileSync(temporary,JSON.stringify({version:2,datasetId,cases:[]}),{flag:'wx',mode:0o600});
      try{fs.linkSync(temporary,target);}catch(error){if(error.code!=='EEXIST')throw error;}
      finally{fs.unlinkSync(temporary);}
    }
  }
  const dataRoot = fs.realpathSync(dataDir);
  const mapterhornCoverage=createMapterhornCoverage({fetchImpl:coverageFetch});
  const regionalDemCoverage=createRegionalDemCoverage({fetchImpl:coverageFetch});
  let terrainCache, terrainStorage, terrainTiles, terrainFiles;
  function standaloneTerrain() {
    if (!terrainTiles) {
      const root=path.join(dataRoot,'.map-cache'),ttl=7*24*60*60*1000;
      const config={resourceDir:root,vectorDir:root,rasterDir:root,resourceTTL:ttl,vectorTTL:ttl,rasterTTL:ttl,
        emptyTTL:1800000,cacheMaxBytes:256*1024**2,cacheMinFreeBytes:512*1024**2,cleanupInterval:3600000};
      terrainFiles=require('../lib/cache-files').createCacheFiles();
      terrainStorage=require('../lib/cache-storage').createCacheStorage(config,undefined,{files:terrainFiles});
      terrainFiles.written=size=>terrainStorage.written(size);
      terrainCache=require('../lib/cache').createCache({files:terrainFiles,fetchImpl:terrainFetch,concurrency:8});
      terrainTiles=require('../lib/mapterhorn').createMapterhornTiles(config,terrainCache);
    }
    return terrainTiles;
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8'));
  if (![1,2].includes(manifest.version) || !/^[a-f0-9]{64}$/.test(manifest.datasetId) || !Array.isArray(manifest.cases) || manifest.cases.length > 50) throw new Error('Invalid terrain review pack');
  const files = new Map();
  const tileDatabases = new Map();
  const caseDirectories = new Map();
  const verifiedHashes = new Map();
  function checkedHash(file) {
    const stamp=()=>{const s=fs.statSync(file,{bigint:true});return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');};
    const before=stamp(),cached=verifiedHashes.get(file);
    if(cached?.stamp===before)return cached.hash;
    const hash=hashAsset(file);
    if(stamp()!==before)throw new Error('Prepared asset changed during validation');
    verifiedHashes.set(file,{stamp:before,hash});return hash;
  }
  function add(url, root, name) {
    const base = fs.realpathSync(root), file = fs.realpathSync(path.join(base, name));
    if (!file.startsWith(base + path.sep) || !fs.statSync(file).isFile()) throw new Error('Review assets must remain within their directory');
    files.set(url, file);
  }
  for (const name of ['index.html', 'review.css', 'routing-controls.css', 'review.mjs', 'account-autosave.mjs', 'study-gpx.mjs', 'display-settings.mjs', 'routing-considerations.mjs', 'routing-evidence-display.mjs', 'routing-evidence-raster.mjs', 'routing-evidence-worker.mjs', 'environmental-costs.mjs', 'profile.mjs', 'profile-alignment.mjs', 'waypoints.mjs', 'waypoint-reorder.mjs', 'core.mjs', 'attempts.mjs', 'routing.mjs', 'routing-worker.mjs', 'routing-config.mjs', 'routing-profiles.mjs', 'route-smoothing.mjs', 'route-display.mjs', 'pending-route.mjs', 'summits.mjs', 'water.mjs']) add(name === 'index.html' ? '/' : `/${name}`, path.join(ROOT, 'tools/route-review'), name);
  for (const name of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css']) add(`/vendor/${name}`, vendorDir, name);
  for(const name of ['route-corridor.mjs','route-corridor-worker.mjs','route-corridor-ui.mjs'])add('/'+name,path.join(ROOT,'tools/route-review'),name);
  add('/dem-coverage-browser.mjs',path.join(ROOT,'tools/route-review'),'dem-coverage-browser.mjs');
  add('/asset-checksum.mjs', path.join(ROOT, 'tools/route-review'), 'asset-checksum.mjs');
  add('/map-navigation.mjs', path.join(ROOT, 'public'), 'map-navigation.mjs');
  add('/site-tour.mjs', path.join(ROOT, 'public'), 'site-tour.mjs');
  add('/backroad-routing.mjs', path.join(ROOT, 'public'), 'backroad-routing.mjs');
  add('/startup-map-location.mjs',path.join(ROOT,'public'),'startup-map-location.mjs');
  add('/map-globe.mjs', path.join(ROOT, 'public'), 'map-globe.mjs');
  add('/study-cache.mjs', path.join(ROOT, 'public'), 'study-cache.mjs');
  add('/project-import.mjs', path.join(ROOT, 'public'), 'project-import.mjs');
  for (const name of ['sha2.js', '_md.js', '_u64.js', 'utils.js']) add(`/vendor/hashes/${name}`, path.join(ROOT, 'node_modules/@noble/hashes'), name);
  for(const ext of ['json','png'])add('/backroadstatus-sprites@2x.'+ext,path.join(ROOT,'public'),'backroadstatus-sprites@2x.'+ext);
  add('/fonts/Open Sans Regular,Arial Unicode MS Regular/0-255.pbf', fontDir, 'Open Sans Regular,Arial Unicode MS Regular/0-255.pbf');
  if(fs.existsSync(path.join(ROOT,'tools/route-review/studies.mjs')))add('/studies.mjs',path.join(ROOT,'tools/route-review'),'studies.mjs');
  if(fs.existsSync(path.join(ROOT,'tools/route-review/coverage.mjs')))add('/coverage.mjs',path.join(ROOT,'tools/route-review'),'coverage.mjs');
  for(const name of ['urls.mjs','qld-context.mjs','sidebar.mjs','saved-places.mjs','multi-route.mjs','study-comparison-state.mjs','study-comparison-panel.mjs','multi-attempts.mjs','multi-route-scoring.mjs','multi-route-comparison.mjs','comparison-gpx.mjs','comparison-import-ui.mjs'])add(`/${name}`,path.join(ROOT,'tools/route-review'),name);
  add('/routing-layout.mjs',path.join(ROOT,'tools/route-review'),'routing-layout.mjs');
  for(const name of ['cost-functions.mjs','cost-plots.mjs','cost-breakdown.mjs'])add(`/${name}`,path.join(ROOT,'tools/route-review'),name);
  add('/map-coordinates.mjs',path.join(ROOT,'public'),'map-coordinates.mjs');
  add('/map-terrain.mjs',path.join(ROOT,'public'),'map-terrain.mjs');
  for(const name of ['study-draft.mjs','study-elevation.mjs','study-map.mjs','study-context.mjs','trails.mjs','streams.mjs','intermittent-water.mjs','mapped-polygons.mjs','vegetation.mjs','heatmap.mjs','heatmap-area.mjs','heatmap-strength.mjs','heatmap-roads.mjs','heatmap-following.mjs','routing-mode.mjs','study-bounds.mjs','portable-study.mjs'])add(`/${name}`,path.join(ROOT,'tools/route-review'),name);
  for(const name of ['processed-heatmap.mjs','processed-heatmap-worker.mjs','processed-heatmap-display.mjs','recorded-score.mjs','recorded-score-worker.mjs','heat-state-index.mjs','route-storage.mjs','route-edge-cache.mjs'])add(`/${name}`,path.join(ROOT,'tools/route-review'),name);
  for(const name of ['shared-map-extras.mjs','shared-map-extras.css','contour-status.mjs','map-search.mjs','map-shell.mjs','map-shell.css','map-attribution.mjs','map-toolbar.mjs','navigation.css','preview.mjs','map-overlays.mjs','satellite-acquisition.mjs','satellite-fallback-labels.mjs','bc-imagery-browser.mjs','bc-imagery-browser-worker.mjs','bc-imagery-matte.mjs','bc-imagery-stitch.mjs','scene-classification-legend.mjs','satellite-environment.mjs','routing-input.mjs','raster-preview.mjs','relief-refresh.mjs','relief-status.mjs','heatmap-options.mjs','overlay-controls.mjs','overlay-controls.css','backroad-status.mjs','backroad-context.mjs','account-nav.mjs','guest-projects.mjs','copy-icon.mjs','action-dialog.mjs','action-dialog.css','vector-hillshade.json'])add(`/${name}`,path.join(ROOT,'public'),name);
  add('/assets/icons/favicon.ico',path.join(ROOT,'assets/icons'),'favicon.ico');
  const ids = new Set();
  function registerCase(c, root, strict=false, replace=false) {
    const pendingFiles=new Map();
    let pendingDatabase;
    function asset(name) {
      const base=fs.realpathSync(root),file=fs.realpathSync(path.join(base,c.id,name));
      if(!file.startsWith(base+path.sep)||!fs.statSync(file).isFile())throw new Error('Review assets must remain within their directory');
      if(strict) {
        const proof=name==='demo-study.json'?c.demoSnapshot:c.files?.[name];
        if(!proof||!Number.isSafeInteger(proof.bytes)||proof.bytes<1||fs.statSync(file).size!==proof.bytes
          ||!(/^[a-f0-9]{64}$/).test(proof.sha256)||checkedHash(file)!==proof.sha256)throw new Error('Prepared study asset checksum mismatch');
      }
      pendingFiles.set(`/data/${c.id}/${name}`,file);return file;
    }
    if(strict) {
      if((!replace&&!c.userStudy)||!['recording','endpoints'].includes(c.kind)||typeof c.title!=='string'||!c.title.trim()||c.title.length>160
        ||!Array.isArray(c.bounds)||c.bounds.length!==4||!c.bounds.every(Number.isFinite)||c.bounds[0]>=c.bounds[2]||c.bounds[1]>=c.bounds[3]
        ||c.bounds[0]<-180||c.bounds[2]>180||c.bounds[1]<=-85.051129||c.bounds[3]>=85.051129
        ||!Number.isInteger(c.grid?.width)||!Number.isInteger(c.grid?.height)||c.grid.width<2||c.grid.height<2||c.grid.width*c.grid.height>maxCells
        ||c.grid.crs!=='EPSG:3857'||c.grid.encoding!=='float32-le'||!Number.isFinite(c.grid.nodata)
        ||!Array.isArray(c.grid.transform)||c.grid.transform.length!==6||!c.grid.transform.every(Number.isFinite)
        ||c.grid.transform[1]<=0||c.grid.transform[5]>=0||c.grid.transform[2]!==0||c.grid.transform[4]!==0
        ||c.files?.['elevation.f32']?.bytes!==c.grid.width*c.grid.height*4)throw new Error('Invalid prepared study terrain');
      if(c.kind==='recording'&&(!Number.isInteger(c.fullPointCount)||c.fullPointCount<2||c.fullPointCount>200000
        ||!Array.isArray(c.suggestedSegments)||!c.suggestedSegments.length||c.suggestedSegments.some(s=>!Number.isInteger(s.start)||!Number.isInteger(s.end)||s.start<0||s.start>=s.end||s.end>=c.fullPointCount)))throw new Error('Invalid prepared study recording');
    }
    if (!/^[a-z0-9-]+$/.test(c.id) || (ids.has(c.id)&&!replace) || (replace&&!ids.has(c.id)) || !/^[a-z0-9-]{1,100}$/.test(c.assetRevision) || !Number.isFinite(c.source?.nativeSpacingMetres) || c.source.nativeSpacingMetres <= 0
        || (c.kind !== undefined && !['recording','endpoints'].includes(c.kind))
        || (c.contourIntervalMetres !== undefined && (!Number.isFinite(c.contourIntervalMetres) || c.contourIntervalMetres <= 0))) throw new Error('Invalid review case');
    const minzoom=c.contourMinZoom??12,maxzoom=c.contourMaxZoom??18;
    if(!Number.isInteger(minzoom)||!Number.isInteger(maxzoom)||minzoom<0||maxzoom>22||minzoom>maxzoom)throw new Error('Invalid contour zoom range');
    const endpoint = c.kind === 'endpoints';
    if (endpoint && (manifest.version < 2 || !Array.isArray(c.bounds) || c.bounds.length !== 4 || !c.bounds.every(Number.isFinite)
        || c.bounds[0] >= c.bounds[2] || c.bounds[1] >= c.bounds[3]
        || !['start','end'].every(key => {
          const p = c.endpoints?.[key];
          return Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) < 85.051129
            && p[0] >= c.bounds[0] && p[0] <= c.bounds[2] && p[1] >= c.bounds[1] && p[1] <= c.bounds[3];
        }))) throw new Error('Invalid endpoint case anchors or coverage bounds');
    if(c.publicDemo)asset('demo-study.json');
    if(c.water!==undefined) {
      if(c.water?.file!=='water.geojson'||!c.files?.['water.geojson'])throw new Error('Invalid mapped water asset');
      const waterFile=asset('water.geojson');
      if(fs.statSync(waterFile).size!==c.files['water.geojson'].bytes||checkedHash(waterFile)!==c.files['water.geojson'].sha256)throw new Error('Mapped water checksum mismatch');
    }
    if(c.glaciers!==undefined) {
      if(c.glaciers?.file!=='glaciers.geojson'||!c.files?.['glaciers.geojson'])throw new Error('Invalid mapped glacier asset');
      const glacierFile=asset('glaciers.geojson');
      if(fs.statSync(glacierFile).size!==c.files['glaciers.geojson'].bytes||checkedHash(glacierFile)!==c.files['glaciers.geojson'].sha256)throw new Error('Mapped glacier checksum mismatch');
    }
    const deferred=name=>c.display&&['queued','building','error'].includes(c.display[name]?.state);
    for (const name of ['elevation.f32', ...(!deferred('hillshade')?['hillshade.png']:[]), ...(endpoint ? [] : ['recorded.geojson'])]) asset(name);
    if (manifest.version >= 2) {
      if (!endpoint) asset('full-route.json');
      if(!deferred('contours')) {
      const dbFile=asset('contours.mbtiles');
      pendingFiles.delete(`/data/${c.id}/contours.mbtiles`);
      if (checkedHash(dbFile) !== c.files['contours.mbtiles'].sha256) throw new Error('Contour tiles checksum mismatch');
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(dbFile, { readOnly: true });
      try{pendingDatabase={db,minzoom,maxzoom,query:db.prepare('SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?')};}catch(e){db.close();throw e;}
      }
    } else asset('contours.geojson');
    // Aliases track the latest terrain. Revision URLs remain bound to the
    // earlier immutable assets while clients finish in-flight calculations.
    for(const url of files.keys())if(url.startsWith(`/data/${c.id}/`)&&!url.startsWith(`/data/${c.id}/revisions/`))files.delete(url);
    for(const [url,file]of pendingFiles) {
      files.set(url,file);
      files.set(url.replace(`/data/${c.id}/`,`/data/${c.id}/revisions/${c.assetRevision}/`),file);
    }
    if(!pendingDatabase)tileDatabases.delete(c.id);
    if(pendingDatabase) {
      const previous=tileDatabases.get(`${c.id}@${c.assetRevision}`);
      tileDatabases.set(c.id,pendingDatabase);tileDatabases.set(`${c.id}@${c.assetRevision}`,pendingDatabase);
      if(previous&&![...tileDatabases.values()].includes(previous))previous.db.close();
    }
    caseDirectories.set(c.id,path.join(fs.realpathSync(root),c.id));
    ids.add(c.id);
  }
  for(const c of manifest.cases){c.assetRevision||=`base-${manifest.datasetId}`;registerCase(c,dataRoot);}
  const initialCaseIds=manifest.cases.map(c=>c.id);
  function unregisterStudy(id) {
    manifest.cases=manifest.cases.filter(c=>c.id!==id);ids.delete(id);caseDirectories.delete(id);
    for(const [url,file]of files)if(url.startsWith(`/data/${id}/`)){files.delete(url);verifiedHashes.delete(file);}
    const removed=new Set();
    for(const [key,value]of tileDatabases)if(key===id||key.startsWith(`${id}@`)){removed.add(value);tileDatabases.delete(key);}
    for(const value of removed)if(![...tileDatabases.values()].includes(value))value.db.close();
  }
  const studies=studiesDir?createStudyJobs({studiesDir,studyCacheDir,onStorageChanged,admitRawStudyBytes,basePack:dataRoot,workerScript,fetcherDir,maxRetainedBytes,minFreeBytes,runner:studyRunner,statfs:studyStatfs,initialCaseCount:manifest.cases.length,
    initialCaseIds,
    getCaseSnapshot(id){const c=manifest.cases.find(c=>c.id===id);return c?{case:structuredClone(c),directory:caseDirectories.get(id)}:null;},
    onDelete(id) {unregisterStudy(id);onStudyDeleted(id);},
    onRelease(id) {unregisterStudy(id);onStudyReleased(id);},
    setStudySources,
    onReady(c,root,{replace=false}={}) {
      if(!replace&&manifest.cases.length>=50)throw new Error('Study limit reached');
      registerCase(c,root,true,replace);
      if(replace)manifest.cases[manifest.cases.findIndex(item=>item.id===c.id)]=c;else manifest.cases.push(c);
    }}):null;
  const checkCorridor=createCorridorChecks({studyCacheDir:studyCacheDir||(studiesDir?path.join(path.dirname(studiesDir),'study-cache'):undefined),runner:corridorRunner});
  const canReadStudy=(id,identity)=>{const owner=studies?.ownerOf(id);return !owner||identity?.username===owner||identity?.admin===true;};
  const handle = async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://services.arcgisonline.com; worker-src 'self' blob:; connect-src 'self' blob: https://photon.komoot.io https://services.arcgisonline.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const fail = (code, message) => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(message); };
    const json=(code,value)=>{const bytes=Buffer.from(JSON.stringify(value));res.writeHead(code,{'Content-Type':'application/json','Content-Length':bytes.length});res.end(req.method==='HEAD'?undefined:bytes);};
    try {
      const origin = new URL(`${req.protocol||'http'}://${req.headers.host}`);
      // QTopo routing is public. Keep writes same-origin and keep the
      // standalone development server loopback-only.
      const readOnly=['GET','HEAD'].includes(req.method);
      const foreignOrigin=req.headers['sec-fetch-site']==='cross-site'||(req.headers.origin&&req.headers.origin!==origin.origin);
      if ((!embedded&&!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
          || ((!embedded||!readOnly)&&foreignOrigin)) return fail(403, 'Review requests must use the same origin');
      const url = new URL(req.url, origin),identity=studyIdentity(req);
      const mayRead=id=>canReadStudy(id,identity);
      const mayReadPreparation=job=>!embedded||identity?.admin===true||!!studies.ownerOf(job.caseId||job.id)
        ||(!['error','cancelled'].includes(job.state)&&!Object.values(job.display||{}).some(layer=>layer?.state==='error'));
      const dataCase=/^\/data\/([a-z0-9-]+)\//.exec(decodeURIComponent(url.pathname));
      if(dataCase&&!mayRead(dataCase[1]))return fail(404,'Not found');
      if(url.pathname==='/api/terrain/corridor-options'&&readOnly)
        return json(200,{elvis:hasProvisionedNswLidar()});
      if(['/api/terrain/corridor','/api/terrain/corridor-plan'].includes(url.pathname)) {
        const preview=url.pathname.endsWith('-plan');
        if(req.method!=='POST')return json(405,{error:'Use Validate on a completed route.'});
        if(req.headers.origin!==origin.origin)return json(403,{error:'Terrain checks require the same origin.'});
        if(requireStudyAccount&&!identity?.username)return json(401,{error:'Sign in to validate terrain for a study.'});
        const abort=new AbortController(),close=()=>abort.abort();
        res.once('close',close);
        const stream=!preview&&req.headers.accept==='application/x-ndjson';
        const send=(status,event)=>{
          if(!stream||!res.headersSent)return json(status,event.error?{error:event.error}:event.result);
          res.end(JSON.stringify(event)+'\n');
        };
        function onProgress(update){
          if(abort.signal.aborted||res.destroyed)return;
          if(!res.headersSent)res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','X-Accel-Buffering':'no','Cache-Control':'no-store, no-transform'});
          return res.write(JSON.stringify(update)+'\n');
        }
        async function onTile(event){
          if(onProgress(event)!==false||abort.signal.aborted)return;
          await new Promise(resolve=>{
            const done=()=>{res.off('drain',done);res.off('close',done);resolve();};
            res.once('drain',done);res.once('close',done);
          });
        }
        try {
          const body=await readStudyBody(req);
          const target=manifest.cases.find(c=>c.id===body?.caseId&&mayRead(c.id));
          if(!target)return json(404,{error:'Prepared study not found.'});
          const result=await checkCorridor(body,{studyBounds:target.bounds,preview,
            client:identity?.username||req.socket?.remoteAddress,signal:abort.signal,onProgress:stream?onProgress:undefined,onTile:stream?onTile:undefined});
          if(preview&&result.bounds){
            const provider=result.provider==='canada'?'canada-hrdem':result.provider;
            result.label=provider==='nsw-lidar'?'NSW ELVIS LiDAR DEM':provider==='qld'?'Queensland 1 m LiDAR':'NRCan HRDEM';
            if(provider==='qld'||provider==='canada-hrdem'){
              try{
                const catalogue=await regionalDemCoverage(provider==='qld'?'qld-routing':provider,result.bounds.join(','));
                result.coverage=provider==='qld'?catalogue.footprints.map(coordinates=>({type:'MultiPolygon',coordinates})):
                  catalogue.map?.features.map(f=>f.geometry)||[];
                result.coverageNote=result.coverage.length?'Published survey footprints; usable cells are checked during validation.':'No published survey footprint in these blocks.';
              }catch{result.coverageNote='Survey footprint lookup unavailable. Coverage is not confirmed.';}
            }
          }
          // A study can be removed while terrain downloads.
          if(abort.signal.aborted||res.destroyed)return;
          if(!manifest.cases.includes(target)||!canReadStudy(target.id,studyIdentity(req)))
            return send(404,{type:'error',error:'Prepared study not found.'});
          return send(200,{type:'result',result});
        }catch(error) {
          if(abort.signal.aborted||res.destroyed)return;
          return send(error.statusCode||500,{type:'error',error:error.statusCode?error.message:'Could not check route terrain.'});
        }finally{res.off('close',close);}
      }
      function coverageError(error,message){
        if(error instanceof RangeError)return json(400,{error:error.message});
        if(error.retryAfter&&/^([0-9]+|[A-Za-z]{3}, .+ GMT)$/.test(error.retryAfter))
          res.setHeader('Retry-After',error.retryAfter);
        return json(error.status===429?429:error.status===503&&error.retryAfter?503:502,{error:message});
      }
      if(url.pathname==='/api/terrain/regional-coverage'&&readOnly) {
        try {return json(200,await regionalDemCoverage(url.searchParams.get('provider'),url.searchParams.get('bounds'),{overview:url.searchParams.get('overview')==='1'}));}
        catch(error){return coverageError(error,'Regional coverage could not be checked. Try again or open the provider map.');}
      }
      if(url.pathname==='/api/terrain/mapterhorn-coverage'&&readOnly) {
        try {
          return json(200,await mapterhornCoverage(url.searchParams.get('bounds'),{includeGeometry:url.searchParams.get('map')==='1'}));
        }catch(error) {
          return coverageError(error,'Could not check Mapterhorn coverage. Open the coverage map or retry.');
        }
      }
      if(url.pathname==='/api/studies'||url.pathname.startsWith('/api/studies/')) {
        try {
          if(!studies)return json(req.method==='GET'||req.method==='HEAD'?200:503,{enabled:false,jobs:[],message:'Study creation is not configured'});
          if(url.pathname==='/api/studies'&&readOnly){
            const result=studies.list(mayRead);
            return json(200,{...result,jobs:result.jobs.filter(mayReadPreparation)});
          }
          const match=/^\/api\/studies\/(study-[a-f0-9-]{36})(\/(?:retry|draft|revise|portable-review|cancel))?$/.exec(url.pathname);
          const guestAccess=match&&studies.mayManageGuest(match[1],req.headers['x-qtopo-preparation']);
          if(match&&!mayRead(match[1]))return json(404,{error:'Study not found'});
          if(match&&embedded&&!identity?.admin&&!studies.ownerOf(match[1])&&!guestAccess&&!mayReadPreparation(studies.get(match[1])))return json(404,{error:'Study not found'});
          if(match&&readOnly&&(!match[2]||match[2]==='/draft'))return json(200,match[2]?studies.draft(match[1]):studies.get(match[1]));
          if(match&&match[2]==='/portable-review'&&readOnly){
            if(requireStudyAccount&&studies.ownerOf(match[1])!==identity?.username)return json(404,{error:'Study not found'});
            return json(200,studies.portableReview(match[1],manifest.cases.find(c=>c.id===match[1])));
          }
          if(req.method!=='POST')return json(405,{error:'Method not allowed'});
          if(req.headers.origin!==origin.origin)return json(403,{error:'Study changes require the same origin'});
          if(requireStudyAccount&&url.pathname==='/api/studies'&&!identity?.username)
            return json(401,{error:'Sign in to prepare a saved study. You can browse the map without an account.'});
          const maxBytes=url.pathname==='/api/studies'?undefined:match?.[2]==='/revise'?25*1024**2:64*1024;
          const body=await readStudyBody(req,{maxBytes});
          if(body?.caseId&&!mayRead(body.caseId))return json(404,{error:'Study not found'});
          const target=match?.[1]||body?.caseId;
          if(target&&manifest.cases.some(c=>c.id===target&&c.publicDemo))return json(403,{error:'Public demo studies are read-only. Save a private copy before editing terrain.'});
          if(requireStudyAccount&&url.pathname!=='/api/studies'&&!identity?.admin){
            const id=match?.[1]||body?.caseId;
            if(url.pathname==='/api/studies/cleanup'||(id&&!studies.ownerOf(id)))
              return json(403,{error:'Only the administrator can change public studies.'});
          }
          if(url.pathname==='/api/studies/cleanup') {
            const result=studies.retryCleanup(body);return json(result.deletionCleanup.pending?202:200,result);
          }
          if(url.pathname==='/api/studies/delete') {
            const result=studies.beginRemoval(body);
            return json(result.pending?202:200,result);
          }
          if(url.pathname==='/api/studies/restore')return json(410,{error:'Study deletion is permanent; restore is unavailable'});
          if(url.pathname==='/api/studies'){
            const owner=identity?.username||null;
            if(body&&Object.hasOwn(body,'targetProjectId')){
              const {targetProjectId,...recipe}=body;
              if(!recipe.portableReview||!owner||typeof targetProjectId!=='string'||!studyFolders(owner)?.folders.some(folder=>folder.id===targetProjectId))
                return json(400,{error:'Choose a project you own for the imported study.'});
              return json(202,studies.create(recipe,owner,{importProjectId:targetProjectId}));
            }
            if(body?.portableReview&&requireStudyAccount)return json(400,{error:'Confirm the destination project before importing.'});
            return json(202,studies.create(body,owner));
          }
          if(url.pathname==='/api/studies/coverage'){const job=studies.coverage(body);return json(job.state==='ready'?200:202,job);}
          if(match&&match[2]==='/cancel'){
            if(embedded&&!identity?.admin&&!guestAccess&&!studies.ownerOf(match[1]))return json(404,{error:'Study not found'});
            if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length)return json(400,{error:'Cancel expects an empty JSON object'});
            return json(200,studies.cancel(match[1]));
          }
          if(match&&match[2]==='/revise')return json(202,studies.revise(match[1],body));
          if(match&&match[2]==='/retry') {
            if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length)return json(400,{error:'Retry expects an empty JSON object'});
            return json(202,studies.retry(match[1]));
          }
          return json(404,{error:'Study not found'});
        }catch(e){return json(e.statusCode||500,{error:e.statusCode?e.message:'Could not prepare the study request'});}
      }
      if (!['GET', 'HEAD'].includes(req.method)) return fail(405, 'Read-only server');
      const terrain=/^\/terrain\/mapterhorn\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(url.pathname);
      if (terrain && !embedded) {
        const tile={z:Number(terrain[1]),x:Number(terrain[2]),y:Number(terrain[3])};
        const source=standaloneTerrain(),scope=terrainFiles.scope();
        try {
          const result=await source.readTile(tile,file=>scope.hold(file));
          res.setHeader('Cache-Control',`public, max-age=${result.empty?1800:604800}`);
          if(result.empty){res.writeHead(404);return res.end();}
          const bytes=await fs.promises.readFile(result.path);
          res.writeHead(200,{'Content-Type':'image/webp','Content-Length':bytes.length});
          return res.end(req.method==='HEAD'?undefined:bytes);
        } catch(error) { return fail(error.status||502,'Could not load terrain tile'); }
        finally { scope.close(); }
      }
      if(url.pathname==='/data/manifest.json') {
        const cases=manifest.cases.filter(c=>mayRead(c.id)).map(c=>
          studies&&(!requireStudyAccount||studies.ownerOf(c.id)===identity?.username)&&studies.hasPortableReview(c.id)
            ?{...c,portableImport:true}:c);
        const demoCaseIds=[],ownCaseIds=[];
        for(const c of cases) {
          const owner=studies?.ownerOf(c.id);
          if(!owner)demoCaseIds.push(c.id);
          else if(owner===identity?.username)ownCaseIds.push(c.id);
        }
        // Restorable caches aren't permanent deletions. Keep the distinction
        // so this same Routing page can open the newly prepared revision.
        const unavailableCaseIds=identity?.username&&studies?studies.temporarilyHiddenStudies(identity.username):[];
        const releasedStudies=identity?.username&&studies?studies.ownedStudies(identity.username)
          .filter(job=>job.state==='released').map(({id,title})=>({id,title})):[];
        const privateIds=[...ownCaseIds,...releasedStudies.map(c=>c.id)];
        const projects=embedded&&identity?.username&&privateIds.length?studyFolders(identity.username):null;
        let projectGroups;
        if(projects){
          const membership=new Map(projects.studies.map(({caseId,projectId})=>[caseId,projectId]));
          const folders=new Map(projects.folders.map(({id,name})=>[id,{name,caseIds:[]}]));
          for(const id of privateIds)(folders.get(membership.get(id)||studies.importProjectFor(id))||folders.get(projects.defaultId))?.caseIds.push(id);
          projectGroups=[folders.get(projects.defaultId),...[...folders].filter(([id])=>id!==projects.defaultId).map(([,group])=>group)]
            .filter(group=>group?.caseIds.length);
        }
        return json(200,{...manifest,cases,deletedCaseIds:studies?.deletedCaseIds().filter(mayRead)||[],
          unavailableCaseIds,application:{qtopo:embedded},...(embedded?{studyPicker:{demoCaseIds,ownCaseIds,releasedStudies,...(projectGroups?.length?{projectGroups}:{})}}:{})});
      }
      const tile = /^\/data\/([a-z0-9-]+)(?:\/revisions\/([a-z0-9-]+))?\/contours\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(url.pathname);
      if (tile) {
        const db = tileDatabases.get(tile[2]?`${tile[1]}@${tile[2]}`:tile[1]), z=Number(tile[3]), x=Number(tile[4]), y=Number(tile[5]);
        if (!db || z<db.minzoom || z>db.maxzoom || x>=2**z || y>=2**z) return fail(404, 'Not found');
        const row=db.query.get(z,x,2**z-1-y);
        if (!row) { res.writeHead(204); return res.end(); }
        const data=Buffer.from(row.tile_data);
        res.setHeader('Content-Type','application/x-protobuf');
        if(data[0]===0x1f && data[1]===0x8b)res.setHeader('Content-Encoding','gzip');
        res.setHeader('Content-Length',data.length);
        return res.end(req.method==='HEAD'?undefined:data);
      }
      if (url.pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ ready: true, cases: manifest.cases.length }));
      }
      const file = files.get(decodeURIComponent(url.pathname));
      if (!file) return fail(404, 'Not found');
      if(embedded&&url.pathname==='/') {
        // One application serves both entry URLs. Absolute module/style URLs
        // keep their identity when History API navigation changes the pathname.
        let html=fs.readFileSync(file,'utf8').replace(/(href|src)="\.\//g,'$1="/routing/').replace('<body ', '<body data-shared-map="true" ');
        if(!req.baseUrl)html=html.replace('class="routing-page"','class="routing-page map-view"').replace('Loading your saved terrain…','Loading map…').replace('href="/routing/"','href="/routing/?new=1"');
        res.writeHead(200,{'Content-Type':TYPES['.html'],'Content-Length':Buffer.byteLength(html)});
        return res.end(req.method==='HEAD'?undefined:html);
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Length': fs.statSync(file).size });
      if (req.method === 'HEAD') return res.end();
      pipeline(fs.createReadStream(file), res, () => {});
    } catch {
      if (!res.headersSent) fail(400, 'Invalid request');
      else res.destroy();
    }
  };
  const cacheStudyIds = () => [...new Set([...ids, ...(studies?.cacheStudyIds() || [])])];
  return {handle,canReadStudy,ownerOfStudy:id=>studies?.ownerOf(id)??null,
    demoStudies(){return manifest.cases.filter(c=>!studies?.ownerOf(c.id)).map(c=>{
      const directory=caseDirectories.get(c.id);
      const names=['elevation.f32','hillshade.png','contours.mbtiles','contours.geojson','recorded.geojson','full-route.json','water.geojson','glaciers.geojson','demo-study.json'];
      const preparedBytes=names.reduce((total,name)=>{
        const file=fs.lstatSync(path.join(directory,name),{throwIfNoEntry:false});
        return total+(file?.isFile()?file.size:0);
      },0);
      return {id:c.id,title:c.title,preparedBytes,...(c.publicDemo?{publishedCopy:true}:{})};
    });},
    copyStudyToDemo(id,owner,title,snapshot){
      const c=manifest.cases.find(item=>item.id===id);
      if(!studies||studies.ownerOf(id)!==owner||!c)throw Object.assign(new Error('Prepare this saved study’s terrain in Administration before copying it to demos.'),{statusCode:409});
      const clean=sanitizeDemoSnapshot(snapshot,c,manifest.datasetId);
      const demo=studies.copyPrepared(id,null,{demo:{title,snapshot:clean}});
      return {id:demo.caseId,title:demo.title};
    },
    removeStudyDemo(id){
      if(!manifest.cases.some(c=>c.id===id&&c.publicDemo===true))throw Object.assign(new Error('Published study demo not found.'),{statusCode:404});
      return studies.remove({caseId:id});
    },
    ownedStudies:username=>studies?.ownedStudies(username)??[],
    rawStudyUsage:username=>studies?.rawStudyUsage(username)??{usedBytes:0,studies:[]},
    restoreStudySources:()=>studies?.restoreStudySources(),
    deleteOwnedStudy(id,username,{background=false}={}){
      if(studies.ownerOf(id)!==username)return Promise.reject(Object.assign(new Error('Saved study not found.'),{statusCode:404}));
      return background?studies.beginRemoval({caseId:id}):studies.remove({caseId:id});
    },
    releaseOwnedStudy(id,username){return studies.releaseCache(id,username);},
    rebuildOwnedStudy(id,username){return studies.rebuildCache(id,username);},
    accountStudy(id,identity,{copy=false}={}) {
    if(!canReadStudy(id,identity))return null;
    const c=manifest.cases.find(item=>item.id===id);
    if(!c)return null;
    if(!copy||studies?.ownerOf(id)===identity.username){
      const imported=studies?.ownerOf(id)===identity.username?studies.importProjectFor(id):null;
      const folders=imported?studyFolders(identity.username):null;
      const importProjectId=folders?.folders.some(p=>p.id===imported)?imported:folders?.defaultId;
      return {datasetId:manifest.datasetId,case:c,...(importProjectId?{importProjectId}:{})};
    }
    if(!studies)throw Object.assign(new Error('Private study storage is not available'),{statusCode:503});
    const privateCopy=studies.copyPrepared(id,identity.username);
    return {datasetId:manifest.datasetId,case:manifest.cases.find(item=>item.id===privateCopy.caseId)};
  },cacheStudyIds,cacheStudyBounds:id=>manifest.cases.find(c=>c.id===id)?.bounds,isLiveStudy:id=>ids.has(id)||studies?.isLiveCacheStudy(id)===true,close(){studies?.close();terrainCache?.close();terrainStorage?.close();for(const {db} of new Set(tileDatabases.values()))db.close();}};
}

function createReviewServer(options) {
  const review=createReviewHandler(options),server=http.createServer(review.handle);
  server.on('close',()=>review.close());
  return server;
}

if (require.main === module) {
  if (!process.env.REVIEW_DATA_DIR) throw new Error('Set REVIEW_DATA_DIR to a prepared private terrain review pack');
  const port = Number(process.env.PORT || 8789);
  const server = createReviewServer({ dataDir: process.env.REVIEW_DATA_DIR, vendorDir: process.env.REVIEW_VENDOR_DIR,studiesDir:process.env.REVIEW_STUDIES_DIR,fetcherDir:process.env.REVIEW_DEM_FETCHER_DIR||process.env.REVIEW_FETCHER_DIR,
    maxRetainedBytes:process.env.REVIEW_STUDIES_MAX_BYTES?Number(process.env.REVIEW_STUDIES_MAX_BYTES):undefined,minFreeBytes:process.env.REVIEW_STUDIES_MIN_FREE_BYTES?Number(process.env.REVIEW_STUDIES_MIN_FREE_BYTES):undefined });
  server.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Terrain review listening on port ${port}; private data: ${process.env.REVIEW_DATA_DIR}`));
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
}
module.exports = { createReviewServer, createReviewHandler };
