const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const fss=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {createHash}=require('node:crypto');
const {createStudyJobs,validateRequest,coverageRequest}=require('../scripts/route-study-jobs');
const {createReviewServer}=require('../scripts/route-review-server');
const ampleDisk=()=>({bavail:100000000,bsize:4096});
const endpoint={title:'A new ridge',endpoints:{start:[152,-28],end:[152.001,-28.001]}};
test('Mapterhorn is an explicit terrain choice and unknown sources are rejected',()=>{
  assert.equal(validateRequest({...endpoint,demSource:'mapterhorn'}).demSource,'mapterhorn');
  assert.equal(validateRequest({...endpoint,demSource:'auto'}).demSource,undefined);
  assert.throws(()=>validateRequest({...endpoint,demSource:'arbitrary'}),/Choose Automatic/);
});
const emptyWater=bounds=>({file:'water.geojson',coverageBounds:[...bounds],featureCount:0,completeQuery:true,queryLayers:[{complete:true,count:0,objectIds:[]}]});
const tick=()=>new Promise(r=>setTimeout(r,5));
async function until(predicate){for(let i=0;i<200;i++){if(await predicate())return;await tick();}throw new Error('Timed out waiting for study');}
async function directory(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-studies-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
async function fakeOutput(jobDir) {
  const request=JSON.parse(await fs.readFile(path.join(jobDir,'request.json'),'utf8'));
  await fs.mkdir(path.join(jobDir,'output'),{recursive:true});
  const bounds=[151,-29,153,-27];
  await fs.writeFile(path.join(jobDir,'output','case.json'),JSON.stringify({id:request.id,kind:request.kind,bounds,water:emptyWater(bounds),files:{'water.geojson':{}}}));
}

test('new study requests require one valid source, bounded coordinates and margins',()=>{
  assert.deepEqual(validateRequest(endpoint),{...endpoint,kind:'endpoints',marginMetres:500});
  assert.equal(validateRequest({title:' Test ',gpx:'<gpx/>'}).title,'Test');
  for(const bad of [null,{}, {...endpoint,gpx:'x'},{title:'x'},{...endpoint,marginMetres:99},
    {...endpoint,marginMetres:2001},{...endpoint,endpoints:{start:[Infinity,0],end:[1,1]}},
    {...endpoint,endpoints:{start:[1,1],end:[1,1]}},{...endpoint,workerScript:'/tmp/code'},
    {title:'x',gpx:22}])assert.throws(()=>validateRequest(bad));
});

test('Canadian acquisition is available without the optional Australian fetcher',async t=>{
  const root=await directory(t),jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk});t.after(()=>jobs.close());
  assert.equal(jobs.list().fetchingConfigured,true);
  assert.deepEqual(jobs.list().supportedFetchProviders,['canada-mrdem-30','mapterhorn']);
});

test('new API jobs default to Mapterhorn while explicit regional-first requests still work',async t=>{
  const root=await directory(t),jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner:async()=>1});
  t.after(()=>jobs.close());
  const omitted=jobs.create(endpoint),automatic=jobs.create({...endpoint,demSource:'auto'});
  const persisted=async job=>JSON.parse(await fs.readFile(path.join(root,job.id,'request.json'),'utf8'));
  assert.equal((await persisted(omitted)).demSource,'mapterhorn');
  assert.equal((await persisted(automatic)).demSource,undefined);
  await until(()=>jobs.get(automatic.id).state==='error');
  assert.equal(jobs.draft(omitted.id).demSource,'mapterhorn');
  assert.equal(jobs.draft(automatic.id).demSource,undefined);
});

test('study source cache reaches the worker and live pin owners exclude permanently deleted jobs',async t=>{
  const root=await directory(t),studyCacheDir=path.join(root,'shared-sources');let received;
  const jobs=createStudyJobs({studiesDir:path.join(root,'studies'),basePack:root,studyCacheDir,statfs:ampleDisk,
    runner:async options=>{received=options.studyCacheDir;return 1;}});t.after(()=>jobs.close());
  const job=jobs.create(endpoint);
  assert.equal(jobs.isLiveCacheStudy(job.id),true);assert.deepEqual(jobs.cacheStudyIds(),[job.id]);
  await until(()=>jobs.get(job.id).state==='error');assert.equal(received,studyCacheDir);
  await jobs.remove({caseId:job.id});
  assert.equal(jobs.isLiveCacheStudy(job.id),false);assert.deepEqual(jobs.cacheStudyIds(),[]);
});

test('deletion retains raw source inputs after workers settle and before removing study files',async t=>{
  const root=await directory(t),events=[];let fail=true;
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner:async()=>{events.push('worker');return 1;},
    retainSources:async({jobDir,studyCacheDir})=>{
      assert.equal(path.dirname(jobDir),await fs.realpath(root));assert.ok(studyCacheDir.endsWith('study-cache'));
      await fs.access(path.join(jobDir,'request.json'));events.push('retain');if(fail)throw new Error('pool unavailable');
    }});t.after(()=>jobs.close());
  const job=jobs.create(endpoint);await until(()=>jobs.get(job.id).state==='error');
  await assert.rejects(jobs.remove({caseId:job.id}),/file cleanup failed/);
  await fs.access(path.join(root,job.id,'request.json'));
  assert.deepEqual(events,['worker','retain']);
  fail=false;await jobs.remove({caseId:job.id});
  await assert.rejects(fs.access(path.join(root,job.id)),{code:'ENOENT'});
  assert.deepEqual(events,['worker','retain','retain']);
});

test('explicit study bounds ignore automatic margin and failed GPX areas can be revised without replacing recordings',async t=>{
  const bounds=[151.99,-28.01,152.01,-27.99];
  assert.deepEqual(validateRequest({...endpoint,bounds,marginMetres:2000}).bounds,bounds);
  assert.throws(()=>validateRequest({...endpoint,bounds:[152,-28.01,152.01,-27.99]}),/every required/);
  const root=await directory(t);let calls=0;
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner:async()=>{calls++;return 1;}});t.after(()=>jobs.close());
  const gpx='<gpx><trk><trkseg><trkpt lon="152" lat="-28"/><trkpt lon="152.001" lat="-28.001"/></trkseg></trk></gpx>';
  const job=jobs.create({title:'GPX area',gpx});await until(()=>jobs.get(job.id).state==='error');
  const draft=jobs.draft(job.id);assert.equal(draft.kind,'recording');assert.equal(draft.recording.points.length,2);
  jobs.revise(job.id,{bounds});await until(()=>jobs.get(job.id).state==='error'&&calls===2);
  assert.deepEqual(jobs.draft(job.id).planningBounds,bounds);
  assert.equal(await fs.readFile(path.join(root,job.id,'original.gpx'),'utf8'),gpx);
  jobs.revise(job.id,{bounds:null,marginMetres:100});await until(()=>jobs.get(job.id).state==='error'&&calls===3);
  assert.equal(jobs.draft(job.id).bounds,undefined);assert.notDeepEqual(jobs.draft(job.id).planningBounds,bounds);
});

test('revising Auto-fallback terrain archives its request-bound Mapterhorn crop',async t=>{
  const root=await directory(t);let calls=0;
  const input={title:'Global route',endpoints:{start:[7.7,46.6],end:[7.71,46.61]},demSource:'auto'};
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner:async({jobDir})=>{
    calls++;
    if(calls===1) {
      await fs.mkdir(path.join(jobDir,'terrain'));
      await fs.writeFile(path.join(jobDir,'terrain','metadata.json'),JSON.stringify({source:{id:'mapterhorn'},request:{bounds:[7.69,46.59,7.72,46.62]}}));
      await fs.writeFile(path.join(jobDir,'terrain','elevation.tif'),'retained original crop');
    } else assert.equal(fss.existsSync(path.join(jobDir,'terrain','metadata.json')),false,'the revised bounds must not encounter the old request identity');
    return 1;
  }});t.after(()=>jobs.close());
  const job=jobs.create(input);await until(()=>jobs.get(job.id).state==='error');
  const bounds=[7.68,46.58,7.73,46.63];jobs.revise(job.id,{bounds});
  await until(()=>jobs.get(job.id).state==='error'&&calls===2);
  const revisions=await fs.readdir(path.join(root,job.id,'revisions'));assert.equal(revisions.length,1);
  assert.equal(await fs.readFile(path.join(root,job.id,'revisions',revisions[0],'terrain','elevation.tif'),'utf8'),'retained original crop');
  const updated=JSON.parse(await fs.readFile(path.join(root,job.id,'request.json'),'utf8'));
  assert.deepEqual(updated.bounds,bounds);assert.deepEqual(updated.endpoints,input.endpoints);assert.equal(updated.demSource,undefined);
});

test('jobs run serially, publish only on success and reload completed output',async t=>{
  const root=await directory(t);let running=0,peak=0,releases=[],published=[];
  const runner=async({jobDir})=>{running++;peak=Math.max(peak,running);await new Promise(r=>releases.push(r));await fakeOutput(jobDir);running--;return 0;};
  const options={studiesDir:root,basePack:root,statfs:ampleDisk,runner,onReady:c=>published.push(c.id)};
  const jobs=createStudyJobs(options);t.after(()=>jobs.close());
  const a=jobs.create(endpoint),b=jobs.create({...endpoint,title:'Second'});
  assert.equal(a.state,'queued');assert.equal(published.length,0);
  await until(()=>releases.length===1);assert.equal(jobs.get(a.id).state,'running');assert.equal(jobs.get(b.id).state,'queued');
  await fs.writeFile(path.join(root,a.id,'progress.json'),JSON.stringify({phase:'downloading',message:'Downloading terrain',completed:2,total:6,downloadedBytes:1234,reusedBytes:4321,unit:'tiles',activeDownloads:4,downloadWorkers:8,chunks:[{id:0,state:'ready',bounds:[152,-28,152.001,-27.999],secret:'hidden'}],secret:'hidden'}));
  assert.equal(jobs.get(a.id).unit,'tiles');assert.equal(jobs.get(a.id).reusedBytes,4321);
  assert.equal(jobs.get(a.id).completed,2);assert.equal(jobs.get(a.id).activeDownloads,4);assert.deepEqual(jobs.get(a.id).chunks,[{id:0,state:'ready',bounds:[152,-28,152.001,-27.999]}]);assert.equal(jobs.get(a.id).secret,undefined);
  releases[0]();await until(()=>releases.length===2);assert.deepEqual(published,[a.id]);
  releases[1]();await until(()=>jobs.get(b.id).state==='ready');assert.equal(peak,1);jobs.close();
  const loaded=[];const restored=createStudyJobs({...options,onReady:c=>loaded.push(c.id)});t.after(()=>restored.close());
  assert.deepEqual(new Set(loaded),new Set([a.id,b.id]));assert.equal(restored.get(a.id).state,'ready');
});

