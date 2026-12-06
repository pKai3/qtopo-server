import { isEndpointCase, sectionEndpoints } from './core.mjs';
import {automaticStudyBounds,boundsContainPoint,displayedStudyBounds,validStudyBounds} from './study-bounds.mjs';

export function caseAssetBase(c) {
  return `/data/${encodeURIComponent(c.id)}/revisions/${encodeURIComponent(c.assetRevision)}`;
}
export const caseDataKey = c => `${c.id}@${c.assetRevision}`;

function contains(outer,inner) {
  return Array.isArray(outer)&&outer.length===4&&outer.every(Number.isFinite)
    &&outer[0]<=inner[0]+1e-9&&outer[1]<=inner[1]+1e-9&&outer[2]>=inner[2]-1e-9&&outer[3]>=inner[3]-1e-9;
}
export function hasWaterCoverage(c) {
  const water=c.water,layers=water?.queryLayers;
  const completeEmpty=water?.completeQuery===true&&Array.isArray(layers)&&layers.length>0&&layers.every(layer=>
    layer?.complete===true&&Number.isInteger(layer.count)&&layer.count>=0&&Array.isArray(layer.objectIds)
    &&layer.objectIds.every(Number.isInteger)&&layer.objectIds.length===layer.count&&new Set(layer.objectIds).size===layer.count);
  // The server validates the exact requested grid and native ancestry before
  // publication. Keep its complete empty-tile proof usable in the browser,
  // while refusing a missing or partial set of published tile records.
  const proof=water?.tileCoverage,plan=proof?.plan;
  const completeTiles=water?.completeQuery===true&&proof?.complete===true&&plan?.provider==='canada-cbmt-water'
    &&((plan.requestedZoom===12&&plan.recipe==='cbmt-inland-z12-v1')||(plan.requestedZoom===16&&plan.recipe==='cbmt-inland-z16-v1'))&&contains(plan.bounds,water.coverageBounds)
    &&proof.index?.sha256===plan.indexSha256&&/^[a-f0-9]{64}$/.test(plan.indexSha256||'')
    &&Array.isArray(plan.tiles)&&plan.tiles.length>0&&Array.isArray(proof.tiles)&&plan.tiles.length===proof.tiles.length
    &&new Set(proof.tiles.map(tile=>tile.id)).size===plan.tiles.length
    &&plan.tiles.every(tile=>proof.tiles.some(record=>record.id===tile.id&&record.complete===true
      &&Number.isInteger(record.featureCount)&&record.featureCount>=0&&Number.isInteger(record.bytes)&&record.bytes>0
      &&/^[a-f0-9]{64}$/.test(record.sha256||'')));
  return !!c.files?.['water.geojson']&&!!water&&contains(water.coverageBounds,c.bounds)&&(water.featureCount>0||completeEmpty||completeTiles);
}
function waterProviderUnavailable(c) {
  const status=c.waterCoverage;
  return !c.water&&!c.files?.['water.geojson']&&c.source?.id==='mapterhorn'
    &&status?.state==='unavailable'&&status.reason==='no-provider'&&contains(status.coverageBounds,c.bounds)
    &&![[-139,48,-110,60],[138,-29.5,155,-9],[140.9,-37.6,154,-28.15]].some(bounds=>contains(bounds,c.bounds));
}

