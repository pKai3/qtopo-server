const fs = require('node:fs');
const path = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const {spawn,spawnSync} = require('node:child_process');

const MAX_REQUEST_BYTES = 25 * 1024 ** 2;
const ID = /^study-[a-f0-9-]{36}$/;
const GiB = 1024 ** 3;
const error = (message, statusCode=400) => Object.assign(new Error(message), {statusCode});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const creationOrder=(a,b)=>String(a.createdAt).localeCompare(String(b.createdAt))||a.id.localeCompare(b.id);
const point=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.051129;
const contains=(outer,inner)=>Array.isArray(outer)&&outer.length===4&&outer.every(Number.isFinite)
  &&outer[0]<=inner[0]+1e-7&&outer[1]<=inner[1]+1e-7&&outer[2]>=inner[2]-1e-7&&outer[3]>=inner[3]-1e-7;
function checkedWater(c) {
  const water=c.water;
  if(!c.files?.['water.geojson']||water?.file!=='water.geojson'||!contains(water.coverageBounds,c.bounds))return false;
  if(Number.isInteger(water.featureCount)&&water.featureCount>0)return true;
  return water.completeQuery===true&&Array.isArray(water.queryLayers)&&water.queryLayers.length>0
    &&water.queryLayers.every(layer=>layer?.complete===true&&Number.isInteger(layer.count)&&layer.count>=0
      &&Array.isArray(layer.objectIds)&&layer.objectIds.length===layer.count&&layer.objectIds.every(Number.isInteger)
      &&new Set(layer.objectIds).size===layer.count);
}
function explicitBounds(value,points=[]) {
  if(!Array.isArray(value)||value.length!==4||!value.every(Number.isFinite)||value[0]>=value[2]||value[1]>=value[3]
    ||value[0]<-180||value[2]>180||value[1]<=-85.051129||value[3]>=85.051129)throw error('Use a valid west, south, east, north terrain box');
  if(points.some(p=>p[0]<=value[0]||p[0]>=value[2]||p[1]<=value[1]||p[1]>=value[3]))throw error('Terrain box must contain every required route point with room at its edges');
  return [...value];
}
function plannedBounds(points,margin=500) {
  const b=points.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[Infinity,Infinity,-Infinity,-Infinity]);
  const dy=margin/111195,dx=dy/Math.cos((b[1]+b[3])/2*Math.PI/180);return [b[0]-dx,b[1]-dy,b[2]+dx,b[3]+dy];
}
function sourceIdentity(c) {return c.kind==='endpoints'?digest(c.endpoints):c.recorded?.sourceSha256||c.files?.['full-route.json']?.sha256;}
function hasTerrain(c,directory,points) {
  const grid=c.grid,gt=grid?.transform;
  if(!grid||!Array.isArray(gt)||gt.length!==6||grid.crs!=='EPSG:3857'||grid.encoding!=='float32-le')return false;
  const file=path.join(directory,'elevation.f32'),raw=fs.readFileSync(file);
  if(raw.length!==grid.width*grid.height*4)return false;
  return points.every(p=>{
    const x=6378137*p[0]*Math.PI/180,y=6378137*Math.asinh(Math.tan(p[1]*Math.PI/180));
    const col=Math.floor((x-gt[0])/gt[1]-.5),row=Math.floor((y-gt[3])/gt[5]-.5);
    if(col<0||row<0||col>=grid.width-1||row>=grid.height-1)return false;
    return [row,row+1].every(r=>[col,col+1].every(x=>{const v=raw.readFloatLE((r*grid.width+x)*4);return Number.isFinite(v)&&v!==grid.nodata;}));
  });
}
function coverageRequest(value,snapshot) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['caseId','segments','marginMetres','bounds'].includes(k))
    ||typeof value.caseId!=='string'||!Array.isArray(value.segments)||!value.segments.length||value.segments.length>50)throw error('Invalid coverage request');
  const c=snapshot?.case,directory=snapshot?.directory;
  if(!c||c.id!==value.caseId||!directory)throw error('Study not found',404);
  const marginMetres=value.marginMetres??500;
  if(!Number.isInteger(marginMetres)||marginMetres<100||marginMetres>2000)throw error('Terrain margin must be 100–2,000 metres');
  const endpoint=c.kind==='endpoints',ranges=[],requiredPoints=[];
  for(const s of value.segments) {
    if(!s||typeof s!=='object'||Array.isArray(s)||Object.keys(s).some(k=>!(endpoint?['endpoints','waypoints']:['start','end','waypoints']).includes(k)))throw error('Invalid coverage section');
    if(endpoint) {
      if(!s.endpoints||Object.keys(s.endpoints).sort().join(',')!=='end,start'||!point(s.endpoints.start)||!point(s.endpoints.end))throw error('Invalid coverage endpoints');
      requiredPoints.push([...s.endpoints.start],[...s.endpoints.end]);
    }else {
      if(!Number.isInteger(s.start)||!Number.isInteger(s.end)||s.start<0||s.start>=s.end||s.end>=c.fullPointCount)throw error('Coverage section is outside the original recording');
      ranges.push({start:s.start,end:s.end});
    }
    if(!Array.isArray(s.waypoints)||s.waypoints.length>20||!s.waypoints.every(point))throw error('Invalid coverage waypoints');
    requiredPoints.push(...s.waypoints.map(p=>[...p]));
  }
  ranges.sort((a,b)=>a.start-b.start||a.end-b.end);
  const merged=[];
  for(const r of ranges){const last=merged.at(-1);if(last&&r.start<=last.end+1)last.end=Math.max(last.end,r.end);else merged.push({...r});}
  const unique=[...new Map(requiredPoints.map(p=>[JSON.stringify(p),p])).values()].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const points=[...unique];
  if(!endpoint) {
    const file=path.join(directory,'full-route.json'),bytes=fs.readFileSync(file);
    if(createHash('sha256').update(bytes).digest('hex')!==c.files['full-route.json'].sha256)throw error('Original recording checksum mismatch',409);
    const recording=JSON.parse(bytes);
    if(recording.points?.length!==c.fullPointCount)throw error('Original recording length mismatch',409);
    for(const r of merged)for(let i=r.start;i<=r.end;i++){
      const p=recording.points[i].slice(0,2);if(!point(p))throw error('Invalid original recording coordinate',409);points.push(p);
    }
  }
  const requestedBounds=value.bounds==null?null:explicitBounds(value.bounds,points),explicitChoice=Object.hasOwn(value,'bounds');
  const terrainReady=hasTerrain(c,directory,points),waterReady=checkedWater(c);
  let bounds=[...c.bounds];
  if(requestedBounds)bounds=[Math.min(c.bounds[0],requestedBounds[0]),Math.min(c.bounds[1],requestedBounds[1]),Math.max(c.bounds[2],requestedBounds[2]),Math.max(c.bounds[3],requestedBounds[3])];
  else if(!terrainReady) {
    const pBounds=points.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[Infinity,Infinity,-Infinity,-Infinity]);
    const latitude=(pBounds[1]+pBounds[3])/2,dy=marginMetres/111195,dx=dy/Math.cos(latitude*Math.PI/180);
    bounds=[Math.min(bounds[0],pBounds[0]-dx),Math.min(bounds[1],pBounds[1]-dy),Math.max(bounds[2],pBounds[2]+dx),Math.max(bounds[3],pBounds[3]+dy)];
    if(bounds[0]<-180||bounds[2]>180||bounds[1]<=-85.051129||bounds[3]>=85.051129)throw error('Coverage region exceeds the map coordinate limits');
  }
  const identity=sourceIdentity(c);
  if(!identity)throw error('Study has no verified original source identity',409);
  const request={mode:'coverage',targetCaseId:c.id,title:c.title,kind:endpoint?'endpoints':'recording',marginMetres,bounds,ranges:merged,requiredPoints:unique,sourceIdentity:identity,...(explicitChoice?{requestedBounds}:{})};
  const fingerprint=digest({caseId:c.id,sourceIdentity:identity,ranges:merged,requiredPoints:unique,marginMetres,...(explicitChoice?{bounds:requestedBounds}:{})});
  return {request,fingerprint,ready:terrainReady&&waterReady&&(!requestedBounds||contains(c.bounds,requestedBounds))&&(!explicitChoice||JSON.stringify(requestedBounds)===JSON.stringify(c.requestedBounds??null))};
}
function atomicJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value), {mode:0o600});
  fs.renameSync(temporary, file);
}
function readJson(file) {return JSON.parse(fs.readFileSync(file, 'utf8'));}
function directoryBytes(directory,seen=new Set()) {
  let total=0;
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})) {
    const file=path.join(directory,entry.name);
    if(entry.isSymbolicLink())throw error('Study storage contains an unexpected link',503);
    if(entry.isDirectory())total+=directoryBytes(file,seen);
    else if(entry.isFile()){const stat=fs.statSync(file),key=`${stat.dev}:${stat.ino}`;if(!seen.has(key)){seen.add(key);total+=stat.size;}}
  }
  return total;
}
function validateRequest(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['title','gpx','endpoints','waypoints','marginMetres','bounds'].includes(k)))throw error('Invalid study request');
  if(typeof value.title!=='string'||!value.title.trim()||value.title.length>160)throw error('Give the study a name of up to 160 characters');
  const recording=Object.hasOwn(value,'gpx'),endpoints=Object.hasOwn(value,'endpoints');
  if(recording===endpoints)throw error('Provide either a GPX recording or start and end coordinates');
  const marginMetres=value.marginMetres??500;
  if(!Number.isInteger(marginMetres)||marginMetres<100||marginMetres>2000)throw error('Terrain margin must be 100–2,000 metres');
  if(recording&&(typeof value.gpx!=='string'||!value.gpx.trim()||Buffer.byteLength(value.gpx)>MAX_REQUEST_BYTES))throw error('Provide a GPX file smaller than 25 MiB');
  if(value.waypoints!==undefined&&(recording||!Array.isArray(value.waypoints)||value.waypoints.length>20||!value.waypoints.every(point)))throw error('Use up to 20 valid intermediate route points');
  if(endpoints) {
    const p=value.endpoints;
    if(!p||typeof p!=='object'||Object.keys(p).sort().join(',')!=='end,start'||!['start','end'].every(k=>
      Array.isArray(p[k])&&p[k].length===2&&p[k].every(Number.isFinite)&&Math.abs(p[k][0])<=180&&Math.abs(p[k][1])<85.051129))throw error('Start and end must be valid longitude, latitude coordinates');
    if(p.start[0]===p.end[0]&&p.start[1]===p.end[1])throw error('Choose different start and end coordinates');
  }
  const bounds=value.bounds==null?null:explicitBounds(value.bounds,recording?[]:[value.endpoints.start,...value.waypoints||[],value.endpoints.end]);
  return {title:value.title.trim(),kind:recording?'recording':'endpoints',marginMetres,...(bounds?{bounds}:{}),
    ...(recording?{gpx:value.gpx}:{endpoints:{start:[...value.endpoints.start],end:[...value.endpoints.end]},...(value.waypoints?.length?{waypoints:value.waypoints.map(p=>[...p])}:{})})};
}

