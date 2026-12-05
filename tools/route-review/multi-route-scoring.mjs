import {distance,MAX_ROUTE_METRES} from './core.mjs';
import {createTerrainRouter} from './routing.mjs';
import {routingSettings} from './routing-config.mjs';
import {routingPreferenceData} from './routing-mode.mjs';
import {recordedScoreMemoryBytes} from './recorded-score.mjs';
import {copernicusInputBytes} from './environmental-costs.mjs';
import {streamInputBytes} from './streams.mjs';
import {intermittentWaterInputBytes} from './intermittent-water.mjs';

const MAX_POINTS=500000;
const CACHE_KEY_LIMIT=16*1024*1024;
const validPoint=p=>Array.isArray(p)&&p.length>=2&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.051129;
const flags=(status,message,extra={})=>({status,message,metrics:null,feasible:null,violations:[],partial:false,...extra});
const isShared=buffer=>typeof SharedArrayBuffer==='function'&&buffer instanceof SharedArrayBuffer;

// Segment boundaries/explicit overrides are not evaluable links. Keep exact
// source vertices and original indices for warnings and never bridge a break.
export function fixedRouteRequest({points,segments,overrides=[],waypointIndices=[]}={}){
  if((!Array.isArray(points)&&!Array.isArray(segments))||(points!==undefined&&segments!==undefined))
    throw new Error('Choose fixed route geometry to score.');
  const parts=segments??[points];
  if(parts.length>MAX_POINTS||parts.some(part=>!Array.isArray(part)||!part.length))
    throw new Error('Invalid route geometry.');
  const totalPoints=parts.reduce((n,part)=>n+part.length,0);
  if(totalPoints<2||totalPoints>MAX_POINTS||parts.some(part=>part.some(p=>!validPoint(p))))
    throw new Error('A route must contain 2 to 500,000 valid coordinates.');
  if(!Array.isArray(waypointIndices)||waypointIndices.some(i=>!Number.isInteger(i)||i<0||i>=totalPoints))
    throw new Error('Invalid route stop indices.');
  if(!Array.isArray(overrides)||overrides.length>101||overrides.some(r=>!Number.isInteger(r?.startPointIndex)||!Number.isInteger(r?.endPointIndex)||
    r.startPointIndex<0||r.endPointIndex>=totalPoints||r.endPointIndex<=r.startPointIndex))
    throw new Error('Invalid straight override ranges.');

  const vertices=[],gapEdges=new Set(),resetIndices=new Set(waypointIndices);
  for(const part of parts){
    if(vertices.length)gapEdges.add(vertices.length-1);
    for(const point of part)vertices.push(point.slice(0,2));
  }
  const intervals=overrides.map(r=>[r.startPointIndex,r.endPointIndex]).sort((a,b)=>a[0]-b[0]);
  let range=0,end=-1,length=0,excludedLength=0,start=0,scoredEdges=0;
  const runs=[];
  const addRun=stop=>{
    if(stop<=start)return;
    const line=vertices.slice(start,stop+1);
    runs.push({offset:start,points:line,resetIndices:line.flatMap((_,i)=>resetIndices.has(start+i)?[i]:[])});
  };
  for(let i=0;i<vertices.length-1;i++){
    while(intervals[range]?.[0]<=i){end=Math.max(end,intervals[range][1]);range++;}
    const gap=gapEdges.has(i),excluded=i<end;
    if(!gap){
      const d=distance(vertices[i],vertices[i+1]);length+=d;if(excluded)excludedLength+=d;
      if(length>MAX_ROUTE_METRES)throw new Error('Fixed comparisons are limited to 500 km.');
    }
    if(gap||excluded){addRun(i);start=i+1;}else scoredEdges++;
  }
  addRun(vertices.length-1);
  if(!runs.length&&!overrides.length)throw new Error('The supplied segments contain no complete route line.');
  return {runs,scoredEdges,gapCount:gapEdges.size,overrideCount:overrides.length,excludedLength,length};
}