// Send ranges, not a shortened copy of the recording. The server reconstructs
// every selected original point and retains coverage for all selected sections.
export function coverageRequest(c,sections) {
  return {caseId:c.id,segments:sections.map(s=>({
    ...(isEndpointCase(c)?{endpoints:Object.fromEntries(Object.entries(sectionEndpoints(c,s,null)).map(([key,p])=>[key,p.slice(0,2)]))}:{start:s.start,end:s.end,...(s.endpoints?{endpoints:structuredClone(s.endpoints)}:{})}),
    waypoints:s.waypoints.map(w=>w.point.slice(0,2)),
  })),marginMetres:500};
}
export function coveragePlan(c,sections,data,{outsideAttempt=false}={}) {
  const request=coverageRequest(c,sections);
  const boundary=displayedStudyBounds(c);
  const anchors=request.segments.flatMap(s=>[...s.waypoints,...Object.values(s.endpoints||{})]);
  const outside=validStudyBounds(c.requestedBounds)?anchors.filter(p=>!boundsContainPoint(boundary,p)):[];
  // A confirmed point move can be outside the visible area but still inside
  // a retained DEM crop. Update the visible area even when no download is needed.
  if(outside.length) {
    const padded=automaticStudyBounds(outside,request.marginMetres);
    request.bounds=boundary.map((v,i)=>i<2?Math.min(v,padded[i]):Math.max(v,padded[i]));
    if(c.demSource)request.demSource=c.demSource;
  }
  const key=JSON.stringify(request);
  let missingTerrain=false;
  const missing=p=>!p||!Number.isFinite(data.sample(p));
  for(const s of request.segments) {
    if(s.waypoints.some(missing)){missingTerrain=true;break;}
    if(s.endpoints) {if(Object.values(s.endpoints).some(missing)){missingTerrain=true;break;}}
    if(!isEndpointCase(c)) {
      for(let i=s.start;i<=s.end;i++)if(missing(data.recording?.points[i])){missingTerrain=true;break;}
      if(missingTerrain)break;
    }
  }
  // A validated no-provider result cannot be repaired by downloading again.
  // Keep hasWaterCoverage false so the UI still reports absent water barriers.
  const missingWater=!hasWaterCoverage(c)&&!waterProviderUnavailable(c);
  return {caseId:c.id,revision:c.assetRevision,key,request,needs:!!sections.length&&(missingTerrain||missingWater||outsideAttempt||!!request.bounds),missingTerrain,missingWater,outsideAttempt};
}

export function coverageMessage(status) {
  if(!status)return '';
  let message=status.message||'Preparing terrain and basemap data…';
  if(status.total>0&&Number.isFinite(status.completed))message+=` ${status.completed}/${status.total}.`;
  if(status.downloadedBytes>0)message+=` ${(status.downloadedBytes/1024**2).toFixed(1)} MiB downloaded.`;
  return message;
}