function defaultRunner({jobDir,basePack,workerScript,fetcherDir,studiesDir,maxRetainedBytes,minFreeBytes,signal}) {
  return new Promise((resolve,reject)=>{
    const args=['-u',workerScript,'--job-dir',jobDir,'--base-pack',basePack,'--studies-dir',studiesDir];
    if(fetcherDir)args.push('--fetcher-dir',fetcherDir);
    const child=spawn('python3',args,{env:{...process.env,REVIEW_STUDIES_MAX_BYTES:String(maxRetainedBytes),REVIEW_STUDIES_MIN_FREE_BYTES:String(minFreeBytes)},stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
    const log=fs.openSync(path.join(jobDir,'worker.log'),'a',0o600);
    let written=0;
    const record=chunk=>{if(written>=1024**2)return;const kept=chunk.subarray(0,1024**2-written);written+=kept.length;fs.writeSync(log,kept);};
    child.stdout.on('data',record);child.stderr.on('data',record);
    const stop=()=>{try {if(process.platform!=='win32'&&child.pid)process.kill(-child.pid,'SIGTERM');else child.kill('SIGTERM');}catch {}};
    signal.addEventListener('abort',stop,{once:true});
    if(signal.aborted)stop();
    child.once('error',reject);
    child.once('close',code=>{signal.removeEventListener('abort',stop);fs.closeSync(log);resolve(code);});
  });
}

function createStudyJobs({studiesDir,basePack,workerScript=path.join(__dirname,'prepare-route-study.py'),fetcherDir,
  maxRetainedBytes=20*GiB,minFreeBytes=5*GiB,maxStudies=50,onReady=()=>{},runner=defaultRunner,
  statfs=directory=>fs.statfsSync(directory),initialCaseCount=0,getCaseSnapshot=()=>null,maxCoverageJobs=200}) {
  if(!Number.isSafeInteger(maxRetainedBytes)||maxRetainedBytes<1||!Number.isSafeInteger(minFreeBytes)||minFreeBytes<0)throw new Error('Invalid study storage limits');
  fs.mkdirSync(studiesDir,{recursive:true,mode:0o700});
  const root=fs.realpathSync(studiesDir),jobs=new Map(),queue=[],deleted=new Map();
  const deletedFile=path.join(root,'deleted-studies.json');
  if(fs.existsSync(deletedFile)) {
    if(fs.lstatSync(deletedFile).isSymbolicLink()||fs.statSync(deletedFile).size>2*1024**2)throw new Error('Invalid deleted-study index');
    const saved=readJson(deletedFile);
    if(saved.version!==1||!Array.isArray(saved.studies)||saved.studies.length>5000)throw new Error('Invalid deleted-study index');
    for(const item of saved.studies) {
      if(!item||!(/^[a-z0-9-]{1,100}$/).test(item.id)||typeof item.title!=='string'||item.title.length>160||typeof item.deletedAt!=='string')throw new Error('Invalid deleted-study entry');
      deleted.set(item.id,item);
    }
  }
  const deletedCase=job=>deleted.has(job.targetCaseId||job.id);
  const saveDeleted=()=>atomicJson(deletedFile,{version:1,studies:[...deleted.values()]});
  let active=null,closed=false;
  const jobDir=id=>path.join(root,id);
  const clean=value=>{
    let text=String(value||'').slice(0,1000);
    for(const secret of [root,basePack,workerScript,fetcherDir].filter(Boolean))text=text.split(secret).join('[local data]');
    return text.replace(/\/(?:Users|private|tmp|app|review-data|studies)\/[^\s"']+/g,'[local data]');
  };
  function set(job, patch) {
    Object.assign(job,patch,{updatedAt:new Date().toISOString()});
    atomicJson(path.join(jobDir(job.id),'status.json'),job);
  }
  function nextCreatedAt() {
    const latest=Math.max(0,...[...jobs.values()].map(job=>Date.parse(job.createdAt)||0));
    return new Date(Math.max(Date.now(),latest+1)).toISOString();
  }
  function guard(extra=0) {
    const disk=statfs(root);
    if(Number(disk.bavail)*Number(disk.bsize)-extra<minFreeBytes)throw error('Study preparation is waiting for more free disk space',507);
    if(directoryBytes(root)+extra>maxRetainedBytes)throw error('Study storage limit reached; existing studies have been kept',507);
  }
  function safeProgress(job) {
    if(!['running','error','ready'].includes(job.state))return {};
    try {
      const file=path.join(jobDir(job.id),'progress.json');
      if(fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>128*1024)return {};
      const p=readJson(file),out={};
      if(typeof p.phase==='string')out.phase=clean(p.phase);
      if(typeof p.message==='string')out.message=clean(p.message);
      if(p.display&&typeof p.display==='object') {
        const display={};
        if(Number.isInteger(p.display.workerLimit)&&p.display.workerLimit>=0)display.workerLimit=p.display.workerLimit;
        for(const kind of ['contours','hillshade']) {
          const value=p.display[kind];
          if(!value||!['queued','building','ready','error'].includes(value.state))continue;
          const item={state:value.state};
          for(const key of ['completed','total','workers'])if(Number.isFinite(value[key])&&value[key]>=0)item[key]=value[key];
          for(const key of ['stage','message'])if(typeof value[key]==='string')item[key]=clean(value[key]);
          display[kind]=item;
        }
        out.display=display;
      }
      for(const key of ['completed','total','downloadedBytes','activeDownloads','downloadWorkers','reused','retries','missingChunks'])if(Number.isFinite(p[key])&&p[key]>=0)out[key]=p[key];
      if(Array.isArray(p.chunks)&&p.chunks.length<=4096&&p.chunks.every(c=>Number.isInteger(c.id)&&c.id>=0
        &&['queued','downloading','ready','unavailable','error'].includes(c.state)&&Array.isArray(c.bounds)&&c.bounds.length===4
        &&c.bounds.every(Number.isFinite)&&point(c.bounds.slice(0,2))&&point(c.bounds.slice(2))&&c.bounds[0]<c.bounds[2]&&c.bounds[1]<c.bounds[3]))
        out.chunks=p.chunks.map(c=>({id:c.id,bounds:c.bounds,state:c.state}));
      return out;
    }catch{return {};}
  }
  function summary(job) {
    return {id:job.id,title:job.title,kind:job.kind,state:job.state,phase:job.phase,message:clean(job.message),
      ...(job.mode==='coverage'?{mode:'coverage',caseId:job.targetCaseId,requestFingerprint:job.fingerprint}:{}),
      createdAt:job.createdAt,updatedAt:job.updatedAt,...(job.state==='running'?safeProgress(job):{display:safeProgress(job).display}),...(job.state==='ready'||job.routingReady?{routingReady:true,caseId:job.targetCaseId||job.id,assetRevision:job.id,displayRevision:job.displayRevision}:{})};
  }
  function publish(job,{restoring=false,requireInputProof=false}={}) {
    const output=path.join(jobDir(job.id),'output');
    const real=fs.realpathSync(output);
    if(real!==output)throw new Error('Unexpected study output link');
    const file=path.join(real,'case.json');
    if(fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>4*1024**2)throw new Error('Invalid study case output');
    const c=readJson(file);
    if(requireInputProof) {
      const proof=c.studyInputFiles,requestBytes=fs.readFileSync(path.join(jobDir(job.id),'request.json'));
      if(!proof||proof.request!==createHash('sha256').update(requestBytes).digest('hex'))throw new Error('Prepared inputs need worker validation before publication');
      if(job.kind==='recording'&&job.mode!=='coverage'&&proof.gpx!==createHash('sha256').update(fs.readFileSync(path.join(jobDir(job.id),'original.gpx'))).digest('hex'))throw new Error('Prepared recording input changed');
    }
    if(c.id!==(job.targetCaseId||job.id)||c.kind!==job.kind)throw new Error('Study output does not match its request');
    if((!restoring||job.waterRequired||job.mode==='coverage')&&!checkedWater(c))throw new Error('Prepared study is missing checked mapped water coverage for its terrain extent');
    const displayRevision=createHash('sha256').update(JSON.stringify([c.files,c.display?.contours?.state,c.display?.hillshade?.state])).digest('hex');
    if(job.published===displayRevision)return;
    c.displayRevision=displayRevision;
    const current=getCaseSnapshot(job.targetCaseId||job.id)?.case,currentJob=jobs.get(current?.assetRevision);
    // Retrying an old display task must not restore its old terrain/area over
    // a newer published study. Keep its completed output available for replay,
    // without changing the current manifest, aliases or open tile databases.
    const superseded=currentJob&&currentJob.id!==job.id&&creationOrder(currentJob,job)>0;
    if(job.mode==='coverage') {
      const original=readJson(path.join(jobDir(job.id),'input-case.json')).case;
      if(!current||sourceIdentity(current)!==job.sourceIdentity||sourceIdentity(c)!==job.sourceIdentity
        ||(c.kind==='recording'&&(c.fullPointCount!==original.fullPointCount||c.files?.['full-route.json']?.sha256!==original.files?.['full-route.json']?.sha256))
        ||(c.kind==='endpoints'&&JSON.stringify(c.endpoints)!==JSON.stringify(original.endpoints)))throw new Error('Coverage output changed the original route identity');
      if(!superseded&&!contains(c.bounds,current.bounds))throw new Error('A newer terrain region must be preserved; request coverage again');
      const value={...c,assetRevision:job.id};
      if(original.userStudy)value.userStudy=true;else delete value.userStudy;
      if(!superseded)onReady(value,output,{replace:true});
    }else if(!superseded)onReady({...c,userStudy:true,assetRevision:job.id},output,{replace:!!job.published});
    job.published=displayRevision;set(job,{routingReady:true,displayRevision});
  }
  async function drain() {
    if(closed||active||!queue.length)return;
    const job=jobs.get(queue.shift());
    if(deletedCase(job)||job.state!=='queued'){setImmediate(drain);return;}
    const controller=new AbortController();
    active={id:job.id,controller};
    let timeout,publicationTimer;
    try {
      guard();
      if(job.mode==='coverage'&&!fs.existsSync(path.join(jobDir(job.id),'output'))) {
        const snapshot=getCaseSnapshot(job.targetCaseId),file=path.join(jobDir(job.id),'request.json'),request=readJson(file);
        if(!snapshot||sourceIdentity(snapshot.case)!==request.sourceIdentity)throw new Error('Original study changed before queued coverage preparation');
        const a=request.bounds,b=snapshot.case.bounds;request.bounds=[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];
        atomicJson(file,request);atomicJson(path.join(jobDir(job.id),'input-case.json'),snapshot);
      }
      set(job,{state:'running',phase:'preparing',message:'Preparing terrain…'});
      timeout=setTimeout(()=>controller.abort(),2*60*60*1000);timeout.unref?.();
      // The Python worker publishes checked numeric terrain and water before
      // building optional display layers. Register each completed asset once.
      publicationTimer=setInterval(()=>{
        if(closed||deletedCase(job)||controller.signal.aborted)return;
        if(safeProgress(job).phase==='display')try{publish(job,{requireInputProof:true});}catch{/* Validate again at the next atomic publication. */}
      },500);publicationTimer.unref?.();
      const code=await runner({jobDir:jobDir(job.id),basePack,workerScript,fetcherDir,studiesDir:root,maxRetainedBytes,minFreeBytes,signal:controller.signal});
      if(deletedCase(job))throw new Error('Study deleted. Restore it before retrying preparation.');
      if(controller.signal.reason?.studyDeleted)throw new Error('Preparation stopped when the study was deleted. Retry to continue.');
      if(closed||controller.signal.aborted)throw new Error(closed?'Preparation was interrupted. Retry to continue.':'Preparation exceeded two hours. Retry to continue.');
      if(code!==0){try{publish(job,{requireInputProof:true});}catch{}throw new Error(safeProgress(job).message||'Terrain preparation failed. Retry to continue.');}
      guard();
      publish(job);
      set(job,{state:'ready',phase:'ready',message:'Terrain ready'});
    } catch(e) {
      set(job,{state:'error',phase:'error',message:deletedCase(job)?'Study deleted. Restore it before retrying preparation.':clean(e.message)});
    } finally {
      clearTimeout(timeout);clearInterval(publicationTimer);active=null;
      if(!closed)setImmediate(drain);
    }
  }
  const saved=[];
  for(const entry of fs.readdirSync(root,{withFileTypes:true})) {
    if(!ID.test(entry.name))continue;
    if(!entry.isDirectory()||entry.isSymbolicLink())throw new Error('Unexpected study storage entry');
    try {
      const request=readJson(path.join(jobDir(entry.name),'request.json'));
      const status=readJson(path.join(jobDir(entry.name),'status.json'));
      if(request.id!==entry.name||status.id!==entry.name||!['recording','endpoints'].includes(request.kind))throw new Error('Invalid persisted study');
      const job={id:entry.name,title:request.title,kind:request.kind,state:status.state,phase:status.phase,message:status.message,createdAt:status.createdAt,updatedAt:status.updatedAt,waterRequired:status.waterRequired===true,
        ...(request.mode==='coverage'?{mode:'coverage',targetCaseId:request.targetCaseId,sourceIdentity:request.sourceIdentity,fingerprint:status.fingerprint}:{})};
      jobs.set(job.id,job);
      saved.push(job);
    }catch(e) {
      // Preserve unknown/incomplete private files. A single damaged job must
      // not prevent the immutable pack or other completed studies opening.
      const now=new Date().toISOString();
      jobs.set(entry.name,{id:entry.name,title:'Unreadable study',kind:'unknown',state:'error',phase:'error',message:'Saved study metadata is incomplete; files have been preserved.',createdAt:now,updatedAt:now,unreadable:true});
    }
  }
  // Coverage publications depend on the previous revision (or a newly created
  // study); replay their original creation order, never directory-name order.
  saved.sort(creationOrder);
  for(const job of saved) {
    if(job.state==='ready') {
      try{publish(job,{restoring:true});}catch(e){set(job,{state:'error',phase:'error',message:`Prepared study could not be loaded: ${clean(e.message)}`});}
    }else if(fs.existsSync(path.join(jobDir(job.id),'output','case.json'))&&!deletedCase(job)) {
      try{publish(job,{restoring:true,requireInputProof:true});if(job.state!=='error'){set(job,{state:'queued',phase:'display',message:'Resuming background display preparation'});queue.push(job.id);setImmediate(drain);}}
      catch{set(job,{state:'error',phase:'error',message:'Preparation was interrupted. Retry to continue.'});}
    }else if(job.state!=='error')set(job,{state:'error',phase:'error',message:'Preparation was interrupted. Retry to continue.'});
  }
  return {
    list(){return {enabled:true,jobs:[...jobs.values()].filter(j=>!deletedCase(j)).map(summary),deletedStudies:[...deleted.values()],fetchingConfigured:!!fetcherDir,supportedFetchProviders:fetcherDir?['qld','nsw']:[],reusePreparedTerrain:true,
      limits:{maxRequestBytes:MAX_REQUEST_BYTES,maxStudies:Math.max(0,maxStudies-initialCaseCount),maxRetainedBytes,minFreeBytes}};},
    deleted(){return [...deleted.values()].map(item=>({...item}));},
    remove(value) {
      if(!value||Object.keys(value).join(',')!=='caseId'||!(/^[a-z0-9-]{1,100}$/).test(value.caseId))throw error('Invalid study deletion');
      const id=value.caseId,snapshot=getCaseSnapshot(id),job=jobs.get(id);
      if(deleted.has(id))return {...deleted.get(id)};
      if(!snapshot&&(!job||job.mode==='coverage'))throw error('Study not found',404);
      const item={id,title:snapshot?.case.title||job?.title||id,deletedAt:new Date().toISOString()};
      deleted.set(id,item);
      try{saveDeleted();}catch(e){deleted.delete(id);throw e;}
      for(const related of jobs.values())if((related.targetCaseId||related.id)===id) {
        if(related.state==='queued')set(related,{state:'error',phase:'error',message:'Study deleted. Restore it before retrying preparation.'});
        if(active?.id===related.id)active.controller.abort(Object.assign(new Error('Study deleted'),{studyDeleted:true}));
      }
      return {...item};
    },
    restore(value) {
      if(!value||Object.keys(value).join(',')!=='caseId'||!(/^[a-z0-9-]{1,100}$/).test(value.caseId))throw error('Invalid study restore');
      const item=deleted.get(value.caseId);if(!item)throw error('Deleted study not found',404);
      deleted.delete(value.caseId);
      try{saveDeleted();}catch(e){deleted.set(value.caseId,item);throw e;}
      return {id:item.id,restored:true};
    },
    get(id){const job=jobs.get(id);if(!job)throw error('Study not found',404);return summary(job);},
    draft(id) {
      const job=jobs.get(id);if(!job)throw error('Study not found',404);
      if(deletedCase(job)||job.unreadable||job.mode==='coverage'||job.state!=='error'||job.routingReady)throw error('Only failed unprepared studies can be edited here; use Edit area for prepared terrain',409);
      const request=readJson(path.join(jobDir(id),'request.json'));
      if(job.kind==='recording') {
        const result=spawnSync('python3',[workerScript,'--job-dir',jobDir(id),'--describe'],{encoding:'utf8',timeout:10000,maxBuffer:25*1024**2,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
        if(result.status!==0)throw error('The saved GPX could not be read for editing',409);
        return JSON.parse(result.stdout);
      }
      const points=[request.endpoints.start,...request.waypoints||[],request.endpoints.end];
      return {title:request.title,endpoints:request.endpoints,waypoints:request.waypoints||[],marginMetres:request.marginMetres,
        ...(request.bounds?{bounds:request.bounds}:{}),planningBounds:request.bounds||plannedBounds(points,request.marginMetres)};
    },
    revise(id,value) {
      if(closed)throw error('Study preparation is stopping',503);
      const draft=this.draft(id),directory=jobDir(id),previous=readJson(path.join(directory,'request.json'));
      const patchOnly=value&&typeof value==='object'&&Object.keys(value).every(k=>['bounds','marginMetres'].includes(k));
      const source=patchOnly?{title:previous.title,marginMetres:previous.marginMetres,...(previous.bounds?{bounds:previous.bounds}:{}),
        ...(previous.kind==='recording'?{gpx:fs.readFileSync(path.join(directory,'original.gpx'),'utf8')}:{endpoints:previous.endpoints,waypoints:previous.waypoints||[]}),...value}:value;
      const input=validateRequest(source);if(input.kind!==previous.kind)throw error('Keep this study’s original route type');
      if(input.kind==='recording'&&input.gpx!==fs.readFileSync(path.join(directory,'original.gpx'),'utf8'))throw error('Keep the original GPX when revising its terrain box');
      if(input.kind==='recording'&&input.bounds)explicitBounds(input.bounds,draft.recording.points);
      guard();
      const archive=path.join(directory,'revisions',randomUUID());fs.mkdirSync(archive,{recursive:true,mode:0o700});
      fs.copyFileSync(path.join(directory,'request.json'),path.join(archive,'request.json'));
      for(const name of ['output','terrain/download-budget.json','terrain/selection.json']) {
        const file=path.join(directory,name);
        if(fs.existsSync(file))fs.renameSync(file,path.join(archive,path.basename(name)));
      }
      const {gpx,...request}=input;
      atomicJson(path.join(directory,'request.json'),{id,...request});
      const job=jobs.get(id);delete job.published;set(job,{title:input.title,routingReady:false,displayRevision:undefined});
      return this.retry(id);
    },
    create(value) {
      if(closed)throw error('Study preparation is stopping',503);
      const input=validateRequest(value);
      if([...jobs.values()].filter(j=>j.mode!=='coverage').length+initialCaseCount>=maxStudies)throw error('This viewer supports up to 50 studies',409);
      guard(input.gpx?Buffer.byteLength(input.gpx):4096);
      const id=`study-${randomUUID()}`,directory=jobDir(id),now=nextCreatedAt();
      fs.mkdirSync(directory,{mode:0o700});
      const {gpx,...request}=input;
      if(gpx!==undefined)fs.writeFileSync(path.join(directory,'original.gpx'),gpx,{mode:0o600});
      atomicJson(path.join(directory,'request.json'),{id,...request});
      const job={id,title:input.title,kind:input.kind,waterRequired:true,state:'queued',phase:'queued',message:'Waiting for terrain preparation',createdAt:now,updatedAt:now};
      atomicJson(path.join(directory,'status.json'),job);jobs.set(id,job);queue.push(id);setImmediate(drain);
      return summary(job);
    },
    coverage(value) {
      if(closed)throw error('Study preparation is stopping',503);
      if(deleted.has(value?.caseId))throw error('Restore this deleted study before preparing terrain',409);
      const snapshot=getCaseSnapshot(value?.caseId),planned=coverageRequest(value,snapshot);
      const response=job=>({...summary(job),requestedFingerprint:planned.fingerprint,requestMatched:job.fingerprint===planned.fingerprint});
      if(planned.ready)return {id:null,mode:'coverage',caseId:value.caseId,state:'ready',phase:'ready',message:'Terrain and mapped water are ready',assetRevision:snapshot.case.assetRevision,
        requestFingerprint:planned.fingerprint,requestedFingerprint:planned.fingerprint,requestMatched:true};
      const matching=[...jobs.values()].find(j=>j.mode==='coverage'&&j.fingerprint===planned.fingerprint&&['queued','running','error'].includes(j.state));
      if(matching)return response(matching);
      // Section edits can arrive while one region is downloading. Finish that
      // publication before the browser asks again for its current selection.
      const activeCase=[...jobs.values()].find(j=>j.mode==='coverage'&&j.targetCaseId===value.caseId&&['queued','running'].includes(j.state));
      if(activeCase&&!Object.hasOwn(value,'bounds'))return response(activeCase);
      if([...jobs.values()].filter(j=>j.mode==='coverage').length>=maxCoverageJobs)throw error('Coverage preparation history is full; existing files have been preserved',409);
      guard();
      const id=`study-${randomUUID()}`,directory=jobDir(id),now=nextCreatedAt(),request={id,...planned.request};
      fs.mkdirSync(directory,{mode:0o700});
      atomicJson(path.join(directory,'request.json'),request);
      atomicJson(path.join(directory,'input-case.json'),{case:snapshot.case,directory:snapshot.directory});
      const job={id,...planned.request,fingerprint:planned.fingerprint,waterRequired:true,state:'queued',phase:'queued',message:'Waiting to expand terrain and mapped water',createdAt:now,updatedAt:now};
      atomicJson(path.join(directory,'status.json'),job);jobs.set(id,job);queue.push(id);setImmediate(drain);
      return response(job);
    },
    retry(id) {
      if(closed)throw error('Study preparation is stopping',503);
      const job=jobs.get(id);if(!job)throw error('Study not found',404);
      if(deletedCase(job))throw error('Restore this deleted study before retrying',409);
      if(job.unreadable)throw error('This study needs its saved metadata repaired before retrying',409);
      if(job.state!=='error'&&!Object.values(safeProgress(job).display||{}).some(v=>v?.state==='error'))throw error('Only failed preparations can be retried',409);
      guard();
      const progress=path.join(jobDir(id),'progress.json');
      if(fs.existsSync(progress))fs.unlinkSync(progress);
      set(job,{state:'queued',phase:'queued',message:'Waiting to retry terrain preparation',waterRequired:true});queue.push(id);setImmediate(drain);
      return summary(job);
    },
    close(){closed=true;active?.controller.abort();},
  };
}

async function readStudyBody(req) {
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw error('Use application/json for study requests',415);
  if(req.headers['content-length']!==undefined&&(!/^\d+$/.test(req.headers['content-length'])||Number(req.headers['content-length'])>MAX_REQUEST_BYTES))throw error('Study request exceeds 25 MiB',413);
  let size=0;const chunks=[];
  for await(const chunk of req) {
    size+=chunk.length;
    if(size>MAX_REQUEST_BYTES)throw error('Study request exceeds 25 MiB',413);
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw error('Invalid study JSON');}
}
module.exports={createStudyJobs,validateRequest,coverageRequest,sourceIdentity,readStudyBody,MAX_REQUEST_BYTES};
