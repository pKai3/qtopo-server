import {distance,recordingDistances} from './core.mjs';
import {resolveGpxAnchor,waypointIsSnapped} from './waypoints.mjs';
import {routingPreferenceData} from './routing-mode.mjs';
import {copernicusInputBytes} from './environmental-costs.mjs';
import {streamInputBytes} from './streams.mjs';
import {intermittentWaterInputBytes} from './intermittent-water.mjs';
import {heatmapRoadExclusionBytes} from './heatmap-roads.mjs';

// Preserve every recorded vertex. Only already shared waypoint positions may
// be inserted, so history-dependent costs reset at the same actual locations.
export function recordedScoreRequest(recording,section) {
  const {start,end}=section||{},source=recording?.points;
  if(!Array.isArray(source)||!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>=source.length)throw new Error('Choose a valid recorded section to compare.');
  const gaps=(recording.gaps||[]).filter(g=>g.afterIndex>=start&&g.afterIndex<end);
  // No waypoint matching or interpolation can repair a recording gap.
  if(gaps.length)return {points:source.slice(start,end+1).map(p=>p.slice(0,2)),gaps:gaps.map(g=>({afterIndex:g.afterIndex-start})),resetIndices:[],sharedWaypointNumbers:[],unmatchedWaypointNumbers:[]};
  const positions=[],sharedWaypointNumbers=[],unmatchedWaypointNumbers=[];
  const distances=recordingDistances(source);let previous=start;
  for(const [i,w]of (section.waypoints||[]).entries()) {
    let position=-1,point;
    if(waypointIsSnapped(w)) {
      const resolved=resolveGpxAnchor(w,recording,section,distances);
      if(resolved&&resolved.recordingPosition>previous&&resolved.recordingPosition<end){position=resolved.recordingPosition;point=resolved.point;}
    } else if(Array.isArray(w.point)&&w.point.slice(0,2).every(Number.isFinite)) {
      const eligible=j=>Number.isInteger(j)&&j>previous&&j<end&&distance(source[j],w.point)<=.01;
      const fast=w.autoSummit?.recordingIndex;
      if(eligible(fast))position=fast;
      else for(let j=Math.floor(previous)+1;j<end;j++)if(eligible(j)){position=j;break;}
      if(position>=0)point=source[position].slice(0,2);
    }
    if(position<0){unmatchedWaypointNumbers.push(i+1);continue;}
    previous=position;positions.push({position,point});sharedWaypointNumbers.push(i+1);
  }
  const points=[],resetIndices=[];let cursor=0;
  for(let i=start;i<=end;i++) {
    points.push(source[i].slice(0,2));
    if(positions[cursor]?.position===i){resetIndices.push(points.length-1);cursor++;}
    while(positions[cursor]&&positions[cursor].position<i+1) {
      points.push(positions[cursor++].point);resetIndices.push(points.length-1);
    }
  }
  return {points,gaps:[],resetIndices,sharedWaypointNumbers,unmatchedWaypointNumbers};
}

const isShared=buffer=>typeof SharedArrayBuffer==='function'&&buffer instanceof SharedArrayBuffer;
const MiB=1024*1024;

// Private scoring memory only: the caller's DEM is already in route admission.
// Include a worker DEM copy when it cannot be shared, the heat input plus its
// strength/direction memos, GPX clones/vertices, and a bounded graph/runtime
// reserve. There is no search lattice or A* state in this worker.
export function recordedScoreMemoryBytes({bufferBytes=0,sharedBuffer=false,recordedPoints=0,heatmapBytes=0,copernicusBytes=0,streamBytes=0,intermittentWaterBytes=0,settings={}}={}) {
  if(!(recordedPoints>0))return 0;
  const heat=settings.useHeatmap===true?heatmapBytes*((settings.weights?.leaveHeatmap??100)>0?4:3)+(settings.heatmapExcludeRoads?heatmapRoadExclusionBytes(heatmapBytes):0):0;
  return (sharedBuffer?0:bufferBytes)+heat+copernicusBytes+(settings.useStreamCrossings?streamBytes:0)+(settings.useIntermittentWater!==false?intermittentWaterBytes:0)+recordedPoints*256+64*MiB;
}

