import {createAttemptQueue} from './attempts.mjs';
import {routingPreferenceData} from './routing-mode.mjs';

const unfinished = status => !status || status === 'queued' || status === 'running';
const ordered = value => {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
  return value;
};
const settingsKey = value => JSON.stringify(ordered(value ?? {}));

/**
 * Multiplex alternative routes with different settings through one attempt queue.
 * A plan may supply section.settings and inputsForSettings(settings). A null
 * callback result postpones that profile until its data is available. Priority
 * orders the next pending group and its jobs, not a search already in progress.
 */
export function createMultiAttemptQueue({onUpdate, createQueue = createAttemptQueue, ...options} = {}) {
  const inputIds = new WeakMap();
  let nextInputId = 0;
  let entries = new Map(), finished = new Map(), retries = new Map();
  let active = null, priority = null, notificationPosted = false, pumpPosted = false;
  const id = value => {
    if (!value || typeof value !== 'object') return null;
    if (!inputIds.has(value)) inputIds.set(value, ++nextInputId);
    return inputIds.get(value);
  };
  const notify = () => {
    if (notificationPosted) return;
    notificationPosted = true;
    queueMicrotask(() => { notificationPosted = false; onUpdate?.(); });
  };
  const schedule = () => {
    if (pumpPosted) return;
    pumpPosted = true;
    queueMicrotask(() => { pumpPosted = false; pump(); });
  };
  const queue = createQueue({...options, onUpdate: () => {
    if (active) capture();
    notify();
    schedule();
  }});

  // Match the existing queue's input identity boundary. Geometry/settings
  // changes and replacement data invalidate results, not just changes of label.
  function profileKey(input) {
    const p = routingPreferenceData(input, input.settings);
    return JSON.stringify([
      input.caseId, input.dataKey ?? null, input.grid, input.settings,
      id(input.buffer), id(input.water), id(p.trails), id(p.heatmap), id(p.heatmap?.data),
      p.heatmap && [p.heatmap.source, p.heatmap.revision, p.heatmap.activity],
      id(p.intermittentWater), id(p.streams), id(p.glaciers), id(p.vegetation), id(p.copernicus),
      p.copernicus?.provenance, p.copernicus?.tiles?.map(tile => [tile.z, tile.x, tile.y, id(tile.pixels)])
    ]);
  }
  function capture() {
    if (!active) return;
    for (const entry of active.entries) {
      if (entries.get(entry.id)?.key !== entry.key) continue;
      const result = queue.result(entry.id);
      if (!unfinished(result?.status)) {
        finished.set(entry.id, {key:entry.key, result});
        retries.delete(entry.id);
      }
    }
  }
  function clearActive() {
    active = null;
    queue.reset();
  }
  function pump() {
    if (active) {
      if (active.entries.some(e => finished.get(e.id)?.key !== e.key)) return;
      active = null;
    }
    const waiting = [...entries.values()].filter(e => e.group && finished.get(e.id)?.key !== e.key);
    if (!waiting.length) return;
    const lead = waiting.find(e => e.id === priority) || waiting[0];
    const force = retries.get(lead.id) === lead.key;
    // A forced retry must not clear the cache for unaffected jobs in its profile.
    const batch = force ? [lead] : [lead, ...waiting.filter(e =>
      e.id !== lead.id && e.group === lead.group && retries.get(e.id) !== e.key)];
    active = {entries:batch, reservation:lead.input.memoryReservation?.id};
    try {
      queue.update({...lead.input, sections:batch.map(e => e.section)}, force);
      // When every route is a cache hit there may be no worker callback.
      capture();
      if (batch.every(e => finished.get(e.id)?.key === e.key)) schedule();
    } catch (error) {
      for (const e of batch) {
        finished.set(e.id, {key:e.key, result:{status:'error',message:error.message || 'Could not schedule the route.'}});
        retries.delete(e.id);
      }
      clearActive();
      schedule();
    }
    notify();
  }
  return {
    update(value, retry = false) {
      capture();
      const {sections = [], prioritySectionId, inputsForSettings, ...base} = value;
      priority = prioritySectionId ?? null;
      const next = new Map(), profiles = new Map();
      for (const s of sections) {
        const settings = ordered(s.settings ?? base.settings ?? {});
        const key = settingsKey(settings);
        if (!profiles.has(key)) {
          try {
            const selectedInputs = inputsForSettings ? inputsForSettings(settings) : {};
            const input = selectedInputs === null ? null : {...base, ...selectedInputs, settings};
            profiles.set(key, {input, group:input ? profileKey(input) : null});
          } catch (error) {
            profiles.set(key, {input:null, group:null, error:error.message || 'Could not load route inputs.'});
          }
        }
        const profile = profiles.get(key);
        const {settings:unused, ...section} = s;
        const routeKey = JSON.stringify([profile.group ?? key, profile.error ?? null,
          section.start, section.end, section.waypoints, section.straightLegs]);
        next.set(s.id, {id:s.id, key:routeKey, section, ...profile});
      }
      let changed = next.size !== entries.size;
      for (const [sectionId,e] of entries) {
        if (next.get(sectionId)?.key === e.key && next.get(sectionId)?.group === e.group) continue;
        finished.delete(sectionId);
        retries.delete(sectionId);
        changed = true;
      }
      const retryId = typeof retry === 'string' ? retry : priority;
      const forcing = retry ? [...next.values()].filter(e => e.group && (retryId == null || e.id === retryId)) : [];
      for (const e of forcing) {
        finished.delete(e.id);
        retries.set(e.id,e.key);
      }
      entries = next;
      const forcedIds = new Set(forcing.map(e => e.id));
      if (active && (active.entries.some(e => entries.get(e.id)?.key !== e.key ||
        entries.get(e.id)?.group !== e.group || forcedIds.has(e.id)) ||
        active.reservation !== entries.get(active.entries[0].id)?.input?.memoryReservation?.id)) {
        clearActive();
        changed = true;
      }
      if (changed || forcing.length) notify();
      schedule();
    },
    result(sectionId) {
      const entry = entries.get(sectionId);
      if (!entry) return null;
      if (entry.error) return {status:'error',message:entry.error};
      const done = finished.get(sectionId);
      if (done?.key === entry.key) return done.result;
      if (active?.entries.some(e => e.id === sectionId && e.key === entry.key)) return queue.result(sectionId) || {status:'queued'};
      return entry.group ? {status:'queued'} : {status:'queued',message:'Waiting for this route’s map inputs…'};
    },
    reset() {
      entries.clear(); finished.clear(); retries.clear(); priority = null;
      clearActive();
      notify();
    },
    setSearchPreview(enabled) { queue.setSearchPreview(enabled); },
  };
}