function sumMetrics(list){
  if(!list.length)return null;
  // Preserve the native evaluator's coverage fields for a complete line.
  if(list.length===1)return list[0];
  const totals={};
  const keys=new Set(list.flatMap(Object.keys));
  for(const key of keys){
    if(key==='breakdown'){
      totals.breakdown={};
      for(const k of new Set(list.flatMap(m=>Object.keys(m.breakdown||{})))){
        if(list.every(m=>Number.isFinite(m.breakdown?.[k])))
          totals.breakdown[k]=list.reduce((sum,m)=>sum+m.breakdown[k],0);
      }
    }else if(key!=='copernicusCoveragePercent'&&list.every(m=>Number.isFinite(m[key])))totals[key]=list.reduce((sum,m)=>sum+m[key],0);
  }
  const environmentLength=totals.copernicusKnownLength+totals.copernicusUnknownLength;
  totals.copernicusCoveragePercent=environmentLength>0?100*totals.copernicusKnownLength/environmentLength:null;
  return totals;
}
export function scoreFixedRoute(scorer,job,onProgress){
  try{
    const request=fixedRouteRequest(job);
    let done=0,violationCount=0,failedRuns=0;
    const metrics=[],violations=[],statuses=[],reasons=[];
    let assumptions=null,knownViolation=false;
    for(const run of request.runs){
      const result=scorer.scorePolyline({points:run.points,gaps:[],resetIndices:run.resetIndices},p=>
        onProgress?.({completedSegments:done+p.completedSegments,segments:request.scoredEdges}));
      assumptions=result.assumptions??assumptions;
      if(result.status==='ok'&&result.metrics){
        metrics.push(result.metrics);
        if(result.feasible===false)knownViolation=true;
        violationCount+=result.violationCount||result.violations?.length||0;
        for(const v of result.violations||[])if(violations.length<100)violations.push({...v,segmentIndex:run.offset+v.segmentIndex});
      }else{
        failedRuns++;statuses.push(result.status);
        if(result.message&&!reasons.includes(result.message))reasons.push(result.message);
      }
      done+=run.points.length-1;
    }
    const detail={assumptions,violations,violationCount,gapCount:request.gapCount,overrideCount:request.overrideCount,
      excludedLength:request.excludedLength,length:request.length};
    const subtotal=sumMetrics(metrics);
    const partial=Boolean(request.gapCount||request.overrideCount||failedRuns);
    if(!partial&&subtotal)return flags('ok',knownViolation?'The fixed route violates one or more selected constraints.':'Scored as plotted without changing route geometry.',
      {...detail,metrics:subtotal,feasible:!knownViolation});
    const labels=[];
    if(request.gapCount)labels.push(request.gapCount+' recording gap'+(request.gapCount===1?'':'s'));
    if(request.overrideCount)labels.push(request.overrideCount+' excluded straight override'+(request.overrideCount===1?'':'s'));
    if(failedRuns)labels.push(failedRuns+' unscored section'+(failedRuns===1?'':'s'));
    const status=subtotal||request.gapCount||request.overrideCount?'partial':statuses.every(s=>s==='outside-coverage')?'outside-coverage':'error';
    return flags(status,'No full cost: '+labels.join(', ')+'.'+(reasons.length?' '+reasons[0]:''),
      {...detail,partial:true,partialMetrics:subtotal,feasible:knownViolation?false:null});
  }catch(error){return flags('error',error.message||'The route could not be scored.');}
}

