const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {EventEmitter}=require('node:events');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {createReliefAuto,createReliefPool,eligible,blockTiles,blockFor}=require('../lib/relief-auto');
const {loadConfig}=require('../lib/config');
const {EMPTY}=require('../lib/relief');
const {metatileLayout}=require('../lib/metatile');
const tile={z:16,x:60655,y:38123};
const hash=b=>createHash('sha256').update(b).digest('hex');
const snapshot=s=>s.datasets().qld.tiles.split('/')[3];
async function until(check){const deadline=Date.now()+6000;while(!check()){if(Date.now()>deadline)throw Error('Timed out');await new Promise(r=>setTimeout(r,20));}}
async function fixture(t,changes={},behavior={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-auto-'));
  const config={...loadConfig({DATA_DIR:dir,CACHE_MIN_FREE_GIB:'0',NSW_CONTOURS_ENABLED:'0',RELIEF_PREFETCH_RADIUS:'0',RELIEF_DOWNLOAD_CONCURRENCY:'4'}),...changes};
  let clock=Date.now(),calls=0,renders=0,finishes=[],renderFinishes=[],progresses=[],memory=null;
  const launch=(_cmd,args)=>{
    const child=new EventEmitter();child.stderr=new EventEmitter();
    let scheduled,writing,killed=false;
    child.kill=()=>{
      killed=true;clearTimeout(scheduled);
      // Model real process exit: no pending writes may outlive the exit event.
      // Otherwise teardown can remove the directory under this fake worker.
      if(writing)writing.then(()=>child.emit('exit',-1),error=>child.emit('error',error));
      else child.emit('exit',-1);
    };
    const option=name=>args[args.indexOf('--'+name)+1];
    const stage=option('stage');if(stage==='render')renders++;else calls++;
    const writeOutput=async()=>{
      const coords=['z','x','y'].map(key=>Number(option(key))),provider=option('provider');
      const tiles=[];
      for(const t of blockTiles({provider,z:coords[0],x:coords[1],y:coords[2]})){
        const relative=`blocks/${provider}/${coords.join('/')}/${t.z}-${t.x}-${t.y}.png`;
        await fs.mkdir(path.dirname(path.join(option('root'),relative)),{recursive:true});
        await fs.writeFile(path.join(option('root'),relative),EMPTY);
        tiles.push({tile:[t.z,t.x,t.y],state:behavior.empty?'empty':'ready',png:relative,sha256:hash(EMPTY),validPixels:behavior.empty?0:65536});
      }
      const result=behavior.error?{state:'error',message:behavior.errorMessage||'Survey unavailable',downloadedBytes:128}:
        stage==='download'?{format:2,state:'downloaded',provider,block:coords,downloadedBytes:128}:
        {format:2,state:behavior.empty?'empty':'ready',provider,block:coords,tiles,downloadedBytes:128,transferredBytes:0,retainedBytes:4096,nativeGrid:true};
      await fs.writeFile(option('result'),JSON.stringify(result));if(!killed)child.emit('exit',behavior.error?1:0);
    };
    const finish=()=>killed?Promise.resolve():(writing ||= writeOutput());
    if(stage==='render')progresses.push(async()=>{
      const [z,x,y]=['z','x','y'].map(k=>Number(option(k))),provider=option('provider');
      const t=JSON.parse(option('focus')||'[]')[0]||[z,x,y],relative=`blocks/${provider}/${z}/${x}/${y}/${t.join('-')}.png`;
      await fs.mkdir(path.dirname(path.join(option('root'),relative)),{recursive:true});await fs.writeFile(path.join(option('root'),relative),EMPTY);
      await fs.writeFile(option('progress'),JSON.stringify({tiles:[{tile:t,state:'ready',validPixels:65536,png:relative,sha256:hash(EMPTY)}]}));
    });
    if(stage==='render'){renderFinishes.push(finish);if(!behavior.holdRender)scheduled=setTimeout(finish,5);}
    else {finishes.push(finish);if(!behavior.hold)scheduled=setTimeout(finish,5);}
    return child;
  };
  const deps={spawn:launch,now:()=>clock,memory:()=>memory,pool:behavior.pool,reclaimMemory:()=>behavior.reclaimMemory?.()};
  const service=await createReliefAuto(config,{},deps);
  t.after(async()=>{await service.close();await fs.rm(dir,{recursive:true,force:true});});
  return {service,config,deps,root:path.join(config.reliefDir,config.reliefQldSource==='mosaic'?'automatic-mosaic':'automatic'),get calls(){return calls;},get renders(){return renders;},finishRender:(i=renderFinishes.length-1)=>renderFinishes[i](),progress:(i=progresses.length-1)=>progresses[i](),finish:(i=finishes.length-1)=>finishes[i](),memory:value=>{memory=value;},advance:n=>{clock+=n;}};
}
test('automatic relief returns immediately, publishes provider snapshots atomically and preserves old fallback',async t=>{
  const f=await fixture(t,{}, {hold:true}),s=f.service,old=snapshot(s),nsw=s.datasets().nsw;
  const base='a'.repeat(64),manual={readTile:async()=>({data:Buffer.from('manual'),immutable:true})};
  const before=await s.readTile('qld',old,tile,{base,manual});assert.equal(before.data.toString(),'manual');
  assert.equal(f.calls,0);s.start();await until(()=>f.calls===1);
  assert.equal(s.status().active,1);assert.equal(snapshot(s),old);
  await f.finish();await until(()=>s.status().ready===21);
  assert.notEqual(snapshot(s),old);assert.deepEqual(s.datasets().nsw,nsw);
  assert.equal((await s.readTile('qld',old,tile,{base,manual})).data.toString(),'manual');
  assert.deepEqual((await s.readTile('qld',snapshot(s),tile,{base,manual})).data,EMPTY);
  assert.equal(s.status().dailyMaxBytes,undefined);assert.equal(s.status().transferredBytes,128);
  assert.ok(s.status().lastBlock.areaKm2>1 && s.status().lastBlock.areaKm2<1.3);
  assert.equal(s.status().lastBlock.tiles,21);
  assert.equal(s.status().coverage[0].areaKm2,s.status().lastBlock.areaKm2);
  assert.deepEqual(s.changes('qld',old,snapshot(s)).tiles,blockTiles({provider:'qld',...blockFor('qld',tile)}));
  assert.equal(s.changes('qld','wrong-epoch',snapshot(s)).tiles,null);
});
test('disabled, invalid, stale and prefetch requests cannot start downloads; demand queue stays bounded',async t=>{
  const f=await fixture(t,{reliefQueueLimit:2}),s=f.service,rev=snapshot(s);
  await s.readTile('qld',rev,tile,{priority:1});assert.equal(s.status().queued,0);
  await s.readTile('qld',rev,tile,{enqueue:false});assert.equal(s.status().queued,0);
  await s.readTile('qld','b'.repeat(32)+'-0',tile);assert.equal(s.status().queued,0);
  for(let x=tile.x;x<tile.x+9;x++)await s.readTile('qld',rev,{...tile,x});
  assert.equal(s.status().queued,2);assert.equal(f.calls,0);
  assert.equal(eligible('qld',{z:18,x:0,y:0}),false);assert.equal(eligible('nsw',{z:15,x:30065,y:19647}),true);
  const disabled=await createReliefAuto({...f.config,reliefAutoEnabled:false});
  assert.deepEqual(disabled.datasets({qld:{existing:true}}),{qld:{existing:true}});await disabled.close();
});
test('memory and shared cache pressure defer preparation',async t=>{
  const f=await fixture(t),s=f.service;let checks=0;
  const storage={stats:{pressure:true},check(){checks++;}};s.attachStorage(storage);s.request('qld',tile);s.start();
  await until(()=>s.status().phase==='waiting-space');assert.equal(f.calls,0);assert.ok(checks);
  storage.stats.pressure=false;f.memory({limitBytes:1024**3,workingBytes:1000*1024**2});
  await until(()=>s.status().phase==='waiting-memory');assert.equal(f.calls,0);
});
test('one requested shading worker progresses across both sources during sustained map traffic',async t=>{
  const pool=createReliefPool();
  const f=await fixture(t,{}, {pool,holdRender:true}),g=await fixture(t,{reliefQldSource:'mosaic'}, {pool,holdRender:true});
  f.service.start(()=>true);f.service.request('qld',tile);await until(()=>f.renders===1);
  g.service.start(()=>true);g.service.request('qld',tile);
  await until(()=>g.calls===1&&g.service.status().processingQueued===1&&g.service.status().phase==='waiting-map');
  assert.equal(g.renders,0,'one shared processor, not one per source, during map traffic');
  await f.finishRender();await until(()=>g.renders===1);
  assert.equal(f.service.status().ready,21);await g.finishRender();await until(()=>g.service.status().ready===21);
  g.service.request('qld',{...tile,x:tile.x+8});
  const db=new DatabaseSync(path.join(g.root,'index.sqlite'));db.exec("UPDATE block_jobs SET priority=1 WHERE state='queued'");db.close();
  await until(()=>g.calls===2&&g.service.status().phase==='waiting-map');
  assert.equal(g.renders,1,'speculative shading still yields to map traffic');
  g.service.start(()=>false);await until(()=>g.renders===2);
});

test('raster dependency keys change only with local content including the metatile halo and eviction',async t=>{
  const f=await fixture(t),s=f.service;
  const layout=metatileLayout({z:15,x:Math.floor(tile.x/2),y:Math.floor(tile.y/2)});
  const key=()=>s.renderKey('qld',snapshot(s),layout),initialSnapshot=snapshot(s),empty=key();
  s.start();s.request('qld',tile);await until(()=>s.status().ready===21);
  const covered=key();assert.notEqual(covered,empty);
  assert.equal(s.renderKey('qld',initialSnapshot,layout),empty,'in-flight old snapshots retain their old dependencies');
  s.request('qld',{...tile,x:tile.x+64});await until(()=>s.status().ready===42);
  assert.equal(key(),covered,'a distant publication cannot invalidate this PNG');
  s.request('qld',{...tile,x:tile.x+1});await until(()=>s.status().ready===63&&s.status().active===0);
  const halo=key();assert.notEqual(halo,covered,'a neighbouring block intersects the metatile buffer');
  const db=new DatabaseSync(path.join(f.root,'index.sqlite'));
  db.prepare('DELETE FROM tiles WHERE provider=? AND z=? AND x=? AND y=?').run('qld',tile.z,tile.x,tile.y);db.close();
  assert.notEqual(key(),halo,'removed coverage changes dependencies even when other local revisions remain');
});
test('errors retry at most three times and remain transparent; empty coverage is negatively cached',async t=>{
  const f=await fixture(t,{}, {error:true}),s=f.service;s.start();
  for(let i=1;i<=3;i++){
    s.request('qld',tile);await until(()=>f.calls===i&&s.status().active===0);
    assert.deepEqual((await s.readTile('qld',snapshot(s),tile)).data,EMPTY);f.advance(125000);
  }
  s.request('qld',tile);await new Promise(r=>setTimeout(r,1100));assert.equal(f.calls,3);assert.equal(s.status().failed,1);
  const f2=await fixture(t,{}, {empty:true});f2.service.start();f2.service.request('qld',tile);
  await until(()=>f2.service.status().empty===21);f2.advance(3600000);f2.service.request('qld',tile);
  assert.equal(f2.service.status().queued,0);assert.equal(f2.calls,1);
  f2.advance(7*86400000);f2.service.request('qld',tile);await until(()=>f2.calls===2);
});
test('published data survives restart and shutdown terminates active work without publication',async t=>{
  const f=await fixture(t),s=f.service;s.start();s.requestMap('qld',{z:17,x:tile.x*2,y:tile.y*2});
  await until(()=>s.status().ready===21);const prior=s.datasets();await s.close();
  const reopened=await createReliefAuto(f.config,{},f.deps);assert.deepEqual(reopened.datasets(),prior);await reopened.close();
  // close is deliberately idempotent for server teardown.
  const g=await fixture(t,{}, {hold:true});g.service.start();g.service.request('qld',tile);await until(()=>g.calls===1);
  await g.service.close();
  const db=new DatabaseSync(path.join(g.root,'index.sqlite'));assert.equal(db.prepare('SELECT count(*) AS n FROM tiles').get().n,0);db.close();
});

test('NSW sampling upgrade regenerates on demand without reusing old shading or changing QLD snapshots',async t=>{
  const f=await fixture(t),s=f.service,nsw={z:15,x:30274,y:19071};
  s.start();s.request('qld',tile);s.request('nsw',nsw);
  await until(()=>s.status().ready===42&&s.status().active===0);
  const prior=s.datasets(),oldSnapshot=prior.nsw.tiles.split('/')[3];await s.close();
  const raw=path.join(f.root,'blocks/nsw/13/7568/4767/original.tif');await fs.writeFile(raw,'preserve source');
  const db=new DatabaseSync(path.join(f.root,'index.sqlite')),old=Buffer.from('old grid shading');
  db.prepare("UPDATE tiles SET png=?,sha256=? WHERE provider='nsw'").run(old,hash(old));
  db.exec("DELETE FROM metadata WHERE key IN ('nsw-sampling-recipe','nsw-first-revision'); UPDATE block_jobs SET state='queued',stage='render' WHERE provider='nsw'");
  db.close();
  const updated=await createReliefAuto(f.config,{},f.deps);t.after(()=>updated.close());
  assert.deepEqual(updated.datasets().qld,prior.qld);
  const fresh=updated.datasets().nsw.tiles.split('/')[3];assert.notEqual(fresh,oldSnapshot);
  assert.deepEqual((await updated.readTile('nsw',oldSnapshot,nsw,{enqueue:false})).data,old,'old snapshots remain immutable');
  assert.deepEqual((await updated.readTile('nsw',fresh,nsw,{enqueue:false})).data,EMPTY,'new snapshots cannot fall back to old grid artefacts');
  assert.equal(updated.status().ready,21);assert.equal(updated.status().queued,0,'boot must not redownload old views');
  assert.equal(await fs.readFile(raw,'utf8'),'preserve source');
  const check=new DatabaseSync(path.join(f.root,'index.sqlite'));
  assert.equal(check.prepare("SELECT stage FROM block_jobs WHERE provider='nsw'").get().stage,'download','old render work must reacquire corrected elevations');check.close();
  const before=f.calls;updated.start();
  const release=await updated.acquireMap('nsw',nsw);release();
  assert.equal(f.calls,before+1,'finished delivery waits for a new download');
  assert.deepEqual(updated.datasets().qld,prior.qld);
  const regenerated=updated.datasets();await updated.close();
  const reopened=await createReliefAuto(f.config,{},f.deps);t.after(()=>reopened.close());
  assert.deepEqual(reopened.datasets(),regenerated,'migration runs only once');
});

test('experimental mosaic uses separate retained state and cannot reuse survey snapshots',async t=>{
  const f=await fixture(t),survey=f.service;
  const mosaic=await createReliefAuto({...f.config,reliefQldSource:'mosaic'},{},f.deps);
  t.after(()=>mosaic.close());
  assert.notEqual(snapshot(mosaic),snapshot(survey));
  assert.match(mosaic.datasets().qld.attribution,/mixed source resolution/);
  assert.doesNotMatch(survey.datasets().qld.attribution,/mixed source resolution/);
  await mosaic.readTile('qld',snapshot(survey),tile);
  assert.equal(mosaic.status().queued,0);
  assert.throws(()=>loadConfig({RELIEF_QLD_SOURCE:'unknown'}),/RELIEF_QLD_SOURCE/);
});

test('four distinct blocks run concurrently, adjacent and cross-zoom requests share work, snapshots publish atomically',async t=>{
  const f=await fixture(t,{}, {hold:true}),s=f.service,old=snapshot(s);s.start();
  for(let x=tile.x;x<tile.x+14;x++)s.request('qld',{...tile,x});
  await until(()=>f.calls===4);
  assert.equal(s.status().active,4);assert.equal(s.status().concurrency,4);assert.ok(s.status().queued>0);
  assert.equal(snapshot(s),old);
  const block=blockFor('qld',tile);
  assert.deepEqual(blockFor('qld',{z:17,x:tile.x*2,y:tile.y*2}),block);
  s.request('qld',{z:15,x:block.x,y:block.y});
  assert.equal(f.calls,4,'running block is not launched again at another zoom');
  await f.finish(0);await until(()=>s.status().ready===21&&f.calls===5);
  assert.equal(s.status().active,4);assert.notEqual(snapshot(s),old);
  assert.deepEqual((await s.readTile('qld',old,tile)).data,EMPTY);
  assert.equal(s.status().transferredBytes,128);assert.equal(s.status().downloadConcurrency,4);
});

test('parallel admission leaves memory headroom before adding workers',async t=>{
  const f=await fixture(t,{}, {hold:true}),s=f.service;
  f.memory({limitBytes:1024**3,workingBytes:250*1024**2});s.start();
  s.request('qld',tile);s.request('qld',{...tile,x:tile.x+4});
  await until(()=>f.calls===1&&s.status().phase==='waiting-memory');assert.equal(s.status().active,1);
});

test('concurrent downloads preserve memory for the other source to shade completed terrain',async t=>{
  const pool=createReliefPool(),MIB=1024**2;
  const f=await fixture(t,{reliefDownloadConcurrency:32},{hold:true,pool});
  const g=await fixture(t,{reliefQldSource:'mosaic',reliefDownloadConcurrency:32},{holdRender:true,pool});
  for(const item of [f,g])item.memory({limitBytes:1536*MIB,workingBytes:128*MIB});
  f.service.start();for(let i=0;i<6;i++)f.service.request('qld',{...tile,x:tile.x+i*4});
  await until(()=>f.calls===4&&f.service.status().phase==='waiting-memory');
  assert.equal(f.service.status().memory.processingReserveBytes,256*MIB);
  g.service.request('qld',tile);
  const db=new DatabaseSync(path.join(g.root,'index.sqlite'));
  db.exec("UPDATE block_jobs SET stage='render'");db.close();
  g.service.start();await until(()=>g.renders===1);
  assert.equal(f.calls,4);assert.equal(g.calls,0,'already downloaded mosaic requires no acquisition');
  assert.equal(g.service.status().sharedPool.downloading,4);
  assert.equal(g.service.status().sharedPool.processing,1);
  await g.finishRender();await until(()=>g.service.status().ready===21);
});

test('terrain waits for idle map memory to be released, rechecks usage and keeps its safety budget',async t=>{
  const behavior={hold:true},f=await fixture(t,{},behavior),MIB=1024**2;let released=0;
  f.memory({limitBytes:1024*MIB,workingBytes:500*MIB});
  behavior.reclaimMemory=async()=>{assert.equal(f.calls,0);released++;await new Promise(r=>setTimeout(r,5));f.memory({limitBytes:1024*MIB,workingBytes:100*MIB});return true;};
  f.service.start();f.service.request('qld',tile);await until(()=>f.calls===1);
  assert.equal(released,1);assert.equal(f.service.status().memory.workingBytes,100*MIB);
  assert.equal(f.service.status().memory.headroomBytes,512*MIB);assert.equal(f.service.status().memory.limited,false);
  behavior.reclaimMemory=()=>false;f.memory({limitBytes:1024*MIB,workingBytes:900*MIB});
  f.service.request('qld',{...tile,x:tile.x+4});await until(()=>f.service.status().phase==='waiting-memory');
  assert.equal(f.calls,1,'actual pressure still blocks admission');
});

test('rejected numeric exports get a short bounded recovery delay without retrying indefinitely',async t=>{
  const f=await fixture(t,{}, {error:true,errorMessage:'Elevation export collapsed to extreme values'}),s=f.service;s.start();s.request('qld',tile);
  await until(()=>f.calls===1&&s.status().active===0);
  f.advance(4999);s.request('qld',tile);assert.equal(s.status().queued,0);
  f.advance(1);s.request('qld',tile);await until(()=>f.calls===2&&s.status().active===0);
  f.advance(14999);s.request('qld',tile);assert.equal(s.status().queued,0);
  f.advance(1);s.request('qld',tile);await until(()=>f.calls===3&&s.status().active===0);
  f.advance(120000);s.request('qld',tile);assert.equal(s.status().queued,0);assert.equal(s.status().failed,1);
});

test('nearby prefetch is bounded, never recursive, and promoted visible demand keeps a slot',async t=>{
  const f=await fixture(t,{reliefPrefetchRadius:1},{hold:true}),s=f.service;
  s.request('qld',tile);assert.equal(s.status().queued,9);assert.equal(s.status().prefetchQueued,8);
  s.start();await until(()=>f.calls===4);assert.equal(s.status().prefetchActive,3);
  await f.finish(0);await until(()=>s.status().active===3);assert.equal(f.calls,4,'prefetch leaves the fourth slot free');
  const db=new DatabaseSync(path.join(f.root,'index.sqlite'));
  const queued=db.prepare("SELECT * FROM block_jobs WHERE state='queued' AND stage='download' LIMIT 1").get();db.close();
  s.request('qld',{z:queued.z,x:queued.x,y:queued.y});await until(()=>f.calls===5);
  assert.equal(s.status().prefetchActive,3);assert.ok(s.status().queued<=f.config.reliefQueueLimit);
});

test('terrain eviction shares the map budget, preserves manual data and permits downloading again',async t=>{
  const {createCacheStorage}=require('../lib/cache-storage');
  const f=await fixture(t),s=f.service;s.request('qld',tile);s.start();await until(()=>s.status().ready===21&&s.status().active===0);
  const old=snapshot(s),nsw=s.datasets().nsw,block=blockFor('qld',tile);
  const directory=path.join(f.root,'blocks/qld',String(block.z),String(block.x),String(block.y));
  await fs.writeFile(path.join(directory,'source.tif'),Buffer.alloc(2*1024**2));
  const manual=path.join(f.config.reliefDir,'qld','saved.tif');await fs.mkdir(path.dirname(manual),{recursive:true});await fs.writeFile(manual,'keep');
  const route=path.join(f.config.dataDir,'routing','saved.tif');await fs.mkdir(path.dirname(route),{recursive:true});await fs.writeFile(route,'keep');
  for(const dir of [f.config.vectorDir,f.config.rasterDir,f.config.resourceDir])await fs.mkdir(path.join(dir,'v2'),{recursive:true});
  const vector=path.join(f.config.vectorDir,'v2','old.pbf');await fs.writeFile(vector,Buffer.alloc(2*1024**2));await fs.utimes(vector,new Date(0),new Date(0));
  const storage=createCacheStorage({...f.config,cacheMaxBytes:1024**2},undefined,{stores:[s.cacheStore],autoStart:false});
  try {
    const state=await storage.check();assert.equal(state.blocked,false);assert.ok(state.removed>=2);
    assert.equal(await fs.readFile(manual,'utf8'),'keep');assert.equal(await fs.readFile(route,'utf8'),'keep');
    assert.equal(s.status().ready,0);assert.notEqual(snapshot(s),old);assert.deepEqual(s.datasets().nsw,nsw);
    assert.equal(s.changes('qld',old,snapshot(s)).tiles.length,21,'eviction also invalidates only its own relief tiles');
    assert.equal((await s.readTile('qld',old,tile,{enqueue:false})).immutable,false);
    s.request('qld',tile);await until(()=>f.calls===2&&s.status().ready===21);
  } finally {await storage.close();}
});

test('cache eviction skips active and newly reused terrain areas',async t=>{
  const f=await fixture(t,{}, {hold:true}),s=f.service;s.start();s.request('qld',tile);await until(()=>f.calls===1);
  const block=blockFor('qld',tile),directory=path.join(f.root,'blocks/qld',String(block.z),String(block.x),String(block.y));
  await fs.mkdir(directory,{recursive:true});await fs.writeFile(path.join(directory,'part.tif'),'working');
  const active=[];await s.cacheStore.scan(item=>active.push(item),{now:Date.now(),expiry:false});assert.equal(active.length,0);
  await f.finish();await until(()=>s.status().ready===21&&s.status().active===0);
  const items=[];await s.cacheStore.scan(item=>items.push(item),{now:Date.now(),expiry:false});assert.equal(items.length,1);
  f.advance(100);s.request('qld',tile);assert.equal(await s.cacheStore.evict(items[0]),undefined);assert.equal(s.status().ready,21);
});

test('sixteen download slots stay independent of four occupied processing slots',async t=>{
  const f=await fixture(t,{reliefDownloadConcurrency:16},{hold:true,holdRender:true}),s=f.service;s.start();
  for(let x=tile.x;x<tile.x+44;x+=2)s.request('qld',{...tile,x});
  await until(()=>f.calls===16);assert.equal(s.status().downloading,16);assert.equal(s.status().processing,0);
  for(let i=0;i<4;i++)await f.finish(i);
  await until(()=>f.renders===4&&f.calls===20);
  assert.equal(s.status().processing,4);assert.equal(s.status().downloading,16);
  assert.equal(s.status().ready,0,'acquired numeric data is not published as shading');
  await f.finish(4);await until(()=>f.calls===21&&s.status().processingQueued>=1);
  assert.equal(s.status().processing,4,'CPU work does not exceed its independent cap');
  await f.finishRender(0);await until(()=>s.status().ready===21&&f.renders===5);
});

test('visible tiles publish while remaining block processing is still running',async t=>{
  const f=await fixture(t,{}, {hold:true,holdRender:true}),s=f.service,old=snapshot(s);s.start();s.request('qld',tile);
  await until(()=>f.calls===1);await f.finish();await until(()=>f.renders===1);
  await f.progress();await until(()=>s.status().ready===1);
  assert.equal(s.status().processing,1);assert.notEqual(snapshot(s),old);
  assert.deepEqual(s.changes('qld',old,snapshot(s)).tiles,[tile]);
  await f.finishRender();await until(()=>s.status().ready===21&&s.status().active===0);
  assert.equal(s.status().lastBlock.tiles,21);assert.equal(s.status().transferredBytes,128);
  assert.equal(s.changes('qld',old,snapshot(s)).tiles.length,21);
});

test('finished-map acquisition waits for its whole footprint and protects it through delivery',async t=>{
  const f=await fixture(t,{}, {hold:true,holdRender:true}),s=f.service;s.start();
  const map={z:15,x:Math.floor(tile.x/2),y:Math.floor(tile.y/2)};
  let finished=false;
  const pending=s.acquireMap('qld',map).then(release=>{finished=true;return release;});
  await until(()=>f.calls===1);await f.finish();await until(()=>f.renders===1);
  await f.progress();await until(()=>s.status().ready===1);
  assert.equal(finished,false,'one early tile cannot satisfy a four-tile footprint');
  await f.finishRender();const release=await pending;
  await until(()=>s.status().active===0);
  const pinned=[];await s.cacheStore.scan(item=>pinned.push(item),{now:Date.now(),expiry:false});assert.equal(pinned.length,0);
  release();release();
  const free=[];await s.cacheStore.scan(item=>free.push(item),{now:Date.now(),expiry:false});assert.equal(free.length,1);
});

test('disconnecting one finished-tile waiter leaves shared preparation and other clients intact',async t=>{
  const f=await fixture(t,{}, {hold:true}),s=f.service;s.start();
  const map={z:15,x:Math.floor(tile.x/2),y:Math.floor(tile.y/2)},abort=new AbortController();
  const first=s.acquireMap('qld',map,{signal:abort.signal}),second=s.acquireMap('qld',map);
  const rejected=assert.rejects(first,/client left/);
  await until(()=>f.calls===1);abort.abort(new Error('client left'));await rejected;
  await f.finish();const release=await second;release();
  assert.equal(f.calls,1);await until(()=>s.status().active===0);
  const free=[];await s.cacheStore.scan(item=>free.push(item),{now:Date.now(),expiry:false});assert.equal(free.length,1);
});

test('confirmed empty and unconfigured coverage complete, but failed preparation never masquerades as complete',async t=>{
  const f=await fixture(t,{}, {empty:true}),s=f.service;s.start();
  const map={z:15,x:Math.floor(tile.x/2),y:Math.floor(tile.y/2)};
  (await s.acquireMap('qld',map))();assert.equal(s.status().empty,21);
  (await s.acquireMap('qld',{z:2,x:0,y:0}))();assert.equal(f.calls,1);
  const g=await fixture(t);g.service.request('qld',tile);
  const db=new DatabaseSync(path.join(g.root,'index.sqlite'));db.exec("UPDATE block_jobs SET state='exhausted'");db.close();
  await assert.rejects(g.service.acquireMap('qld',map),error=>error.status===503);
});

test('waiting and repeated map requests do not continuously rewrite the DEM demand index',async t=>{
  const f=await fixture(t,{reliefPrefetchRadius:1},{hold:true}),s=f.service;
  const map={z:15,x:Math.floor(tile.x/2),y:Math.floor(tile.y/2)},abort=new AbortController();
  const pending=s.acquireMap('qld',map,{signal:abort.signal});
  const rejected=assert.rejects(pending,/client left/);
  const db=new DatabaseSync(path.join(f.root,'index.sqlite'));
  const version=()=>db.prepare('PRAGMA data_version').get().data_version,before=version();
  for(let i=0;i<10;i++)s.requestMap('qld',map);
  await new Promise(r=>setTimeout(r,350));
  assert.equal(version(),before,'polling only reads; unchanged focus/neighbour demand has no durable writes');
  assert.equal(s.status().queued,9);abort.abort(new Error('client left'));await rejected;db.close();
});

test('waiting external clients keep their queued DEM block and start ahead of newer live demand',async t=>{
  const f=await fixture(t,{reliefQueueLimit:2,reliefDownloadConcurrency:1},{hold:true}),s=f.service;
  const map={z:15,x:Math.floor(tile.x/2),y:Math.floor(tile.y/2)},abort=new AbortController();
  const pending=s.acquireMap('qld',map,{signal:abort.signal}),rejected=assert.rejects(pending,/client left/);
  f.advance(100);s.request('qld',{...tile,x:tile.x+4});
  f.advance(100);s.request('qld',{...tile,x:tile.x+8});
  const db=new DatabaseSync(path.join(f.root,'index.sqlite')),b=blockFor('qld',tile);
  const state=()=>db.prepare('SELECT state FROM block_jobs WHERE provider=? AND z=? AND x=? AND y=?').get('qld',b.z,b.x,b.y).state;
  assert.equal(state(),'queued');s.start();await until(()=>f.calls===1);assert.equal(state(),'running');
  abort.abort(new Error('client left'));await rejected;db.close();
});

test('survey and mosaic share acquisition and processing caps without sharing source snapshots',async t=>{
  const pool=createReliefPool(),settings={reliefDownloadConcurrency:2,reliefConcurrency:1},behavior={pool,hold:true,holdRender:true};
  const a=await fixture(t,settings,behavior),b=await fixture(t,{...settings,reliefQldSource:'mosaic',reliefUrlPrefix:'/relief-auto-mosaic'},behavior);
  assert.notEqual(snapshot(a.service),snapshot(b.service));assert.match(b.service.datasets().qld.tiles,/^\/relief-auto-mosaic\//);
  for(const f of [a,b]){f.service.request('qld',tile);f.service.request('qld',{...tile,x:tile.x+4});f.service.start();}
  await until(()=>a.calls+b.calls===2);assert.equal(pool.active.size,2);
  const first=a.calls?a:b;await first.finish(0);
  await until(()=>a.renders+b.renders===1&&a.calls+b.calls===3);
  assert.equal([...pool.active].filter(r=>r.job.stage==='download').length,2);
  assert.equal([...pool.active].filter(r=>r.job.stage==='render').length,1);
  const other=first.calls>1?first:(first===a?b:a);await other.finish(other===first?1:0);
  await until(()=>a.calls+b.calls===4);
  assert.equal(a.renders+b.renders,1,'another source cannot bypass the shared CPU cap');
  await first.finishRender(0);await until(()=>a.renders+b.renders===2);
  assert.ok(a.service.status().ready+b.service.status().ready>=21);
  await a.service.close();assert.equal(pool.active.size,b.service.status().active);
});

test('an external mosaic waiter takes priority over survey speculation in the shared pool',async t=>{
  const pool=createReliefPool(),settings={reliefDownloadConcurrency:1,reliefConcurrency:1},behavior={pool,hold:true};
  const a=await fixture(t,settings,behavior),b=await fixture(t,{...settings,reliefQldSource:'mosaic'},behavior),abort=new AbortController();
  a.service.request('qld',tile);
  const pending=b.service.acquireMap('qld',{z:15,x:Math.floor(tile.x/2),y:Math.floor(tile.y/2)},{signal:abort.signal});
  const rejected=assert.rejects(pending,/client left/);
  a.service.start();b.service.start();await until(()=>b.calls===1);assert.equal(a.calls,0);
  abort.abort(new Error('client left'));await rejected;await b.service.close();await until(()=>a.calls===1);
});
