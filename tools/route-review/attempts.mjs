import {routingPreferenceData} from './routing-mode.mjs';
import {MAX_EXPANDED, createSharedRouteBudget, mergeRouteLegResults} from './routing.mjs';

const MiB = 1024 * 1024;
const isShared = buffer => typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer;

// The DEM and native-cell slope memo are shared; search arrays and heaps are
// private to each router. This is a conservative admission estimate, not a
// claim about browser memory availability. Never copy a large DEM per leg.
export function routeWorkerPlan({grid, bufferBytes, sharedBuffer = false, taskCount = 1, settings = {}, heatmapBytes = 0,
  sharedMemory = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated === true,
  maxWorkers = Math.min(4, globalThis.navigator?.hardwareConcurrency || 2),
  memoryBudgetBytes = Math.min(2048 * MiB, (globalThis.navigator?.deviceMemory || 8) * 1024 * MiB * 0.3)} = {}) {
  const cells = grid?.width * grid?.height;
  if (!sharedMemory || !Number.isSafeInteger(cells) || cells < 1 || !Number.isFinite(bufferBytes)) return {workers:1, shared:false, reason:'Shared memory unavailable'};
  const [,dx,,y0,,dy] = grid.transform || [];
  const scale = 6371008.8 / 6378137 / Math.cosh((y0 + grid.height * dy / 2) / 6378137);
  if (!(dx > 0 && dy < 0 && scale > 0)) return {workers:1, shared:false, reason:'Unusable grid spacing'};
  const spacing = settings.latticeSpacingMetres ?? 4, maxNodes = settings.maxLatticeNodes ?? 2000000;
  let sx = Math.max(1, Math.round(spacing / (dx * scale))), sy = Math.max(1, Math.round(spacing / (-dy * scale)));
  const nodes = () => (Math.ceil((grid.width - 1) / sx) + 1) * (Math.ceil((grid.height - 1) / sy) + 1);
  // Invalid settings are left for the router's normal validation, without an
  // unbounded planning loop on malformed data.
  if (!Number.isFinite(spacing) || spacing < 1 || spacing > 20 || !Number.isInteger(maxNodes) || maxNodes < 16 || maxNodes > 2000000) return {workers:1, shared:false, reason:'Invalid router settings'};
  while (nodes() > maxNodes) { if (grid.width / sx >= grid.height / sy) sx++; else sy++; }
  const sharedBytes = bufferBytes * (sharedBuffer ? 1 : 2) + cells;
  // 120 bytes/node for typed arrays; allow another 72 plus a fixed reserve for
  // heap entries, trail vertices and worker runtime. Heat has a private memo.
  const perWorkerBytes = nodes() * 192 + 32 * MiB + heatmapBytes * 3;
  const limit = Math.max(1, Math.min(4, Math.floor(maxWorkers) || 1, taskCount));
  const workers = Math.max(1, Math.min(limit, Math.floor((memoryBudgetBytes - sharedBytes) / perWorkerBytes)));
  return {workers, shared:workers > 1, sharedBytes, perWorkerBytes, estimatedBytes:sharedBytes + workers * perWorkerBytes,
    memoryBudgetBytes, reason:workers > 1 ? 'Shared DEM and slope cache; bounded private search arrays' : 'Single-worker fallback under the parallel memory/concurrency bound'};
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
export function createAttemptQueue({makeWorker, onUpdate, delay = 300, maxWorkers, memoryBudgetBytes,
  sharedMemory = typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated === true}) {
  const cache = new Map();
  let plan = null, signature = '', worker = null, timer, epoch = 0, active = null;
  let jobs = [], pending = new Map(), slots = [], sections = [], tasks = [];
  let sharedData = null;
  const keyFor = (caseId, s, settings, dataKey) => JSON.stringify([caseId, dataKey, s.start, s.end, s.waypoints, s.straightLegs, settings]);
  function stop() {
    clearTimeout(timer); epoch++;
    for (const section of sections) Atomics.store(section.budgetView, 2, 1);
    worker?.terminate(); worker = null; active = null;
    for (const slot of slots) slot.worker.terminate();
    slots = []; sections = []; tasks = [];
  }
  function store(key, result) {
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
    pending.set(job.key, {status:'running',completedLegs:active.completedLegs}); onUpdate();
    worker.postMessage({type:'route', requestId:job.key, start:job.start, end:job.end, waypoints:job.waypoints, straightLegs:job.straightLegs,streamLegs:true});
  }
  function validLeg(job,index,result) {
    const anchors=[job.start,...(job.waypoints||[]),job.end],points=result?.points;
    return Number.isInteger(index)&&index>=0&&index<anchors.length-1&&result?.status==='ok'&&Array.isArray(points)&&points.length>=2
      &&points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))
      &&points[0].every((v,k)=>v===anchors[index][k])&&points.at(-1).every((v,k)=>v===anchors[index+1][k]);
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
  function startSequential(generation) {
    worker = makeWorker();
    worker.onmessage = ({data}) => {
      if (generation !== epoch) return;
      if (data.type === 'ready') return next();
      if (data.type === 'error' && !data.requestId) return fail(data.message || 'Could not initialise terrain routing');
      if (!active || data.requestId !== active.key) return;
      if(data.type==='leg') {
        if(!validLeg(active,data.legIndex,data.result))return fail('A completed route leg did not match its required stops.');
        if(active.completedLegs[data.legIndex])return;
        active.completedLegs=active.completedLegs.slice();active.completedLegs[data.legIndex]=data.result;
        const previous=pending.get(active.key);
        pending.set(active.key,{...previous,status:'running',completedLegs:active.completedLegs,progress:{...previous?.progress,
          activeWorkers:1,workerLimit:1,completedLegs:active.completedLegs.filter(Boolean).length,legs:active.completedLegs.length}});onUpdate();
      }
      if (data.type === 'progress') {
        pending.set(active.key, {status:'running',completedLegs:active.completedLegs, progress:{...data.progress, activeWorkers:1, workerLimit:1, completedLegs:active.completedLegs.filter(Boolean).length}}); onUpdate();
      }
      if (data.type === 'result') { store(active.key, finishStream(active,data)); active = null; onUpdate(); next(); }
    };
    worker.onerror = event => { if (generation === epoch) fail(event.message || 'Terrain routing worker failed'); };
    const slopeKey = JSON.stringify([plan.grid, plan.settings?.maxSlopeDegrees ?? 45]);
    if (sharedData && (sharedData.original !== plan.buffer || sharedData.slopeKey !== slopeKey)) sharedData = null;
    const buffer = isShared(plan.buffer) ? plan.buffer : sharedData?.buffer || plan.buffer.slice(0);
    worker.postMessage({type:'init', grid:plan.grid, buffer, settings:plan.settings, water:plan.water,
      ...(sharedData ? {slopeCellsBuffer:sharedData.slopeCellsBuffer} : {}),
      ...routingPreferenceData(plan, plan.settings)}, isShared(buffer) ? [] : [buffer]);
  }
  function publishProgress(section) {
    if (section.done) return;
    const activeSlots = slots.filter(slot => slot.task?.section === section);
    pending.set(section.job.key, {status:activeSlots.length || section.completed ? 'running' : 'queued',completedLegs:section.completedLegs, progress:{
      expandedNodes:Atomics.load(section.budgetView, 0), maxExpandedNodes:Atomics.load(section.budgetView, 1),
      activeWorkers:activeSlots.length, workerLimit:slots.length, completedLegs:section.completed, legs:section.results.length,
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
    const result = mergeRouteLegResults(section.job, section.results, {expandedNodes, workers:slots.length, assumptions});
    store(section.job.key, {...result, requestId:section.job.key,...(result.status==='ok'?{}:{completedLegs:section.completedLegs})});
  }
  function dispatch() {
    if (sections.every(section => section.done)) { stop(); onUpdate(); return; }
    for (const slot of slots) {
      if (!slot.ready || slot.task) continue;
      const task = tasks.find(t => !t.started && !t.section.done);
      if (!task) continue;
      task.started = true; slot.task = task; slot.progress = null;
      const {section, index} = task;
      section.assumptions ||= slot.assumptions;
      slot.worker.postMessage({type:'route', requestId:task.id, start:section.anchors[index], end:section.anchors[index + 1],
        waypoints:[], straightLegs:[section.straightLegs[index]], sharedBudget:section.budget});
    }
    for (const section of sections) publishProgress(section);
    onUpdate();
  }
  function startParallel(generation, admission) {
    const slopeKey = JSON.stringify([plan.grid, plan.settings?.maxSlopeDegrees ?? 45]);
    if (!sharedData || sharedData.original !== plan.buffer || sharedData.slopeKey !== slopeKey) {
      const sameDem = sharedData?.original === plan.buffer;
      const buffer = isShared(plan.buffer) ? plan.buffer : sameDem ? sharedData.buffer : new SharedArrayBuffer(plan.buffer.byteLength);
      if (!isShared(plan.buffer) && !sameDem) new Uint8Array(buffer).set(new Uint8Array(plan.buffer));
      sharedData = {original:plan.buffer, buffer, slopeKey, slopeCellsBuffer:new SharedArrayBuffer(plan.grid.width * plan.grid.height)};
    }
    sections = jobs.filter(job => !cache.has(job.key)).map(job => {
      const anchors = [job.start, ...(job.waypoints || []), job.end];
      const straightLegs = job.straightLegs ?? Array(anchors.length - 1).fill(false);
      if (anchors.length > 102 || straightLegs.length !== anchors.length - 1 || !straightLegs.every(v => typeof v === 'boolean')) throw new Error('Invalid ordered route legs');
      const budget = createSharedRouteBudget(plan.settings?.maxExpandedNodes ?? (straightLegs.every(Boolean) ? 0 : MAX_EXPANDED));
      return {job, anchors, straightLegs, budget, budgetView:new Int32Array(budget), results:Array(anchors.length - 1), completedLegs:Array(anchors.length-1),completed:0, done:false};
    });
    tasks = sections.flatMap((section, sectionIndex) => Array.from({length:section.results.length}, (_, index) => ({section, index, id:`${generation}:${sectionIndex}:${index}`, started:false})));
    const init = {type:'init', grid:plan.grid, buffer:sharedData.buffer, slopeCellsBuffer:sharedData.slopeCellsBuffer,
      settings:plan.settings, water:plan.water, ...routingPreferenceData(plan, plan.settings)};
    for (let i = 0; i < admission.workers; i++) {
      const slot = {worker:makeWorker(), ready:false, task:null}; slots.push(slot);
      slot.worker.onmessage = ({data}) => {
        if (generation !== epoch) return;
        if (data.type === 'ready') { slot.ready = true; slot.assumptions = data.assumptions; dispatch(); return; }
        if (data.type === 'error' && !data.requestId) return fail(data.message || 'Could not initialise terrain routing');
        const task = slot.task;
        if (!task || data.requestId !== task.id) return;
        const section = task.section;
        if (data.type === 'progress') { slot.progress = data.progress; publishProgress(section); onUpdate(); }
        if (data.type === 'result') {
          slot.task = null; slot.progress = null;
          if (!section.done) {
            if(data.status==='ok'&&!validLeg(section.job,task.index,data))return fail('A completed route leg did not match its required stops.');
            section.results[task.index] = data;
            if (data.status === 'ok') {section.completed++;section.completedLegs=section.completedLegs.slice();section.completedLegs[task.index]=data;}
            if (data.status !== 'ok' || section.completed === section.results.length) finishSection(section);
          }
          dispatch();
        }
      };
      slot.worker.onerror = event => { if (generation === epoch) fail(event.message || 'Terrain routing worker failed'); };
      slot.worker.postMessage(init);
    }
  }
  function start() {
    if (!jobs.some(j => !cache.has(j.key))) return;
    const generation = epoch;
    try {
      const admission = routeWorkerPlan({grid:plan.grid, bufferBytes:plan.buffer.byteLength, sharedBuffer:isShared(plan.buffer),
        taskCount:jobs.filter(j => !cache.has(j.key)).reduce((sum, job) => sum + (job.waypoints?.length || 0) + 1, 0), settings:plan.settings,
        heatmapBytes:routingPreferenceData(plan, plan.settings).heatmap?.data?.byteLength || 0, sharedMemory, maxWorkers, memoryBudgetBytes});
      if (admission.shared) startParallel(generation, admission); else startSequential(generation);
    } catch (error) { fail(error.message); }
  }
  return {
    update(value, retry = false) {
      const dataKey = value.dataKey ?? JSON.stringify([value.grid, value.water ?? null]);
      const nextSignature = JSON.stringify([value.caseId, dataKey, value.sections.map(s => [s.id, s.start, s.end, s.waypoints, s.straightLegs]), value.settings]);
      if (!retry && nextSignature === signature) return;
      stop(); plan = {...value, settings:structuredClone(value.settings)}; signature = nextSignature;
      jobs = value.sections.map(s => ({...structuredClone(s), key:keyFor(value.caseId, s, value.settings, dataKey)})); pending = new Map();
      if (retry) for (const job of jobs) cache.delete(job.key);
      for (const job of jobs) if (!cache.has(job.key)) pending.set(job.key, {status:'queued'});
      onUpdate(); timer = setTimeout(start, delay);
    },
    result(sectionId) {
      const job = jobs.find(j => j.id === sectionId);
      return job ? cache.get(job.key) || pending.get(job.key) : null;
    },
    reset() { stop(); plan = null; sharedData = null; signature = ''; jobs = []; pending.clear(); },
  };
}