test('Canadian and Mapterhorn geographic progress survives job serialization and reaches map polygons',async t=>{
  const {createStudyMap,downloadChunkLayers}=await import('../tools/route-review/study-map.mjs');
  const root=await directory(t);let release;
  const runner=async({jobDir})=>{await new Promise(resolve=>{release=resolve;});await fakeOutput(jobDir);return 0;};
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner});t.after(()=>jobs.close());
  const job=jobs.create({...endpoint,demSource:'mapterhorn'});await until(()=>release);
  let rendered;
  const map=createStudyMap({map:{on(){},getSource:id=>id==='study-downloads'?{setData:data=>{rendered=data;}}:null}});
  for(const chunks of [
    [{id:0,bounds:[-126.34,52.09,-126.17,52.23],state:'downloading'}],
    ['ready','downloading','queued'].map((state,id)=>({id,bounds:[-126.34+id*.01,52.1,-126.33+id*.01,52.11],state})),
  ]) {
    await fs.writeFile(path.join(root,job.id,'progress.json'),JSON.stringify({phase:'download',unit:'tiles',completed:1,total:chunks.length,chunks}));
    const serialized=JSON.parse(JSON.stringify(jobs.list().jobs.find(item=>item.id===job.id)));
    assert.deepEqual(serialized.chunks,chunks);map.progress(serialized);
    assert.equal(rendered.features.length,chunks.length);
    for(const [i,feature] of rendered.features.entries()){
      const [w,s,e,n]=chunks[i].bounds;
      assert.equal(feature.id,i);assert.equal(feature.properties.state,chunks[i].state);
      assert.deepEqual(feature.geometry.coordinates,[[[w,s],[e,s],[e,n],[w,n],[w,s]]]);
    }
  }
  const colors=downloadChunkLayers()[0].paint['fill-color'];assert.ok(colors.includes('#168eaf'));assert.ok(colors.includes('#318958'));
  release();await until(()=>jobs.get(job.id).state==='ready');
});

test('failed and interrupted jobs retain originals and retry without running duplicates',async t=>{
  const root=await directory(t);let calls=0;
  const runner=async({jobDir})=>{
    calls++;
    if(calls===1){await fs.writeFile(path.join(jobDir,'progress.json'),JSON.stringify({message:`Missing terrain at ${root}/private.tif`}));return 1;}
    await fakeOutput(jobDir);return 0;
  };
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner});t.after(()=>jobs.close());
  const job=jobs.create({title:'Private route',gpx:'<gpx>private original</gpx>'});
  await until(()=>jobs.get(job.id).state==='error');
  assert.doesNotMatch(jobs.get(job.id).message,new RegExp(root));
  assert.equal(await fs.readFile(path.join(root,job.id,'original.gpx'),'utf8'),'<gpx>private original</gpx>');
  assert.equal(JSON.parse(await fs.readFile(path.join(root,job.id,'request.json'),'utf8')).gpx,undefined);
  jobs.retry(job.id);assert.throws(()=>jobs.retry(job.id),/Only failed/);
  await until(()=>jobs.get(job.id).state==='ready');assert.equal(calls,2);jobs.close();
  const status=JSON.parse(await fs.readFile(path.join(root,job.id,'status.json'),'utf8'));status.state='running';
  await fs.writeFile(path.join(root,job.id,'status.json'),JSON.stringify(status));
  const restored=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner});t.after(()=>restored.close());
  assert.equal(restored.get(job.id).state,'error');assert.match(restored.get(job.id).message,/interrupted/);assert.equal(calls,2);
});

test('disk and study limits fail before scheduling or deleting anything',async t=>{
  const root=await directory(t);
  const disk=createStudyJobs({studiesDir:root,basePack:root,statfs:()=>({bavail:1,bsize:1})});t.after(()=>disk.close());
  assert.throws(()=>disk.create(endpoint),/free disk/);assert.deepEqual(await fs.readdir(root),[]);
  const quota=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,maxRetainedBytes:5});t.after(()=>quota.close());
  assert.throws(()=>quota.create(endpoint),/storage limit/);
  const count=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,initialCaseCount:50});t.after(()=>count.close());
  assert.throws(()=>count.create(endpoint),/50 studies/);
});

test('failed endpoint studies reopen and revise the same job while retaining checked chunks',async t=>{
  const root=await directory(t);let calls=0;
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner:async()=>{calls++;return 1;}});t.after(()=>jobs.close());
  const job=jobs.create({...endpoint,demSource:'auto',waypoints:[[152.0005,-28.0002]]});
  await until(()=>jobs.get(job.id).state==='error');
  const jobDirectory=path.join(root,job.id),terrain=path.join(jobDirectory,'terrain');await fs.mkdir(path.join(terrain,'chunks'),{recursive:true});
  await fs.writeFile(path.join(terrain,'chunks','verified.tif'),'unchanged terrain');
  await fs.writeFile(path.join(terrain,'download-budget.json'),'old ledger');
  await fs.writeFile(path.join(terrain,'selection.json'),'old bounds');
  const draft=jobs.draft(job.id);assert.deepEqual(draft.waypoints,[[152.0005,-28.0002]]);
  const {planningBounds,...editable}=draft,revised={...editable,marginMetres:100};
  assert.equal(jobs.revise(job.id,revised).id,job.id);
  assert.throws(()=>jobs.revise(job.id,revised),/Only failed/);
  await until(()=>jobs.get(job.id).state==='error'&&calls===2);
  const {planningBounds:updatedBounds,...updated}=jobs.draft(job.id);assert.deepEqual(updated,revised);assert.notDeepEqual(updatedBounds,planningBounds);
  assert.equal(await fs.readFile(path.join(terrain,'chunks','verified.tif'),'utf8'),'unchanged terrain');
  assert.equal(fss.existsSync(path.join(terrain,'download-budget.json')),false);
  assert.equal(fss.existsSync(path.join(terrain,'selection.json')),false);
  const archived=await fs.readdir(path.join(jobDirectory,'revisions'));
  assert.equal(await fs.readFile(path.join(jobDirectory,'revisions',archived[0],'download-budget.json'),'utf8'),'old ledger');
  assert.equal(await fs.readFile(path.join(jobDirectory,'revisions',archived[0],'selection.json'),'utf8'),'old bounds');
  await jobs.remove({caseId:job.id});assert.throws(()=>jobs.draft(job.id),/not found/);
});

test('permanent deletion removes owned files, frees study slots and keeps shared caches and unrelated studies',async t=>{
  const root=await directory(t),published=[],removed=[],base={id:'base',title:'Original study'};
  await fs.mkdir(path.join(root,'shared-cache'));await fs.writeFile(path.join(root,'shared-cache','terrain.tif'),'shared');
  const options={studiesDir:root,basePack:root,statfs:ampleDisk,getCaseSnapshot:id=>id==='base'?{case:base}:null,
    initialCaseCount:1,initialCaseIds:['base'],maxStudies:3,
    runner:async({jobDir})=>{await fakeOutput(jobDir);return 0;},onReady:c=>published.push(c.id),onDelete:id=>removed.push(id)};
  const jobs=createStudyJobs(options),created=jobs.create({title:'Private original',gpx:'<gpx>original content</gpx>'}),other=jobs.create(endpoint);
  await until(()=>jobs.get(other.id).state==='ready');
  await fs.mkdir(path.join(root,created.id,'revisions','old'),{recursive:true});
  await fs.writeFile(path.join(root,created.id,'revisions','old','original.gpx'),'old revision');
  assert.throws(()=>jobs.create(endpoint),/50 studies/);
  const result=await jobs.remove({caseId:created.id});await jobs.remove({caseId:'base'});
  assert.deepEqual(result,{id:created.id,deleted:true,permanent:true,pending:false});
  assert.equal(fss.existsSync(path.join(root,created.id)),false);assert.ok(fss.existsSync(path.join(root,other.id,'output/case.json')));
  assert.equal(await fs.readFile(path.join(root,'shared-cache','terrain.tif'),'utf8'),'shared');
  assert.equal(jobs.list().jobs.length,1);assert.deepEqual(jobs.deletedCaseIds(),[created.id,'base']);assert.equal(jobs.list().deletedStudies,undefined);
  assert.throws(()=>jobs.get(created.id),/not found/);assert.throws(()=>jobs.retry(created.id),/not found/);
  assert.throws(()=>jobs.coverage({caseId:'base'}),/not found/);
  assert.throws(()=>jobs.remove({caseId:'../outside'}),/Invalid/);
  assert.throws(()=>jobs.remove({caseId:'missing'}),/not found/);
  assert.deepEqual(await jobs.remove({caseId:created.id}),result,'repeated deletion is idempotent');
  assert.equal(jobs.list().limits.maxStudies,3,'removed immutable base cases release viewer slots too');
  const additional=jobs.create(endpoint);await until(()=>jobs.get(additional.id).state==='ready');
  jobs.close();
  const restored=createStudyJobs(options);t.after(()=>restored.close());
  assert.equal(restored.list().jobs.length,2);assert.equal(restored.restore,undefined);
  assert.equal(published.filter(id=>id===created.id).length,1,'deleted output is never republished on restart');
  assert.deepEqual(removed,[created.id,'base',created.id,'base']);
  const journal=JSON.parse(await fs.readFile(path.join(root,'deleted-studies.json'),'utf8'));
  assert.deepEqual(journal,{version:2,studies:[{id:created.id,state:'complete'},{id:'base',state:'complete'}]});
});

test('running and queued deletions settle late writes before removing directories and prevent publication',async t=>{
  const root=await directory(t);let release,aborted=false,calls=0,published=[];
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,onReady:c=>published.push(c.id),runner:async({jobDir,signal})=>{
    calls++;signal.addEventListener('abort',()=>{aborted=true;});
    if(calls===1)await new Promise(r=>release=r);
    await fakeOutput(jobDir);return 0;
  }});t.after(()=>jobs.close());
  const a=jobs.create(endpoint),b=jobs.create({...endpoint,title:'Queued'});
  await until(()=>release);const deletingA=jobs.remove({caseId:a.id}),deletingB=jobs.remove({caseId:b.id});
  assert.equal(aborted,true);assert.equal(jobs.list().jobs.length,0);
  assert.ok(fss.existsSync(path.join(root,a.id)),'a worker that has not settled still has its directory');
  assert.throws(()=>jobs.get(a.id),/not found/);assert.throws(()=>jobs.retry(b.id),/not found/);
  const c=jobs.create({...endpoint,title:'Unrelated queued work'});await tick();assert.equal(calls,1);
  release();await Promise.all([deletingA,deletingB]);await until(()=>jobs.get(c.id).state==='ready');
  assert.equal(calls,2);assert.deepEqual(published,[c.id]);
  assert.equal(fss.existsSync(path.join(root,a.id)),false);assert.equal(fss.existsSync(path.join(root,b.id)),false);
  await tick();assert.equal(fss.existsSync(path.join(root,a.id)),false,'settled callbacks cannot recreate status files');
});

test('deletion waits for an unrelated terrain donor reader without aborting it or removing its hardlinked data',async t=>{
  const root=await directory(t);let donor,release,calls=0,aborted=false;
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner:async({jobDir,signal})=>{
    calls++;
    if(calls===2) {
      signal.addEventListener('abort',()=>{aborted=true;});await new Promise(resolve=>release=resolve);
      await fs.link(path.join(root,donor.id,'original.gpx'),path.join(jobDir,'retained-source.gpx'));
    }
    await fakeOutput(jobDir);return 0;
  }});t.after(()=>jobs.close());
  donor=jobs.create({title:'Donor',gpx:'<gpx>source</gpx>'});await until(()=>jobs.get(donor.id).state==='ready');
  const reader=jobs.create(endpoint);await until(()=>release);
  const removal=jobs.remove({caseId:donor.id}),queued=jobs.create(endpoint);await tick();
  assert.equal(calls,2);assert.equal(aborted,false);assert.ok(fss.existsSync(path.join(root,donor.id)));
  release();await removal;await until(()=>jobs.get(queued.id).state==='ready');
  assert.equal(await fs.readFile(path.join(root,reader.id,'retained-source.gpx'),'utf8'),'<gpx>source</gpx>');
  assert.equal(fss.existsSync(path.join(root,donor.id)),false);assert.equal(aborted,false);
});

