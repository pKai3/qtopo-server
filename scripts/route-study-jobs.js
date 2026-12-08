const fs = require('node:fs');
const path = require('node:path');
const {randomUUID,createHash,timingSafeEqual} = require('node:crypto');
const {spawn,spawnSync,execFile} = require('node:child_process');
const runFile = require('node:util').promisify(execFile);
const {checkedCoverage:checkedCanadianTileCoverage}=require('./canada-water-tiles');

const {MAX_GPX_IMPORT_BYTES,GPX_IMPORT_SIZE_ERROR}=require('../tools/route-review/study-gpx.mjs');
// Keep previously uploaded 25 MiB recordings readable. New uploads use a
// decimal 25 MB file limit independent of JSON transport escaping.
const {validatePortableReview,MAX_PORTABLE_REVIEW_BYTES}=require('../tools/route-review/portable-study.mjs');
const LEGACY_RECORDING_BYTES = 25 * 1024 ** 2;
const MAX_REQUEST_BYTES = 2*MAX_GPX_IMPORT_BYTES+MAX_PORTABLE_REVIEW_BYTES+32*1024;
const {makeDemoCase,demoRecording,proof}=require('../lib/demo-study');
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
  const status=c.waterCoverage;
  if(!water&&!c.files?.['water.geojson']&&c.source?.id==='mapterhorn'
    &&status?.state==='unavailable'&&status.reason==='no-provider'&&contains(status.coverageBounds,c.bounds)
    &&![[ -139,48,-110,60 ],[138,-29.5,155,-9],[140.9,-37.6,154,-28.15]].some(bounds=>contains(bounds,c.bounds)))return true;
  if(!c.files?.['water.geojson']||water?.file!=='water.geojson'||!contains(water.coverageBounds,c.bounds))return false;
  if(contains([-139,48,-110,60],c.bounds)) {
    if(Object.hasOwn(water,'tileCoverage')) {
      try {
        checkedCanadianTileCoverage(water.tileCoverage,water.coverageBounds);
        return water.completeQuery===true&&Number.isInteger(water.featureCount)&&water.featureCount>=0;
      }catch{return false;}
    }
    const proof=water.jurisdiction;
    const urls={bc:'https://delivery.maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_legal_admin_boundaries/MapServer/25',
      ab:'https://geospatial.alberta.ca/titan/rest/services/boundary/goa_administrative_area/MapServer/0'};
    if(proof?.complete!==true||!['bc','ab'].includes(proof.provider)||proof.spatialRel!=='esriSpatialRelWithin'
      ||proof.url!==urls[proof.provider]||!contains(proof.queryBounds,water.coverageBounds)||!Number.isInteger(proof.count)||proof.count<=0
      ||!Array.isArray(proof.objectIds)||proof.objectIds.length!==proof.count
      ||!proof.objectIds.every(Number.isInteger)||new Set(proof.objectIds).size!==proof.count)return false;
  }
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
function demChoice(value='auto') {
  if(!['auto','mapterhorn','nsw-5m','nsw-lidar'].includes(value))throw error('Choose Automatic, Mapterhorn, NSW 5 m, or NSW LiDAR terrain');
  return value;
}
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
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['caseId','segments','marginMetres','bounds','demSource','refreshSources'].includes(k))
    ||typeof value.caseId!=='string'||!Array.isArray(value.segments)||!value.segments.length||value.segments.length>50)throw error('Invalid coverage request');
  const c=snapshot?.case,directory=snapshot?.directory;
  if(!c||c.id!==value.caseId||!directory)throw error('Study not found',404);
  const originalSource=c.demSource??(c.source?.id==='mapterhorn'?'mapterhorn':'auto');
  if(value.refreshSources!==undefined&&typeof value.refreshSources!=='boolean')throw error('Refresh sources must be true or false');
  const refreshSources=value.refreshSources===true;
  if(refreshSources&&(Object.hasOwn(value,'bounds')||Object.hasOwn(value,'demSource')))
    throw error('Save terrain area and source changes before refreshing basemap tiles');
  if(refreshSources&&c.waterCoverage?.state==='unavailable'&&c.waterCoverage?.reason==='no-provider')
    throw error('No mapped-water source is configured for this study',409);
  const demSource=demChoice(value.demSource??originalSource),sourceChanged=demSource!==originalSource;
  const marginMetres=value.marginMetres??500;
  if(!Number.isInteger(marginMetres)||marginMetres<100||marginMetres>2000)throw error('Terrain margin must be 100–2,000 metres');
  const endpoint=c.kind==='endpoints',ranges=[],requiredPoints=[];
  for(const s of value.segments) {
    if(!s||typeof s!=='object'||Array.isArray(s)||Object.keys(s).some(k=>!(endpoint?['endpoints','waypoints']:['start','end','endpoints','waypoints']).includes(k)))throw error('Invalid coverage section');
    if(endpoint||s.endpoints!==undefined) {
      if(!s.endpoints||Object.keys(s.endpoints).sort().join(',')!=='end,start'||!point(s.endpoints.start)||!point(s.endpoints.end))throw error('Invalid coverage endpoints');
      requiredPoints.push([...s.endpoints.start],[...s.endpoints.end]);
    }
    if(!endpoint) {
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
  if(refreshSources&&!terrainReady)throw error('The selected anchors need prepared terrain before refreshing basemap tiles',409);
  if(requestedBounds)bounds=[Math.min(c.bounds[0],requestedBounds[0]),Math.min(c.bounds[1],requestedBounds[1]),Math.max(c.bounds[2],requestedBounds[2]),Math.max(c.bounds[3],requestedBounds[3])];
  else if(!refreshSources&&!terrainReady) {
    const pBounds=points.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[Infinity,Infinity,-Infinity,-Infinity]);
    const latitude=(pBounds[1]+pBounds[3])/2,dy=marginMetres/111195,dx=dy/Math.cos(latitude*Math.PI/180);
    bounds=[Math.min(bounds[0],pBounds[0]-dx),Math.min(bounds[1],pBounds[1]-dy),Math.max(bounds[2],pBounds[2]+dx),Math.max(bounds[3],pBounds[3]+dy)];
    if(bounds[0]<-180||bounds[2]>180||bounds[1]<=-85.051129||bounds[3]>=85.051129)throw error('Coverage region exceeds the map coordinate limits');
  }
  const identity=sourceIdentity(c);
  if(!identity)throw error('Study has no verified original source identity',409);
  const choice={...(demSource!=='auto'?{demSource}:{}),...(refreshSources?{refreshSources:true}:{})};
  const request={mode:'coverage',targetCaseId:c.id,title:c.title,kind:endpoint?'endpoints':'recording',marginMetres,bounds,ranges:merged,requiredPoints:unique,sourceIdentity:identity,...(explicitChoice?{requestedBounds}:{}),...choice};
  const fingerprint=digest({caseId:c.id,sourceIdentity:identity,ranges:merged,requiredPoints:unique,marginMetres,...(explicitChoice?{bounds:requestedBounds}:{}),...choice});
  return {request,fingerprint,ready:!refreshSources&&!sourceChanged&&terrainReady&&waterReady&&(!requestedBounds||contains(c.bounds,requestedBounds))&&(!explicitChoice||JSON.stringify(requestedBounds)===JSON.stringify(c.requestedBounds??null))};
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
function linkedSources(directory, entries=new Map()) {
  let children;
  try {
    if(fs.realpathSync(directory)!==directory)throw error('Unexpected source directory link',503);
    children=fs.readdirSync(directory,{withFileTypes:true});
  }catch(e){if(e.code==='ENOENT')return entries;throw e;}
  for(const child of children){
    const file=path.join(directory,child.name);
    if(child.isDirectory())linkedSources(file,entries);
    else if(child.isFile()){
      let stat;try{stat=fs.lstatSync(file,{bigint:true});}catch(e){if(e.code==='ENOENT')continue;throw e;}
      if(stat.isFile()&&stat.nlink>1n)entries.set(`${stat.dev}:${stat.ino}`,{key:`${stat.dev}:${stat.ino}`,bytes:Number(stat.size)});
    }
  }
  return entries;
}
function validateRequest(value,{maxGpxBytes=MAX_GPX_IMPORT_BYTES,allowPortable=false,defaultDemSource='auto'}={}) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['title','gpx','endpoints','waypoints','marginMetres','bounds','demSource',...(allowPortable?['portableReview']:[])].includes(k)))throw error('Invalid study request');
  const demSource=demChoice(value.demSource===undefined?defaultDemSource:value.demSource);
  if(typeof value.title!=='string'||!value.title.trim()||value.title.length>160)throw error('Give the study a name of up to 160 characters');
  const recording=Object.hasOwn(value,'gpx'),endpoints=Object.hasOwn(value,'endpoints');
  if(recording===endpoints)throw error('Provide either a GPX recording or start and end coordinates');
  const marginMetres=value.marginMetres??500;
  if(!Number.isInteger(marginMetres)||marginMetres<100||marginMetres>2000)throw error('Terrain margin must be 100–2,000 metres');
  if(recording&&(typeof value.gpx!=='string'||!value.gpx.trim()))throw error('Provide a GPX recording.');
  if(recording&&Buffer.byteLength(value.gpx)>maxGpxBytes)throw error(GPX_IMPORT_SIZE_ERROR,413);
  if(recording&&/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value.gpx))throw error('Invalid GPX text encoding.');
  if(value.waypoints!==undefined&&(recording||!Array.isArray(value.waypoints)||value.waypoints.length>20||!value.waypoints.every(point)))throw error('Use up to 20 valid intermediate route points');
  if(endpoints) {
    const p=value.endpoints;
    if(!p||typeof p!=='object'||Object.keys(p).sort().join(',')!=='end,start'||!['start','end'].every(k=>
      Array.isArray(p[k])&&p[k].length===2&&p[k].every(Number.isFinite)&&Math.abs(p[k][0])<=180&&Math.abs(p[k][1])<85.051129))throw error('Start and end must be valid longitude, latitude coordinates');
    if(p.start[0]===p.end[0]&&p.start[1]===p.end[1])throw error('Choose different start and end coordinates');
  }
  const bounds=value.bounds==null?null:explicitBounds(value.bounds,recording?[]:[value.endpoints.start,...value.waypoints||[],value.endpoints.end]);
  let portableReview;
  if(value.portableReview!==undefined) {
    const input=value.portableReview,fullPointCount=input?.fullPointCount;
    if(!bounds||!Number.isInteger(fullPointCount)||fullPointCount<0||fullPointCount>200000||recording&&fullPointCount<2)
      throw error('The portable study has invalid terrain bounds or recording size.');
    if(Buffer.byteLength(JSON.stringify(input))>MAX_PORTABLE_REVIEW_BYTES)throw error('The editable study exceeds 5 MiB.',413);
    try{portableReview=validatePortableReview(input,{kind:recording?'recording':'endpoints',bounds,fullPointCount,endpoints:value.endpoints});}
    catch(e){throw error(e.message);}
  }
  return {title:value.title.trim(),kind:recording?'recording':'endpoints',marginMetres,...(portableReview?{portableReview}:{}),...(bounds?{bounds}:{}),...(demSource!=='auto'?{demSource}:{}),
    ...(recording?{gpx:value.gpx}:{endpoints:{start:[...value.endpoints.start],end:[...value.endpoints.end]},...(value.waypoints?.length?{waypoints:value.waypoints.map(p=>[...p])}:{})})};
}