const idleStatus=new Set(['queued','running']);
let queueIdentity=0;
export function createMultiRouteScoring({makeWorker,onUpdate=()=>{},delay=180}){
  const objectIds=new WeakMap(),cache=new Map(),pending=new Map(),completed=new Map();
  const queueId=++queueIdentity;
  let cacheBytes=0,nextId=0,nextTicket=0,epoch=0,jobs=[],worker=null,workerProfile='',timer,active=null,reservation=null,releaseReservation=null;
  const identity=o=>{
    if(!o||typeof o!=='object')return null;
    if(!objectIds.has(o))objectIds.set(o,++nextId);
    return objectIds.get(o);
  };
  const stopWorker=()=>{worker?.terminate();worker=null;workerProfile='';active=null;};
  function stop(){
    clearTimeout(timer);timer=null;epoch++;stopWorker();
    if(reservation)reservation.active=false;
    releaseReservation?.();releaseReservation=null;reservation=null;
  }
  function deleteCache(key){
    if(cache.delete(key))cacheBytes-=key.length*2;
  }
  function store(job,result){
    pending.delete(job.key);completed.set(job.key,result);
    if(job.key.length*2>CACHE_KEY_LIMIT)return;
    deleteCache(job.key);cache.set(job.key,result);cacheBytes+=job.key.length*2;
    while(cache.size>160||cacheBytes>CACHE_KEY_LIMIT)deleteCache(cache.keys().next().value);
  }
  function ready(){return jobs.find(j=>j.input&&pending.has(j.key)&&idleStatus.has(pending.get(j.key).status));}
  function next(){
    if(!ready()){stop();onUpdate();return;}
    const job=ready(),generation=epoch;
    if(worker&&workerProfile!==job.profile)stopWorker();
    active=job;pending.set(job.key,flags('running','Scoring the fixed route…'));onUpdate();
    if(generation!==epoch)return;
    try{
      if(worker){worker.postMessage({type:'fixed-score',requestId:job.ticket,job:job.route});return;}
      const currentWorker=worker=makeWorker();workerProfile=job.profile;
      worker.onmessage=({data})=>{
        if(generation!==epoch||currentWorker!==worker||!active)return;
        if(data.type==='ready'){worker.postMessage({type:'fixed-score',requestId:active.ticket,job:active.route});return;}
        if(data.type==='error'){
          store(active,flags('error',data.message||'Could not initialize scoring.'));stopWorker();next();return;
        }
        if(active.ticket!==data.requestId)return;
        if(data.type==='progress'){pending.set(active.key,{...pending.get(active.key),progress:data.progress});onUpdate();}
        if(data.type==='result'){
          const {type,requestId,...result}=data;store(active,result);active=null;next();
        }
      };
      worker.onerror=event=>{
        if(generation!==epoch||currentWorker!==worker||!active)return;
        store(active,flags('error',event.message||'The scoring worker failed.'));stopWorker();next();
      };
      const input=job.input,buffer=isShared(input.buffer)?input.buffer:input.buffer.slice(0);
      worker.postMessage({type:'fixed-init',grid:input.grid,buffer,settings:job.settings,water:input.water,
        ...routingPreferenceData(input,job.settings)},isShared(buffer)?[]:[buffer]);
    }catch(error){store(job,flags('error',error.message));stopWorker();next();}
  }
  return {
    update(value,retry=false){
      if(!value?.jobs?.length||!value.buffer||!value.grid){this.reset();return;}
      const groups=new Map();
      const nextJobs=value.jobs.slice(0,100).map(({id,settings,points,segments,overrides,waypointIndices})=>{
        const profileSettings=routingSettings(settings??value.settings),settingsKey=JSON.stringify(profileSettings),route={points,segments,overrides,waypointIndices};
        if(!groups.has(settingsKey)){
          const provided=value.inputsForSettings?value.inputsForSettings(profileSettings):{};
          const input=provided==null?null:{...value,...provided};
          const profile=input?JSON.stringify([value.caseId,input.dataKey,input.grid,settingsKey,...['buffer','water','heatmap','trails','streams','intermittentWater','vegetation','glaciers','copernicus'].map(k=>identity(input[k]))]):null;
          groups.set(settingsKey,{input,profile});
        }
        const {input,profile}=groups.get(settingsKey);
        return {id,settings:profileSettings,profile,input,route,ticket:String(++nextTicket),key:JSON.stringify([profile??settingsKey,route])};
      });
      if(!retry&&nextJobs.length===jobs.length&&nextJobs.every((j,i)=>j.id===jobs[i].id&&j.key===jobs[i].key))return;
      stop();jobs=nextJobs;pending.clear();
      const keep=new Map();
      for(const job of jobs){
        if(retry)deleteCache(job.key);
        const previous=!retry&&(completed.get(job.key)||cache.get(job.key));
        if(previous)keep.set(job.key,previous);
        else pending.set(job.key,flags('queued',job.input?'Route scoring queued…':'Waiting for the selected scoring data…'));
      }
      completed.clear();for(const [key,result] of keep)completed.set(key,result);
      const admitted=jobs.filter(j=>j.input&&pending.has(j.key));
      if(admitted.length){
        const bytes=Math.max(...admitted.map(j=>{
          const prefs=routingPreferenceData(j.input,j.settings);
          return recordedScoreMemoryBytes({bufferBytes:j.input.buffer.byteLength,sharedBuffer:isShared(j.input.buffer),
            recordedPoints:j.route.points?.length??j.route.segments?.reduce((v,s)=>v+s.length,0)??1,
            heatmapBytes:prefs.heatmap?.data?.byteLength||0,streamBytes:streamInputBytes(prefs.streams),
            intermittentWaterBytes:intermittentWaterInputBytes(prefs.intermittentWater),
            copernicusBytes:copernicusInputBytes(prefs.copernicus,{estimateVegetation:j.settings.useCopernicusVegetation,waterBufferMeters:j.settings.useCopernicusWater?j.settings.satelliteWaterBufferMeters:0}),
            settings:j.settings});
        }));
        reservation={id:'fixed-score-'+queueId+'-'+epoch,active:true,bytes,until:new Promise(resolve=>{releaseReservation=resolve;})};
        timer=setTimeout(next,delay);
      }
      onUpdate();
    },
    memoryReservation(){return reservation;},
    result(id){const job=jobs.find(j=>j.id===id);return job?completed.get(job.key)||pending.get(job.key)||null:null;},
    reset(){if(!jobs.length&&!timer&&!worker)return;stop();jobs=[];pending.clear();completed.clear();onUpdate();},
  };
}

// Same module is served to the UI and used as the isolated worker entrypoint.
if(typeof WorkerGlobalScope!=='undefined'&&globalThis instanceof WorkerGlobalScope){
  let scorer;
  self.onmessage=({data})=>{
    if(data.type==='fixed-init'){
      try{
        scorer=createTerrainRouter(data.grid,data.buffer,{...data.settings,water:data.water??undefined,trails:data.trails,
          intermittentWater:data.intermittentWater,streams:data.streams,heatmap:data.heatmap,glaciers:data.glaciers,
          vegetation:data.vegetation,copernicus:data.copernicus,scoringOnly:true});
        self.postMessage({type:'ready'});
      }catch(error){self.postMessage({type:'error',message:error.message});}
    }else if(data.type==='fixed-score'){
      const result=scorer?scoreFixedRoute(scorer,data.job,progress=>self.postMessage({type:'progress',requestId:data.requestId,progress})):
        flags('error','The route scorer was not initialized.');
      self.postMessage({type:'result',requestId:data.requestId,...result});
    }
  };
}
