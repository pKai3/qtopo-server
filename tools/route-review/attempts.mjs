import {DENSE_SEARCH_NODES} from './route-storage.mjs';
import {routeGridPlan} from './routing-config.mjs';
import {routingPreferenceData} from './routing-mode.mjs';
import {MAX_EXPANDED, SWITCHBACK_CACHE_BYTES, createSharedRouteBudget, mergeRouteLegResults} from './routing.mjs';
import {heatStateLimit,heatStateMemoryBytes} from './heat-state-index.mjs';
import {copernicusInputBytes} from './environmental-costs.mjs';
import {streamInputBytes,createStreamCrossings} from './streams.mjs';
import {intermittentWaterInputBytes} from './intermittent-water.mjs';
import {heatmapRoadExclusionBytes} from './heatmap-roads.mjs';

const MiB = 1024 * 1024;
const LEG_CACHE_BYTES = 32 * MiB;
const isShared = buffer => typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer;

// The DEM and native-cell slope memo are shared; search arrays and heaps are
// private to each router. This is a conservative admission estimate, not a
// claim about browser memory availability. Never copy a large DEM per leg.
export function routeWorkerPlan({grid, bufferBytes, sharedBuffer = false, taskCount = 1, settings = {}, allowConstraintFallback = false, heatmapBytes = 0, copernicusBytes = 0, streamBytes = 0, intermittentWaterBytes = 0, reservedBytes = 0, retainedBytes = 0,
  sharedMemory = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated === true,
  maxWorkers = Math.min(4, globalThis.navigator?.hardwareConcurrency || 2),
  memoryBudgetBytes = Math.min(2048 * MiB, (globalThis.navigator?.deviceMemory || 8) * 1024 * MiB * 0.3)} = {}) {
  const cells = grid?.width * grid?.height;
  if (!Number.isSafeInteger(cells) || cells < 1 || !Number.isFinite(bufferBytes)) return {workers:1, shared:false, reason:'Unusable grid dimensions'};
  const [,dx,,y0,,dy] = grid.transform || [];
  const scale = 6371008.8 / 6378137 / Math.cosh((y0 + grid.height * dy / 2) / 6378137);
  if (!(dx > 0 && dy < 0 && scale > 0)) return {workers:1, shared:false, reason:'Unusable grid spacing'};
  let nodes;
  try{nodes=routeGridPlan(grid,settings).nodes;}catch{return {workers:1,shared:false,reason:'Invalid router settings'};}
  const sharedBytes = bufferBytes * (sharedBuffer ? 1 : 2) + cells;
  // 120 bytes/node for typed arrays; allow another 72 plus a fixed reserve for
  // heap entries, trail vertices and worker runtime. Heat has a private memo.
  // Sustained trace following adds a bounded sparse search-state/transition
  // reserve and a one-byte direction memo per heat pixel.
  const heatCommitment=settings.useHeatmap&&(settings.weights?.leaveHeatmap??100)>0;
  const roadMaskBytes=settings.useHeatmap&&settings.heatmapExcludeRoads?heatmapRoadExclusionBytes(heatmapBytes):0;
  const baseWorkerBytes = Math.min(nodes,DENSE_SEARCH_NODES) * (192+(allowConstraintFallback?16:0)) + 32 * MiB + SWITCHBACK_CACHE_BYTES + heatmapBytes * (heatCommitment?4:3) + roadMaskBytes + copernicusBytes + (settings.useStreamCrossings?streamBytes:0) + (settings.useIntermittentWater!==false?intermittentWaterBytes:0);
  reservedBytes=Number.isFinite(reservedBytes)?Math.max(0,reservedBytes):0;
  retainedBytes=Number.isFinite(retainedBytes)?Math.max(0,retainedBytes):0;
  let maxHeatStates=heatCommitment?heatStateLimit(nodes,settings.maxHeatStates):0;
  // First let the scorer finish if that frees enough space for the full state
  // allowance. Otherwise fit one exact-history search to available memory;
  // never multiply a newly enlarged sparse-state budget by four blindly.
  if(maxHeatStates&&!reservedBytes&&sharedBytes+retainedBytes+baseWorkerBytes+heatStateMemoryBytes(maxHeatStates)>memoryBudgetBytes) {
    let low=1,high=maxHeatStates;
    while(low<high){const middle=Math.ceil((low+high)/2);if(sharedBytes+retainedBytes+baseWorkerBytes+heatStateMemoryBytes(middle)<=memoryBudgetBytes)low=middle;else high=middle-1;}
    maxHeatStates=low;
  }
  const heatStateBytes=maxHeatStates?heatStateMemoryBytes(maxHeatStates):0;
  const perWorkerBytes=baseWorkerBytes+heatStateBytes;
  const limit = sharedMemory?Math.max(1, Math.min(4, Math.floor(maxWorkers) || 1, taskCount)):1;
  const capacity=Math.floor((memoryBudgetBytes-sharedBytes-retainedBytes-reservedBytes)/perWorkerBytes);
  // If the scorer and even one search worker cannot coexist, let the small
  // scoring job finish first. A lone router retains the previous fallback.
  const waitingForMemory=reservedBytes>0&&capacity<1;
  const workers=waitingForMemory?0:Math.max(1,Math.min(limit,capacity));
  return {workers, shared:workers > 1, sharedBytes, perWorkerBytes, reservedBytes, retainedBytes, waitingForMemory,maxHeatStates,heatStateBytes,
    estimatedBytes:sharedBytes + retainedBytes + reservedBytes + workers * perWorkerBytes,
    memoryBudgetBytes, reason:waitingForMemory?'Waiting for recorded scoring memory':workers > 1 ? 'Shared DEM and slope cache; bounded private search arrays' : 'Single-worker fallback under the parallel memory/concurrency bound'};
}

