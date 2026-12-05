const { Worker } = require('node:worker_threads');
const { availableParallelism, cpus } = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseTile } = require('./providers');
const { regionDetailTier } = require('./vector-regions');
const { httpError } = require('./utils');

const MAX_INPUT = 32 * 1024 * 1024;
const stopped = () => httpError('Vector transform pool is closed', 503);
const cancelled = signal => signal.reason || Object.assign(new Error('Vector transform cancelled'), { name: 'AbortError' });
function copyExclusion(value) {
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  const rectangles = Array.isArray(value[0]) ? value : [value];
  if (rectangles.length > 8 || Array.from(rectangles).some(bounds => !Array.isArray(bounds) || bounds.length !== 4 || !Array.from(bounds).every(Number.isFinite)
      || bounds[0] >= bounds[2] || bounds[1] >= bounds[3] || bounds[0] < -180 || bounds[2] > 180 || bounds[1] < -85.051129 || bounds[3] > 85.051129)) return undefined;
  // Queue options must own every nested array: a caller may reuse or edit its
  // bounds while this job waits for a worker. Equivalent single boxes share a key.
  const unique = [...new Map(rectangles.map(bounds => [bounds.join(','), [...bounds]])).values()];
  return unique.length === 1 ? unique[0] : unique;
}
function createVectorTransformPool({ workers = Number(process.env.VECTOR_TRANSFORM_WORKERS || Math.min(4, availableParallelism?.() || cpus().length)),
  queueLimit = 128, queueBytes = 64 * 1024 * 1024, cacheBytes = 32 * 1024 * 1024 } = {}) {
  if (!Number.isInteger(workers) || workers < 1 || workers > 16) throw new Error('VECTOR_TRANSFORM_WORKERS must be between 1 and 16');
  if (!Number.isInteger(queueLimit) || queueLimit < 0 || queueLimit > 128 || !Number.isSafeInteger(queueBytes) || queueBytes < 0 || queueBytes > 64 * 1024 * 1024
      || !Number.isSafeInteger(cacheBytes) || cacheBytes < 0 || cacheBytes > 32 * 1024 * 1024) throw new Error('Invalid vector transform queue/cache limits');
  const slots = [], queue = [], jobs = new Map(), cache = new Map();
  const counters = { requests: 0, completed: 0, failed: 0, rejected: 0, cacheHits: 0, inflightHits: 0, workerRestarts: 0 };
  let closed = false, nextId = 0, waitingBytes = 0, retainedBytes = 0, closing;
  function cacheResult(key, data) {
    if (data.length > cacheBytes || !cacheBytes) return;
    cache.set(key, data); retainedBytes += data.length;
    while (retainedBytes > cacheBytes || cache.size > 512) { const first = cache.keys().next().value; retainedBytes -= cache.get(first).length; cache.delete(first); }
  }
  function settle(job, error, data) {
    jobs.delete(job.key);
    for (const waiter of job.waiters) {
      waiter.signal?.removeEventListener('abort', waiter.abort);
      if (error) waiter.reject(error); else waiter.resolve(data);
    }
    job.waiters.clear();
  }
  function drain() {
    if (closed) return;
    for (const slot of slots) {
      if (!slot.alive || slot.current || !queue.length) continue;
      const job = queue.shift(); waitingBytes -= job.size; slot.current = job; job.active = true;
      const bytes = job.input.buffer; job.input = null;
      slot.worker.ref();
      try { slot.worker.postMessage({ id: job.id, bytes, options: job.options }, [bytes]); }
      catch (error) { fail(slot, error); }
    }
  }
  function fail(slot, error) {
    if (!slot.alive) return;
    slot.alive = false;
    if (slot.current) { counters.failed++; settle(slot.current, httpError(`Vector transform worker failed: ${error.message}`, 502)); slot.current = null; }
    slot.worker.terminate().catch(() => {});
    if (!closed) { counters.workerRestarts++; slots[slot.index] = spawn(slot.index); drain(); }
  }
  function spawn(index) {
    // Test runner / inspector flags inherited by default can prevent workers
    // starting. Geometry workers need no parent command-line execution flags.
    const worker = new Worker(path.join(__dirname, 'vector-transform-worker.js'), { execArgv: [] });
    const slot = { index, worker, alive: true, current: null };
    worker.on('message', result => {
      if (!slot.alive || closed) return;
      const job = slot.current;
      if (!job || !result || result.id !== job.id || (!result.error && !(result.bytes instanceof ArrayBuffer))) return fail(slot, new Error('Invalid worker response'));
      slot.current = null; worker.unref();
      if (result.error) { counters.failed++; settle(job, Object.assign(new Error(result.error.message), { name: result.error.name, status: result.error.status })); }
      else { const data = Buffer.from(result.bytes); counters.completed++; cacheResult(job.key, data); settle(job, null, data); }
      drain();
    });
    worker.on('error', error => fail(slot, error));
    worker.on('exit', code => { if (slot.alive && !closed) fail(slot, new Error(`Unexpected exit ${code}`)); });
    worker.unref(); return slot;
  }
  function interest(job, signal) {
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal };
      waiter.abort = () => {
        if (!job.waiters.delete(waiter)) return;
        signal.removeEventListener('abort', waiter.abort); reject(cancelled(signal));
        if (!job.active && !job.waiters.size) {
          const index = queue.indexOf(job);
          if (index >= 0) { queue.splice(index, 1); waitingBytes -= job.size; }
          jobs.delete(job.key); job.input = null;
        }
        // An active request may finish into the cache; other callers remain
        // interested and one cancelled HTTP connection cannot kill their work.
      };
      job.waiters.add(waiter); signal?.addEventListener('abort', waiter.abort, { once: true });
      if (signal?.aborted) waiter.abort();
    });
  }
  for (let i = 0; i < workers; i++) slots.push(spawn(i));
  return {
    transform(bytes, { region = null, regionDetail = null, tile, normalize = false, exclusion = null } = {}, { signal } = {}) {
      counters.requests++;
      if (closed) return Promise.reject(stopped());
      if (signal?.aborted) return Promise.reject(cancelled(signal));
      if (!(bytes instanceof Uint8Array) || bytes.length > MAX_INPUT) return Promise.reject(httpError('Vector transform input exceeds 32 MiB or is invalid', 413));
      tile = parseTile(tile || {}, 22);
      exclusion = copyExclusion(exclusion);
      if (!tile || (region !== null && !['qld', 'nsw', 'vic', 'world', 'canada'].includes(region)) || typeof normalize !== 'boolean'
          || (regionDetail !== null && (!Number.isInteger(regionDetail) || regionDetail < 0 || regionDetail > 22))
          || exclusion === undefined) {
        return Promise.reject(httpError('Invalid vector transform options', 400));
      }
      // Camera zooms within one boundary-detail tier produce identical pixels.
      // Share both active work and retained results before choosing a worker.
      regionDetail = region ? regionDetailTier(regionDetail) : null;
      const options = { region, regionDetail, tile, normalize, exclusion }, key = createHash('sha256').update(bytes).update(JSON.stringify(options)).digest('hex');
      if (cache.has(key)) { counters.cacheHits++; const result = cache.get(key); cache.delete(key); cache.set(key, result); return Promise.resolve(result); }
      const previous = jobs.get(key);
      if (previous) { counters.inflightHits++; return interest(previous, signal); }
      const canStart = slots.some(slot => slot.alive && !slot.current) && !queue.length;
      if (!canStart && (queue.length >= queueLimit || waitingBytes + bytes.length > queueBytes)) { counters.rejected++; return Promise.reject(httpError('Vector transform queue is full', 503)); }
      const job = { id: ++nextId, key, options, size: bytes.length, input: Uint8Array.from(bytes), active: false, waiters: new Set() };
      jobs.set(key, job); queue.push(job); waitingBytes += job.size;
      const result = interest(job, signal); drain(); return result;
    },
    get stats() { return { ...counters, workers: slots.filter(slot => slot.alive).length, active: slots.filter(slot => slot.current).length,
      queued: queue.length, queueBytes: waitingBytes, queueLimit, queueByteLimit: queueBytes, cacheBytes: retainedBytes, cacheEntries: cache.size, closed }; },
    close() {
      if (closing) return closing;
      closed = true;
      for (const job of jobs.values()) settle(job, stopped());
      queue.length = 0; waitingBytes = 0; cache.clear(); retainedBytes = 0;
      closing = Promise.all(slots.map(slot => { slot.alive = false; slot.current = null; return slot.worker.terminate().catch(() => {}); })).then(() => {});
      return closing;
    },
  };
}
module.exports = { createVectorTransformPool };