function defaultRunner({jobDir,basePack,workerScript,fetcherDir,studiesDir,studyCacheDir,maxRetainedBytes,minFreeBytes,signal}) {
  return new Promise((resolve,reject)=>{
    const args=['-u',workerScript,'--job-dir',jobDir,'--base-pack',basePack,'--studies-dir',studiesDir];
    if(fetcherDir)args.push('--fetcher-dir',fetcherDir);
    const child=spawn('python3',args,{env:{...process.env,QTOPO_STUDY_CACHE_DIR:studyCacheDir,REVIEW_STUDIES_MAX_BYTES:String(maxRetainedBytes),REVIEW_STUDIES_MIN_FREE_BYTES:String(minFreeBytes)},stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
    const log=fs.openSync(path.join(jobDir,'worker.log'),'a',0o600);
    let written=0;
    const record=chunk=>{if(written>=1024**2)return;const kept=chunk.subarray(0,1024**2-written);written+=kept.length;fs.writeSync(log,kept);};
    child.stdout.on('data',record);child.stderr.on('data',record);
    const lease=path.join(jobDir,'worker-process.json');let killTimer,spawnError;
    child.once('spawn',()=>{
      try{if(process.platform!=='win32')atomicJson(lease,{pid:child.pid,identity:processIdentity(child.pid)});}
      catch(e){spawnError=e;stop();}
    });
    const stop=()=>{
      try {if(process.platform!=='win32'&&child.pid)process.kill(-child.pid,'SIGTERM');else child.kill('SIGTERM');}catch {}
      if(!killTimer){killTimer=setTimeout(()=>{try{if(process.platform!=='win32'&&child.pid)process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL');}catch{}},2000);killTimer.unref?.();}
    };
    signal.addEventListener('abort',stop,{once:true});
    if(signal.aborted)stop();
    child.once('error',e=>{spawnError=e;});
    child.once('close',async code=>{
      signal.removeEventListener('abort',stop);clearTimeout(killTimer);fs.closeSync(log);
      try {
        if(child.pid&&process.platform!=='win32')await settleProcessGroup(child.pid);
        fs.rmSync(lease,{force:true});
        if(spawnError)reject(spawnError);else resolve(code);
      }catch(e){reject(e);}
    });
  });
}

async function retainStudySources({jobDir,studyCacheDir}) {
  await runFile('python3',[path.join(__dirname,'study_source_pool.py'),'--pool',studyCacheDir,'--adopt-study',jobDir],
    {env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:10*60*1000,maxBuffer:128*1024});
}

function processIdentity(pid) {
  if(process.platform==='linux')try{
    const stat=fs.readFileSync(`/proc/${pid}/stat`,'utf8'),fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
    return createHash('sha256').update(fields[19]+':'+fs.readFileSync(`/proc/${pid}/cmdline`)).digest('hex');
  }catch{return null;}
  const result=spawnSync('ps',['-p',String(pid),'-o','lstart=','-o','command='],{encoding:'utf8',env:{...process.env,LC_ALL:'C'},timeout:5000});
  if(result.status!==0||!result.stdout?.trim())return null;
  return createHash('sha256').update(result.stdout.trim()).digest('hex');
}
function groupExists(pid) {
  try{process.kill(-pid,0);}catch(e){if(e.code==='ESRCH')return false;throw e;}
  if(process.platform!=='linux')return true;
  // A container's PID 1 may retain reparented zombies. They cannot hold files
  // open or write anything; only live members keep the deletion barrier open.
  for(const entry of fs.readdirSync('/proc'))if(/^\d+$/.test(entry)) {
    try {
      const stat=fs.readFileSync(`/proc/${entry}/stat`,'utf8'),fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
      if(Number(fields[2])===pid&&!['Z','X'].includes(fields[0]))return true;
    }catch(e){if(!['ENOENT','ESRCH'].includes(e.code))throw e;}
  }
  return false;
}
async function settleProcessGroup(pid) {
  if(!groupExists(pid))return;
  const signal=name=>{try{process.kill(-pid,name);}catch(e){if(e.code!=='ESRCH')throw e;}};
  signal('SIGTERM');const start=Date.now();let killed=false;
  while(groupExists(pid)) {
    if(Date.now()-start>2000&&!killed){signal('SIGKILL');killed=true;}
    if(Date.now()-start>5000)throw new Error('Study worker has not stopped; file cleanup is pending');
    await new Promise(resolve=>setTimeout(resolve,25));
  }
}
async function settleSavedWorker(directory) {
  let stat;try{stat=fs.lstatSync(directory);}catch(e){if(e.code==='ENOENT')return;throw e;}
  if(stat.isSymbolicLink()||!stat.isDirectory())throw new Error('Unexpected study directory; file cleanup is pending');
  const file=path.join(directory,'worker-process.json');
  if(!fs.existsSync(file))return;
  if(process.platform==='win32'||fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>4096)throw new Error('Study worker ownership could not be verified; file cleanup is pending');
  const lease=readJson(file);
  if(!Number.isSafeInteger(lease.pid)||lease.pid<2)throw new Error('Invalid study worker identity');
  if(groupExists(lease.pid)) {
    if(!lease.identity||processIdentity(lease.pid)!==lease.identity)throw new Error('Study worker ownership could not be verified; file cleanup is pending');
    await settleProcessGroup(lease.pid);
  }
  fs.unlinkSync(file);
}

function hasProvisionedNswLidar() {
  const file=process.env.NSW_ROUTING_LIDAR_TIF||'';
  if(!path.isAbsolute(file)||!/^\d{4}-\d{2}-\d{2}$/.test(process.env.NSW_ROUTING_LIDAR_EXTRACTED||''))return false;
  try{return fs.statSync(file,{throwIfNoEntry:false})?.isFile()??false;}catch{return false;}
}
function createStudyJobs({studiesDir,basePack,workerScript=path.join(__dirname,'prepare-route-study.py'),fetcherDir,studyCacheDir=path.join(path.dirname(studiesDir),'study-cache'),
  maxRetainedBytes=20*GiB,minFreeBytes=5*GiB,maxStudies=50,onReady=()=>{},onDelete=()=>{},onStorageChanged=()=>{},admitRawStudyBytes=()=>true,runner=defaultRunner,retainSources=retainStudySources,
  statfs=directory=>fs.statfsSync(directory),initialCaseCount=0,initialCaseIds=[],getCaseSnapshot=()=>null,maxCoverageJobs=200,onRelease=()=>{},setStudySources=()=>true}) {
  if(!Number.isSafeInteger(maxRetainedBytes)||maxRetainedBytes<1||!Number.isSafeInteger(minFreeBytes)||minFreeBytes<0)throw new Error('Invalid study storage limits');
  fs.mkdirSync(studiesDir,{recursive:true,mode:0o700});
  const root=fs.realpathSync(studiesDir),jobs=new Map(),queue=[],deleted=new Map();
  const deletedFile=path.join(root,'deleted-studies.json');
  if(fs.existsSync(deletedFile)) {
    if(fs.lstatSync(deletedFile).isSymbolicLink()||fs.statSync(deletedFile).size>2*1024**2)throw new Error('Invalid deleted-study index');
    const saved=readJson(deletedFile);
    if(![1,2].includes(saved.version)||!Array.isArray(saved.studies)||saved.studies.length>5000)throw new Error('Invalid deleted-study index');
    for(const item of saved.studies) {
      if(!item||!(/^[a-z0-9-]{1,100}$/).test(item.id))throw new Error('Invalid deleted-study entry');
      if(saved.version===1) {
        if(typeof item.title!=='string'||item.title.length>160||typeof item.deletedAt!=='string')throw new Error('Invalid deleted-study entry');
        deleted.set(item.id,{id:item.id,state:'legacy'});
      }else {
        if(!['legacy','pending','complete','error'].includes(item.state)||(item.jobs!==undefined&&(!Array.isArray(item.jobs)||item.jobs.length>maxCoverageJobs+1||!item.jobs.every(id=>ID.test(id)))))throw new Error('Invalid permanent-deletion entry');
        deleted.set(item.id,{id:item.id,state:item.state,...(item.jobs?{jobs:[...new Set(item.jobs)]}:{})});
      }
    }
  }
  const deletedJobIds=new Set([...deleted.values()].flatMap(item=>item.jobs||[]));
  const deletedCase=job=>!!job&&(deleted.has(job.targetCaseId||job.id)||deletedJobIds.has(job.id));
  const saveDeleted=()=>atomicJson(deletedFile,{version:2,studies:[...deleted.values()]});
  let active=null,closed=false,deleting=0,deletionTail=Promise.resolve();
  const deletions=new Map();
  const baseCount=()=>initialCaseIds.length?initialCaseIds.filter(id=>!deleted.has(id)).length:initialCaseCount;
  const jobDir=id=>path.join(root,id);
  const retainedFileBytes=(id,name)=>{
    const file=fs.lstatSync(path.join(jobDir(id),name),{throwIfNoEntry:false});
    return file?.isFile()?file.size:0;
  };
  const retainedRawBytes=id=>retainedFileBytes(id,'original.gpx')+retainedFileBytes(id,'portable-review.json');
  const checkRawAllowance=(owner,bytes)=>{
    if(owner&&bytes&&!admitRawStudyBytes(owner,bytes))
      throw error('Not enough storage for this study import. Release study cache or delete an import before trying again.',507);
  };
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
      for(const key of ['completed','total','downloadedBytes','reusedBytes','activeDownloads','downloadWorkers','processingWorkers','reused','retries','missingChunks'])if(Number.isFinite(p[key])&&p[key]>=0)out[key]=p[key];
      if(['tiles','layers','chunks','sources'].includes(p.unit))out.unit=p.unit;
      if(Array.isArray(p.chunks)&&p.chunks.length<=4096&&p.chunks.every(c=>Number.isInteger(c.id)&&c.id>=0
        &&['queued','downloading','ready','unavailable','error'].includes(c.state)&&Array.isArray(c.bounds)&&c.bounds.length===4
        &&c.bounds.every(Number.isFinite)&&point(c.bounds.slice(0,2))&&point(c.bounds.slice(2))&&c.bounds[0]<c.bounds[2]&&c.bounds[1]<c.bounds[3]))
        out.chunks=p.chunks.map(c=>({id:c.id,bounds:c.bounds,state:c.state}));
      return out;
    }catch{return {};}
  }
  function summary(job) {
    return {id:job.id,title:job.title,kind:job.kind,state:job.state,phase:job.phase,message:clean(job.message),
      ...(job.mode==='coverage'?{mode:'coverage',caseId:job.targetCaseId,requestFingerprint:job.fingerprint,...(job.refreshSources?{refreshSources:true}:{})}:{}),
      createdAt:job.createdAt,updatedAt:job.updatedAt,...(job.state==='running'?safeProgress(job):{display:safeProgress(job).display}),...(job.state==='ready'||job.routingReady?{routingReady:true,caseId:job.targetCaseId||job.id,assetRevision:job.assetRevision||job.id,displayRevision:job.displayRevision}:{})};
  }
  const logicalStudy=job=>job.targetCaseId||job.id;
  const releasedStudy=job=>jobs.get(logicalStudy(job))?.state==='released';
  function sourceDescriptors(id,candidate,restoring=false){
    const sources=new Map();
    for(const job of jobs.values()){
      if(logicalStudy(job)!==id||deletedCase(job)||releasedStudy(job)||(!restoring&&!job.published&&job!==candidate))continue;
      for(const name of ['terrain','water','revisions'])linkedSources(path.join(jobDir(job.id),name),sources);
    }
    return [...sources.values()];
  }
  function discardCache(job){
    const directory=jobDir(job.id);
    if(fs.realpathSync(directory)!==directory)throw error('Unexpected study directory',503);
    for(const name of ['terrain','water','output','preparing','revisions','progress.json','worker.log'])
      fs.rmSync(path.join(directory,name),{force:true,recursive:true});
  }
  function preserveRecipe(job,snapshot) {
    const directory=jobDir(job.id), file=path.join(directory,'request.json'), request=readJson(file);
    if(!snapshot)return;
    const current=snapshot.case, raw=path.join(directory,'original.gpx');
    const updated={...request,bounds:current.requestedBounds||current.bounds};
    const currentChoice=current.demSource??(current.source?.id==='mapterhorn'?'mapterhorn':'auto');
    if(currentChoice!=='auto')updated.demSource=currentChoice;
    else delete updated.demSource;
    if(job.kind==='endpoints')updated.endpoints||=current.endpoints;
    if(job.kind==='recording'&&!fs.existsSync(raw)){
      const track=path.join(snapshot.directory,'full-route.json');
      const proof=current.files?.['full-route.json'];
      if(!proof||fs.realpathSync(track)!==track||fs.statSync(track).size!==proof.bytes||proof.bytes>LEGACY_RECORDING_BYTES)throw error('The original recording could not be preserved. Cache was not released.',409);
      const data=fs.readFileSync(track);
      if(createHash('sha256').update(data).digest('hex')!==proof.sha256)throw error('The original recording could not be verified. Cache was not released.',409);
      const {points,gaps}=JSON.parse(data);
      if(!Array.isArray(points)||points.length<2||!points.every(point)||!Array.isArray(gaps))throw error('The original recording is not valid. Cache was not released.',409);
      const breaks=new Set(gaps.map(gap=>gap.afterIndex));
      const parts=['<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="QTopo"><trk><trkseg>'];
      for(const [index,[lon,lat]] of points.entries()){
        parts.push('<trkpt lat="'+lat+'" lon="'+lon+'"/>');
        if(breaks.has(index)&&index<points.length-1)parts.push('</trkseg><trkseg>');
      }
      parts.push('</trkseg></trk></gpx>');
      const gpx=parts.join('');
      const bytes=Buffer.byteLength(gpx);
      if(bytes>LEGACY_RECORDING_BYTES)throw error('The recovered recording is too large. Cache was not released.',409);
      checkRawAllowance(job.owner,bytes);
      guard(bytes);
      fs.writeFileSync(raw,gpx,{flag:'wx',mode:0o600});
      job.rawGpxBytes=retainedRawBytes(job.id);
    }
    if(job.kind==='endpoints'&&!(point(updated.endpoints?.start)&&point(updated.endpoints?.end)))throw error('The original endpoints could not be preserved. Cache was not released.',409);
    atomicJson(file,updated);
  }
  function finishRelease(job){
    for(const revision of [...jobs.values()]){
      if(revision.targetCaseId!==job.id)continue;
      if(fs.realpathSync(jobDir(revision.id))!==jobDir(revision.id))throw error('Unexpected revision directory',503);
      fs.rmSync(jobDir(revision.id),{recursive:true,force:true});jobs.delete(revision.id);
    }
    discardCache(job);onStorageChanged();
  }
  function publish(job,{restoring=false,requireInputProof=false}={}) {
    if(deletedCase(job)||releasedStudy(job))return;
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
    const id=logicalStudy(job);
    c.displayRevision=displayRevision;
    const current=getCaseSnapshot(job.targetCaseId||job.id)?.case,currentJob=jobs.get(current?.assetRevision)||[...jobs.values()].find(item=>item.assetRevision&&item.assetRevision===current?.assetRevision);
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
      const value={...c,assetRevision:job.assetRevision||job.id};
      if(original.userStudy)value.userStudy=true;else delete value.userStudy;
      if(!restoring&&!setStudySources(id,sourceDescriptors(id,job)))throw error('Saved-study cache allowance reached. Release another study’s cache or ask the administrator to raise your limit.',507);
      if(!superseded)onReady(value,output,{replace:true});
    }else {
      if(!restoring&&!setStudySources(id,sourceDescriptors(id,job)))throw error('Saved-study cache allowance reached. Release another study’s cache or ask the administrator to raise your limit.',507);
      if(!superseded)onReady({...c,userStudy:true,assetRevision:job.assetRevision||job.id},output,{replace:!!job.published});
    }
    job.published=displayRevision;set(job,{routingReady:true,displayRevision});
  }
  async function drain() {
    if(closed||deleting||active||!queue.length)return;
    const job=jobs.get(queue.shift());
    if(!job||deletedCase(job)||job.state!=='queued'){setImmediate(drain);return;}
    const controller=new AbortController();
    let settled;active={id:job.id,controller,settled:new Promise(resolve=>{settled=resolve;})};
    let timeout,publicationTimer;
    try {
      guard();
      if(job.mode==='coverage'&&!fs.existsSync(path.join(jobDir(job.id),'output'))) {
        const snapshot=getCaseSnapshot(job.targetCaseId),file=path.join(jobDir(job.id),'request.json'),request=readJson(file);
        if(!snapshot||sourceIdentity(snapshot.case)!==request.sourceIdentity)throw new Error('Original study changed before queued coverage preparation');
        const a=request.bounds,b=snapshot.case.bounds;
        if(request.refreshSources){
          request.bounds=[...b];
          const source=snapshot.case.demSource??(snapshot.case.source?.id==='mapterhorn'?'mapterhorn':'auto');
          if(source!=='auto')request.demSource=source;else delete request.demSource;
        }else request.bounds=[Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];
        atomicJson(file,request);atomicJson(path.join(jobDir(job.id),'input-case.json'),snapshot);
      }
      set(job,{state:'running',phase:'preparing',message:'Preparing terrain…'});
      timeout=setTimeout(()=>controller.abort(),2*60*60*1000);timeout.unref?.();
      // The Python worker publishes checked numeric terrain and water before
      // building optional display layers. Register each completed asset once.
      publicationTimer=setInterval(()=>{
        if(closed||deletedCase(job)||controller.signal.aborted||jobs.get(logicalStudy(job))?.owner)return;
        if(safeProgress(job).phase==='display')try{publish(job,{requireInputProof:true});}catch{/* Validate again at the next atomic publication. */}
      },500);publicationTimer.unref?.();
      const code=await runner({jobDir:jobDir(job.id),basePack,workerScript,fetcherDir,studiesDir:root,studyCacheDir,maxRetainedBytes,minFreeBytes,signal:controller.signal});
      if(deletedCase(job))return;
      if(closed||controller.signal.aborted)throw new Error(closed?'Preparation was interrupted. Retry to continue.':'Preparation exceeded two hours. Retry to continue.');
      if(code!==0){if(!jobs.get(logicalStudy(job))?.owner)try{publish(job,{requireInputProof:true});}catch{}throw new Error(safeProgress(job).message||'Terrain preparation failed. Retry to continue.');}
      guard();
      publish(job);
      set(job,{state:'ready',phase:'ready',message:'Terrain ready'});
    } catch(e) {
      if(!closed&&!deletedCase(job)&&!job.published&&jobs.get(logicalStudy(job))?.owner){
        try{discardCache(job);setStudySources(logicalStudy(job),sourceDescriptors(logicalStudy(job)));}catch{/* The existing disk guard still applies. */}
      }
      if(!closed&&!deletedCase(job)&&job.state!=='cancelled')set(job,{state:'error',phase:'error',message:clean(e.message)});
    } finally {
      clearTimeout(timeout);clearInterval(publicationTimer);active=null;settled();
      onStorageChanged();
      if(!closed)setImmediate(drain);
    }
  }
  function removalDirectory(id,caseId) {
    const directory=jobDir(id);
    let stat;try{stat=fs.lstatSync(directory);}catch(e){if(e.code==='ENOENT')return null;throw e;}
    if(fs.realpathSync(root)!==root||stat.isSymbolicLink()||!stat.isDirectory())throw new Error('Unexpected study directory; file cleanup is pending');
    // Never follow source paths recorded in input-case.json. Only remove a
    // direct job directory whose own request establishes this case identity.
    let request;
    try{request=readJson(path.join(directory,'request.json'));}catch(e){if(e.code!=='ENOENT'&&id!==caseId)throw new Error('Study revision ownership could not be verified');}
    if(request&&(request.id!==id||(request.targetCaseId||request.id)!==caseId))throw new Error('Study revision ownership could not be verified');
    return directory;
  }
  function scheduleRemoval(item) {
    if(deletions.has(item.id))return deletions.get(item.id);
    item.state='pending';
    deleting++;
    const operation=deletionTail.catch(()=>{}).then(async()=>{
      // All preparations may read another study as a terrain donor. Pause new
      // readers, stop this study's own worker, and let an unrelated reader settle.
      const running=active;
      if(running&&deletedCase(jobs.get(running.id)))running.controller.abort(Object.assign(new Error('Study permanently deleted'),{studyDeleted:true}));
      if(running)await running.settled;
      // A process interrupted during an earlier server lifetime must also be
      // settled before its files (or a terrain donor) can be unlinked.
      for(const job of jobs.values())await settleSavedWorker(jobDir(job.id));
      const directories=(item.jobs||[]).map(id=>[id,removalDirectory(id,item.id)]);
      // Retain verified raw inputs from older studies before deleting their
      // owner links. A failed adoption leaves every job directory retryable.
      for(const [,directory]of directories)if(directory)await retainSources({jobDir:directory,studyCacheDir});
      for(const [id,directory]of directories) {
        if(directory)await fs.promises.rm(directory,{recursive:true,force:true});
        jobs.delete(id);
      }
      item.state='complete';delete item.jobs;saveDeleted();
      onStorageChanged();
      return {id:item.id,deleted:true,permanent:true,pending:false};
    }).catch(e=>{
      item.state='error';try{saveDeleted();}catch{}
      throw error('Study is removed, but its file cleanup failed. Repeat deletion to retry cleanup.',503);
    });
    deletionTail=operation;
    const finish=()=>{deleting--;deletions.delete(item.id);if(!closed)setImmediate(drain);};
    operation.then(finish,finish);
    // Startup cleanup has no HTTP caller; retain its failure in the journal.
    operation.catch(()=>{});deletions.set(item.id,operation);return operation;
  }
  function deletionCleanup() {
    const pending=[...deleted.values()].filter(item=>item.state==='pending').length,failed=[...deleted.values()].filter(item=>item.state==='error').length;
    return {pending,failed,...(failed?{message:'A removed study still has files awaiting cleanup. Retry file cleanup to finish removal.'}:{})};
  }
  const saved=[];
  for(const entry of fs.readdirSync(root,{withFileTypes:true})) {
    if(!ID.test(entry.name))continue;
    if(!entry.isDirectory()||entry.isSymbolicLink())throw new Error('Unexpected study storage entry');
    try {
      const request=readJson(path.join(jobDir(entry.name),'request.json'));
      const status=readJson(path.join(jobDir(entry.name),'status.json'));
      if(request.id!==entry.name||status.id!==entry.name||!['recording','endpoints'].includes(request.kind))throw new Error('Invalid persisted study');
      const job={id:entry.name,title:request.title,kind:request.kind,owner:status.owner||null,guestProof:status.guestProof,importProjectId:status.importProjectId||null,state:status.state,phase:status.phase,message:status.message,createdAt:status.createdAt,updatedAt:status.updatedAt,waterRequired:status.waterRequired===true,...(typeof status.assetRevision==='string'&&ID.test(status.assetRevision)?{assetRevision:status.assetRevision}:{}),
        ...(request.mode==='coverage'?{mode:'coverage',targetCaseId:request.targetCaseId,sourceIdentity:request.sourceIdentity,fingerprint:status.fingerprint,...(request.refreshSources===true?{refreshSources:true}:{})}:{})};
      if(job.owner&&!job.targetCaseId)job.rawGpxBytes=retainedRawBytes(job.id);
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
  for(const item of deleted.values())onDelete(item.id);
  for(const job of saved)if(job.state==='released'&&!deletedCase(job))try{finishRelease(job);}catch{/* Retrying release/rebuild will finish cleanup. */}
  for(const job of saved) {
    if(deletedCase(job)||releasedStudy(job))continue;
    if(job.state==='ready') {
      try{publish(job,{restoring:true});}catch(e){set(job,{state:'error',phase:'error',message:`Prepared study could not be loaded: ${clean(e.message)}`});}
    }else if(job.state==='cancelled')continue;
    else if(fs.existsSync(path.join(jobDir(job.id),'output','case.json'))&&!deletedCase(job)) {
      try{publish(job,{restoring:true,requireInputProof:true});if(job.state!=='error'){set(job,{state:'queued',phase:'display',message:'Resuming background display preparation'});queue.push(job.id);setImmediate(drain);}}
      catch{set(job,{state:'error',phase:'error',message:'Preparation was interrupted. Retry to continue.'});}
    }else if(job.state!=='error')set(job,{state:'error',phase:'error',message:'Preparation was interrupted. Retry to continue.'});
  }
  for(const item of deleted.values())if(['pending','error'].includes(item.state))scheduleRemoval(item);
  return {
    cacheStudyIds(){return [...new Set([...jobs.values()].filter(job=>!deletedCase(job)&&!releasedStudy(job)).map(job=>job.targetCaseId||job.id))];},
    isLiveCacheStudy(id){return [...jobs.values()].some(job=>!deletedCase(job)&&!releasedStudy(job)&&logicalStudy(job)===id);},
    ownerOf(id){const job=jobs.get(id);return jobs.get(job?.targetCaseId||id)?.owner||null;},
    importProjectFor(id){return jobs.get(id)?.importProjectId||null;},
    hasPortableReview(id){return !deleted.has(id)&&!!retainedFileBytes(id,'portable-review.json');},
    portableReview(id,c) {
      if(!c||!this.hasPortableReview(id))throw error('Portable study not found',404);
      return validatePortableReview(readJson(path.join(jobDir(id),'portable-review.json')),c);
    },
    temporarilyHiddenStudies(username){return [...jobs.values()].filter(job=>job.owner===username&&!job.targetCaseId&&!deletedCase(job)
      &&(job.state==='released'||(job.assetRevision&&!job.published))).map(job=>job.id);},
    ownedStudies(username){return [...jobs.values()].filter(job=>job.owner===username&&!job.targetCaseId&&!deletedCase(job)).map(summary);},
    rawStudyUsage(username){
      const studies=typeof username==='string'&&username?[...jobs.values()]
        .filter(job=>job.owner===username&&!job.targetCaseId&&!deletedCase(job)&&job.rawGpxBytes>0)
        .map(({id,rawGpxBytes:bytes})=>({id,bytes})):[];
      return {usedBytes:studies.reduce((total,{bytes})=>total+bytes,0),studies};
    },
    restoreStudySources(){
      const activeIds=new Set([...jobs.values()].filter(job=>!deletedCase(job)&&!releasedStudy(job)&&(job.published||(!job.targetCaseId&&job.owner))).map(logicalStudy));
      for(const id of activeIds)setStudySources(id,sourceDescriptors(id,null,true),{restore:true});
    },
    releaseCache(id,username){
      const job=jobs.get(id);
      if(!job||job.owner!==username||job.targetCaseId||deletedCase(job))throw error('Saved study not found',404);
      if(active||deleting||[...jobs.values()].some(j=>logicalStudy(j)===id&&j.state==='queued'))throw error('Wait for terrain preparation or cleanup to finish before releasing cache.',409);
      if(job.state!=='released'){
        if(!job.published)throw error('Prepare this study before releasing its cache.',409);
        preserveRecipe(job,getCaseSnapshot(id));
        set(job,{state:'released',phase:'released',message:'Terrain cache released',routingReady:false,displayRevision:undefined,published:undefined});
      }
      onRelease(id);finishRelease(job);return summary(job);
    },
    rebuildCache(id,username){
      const job=jobs.get(id);
      if(!job||job.owner!==username||job.targetCaseId||deletedCase(job))throw error('Saved study not found',404);
      if(job.state!=='released')return this.retry(id);
      guard();finishRelease(job);
      set(job,{state:'queued',phase:'queued',message:'Waiting to download terrain',waterRequired:true,assetRevision:"study-"+randomUUID()});
      queue.push(job.id);setImmediate(drain);return summary(job);
    },
    copyPrepared(id,owner,{demo=null}={}) {
      if(closed)throw error('Study preparation is stopping',503);
      const source=getCaseSnapshot(id);
      if(!source||deleted.has(id))throw error('Prepared study not found',404);
      const c=source.case;
      if(!c.files?.['hillshade.png']||!c.files?.['contours.mbtiles'])throw error('Wait for this study’s hillshade and contours to finish before making a copy.',409);
      if([...jobs.values()].filter(j=>j.mode!=='coverage'&&!deletedCase(j)).length+baseCount()>=maxStudies)throw error('This viewer supports up to 50 studies',409);
      const copyId=`study-${randomUUID()}`,directory=jobDir(copyId),output=path.join(directory,'output');
      const {publicDemo:_publicDemo,...sourceCase}=c;
      const copy=demo?makeDemoCase(c,copyId,demo.title):{...sourceCase,id:copyId,kind:c.kind||'recording',assetRevision:copyId,userStudy:true};
      const names=Object.keys(copy.files).filter(n=>/^[a-z0-9._-]+$/.test(n));
      const sourceAsset=name=>{
        const from=path.join(source.directory,name);
        if(fs.realpathSync(from)!==from||!fs.statSync(from).isFile())throw error('Invalid prepared study asset',409);
        return from;
      };
      const snapshot=demo&&JSON.stringify(demo.snapshot);
      if(snapshot)copy.demoSnapshot=proof(snapshot);else delete copy.demoSnapshot;
      const originalProof=c.files?.['full-route.json'];
      let recording;
      if(demo&&copy.kind==='recording'){
        const from=sourceAsset('full-route.json');
        if(!originalProof||fs.statSync(from).size!==originalProof.bytes||originalProof.bytes>32*1024**2)throw error('Invalid prepared recording',409);
        const bytes=fs.readFileSync(from);
        if(proof(bytes).sha256!==originalProof.sha256)throw error('Prepared recording failed verification',409);
        recording=demoRecording(JSON.parse(bytes),demo.title,c.fullPointCount);
        for(const [name,data] of Object.entries(recording))copy.files[name]=proof(data);
        copy.recorded.sourceSha256=copy.files['full-route.json'].sha256;
      }
      const copyBytes=Object.values(copy.files).reduce((sum,file)=>sum+(file?.bytes||0),0)+(snapshot?Buffer.byteLength(snapshot):0);
      guard(copyBytes);
      const now=nextCreatedAt(),kind=copy.kind,title=copy.title;
      const job={id:copyId,title,kind,owner,state:'ready',phase:'ready',message:'Terrain ready',createdAt:now,updatedAt:now};
      try{
        fs.mkdirSync(path.join(output,copyId),{recursive:true,mode:0o700});
        for(const name of names)fs.copyFileSync(sourceAsset(name),path.join(output,copyId,name),fs.constants.COPYFILE_FICLONE|fs.constants.COPYFILE_EXCL);
        for(const [name,data] of Object.entries(recording??{}))fs.writeFileSync(path.join(output,copyId,name),data,{flag:'wx',mode:0o600});
        if(snapshot)fs.writeFileSync(path.join(output,copyId,'demo-study.json'),snapshot,{flag:'wx',mode:0o600});
        atomicJson(path.join(output,'case.json'),copy);
        atomicJson(path.join(directory,'request.json'),{id:copyId,title,kind});
        atomicJson(path.join(directory,'status.json'),job);
        jobs.set(copyId,job);publish(job,{restoring:true});onStorageChanged();return summary(job);
      }catch(e){jobs.delete(copyId);fs.rmSync(directory,{recursive:true,force:true});throw e;}
    },
    list(canRead=()=>true){return {enabled:true,jobs:[...jobs.values()].filter(j=>!deletedCase(j)&&canRead(j.targetCaseId||j.id)).map(summary),deletedCaseIds:[...deleted.keys()].filter(canRead),deletionCleanup:deletionCleanup(),
      fetchingConfigured:true,supportedFetchProviders:[...(fetcherDir?['qld','nsw']:[]),
        ...(hasProvisionedNswLidar()?['nsw-lidar']:[]),
        'canada-mrdem-30','mapterhorn'],reusePreparedTerrain:true,
      limits:{maxRequestBytes:MAX_REQUEST_BYTES,maxGpxBytes:MAX_GPX_IMPORT_BYTES,maxStudies:Math.max(0,maxStudies-baseCount()),maxRetainedBytes,minFreeBytes}};},
    deletedCaseIds(){return [...deleted.keys()];},
    retryCleanup(value) {
      if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length)throw error('File cleanup expects an empty JSON object');
      if(closed)throw error('Study preparation is stopping',503);
      for(const item of deleted.values())if(['pending','error'].includes(item.state))this.remove({caseId:item.id}).catch(()=>{});
      return {deletionCleanup:deletionCleanup()};
    },
    beginRemoval(value) {
      // remove() records the permanent deletion and unpublishes the study
      // synchronously. Worker settlement and disk cleanup need not block HTTP.
      this.remove(value);
      return {id:value.caseId,deleted:true,permanent:true,pending:deleted.get(value.caseId)?.state!=='complete'};
    },
    remove(value) {
      if(!value||Object.keys(value).join(',')!=='caseId'||!(/^[a-z0-9-]{1,100}$/).test(value.caseId))throw error('Invalid study deletion');
      const id=value.caseId,snapshot=getCaseSnapshot(id),job=jobs.get(id);
      if(deletions.has(id))return deletions.get(id);
      const previous=deleted.get(id);
      if(previous?.state==='complete')return Promise.resolve({id,deleted:true,permanent:true,pending:false});
      if(!previous&&!snapshot&&(!job||job.mode==='coverage'))throw error('Study not found',404);
      const related=[...jobs.values()].filter(job=>(job.targetCaseId||job.id)===id);
      const item={id,state:'pending',jobs:[...new Set([...(previous?.jobs||[]),...related.map(job=>job.id)])]};
      deleted.set(id,item);
      try{saveDeleted();}catch(e){if(previous)deleted.set(id,previous);else deleted.delete(id);throw e;}
      for(const jobId of item.jobs)deletedJobIds.add(jobId);
      for(let i=queue.length-1;i>=0;i--)if(item.jobs.includes(queue[i]))queue.splice(i,1);
      onDelete(id);
      if(active&&item.jobs.includes(active.id))active.controller.abort(Object.assign(new Error('Study permanently deleted'),{studyDeleted:true}));
      return scheduleRemoval(item);
    },
    mayManageGuest(id,token){
      const job=jobs.get(id),ownerJob=job&&jobs.get(logicalStudy(job));
      if(!job||deletedCase(job)||!ownerJob||ownerJob.owner||!/^[a-f0-9]{64}$/.test(ownerJob.guestProof||'')||typeof token!=='string'||!/^[a-f0-9-]{36}$/.test(token))return false;
      return timingSafeEqual(Buffer.from(ownerJob.guestProof,'hex'),Buffer.from(digest(token),'hex'));
    },
    cancel(id) {
      const job=jobs.get(id);
      if(!job||deletedCase(job))throw error('Study not found',404);
      if(job.state==='cancelled')return summary(job);
      if(!['queued','running'].includes(job.state)||job.routingReady||job.published)throw error('Terrain preparation has already finished.',409);
      set(job,{state:'cancelled',phase:'cancelled',message:'Terrain preparation cancelled'});
      const index=queue.indexOf(id);if(index>=0)queue.splice(index,1);
      if(active?.id===id)active.controller.abort();
      return summary(job);
    },
    get(id){const job=jobs.get(id);if(!job||deletedCase(job))throw error('Study not found',404);return summary(job);},
    draft(id) {
      const job=jobs.get(id);if(!job||deletedCase(job))throw error('Study not found',404);
      if(deletedCase(job)||job.unreadable||job.mode==='coverage'||!['error','cancelled'].includes(job.state)||job.routingReady)throw error('Only failed unprepared studies can be edited here; use Edit area for prepared terrain',409);
      const request=readJson(path.join(jobDir(id),'request.json'));
      if(job.kind==='recording') {
        const result=spawnSync('python3',[workerScript,'--job-dir',jobDir(id),'--describe'],{encoding:'utf8',timeout:10000,maxBuffer:25*1024**2,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
        if(result.status!==0)throw error('The saved GPX could not be read for editing',409);
        return JSON.parse(result.stdout);
      }
      const points=[request.endpoints.start,...request.waypoints||[],request.endpoints.end];
      return {title:request.title,endpoints:request.endpoints,waypoints:request.waypoints||[],marginMetres:request.marginMetres,
        ...(request.demSource?{demSource:request.demSource}:{}),
        ...(request.bounds?{bounds:request.bounds}:{}),planningBounds:request.bounds||plannedBounds(points,request.marginMetres)};
    },
    revise(id,value) {
      if(closed)throw error('Study preparation is stopping',503);
      const draft=this.draft(id),directory=jobDir(id),previous=readJson(path.join(directory,'request.json'));
      const patchOnly=value&&typeof value==='object'&&Object.keys(value).every(k=>['bounds','marginMetres','demSource'].includes(k));
      const source=patchOnly?{title:previous.title,marginMetres:previous.marginMetres,...(previous.bounds?{bounds:previous.bounds}:{}),
        ...(previous.demSource?{demSource:previous.demSource}:{}),
        ...(previous.kind==='recording'?{gpx:fs.readFileSync(path.join(directory,'original.gpx'),'utf8')}:{endpoints:previous.endpoints,waypoints:previous.waypoints||[]}),...value}:value;
      const input=validateRequest(source,{maxGpxBytes:LEGACY_RECORDING_BYTES,defaultDemSource:previous.demSource??'auto'});if(input.kind!==previous.kind)throw error('Keep this study’s original route type');
      if(input.kind==='recording'&&input.gpx!==fs.readFileSync(path.join(directory,'original.gpx'),'utf8'))throw error('Keep the original GPX when revising its terrain box');
      if(input.kind==='recording'&&input.bounds)explicitBounds(input.bounds,draft.recording.points);
      guard();
      const archive=path.join(directory,'revisions',randomUUID());fs.mkdirSync(archive,{recursive:true,mode:0o700});
      fs.copyFileSync(path.join(directory,'request.json'),path.join(archive,'request.json'));
      const terrainMetadata=path.join(directory,'terrain','metadata.json');
      // Auto may already have resolved to Mapterhorn. Its completed crop is
      // bound to the old area just like an explicitly selected Mapterhorn crop.
      // Preserve it in the revision archive before preparing changed inputs.
      const retainedMapterhorn=fs.existsSync(terrainMetadata)&&readJson(terrainMetadata)?.source?.id==='mapterhorn';
      if((previous.demSource==='mapterhorn'||input.demSource==='mapterhorn'||retainedMapterhorn||(previous.demSource??'auto')!==(input.demSource??'auto'))&&fs.existsSync(path.join(directory,'terrain')))
        fs.renameSync(path.join(directory,'terrain'),path.join(archive,'terrain'));
      for(const name of ['output','terrain/download-budget.json','terrain/selection.json']) {
        const file=path.join(directory,name);
        if(fs.existsSync(file))fs.renameSync(file,path.join(archive,path.basename(name)));
      }
      const {gpx,...request}=input;
      atomicJson(path.join(directory,'request.json'),{id,...request});
      const job=jobs.get(id);delete job.published;set(job,{title:input.title,routingReady:false,displayRevision:undefined});
      return this.retry(id);
    },
    create(value,owner=null,{importProjectId=null}={}) {
      if(closed)throw error('Study preparation is stopping',503);
      const input=validateRequest(value,{allowPortable:true,defaultDemSource:'mapterhorn'});
      if([...jobs.values()].filter(j=>j.mode!=='coverage'&&!deletedCase(j)).length+baseCount()>=maxStudies)throw error('This viewer supports up to 50 studies',409);
      const rawGpxBytes=(input.gpx?Buffer.byteLength(input.gpx):0)+(input.portableReview?Buffer.byteLength(JSON.stringify(input.portableReview))+1:0);
      checkRawAllowance(owner,rawGpxBytes);
      guard(rawGpxBytes||4096);
      const id=`study-${randomUUID()}`,directory=jobDir(id),now=nextCreatedAt();
      fs.mkdirSync(directory,{mode:0o700});
      const {gpx,portableReview,...request}=input;
      const preparationToken=owner?null:randomUUID();
      const job={id,title:input.title,kind:input.kind,owner,...(preparationToken?{guestProof:digest(preparationToken)}:{}),...(portableReview&&importProjectId?{importProjectId}:{}),rawGpxBytes,waterRequired:true,state:'queued',phase:'queued',message:'Waiting for terrain preparation',createdAt:now,updatedAt:now};
      try{
        if(gpx!==undefined)fs.writeFileSync(path.join(directory,'original.gpx'),gpx,{mode:0o600,flag:'wx'});
        if(portableReview)atomicJson(path.join(directory,'portable-review.json'),portableReview);
        atomicJson(path.join(directory,'request.json'),{id,...request});
        atomicJson(path.join(directory,'status.json'),job);
      }catch(error){fs.rmSync(directory,{recursive:true,force:true});throw error;}
      jobs.set(id,job);queue.push(id);setImmediate(drain);
      return {...summary(job),...(preparationToken?{preparationToken}:{})};
    },
    coverage(value) {
      if(closed)throw error('Study preparation is stopping',503);
      if(deleted.has(value?.caseId))throw error('Study not found',404);
      const snapshot=getCaseSnapshot(value?.caseId),planned=coverageRequest(value,snapshot);
      const response=job=>({...summary(job),requestedFingerprint:planned.fingerprint,requestMatched:job.fingerprint===planned.fingerprint});
      if(planned.ready)return {id:null,mode:'coverage',caseId:value.caseId,state:'ready',phase:'ready',message:'Terrain and basemap data are ready',assetRevision:snapshot.case.assetRevision,
        requestFingerprint:planned.fingerprint,requestedFingerprint:planned.fingerprint,requestMatched:true};
      const related=[...jobs.values()].filter(j=>j.mode==='coverage'&&j.targetCaseId===value.caseId&&!!j.refreshSources===!!planned.request.refreshSources);
      const latest=related.reduce((previous,j)=>!previous||j.createdAt>=previous.createdAt?j:previous,null);
      const matching=related.find(j=>j.fingerprint===planned.fingerprint&&(['queued','running'].includes(j.state)||j===latest&&j.state==='error'));
      if(matching)return response(matching);
      // Section edits can arrive while one region is downloading. Finish that
      // publication before the browser asks again for its current selection.
      const activeCase=[...jobs.values()].find(j=>j.mode==='coverage'&&j.targetCaseId===value.caseId&&['queued','running'].includes(j.state));
      if(activeCase&&planned.request.refreshSources)throw error('Wait for the active terrain preparation before refreshing its source tiles',409);
      if(activeCase&&!planned.request.refreshSources&&!Object.hasOwn(value,'bounds'))return response(activeCase);
      if([...jobs.values()].filter(j=>j.mode==='coverage').length>=maxCoverageJobs)throw error('Coverage preparation history is full; existing files have been preserved',409);
      guard();
      const id=`study-${randomUUID()}`,directory=jobDir(id),now=nextCreatedAt(),request={id,...planned.request};
      fs.mkdirSync(directory,{mode:0o700});
      atomicJson(path.join(directory,'request.json'),request);
      atomicJson(path.join(directory,'input-case.json'),{case:snapshot.case,directory:snapshot.directory});
      const job={id,...planned.request,fingerprint:planned.fingerprint,waterRequired:true,state:'queued',phase:'queued',message:planned.request.refreshSources?'Waiting to refresh basemap sources':'Waiting to expand terrain and basemap coverage',createdAt:now,updatedAt:now};
      atomicJson(path.join(directory,'status.json'),job);jobs.set(id,job);queue.push(id);setImmediate(drain);
      return response(job);
    },
    retry(id) {
      if(closed)throw error('Study preparation is stopping',503);
      const job=jobs.get(id);if(!job||deletedCase(job))throw error('Study not found',404);
      if(job.unreadable)throw error('This study needs its saved metadata repaired before retrying',409);
      if(active?.id===id&&job.state==='cancelled')throw error('Cancellation is still finishing. Try again in a moment.',409);
      if(!['error','cancelled'].includes(job.state)&&!Object.values(safeProgress(job).display||{}).some(v=>v?.state==='error'))throw error('Only failed preparations can be retried',409);
      guard();
      const progress=path.join(jobDir(id),'progress.json');
      if(fs.existsSync(progress))fs.unlinkSync(progress);
      set(job,{state:'queued',phase:'queued',message:'Waiting to retry terrain preparation',waterRequired:true});queue.push(id);setImmediate(drain);
      return summary(job);
    },
    close(){closed=true;active?.controller.abort();return active?.settled||Promise.resolve();},
  };
}

async function readStudyBody(req,{maxBytes=MAX_REQUEST_BYTES}={}) {
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw error('Use application/json for study requests',415);
  if(req.headers['content-length']!==undefined&&(!/^\d+$/.test(req.headers['content-length'])||Number(req.headers['content-length'])>maxBytes))throw error('Study request exceeds its upload limit.',413);
  let size=0;const chunks=[];
  for await(const chunk of req) {
    size+=chunk.length;
    if(size>maxBytes)throw error('Study request exceeds its upload limit.',413);
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw error('Invalid study JSON');}
}
module.exports={createStudyJobs,validateRequest,coverageRequest,sourceIdentity,readStudyBody,hasProvisionedNswLidar,MAX_REQUEST_BYTES};