test('legacy hidden studies stay non-restorable without startup purging, while explicit and interrupted deletions finish cleanup',async t=>{
  const root=await directory(t),published=[];
  const options={studiesDir:root,basePack:root,statfs:ampleDisk,runner:async({jobDir})=>{await fakeOutput(jobDir);return 0;},onReady:c=>published.push(c.id)};
  const original=createStudyJobs(options),legacy=original.create(endpoint),pending=original.create(endpoint);
  await until(()=>original.get(pending.id).state==='ready');original.close();
  const journal=path.join(root,'deleted-studies.json');
  await fs.writeFile(journal,JSON.stringify({version:1,studies:[{id:legacy.id,title:'Old private name',deletedAt:new Date().toISOString()}]}));
  const migrated=createStudyJobs(options);await tick();
  assert.ok(fss.existsSync(path.join(root,legacy.id)),'legacy deletion made no promise of physical removal');
  assert.equal(migrated.restore,undefined);assert.throws(()=>migrated.get(legacy.id),/not found/);
  await migrated.remove({caseId:legacy.id});migrated.close();
  assert.equal(fss.existsSync(path.join(root,legacy.id)),false);
  const revision='study-00000000-0000-0000-0000-000000000001';
  await fs.mkdir(path.join(root,revision));await fs.writeFile(path.join(root,revision,'partially-removed-grid'),'retained after interrupted removal');
  const saved=JSON.parse(await fs.readFile(journal,'utf8'));saved.studies.push({id:pending.id,state:'pending',jobs:[pending.id,revision]});
  await fs.writeFile(journal,JSON.stringify(saved));published.length=0;
  const resumed=createStudyJobs(options);t.after(()=>resumed.close());
  assert.deepEqual(published,[],'a ready job awaiting cleanup is never replayed into the manifest');
  assert.equal(resumed.list().jobs.length,0,'the deletion journal hides even a partially removed revision whose request is gone');
  assert.throws(()=>resumed.get(revision),/not found/);
  await until(()=>!fss.existsSync(path.join(root,revision))&&resumed.list().deletionCleanup.pending===0);
  assert.deepEqual(resumed.list().deletionCleanup,{pending:0,failed:0});assert.equal(resumed.list().jobs.length,0);
});

test('cleanup fails closed on a replaced job directory and can retry without following links',async t=>{
  const root=await directory(t),outside=path.join(root,'unrelated-cache');await fs.mkdir(outside);await fs.writeFile(path.join(outside,'kept'),'shared');
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner:async({jobDir})=>{await fakeOutput(jobDir);return 0;}});t.after(()=>jobs.close());
  const job=jobs.create(endpoint);await until(()=>jobs.get(job.id).state==='ready');
  const owned=path.join(root,job.id),retained=path.join(root,'retained-job');
  await fs.rename(owned,retained);await fs.symlink(outside,owned);
  await assert.rejects(jobs.remove({caseId:job.id}),/file cleanup failed/);
  assert.equal(jobs.list().deletionCleanup.failed,1);assert.equal(jobs.list().jobs.length,0);
  assert.equal(await fs.readFile(path.join(outside,'kept'),'utf8'),'shared');assert.throws(()=>jobs.retry(job.id),/not found/);
  await fs.unlink(owned);await fs.rename(retained,owned);
  await fs.symlink(outside,path.join(owned,'cache-link'));
  assert.throws(()=>jobs.retryCleanup({caseId:job.id}),/empty JSON/);
  assert.deepEqual(jobs.retryCleanup({}),{deletionCleanup:{pending:1,failed:0}});
  await until(()=>!fss.existsSync(owned));assert.equal(fss.existsSync(owned),false);
  assert.equal(await fs.readFile(path.join(outside,'kept'),'utf8'),'shared','recursive removal unlinks child links and never follows them');
});

test('the real worker runner stops its subprocess group before permanent file removal',{skip:process.platform==='win32'},async t=>{
  const root=await directory(t),script=path.join(root,'worker.py'),studies=path.join(root,'studies');
  await fs.writeFile(script,`import pathlib,signal,subprocess,sys,time\njob=pathlib.Path(sys.argv[sys.argv.index('--job-dir')+1])\nsignal.signal(signal.SIGTERM,signal.SIG_IGN)\nchild="import pathlib,signal,sys,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); time.sleep(3.2); p=pathlib.Path(sys.argv[1]); p.mkdir(exist_ok=True); (p/'resurrected').write_text('late child')"\nsubprocess.Popen([sys.executable,'-c',child,str(job)])\n(job/'process-ready').write_text('ready')\nwhile True: time.sleep(1)\n`);
  const jobs=createStudyJobs({studiesDir:studies,basePack:root,workerScript:script,statfs:ampleDisk});t.after(()=>jobs.close());
  const job=jobs.create(endpoint),owned=path.join(studies,job.id);
  await until(()=>fss.existsSync(path.join(owned,'process-ready')));
  const lease=JSON.parse(await fs.readFile(path.join(owned,'worker-process.json'),'utf8'));assert.ok(lease.pid>1);assert.match(lease.identity,/^[a-f0-9]{64}$/);
  const result=await jobs.remove({caseId:job.id});assert.equal(result.pending,false);assert.equal(fss.existsSync(owned),false);
  await new Promise(resolve=>setTimeout(resolve,1500));assert.equal(fss.existsSync(owned),false,'an ignored SIGTERM in a child cannot recreate the removed study');
});

test('initial stops are validated and retained in the preparation request',async t=>{
  const waypoints=[[152.02,-28.02],[152.03,-28.03]],input={...endpoint,waypoints};
  assert.deepEqual(validateRequest(input).waypoints,waypoints);
  for(const value of [null,[[181,0]],Array(21).fill([1,1]),[[1,NaN]]])assert.throws(()=>validateRequest({...endpoint,waypoints:value}),/intermediate/);
  assert.throws(()=>validateRequest({title:'GPX',gpx:'<gpx/>',waypoints}),/intermediate/);
  const root=await directory(t);let seen;
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner:async({jobDir})=>{seen=JSON.parse(await fs.readFile(path.join(jobDir,'request.json')));return 1;}});t.after(()=>jobs.close());
  const job=jobs.create(input);await until(()=>jobs.get(job.id).state==='error');assert.deepEqual(seen.waypoints,waypoints);
});

async function writeCase(root,id,kind='endpoints') {
  const dir=path.join(root,id);await fs.mkdir(dir,{recursive:true});
  const c={id,title:'Test terrain',kind,bounds:[151,-29,153,-27],source:{nativeSpacingMetres:1},
    grid:{width:2,height:2,transform:[16900000,1,0,-3200000,0,-1],crs:'EPSG:3857',nodata:-9999,encoding:'float32-le'},files:{},
    ...(kind==='endpoints'?{endpoints:endpoint.endpoints}:{fullPointCount:2,suggestedSegments:[{id:'full',name:'Full route',start:0,end:1}]})};
  const assets={'elevation.f32':Buffer.alloc(16),'hillshade.png':Buffer.from('fixture')};
  if(kind==='recording'){assets['recorded.geojson']=Buffer.from('{}');assets['full-route.json']=Buffer.from(JSON.stringify({points:[endpoint.endpoints.start,endpoint.endpoints.end],gaps:[]}));}
  for(const [name,bytes]of Object.entries(assets))await fs.writeFile(path.join(dir,name),bytes);
  const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(path.join(dir,'contours.mbtiles'));
  db.exec('CREATE TABLE tiles (zoom_level INTEGER,tile_column INTEGER,tile_row INTEGER,tile_data BLOB)');db.close();
  for(const name of [...Object.keys(assets),'contours.mbtiles']){const bytes=await fs.readFile(path.join(dir,name));c.files[name]={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};}
  return c;
}

async function terrainFixture(root,id,{kind='recording',spacing=1000,water=false}={}) {
  const c=await writeCase(root,id,kind),dir=path.join(root,id),x=6378137*152*Math.PI/180,y=6378137*Math.asinh(Math.tan(-28*Math.PI/180));
  const gt=[x-spacing*1.5,spacing,0,y+spacing*1.5,0,-spacing];
  const lon=x=>x/6378137*180/Math.PI,lat=y=>Math.atan(Math.sinh(y/6378137))*180/Math.PI;
  c.grid={...c.grid,width:4,height:4,transform:gt};
  c.bounds=[lon(gt[0]),lat(gt[3]-4*spacing),lon(gt[0]+4*spacing),lat(gt[3])];
  const raw=Buffer.alloc(64);for(let i=0;i<16;i++)raw.writeFloatLE(100,i*4);
  await fs.writeFile(path.join(dir,'elevation.f32'),raw);
  if(kind==='recording') {
    const recording={points:[[152,-28],[152.001,-28.001],[152.05,-28.01]],gaps:[]};
    await fs.writeFile(path.join(dir,'full-route.json'),JSON.stringify(recording));
    c.fullPointCount=3;c.recorded={sourceSha256:'f'.repeat(64)};
  }
  if(water) {
    c.water=emptyWater(c.bounds);
    await fs.writeFile(path.join(dir,'water.geojson'),JSON.stringify({type:'FeatureCollection',features:[]}));
  }
  for(const name of await fs.readdir(dir)){const bytes=await fs.readFile(path.join(dir,name));c.files[name]={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};}
  return c;
}

