const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const fss=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {createHash}=require('node:crypto');
const {createStudyJobs,validateRequest}=require('../scripts/route-study-jobs');
const {createReviewServer}=require('../scripts/route-review-server');
const ampleDisk=()=>({bavail:100000000,bsize:4096});
const endpoint={title:'A new ridge',endpoints:{start:[152,-28],end:[152.001,-28.001]}};
const tick=()=>new Promise(r=>setTimeout(r,5));
async function until(predicate){for(let i=0;i<200;i++){if(await predicate())return;await tick();}throw new Error('Timed out waiting for study');}
async function directory(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-studies-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
async function fakeOutput(jobDir) {
  const request=JSON.parse(await fs.readFile(path.join(jobDir,'request.json'),'utf8'));
  await fs.mkdir(path.join(jobDir,'output'),{recursive:true});
  await fs.writeFile(path.join(jobDir,'output','case.json'),JSON.stringify({id:request.id,kind:request.kind}));
}

test('new study requests require one valid source, bounded coordinates and margins',()=>{
  assert.deepEqual(validateRequest(endpoint),{...endpoint,kind:'endpoints',marginMetres:500});
  assert.equal(validateRequest({title:' Test ',gpx:'<gpx/>'}).title,'Test');
  for(const bad of [null,{}, {...endpoint,gpx:'x'},{title:'x'},{...endpoint,marginMetres:99},
    {...endpoint,marginMetres:2001},{...endpoint,endpoints:{start:[Infinity,0],end:[1,1]}},
    {...endpoint,endpoints:{start:[1,1],end:[1,1]}},{...endpoint,workerScript:'/tmp/code'},
    {title:'x',gpx:22}])assert.throws(()=>validateRequest(bad));
});

test('jobs run serially, publish only on success and reload completed output',async t=>{
  const root=await directory(t);let running=0,peak=0,releases=[],published=[];
  const runner=async({jobDir})=>{running++;peak=Math.max(peak,running);await new Promise(r=>releases.push(r));await fakeOutput(jobDir);running--;return 0;};
  const options={studiesDir:root,basePack:root,statfs:ampleDisk,runner,onReady:c=>published.push(c.id)};
  const jobs=createStudyJobs(options);t.after(()=>jobs.close());
  const a=jobs.create(endpoint),b=jobs.create({...endpoint,title:'Second'});
  assert.equal(a.state,'queued');assert.equal(published.length,0);
  await until(()=>releases.length===1);assert.equal(jobs.get(a.id).state,'running');assert.equal(jobs.get(b.id).state,'queued');
  await fs.writeFile(path.join(root,a.id,'progress.json'),JSON.stringify({phase:'downloading',message:'Downloading terrain',completed:2,total:6,downloadedBytes:1234,secret:'hidden'}));
  assert.equal(jobs.get(a.id).completed,2);assert.equal(jobs.get(a.id).secret,undefined);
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
    const c=await writeCase(output,request.id,request.kind);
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
