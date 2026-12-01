const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {EventEmitter}=require('node:events');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {createReliefAuto,eligible}=require('../lib/relief-auto');
const {loadConfig}=require('../lib/config');
const {EMPTY}=require('../lib/relief');
const tile={z:16,x:60655,y:38123};
const hash=b=>createHash('sha256').update(b).digest('hex');
const snapshot=s=>s.datasets().qld.tiles.split('/')[3];
async function until(check){const deadline=Date.now()+6000;while(!check()){if(Date.now()>deadline)throw Error('Timed out');await new Promise(r=>setTimeout(r,20));}}
async function fixture(t,changes={},behavior={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-auto-'));
  const config={...loadConfig({DATA_DIR:dir,CACHE_MIN_FREE_GIB:'0',NSW_CONTOURS_ENABLED:'0'}),...changes};
  let clock=Date.now(),calls=0,finish,memory=null;
  const launch=(_cmd,args)=>{
    calls++;const child=new EventEmitter();child.stderr=new EventEmitter();child.kill=()=>{child.emit('exit',-1);};
    const option=name=>args[args.indexOf('--'+name)+1];
    finish=async()=>{
      const coords=['z','x','y'].map(key=>Number(option(key))),provider=option('provider');
      const relative=`sources/${provider}/${coords.join('/')}/hillshade.png`;
      await fs.mkdir(path.dirname(path.join(option('root'),relative)),{recursive:true});
      await fs.writeFile(path.join(option('root'),relative),EMPTY);
      const result=behavior.error?{state:'error',message:'Survey unavailable',downloadedBytes:128}:
        {state:behavior.empty?'empty':'ready',provider,tile:coords,png:relative,sha256:hash(EMPTY),validPixels:behavior.empty?0:65536,downloadedBytes:128,retainedBytes:4096};
      await fs.writeFile(option('result'),JSON.stringify(result));child.emit('exit',behavior.error?1:0);
    };
    if(!behavior.hold)setTimeout(()=>finish(),5);
    return child;
  };
  const deps={spawn:launch,now:()=>clock,memory:()=>memory};
  const service=await createReliefAuto(config,{},deps);
  t.after(async()=>{await service.close();await fs.rm(dir,{recursive:true,force:true});});
  return {service,config,deps,root:path.join(config.reliefDir,'automatic'),get calls(){return calls;},finish:()=>finish(),memory:value=>{memory=value;},advance:n=>{clock+=n;}};
}
test('automatic relief returns immediately, publishes provider snapshots atomically and preserves old fallback',async t=>{
  const f=await fixture(t,{}, {hold:true}),s=f.service,old=snapshot(s),nsw=s.datasets().nsw;
  const base='a'.repeat(64),manual={readTile:async()=>({data:Buffer.from('manual'),immutable:true})};
  const before=await s.readTile('qld',old,tile,{base,manual});assert.equal(before.data.toString(),'manual');
  assert.equal(f.calls,0);s.start();await until(()=>f.calls===1);
  assert.equal(s.status().active,1);assert.equal(snapshot(s),old);
  await f.finish();await until(()=>s.status().ready===1);
  assert.notEqual(snapshot(s),old);assert.deepEqual(s.datasets().nsw,nsw);
  assert.equal((await s.readTile('qld',old,tile,{base,manual})).data.toString(),'manual');
  assert.deepEqual((await s.readTile('qld',snapshot(s),tile,{base,manual})).data,EMPTY);
  assert.equal(s.status().downloadedBytes,128);assert.equal(s.status().transferredBytes,128);
  assert.ok(s.status().lastTile.areaKm2>0.2 && s.status().lastTile.areaKm2<0.4);
  assert.equal(s.status().coverage[0].areaKm2,s.status().lastTile.areaKm2);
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
test('foreground pressure, memory, daily and retained budgets defer preparation',async t=>{
  const f=await fixture(t,{reliefDailyMaxBytes:0}),s=f.service;s.request('qld',tile);s.start();
  await until(()=>s.status().phase==='daily-limit');assert.equal(f.calls,0);
  f.config.reliefDailyMaxBytes=100*1024**2;f.config.reliefMaxBytes=0;
  await until(()=>s.status().phase==='retained-limit');assert.equal(f.calls,0);
  f.config.reliefMaxBytes=1024**3;f.memory({limitBytes:1024**3,workingBytes:1000*1024**2});
  await until(()=>s.status().phase==='waiting-memory');assert.equal(f.calls,0);
  s.start(()=>true);
  await until(()=>s.status().phase==='waiting-map');assert.equal(f.calls,0);
});
test('errors retry at most three times and remain transparent; empty coverage is negatively cached',async t=>{
  const f=await fixture(t,{}, {error:true}),s=f.service;s.start();
  for(let i=1;i<=3;i++){
    s.request('qld',tile);await until(()=>f.calls===i&&s.status().active===0);
    assert.deepEqual((await s.readTile('qld',snapshot(s),tile)).data,EMPTY);f.advance(125000);
  }
  s.request('qld',tile);await new Promise(r=>setTimeout(r,1100));assert.equal(f.calls,3);assert.equal(s.status().failed,1);
  const f2=await fixture(t,{}, {empty:true});f2.service.start();f2.service.request('qld',tile);
  await until(()=>f2.service.status().empty===1);f2.advance(3600000);f2.service.request('qld',tile);
  assert.equal(f2.service.status().queued,0);assert.equal(f2.calls,1);
});
test('published data survives restart and shutdown terminates active work without publication',async t=>{
  const f=await fixture(t),s=f.service;s.start();s.requestMap('qld',{z:17,x:tile.x*2,y:tile.y*2});
  await until(()=>s.status().ready===1);const prior=s.datasets();await s.close();
  const reopened=await createReliefAuto(f.config,{},f.deps);assert.deepEqual(reopened.datasets(),prior);await reopened.close();
  // close is deliberately idempotent for server teardown.
  const g=await fixture(t,{}, {hold:true});g.service.start();g.service.request('qld',tile);await until(()=>g.calls===1);
  await g.service.close();
  const db=new DatabaseSync(path.join(g.root,'index.sqlite'));assert.equal(db.prepare('SELECT count(*) AS n FROM tiles').get().n,0);db.close();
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