test('coverage planning uses original ranges, validates waypoints and retains water-only bounds',async t=>{
  const root=await directory(t),c=await terrainFixture(root,'route'),snapshot={case:c,directory:path.join(root,c.id)};
  const request={caseId:c.id,segments:[{start:0,end:1,waypoints:[]}]};
  const waterOnly=coverageRequest(request,snapshot);
  assert.equal(waterOnly.ready,false);assert.deepEqual(waterOnly.request.bounds,c.bounds);assert.deepEqual(waterOnly.request.ranges,[{start:0,end:1}]);
  const expanded=coverageRequest({caseId:c.id,segments:[{start:0,end:2,waypoints:[[152.06,-28.02]]}]},snapshot);
  assert.ok(expanded.request.bounds[2]>152.06);assert.ok(expanded.request.bounds[0]<=c.bounds[0]);
  assert.deepEqual(expanded.request.requiredPoints,[[152.06,-28.02]]);assert.equal(expanded.request.sourceIdentity,c.recorded.sourceSha256);
  const withWater=await terrainFixture(root,'wet',{water:true}),ready=coverageRequest({...request,caseId:'wet'},{case:withWater,directory:path.join(root,'wet')});
  assert.equal(ready.ready,true);
  const wetSnapshot={case:withWater,directory:path.join(root,'wet')},wetRequest={...request,caseId:'wet'};
  const switched=coverageRequest({...wetRequest,demSource:'mapterhorn'},wetSnapshot);
  assert.equal(switched.ready,false,'changing DEM must rebuild terrain even inside prepared bounds');
  assert.equal(switched.request.demSource,'mapterhorn');assert.notEqual(switched.fingerprint,ready.fingerprint);
  withWater.source.id='mapterhorn';withWater.demSource='mapterhorn';
  assert.equal(coverageRequest(wetRequest,wetSnapshot).request.demSource,'mapterhorn','area edits retain their DEM source');
  assert.equal(coverageRequest({...wetRequest,demSource:'auto'},wetSnapshot).ready,false,'switching back also rebuilds');
  delete withWater.source.id;delete withWater.demSource;
  delete withWater.water.completeQuery;
  assert.equal(coverageRequest(wetRequest,wetSnapshot).ready,false,'legacy empty data is not proof of a complete water query');
  withWater.water.completeQuery=true;
  withWater.water.queryLayers[0]={complete:true,count:2,objectIds:[1,1]};
  assert.equal(coverageRequest(wetRequest,wetSnapshot).ready,false,'duplicate IDs do not establish completeness');
  withWater.water.queryLayers[0]={complete:true,count:0,objectIds:[]};
  assert.equal(coverageRequest(wetRequest,wetSnapshot).ready,true,'complete verified empty water is ready');
  for(const segments of [[{start:0,end:9,waypoints:[]}],[{start:0,end:1,waypoints:[[NaN,4]]}],[{start:0,end:1,waypoints:[],directory:'/private'}]])assert.throws(()=>coverageRequest({...request,segments},snapshot));
  await fs.writeFile(path.join(snapshot.directory,'full-route.json'),'changed');
  assert.throws(()=>coverageRequest(request,snapshot),/checksum/);
});

test('manual water refresh queues a new revision without changing the prepared extent or DEM',async t=>{
  const root=await directory(t),c=await terrainFixture(root,'wet',{water:true}),snapshot={case:c,directory:path.join(root,c.id)};
  const request={caseId:c.id,segments:[{start:0,end:1,waypoints:[]}]};
  const ready=coverageRequest(request,snapshot),refresh=coverageRequest({...request,refreshSources:true},snapshot);
  assert.equal(ready.ready,true);assert.equal(refresh.ready,false);
  assert.notEqual(ready.fingerprint,refresh.fingerprint);
  assert.deepEqual(refresh.request.bounds,c.bounds);assert.equal(refresh.request.refreshSources,true);
  assert.equal(coverageRequest({...request,refreshSources:false},snapshot).fingerprint,ready.fingerprint);
  assert.throws(()=>coverageRequest({...request,refreshSources:'yes'},snapshot),/true or false/);
  assert.throws(()=>coverageRequest({...request,refreshSources:true,bounds:c.bounds},snapshot),/Save terrain area/);
  assert.throws(()=>coverageRequest({...request,refreshSources:true,demSource:'mapterhorn'},snapshot),/Save terrain area/);
  await fs.access(path.join(snapshot.directory,'water.geojson'));
});

test('Canadian terrain cannot reuse legacy BC water proof in Alberta',async t=>{
  const root=await directory(t),c=await terrainFixture(root,'canada',{kind:'endpoints',water:true}),dir=path.join(root,c.id);
  const x=6378137*-115.57*Math.PI/180,y=6378137*Math.asinh(Math.tan(51.18*Math.PI/180));
  c.grid.transform=[x-1500,1000,0,y+1500,0,-1000];c.bounds=[-115.59,51.16,-115.55,51.20];
  c.endpoints={start:[-115.57,51.18],end:[-115.569,51.181]};c.water=emptyWater(c.bounds);
  const request={caseId:c.id,segments:[{endpoints:c.endpoints,waypoints:[]}]},snapshot={case:c,directory:dir};
  assert.equal(coverageRequest(request,snapshot).ready,false);
  c.water.featureCount=1;
  assert.equal(coverageRequest(request,snapshot).ready,false,'even nonempty old BC polygons cannot establish Alberta coverage');
  c.water.jurisdiction={provider:'ab',url:'https://geospatial.alberta.ca/titan/rest/services/boundary/goa_administrative_area/MapServer/0',complete:true,spatialRel:'esriSpatialRelWithin',queryBounds:c.bounds,count:1,objectIds:[1]};
  assert.equal(coverageRequest(request,snapshot).ready,true);
  for(const tileCoverage of [null,{complete:true,plan:{}}]) {
    c.water.tileCoverage=tileCoverage;assert.equal(coverageRequest(request,snapshot).ready,false,'invalid present tiles cannot fall back to valid jurisdiction');
  }
  delete c.water.tileCoverage;
  c.water.jurisdiction.url='https://wrong.example/';assert.equal(coverageRequest(request,snapshot).ready,false);
  c.water.jurisdiction.url='https://geospatial.alberta.ca/titan/rest/services/boundary/goa_administrative_area/MapServer/0';
  c.water.coverageBounds=[-115.60,51.15,-115.54,51.21];
  assert.equal(coverageRequest(request,snapshot).ready,false,'proof must cover the whole retained water asset');
  c.water.coverageBounds=c.bounds;
  c.water.jurisdiction.queryBounds=[-115.58,51.17,-115.56,51.19];
  assert.equal(coverageRequest(request,snapshot).ready,false,'whole terrain extent needs provincial proof');
  const {planTiles}=require('../scripts/canada-water-tiles'),sha='a'.repeat(64),plan=planTiles(c.bounds,1,sha,16);
  c.water.featureCount=0;c.water.tileCoverage={complete:true,plan,index:{bytes:100,sha256:sha},
    tiles:plan.tiles.map(t=>({id:t.id,complete:true,bytes:100,sha256:sha,featureCount:0,vertexCount:0,sourceExtents:{}}))};
  assert.equal(coverageRequest(request,snapshot).ready,true,'complete decoded-empty CBMT tiles establish shared coverage');
  c.water.tileCoverage.tiles=[];assert.equal(coverageRequest(request,snapshot).ready,false);
});

test('global Mapterhorn can explicitly lack mapped water without treating it as verified dry land',async t=>{
  const root=await directory(t),c=await terrainFixture(root,'global',{kind:'endpoints'});
  const x=6378137*10*Math.PI/180,y=6378137*Math.asinh(Math.tan(45*Math.PI/180));
  c.grid.transform=[x-1500,1000,0,y+1500,0,-1000];c.bounds=[9.98,44.98,10.03,45.02];
  c.endpoints={start:[10,45],end:[10.001,45.001]};c.source.id='mapterhorn';c.demSource='auto';
  c.waterCoverage={state:'unavailable',reason:'no-provider',coverageBounds:[...c.bounds]};
  const snapshot={case:c,directory:path.join(root,c.id)},request={caseId:c.id,segments:[{endpoints:c.endpoints,waypoints:[]}]};
  assert.equal(coverageRequest(request,snapshot).ready,true,'Auto retains its resolved Mapterhorn source');
  assert.equal(coverageRequest({...request,demSource:'mapterhorn'},snapshot).ready,false,'an explicit source change is recorded');
  delete c.waterCoverage.reason;assert.equal(coverageRequest(request,snapshot).ready,false);
  c.waterCoverage.reason='no-provider';c.source.id='regional';assert.equal(coverageRequest(request,snapshot).ready,false);
  c.source.id='mapterhorn';c.bounds=[151,-29,153,-27];c.waterCoverage.coverageBounds=[-180,-85,180,85];
  assert.equal(coverageRequest(request,snapshot).ready,false,'unavailable coverage cannot bypass supported regional water');
});

test('coverage deduplicates failed requests and retries only on explicit request',async t=>{
  const root=await directory(t),base=path.join(root,'base'),jobsDir=path.join(root,'jobs');await fs.mkdir(base);
  let c=await terrainFixture(base,'route'),snapshot={case:c,directory:path.join(base,c.id)},calls=0,finished=[];
  const runner=async({jobDir})=>{
    calls++;const request=JSON.parse(await fs.readFile(path.join(jobDir,'request.json'),'utf8'));
    assert.equal(request.mode,'coverage');assert.equal(request.targetCaseId,'route');
    if(calls===1){await fs.writeFile(path.join(jobDir,'progress.json'),JSON.stringify({message:'Upstream unavailable'}));return 1;}
    const output=path.join(jobDir,'output');
    const revised=await terrainFixture(output,'route',{water:true});
    await fs.writeFile(path.join(output,'case.json'),JSON.stringify(revised));return 0;
  };
  const jobs=createStudyJobs({studiesDir:jobsDir,basePack:base,statfs:ampleDisk,runner,getCaseSnapshot:id=>id==='route'?snapshot:null,
    initialCaseCount:50,onReady:(value,output,{replace}={})=>{assert.equal(replace,true);snapshot={case:value,directory:path.join(output,'route')};finished.push(value);}});
  t.after(()=>jobs.close());const request={caseId:'route',segments:[{start:0,end:1,waypoints:[]}]};
  const job=jobs.coverage(request);assert.equal(job.mode,'coverage');assert.equal(job.caseId,'route');assert.equal(jobs.coverage(request).id,job.id);
  await until(()=>jobs.get(job.id).state==='error');assert.equal(jobs.coverage(request).id,job.id);assert.equal(calls,1);
  jobs.retry(job.id);await until(()=>jobs.get(job.id).state==='ready');
  assert.equal(finished.length,1);assert.equal(finished[0].userStudy,undefined);assert.equal(finished[0].assetRevision,job.id);
  const ready=jobs.coverage(request);assert.equal(ready.state,'ready');assert.equal(ready.id,null);assert.equal(calls,2);
});

test('explicit area edits persist behind active coverage and rebase onto the completed terrain',async t=>{
  const root=await directory(t),base=path.join(root,'base'),jobsDir=path.join(root,'jobs');await fs.mkdir(base);
  const original=await terrainFixture(base,'route'),baseSnapshot={case:original,directory:path.join(base,'route')};
  let snapshot=baseSnapshot,release,calls=0;
  const chosen=[151.99,-28.02,152.08,-27.99],published=[];
  const options={studiesDir:jobsDir,basePack:base,statfs:ampleDisk,getCaseSnapshot:()=>snapshot,
    runner:async({jobDir})=>{
      calls++;
      if(calls===1)await new Promise(r=>release=r);
      const request=JSON.parse(await fs.readFile(path.join(jobDir,'request.json'),'utf8'));
      if(calls===2) {
        assert.deepEqual(request.requestedBounds,chosen);
        assert.deepEqual(request.bounds,published[0].bounds,'retain the region finished while this edit was queued');
        const input=JSON.parse(await fs.readFile(path.join(jobDir,'input-case.json'),'utf8'));
        assert.equal(input.case.assetRevision,published[0].assetRevision);
        assert.equal(input.directory,snapshot.directory);
      }
      const output=path.join(jobDir,'output'),c=await terrainFixture(output,'route',{spacing:5000,water:true});
      if(request.requestedBounds)c.requestedBounds=request.requestedBounds;
      await fs.writeFile(path.join(output,'case.json'),JSON.stringify(c));return 0;
    },onReady:(c,output)=>{snapshot={case:c,directory:path.join(output,c.id)};published.push(c);}};
  const clock=Date.now();t.mock.method(Date,'now',()=>clock);
  const jobs=createStudyJobs(options),body={caseId:'route',segments:[{start:0,end:2,waypoints:[]}]};
  const a=jobs.coverage(body);await until(()=>release);
  const b=jobs.coverage({...body,bounds:chosen});
  assert.notEqual(b.id,a.id);assert.equal(b.state,'queued');assert.equal(b.requestMatched,true);
  assert.equal(Date.parse(b.createdAt),Date.parse(a.createdAt)+1,'same-clock edits have an unambiguous persisted replay order');
  assert.equal(jobs.coverage({...body,bounds:chosen}).id,b.id);
  const persisted=JSON.parse(await fs.readFile(path.join(jobsDir,b.id,'request.json'),'utf8'));
  assert.deepEqual(persisted.requestedBounds,chosen,'chosen box is durable before the earlier job completes');
  release();await until(()=>jobs.get(b.id).state==='ready');
  assert.equal(calls,2);assert.deepEqual(snapshot.case.requestedBounds,chosen);
  assert.equal(jobs.coverage({...body,bounds:chosen}).id,null);
  jobs.close();snapshot=baseSnapshot;
  const restored=createStudyJobs(options);t.after(()=>restored.close());
  assert.equal(restored.get(b.id).state,'ready');assert.deepEqual(snapshot.case.requestedBounds,chosen);assert.equal(calls,2);
});

