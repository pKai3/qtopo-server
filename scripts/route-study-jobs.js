const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawn} = require('node:child_process');

const MAX_REQUEST_BYTES = 25 * 1024 ** 2;
const ID = /^study-[a-f0-9-]{36}$/;
const GiB = 1024 ** 3;
const error = (message, statusCode=400) => Object.assign(new Error(message), {statusCode});
function atomicJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value), {mode:0o600});
  fs.renameSync(temporary, file);
}
function readJson(file) {return JSON.parse(fs.readFileSync(file, 'utf8'));}
function directoryBytes(directory) {
  let total=0;
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})) {
    const file=path.join(directory,entry.name);
    if(entry.isSymbolicLink())throw error('Study storage contains an unexpected link',503);
    if(entry.isDirectory())total+=directoryBytes(file);
    else if(entry.isFile())total+=fs.statSync(file).size;
  }
  return total;
}
function validateRequest(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['title','gpx','endpoints','marginMetres'].includes(k)))throw error('Invalid study request');
  if(typeof value.title!=='string'||!value.title.trim()||value.title.length>160)throw error('Give the study a name of up to 160 characters');
  const recording=Object.hasOwn(value,'gpx'),endpoints=Object.hasOwn(value,'endpoints');
  if(recording===endpoints)throw error('Provide either a GPX recording or start and end coordinates');
  const marginMetres=value.marginMetres??500;
  if(!Number.isInteger(marginMetres)||marginMetres<100||marginMetres>2000)throw error('Terrain margin must be 100–2,000 metres');
  if(recording&&(typeof value.gpx!=='string'||!value.gpx.trim()||Buffer.byteLength(value.gpx)>MAX_REQUEST_BYTES))throw error('Provide a GPX file smaller than 25 MiB');
  if(endpoints) {
    const p=value.endpoints;
    if(!p||typeof p!=='object'||Object.keys(p).sort().join(',')!=='end,start'||!['start','end'].every(k=>
      Array.isArray(p[k])&&p[k].length===2&&p[k].every(Number.isFinite)&&Math.abs(p[k][0])<=180&&Math.abs(p[k][1])<85.051129))throw error('Start and end must be valid longitude, latitude coordinates');
    if(p.start[0]===p.end[0]&&p.start[1]===p.end[1])throw error('Choose different start and end coordinates');
  }
  return {title:value.title.trim(),kind:recording?'recording':'endpoints',marginMetres,
    ...(recording?{gpx:value.gpx}:{endpoints:{start:[...value.endpoints.start],end:[...value.endpoints.end]}})};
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
  statfs=directory=>fs.statfsSync(directory),initialCaseCount=0}) {
  if(!Number.isSafeInteger(maxRetainedBytes)||maxRetainedBytes<1||!Number.isSafeInteger(minFreeBytes)||minFreeBytes<0)throw new Error('Invalid study storage limits');
  fs.mkdirSync(studiesDir,{recursive:true,mode:0o700});
  const root=fs.realpathSync(studiesDir),jobs=new Map(),queue=[];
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
  function guard(extra=0) {
    const disk=statfs(root);
    if(Number(disk.bavail)*Number(disk.bsize)-extra<minFreeBytes)throw error('Study preparation is waiting for more free disk space',507);
    if(directoryBytes(root)+extra>maxRetainedBytes)throw error('Study storage limit reached; existing studies have been kept',507);
  }
  function safeProgress(job) {
    if(!['running','error'].includes(job.state))return {};
    try {
      const file=path.join(jobDir(job.id),'progress.json');
      if(fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>16384)return {};
      const p=readJson(file),out={};
      if(typeof p.phase==='string')out.phase=clean(p.phase);
      if(typeof p.message==='string')out.message=clean(p.message);
      for(const key of ['completed','total','downloadedBytes'])if(Number.isFinite(p[key])&&p[key]>=0)out[key]=p[key];
      return out;
    }catch{return {};}
  }
  function summary(job) {
    return {id:job.id,title:job.title,kind:job.kind,state:job.state,phase:job.phase,message:clean(job.message),
      createdAt:job.createdAt,updatedAt:job.updatedAt,...(job.state==='running'?safeProgress(job):{}),...(job.state==='ready'?{caseId:job.id}:{})};
  }
  function publish(job) {
    const output=path.join(jobDir(job.id),'output');
    const real=fs.realpathSync(output);
    if(real!==output)throw new Error('Unexpected study output link');
    const file=path.join(real,'case.json');
    if(fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>4*1024**2)throw new Error('Invalid study case output');
    const c=readJson(file);
    if(c.id!==job.id||c.kind!==job.kind)throw new Error('Study output does not match its request');
    onReady({...c,userStudy:true},output);
  }
  async function drain() {
    if(closed||active||!queue.length)return;
    const job=jobs.get(queue.shift());
    const controller=new AbortController();
    active={id:job.id,controller};
    let timeout;
    try {
      guard();
      set(job,{state:'running',phase:'preparing',message:'Preparing terrain…'});
      timeout=setTimeout(()=>controller.abort(),30*60*1000);timeout.unref?.();
      const code=await runner({jobDir:jobDir(job.id),basePack,workerScript,fetcherDir,studiesDir:root,maxRetainedBytes,minFreeBytes,signal:controller.signal});
      if(closed||controller.signal.aborted)throw new Error(closed?'Preparation was interrupted. Retry to continue.':'Preparation exceeded 30 minutes. Retry to continue.');
      if(code!==0)throw new Error(safeProgress(job).message||'Terrain preparation failed. Retry to continue.');
      guard();
      publish(job);
      set(job,{state:'ready',phase:'ready',message:'Terrain ready'});
    } catch(e) {
      set(job,{state:'error',phase:'error',message:clean(e.message)});
    } finally {
      clearTimeout(timeout);active=null;
      if(!closed)setImmediate(drain);
    }
  }
  for(const entry of fs.readdirSync(root,{withFileTypes:true})) {
    if(!ID.test(entry.name))continue;
    if(!entry.isDirectory()||entry.isSymbolicLink())throw new Error('Unexpected study storage entry');
    try {
      const request=readJson(path.join(jobDir(entry.name),'request.json'));
      const status=readJson(path.join(jobDir(entry.name),'status.json'));
      if(request.id!==entry.name||status.id!==entry.name||!['recording','endpoints'].includes(request.kind))throw new Error('Invalid persisted study');
      const job={id:entry.name,title:request.title,kind:request.kind,state:status.state,phase:status.phase,message:status.message,createdAt:status.createdAt,updatedAt:status.updatedAt};
      jobs.set(job.id,job);
      if(job.state==='ready') {
        try{publish(job);}catch(e){set(job,{state:'error',phase:'error',message:`Prepared study could not be loaded: ${clean(e.message)}`});}
      }else if(job.state!=='error')set(job,{state:'error',phase:'error',message:'Preparation was interrupted. Retry to continue.'});
    }catch(e) {
      // Preserve unknown/incomplete private files. A single damaged job must
      // not prevent the immutable pack or other completed studies opening.
      const now=new Date().toISOString();
      jobs.set(entry.name,{id:entry.name,title:'Unreadable study',kind:'unknown',state:'error',phase:'error',message:'Saved study metadata is incomplete; files have been preserved.',createdAt:now,updatedAt:now,unreadable:true});
    }
  }
  return {
    list(){return {enabled:true,jobs:[...jobs.values()].map(summary),fetchingConfigured:!!fetcherDir,supportedFetchProviders:fetcherDir?['qld','nsw']:[],reusePreparedTerrain:true,
      limits:{maxRequestBytes:MAX_REQUEST_BYTES,maxStudies:Math.max(0,maxStudies-initialCaseCount),maxRetainedBytes,minFreeBytes}};},
    get(id){const job=jobs.get(id);if(!job)throw error('Study not found',404);return summary(job);},
    create(value) {
      if(closed)throw error('Study preparation is stopping',503);
      const input=validateRequest(value);
      if(jobs.size+initialCaseCount>=maxStudies)throw error('This viewer supports up to 50 studies',409);
      guard(input.gpx?Buffer.byteLength(input.gpx):4096);
      const id=`study-${randomUUID()}`,directory=jobDir(id),now=new Date().toISOString();
      fs.mkdirSync(directory,{mode:0o700});
      const {gpx,...request}=input;
      if(gpx!==undefined)fs.writeFileSync(path.join(directory,'original.gpx'),gpx,{mode:0o600});
      atomicJson(path.join(directory,'request.json'),{id,...request});
      const job={id,title:input.title,kind:input.kind,state:'queued',phase:'queued',message:'Waiting for terrain preparation',createdAt:now,updatedAt:now};
      atomicJson(path.join(directory,'status.json'),job);jobs.set(id,job);queue.push(id);setImmediate(drain);
      return summary(job);
    },
    retry(id) {
      if(closed)throw error('Study preparation is stopping',503);
      const job=jobs.get(id);if(!job)throw error('Study not found',404);
      if(job.unreadable)throw error('This study needs its saved metadata repaired before retrying',409);
      if(job.state!=='error')throw error('Only failed studies can be retried',409);
      guard();
      const progress=path.join(jobDir(id),'progress.json');
      if(fs.existsSync(progress))fs.unlinkSync(progress);
      set(job,{state:'queued',phase:'queued',message:'Waiting to retry terrain preparation'});queue.push(id);setImmediate(drain);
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
module.exports={createStudyJobs,validateRequest,readStudyBody,MAX_REQUEST_BYTES};