// A completed request is tried once automatically. A real hole in a provider's
// DEM must remain a visible failure, not a download loop after each reroute.
export function createCoverageCoordinator({prepare,retry,onReady,onChange=()=>{},delay=500,setTimer=setTimeout,clearTimer=clearTimeout}) {
  const entries=new Map(),plans=new Map(),completed=new Map();
  let activeCase=null;
  const notify=()=>onChange();
  function cancelTimer(entry) {
    if(entry?.timer!==undefined){clearTimer(entry.timer);delete entry.timer;if(entry.state==='debouncing')entry.state='paused';}
  }
  function status(caseId=activeCase) {
    const plan=plans.get(caseId);
    if(!plan?.needs)return null;
    return entries.get(plan.key)||null;
  }
  async function publish(job) {
    const key=`${job.caseId}@${job.assetRevision}`;
    if(!completed.has(key)) {
      const promise=Promise.resolve().then(()=>onReady(job));
      completed.set(key,promise);
      await promise;
    } else await completed.get(key);
  }
  async function accept(entry,job) {
    const matched=job.requestMatched??(entry.requestedFingerprint===job.requestFingerprint);
    Object.assign(entry,job,{matched,requestedFingerprint:job.requestedFingerprint||entry.requestedFingerprint});
    if(job.state==='ready'||job.routingReady) {
      entry.state='refreshing';entry.message='Loading prepared terrain and basemap data…';notify();
      try {
        await publish(job);
        entry.state='settled';entry.finished=true;entry.message='Terrain preparation completed';
      }catch(error){entry.state='error';entry.refreshFailed=true;entry.message=`Could not load prepared terrain: ${error.message}`;}
    } else if(job.state==='error'&&!matched) {
      // An older selection finished unsuccessfully. This selection has not yet
      // been attempted, so let it submit its own request after the old job ends.
      entry.state='settled';
    }
    notify();
  }
  async function submit(entry,retryJob=false) {
    delete entry.timer;entry.state='requesting';entry.message='Requesting terrain and basemap data…';notify();
    try {
      const job=retryJob?await retry(entry.id):await prepare(entry.request);
      if(retryJob){entry.requestedFingerprint=job.requestFingerprint;job.requestMatched=true;}
      await accept(entry,job);
    }catch(error){entry.state='error';entry.message=error.message;notify();}
  }
  function schedule(plan,previous,immediate=false) {
    const entry={key:plan.key,caseId:plan.caseId,request:plan.request,sourceRevision:plan.revision,state:'debouncing',message:'Preparing terrain and basemap data for this selection…'};
    entries.set(plan.key,entry);
    const retryJob=!!previous?.id&&previous.state==='error'&&!previous.refreshFailed&&previous.matched!==false;
    if(retryJob){entry.id=previous.id;entry.requestedFingerprint=previous.requestedFingerprint;}
    if(immediate)void submit(entry,retryJob);else entry.timer=setTimer(()=>submit(entry),delay);
    return entry;
  }
  return {
    update(plan,{retry:retryRequested=false}={}) {
      if(activeCase!==plan.caseId)for(const entry of entries.values())cancelTimer(entry);
      activeCase=plan.caseId;
      const previousPlan=plans.get(plan.caseId);
      if(previousPlan?.key!==plan.key)cancelTimer(entries.get(previousPlan?.key));
      plans.set(plan.caseId,plan);
      let entry=entries.get(plan.key);
      if(!plan.needs){cancelTimer(entry);return null;}
      if(retryRequested) {
        if(['requesting','queued','running','refreshing'].includes(entry?.state))return entry;
        if(entry?.refreshFailed){delete entry.refreshFailed;completed.delete(`${entry.caseId}@${entry.assetRevision}`);void accept(entry,{...entry,state:'ready',requestMatched:entry.matched});return entry;}
        cancelTimer(entry);
        return schedule(plan,entry,true);
      }
      if(entry?.state==='settled') {
        if(entry.matched===false){entries.delete(plan.key);entry=null;}
        else {entry.state='error';entry.message='Preparation finished, but this selection still has missing terrain or basemap coverage. Adjust the selection or retry preparation.';}
      }
      if(!entry||entry.state==='paused')entry=schedule(plan);
      return entry;
    },
    status,
    async refresh(job) {completed.delete(`${job.caseId}@${job.assetRevision}`);await publish(job);notify();},
    deactivate() {activeCase=null;for(const entry of entries.values())cancelTimer(entry);},
    async observe(jobs) {
      const coverage=jobs.filter(j=>j.mode==='coverage');
      const tasks=[];
      for(const entry of entries.values()) {
        const job=coverage.find(j=>j.id===entry.id);
        if(!job||['refreshing','settled'].includes(entry.state)||entry.refreshFailed||entry.finished)continue;
        if(entry.state==='error'&&job.state==='error')continue;
        tasks.push(accept(entry,job));
      }
      // Reloads can miss the completion event. Refresh the newest published
      // revision for each case, even if this browser did not start the job.
      const newest=new Map();
      for(const job of coverage.filter(j=>j.state==='ready'||j.routingReady)) {
        const previous=newest.get(job.caseId);
        if(!previous||String(job.updatedAt||job.createdAt||'')>=String(previous.updatedAt||previous.createdAt||''))newest.set(job.caseId,job);
      }
      for(const job of newest.values())if(!completed.has(`${job.caseId}@${job.assetRevision}`))tasks.push(publish(job));
      await Promise.all(tasks);
    },
  };
}