export function routeSearchProgress(result) {
  if (result?.status !== 'running') return null;
  const p = result.progress, count = p?.expandedNodes ?? 0, budget = p?.maxExpandedNodes;
  const work = p?.activeWorkers === undefined ? (p ? `Leg ${p.leg} of ${p.legs}` : 'Starting route search…')
    : `${p.activeWorkers} ${p.activeWorkers === 1 ? 'worker' : 'workers'} active${Number.isInteger(p.workerLimit)?` (capacity ${p.workerLimit}; maximum 4)`:''} · ${p.completedLegs ?? 0} of ${p.legs} legs complete`;
  return {count, budget:Number.isFinite(budget) && budget > 0 ? budget : null,
    label:p ? `${work} · ${count.toLocaleString()} search steps${budget > 0 ? ` · ${Math.round(count / budget * 100)}% of search budget` : ''}` : work};
}

// Geometry edits terminate the old generation. Verified legs may be previewed,
// but a complete/exportable result requires every leg and one shared budget.
export function createAttemptQueue({makeWorker, onUpdate, delay = 300, maxWorkers, memoryBudgetBytes, liveSearchPreview = false,
  sharedMemory = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated === true}) {
  const cache = new Map(), legCache = new Map(), inputIds = new WeakMap();
  let legCacheBytes = 0, nextInputId = 0;
  let plan = null, signature = '', worker = null, timer, epoch = 0, active = null;
  let jobs = [], pending = new Map(), slots = [], sections = [], tasks = [];
  let sharedData = null,streamCounter=null,streamCounterInput=null;
  const inputId = value => {
    if (!value || typeof value !== 'object') return null;
    if (!inputIds.has(value)) inputIds.set(value, ++nextInputId);
    return inputIds.get(value);
  };
  const anchorsFor = job => [job.start, ...(job.waypoints || []), job.end];
  const legKey = (job, index) => {
    const anchors = anchorsFor(job);
    return JSON.stringify([job.scope, anchors[index], anchors[index + 1], job.straightLegs?.[index] === true]);
  };
  function cachedLegs(job) {
    return anchorsFor(job).slice(1).map((_, index) => legCache.get(legKey(job, index))?.result);
  }
  function rememberLeg(job, index, result) {
    if (!validLeg(job, index, result) || !Number.isSafeInteger(result.expandedNodes) || result.expandedNodes < 0) return;
    const anchors = anchorsFor(job), straight = job.straightLegs?.[index] === true;
    // A streamed preview has geometry but no verified totals. Never promote
    // it (or a failed/partial leg) into an answer that can be reused/exported.
    if (Boolean(result.overrides?.length) !== straight || mergeRouteLegResults({start:anchors[index], end:anchors[index + 1]}, [result]).status !== 'ok') return;
    const key = legKey(job, index), bytes = key.length * 2 + result.points.length * 128
      + (result.travelSegments?.length || 0) * 128 + JSON.stringify(result.assumptions ?? null).length * 2
      + JSON.stringify(result.blockedSegments??[]).length*2+JSON.stringify(result.anchorEscapes??[]).length*2+JSON.stringify(result.warnings??[]).length*2+4096;
    if (bytes > LEG_CACHE_BYTES) return;
    if (legCache.has(key)) { legCacheBytes -= legCache.get(key).bytes; legCache.delete(key); }
    legCache.set(key, {result:structuredClone(result), bytes}); legCacheBytes += bytes;
    while (legCacheBytes > LEG_CACHE_BYTES || legCache.size > 256) {
      const first = legCache.keys().next().value; legCacheBytes -= legCache.get(first).bytes; legCache.delete(first);
    }
  }
  function stop() {
    clearTimeout(timer); epoch++;
    for (const section of sections) Atomics.store(section.budgetView, 2, 1);
    worker?.terminate(); worker = null; active = null;
    for (const slot of slots) slot.worker.terminate();
    slots = []; sections = []; tasks = [];
  }
  function store(key, result) {
    pending.delete(key);
    cache.delete(key); cache.set(key, result);
    while (cache.size > 100) cache.delete(cache.keys().next().value);
  }
  function fail(message) {
    for (const job of jobs) if (!cache.has(job.key)) store(job.key, {status:'error', message, completedLegs:pending.get(job.key)?.completedLegs});
    stop(); onUpdate();
  }
  function next() {
    const job = jobs.find(j => !cache.has(j.key));
    if (!job) { stop(); onUpdate(); return; }
    active = job;
    active.completedLegs=Array((job.waypoints?.length||0)+1);
    active.provisionalLegs=Array(active.completedLegs.length);active.streamSearch=liveSearchPreview;
    pending.set(job.key, {status:'running',completedLegs:active.completedLegs,provisionalLegs:active.provisionalLegs}); onUpdate();
    worker.postMessage({type:'route', requestId:job.key, start:job.start, end:job.end, waypoints:job.waypoints, straightLegs:job.straightLegs,allowConstraintFallback:plan.allowConstraintFallback===true,streamLegs:true,streamSearch:active.streamSearch});
  }
  function validLeg(job,index,result) {
    const anchors=[job.start,...(job.waypoints||[]),job.end],points=result?.points;
    return Number.isInteger(index)&&index>=0&&index<anchors.length-1&&result?.status==='ok'&&Array.isArray(points)&&points.length>=2
      &&points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))
      &&points[0].every((v,k)=>v===anchors[index][k])&&points.at(-1).every((v,k)=>v===anchors[index+1][k]);
  }
  function validPreview(job,index,preview) {
    const anchors=[job.start,...(job.waypoints||[]),job.end],points=preview?.points;
    return Number.isInteger(index)&&index>=0&&index<anchors.length-1&&Array.isArray(points)&&points.length>=2
      &&points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))
      &&points[0].every((v,k)=>v===anchors[index][k]);
  }
  function finishStream(job,data) {
    if(data.status!=='ok'||!data.streamedLegs)return data.status==='ok'?data:{...data,completedLegs:job.completedLegs};
    const points=[],indices=[0];
    for(let i=0;i<job.completedLegs.length;i++) {
      const leg=job.completedLegs[i];
      if(!validLeg(job,i,leg))return {status:'error',message:'A completed leg is missing; the full route is unavailable.',completedLegs:job.completedLegs};
      for(let j=i?1:0;j<leg.points.length;j++)points.push(leg.points[j]);indices.push(points.length-1);
    }
    if(JSON.stringify(indices)!==JSON.stringify(data.waypointIndices))return {status:'error',message:'Route leg joins did not match; the full route is unavailable.',completedLegs:job.completedLegs};
    return {...data,points};
  }
  function startSequential(generation,admission) {
    worker = makeWorker();
    worker.onmessage = ({data}) => {
      if (generation !== epoch) return;
      if (data.type === 'ready') return next();
      if (data.type === 'error' && !data.requestId) return fail(data.message || 'Could not initialise terrain routing');
      if (!active || data.requestId !== active.key) return;
      if(data.type==='preview') {
        if(!liveSearchPreview||!active.streamSearch||active.completedLegs[data.legIndex]||!validPreview(active,data.legIndex,data.preview))return;
        active.provisionalLegs=active.provisionalLegs.slice();active.provisionalLegs[data.legIndex]=data.preview;
        pending.set(active.key,{...pending.get(active.key),provisionalLegs:active.provisionalLegs});onUpdate();
      }
      if(data.type==='leg') {
        if(!validLeg(active,data.legIndex,data.result))return fail('A completed route leg did not match its required stops.');
        if(active.completedLegs[data.legIndex])return;
        active.completedLegs=active.completedLegs.slice();active.completedLegs[data.legIndex]=data.result;
        rememberLeg(active, data.legIndex, data.result);
        if(active.provisionalLegs[data.legIndex]){active.provisionalLegs=active.provisionalLegs.slice();active.provisionalLegs[data.legIndex]=undefined;}
        const previous=pending.get(active.key);
        pending.set(active.key,{...previous,status:'running',completedLegs:active.completedLegs,provisionalLegs:active.provisionalLegs,progress:{...previous?.progress,
          activeWorkers:1,workerLimit:1,completedLegs:active.completedLegs.filter(Boolean).length,legs:active.completedLegs.length}});onUpdate();
      }
      if (data.type === 'progress') {
        pending.set(active.key, {status:'running',completedLegs:active.completedLegs,provisionalLegs:active.provisionalLegs, progress:{...data.progress, activeWorkers:1, workerLimit:1, completedLegs:active.completedLegs.filter(Boolean).length}}); onUpdate();
      }
      if (data.type === 'result') {
        const result = finishStream(active,data);
        if (anchorsFor(active).length === 2) rememberLeg(active, 0, result);
        store(active.key, result); active = null; onUpdate(); next();
      }
    };
    worker.onerror = event => { if (generation === epoch) fail(event.message || 'Terrain routing worker failed'); };
    const slopeKey = JSON.stringify([plan.grid, plan.settings?.maxSlopeDegrees ?? 45]);
    if (sharedData && (sharedData.original !== plan.buffer || sharedData.slopeKey !== slopeKey)) sharedData = null;
    const buffer = isShared(plan.buffer) ? plan.buffer : sharedData?.buffer || plan.buffer.slice(0);
    worker.postMessage({type:'init', grid:plan.grid, buffer, settings:plan.settings, water:plan.water,maxHeatStates:admission?.maxHeatStates||undefined,
      ...(sharedData ? {slopeCellsBuffer:sharedData.slopeCellsBuffer} : {}),
      ...routingPreferenceData(plan, plan.settings)}, isShared(buffer) ? [] : [buffer]);
  }
  function publishProgress(section) {
    if (section.done) return;
    const activeSlots = slots.filter(slot => slot.task?.section === section);
    pending.set(section.job.key, {status:activeSlots.length || section.completed ? 'running' : 'queued',completedLegs:section.completedLegs,provisionalLegs:section.provisionalLegs, progress:{
      expandedNodes:Atomics.load(section.budgetView, 0) + (section.shared ? 0 : activeSlots.reduce((sum, slot) => sum + (slot.progress?.expandedNodes || 0), 0)), maxExpandedNodes:Atomics.load(section.budgetView, 1),
      activeWorkers:activeSlots.length, workerLimit:slots.length, completedLegs:section.completed, legs:section.results.length,
      reusedLegs:section.reused,
      frontierNodes:activeSlots.reduce((sum, slot) => sum + (slot.progress?.frontierNodes || 0), 0)}});
  }
  function finishSection(section) {
    section.done = true;
    Atomics.store(section.budgetView, 2, 1);
    const expandedNodes = Atomics.load(section.budgetView, 0), maxExpandedNodes = Atomics.load(section.budgetView, 1);
    const first = section.results.find(Boolean);
    const base = first?.assumptions || section.assumptions;
    const assumptions = {...base, maxExpandedNodes,
      straightOverrides:{...base?.straightOverrides, legIndices:section.straightLegs.flatMap((enabled, index) => enabled ? [index] : [])}};
    if(plan.settings?.useStreamCrossings&&plan.streams!==streamCounterInput){streamCounter=createStreamCrossings(plan.streams);streamCounterInput=plan.streams;}
    const result = mergeRouteLegResults(section.job, section.results, {expandedNodes, workers:slots.length, assumptions,streamCounter:plan.settings?.useStreamCrossings?streamCounter:null});
    store(section.job.key, {...result, requestId:section.job.key,...(result.status==='ok'?{}:{completedLegs:section.completedLegs})});
  }
  function dispatch() {
    if (sections.every(section => section.done)) { stop(); onUpdate(); return; }
    for (const slot of slots) {
      if (!slot.ready || slot.task) continue;
      const task = tasks.find(t => !t.started && !t.section.done);
      if (!task) continue;
      task.started = true; task.streamSearch=liveSearchPreview; slot.task = task; slot.progress = null;
      const {section, index} = task;
      section.assumptions ||= slot.assumptions;
      slot.worker.postMessage({type:'route', requestId:task.id, start:section.anchors[index], end:section.anchors[index + 1],
        waypoints:[], straightLegs:[section.straightLegs[index]],allowConstraintFallback:plan.allowConstraintFallback===true,
        ...(section.shared ? {sharedBudget:section.budget} : {remainingExpandedNodes:section.budgetView[1] - section.budgetView[0]}),streamSearch:task.streamSearch});
    }
    for (const section of sections) publishProgress(section);
    onUpdate();
  }
  function startLegs(generation, admission) {
    sections = jobs.filter(job => !cache.has(job.key)).map(job => {
      const anchors = anchorsFor(job);
      const straightLegs = job.straightLegs ?? Array(anchors.length - 1).fill(false);
      if (anchors.length > 102 || straightLegs.length !== anchors.length - 1 || !straightLegs.every(v => typeof v === 'boolean')) throw new Error('Invalid ordered route legs');
      const cap = plan.settings?.maxExpandedNodes ?? (straightLegs.every(Boolean) ? 0 : MAX_EXPANDED);
      if (!Number.isInteger(cap) || cap < 0 || cap > MAX_EXPANDED) throw new Error('Invalid route-search budget');
      const budget = admission.shared ? createSharedRouteBudget(cap) : new ArrayBuffer(12), budgetView = new Int32Array(budget);
      budgetView[1] = cap;
      // Published previews and merged geometry may be edited by consumers. Keep retained legs private.
      const results = cachedLegs(job).map(result => result && structuredClone(result)), completed = results.filter(Boolean).length;
      const expanded = results.reduce((sum, result) => sum + (result?.expandedNodes || 0), 0);
      budgetView[0] = Math.min(cap, expanded);
      return {job, anchors, straightLegs, budget, budgetView, shared:admission.shared, results, completedLegs:results.slice(),
        provisionalLegs:Array(anchors.length - 1),completed,reused:completed,overBudget:expanded > cap,done:false};
    });
    for (const section of sections) {
      if (section.overBudget) {
        section.done = true;
        store(section.job.key, {status:'budget-exceeded', message:'The retained route legs exceed the route-search budget.', completedLegs:section.completedLegs});
      } else if (section.completed === section.results.length) finishSection(section);
    }
    tasks = sections.flatMap((section, sectionIndex) => section.results.flatMap((result, index) => result || section.done ? [] : [{section, index, id:`${generation}:${sectionIndex}:${index}`, started:false}]));
    if (!tasks.length) { stop(); onUpdate(); return; }
    const slopeKey = JSON.stringify([plan.grid, plan.settings?.maxSlopeDegrees ?? 45]);
    if (sharedData && sharedData.original !== plan.buffer) sharedData = null;
    if ((admission.shared || sharedData) && (!sharedData || sharedData.slopeKey !== slopeKey)) {
      const buffer = sharedData?.buffer || (isShared(plan.buffer) ? plan.buffer : new SharedArrayBuffer(plan.buffer.byteLength));
      if (!sharedData && !isShared(plan.buffer)) new Uint8Array(buffer).set(new Uint8Array(plan.buffer));
      sharedData = {original:plan.buffer, buffer, slopeKey, slopeCellsBuffer:new SharedArrayBuffer(plan.grid.width * plan.grid.height)};
    }
    const buffer = sharedData?.buffer || (isShared(plan.buffer) ? plan.buffer : plan.buffer.slice(0));
    const init = {type:'init', grid:plan.grid, buffer, ...(sharedData ? {slopeCellsBuffer:sharedData.slopeCellsBuffer} : {}),
      settings:plan.settings, water:plan.water,maxHeatStates:admission.maxHeatStates||undefined, ...routingPreferenceData(plan, plan.settings)};
    for (let i = 0; i < admission.workers; i++) {
      const slot = {worker:makeWorker(), ready:false, task:null}; slots.push(slot);
      slot.worker.onmessage = ({data}) => {
        if (generation !== epoch) return;
        if (data.type === 'ready') { slot.ready = true; slot.assumptions = data.assumptions; dispatch(); return; }
        if (data.type === 'error' && !data.requestId) return fail(data.message || 'Could not initialise terrain routing');
        const task = slot.task;
        if (!task || data.requestId !== task.id) return;
        const section = task.section;
        if(data.type==='preview') {
          if(section.done||!liveSearchPreview||!task.streamSearch||data.legIndex!==0||!validPreview(section.job,task.index,data.preview))return;
          section.provisionalLegs=section.provisionalLegs.slice();section.provisionalLegs[task.index]=data.preview;
          publishProgress(section);onUpdate();
        }
        if (data.type === 'progress') { slot.progress = data.progress; publishProgress(section); onUpdate(); }
        if (data.type === 'result') {
          slot.task = null; slot.progress = null;
          if (!section.done) {
            if(section.provisionalLegs[task.index]){section.provisionalLegs=section.provisionalLegs.slice();section.provisionalLegs[task.index]=undefined;}
            if(data.status==='ok'&&!validLeg(section.job,task.index,data))return fail('A completed route leg did not match its required stops.');
            if (!section.shared) section.budgetView[0] += data.expandedNodes || 0;
            section.results[task.index] = data;
            if (data.status === 'ok') {
              section.completed++;section.completedLegs=section.completedLegs.slice();section.completedLegs[task.index]=data;
              rememberLeg(section.job, task.index, data);
            }
            if (data.status !== 'ok' || section.completed === section.results.length) finishSection(section);
          }
          dispatch();
        }
      };
      slot.worker.onerror = event => { if (generation === epoch) fail(event.message || 'Terrain routing worker failed'); };
      slot.worker.postMessage(init, isShared(buffer) ? undefined : [buffer]);
    }
  }
  function start(ignoreReservation=false) {
    if (!jobs.some(j => !cache.has(j.key))) return;
    const generation = epoch;
    try {
      const missing = jobs.filter(job => !cache.has(job.key)).map(job => cachedLegs(job));
      const taskCount = missing.reduce((sum, legs) => sum + legs.filter(leg => !leg).length, 0);
      if (!taskCount) return startLegs(generation, {workers:0, shared:false});
      const reservation=plan.memoryReservation;
      const reservedBytes=!ignoreReservation&&reservation?.active!==false&&typeof reservation?.until?.then==='function'?reservation.bytes:0;
      const admission = routeWorkerPlan({allowConstraintFallback:plan.allowConstraintFallback,grid:plan.grid, bufferBytes:plan.buffer.byteLength, sharedBuffer:isShared(plan.buffer),
        taskCount, settings:plan.settings, intermittentWaterBytes:intermittentWaterInputBytes(routingPreferenceData(plan,plan.settings).intermittentWater), streamBytes:streamInputBytes(routingPreferenceData(plan,plan.settings).streams),
        // Reserve the bounded cache's possible growth while workers run, not
        // just the legs retained before this generation started.
        heatmapBytes:routingPreferenceData(plan, plan.settings).heatmap?.data?.byteLength || 0,
        copernicusBytes:copernicusInputBytes(routingPreferenceData(plan,plan.settings).copernicus,{estimateVegetation:plan.settings?.useCopernicusVegetation,waterBufferMeters:plan.settings?.useCopernicusWater?plan.settings.satelliteWaterBufferMeters:0}),reservedBytes, retainedBytes:LEG_CACHE_BYTES+streamInputBytes(routingPreferenceData(plan,plan.settings).streams), sharedMemory, maxWorkers, memoryBudgetBytes});
      if(admission.waitingForMemory) {
        for(const job of jobs)if(!cache.has(job.key))pending.set(job.key,{status:'queued',message:'Scoring the recording before route calculation…'});
        onUpdate();
        const resume=()=>{if(generation===epoch)start(true);};
        reservation.until.then(resume,resume);return;
      }
      if (admission.shared || missing.some(legs => legs.some(Boolean))) startLegs(generation, admission); else startSequential(generation,admission);
    } catch (error) { fail(error.message); }
  }
  return {
    // Display preference only: never invalidate a route or change its cost key.
    // A synchronous search already running cannot receive worker messages, so
    // opt-in starts with the next request; disabling hides its snapshots now.
    setSearchPreview(enabled) {
      liveSearchPreview=enabled===true;
      if(liveSearchPreview)return;
      if(active)active.provisionalLegs=Array(active.completedLegs.length);
      for(const section of sections)section.provisionalLegs=Array(section.results.length);
      let changed=false;
      for(const [key,result]of pending)if(result.provisionalLegs?.some(Boolean)){
        pending.set(key,{...result,provisionalLegs:Array(result.provisionalLegs.length)});changed=true;
      }
      if(changed)onUpdate();
    },
    update(value, retry = false) {
      const dataKey = value.dataKey ?? JSON.stringify([value.grid, value.water ?? null]);
      const inputs = routingPreferenceData(value, value.settings);
      if(inputs.streams!==streamCounterInput){streamCounter=null;streamCounterInput=null;}
      const scope = JSON.stringify([value.caseId, dataKey, value.grid, value.settings,value.allowConstraintFallback===true, inputId(value.buffer), inputId(value.water), inputId(inputs.trails),
        inputId(inputs.heatmap), inputId(inputs.heatmap?.data), inputs.heatmap && [inputs.heatmap.source, inputs.heatmap.revision, inputs.heatmap.activity],
        inputId(inputs.intermittentWater),inputId(inputs.streams),inputId(inputs.glaciers),inputId(inputs.vegetation),inputId(inputs.copernicus),inputs.copernicus?.provenance,
        inputs.copernicus?.tiles?.map(tile=>[tile.z,tile.x,tile.y,inputId(tile.pixels)])]);
      // Resource changes restart only unfinished work; completed route cache
      // keys stay independent of scheduling. A new scorer must not start next
      // to a pool admitted after an earlier scorer had already finished.
      const nextSignature = JSON.stringify([scope, value.sections.map(s => [s.id, s.start, s.end, s.waypoints, s.straightLegs]), value.memoryReservation?.id]);
      if (!retry && nextSignature === signature) return;
      stop(); plan = {...value, settings:structuredClone(value.settings)}; signature = nextSignature;
      jobs = value.sections.map(s => ({...structuredClone(s), scope, key:JSON.stringify([scope, s.start, s.end, s.waypoints, s.straightLegs])})); pending = new Map();
      if (retry) for (const job of jobs) {
        cache.delete(job.key);
        for (let index = 0; index < anchorsFor(job).length - 1; index++) {
          const key = legKey(job, index), entry = legCache.get(key);
          if (entry) { legCacheBytes -= entry.bytes; legCache.delete(key); }
        }
      }
      for (const job of jobs) if (!cache.has(job.key)) pending.set(job.key, {status:'queued'});
      onUpdate(); timer = setTimeout(start, delay);
    },
    result(sectionId) {
      const job = jobs.find(j => j.id === sectionId);
      return job ? cache.get(job.key) || pending.get(job.key) : null;
    },
    reset() { stop(); plan = null; sharedData = null;streamCounter=null;streamCounterInput=null; signature = ''; jobs = []; pending.clear(); onUpdate(); },
  };
}