test('retry keeps a complete output for worker identity validation instead of deleting or republishing it directly',async t=>{
  const root=await directory(t);let calls=0,published=0,original;
  const runner=async({jobDir})=>{
    calls++;
    if(calls===1){await fakeOutput(jobDir);original=await fs.readFile(path.join(jobDir,'output','case.json'),'utf8');return 1;}
    assert.equal(await fs.readFile(path.join(jobDir,'output','case.json'),'utf8'),original);
    // The real worker verifies studyRequestSha256 and all file checksums here.
    return 0;
  };
  const options={studiesDir:root,basePack:root,statfs:ampleDisk,runner,onReady:()=>published++};
  const jobs=createStudyJobs(options),job=jobs.create(endpoint);
  await until(()=>jobs.get(job.id).state==='error');assert.equal(published,0);jobs.close();
  const restored=createStudyJobs(options);t.after(()=>restored.close());assert.equal(published,0);
  restored.retry(job.id);await until(()=>restored.get(job.id).state==='ready');assert.equal(calls,2);assert.equal(published,1);
});

test('new studies require water proof while legacy completed studies remain upgradeable',async t=>{
  const root=await directory(t);let published=0;
  const options={studiesDir:root,basePack:root,statfs:ampleDisk,onReady:()=>published++,runner:async({jobDir})=>{
    await fakeOutput(jobDir);const file=path.join(jobDir,'output','case.json'),c=JSON.parse(await fs.readFile(file,'utf8'));
    delete c.water.completeQuery;await fs.writeFile(file,JSON.stringify(c));return 0;
  }};
  const jobs=createStudyJobs(options),job=jobs.create(endpoint);await until(()=>jobs.get(job.id).state==='error');
  assert.match(jobs.get(job.id).message,/checked mapped water/);assert.equal(published,0);jobs.close();
  const file=path.join(root,job.id,'status.json'),status=JSON.parse(await fs.readFile(file,'utf8'));
  status.state='ready';delete status.waterRequired;await fs.writeFile(file,JSON.stringify(status));
  const legacy=createStudyJobs(options);assert.equal(legacy.get(job.id).state,'ready');assert.equal(published,1);legacy.close();
  status.waterRequired=true;await fs.writeFile(file,JSON.stringify(status));
  const current=createStudyJobs(options);t.after(()=>current.close());assert.equal(current.get(job.id).state,'error');assert.equal(published,1);
});

test('coverage publications preserve route identity, old revision URLs and replay order after restart',async t=>{
  const root=await directory(t),base=path.join(root,'base'),studies=path.join(root,'jobs'),vendor=path.join(root,'vendor');
  await fs.mkdir(base);await fs.mkdir(vendor);
  const c=await terrainFixture(base,'route'),pack={version:2,datasetId:'b'.repeat(64),cases:[c]};
  await fs.writeFile(path.join(base,'manifest.json'),JSON.stringify(pack));
  for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])await fs.writeFile(path.join(vendor,name),'fixture');
  let calls=0,releases=[];
  const runner=async({jobDir})=>{
    const call=++calls,request=JSON.parse(await fs.readFile(path.join(jobDir,'request.json'),'utf8'));
    await new Promise(r=>releases.push(r));
    const output=path.join(jobDir,'output'),revised=await terrainFixture(output,request.targetCaseId,{spacing:call===1?5000:25000,water:true});
    const file=path.join(output,request.targetCaseId,'hillshade.png'),bytes=Buffer.from(`shade revision ${call}`);
    await fs.writeFile(file,bytes);revised.files['hillshade.png']={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
    const dbFile=path.join(output,request.targetCaseId,'contours.mbtiles'),{DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(dbFile);
    db.prepare('INSERT INTO tiles VALUES (?,?,?,?)').run(12,1,4093,Buffer.from(`tile revision ${call}`));db.close();
    const dbBytes=await fs.readFile(dbFile);revised.files['contours.mbtiles']={bytes:dbBytes.length,sha256:createHash('sha256').update(dbBytes).digest('hex')};
    await fs.writeFile(path.join(output,'case.json'),JSON.stringify(revised));return 0;
  };
  const options={dataDir:base,vendorDir:vendor,studiesDir:studies,studyRunner:runner,studyStatfs:ampleDisk};
  let server=createReviewServer(options);
  const listen=()=>new Promise(r=>server.listen(0,'127.0.0.1',r));await listen();
  t.after(()=>new Promise(r=>server.close(r)));
  const request=(url,body)=>new Promise((resolve,reject)=>{
    const origin=`http://127.0.0.1:${server.address().port}`;
    const req=http.request(origin+url,{method:body?'POST':'GET',headers:body?{Origin:origin,'Content-Type':'application/json'}:{}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,text,json:()=>JSON.parse(text)}));});req.on('error',reject);req.end(body?JSON.stringify(body):'');
  });
  const first={caseId:'route',segments:[{start:0,end:2,waypoints:[]}]};
  const a=(await request('/api/studies/coverage',first)).json();assert.equal(a.requestMatched,true);
  await until(()=>releases.length===1);
  const second={caseId:'route',segments:[{start:0,end:2,waypoints:[[152.4,-28]]}]};
  const waiting=(await request('/api/studies/coverage',second)).json();
  assert.equal(waiting.id,a.id);assert.equal(waiting.requestMatched,false);assert.notEqual(waiting.requestedFingerprint,waiting.requestFingerprint);
  releases[0]();await until(async()=>(await request(`/api/studies/${a.id}`)).json().state==='ready');
  const afterFirst=(await request('/data/manifest.json')).json();assert.equal(afterFirst.cases.length,1);assert.equal(afterFirst.cases[0].userStudy,undefined);
  assert.equal(afterFirst.cases[0].recorded.sourceSha256,c.recorded.sourceSha256);assert.equal(afterFirst.cases[0].assetRevision,a.id);
  assert.equal((await request('/data/route/hillshade.png')).text,'shade revision 1');
  assert.equal((await request(`/data/route/revisions/base-${pack.datasetId}/hillshade.png`)).text,'fixture');
  assert.equal((await request(`/data/route/revisions/${a.id}/contours/12/1/2.pbf`)).text,'tile revision 1');
  const b=(await request('/api/studies/coverage',second)).json();assert.notEqual(a.id,b.id);assert.equal(b.requestMatched,true);
  await until(()=>releases.length===2);releases[1]();await until(async()=>(await request(`/api/studies/${b.id}`)).json().state==='ready');
  assert.equal((await request('/data/route/hillshade.png')).text,'shade revision 2');
  assert.equal((await request(`/data/route/revisions/${a.id}/hillshade.png`)).text,'shade revision 1');
  assert.equal((await request('/data/route/contours/12/1/2.pbf')).text,'tile revision 2');
  assert.equal((await request(`/data/route/revisions/${a.id}/contours/12/1/2.pbf`)).text,'tile revision 1');
  assert.equal((await request('/api/studies/coverage',second)).json().state,'ready');assert.equal(calls,2);
  await new Promise(r=>server.close(r));server=createReviewServer(options);await listen();
  const afterRestart=(await request('/data/manifest.json')).json();assert.equal(afterRestart.cases[0].assetRevision,b.id);assert.equal(afterRestart.cases.length,1);
  assert.equal((await request(`/data/route/revisions/${a.id}/contours/12/1/2.pbf`)).text,'tile revision 1');
  assert.equal((await request('/data/route/contours/12/1/2.pbf')).text,'tile revision 2');assert.equal(calls,2);
  const removal=await request('/api/studies/delete',{caseId:'route'});assert.equal(removal.status,202);assert.equal(removal.json().permanent,true);
  const removed=(await request('/data/manifest.json')).json();assert.deepEqual(removed.cases,[]);assert.deepEqual(removed.deletedCaseIds,['route']);assert.equal(removed.deletedStudies,undefined);
  for(const url of ['/data/route/hillshade.png','/data/route/contours/12/1/2.pbf',`/data/route/revisions/${a.id}/hillshade.png`,
    `/data/route/revisions/${a.id}/contours/12/1/2.pbf`,`/data/route/revisions/base-${pack.datasetId}/elevation.f32`])assert.equal((await request(url)).status,404);
  await until(()=>!fss.existsSync(path.join(studies,a.id))&&!fss.existsSync(path.join(studies,b.id)));
  assert.equal(await fs.readFile(path.join(base,'route','hillshade.png'),'utf8'),'fixture','immutable pack files remain intact');
  assert.equal((await request('/api/studies/restore',{caseId:'route'})).status,410);
  await new Promise(r=>server.close(r));server=createReviewServer(options);await listen();
  assert.deepEqual((await request('/data/manifest.json')).json().cases,[]);assert.equal((await request('/healthz')).json().cases,0);
  assert.equal((await request(`/api/studies/${b.id}`)).status,404);assert.equal(calls,2,'deletion cannot replay owned revisions or restart preparation');
});

