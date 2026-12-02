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

test('jobs run serially, publish only on success and reload completed output',async t=>{
  const root=await directory(t);let running=0,peak=0,releases=[],published=[];
  const runner=async({jobDir})=>{running++;peak=Math.max(peak,running);await new Promise(r=>releases.push(r));await fakeOutput(jobDir);running--;return 0;};
  const options={studiesDir:root,basePack:root,statfs:ampleDisk,runner,onReady:c=>published.push(c.id)};
  const jobs=createStudyJobs(options);t.after(()=>jobs.close());
  const a=jobs.create(endpoint),b=jobs.create({...endpoint,title:'Second'});
  assert.equal(a.state,'queued');assert.equal(published.length,0);
  await until(()=>releases.length===1);assert.equal(jobs.get(a.id).state,'running');assert.equal(jobs.get(b.id).state,'queued');
  await fs.writeFile(path.join(root,a.id,'progress.json'),JSON.stringify({phase:'downloading',message:'Downloading terrain',completed:2,total:6,downloadedBytes:1234,activeDownloads:4,downloadWorkers:8,chunks:[{id:0,state:'ready',bounds:[152,-28,152.001,-27.999],secret:'hidden'}],secret:'hidden'}));
  assert.equal(jobs.get(a.id).completed,2);assert.equal(jobs.get(a.id).activeDownloads,4);assert.deepEqual(jobs.get(a.id).chunks,[{id:0,state:'ready',bounds:[152,-28,152.001,-27.999]}]);assert.equal(jobs.get(a.id).secret,undefined);
  releases[0]();await until(()=>releases.length===2);assert.deepEqual(published,[a.id]);
  releases[1]();await until(()=>jobs.get(b.id).state==='ready');assert.equal(peak,1);jobs.close();
  const loaded=[];const restored=createStudyJobs({...options,onReady:c=>loaded.push(c.id)});t.after(()=>restored.close());
  assert.deepEqual(new Set(loaded),new Set([a.id,b.id]));assert.equal(restored.get(a.id).state,'ready');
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
  const job=jobs.create({...endpoint,waypoints:[[152.0005,-28.0002]]});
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
  jobs.remove({caseId:job.id});assert.throws(()=>jobs.draft(job.id),/Only failed/);
});

test('study deletion is persistent and reversible, retaining GPX files and completed terrain',async t=>{
  const root=await directory(t),published=[],base={id:'base',title:'Original study'};
  const options={studiesDir:root,basePack:root,statfs:ampleDisk,getCaseSnapshot:id=>id==='base'?{case:base}:null,
    runner:async({jobDir})=>{await fakeOutput(jobDir);return 0;},onReady:c=>published.push(c.id)};
  const jobs=createStudyJobs(options),created=jobs.create({title:'Retained original',gpx:'<gpx>original content</gpx>'});
  await until(()=>jobs.get(created.id).state==='ready');
  const bytes=await fs.readFile(path.join(root,created.id,'output/case.json'));
  jobs.remove({caseId:created.id});jobs.remove({caseId:'base'});
  assert.equal(jobs.list().jobs.length,0);assert.equal(jobs.deleted().length,2);
  assert.throws(()=>jobs.retry(created.id),/Restore/);
  assert.throws(()=>jobs.coverage({caseId:'base'}),/Restore/);
  assert.throws(()=>jobs.remove({caseId:'../outside'}),/Invalid/);
  assert.throws(()=>jobs.remove({caseId:'missing'}),/not found/);
  jobs.close();
  const restored=createStudyJobs(options);t.after(()=>restored.close());
  assert.equal(restored.list().jobs.length,0);assert.equal(restored.deleted().length,2);
  assert.equal(await fs.readFile(path.join(root,created.id,'original.gpx'),'utf8'),'<gpx>original content</gpx>');
  assert.deepEqual(await fs.readFile(path.join(root,created.id,'output/case.json')),bytes);
  restored.restore({caseId:created.id});restored.restore({caseId:'base'});
  assert.equal(restored.list().jobs[0].state,'ready');assert.deepEqual(restored.deleted(),[]);
  assert.equal(published.length,2,'restart reloads retained output without rerunning acquisition');
});

test('deleting running and queued studies prevents late publication and accidental restart on restore',async t=>{
  const root=await directory(t);let release,aborted=false,calls=0,published=[];
  const jobs=createStudyJobs({studiesDir:root,basePack:root,statfs:ampleDisk,onReady:c=>published.push(c.id),runner:async({jobDir,signal})=>{
    calls++;signal.addEventListener('abort',()=>{aborted=true;});
    if(calls===1)await new Promise(r=>release=r);
    await fakeOutput(jobDir);return 0;
  }});t.after(()=>jobs.close());
  const a=jobs.create(endpoint),b=jobs.create({...endpoint,title:'Queued'});
  await until(()=>release);jobs.remove({caseId:a.id});jobs.remove({caseId:b.id});
  assert.equal(aborted,true);assert.equal(jobs.list().jobs.length,0);
  jobs.restore({caseId:b.id});release();await until(()=>jobs.get(a.id).state==='error');await tick();
  assert.equal(calls,1);assert.deepEqual(published,[]);assert.equal(jobs.get(b.id).state,'error');
  jobs.retry(b.id);await until(()=>jobs.get(b.id).state==='ready');assert.deepEqual(published,[b.id]);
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
  const config=(await request('/api/studies')).json();assert.equal(config.enabled,true);assert.deepEqual(config.supportedFetchProviders,['qld','nsw']);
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
