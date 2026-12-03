const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes, createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { readCgroupMemory } = require('./render-memory');
const { EMPTY } = require('./relief');
const { createReliefCache } = require('./relief-cache');
const { httpError } = require('./utils');
const regions = require('../public/regions.json');
const sha = value => createHash('sha256').update(value).digest('hex');
const MIB = 1024 ** 2;
const DEMAND_TTL = 10 * 60 * 1000;
const SOURCES = {
  qld: { bounds: [138, -29.5, 155, -9], maxzoom: 17, attribution: 'Queensland elevation mosaic © State of Queensland and contributors; mixed source resolution' },
  nsw: { bounds: [140.99, -37.6, 159.3, -28.15], maxzoom: 15, attribution: 'NSW 5 m elevation © State of New South Wales (Spatial Services), DFSI 2019' },
};
function bounds({ z, x, y }) {
  const lat = v => Math.atan(Math.sinh(Math.PI*(1-2*v/2**z)))*180/Math.PI;
  return [x/2**z*360-180,lat(y+1),(x+1)/2**z*360-180,lat(y)];
}
function eligible(provider, tile) {
  const source = SOURCES[provider];
  if (!source || !Number.isInteger(tile.z) || tile.z < 12 || tile.z > source.maxzoom
      || !Number.isInteger(tile.x) || !Number.isInteger(tile.y) || tile.x < 0 || tile.y < 0 || tile.x >= 2**tile.z || tile.y >= 2**tile.z) return false;
  const b=bounds(tile), intersects = r => b[0]<r[2] && b[2]>r[0] && b[1]<r[3] && b[3]>r[1];
  return provider === 'qld' ? regions.some(r=>intersects([r.lon_min,r.lat_min,r.lon_max,r.lat_max])) : intersects(source.bounds);
}

function blockFor(provider,tile) {
  const ceiling=SOURCES[provider].maxzoom-2;
  const z=tile.z>=ceiling?ceiling:tile.z-2, factor=2**(tile.z-z);
  return {z,x:Math.floor(tile.x/factor),y:Math.floor(tile.y/factor)};
}
const blockKey = job => `${job.provider}/${job.z}/${job.x}/${job.y}`;
const createReliefPool=()=>({active:new Set(),wakers:new Set(),waiting:new Set(),pumping:false});
function blockTiles(job) {
  const result=[];
  for(let z=Math.max(12,job.z);z<=job.z+2;z++) {
    const factor=2**(z-job.z);
    for(let x=job.x*factor;x<(job.x+1)*factor;x++)
      for(let y=job.y*factor;y<(job.y+1)*factor;y++)result.push({z,x,y});
  }
  return result;
}
function mapTiles(provider,tile) {
  if(!SOURCES[provider])return [];
  const z=Math.min(tile.z+1,SOURCES[provider].maxzoom),factor=2**(z-tile.z),tiles=[];
  for(let x=Math.floor(tile.x*factor);x<Math.ceil((tile.x+1)*factor);x++)
    for(let y=Math.floor(tile.y*factor);y<Math.ceil((tile.y+1)*factor);y++)if(eligible(provider,{z,x,y}))tiles.push({z,x,y});
  return tiles;
}