test('deleting a routing-ready study returns pending until background display settles and never republishes it',async t=>{
  const root=await directory(t),base=path.join(root,'base'),studies=path.join(root,'jobs'),vendor=path.join(root,'vendor');
  await fs.mkdir(base);await fs.mkdir(vendor);
  await fs.writeFile(path.join(base,'manifest.json'),JSON.stringify({version:2,datasetId:'f'.repeat(64),cases:[]}));
  for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])await fs.writeFile(path.join(vendor,name),'fixture');
  let release,aborted=false;
  const server=createReviewServer({dataDir:base,vendorDir:vendor,studiesDir:studies,studyStatfs:ampleDisk,studyRunner:async({jobDir,signal})=>{
    signal.addEventListener('abort',()=>{aborted=true;});
    const request=JSON.parse(await fs.readFile(path.join(jobDir,'request.json'),'utf8')),output=path.join(jobDir,'output');
    const c=await terrainFixture(output,request.id,{kind:'endpoints',water:true});
    c.display={contours:{state:'building'},hillshade:{state:'building'}};
    c.studyInputFiles={request:createHash('sha256').update(await fs.readFile(path.join(jobDir,'request.json'))).digest('hex')};
    await fs.writeFile(path.join(output,'case.json'),JSON.stringify(c));
    await fs.writeFile(path.join(jobDir,'progress.json'),JSON.stringify({phase:'display',display:c.display}));
    await new Promise(resolve=>release=resolve);
    c.display={contours:{state:'ready'},hillshade:{state:'ready'}};
    await fs.writeFile(path.join(output,'case.json'),JSON.stringify(c));return 0;
  }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const request=(url,body)=>fetch(origin+url,body?{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const created=await(await request('/api/studies',endpoint)).json();
  await until(async()=>(await(await request('/data/manifest.json')).json()).cases.length===1);
  const response=await request('/api/studies/delete',{caseId:created.id});assert.equal(response.status,202);assert.equal((await response.json()).pending,true);
  assert.equal(aborted,true);assert.ok(fss.existsSync(path.join(studies,created.id)));
  assert.deepEqual((await(await request('/data/manifest.json')).json()).cases,[]);
  assert.equal((await request(`/data/${created.id}/elevation.f32`)).status,404);assert.equal((await request(`/api/studies/${created.id}`)).status,404);
  release();await until(()=>!fss.existsSync(path.join(studies,created.id)));
  assert.deepEqual((await(await request('/data/manifest.json')).json()).cases,[]);
  assert.deepEqual((await(await request('/api/studies')).json()).deletionCleanup,{pending:0,failed:0});
  assert.equal((await request('/api/studies/delete',{caseId:created.id})).status,200);
});

test('failed guest preparation is visible only to the creating tab and admins',async t=>{
  const root=await directory(t),base=path.join(root,'base'),studiesDir=path.join(root,'jobs'),vendorDir=path.join(root,'vendor');
  await fs.mkdir(base);await fs.mkdir(vendorDir);
  for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])await fs.writeFile(path.join(vendorDir,name),'fixture');
  await fs.writeFile(path.join(base,'manifest.json'),JSON.stringify({version:2,datasetId:'e'.repeat(64),cases:[]}));
  const server=createReviewServer({dataDir:base,vendorDir,studiesDir,studyStatfs:ampleDisk,embedded:true,
    studyIdentity:req=>req.headers['x-fixture-user']?{username:req.headers['x-fixture-user'],admin:req.headers['x-fixture-user']==='admin'}:null,
    studyRunner:async()=>1,
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const request=(url,user,body,token)=>fetch(origin+url,{...(body?{method:'POST',body:JSON.stringify(body)}:{}),
    headers:{Origin:origin,'Content-Type':'application/json',...(user?{'x-fixture-user':user}:{}),...(token?{'x-qtopo-preparation':token}:{})}});
  const publicJob=await (await request('/api/studies',null,{...endpoint,title:'Public draft'})).json();
  const privateJob=await (await request('/api/studies','owner',{...endpoint,title:'Private draft'})).json();
  const list=async user=>(await (await request('/api/studies',user)).json()).jobs;
  await until(async()=>(await list('admin')).filter(j=>j.state==='error').length===2);
  assert.deepEqual(await list(null),[]);
  assert.deepEqual((await list('owner')).map(j=>j.id),[privateJob.id]);
  assert.deepEqual(await list('other'),[]);
  assert.equal((await request('/api/studies/'+publicJob.id,'owner')).status,404);
  assert.equal((await request('/api/studies/'+publicJob.id+'/draft',null)).status,404);
  assert.equal((await request('/api/studies/'+publicJob.id+'/retry','owner',{})).status,404);
  const guestStatus=await (await request('/api/studies/'+publicJob.id,null,null,publicJob.preparationToken)).json();
  assert.equal(guestStatus.state,'error');
  assert.equal(guestStatus.preparationToken,undefined);
  assert.equal(guestStatus.guestProof,undefined);
  assert.equal((await request('/api/studies/'+publicJob.id+'/draft',null,null,publicJob.preparationToken)).status,200);
  assert.equal((await request('/api/studies/'+privateJob.id,'other',null,publicJob.preparationToken)).status,404);
  assert.equal((await request('/api/studies/'+publicJob.id+'/draft','admin')).status,200);
  assert.equal((await request('/api/studies/'+privateJob.id,'owner')).status,200);
});

test('cancel stops queued and running workers without deleting their route drafts',async t=>{
  const root=await directory(t);let count=0,aborted=false;
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,runner:async({signal})=>{
    count++;
    return new Promise(resolve=>signal.addEventListener('abort',()=>{aborted=true;resolve(1);},{once:true}));
  }});t.after(()=>jobs.close());
  const first=jobs.create(endpoint),second=jobs.create(endpoint);
  await until(()=>jobs.get(first.id).state==='running');
  assert.equal(jobs.cancel(second.id).state,'cancelled');
  assert.equal(jobs.cancel(first.id).state,'cancelled');
  assert.equal(aborted,true);
  await tick();
  assert.equal(count,1);
  assert.equal(jobs.get(first.id).state,'cancelled');
  assert.deepEqual(jobs.draft(first.id).endpoints,endpoint.endpoints);
  assert.equal(jobs.mayManageGuest(first.id,first.preparationToken),true);
  assert.equal(jobs.mayManageGuest(first.id,second.preparationToken),false);
});

test('numeric routing publishes before display finishes and display refresh does not rehash the DEM',async t=>{
  const root=await directory(t),base=path.join(root,'base'),studies=path.join(root,'jobs'),vendor=path.join(root,'vendor');
  await fs.mkdir(base);await fs.mkdir(vendor);
  await fs.writeFile(path.join(base,'manifest.json'),JSON.stringify({version:2,datasetId:'d'.repeat(64),cases:[]}));
  for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])await fs.writeFile(path.join(vendor,name),'fixture');
  let release;const hashed=[];
  const runner=async({jobDir})=>{
    const request=JSON.parse(await fs.readFile(path.join(jobDir,'request.json'),'utf8')),output=path.join(jobDir,'output');
    const c=await terrainFixture(output,request.id,{kind:'endpoints',water:true}),proofs={...c.files};
    delete c.files['hillshade.png'];delete c.files['contours.mbtiles'];
    c.display={contours:{state:'building',workers:6},hillshade:{state:'building',workers:2}};
    c.studyInputFiles={request:createHash('sha256').update(await fs.readFile(path.join(jobDir,'request.json'))).digest('hex')};
    await fs.writeFile(path.join(output,'case.json'),JSON.stringify(c));
    await fs.writeFile(path.join(jobDir,'progress.json'),JSON.stringify({phase:'display',display:{...c.display,workerLimit:8,
      contours:{...c.display.contours,message:`Tracing ${jobDir}/output/private-dem.tif`,internalPath:jobDir}}}));
    await new Promise(r=>release=r);
    c.files=proofs;c.display={contours:{state:'ready'},hillshade:{state:'ready'}};
    await fs.writeFile(path.join(output,'case.json'),JSON.stringify(c));return 0;
  };
  const server=createReviewServer({dataDir:base,vendorDir:vendor,studiesDir:studies,studyStatfs:ampleDisk,studyRunner:runner,
    hashAsset:file=>{hashed.push(file);return createHash('sha256').update(fss.readFileSync(file)).digest('hex');}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const created=await (await fetch(origin+'/api/studies',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(endpoint)})).json();
  await until(async()=>{const manifest=await(await fetch(origin+'/data/manifest.json')).json();return manifest.cases.length===1;});
  const early=await(await fetch(origin+'/data/manifest.json')).json();assert.equal(early.cases[0].display.contours.state,'building');
  const running=await(await fetch(origin+`/api/studies/${created.id}`)).json();assert.equal(running.routingReady,true);assert.equal(running.state,'running');
  assert.equal(running.display.workerLimit,8);assert.equal(running.display.contours.workers,6);
  assert.ok(!JSON.stringify(running).includes(studies),'display status must not disclose private paths');
  assert.equal(running.display.contours.internalPath,undefined);
  assert.equal((await fetch(origin+`/data/${created.id}/hillshade.png`)).status,404);
  release();await until(async()=>(await(await fetch(origin+`/api/studies/${created.id}`)).json()).state==='ready');
  const ready=await(await fetch(origin+'/data/manifest.json')).json();assert.equal(ready.cases[0].assetRevision,early.cases[0].assetRevision);
  assert.notEqual(ready.cases[0].displayRevision,early.cases[0].displayRevision);
  assert.equal(hashed.filter(file=>file.endsWith('/elevation.f32')).length,1);
  assert.equal((await fetch(origin+`/data/${created.id}/hillshade.png`)).status,200);
});

test('older display retries cannot replace newer area metadata or expanded terrain, including after restart',async t=>{
  for(const mode of ['created','coverage'])await t.test(mode,async t=>{
    const root=await directory(t),base=path.join(root,'base'),studies=path.join(root,'jobs'),vendor=path.join(root,'vendor');
    await fs.mkdir(base);await fs.mkdir(vendor);
    const initial=mode==='coverage'?await terrainFixture(base,'route',{kind:'endpoints',water:true}):null;
    await fs.writeFile(path.join(base,'manifest.json'),JSON.stringify({version:2,datasetId:'e'.repeat(64),cases:initial?[initial]:[]}));
    for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])await fs.writeFile(path.join(vendor,name),'fixture');
    let calls=0;
    const runner=async({jobDir})=>{
      const requestBytes=await fs.readFile(path.join(jobDir,'request.json')),request=JSON.parse(requestBytes),output=path.join(jobDir,'output');
      const call=++calls,id=request.targetCaseId||request.id;
      const c=call===3?JSON.parse(await fs.readFile(path.join(output,'case.json'),'utf8'))
        :await terrainFixture(output,id,{kind:'endpoints',water:true,spacing:call===2&&mode==='created'?5000:1000});
      if(call<3)c.requestedBounds=request.requestedBounds||request.bounds;
      c.studyInputFiles={request:createHash('sha256').update(requestBytes).digest('hex')};
      c.display={contours:{state:'ready'},hillshade:{state:call===1?'error':'ready'}};
      if(call===1)delete c.files['hillshade.png'];
      else {
        const bytes=Buffer.from(call===2?'current shade':'finished old shade');
        await fs.writeFile(path.join(output,id,'hillshade.png'),bytes);
        c.files['hillshade.png']={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
      }
      await fs.writeFile(path.join(output,'case.json'),JSON.stringify(c));
      await fs.writeFile(path.join(jobDir,'progress.json'),JSON.stringify({phase:'ready',display:c.display}));return 0;
    };
    const options={dataDir:base,vendorDir:vendor,studiesDir:studies,studyRunner:runner,studyStatfs:ampleDisk};
    let server=createReviewServer(options),origin;
    const listen=async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));origin=`http://127.0.0.1:${server.address().port}`;};
    await listen();t.after(()=>new Promise(r=>server.close(r)));
    const request=async(url,body)=>fetch(origin+url,body?{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    const segments=[{endpoints:endpoint.endpoints,waypoints:[]}],oldBox=[151.99,-28.01,152.01,-27.99];
    const first=await(await request(mode==='created'?'/api/studies':'/api/studies/coverage',mode==='created'
      ?{...endpoint,bounds:oldBox}:{caseId:'route',segments,bounds:oldBox})).json();
    const id=mode==='created'?first.id:'route';
    await until(async()=>(await(await request(`/api/studies/${first.id}`)).json()).state==='ready');
    const newBox=mode==='created'?[151.96,-28.03,152.06,-27.97]:[151.991,-28.009,152.009,-27.991];
    const newer=await(await request('/api/studies/coverage',{caseId:id,segments,bounds:newBox})).json();
    await until(async()=>(await(await request(`/api/studies/${newer.id}`)).json()).state==='ready');
    const current=(await(await request('/data/manifest.json')).json()).cases[0];
    assert.equal(current.assetRevision,newer.id);assert.deepEqual(current.requestedBounds,newBox);
    assert.equal((await request(`/api/studies/${first.id}/retry`,{})).status,202);
    await until(async()=>(await(await request(`/api/studies/${first.id}`)).json()).state==='ready'&&calls===3);
    assert.deepEqual((await(await request('/data/manifest.json')).json()).cases[0],current);
    assert.equal(await(await request(`/data/${id}/hillshade.png`)).text(),'current shade');
    assert.equal((await request(`/data/${id}/contours/12/1/2.pbf`)).status,204);
    const oldOutput=JSON.parse(await fs.readFile(path.join(studies,first.id,'output','case.json'),'utf8'));
    assert.equal(oldOutput.display.hillshade.state,'ready','superseded work remains completed on disk');
    await new Promise(r=>server.close(r));server=createReviewServer(options);await listen();
    assert.deepEqual((await(await request('/data/manifest.json')).json()).cases[0],current);
    assert.equal(await(await request(`/data/${id}/hillshade.png`)).text(),'current shade');
    assert.equal(calls,3);
  });
});

