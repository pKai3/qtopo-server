const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes, createHash } = require('node:crypto');
const { readCgroupMemory } = require('./render-memory');
const { EMPTY } = require('./relief');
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

async function createReliefAuto(config, logger = {}, dependencies = {}) {
  const enabled = config.reliefAutoEnabled === true, root = path.join(config.reliefDir, config.reliefQldSource === 'mosaic' ? 'automatic-mosaic' : 'automatic');
  const sources = {...SOURCES, qld: {...SOURCES.qld, attribution: config.reliefQldSource === 'mosaic' ? SOURCES.qld.attribution : 'Queensland public ground elevation surveys © State of Queensland; CC BY-NC 4.0, individual survey terms may differ'}};
  const launch = dependencies.spawn || spawn, now = dependencies.now || Date.now;
  const memory = dependencies.memory || readCgroupMemory;
  let db, epoch, started=false, stopped=false, active, timer, pumping=false, phase=enabled?'idle':'disabled';
  let pressure = () => false, childExit, lastError, closing;
  const revisions = { qld:0, nsw:0 };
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
      CREATE TABLE IF NOT EXISTS metrics(provider TEXT,z INTEGER,x INTEGER,y INTEGER,areaKm2 REAL,validAreaKm2 REAL,elapsedMs INTEGER,downloadedBytes INTEGER,completedAt INTEGER,PRIMARY KEY(provider,z,x,y));`);
    epoch = db.prepare("SELECT value FROM metadata WHERE key='epoch'").get()?.value;
    if (!epoch) { epoch=randomBytes(16).toString('hex'); db.prepare('INSERT INTO metadata VALUES (?,?)').run('epoch',epoch); }
    for (const provider of Object.keys(SOURCES)) {
      db.prepare('INSERT OR IGNORE INTO publications VALUES (?,0)').run(provider);
      revisions[provider]=db.prepare('SELECT revision FROM publications WHERE provider=?').get(provider).revision;
    }
    // Interrupted work keeps its conservative download reservation. Requeue
    // only fresh demand; old views cannot restart a bulk job on container boot.
    db.prepare("UPDATE jobs SET state=CASE WHEN attempts>=3 THEN 'exhausted' ELSE 'queued' END WHERE state='running'").run();
    }catch(error){db?.close();throw error;}
  }
  const getMeta = key => db.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value;
  const setMeta = (key,value) => db.prepare('INSERT OR REPLACE INTO metadata VALUES (?,?)').run(key,String(value));
  const usage = () => {
    const day=new Date(now()).toISOString().slice(0,10);
    return { day, spent: getMeta('budget-day')===day ? Number(getMeta('budget-spent')||0) : 0 };
  };
  function warn(error) {
    if (lastError !== error.message) logger.warn?.('RELIEF', `${error.message}; continuing with the base map`);
    lastError=error.message;
  }
  function request(provider,tile) {
    if (!enabled || stopped || !eligible(provider,tile)) return;
    const args=[provider,tile.z,tile.x,tile.y], record=db.prepare('SELECT * FROM jobs WHERE provider=? AND z=? AND x=? AND y=?').get(...args);
    if (record && (record.state==='ready' || record.state==='running' || record.state==='exhausted' || record.retry>now())) return;
    if (record?.state==='empty' && record.retry>now()) return;
    if (!record || record.state!=='queued') {
      const queued=db.prepare("SELECT count(*) AS n FROM jobs WHERE state='queued'").get().n;
      if (queued>=config.reliefQueueLimit) db.prepare("UPDATE jobs SET state='deferred' WHERE rowid IN (SELECT rowid FROM jobs WHERE state='queued' ORDER BY requested LIMIT 1)").run();
    }
    db.prepare(`INSERT INTO jobs(provider,z,x,y,state,requested) VALUES(?,?,?,?,'queued',?)
      ON CONFLICT(provider,z,x,y) DO UPDATE SET state='queued',requested=excluded.requested`).run(...args,now());
    wake();
  }
  function wake(delay=100) {
    if (!started || stopped || active || timer) return;
    timer=setTimeout(()=>{timer=undefined; pump().catch(error=>{phase='waiting-resources';warn(error);wake(2000);});},delay); timer.unref();
  }
  async function canStart() {
    if (pressure()) { phase='waiting-map'; return false; }
    const disk=await fs.statfs(root), free=Number(disk.bavail)*Number(disk.bsize);
    if (free<config.cacheMinFreeBytes+16*MIB) { phase='waiting-space'; return false; }
    if(pressure()){phase='waiting-map';return false;}
    const state=memory();
    if (state && state.limitBytes-state.workingBytes<Math.max(512*MIB,config.renderMemoryHeadroomMb*MIB)) { phase='waiting-memory'; return false; }
    if (usage().spent+config.reliefJobMaxBytes>config.reliefDailyMaxBytes) { phase='daily-limit'; return false; }
    if (Number(getMeta('retained-bytes')||0)+config.reliefJobMaxBytes+4*MIB>config.reliefMaxBytes) { phase='retained-limit'; return false; }
    return true;
  }
  async function pump() {
    if (!enabled || !started || stopped || active || pumping) return;
    pumping=true;
    try {
      db.prepare("UPDATE jobs SET state='deferred' WHERE state='queued' AND requested<?").run(now()-DEMAND_TTL);
      const slots=Math.max(0,config.reliefQueueLimit-db.prepare("SELECT count(*) AS n FROM jobs WHERE state='queued'").get().n);
      db.prepare("UPDATE jobs SET state='queued' WHERE rowid IN (SELECT rowid FROM jobs WHERE state='error' AND attempts<3 AND retry<=? AND requested>=? ORDER BY requested DESC LIMIT ?)").run(now(),now()-DEMAND_TTL,slots);
      const job=db.prepare("SELECT * FROM jobs WHERE state='queued' AND retry<=? ORDER BY requested DESC LIMIT 1").get(now());
      if (!job) { phase='idle'; if(db.prepare("SELECT 1 FROM jobs WHERE state='error' AND attempts<3 AND requested>=? LIMIT 1").get(now()-DEMAND_TTL))wake(2000); return; }
      if (!await canStart()) { wake(2000); return; }
      if (stopped) return;
      const resultFile=path.join(root,'result.json'); await fs.rm(resultFile,{force:true});
      if(stopped)return;
      const budget=usage(); setMeta('budget-day',budget.day); setMeta('budget-spent',budget.spent+config.reliefJobMaxBytes);
      const attempt=job.attempts+1, args=[job.provider,job.z,job.x,job.y];
      db.prepare("UPDATE jobs SET state='running',attempts=? WHERE provider=? AND z=? AND x=? AND y=?").run(attempt,...args);
      phase='preparing';
      const options=[path.join(config.root,'scripts/fetch-relief.py'),'--provider',job.provider,'--z',String(job.z),'--x',String(job.x),'--y',String(job.y),
        '--qld-source',config.reliefQldSource || 'survey','--root',root,'--result',resultFile,'--max-download-bytes',String(config.reliefJobMaxBytes),
        '--max-retained-bytes',String(config.reliefMaxBytes),'--min-free-bytes',String(config.cacheMinFreeBytes)];
      let child;
      try { child=launch('python3',options,{stdio:['ignore','ignore','pipe'],detached:process.platform!=='win32',
        env:{...process.env,GDAL_NUM_THREADS:'1',GDAL_CACHEMAX:'64',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'}}); }
      catch (error) { finishFailed(job,attempt,error); wake(); return; }
      active={child,job,started:now()};
      let settle; childExit=new Promise(resolve=>{settle=resolve;});
      let forceKill;
      const timeout=setTimeout(()=>{kill(child);forceKill=setTimeout(()=>kill(child,'SIGKILL'),3000);forceKill.unref();},config.reliefJobTimeoutMs); timeout.unref();
      let errorMessage=''; child.stderr?.on('data',data=>{errorMessage=(errorMessage+data.toString()).slice(-1000);});
      let done=false;
      const finish=async (code,error) => {
        if(done)return; done=true; clearTimeout(timeout);clearTimeout(forceKill);
        try {
          if(stopped)return;
          const stat=await fs.stat(resultFile).catch(()=>null);
          const result=stat?.size<=1024*1024 ? JSON.parse(await fs.readFile(resultFile,'utf8')) : null;
          const spent=Number(result?.downloadedBytes);
          if(Number.isSafeInteger(spent)&&spent>=0&&spent<=config.reliefJobMaxBytes)setMeta('transferred-bytes',Number(getMeta('transferred-bytes')||0)+spent);
          if(Number.isSafeInteger(spent)&&spent>=0&&spent<=config.reliefJobMaxBytes&&usage().day===budget.day)
            setMeta('budget-spent',Math.max(0,usage().spent-config.reliefJobMaxBytes+spent));
          if(result?.retainedBytes>=0) setMeta('retained-bytes',result.retainedBytes);
          if(code!==0 || !['ready','empty'].includes(result?.state)) throw error || new Error(result?.message || errorMessage || 'DEM worker failed or timed out');
          if(result.provider!==job.provider || JSON.stringify(result.tile)!==JSON.stringify([job.z,job.x,job.y])) throw new Error('Unexpected DEM worker result');
          let png=EMPTY;
          if(result.state==='ready') {
            const expected=`sources/${job.provider}/${job.z}/${job.x}/${job.y}/hillshade.png`;
            if(result.png!==expected) throw new Error('Unexpected relief output path');
            png=await fs.readFile(path.join(root,expected));
            if(png.length>1024*1024 || sha(png)!==result.sha256) throw new Error('Relief output checksum mismatch');
          }
          const revision=revisions[job.provider]+1;
          db.exec('BEGIN IMMEDIATE');
          try {
            db.prepare('INSERT INTO tiles VALUES (?,?,?,?,?,?,?)').run(...args,revision,png,sha(png));
            db.prepare('UPDATE publications SET revision=? WHERE provider=?').run(revision,job.provider);
            const b=bounds(job),rad=Math.PI/180,areaKm2=6371.0088**2*(b[2]-b[0])*rad*(Math.sin(b[3]*rad)-Math.sin(b[1]*rad));
            const fraction=Math.max(0,Math.min(1,(Number(result.validPixels)||0)/65536));
            db.prepare('INSERT OR REPLACE INTO metrics VALUES (?,?,?,?,?,?,?,?,?)').run(...args,areaKm2,areaKm2*fraction,Math.max(0,now()-active.started),Number.isSafeInteger(spent)?spent:0,now());
            db.prepare('UPDATE jobs SET state=?,attempts=0,retry=? WHERE provider=? AND z=? AND x=? AND y=?')
              .run(result.state,result.state==='empty'?now()+7*86400000:0,...args);
            db.exec('COMMIT');
          }catch(error){db.exec('ROLLBACK');throw error;}
          revisions[job.provider]=revision; lastError=undefined;
          logger.log?.('RELIEF',`${job.provider} DEM tile ${job.z}/${job.x}/${job.y} ${result.state} (revision ${revision})`);
        }catch(error){ if(!stopped) finishFailed(job,attempt,error); }
        finally { active=undefined; settle(); wake(50); }
      };
      child.once('error',error=>finish(-1,error).catch(warn)); child.once('exit',code=>finish(code).catch(warn));
    }finally{pumping=false;}
  }
  function finishFailed(job,attempt,error) {
    const paused=/retained-limit|Free-space floor/.test(error.message);
    phase=paused?'waiting-space':'error'; warn(error);
    db.prepare('UPDATE jobs SET state=?,attempts=?,retry=? WHERE provider=? AND z=? AND x=? AND y=?')
      .run(paused?'deferred':attempt>=3?'exhausted':'error',paused?Math.max(0,attempt-1):attempt,now()+(paused?60000:attempt===1?60000:120000),job.provider,job.z,job.x,job.y);
  }
  function kill(child, signal='SIGTERM') {
    try { if(process.platform!=='win32'&&child.pid)process.kill(-child.pid,signal); else child.kill(signal); }
    catch(error){if(error.code!=='ESRCH')warn(error);}
  }
  return {
    start(checkPressure=()=>false){pressure=checkPressure;started=true;wake();},
    request,
    requestMap(provider,tile) {
      if(!enabled || stopped || !SOURCES[provider])return;
      // A 512 px map tile covers four 256 px relief tiles until overzooming.
      const z=Math.min(tile.z+1,SOURCES[provider].maxzoom), factor=2**(z-tile.z);
      try {
        for(let x=Math.floor(tile.x*factor);x<Math.ceil((tile.x+1)*factor);x++)
          for(let y=Math.floor(tile.y*factor);y<Math.ceil((tile.y+1)*factor);y++)request(provider,{z,x,y});
      }catch(error){warn(error);}
    },
    datasets(manual={}) {
      if(!enabled)return manual;
      return Object.fromEntries(Object.entries(sources).map(([provider,source])=>{
        const snapshot=`${epoch}-${revisions[provider]}`, base=manual[provider];
        return [provider,{...source,minzoom:Math.min(12,base?.minzoom??12),revision:sha(`${snapshot}/${base?.revision||''}`),
          attribution:[source.attribution,base?.attribution].filter(Boolean).join('; '),
          tiles:`/relief-auto/${provider}/${snapshot}/{z}/{x}/{y}.png${base?`?base=${base.revision}`:''}`}];
      }));
    },
    async readTile(provider,snapshot,tile,{base,priority=0,enqueue=true,manual}={}) {
      if(!SOURCES[provider] || !/^[a-f0-9]{32}-\d{1,15}$/.test(snapshot) || (base && !/^[a-f0-9]{64}$/.test(base))) throw httpError('Invalid relief snapshot',400);
      const [id,sequence]=snapshot.split('-');
      if(!enabled || stopped || id!==epoch || Number(sequence)>revisions[provider])return {data:EMPTY,immutable:false};
      // Queueing is a local bounded insert only. Download/GDAL work is never
      // awaited, including when the native renderer requests this resource.
      try {
      if(priority===0 && enqueue)request(provider,tile);
      const row=db.prepare('SELECT png,sha256 FROM tiles WHERE provider=? AND z=? AND x=? AND y=? AND revision<=? ORDER BY revision DESC LIMIT 1')
        .get(provider,tile.z,tile.x,tile.y,Number(sequence));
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
      return {enabled:true,phase,queued:counts.queued||0,active:active?1:0,ready:counts.ready||0,empty:counts.empty||0,
        failed:(counts.error||0)+(counts.exhausted||0),downloadedBytes:usage().spent,dailyMaxBytes:config.reliefDailyMaxBytes,
        retainedBytes:Number(getMeta('retained-bytes')||0),maxRetainedBytes:config.reliefMaxBytes,
        transferredBytes:Number(getMeta('transferred-bytes')||0),activeSeconds:active?Math.max(0,now()-active.started)/1000:0,
        coverage:db.prepare('SELECT provider,z AS zoom,count(*) AS tiles,sum(validAreaKm2) AS areaKm2 FROM metrics WHERE validAreaKm2>0 GROUP BY provider,z').all(),
        lastTile:db.prepare('SELECT provider,z AS zoom,areaKm2,validAreaKm2,elapsedMs,downloadedBytes FROM metrics ORDER BY completedAt DESC LIMIT 1').get()||null};
      }catch(error){warn(error);return {enabled:true,phase:'waiting-resources',queued:0,active:active?1:0};}
    },
    close(){
      return closing ||= (async()=>{
      stopped=true;clearTimeout(timer);
      while(pumping)await new Promise(r=>setTimeout(r,5));
      if(active){const child=active.child;kill(child); const timeout=setTimeout(()=>kill(child,'SIGKILL'),3000); await childExit;clearTimeout(timeout);}
      db?.close();
      })();
    },
  };
}
module.exports={createReliefAuto,eligible,bounds};