// One scoring worker, no A* arrays, no requests to source services. Each edit
// terminates stale work. Completed small totals are retained in a bounded cache.
export function createRecordedScoreQueue({makeWorker,onUpdate=()=>{},delay=300}) {
  const cache=new Map(),objectIds=new WeakMap();let nextObjectId=0;
  const identity=value=>value&&typeof value==='object'?(objectIds.has(value)?objectIds.get(value):(objectIds.set(value,++nextObjectId),nextObjectId)):null;
  let plan=null,signature='',jobs=[],pending=new Map(),worker=null,active=null,timer,epoch=0,reservation=null,releaseMemory;
  function stop(){clearTimeout(timer);epoch++;worker?.terminate();worker=null;active=null;if(reservation)reservation.active=false;releaseMemory?.();releaseMemory=null;}
  function store(key,value){pending.delete(key);cache.delete(key);cache.set(key,value);while(cache.size>100)cache.delete(cache.keys().next().value);}
  function fail(message){for(const job of jobs)if(!cache.has(job.key))store(job.key,{status:'error',metrics:null,feasible:null,message});stop();onUpdate();}
  function next() {
    active=jobs.find(job=>!cache.has(job.key));
    if(!active){stop();onUpdate();return;}
    pending.set(active.key,{status:'running',metrics:null,feasible:null,message:'Scoring the recorded line…'});onUpdate();
    worker.postMessage({type:'score',requestId:active.key,section:active.section});
  }
  function start() {
    if(!plan||!jobs.some(job=>!cache.has(job.key)))return;
    const generation=epoch;
    try {
      worker=makeWorker();
      worker.onmessage=({data})=>{
        if(generation!==epoch)return;
        if(data.type==='ready'){next();return;}
        if(data.type==='error'&&!data.requestId){fail(data.message||'Recorded cost could not be initialized.');return;}
        if(!active||data.requestId!==active.key)return;
        if(data.type==='progress'){pending.set(active.key,{...pending.get(active.key),progress:data.progress});onUpdate();}
        if(data.type==='result'){store(active.key,data);active=null;onUpdate();next();}
      };
      worker.onerror=event=>{if(generation===epoch)fail(event.message||'Recorded cost worker failed.');};
      const buffer=isShared(plan.buffer)?plan.buffer:plan.buffer.slice(0);
      worker.postMessage({type:'init',grid:plan.grid,buffer,settings:plan.settings,water:plan.water,recording:plan.recording,
        ...routingPreferenceData(plan,plan.settings)},isShared(buffer)?[]:[buffer]);
    }catch(error){fail(error.message);}
  }
  return {
    update(value,retry=false) {
      if(!value.recording){this.reset();return;}
      const settings=structuredClone(value.settings),dataKey=value.dataKey??JSON.stringify([value.grid,value.water??null]);
      // Identity guards in-memory replacements even if a caller omits a hash.
      // Explicit dataKey still carries revisions, trail sources and activity.
      const inputs=routingPreferenceData(value,settings);
      const dataIdentity=[dataKey,identity(value.buffer),identity(value.recording),identity(value.trails),identity(value.heatmap),
        identity(inputs.intermittentWater),identity(inputs.streams),identity(inputs.glaciers),identity(inputs.vegetation),identity(inputs.copernicus),inputs.copernicus?.provenance,
        inputs.copernicus?.tiles?.map(tile=>[tile.z,tile.x,tile.y,identity(tile.pixels)])];
      const sections=value.sections.map(s=>({id:s.id,start:s.start,end:s.end,waypoints:s.waypoints||[]}));
      const nextSignature=JSON.stringify([value.caseId,dataIdentity,settings,sections]);
      if(!retry&&nextSignature===signature)return;
      stop();signature=nextSignature;plan={...value,settings};pending=new Map();
      jobs=sections.map(section=>({id:section.id,section:structuredClone(section),key:JSON.stringify([value.caseId,dataIdentity,settings,section.start,section.end,section.waypoints])}));
      if(retry)for(const job of jobs)cache.delete(job.key);
      for(const job of jobs)if(!cache.has(job.key))pending.set(job.key,{status:'queued',metrics:null,feasible:null,message:'Recorded cost queued…'});
      reservation=pending.size?{id:epoch,active:true,bytes:recordedScoreMemoryBytes({bufferBytes:value.buffer.byteLength,
        sharedBuffer:isShared(value.buffer),recordedPoints:value.recording.points.length,
        heatmapBytes:value.heatmap?.data?.byteLength||0,streamBytes:streamInputBytes(inputs.streams),intermittentWaterBytes:intermittentWaterInputBytes(inputs.intermittentWater),copernicusBytes:copernicusInputBytes(inputs.copernicus,{estimateVegetation:settings.useCopernicusVegetation,waterBufferMeters:settings.useCopernicusWater?settings.satelliteWaterBufferMeters:0}),settings}),until:new Promise(resolve=>{releaseMemory=resolve;})}:null;
      onUpdate();timer=setTimeout(start,delay);
    },
    memoryReservation(){return reservation;},
    result(sectionId){const job=jobs.find(job=>job.id===sectionId);return job?cache.get(job.key)||pending.get(job.key):null;},
    reset(){stop();signature='';plan=null;reservation=null;jobs=[];pending.clear();onUpdate();},
  };
}