test('local API persists and publishes studies without exposing originals or allowing foreign writes',async t=>{
  const root=await directory(t),base=path.join(root,'base'),studies=path.join(root,'studies'),vendor=path.join(root,'vendor');
  await fs.mkdir(base);await fs.mkdir(vendor);
  const c=await writeCase(base,'existing');
  const pack={version:2,datasetId:'a'.repeat(64),cases:[c]};
  await fs.writeFile(path.join(base,'manifest.json'),JSON.stringify(pack));
  for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])await fs.writeFile(path.join(vendor,name),'fixture');
  let release,runCount=0;
  const runner=async({jobDir})=>{
    runCount++;await new Promise(r=>release=r);
    const request=JSON.parse(await fs.readFile(path.join(jobDir,'request.json'),'utf8')),output=path.join(jobDir,'output');
    const c=await writeCase(output,request.id,request.kind),waterBytes=Buffer.from(JSON.stringify({type:'FeatureCollection',features:[]}));
    c.water=emptyWater(c.bounds);c.files['water.geojson']={bytes:waterBytes.length,sha256:createHash('sha256').update(waterBytes).digest('hex')};
    await fs.writeFile(path.join(output,request.id,'water.geojson'),waterBytes);
    await fs.writeFile(path.join(output,'case.json'),JSON.stringify(c));return 0;
  };
  const options={dataDir:base,vendorDir:vendor,studiesDir:studies,studyRunner:runner,studyStatfs:ampleDisk,fetcherDir:'/configured/shared/fetcher'};
  let server=createReviewServer(options);
  const listen=()=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));await listen();
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const request=(route,{method='GET',body,headers={}}={})=>new Promise((resolve,reject)=>{
    const bytes=body===undefined?'':JSON.stringify(body),origin=`http://127.0.0.1:${server.address().port}`;
    const req=http.request(origin+route,{method,headers:{...(method==='POST'?{'Content-Type':'application/json',Origin:origin}:{}),...headers}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,text,json:()=>JSON.parse(text)}));});req.on('error',reject);req.end(bytes);
  });
  const config=(await request('/api/studies')).json();assert.equal(config.enabled,true);assert.deepEqual(config.supportedFetchProviders,['qld','nsw','canada-mrdem-30','mapterhorn']);
  for(const name of ['pending-route.mjs','processed-heatmap.mjs','processed-heatmap-worker.mjs','processed-heatmap-display.mjs','heatmap-following.mjs'])assert.equal((await request('/'+name)).status,200,`${name} is served to the browser`);
  assert.equal((await request('/api/studies/cleanup',{method:'POST',body:{}})).status,200);
  assert.equal((await request('/api/studies/cleanup',{method:'POST',body:{caseId:'existing'}})).status,400);
  assert.equal((await request('/api/studies/cleanup',{method:'POST',body:{},headers:{Origin:'https://elsewhere.test'}})).status,403);
  assert.equal((await request('/api/studies',{method:'POST',body:endpoint,headers:{Origin:'https://elsewhere.test'}})).status,403);
  assert.equal((await request('/api/studies',{method:'POST',body:endpoint,headers:{Origin:''}})).status,403);
  assert.equal((await request('/api/studies',{method:'POST',body:endpoint,headers:{'Content-Type':'text/plain'}})).status,415);
  assert.equal((await request('/api/studies',{method:'POST',body:{...endpoint,gpx:'<gpx/>'}})).status,400);
  const created=await request('/api/studies',{method:'POST',body:{title:'GPX study',gpx:'<gpx>private</gpx>'}});assert.equal(created.status,202);
  const job=created.json();assert.match(job.id,/^study-/);assert.equal(job.state,'queued');
  await until(()=>release);assert.equal((await request('/data/manifest.json')).json().cases.length,1);
  assert.equal((await request(`/api/studies/${job.id}`)).json().state,'running');
  assert.equal((await request(`/data/${job.id}/original.gpx`)).status,404);
  release();await until(async()=>((await request(`/api/studies/${job.id}`)).json().state==='ready'));
  const manifest=(await request('/data/manifest.json')).json();assert.equal(manifest.datasetId,pack.datasetId);assert.equal(manifest.cases.length,2);assert.equal(manifest.cases[1].userStudy,true);
  assert.equal((await request(`/data/${job.id}/elevation.f32`)).status,200);
  assert.equal((await request(`/data/${job.id}/contours.mbtiles`)).status,404);
  assert.equal((await request(`/api/studies/${job.id}/retry`,{method:'POST',body:{}})).status,409);
  assert.equal((await request('/healthz')).json().cases,2);
  await new Promise(resolve=>server.close(resolve));server=createReviewServer(options);await listen();
  assert.equal((await request('/data/manifest.json')).json().cases.length,2);assert.equal(runCount,1);
  await fs.writeFile(path.join(studies,job.id,'output',job.id,'elevation.f32'),'corruption');
  await new Promise(resolve=>server.close(resolve));server=createReviewServer(options);await listen();
  assert.equal((await request('/data/manifest.json')).json().cases.length,1);
  assert.equal((await request(`/api/studies/${job.id}`)).json().state,'error');
  assert.equal((await request(`/data/${job.id}/hillshade.png`)).status,404,'failed publication must not leave partially registered files');
});

test('a whole saved study is a durable, private, independently editable copy of a prepared shared study',async t=>{
  const root=await directory(t),base=path.join(root,'base'),studiesDir=path.join(root,'jobs'),vendorDir=path.join(root,'vendor'),accountDir=path.join(root,'account-data');
  await fs.mkdir(base);await fs.mkdir(vendorDir);
  const c=await terrainFixture(base,'demo',{kind:'endpoints',water:true});
  const datasetId='f'.repeat(64);
  await fs.writeFile(path.join(base,'manifest.json'),JSON.stringify({version:2,datasetId,cases:[c]}));
  for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])await fs.writeFile(path.join(vendorDir,name),'fixture');
  const {createAccounts}=require('../lib/accounts'),{createAccountHttp}=require('../lib/account-http');
  const {createReviewHandler}=require('../scripts/route-review-server');
  const express=require('express'),seed=createAccounts(accountDir);
  const alice=await seed.accept(seed.invite('alice'),'local test password only'),bob=await seed.accept(seed.invite('bob'),'local test password only');
  seed.close();
  const app=express(),server=await new Promise(resolve=>{const l=app.listen(0,'127.0.0.1',()=>resolve(l));});
  const origin='http://127.0.0.1:'+server.address().port;
  const api=createAccountHttp({dataDir:accountDir,publicUrl:origin},{studies:()=>review});
  const opts={dataDir:base,studiesDir,vendorDir,minFreeBytes:0,statfs:ampleDisk,embedded:true,studyFolders:api.studyFolders,studyIdentity:req=>{
    const identity=api.studyIdentity(req);
    return req.headers['x-fixture-admin']==='yes'?{...identity,admin:true}:identity;
  }};
  let review=createReviewHandler(opts);
  app.use('/api/account',api.router);app.use('/routing',(req,res)=>review.handle(req,res));
  t.after(async()=>{review.close();api.close();server.closeAllConnections();await new Promise(r=>server.close(r));});
  const get=(url,user,admin=false)=>fetch(origin+url,{headers:user?{Cookie:'qtopo_local_session='+user.token,...(admin?{'x-fixture-admin':'yes'}:{})}:{}});
  const post=(url,user,value)=>fetch(origin+url,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:'qtopo_local_session='+user.token},body:JSON.stringify(value)});
  const {emptyReview}=await import('../tools/route-review/core.mjs');
  const original=emptyReview({version:2,datasetId,cases:[c]}),entry=original.cases.demo;
  entry.recordedNotes='private notes';
  entry.segments[0].name='Private alternative';
  entry.segments[0].waypoints.push({id:'stop',name:'Waypoint 1',point:c.endpoints.start});
  const profilePath='/api/account/routing-profiles';
  const profile={id:'test',name:'Alice only',settings:original.routing};
  assert.deepEqual(await (await get(profilePath,alice)).json(),{profiles:[],revision:0});
  assert.equal((await post(profilePath,alice,{profiles:[profile],revision:0})).status,200);
  assert.equal((await post(profilePath,alice,{profiles:[],revision:0})).status,409);
  assert.deepEqual(await (await get(profilePath,bob)).json(),{profiles:[],revision:0});
  assert.equal((await get(profilePath)).status,401);
  assert.equal((await (await get(profilePath,alice)).json()).profiles[0].name,profile.name);
  const input={caseId:'demo',name:'My editable study',snapshot:{entry,routing:{...original.routing,latticeSpacingMetres:8},view:{selected:'section:endpoint-route'}}};
  const saved=await post('/api/account/studies/save',alice,input);
  assert.equal(saved.status,200);
  const {item}=await saved.json();assert.notEqual(item.caseId,'demo');
  const manifest=async user=>(await(await get('/routing/data/manifest.json',user)).json()).cases.map(x=>x.id);
  assert.deepEqual(await manifest(),['demo']);assert.deepEqual(await manifest(bob),['demo']);
  assert.deepEqual(await manifest(alice),['demo',item.caseId]);
  const picker=async(user,admin)=>(await(await get('/routing/data/manifest.json',user,admin)).json()).studyPicker;
  assert.deepEqual(await picker(),{demoCaseIds:['demo'],ownCaseIds:[],releasedStudies:[]});
  assert.deepEqual(await picker(bob),await picker());
  assert.deepEqual(await picker(bob,true),await picker(),'administrator-readable studies do not appear under My studies or Demo routes');
  assert.deepEqual(await picker(alice),{demoCaseIds:['demo'],ownCaseIds:[item.caseId],releasedStudies:[],projectGroups:[{name:'Default',caseIds:[item.caseId]}]});
  const {project}=await post('/api/account/projects/create',alice,{name:'Glaciers'}).then(r=>r.json());
  assert.equal((await post('/api/account/projects/move',alice,{kind:'study',id:item.id,projectId:project.id})).status,200);
  assert.deepEqual((await picker(alice)).projectGroups,[{name:'Glaciers',caseIds:[item.caseId]}]);
  assert.equal((await picker(bob,true)).projectGroups,undefined);
  const asset='/routing/data/'+item.caseId+'/elevation.f32';
  assert.equal((await get(asset,alice)).status,200);assert.equal((await get(asset,bob)).status,404);
  assert.equal((await get('/routing/api/studies/'+item.caseId,bob)).status,404);
  assert.equal((await post('/routing/api/studies/delete',bob,{caseId:item.caseId})).status,404);
  const endpoint='/api/account/studies/'+item.id;
  assert.equal((await get(endpoint)).status,401);assert.equal((await get(endpoint,bob)).status,404);
  assert.deepEqual((await(await get('/api/account/studies',bob)).json()).items,[]);
  const view=(await(await get(endpoint,alice)).json()).item;
  assert.equal(view.snapshot.entry.recordedNotes,'private notes');
  assert.equal(view.snapshot.entry.segments[0].waypoints.length,1);
  assert.equal(view.snapshot.routing.latticeSpacingMetres,8);
  const update={...input,name:'Renamed traverse',id:item.id,caseId:item.caseId,expectedUpdated:item.updated,snapshot:{...input.snapshot,entry:{...entry,recordedNotes:'edited from another browser'}}};
  assert.equal((await post('/api/account/studies/save',alice,update)).status,200);
  assert.equal((await post('/api/account/studies/save',alice,update)).status,409);
  review.close();review=createReviewHandler(opts);
  assert.deepEqual(await manifest(bob),['demo']);
  assert.deepEqual(await manifest(alice),['demo',item.caseId]);
  const renamed=(await(await get(endpoint,alice)).json()).item;
  assert.equal(renamed.name,'Renamed traverse');
  assert.equal(renamed.caseId,item.caseId);
  assert.equal(renamed.snapshot.entry.recordedNotes,'edited from another browser');
  assert.deepEqual((await picker(alice)).projectGroups,[{name:'Glaciers',caseIds:[item.caseId]}]);
  const release=await post('/api/account/study-storage/release',alice,{caseId:item.caseId,confirm:true});
  assert.equal(release.status,200);
  const released=(await(await get('/routing/data/manifest.json',alice)).json());
  assert.deepEqual(released.cases.map(c=>c.id),['demo']);
  assert.deepEqual(released.deletedCaseIds,[]);
  assert.deepEqual(released.unavailableCaseIds,[item.caseId]);
  assert.deepEqual(released.studyPicker,{demoCaseIds:['demo'],ownCaseIds:[],releasedStudies:[{id:item.caseId,title:c.title}],projectGroups:[{name:'Glaciers',caseIds:[item.caseId]}]});
  assert.deepEqual(await picker(bob,true),await picker(),'released private studies are not grouped for other accounts either');
});

