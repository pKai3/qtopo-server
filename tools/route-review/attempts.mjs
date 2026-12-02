import {routingPreferenceData} from './routing-mode.mjs';

// One worker at a time. Geometry edits cancel obsolete work; late messages can
// never attach a path to newer endpoints or waypoints. Notes do not reroute.
export function routeSearchProgress(result) {
  if(result?.status!=='running')return null;
  const p=result.progress,count=p?.expandedNodes??0,budget=p?.maxExpandedNodes;
  return {count,budget:Number.isFinite(budget)&&budget>0?budget:null,
    label:p?`Leg ${p.leg} of ${p.legs} · ${count.toLocaleString()} search steps${budget>0?` · ${Math.round(count/budget*100)}% of search budget`:''}`:'Starting route search…'};
}
export function createAttemptQueue({ makeWorker, onUpdate, delay = 300 }) {
  const cache = new Map();
  let plan = null, signature = '', worker = null, timer, epoch = 0, active = null;
  let jobs = [], pending = new Map();
  const keyFor = (caseId, s, settings, dataKey) => JSON.stringify([caseId, dataKey, s.start, s.end, s.waypoints, s.straightLegs, settings]);
  function stop() {
    clearTimeout(timer); epoch++; worker?.terminate(); worker = null; active = null;
  }
  function store(key, result) {
    cache.delete(key); cache.set(key, result);
    while (cache.size > 100) cache.delete(cache.keys().next().value);
  }
  function fail(message) {
    for (const job of jobs) if (!cache.has(job.key)) store(job.key, {status:'error',message});
    stop(); onUpdate();
  }
  function next() {
    const job = jobs.find(j => !cache.has(j.key));
    if (!job) { stop(); onUpdate(); return; }
    active = job;
    pending.set(job.key, {status:'running'}); onUpdate();
    worker.postMessage({type:'route',requestId:job.key,start:job.start,end:job.end,waypoints:job.waypoints,straightLegs:job.straightLegs});
  }
  function start() {
    if (!jobs.some(j => !cache.has(j.key))) return;
    const generation = epoch;
    try {
      worker = makeWorker();
      worker.onmessage = ({data}) => {
        if (generation !== epoch) return;
        if (data.type === 'ready') return next();
        if (data.type === 'error' && !data.requestId) return fail(data.message || 'Could not initialise terrain routing');
        if (!active || data.requestId !== active.key) return;
        if (data.type === 'progress') { pending.set(active.key, {status:'running',progress:data.progress}); onUpdate(); }
        if (data.type === 'result') {
          store(active.key, data); active = null; onUpdate(); next();
        }
      };
      worker.onerror = event => { if (generation === epoch) fail(event.message || 'Terrain routing worker failed'); };
      const buffer = plan.buffer.slice(0);
      worker.postMessage({type:'init',grid:plan.grid,buffer,settings:plan.settings,water:plan.water,...routingPreferenceData(plan,plan.settings)}, [buffer]);
    } catch (error) { fail(error.message); }
  }
  return {
    update(value, retry = false) {
      const dataKey=value.dataKey??JSON.stringify([value.grid,value.water??null]);
      const nextSignature = JSON.stringify([value.caseId, dataKey, value.sections.map(s => [s.id,s.start,s.end,s.waypoints,s.straightLegs]),value.settings]);
      if (!retry && nextSignature === signature) return;
      stop(); plan = {...value,settings:structuredClone(value.settings)}; signature = nextSignature;
      jobs = value.sections.map(s => ({...s,key:keyFor(value.caseId,s,value.settings,dataKey)})); pending = new Map();
      if (retry) for (const job of jobs) cache.delete(job.key);
      for (const job of jobs) if (!cache.has(job.key)) pending.set(job.key,{status:'queued'});
      onUpdate(); timer = setTimeout(start, delay);
    },
    result(sectionId) {
      const job = jobs.find(j => j.id === sectionId);
      return job ? cache.get(job.key) || pending.get(job.key) : null;
    },
    reset() { stop(); plan = null; signature = ''; jobs = []; pending.clear(); },
  };
}