async function createReliefAuto(config, logger = {}, dependencies = {}) {
  const enabled = config.reliefAutoEnabled === true, root = path.join(config.reliefDir, config.reliefQldSource === 'mosaic' ? 'automatic-mosaic' : 'automatic');
  const sources = {...SOURCES, qld: {...SOURCES.qld, attribution: config.reliefQldSource === 'mosaic' ? SOURCES.qld.attribution : 'Queensland public ground elevation surveys © State of Queensland; CC BY-NC 4.0, individual survey terms may differ'}};
  const launch = dependencies.spawn || spawn, now = dependencies.now || Date.now;
  const memory = dependencies.memory || readCgroupMemory;
  const reclaimMemory=dependencies.reclaimMemory||(()=>false);
  const pool=dependencies.pool||createReliefPool();
  const active=new Map(),admitting=new Set(),leases=new Map();
  let db, epoch, started=false, stopped=false, timer, pumping=false, phase=enabled?'idle':'disabled';
  let pressure = () => false, lastError, closing, storage;
  let memoryBudget;
  const touches=new Map();
  const downloading=()=>[...active.values()].filter(r=>r.job.stage==='download');
  const processing=()=>[...active.values()].filter(r=>r.job.stage==='render');
  const pooledDownloads=()=>[...pool.active].filter(r=>r.job.stage==='download');
  const pooledProcessing=()=>[...pool.active].filter(r=>r.job.stage==='render');
  const revisions = { qld:0, nsw:0 };
  let nswFirstRevision=0;
  const changes={qld:[],nsw:[]};
  function changed(provider,revision,tiles) {
    changes[provider].push({revision,tiles:tiles.map(({z,x,y})=>({z,x,y}))});
    if(changes[provider].length>128)changes[provider].shift();
  }
  if (enabled) {
    await fs.mkdir(root,{recursive:true});
    try {
    db = new DatabaseSync(path.join(root,'index.sqlite'));
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0;
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS publications (provider TEXT PRIMARY KEY, revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tiles (provider TEXT, z INTEGER, x INTEGER, y INTEGER, revision INTEGER, png BLOB, sha256 TEXT,
        PRIMARY KEY(provider,z,x,y,revision));
      CREATE TABLE IF NOT EXISTS jobs (provider TEXT,z INTEGER,x INTEGER,y INTEGER,state TEXT,attempts INTEGER DEFAULT 0,
        requested INTEGER,retry INTEGER DEFAULT 0,PRIMARY KEY(provider,z,x,y));
      CREATE TABLE IF NOT EXISTS metrics(provider TEXT,z INTEGER,x INTEGER,y INTEGER,areaKm2 REAL,validAreaKm2 REAL,elapsedMs INTEGER,downloadedBytes INTEGER,completedAt INTEGER,PRIMARY KEY(provider,z,x,y));
      CREATE TABLE IF NOT EXISTS block_jobs(provider TEXT,z INTEGER,x INTEGER,y INTEGER,state TEXT,attempts INTEGER DEFAULT 0,
        requested INTEGER,retry INTEGER DEFAULT 0,PRIMARY KEY(provider,z,x,y));
      CREATE TABLE IF NOT EXISTS block_metrics(provider TEXT,z INTEGER,x INTEGER,y INTEGER,areaKm2 REAL,elapsedMs INTEGER,downloadedBytes INTEGER,tiles INTEGER,nativeGrid INTEGER,completedAt INTEGER,timings TEXT,PRIMARY KEY(provider,z,x,y));`);
    if(!db.prepare('PRAGMA table_info(tiles)').all().some(c=>c.name==='cache_key'))db.exec('ALTER TABLE tiles ADD COLUMN cache_key TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS tiles_cache_key ON tiles(cache_key)');
    if(!db.prepare('PRAGMA table_info(block_jobs)').all().some(c=>c.name==='priority'))db.exec('ALTER TABLE block_jobs ADD COLUMN priority INTEGER NOT NULL DEFAULT 0');
    if(!db.prepare('PRAGMA table_info(block_metrics)').all().some(c=>c.name==='timings'))db.exec('ALTER TABLE block_metrics ADD COLUMN timings TEXT');
    for(const [name,type] of [['stage',"TEXT NOT NULL DEFAULT 'download'"],['began','INTEGER DEFAULT 0'],['focus',"TEXT NOT NULL DEFAULT '[]'"]])if(!db.prepare('PRAGMA table_info(block_jobs)').all().some(c=>c.name===name))db.exec(`ALTER TABLE block_jobs ADD COLUMN ${name} ${type}`);
    epoch = db.prepare("SELECT value FROM metadata WHERE key='epoch'").get()?.value;
    if (!epoch) { epoch=randomBytes(16).toString('hex'); db.prepare('INSERT INTO metadata VALUES (?,?)').run('epoch',epoch); }
    for (const provider of Object.keys(SOURCES)) {
      db.prepare('INSERT OR IGNORE INTO publications VALUES (?,0)').run(provider);
      revisions[provider]=db.prepare('SELECT revision FROM publications WHERE provider=?').get(provider).revision;
    }
    // Replace only NSW's old nearest-neighbour shading. Keep source files and
    // immutable PNG snapshots for existing requests; fresh styles must not see
    // old grid artefacts while replacement blocks are being acquired.
    if(db.prepare("SELECT value FROM metadata WHERE key='nsw-sampling-recipe'").get()?.value!=='bilinear-v2') {
      db.exec('BEGIN IMMEDIATE');
      try {
        const first=revisions.nsw+1;
        for(const table of ['jobs','metrics','block_metrics'])db.prepare(`DELETE FROM ${table} WHERE provider='nsw'`).run();
        db.exec("UPDATE block_jobs SET state='deferred',attempts=0,retry=0,requested=0,stage='download',began=0,focus='[]' WHERE provider='nsw'");
        db.prepare("UPDATE publications SET revision=? WHERE provider='nsw'").run(first);
        db.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run('nsw-first-revision',String(first));
        db.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run('nsw-sampling-recipe','bilinear-v2');
        db.exec('COMMIT');revisions.nsw=first;
      }catch(error){db.exec('ROLLBACK');throw error;}
    }
    nswFirstRevision=Number(db.prepare("SELECT value FROM metadata WHERE key='nsw-first-revision'").get()?.value||0);
    // Requeue only fresh demand; old views cannot restart bulk work on boot.
    db.prepare("UPDATE block_jobs SET state=CASE WHEN attempts>=3 THEN 'exhausted' ELSE 'queued' END WHERE state='running'").run();
    }catch(error){db?.close();throw error;}
  }
  const getMeta = key => db.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value;
  const setMeta = (key,value) => db.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run(key,String(value));
  const touch=key=>{touches.delete(key);touches.set(key,now());while(touches.size>4096)touches.delete(touches.keys().next().value);};
  const cacheStore=enabled?createReliefCache({root,ttl:config.vectorTTL,
    busy:(_key,job)=>[job,{provider:job.provider,...blockFor(job.provider,job)}].some(j=>active.has(blockKey(j))||admitting.has(blockKey(j))||leases.has(blockKey(j))),
    touched:key=>touches.get(key)||0,
    removeIndex(item) {
      const j=item.job, coords=item.kind==='blocks'?blockTiles(j):[j];
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM tiles WHERE cache_key=?').run(item.key);
        // Migrate pre-cache-manager entries lazily when their old source area
        // is evicted. New entries retain explicit ownership even at shared zooms.
        for(const t of coords) {
          db.prepare('DELETE FROM tiles WHERE cache_key IS NULL AND provider=? AND z=? AND x=? AND y=?').run(j.provider,t.z,t.x,t.y);
          for(const table of ['jobs','metrics'])db.prepare(`DELETE FROM ${table} WHERE provider=? AND z=? AND x=? AND y=? AND NOT EXISTS (SELECT 1 FROM tiles WHERE provider=? AND z=? AND x=? AND y=?)`).run(j.provider,t.z,t.x,t.y,j.provider,t.z,t.x,t.y);
        }
        if(item.kind==='blocks') {
          db.prepare("UPDATE block_jobs SET state='deferred',attempts=0,retry=0,requested=0,stage='download',began=0 WHERE provider=? AND z=? AND x=? AND y=?").run(j.provider,j.z,j.x,j.y);
          db.prepare('DELETE FROM block_metrics WHERE provider=? AND z=? AND x=? AND y=?').run(j.provider,j.z,j.x,j.y);
        }
        db.prepare('UPDATE publications SET revision=revision+1 WHERE provider=?').run(j.provider);
        db.exec('COMMIT');revisions[j.provider]++;changed(j.provider,revisions[j.provider],coords);
      } catch(error) {db.exec('ROLLBACK');throw error;}
      // Deleted SQLite pages are reused for later publications. Count the whole
      // physical index in the shared budget, including those reusable pages.
      db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    },removed(){wake(50);},
  }):undefined;
  function warn(error) {
    if (lastError !== error.message) logger.warn?.('RELIEF', `${error.message}; continuing with the base map`);
    lastError=error.message;
  }
  let changingDemand=false;
  function changeDemand(work) {
    if(changingDemand||!enabled||stopped)return work();
    db.exec('BEGIN IMMEDIATE');changingDemand=true;
    try{const result=work();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
    finally{changingDemand=false;}
  }
  function queueBlock(job,priority) {
    const args=[job.provider,job.z,job.x,job.y];
    const record=db.prepare('SELECT * FROM block_jobs WHERE provider=? AND z=? AND x=? AND y=?').get(...args);
    if(record?.state==='running') {
      if(priority===0&&(record.priority>0||now()-record.requested>=1000)) {db.prepare('UPDATE block_jobs SET priority=0,requested=? WHERE provider=? AND z=? AND x=? AND y=?').run(now(),...args);const record=active.get(blockKey(job));if(record)record.job.priority=0;}
      return;
    }
    if(record && (record.state==='exhausted'||record.retry>now()||(priority>0&&record.state==='ready')))return;
    if(record?.state==='queued'&&(priority>record.priority||(priority===record.priority&&now()-record.requested<1000)))return;
    if(record && (['ready','empty'].includes(record.state)||record.requested<now()-7*86400000)) {
      db.prepare("UPDATE block_jobs SET stage='download',began=0,attempts=0 WHERE provider=? AND z=? AND x=? AND y=?").run(...args);
    }
    if (!record || record.state!=='queued') {
      const queued=db.prepare("SELECT count(*) AS n FROM block_jobs WHERE state='queued'").get().n;
      if(queued>=config.reliefQueueLimit) {
        const victim=db.prepare("SELECT rowid,* FROM block_jobs WHERE state='queued' ORDER BY priority DESC,requested").all().find(j=>!leases.has(blockKey(j)));
        if(!victim||priority>victim.priority)return;
        db.prepare("UPDATE block_jobs SET state='deferred' WHERE rowid=?").run(victim.rowid);
      }
    }
    db.prepare(`INSERT INTO block_jobs(provider,z,x,y,state,requested,priority) VALUES(?,?,?,?,'queued',?,?)
      ON CONFLICT(provider,z,x,y) DO UPDATE SET state='queued',requested=excluded.requested,priority=CASE WHEN block_jobs.state='queued' THEN min(block_jobs.priority,excluded.priority) ELSE excluded.priority END`).run(...args,now(),priority);
  }
  function request(provider,tile) {return changeDemand(()=>requestTile(provider,tile));}
  function requestTile(provider,tile) {
    if (!enabled || stopped || !eligible(provider,tile)) return;
    const job={provider,...blockFor(provider,tile)};
    touch(`blocks/${blockKey(job)}`);touch(`sources/${blockKey({provider,...tile})}`);
    const ready=db.prepare('SELECT state,retry FROM jobs WHERE provider=? AND z=? AND x=? AND y=?').get(provider,tile.z,tile.x,tile.y);
    if(!(ready && (ready.state==='ready' || (ready.state==='empty'&&ready.retry>now())))) {
      queueBlock(job,0);
      const args=[provider,job.z,job.x,job.y],row=db.prepare('SELECT focus FROM block_jobs WHERE provider=? AND z=? AND x=? AND y=?').get(...args);
      if(row){const key=[tile.z,tile.x,tile.y],focus=JSON.parse(row.focus);if(!focus.some(t=>t.join('/')===key.join('/'))){focus.push(key);db.prepare('UPDATE block_jobs SET focus=? WHERE provider=? AND z=? AND x=? AND y=?').run(JSON.stringify(focus.slice(-64)),...args);}}
    }
    // A finite ring around actual demand, never around another prefetch. Leave
    // a worker free and always select visible demand before nearby coverage.
    const radius=config.reliefPrefetchRadius||0;
    for(let d=radius;d>=1;d--)for(let dx=-d;dx<=d;dx++)for(let dy=-d;dy<=d;dy++) {
      if(Math.max(Math.abs(dx),Math.abs(dy))!==d)continue;
      const neighbor={...job,x:job.x+dx,y:job.y+dy};
      const scale=2**(tile.z-job.z);
      if(eligible(provider,{z:tile.z,x:neighbor.x*scale,y:neighbor.y*scale}))queueBlock(neighbor,1);
    }
    wake();
  }
  function wake(delay=100) {
    if (!enabled || !started || stopped || (pooledDownloads().length>=config.reliefDownloadConcurrency&&pooledProcessing().length>=config.reliefConcurrency) || timer) return;
    timer=setTimeout(()=>{timer=undefined; pump().catch(error=>{phase='waiting-resources';warn(error);wake(2000);});},delay); timer.unref();
  }
  async function canStart(job) {
    // Map traffic must not indefinitely starve the terrain those maps need.
    // Under foreground pressure allow one requested shading job across both
    // services; speculative terrain and additional processors still yield.
    const waitingForMap=()=>job.stage==='render'&&pressure()&&(job.priority>0||pooledProcessing().length>0);
    if (waitingForMap()) { phase='waiting-map'; return false; }
    const reserved=(pooledDownloads().length+(job.stage==='download'?1:0))*(config.reliefJobMaxBytes+4*MIB)+(pooledProcessing().length+1)*4*MIB;
    let disk=await fs.statfs(root),free=Number(disk.bavail)*Number(disk.bsize);
    if(storage && ((config.cacheMaxBytes&&(storage.stats.evictableBytes??storage.stats.cacheBytes)+reserved>config.cacheMaxBytes)||free<config.cacheMinFreeBytes+reserved)) {
      await storage.check({headroomBytes:reserved});
      disk=await fs.statfs(root);free=Number(disk.bavail)*Number(disk.bsize);
      if(config.cacheMaxBytes&&(storage.stats.evictableBytes??storage.stats.cacheBytes)+reserved>config.cacheMaxBytes){phase='waiting-space';return false;}
    }
    if(free<config.cacheMinFreeBytes+reserved){phase='waiting-space';storage?.check?.();return false;}
    if(waitingForMap()){phase='waiting-map';return false;}
    async function memoryAvailable() {
      const state=memory();
      if(!state){memoryBudget=undefined;return true;}
      // Credit resident worker memory already included in the cgroup working
      // set; reserve only its remaining growth, plus the new process peak.
      const peak=stage=>(stage==='download'?160:256)*MIB;
      let growth=peak(job.stage);
      for(const record of pool.active) {
        let resident=0;
        if(record.child.pid)try{const text=await fs.readFile(`/proc/${record.child.pid}/status`,'utf8');resident=Number(/VmRSS:\s+(\d+)/.exec(text)?.[1]||0)*1024;}catch{}
        growth+=Math.max(0,peak(record.job.stage)-resident);
      }
      // A full download pool must not consume the last shading slot's memory.
      // Keep room beside concurrent downloads; a single download can exit and
      // reuse its own memory for shading on smaller containers. Survey and
      // mosaic admissions use the same pool.
      const processingReserve=job.stage==='download'&&pooledDownloads().length&&!pooledProcessing().length?peak('render'):0;
      const headroom=Math.max(512*MIB,config.renderMemoryHeadroomMb*MIB);
      const allowed=state.workingBytes+growth+processingReserve+headroom<=state.limitBytes;
      memoryBudget={limitBytes:state.limitBytes,workingBytes:state.workingBytes,reservedBytes:growth,
        processingReserveBytes:processingReserve,headroomBytes:headroom,stage:job.stage,limited:!allowed};
      return allowed;
    }
    if(!await memoryAvailable()) {
      const reclaimed=await reclaimMemory();
      if(!reclaimed || !await memoryAvailable()){phase='waiting-memory';return false;}
    }
    if(storage?.stats?.pressure || storage?.stats?.readFailed){phase='waiting-space';storage.check?.();return false;}
    if(waitingForMap()){phase='waiting-map';return false;}
    return true;
  }
  async function pump() {
    if (!enabled || !started || stopped || pumping) return;
    if(pool.pumping){wake(50);return;}
    pumping=true;pool.pumping=true;
    try {
      db.prepare("UPDATE block_jobs SET state='deferred' WHERE state='queued' AND requested<?").run(now()-DEMAND_TTL);
      const slots=Math.max(0,config.reliefQueueLimit-db.prepare("SELECT count(*) AS n FROM block_jobs WHERE state='queued'").get().n);
      db.prepare("UPDATE block_jobs SET state='queued' WHERE rowid IN (SELECT rowid FROM block_jobs WHERE state='error' AND attempts<3 AND retry<=? AND requested>=? ORDER BY requested DESC LIMIT ?)").run(now(),now()-DEMAND_TTL,slots);
      let launched;
      do {
        launched=false;
        // Shading a downloaded visible area need not wait behind new network
        // jobs. Both independent pools choose demand before nearby prefetch.
        for(const [stage,records,limit] of [['render',pooledProcessing,config.reliefConcurrency],['download',pooledDownloads,config.reliefDownloadConcurrency]]) {
          if(stopped||records().length>=limit)continue;
          const candidates=db.prepare("SELECT * FROM block_jobs WHERE state='queued' AND stage=? AND retry<=? ORDER BY priority,requested DESC").all(stage,now());
          const job=candidates.find(j=>leases.has(blockKey(j)))||candidates[0];
          if(!job)continue;
          if(!leases.has(blockKey(job))&&[...pool.waiting].some(waiting=>waiting(stage))){wake(100);continue;}
          if(leases.has(blockKey(job)))job.priority=0;
          if(job.priority>0&&records().filter(r=>r.job.priority>0).length>=Math.max(1,limit-1))continue;
          if(cacheStore.deleting.has(`blocks/${blockKey(job)}`))continue;
          admitting.add(blockKey(job));
          try {
            if(!await canStart(job)){wake(2000);continue;}
            if(stopped)break;
            if(cacheStore.deleting.has(`blocks/${blockKey(job)}`))continue;
            await startJob(job);launched=true;
          } finally {admitting.delete(blockKey(job));}
        }
      }while(launched&&!stopped);
      if(!active.size&&!db.prepare("SELECT 1 FROM block_jobs WHERE state='queued' LIMIT 1").get())phase='idle';
      if(db.prepare("SELECT 1 FROM block_jobs WHERE state='error' AND attempts<3 AND requested>=? LIMIT 1").get(now()-DEMAND_TTL))wake(2000);
    }finally{pumping=false;pool.pumping=false;}
  }
  async function readOutputs(job,tiles,partial=false) {
    const expected=blockTiles(job),allowed=new Set(expected.map(t=>`${t.z}/${t.x}/${t.y}`));
    if(!Array.isArray(tiles)||(!partial&&tiles.length!==expected.length)||tiles.length>expected.length)throw new Error('Incomplete DEM block result');
    const outputs=[],seen=new Set();
    for(const t of tiles) {
      const [z,x,y]=t.tile||[],key=`${z}/${x}/${y}`,c={z,x,y};
      if(!allowed.has(key)||seen.has(key)||!['ready','empty'].includes(t.state)||!Number.isInteger(t.validPixels)||t.validPixels<0||t.validPixels>65536)throw new Error('Unexpected block tile');
      seen.add(key);let png=EMPTY;
      if(t.state==='ready') {
        const relative=`blocks/${job.provider}/${job.z}/${job.x}/${job.y}/${z}-${x}-${y}.png`;
        if(t.png!==relative)throw new Error('Unexpected relief output path');
        png=await fs.readFile(path.join(root,relative));
        if(png.length>1024*1024||sha(png)!==t.sha256)throw new Error('Relief output checksum mismatch');
      }
      outputs.push({...c,...t,png});
    }
    return outputs;
  }
  async function publishProgress(record,file) {
    const stat=await fs.stat(file).catch(()=>null);
    if(!stat||stat.size>1024*1024)return;
    const result=JSON.parse(await fs.readFile(file,'utf8')),job=record.job;
    const outputs=(await readOutputs(job,result.tiles,true)).filter(t=>record.published.get(`${t.z}/${t.x}/${t.y}`)!==sha(t.png));
    if(stopped||!outputs.length)return;
    const revision=revisions[job.provider]+1;
    db.exec('BEGIN IMMEDIATE');
    try {
      for(const t of outputs) {
        db.prepare('INSERT INTO tiles(provider,z,x,y,revision,png,sha256,cache_key) VALUES (?,?,?,?,?,?,?,?)').run(job.provider,t.z,t.x,t.y,revision,t.png,sha(t.png),`blocks/${blockKey(job)}`);
        db.prepare(`INSERT INTO jobs(provider,z,x,y,state,attempts,requested,retry) VALUES(?,?,?,?,?,0,?,?)
          ON CONFLICT(provider,z,x,y) DO UPDATE SET state=excluded.state,attempts=0,retry=excluded.retry`).run(job.provider,t.z,t.x,t.y,t.state,now(),t.state==='empty'?now()+7*86400000:0);
      }
      db.prepare('UPDATE publications SET revision=? WHERE provider=?').run(revision,job.provider);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    for(const t of outputs)record.published.set(`${t.z}/${t.x}/${t.y}`,sha(t.png));
    record.firstPublishedAt??=now();revisions[job.provider]=revision;changed(job.provider,revision,outputs);
  }
  async function startJob(job) {
    const resultFile=path.join(root,'work',`${job.provider}-${job.z}-${job.x}-${job.y}.json`);
    await fs.mkdir(path.dirname(resultFile),{recursive:true});await fs.rm(resultFile,{force:true});await fs.rm(resultFile+'.progress',{force:true});
    if(stopped)return;
    const attempt=job.attempts+1,args=[job.provider,job.z,job.x,job.y];
    db.prepare("UPDATE block_jobs SET state='running',attempts=?,began=CASE WHEN began=0 THEN ? ELSE began END WHERE provider=? AND z=? AND x=? AND y=?").run(attempt,now(),...args);
    phase='preparing';
    const options=[path.join(config.root,'scripts/fetch-relief.py'),'--block','--managed-cache','--stage',job.stage,'--focus',job.focus||'[]','--progress',resultFile+'.progress','--provider',job.provider,'--z',String(job.z),'--x',String(job.x),'--y',String(job.y),
      '--qld-source',config.reliefQldSource||'survey','--root',root,'--result',resultFile,'--max-download-bytes',String(config.reliefJobMaxBytes),
      '--max-retained-bytes',String(Number.MAX_SAFE_INTEGER),'--min-free-bytes',String(config.cacheMinFreeBytes)];
    let child;
    try{child=launch('python3',options,{stdio:['ignore','ignore','pipe'],detached:process.platform!=='win32',
      env:{...process.env,GDAL_NUM_THREADS:'1',GDAL_CACHEMAX:'64',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'}});}
    catch(error){finishFailed(job,attempt,error);return;}
    let settle;const record={child,job,started:now(),published:new Map(),exit:new Promise(resolve=>{settle=resolve;})};active.set(blockKey(job),record);pool.active.add(record);
    let forceKill;
    const timeout=setTimeout(()=>{kill(child);forceKill=setTimeout(()=>kill(child,'SIGKILL'),3000);forceKill.unref();},config.reliefJobTimeoutMs);timeout.unref();
    let errorMessage='';child.stderr?.on('data',data=>{errorMessage=(errorMessage+data.toString()).slice(-1000);});
    let progressPending,done=false;
    const progressTimer=job.stage==='render'?setInterval(()=>{
      if(!done&&!progressPending)progressPending=publishProgress(record,resultFile+'.progress').catch(warn).finally(()=>{progressPending=undefined;});
    },100):null;
    progressTimer?.unref();
    const finish=async(code,error)=>{
      if(done)return;done=true;clearTimeout(timeout);clearTimeout(forceKill);clearInterval(progressTimer);
      try {
        await progressPending;
        if(stopped)return;
        const stat=await fs.stat(resultFile).catch(()=>null);
        const result=stat?.size<=1024*1024?JSON.parse(await fs.readFile(resultFile,'utf8')):null;
        const spent=Number(result?.transferredBytes??result?.downloadedBytes);
        if(Number.isSafeInteger(spent)&&spent>=0&&spent<=config.reliefJobMaxBytes){
          setMeta('transferred-bytes',Number(getMeta('transferred-bytes')||0)+spent);
          storage?.written?.(spent+4*MIB);
        }
        if(code!==0||!['ready','empty','downloaded'].includes(result?.state))throw error||new Error(result?.message||errorMessage||'DEM worker failed or timed out');
        if(result.format!==2||result.provider!==job.provider||JSON.stringify(result.block)!==JSON.stringify([job.z,job.x,job.y]))throw new Error('Unexpected DEM block result');
        if(job.stage==='download') {
          if(result.state!=='downloaded')throw new Error('Unexpected acquisition result');
          db.prepare("UPDATE block_jobs SET state='queued',stage='render',attempts=0,retry=0 WHERE provider=? AND z=? AND x=? AND y=?").run(...args);
          return;
        }
        const outputs=await readOutputs(job,result.tiles);
        const fresh=outputs.filter(t=>record.published.get(`${t.z}/${t.x}/${t.y}`)!==sha(t.png));
        // One short synchronous transaction publishes the entire completed block.
        // Concurrent workers get distinct revisions; old snapshots never change.
        const revision=revisions[job.provider]+(fresh.length?1:0),elapsed=Math.max(0,now()-(job.began||record.started));
        const areaKm2=t=>{const b=bounds(t),rad=Math.PI/180;return 6371.0088**2*(b[2]-b[0])*rad*(Math.sin(b[3]*rad)-Math.sin(b[1]*rad));};
        db.exec('BEGIN IMMEDIATE');
        try{
          for(const t of outputs){
            const key=[job.provider,t.z,t.x,t.y],area=areaKm2(t);
            if(fresh.includes(t))db.prepare('INSERT INTO tiles(provider,z,x,y,revision,png,sha256,cache_key) VALUES (?,?,?,?,?,?,?,?)').run(...key,revision,t.png,sha(t.png),`blocks/${blockKey(job)}`);
            db.prepare('INSERT OR REPLACE INTO metrics VALUES (?,?,?,?,?,?,?,?,?)').run(...key,area,area*t.validPixels/65536,elapsed,Math.round(result.downloadedBytes/outputs.length),now());
            db.prepare(`INSERT INTO jobs(provider,z,x,y,state,attempts,requested,retry) VALUES(?,?,?,?,?,0,?,?)
              ON CONFLICT(provider,z,x,y) DO UPDATE SET state=excluded.state,attempts=0,retry=excluded.retry`).run(...key,t.state,now(),t.state==='empty'?now()+7*86400000:0);
          }
          db.prepare('UPDATE publications SET revision=? WHERE provider=?').run(revision,job.provider);
          db.prepare('UPDATE block_jobs SET state=?,attempts=0,retry=? WHERE provider=? AND z=? AND x=? AND y=?').run(result.state,result.state==='empty'?now()+7*86400000:0,...args);
          const timings={...(result.timings||{}),firstTileSeconds:Math.max(0,((record.firstPublishedAt||now())-(job.began||record.started))/1000),queueAndWorkerOverheadSeconds:Math.max(0,elapsed/1000-(Number(result.timings?.totalSeconds)||elapsed/1000))};
          db.prepare('INSERT OR REPLACE INTO block_metrics VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(...args,areaKm2(job),elapsed,result.downloadedBytes,outputs.length,result.nativeGrid?1:0,now(),JSON.stringify(timings));
          db.exec('COMMIT');
        }catch(error){db.exec('ROLLBACK');throw error;}
        revisions[job.provider]=revision;if(fresh.length)changed(job.provider,revision,fresh);lastError=undefined;
        logger.log?.('RELIEF',`${job.provider} DEM block ${job.z}/${job.x}/${job.y}: ${outputs.length} tiles (revision ${revision})`);
      }catch(error){if(!stopped)finishFailed(job,attempt,error);}
      finally{active.delete(blockKey(job));pool.active.delete(record);settle();for(const wake of pool.wakers)wake(50);}
    };
    child.once('error',error=>finish(-1,error).catch(warn));child.once('exit',code=>finish(code).catch(warn));
  }
  function finishFailed(job,attempt,error) {
    const paused=/retained-limit|Free-space floor/.test(error.message);
    const invalidValues=/collapsed to extreme values/.test(error.message);
    const delay=paused?60000:invalidValues?(attempt===1?5000:15000):(attempt===1?60000:120000);
    phase=paused?'waiting-space':'error'; warn(error);
    db.prepare('UPDATE block_jobs SET state=?,attempts=?,retry=? WHERE provider=? AND z=? AND x=? AND y=?')
      .run(paused?'deferred':attempt>=3?'exhausted':'error',paused?Math.max(0,attempt-1):attempt,now()+delay,job.provider,job.z,job.x,job.y);
  }
  function kill(child, signal='SIGTERM') {
    try { if(process.platform!=='win32'&&child.pid)process.kill(-child.pid,signal); else child.kill(signal); }
    catch(error){if(error.code!=='ESRCH')warn(error);}
  }
  const waiting=stage=>!stopped&&enabled&&leases.size>0&&db.prepare("SELECT provider,z,x,y FROM block_jobs WHERE state='queued' AND stage=? AND retry<=?").all(stage,now()).some(j=>leases.has(blockKey(j)));
  pool.wakers.add(wake);pool.waiting.add(waiting);
  return {
    start(checkPressure=()=>false){pressure=checkPressure;started=true;wake();},
    request, cacheStore,
    async acquireMap(provider,tile,{signal}={}) {
      if(!enabled)return ()=>{};
      if(stopped)throw httpError('Terrain preparation is stopping',503);
      signal ||= AbortSignal.timeout(config.requestTimeoutMs);
      const tiles=mapTiles(provider,tile),keys=[...new Set(tiles.map(t=>blockKey({provider,...blockFor(provider,t)})))];
      for(const key of keys)leases.set(key,(leases.get(key)||0)+1);
      let released=false;
      const release=()=>{if(released)return;released=true;for(const key of keys){const n=leases.get(key)-1;if(n)leases.set(key,n);else leases.delete(key);}wake();};
      try {
        // Queue the footprint once, with one durable commit. Polling a waiter
        // must not repeatedly fsync its tile and every neighbouring block.
        changeDemand(()=>{for(const t of tiles)requestTile(provider,t);});
        while(true) {
          signal.throwIfAborted();
          if(stopped)throw httpError('Terrain preparation is stopping',503);
          let complete=true;
          for(const t of tiles) {
            const args=[provider,t.z,t.x,t.y],record=db.prepare('SELECT state,retry FROM jobs WHERE provider=? AND z=? AND x=? AND y=?').get(...args);
            if(record && (record.state==='ready'||(record.state==='empty'&&record.retry>now()))) {
              const row=db.prepare('SELECT png,sha256 FROM tiles WHERE provider=? AND z=? AND x=? AND y=? ORDER BY revision DESC LIMIT 1').get(...args);
              if(row && sha(Buffer.from(row.png))===row.sha256)continue;
              // A damaged cached PNG is pending work, never a finished base-only
              // response. The normal bounded worker can replace it from its DEM.
              db.prepare('DELETE FROM jobs WHERE provider=? AND z=? AND x=? AND y=?').run(...args);
            }
            complete=false;
            const b=blockFor(provider,t),job=db.prepare('SELECT state FROM block_jobs WHERE provider=? AND z=? AND x=? AND y=?').get(provider,b.z,b.x,b.y);
            if(job?.state==='exhausted')throw httpError('Terrain preparation failed; retry after the source recovers',503);
            if(!job||['deferred','ready','empty'].includes(job.state))request(provider,t);
          }
          if(complete)return release;
          try{await delay(100,null,{signal});}catch(error){signal.throwIfAborted();throw error;}
        }
      }catch(error){release();throw error;}
    },
    changes(provider,from,to) {
      const parse=value=>typeof value==='string'&&value.startsWith(`${epoch}-`)?Number(value.slice(epoch.length+1)):NaN;
      const start=parse(from),end=parse(to),events=changes[provider];
      if(!enabled||!events||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>revisions[provider])return {tiles:null};
      if(start===end)return {tiles:[]};
      if(!events.length||start<events[0].revision-1)return {tiles:null};
      const tiles=events.filter(e=>e.revision>start&&e.revision<=end).flatMap(e=>e.tiles);
      return {tiles:[...new Map(tiles.map(t=>[`${t.z}/${t.x}/${t.y}`,t])).values()]};
    },
    attachStorage(value){storage=value;},
    requestMap(provider,tile) {
      if(!enabled || stopped || !SOURCES[provider])return;
      try {
        changeDemand(()=>{for(const t of mapTiles(provider,tile))requestTile(provider,t);});
      }catch(error){warn(error);}
    },
    datasets(manual={}) {
      if(!enabled)return manual;
      return Object.fromEntries(Object.entries(sources).map(([provider,source])=>{
        const snapshot=`${epoch}-${revisions[provider]}`, base=manual[provider];
        return [provider,{...source,minzoom:Math.min(12,base?.minzoom??12),revision:sha(`${snapshot}/${base?.revision||''}`),
          attribution:[source.attribution,base?.attribution].filter(Boolean).join('; '),
          tiles:`${config.reliefUrlPrefix||'/relief-auto'}/${provider}/${snapshot}/{z}/{x}/{y}.png${base?`?base=${base.revision}`:''}`}];
      }));
    },
    renderKey(provider,snapshot,layout) {
      if(!enabled||stopped||!SOURCES[provider])return;
      const [id,sequence]=snapshot.split('-');
      if(id!==epoch||!Number.isSafeInteger(Number(sequence))||Number(sequence)>revisions[provider])return;
      const first=provider==='nsw'&&Number(sequence)>=nswFirstRevision?nswFirstRevision:0;
      const digest=createHash('sha256');
      // Include the whole metatile and its label/render buffer. Query hashes,
      // never PNG blobs, at every available source level so Native's raster
      // level selection and overzoom cannot leave an untracked dependency.
      const query=db.prepare(`SELECT x,y,sha256 FROM (
        SELECT x,y,sha256,row_number() OVER (PARTITION BY x,y ORDER BY revision DESC) AS latest
        FROM tiles WHERE provider=? AND z=? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ? AND revision BETWEEN ? AND ?
      ) WHERE latest=1 ORDER BY x,y`);
      for(let z=12;z<=SOURCES[provider].maxzoom && layout.z+1>=12;z++) {
        const scale=2**(z-layout.z),n=2**z;
        const x0=Math.max(0,Math.floor((layout.x-layout.left/512)*scale));
        const y0=Math.max(0,Math.floor((layout.y-layout.top/512)*scale));
        const x1=Math.min(n-1,Math.ceil((layout.x+(layout.width-layout.left)/512)*scale)-1);
        const y1=Math.min(n-1,Math.ceil((layout.y+(layout.height-layout.top)/512)*scale)-1);
        digest.update(JSON.stringify([z,query.all(provider,z,x0,x1,y0,y1,first,Number(sequence))]));
      }
      return digest.digest('hex');
    },
    async readTile(provider,snapshot,tile,{base,priority=0,enqueue=true,manual}={}) {
      if(!SOURCES[provider] || !/^[a-f0-9]{32}-\d{1,15}$/.test(snapshot) || (base && !/^[a-f0-9]{64}$/.test(base))) throw httpError('Invalid relief snapshot',400);
      const [id,sequence]=snapshot.split('-');
      if(!enabled || stopped || id!==epoch || Number(sequence)>revisions[provider])return {data:EMPTY,immutable:false};
      // Queueing is a local bounded insert only. Download/GDAL work is never
      // awaited, including when the native renderer requests this resource.
      try {
      if(priority===0 && enqueue)request(provider,tile);
      const first=provider==='nsw'&&Number(sequence)>=nswFirstRevision?nswFirstRevision:0;
      const row=db.prepare('SELECT png,sha256 FROM tiles WHERE provider=? AND z=? AND x=? AND y=? AND revision<=? AND revision>=? ORDER BY revision DESC LIMIT 1')
        .get(provider,tile.z,tile.x,tile.y,Number(sequence),first);
      if(row) {
        const data=Buffer.from(row.png);
        return sha(data)===row.sha256?{data,immutable:true}:{data:EMPTY,immutable:false};
      }
      } catch(error) {warn(error);return {data:EMPTY,immutable:false};}
      // Missing snapshots stay transparent forever, but must reach the server on
      // a later visit so deferred work can be requested again.
      if(base && manual) {const fallback=await manual.readTile(provider,base,tile);return {...fallback,immutable:false};}
      return {data:EMPTY,immutable:false};
    },
    status() {
      if(!enabled)return {enabled:false,phase:'disabled',queued:0,active:0};
      try {
      const counts=Object.fromEntries(db.prepare('SELECT state,count(*) AS n FROM jobs GROUP BY state').all().map(r=>[r.state,r.n]));
      const blocks=Object.fromEntries(db.prepare('SELECT state,count(*) AS n FROM block_jobs GROUP BY state').all().map(r=>[r.state,r.n]));
      const lastBlock=db.prepare('SELECT provider,z AS zoom,areaKm2,elapsedMs,downloadedBytes,tiles,nativeGrid,timings FROM block_metrics ORDER BY completedAt DESC LIMIT 1').get();
      if(lastBlock)lastBlock.timings=JSON.parse(lastBlock.timings||'{}');
      return {enabled:true,phase,queued:blocks.queued||0,active:active.size,concurrency:config.reliefConcurrency,queueUnit:'blocks',ready:counts.ready||0,empty:counts.empty||0,
        failed:(blocks.error||0)+(blocks.exhausted||0),
        prefetchQueued:db.prepare("SELECT count(*) AS n FROM block_jobs WHERE state='queued' AND priority>0").get().n,
        prefetchActive:[...active.values()].filter(r=>r.job.priority>0).length,downloadConcurrency:config.reliefDownloadConcurrency,downloading:downloading().length,processing:processing().length,processingConcurrency:config.reliefConcurrency,
        processingQueued:db.prepare("SELECT count(*) AS n FROM block_jobs WHERE state='queued' AND stage='render'").get().n,
        sharedPool:{downloading:pooledDownloads().length,processing:pooledProcessing().length,downloadConcurrency:config.reliefDownloadConcurrency,processingConcurrency:config.reliefConcurrency},
        memory:memoryBudget,
        cacheBytes:storage?.stats?.cacheBytes??null,maxCacheBytes:config.cacheMaxBytes,cachePolicy:'shared',
        transferredBytes:Number(getMeta('transferred-bytes')||0),activeSeconds:active.size?Math.max(...[...active.values()].map(r=>Math.max(0,now()-r.started)/1000)):0,
        lastBlock:lastBlock||null,
        coverage:db.prepare('SELECT provider,z AS zoom,count(*) AS tiles,sum(validAreaKm2) AS areaKm2 FROM metrics WHERE validAreaKm2>0 GROUP BY provider,z').all(),
        lastTile:db.prepare('SELECT provider,z AS zoom,areaKm2,validAreaKm2,elapsedMs,downloadedBytes FROM metrics ORDER BY completedAt DESC LIMIT 1').get()||null};
      }catch(error){warn(error);return {enabled:true,phase:'waiting-resources',queued:0,active:active.size};}
    },
    close(){
      return closing ||= (async()=>{
      stopped=true;clearTimeout(timer);pool.wakers.delete(wake);pool.waiting.delete(waiting);
      while(pumping)await new Promise(r=>setTimeout(r,5));
      await Promise.all([...active.values()].map(async r=>{kill(r.child);const timeout=setTimeout(()=>kill(r.child,'SIGKILL'),3000);await r.exit;clearTimeout(timeout);}));
      db?.close();
      })();
    },
  };
}
module.exports={createReliefAuto,createReliefPool,eligible,bounds,blockFor,blockTiles,mapTiles};