test('releasing a private study removes cached sources but preserves its original data and study ID across restart',async t=>{
  const root=await directory(t);
  const gpx='<gpx><trk><trkseg><trkpt lon="152" lat="-28"/><trkpt lon="152.001" lat="-28.001"/></trkseg></trk></gpx>';
  const source=path.join(root,'pool-source'),cached=[];
  await fs.writeFile(source,'source bytes');
  let publications=0,releases=0;
  const opts={studiesDir:root,basePack:root,statfs:ampleDisk,
    onReady(){publications++;},onRelease(){releases++;},
    setStudySources(id,files){cached.push({id,files});return true;},
    runner:async({jobDir})=>{
      await fakeOutput(jobDir);
      await fs.mkdir(path.join(jobDir,'terrain'));
      await fs.link(source,path.join(jobDir,'terrain','dem'));
      return 0;
    }};
  let jobs=createStudyJobs(opts);
  t.after(()=>jobs.close());
  const {id}=jobs.create({title:'Archived route',gpx},'member');
  const originalUsage={usedBytes:Buffer.byteLength(gpx),studies:[{id,bytes:Buffer.byteLength(gpx)}]};
  await until(()=>jobs.get(id).state==='ready');
  assert.equal(cached.at(-1).files[0].bytes,12);
  assert.equal(publications,1);
  assert.throws(()=>jobs.releaseCache(id,'someone-else'),/not found/);
  assert.equal(jobs.releaseCache(id,'member').state,'released');
  assert.deepEqual(jobs.rawStudyUsage('member'),originalUsage,'retained original still counts after release');
  assert.equal(releases,1);
  assert.equal(jobs.isLiveCacheStudy(id),false);
  assert.equal(await fs.readFile(path.join(root,id,'original.gpx'),'utf8'),gpx);
  assert.equal((await fs.stat(source)).nlink,1);
  await assert.rejects(fs.access(path.join(root,id,'output')),{code:'ENOENT'});
  await jobs.close();jobs=createStudyJobs(opts);
  assert.equal(jobs.get(id).state,'released');
  assert.deepEqual(jobs.rawStudyUsage('member'),originalUsage,'released original remains metered after restart');
  assert.equal(publications,1,'startup must not recompute released studies');
  jobs.rebuildCache(id,'member');
  await until(()=>jobs.get(id).state==='ready');
  assert.equal(publications,2);
  assert.equal(jobs.ownerOf(id),'member');
});

test('raw source hardlinks from a rejected study do not stay outside shared cache limits',async t=>{
  const root=await directory(t),source=path.join(root,'source');
  await fs.writeFile(source,'too large');
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,onReady:()=>assert.fail('must not publish'),setStudySources:(_id,files)=>files.length===0,
    runner:async({jobDir})=>{await fakeOutput(jobDir);await fs.mkdir(path.join(jobDir,'terrain'));await fs.link(source,path.join(jobDir,'terrain','dem'));return 0;}});
  t.after(()=>jobs.close());
  const {id}=jobs.create(endpoint,'member');
  await until(()=>jobs.get(id).state==='error');
  assert.match(jobs.get(id).message,/cache allowance reached/);
  assert.equal((await fs.stat(source)).nlink,1);
  await fs.access(path.join(root,id,'request.json'));
  await assert.rejects(fs.access(path.join(root,id,'output')),{code:'ENOENT'});
});

test('portable study creates an independent private study on another pack and survives restart',async t=>{
  const root=await directory(t),base=path.join(root,'base'),studiesDir=path.join(root,'studies'),vendorDir=path.join(root,'vendor');
  await fs.mkdir(base);await fs.mkdir(vendorDir);
  const source=await terrainFixture(base,'original',{kind:'endpoints',water:true});
  const datasetId='3'.repeat(64);
  await fs.writeFile(path.join(base,'manifest.json'),JSON.stringify({version:2,datasetId,cases:[]}));
  for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])await fs.writeFile(path.join(vendorDir,name),'fixture');
  const chosen='a1f0797e-8762-4794-bb25-420834eacbc9',other='13ef625c-acd2-4bf3-bed3-32a25049f1cb';
  const options={dataDir:base,vendorDir,studiesDir,embedded:true,requireStudyAccount:true,studyStatfs:ampleDisk,
    studyFolders:user=>user==='alice'?{folders:[{id:chosen,name:'Destination'}],defaultId:chosen,studies:[]}:
      {folders:[{id:other,name:'Private project'}],defaultId:other,studies:[]},
    studyIdentity:req=>req.headers['x-test-user']?{username:req.headers['x-test-user']}:null,
    studyRunner:async({jobDir})=>{
      const request=JSON.parse(await fs.readFile(path.join(jobDir,'request.json'),'utf8')),output=path.join(jobDir,'output');
      assert.equal(request.portableReview,undefined,'reviews do not alter the terrain worker recipe');
      const c=await terrainFixture(output,request.id,{kind:'endpoints',water:true});
      await fs.writeFile(path.join(output,'case.json'),JSON.stringify(c));return 0;
    }};
  let server,origin;
  const listen=async()=>{
    server=createReviewServer(options);await new Promise(r=>server.listen(0,'127.0.0.1',r));
    origin='http://127.0.0.1:'+server.address().port;
  };
  const close=()=>new Promise(r=>server.close(r));
  await listen();t.after(close);
  const request=(url,user,body)=>fetch(origin+url,{method:body?'POST':'GET',headers:{...(user?{'x-test-user':user}:{}),...(body?{Origin:origin,'Content-Type':'application/json'}:{})},body:body&&JSON.stringify(body)});
  const {emptyReview}=await import('../tools/route-review/core.mjs');
  const {createPortableStudy,portableStudyRequest}=await import('../tools/route-review/portable-study.mjs');
  const review=emptyReview({cases:[source],datasetId:'7'.repeat(64)}),entry=review.cases.original;
  entry.recordedNotes='Private overnight notes';
  entry.segments[0].waypoints=[{id:'stop',name:'Saddle',point:source.endpoints.start,positionMode:'free'}];
  entry.routes=[{id:'drawn',name:'Loop',notes:'Take the ridge',points:[source.endpoints.start,source.endpoints.end],draft:false}];
  const backup=createPortableStudy(source,null,entry,{...review.routing,latticeSpacingMetres:8});
  const body=portableStudyRequest(JSON.parse(JSON.stringify(backup)));
  assert.equal((await request('/api/studies',null,body)).status,401);
  assert.equal((await request('/api/studies','alice',body)).status,400,'a portable import must confirm the destination');
  assert.equal((await request('/api/studies','alice',{...body,targetProjectId:other})).status,400,'cannot target another account’s project');
  const created=await request('/api/studies','alice',{...body,targetProjectId:chosen});assert.equal(created.status,202);
  const {id}=await created.json();assert.notEqual(id,source.id);
  const seedPath='/api/studies/'+id+'/portable-review';
  await until(async()=>(await(await request('/api/studies/'+id,'alice')).json()).state==='ready');
  const manifest=await(await request('/data/manifest.json','alice')).json(),loaded=manifest.cases[0];
  assert.deepEqual(manifest.studyPicker.projectGroups,[{name:'Destination',caseIds:[id]}]);
  assert.equal(loaded.id,id);assert.equal(loaded.portableImport,true);
  assert.ok(!JSON.stringify(loaded).includes('Private overnight notes'));
  for(const user of [null,'bob'])assert.equal((await request(seedPath,user)).status,404);
  const snapshot=await(await request(seedPath,'alice')).json();
  assert.deepEqual(snapshot.entry,backup.portableReview.entry);
  assert.equal(snapshot.routing.latticeSpacingMetres,8);
  await close();await listen();
  assert.deepEqual(await(await request(seedPath,'alice')).json(),snapshot);
  assert.deepEqual((await(await request('/data/manifest.json','alice')).json()).studyPicker.projectGroups,[{name:'Destination',caseIds:[id]}]);
  assert.equal((await request(seedPath,'bob')).status,404);
});
