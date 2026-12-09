const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const { availableParallelism } = require('node:os');
const { WorkQueue } = require('./queue');
const { repairBcMatte, createBcMatteProcessor, outlineBcFallback } = require('./bc-imagery-matte');

if (!isMainThread) {
  const processor = createBcMatteProcessor();
  parentPort.on('message', ({ pixels, tiles, keys, edge, neighbors, withOutline, separateOutline, fit = true }) => {
    try {
      if (tiles) {
        const result = processor.process(tiles, edge, keys);
        parentPort.postMessage(result, result.stroke ?
          [result.pixels.buffer, result.stroke.buffer] : [result.pixels.buffer]);
        return;
      }
      const changed = repairBcMatte(pixels, edge, false, neighbors, fit);
      const stroke = withOutline && separateOutline ? new Uint8ClampedArray(pixels.length) : undefined;
      const outlined = withOutline && outlineBcFallback(pixels, edge, neighbors, stroke, separateOutline);
      parentPort.postMessage({ pixels, changed, outlined, stroke: outlined ? stroke : undefined },
        stroke && outlined ? [pixels.buffer, stroke.buffer] : [pixels.buffer]);
    } catch (error) {
      parentPort.postMessage({ error: error.message });
    }
  });
}

function createBcMattePool({ workers = Math.min(4, Math.max(1, availableParallelism() - 1)) } = {}) {
  const queue = new WorkQueue(workers, 128);
  const slots = new Set(), idle = [];
  let closed = false, closing;
  function spawn() {
    const worker = new Worker(__filename, { execArgv: [] });
    const slot = { worker, current: null };
    slots.add(slot);
    const fail = error => {
      if (!slots.delete(slot)) return;
      const i = idle.indexOf(slot);
      if (i >= 0) idle.splice(i, 1);
      slot.current?.reject(error);
      slot.current = null;
      worker.terminate().catch(() => {});
    };
    slot.fail = fail;
    worker.on('error', fail);
    worker.on('exit', code => fail(new Error('BC imagery worker exited: ' + code)));
    worker.on('message', result => {
      const job = slot.current;
      if (!job || !slots.has(slot)) return;
      slot.current = null;
      idle.push(slot);
      worker.unref();
      if (result.error) job.reject(new Error(result.error));
      else job.resolve(result);
    });
    return slot;
  }
  function runJob(makeJob, priority) {
    return queue.run(() => new Promise((resolve, reject) => {
      if (closed) return reject(new Error('BC imagery worker pool is closed'));
      const [job, transfer] = makeJob(), slot = idle.pop() || spawn();
      slot.worker.ref();
      slot.current = { resolve, reject };
      try { slot.worker.postMessage(job, transfer); }
      catch (error) { slot.fail(error); }
    }), { priority });
  }
  return {
    async run(target, edge, { neighbors, withOutline = false, separateOutline = false, fit = true, priority } = {}) {
      const result = await runJob(() => {
        const pixels = Uint8ClampedArray.from(target);
        return [{ pixels, edge, neighbors, withOutline, separateOutline, fit }, [pixels.buffer]];
      }, priority);
      target.set(result.pixels);
      return result;
    },
    async runMetatile(targets, edge, priority, keys) {
      const result = await runJob(() => {
        const tiles = targets.map(target => Uint8ClampedArray.from(target));
        return [{ tiles, edge, keys }, tiles.map(tile => tile.buffer)];
      }, priority);
      return result;
    },
    get stats() { return { ...queue.stats, workers: slots.size }; },
    close() {
      if (closing) return closing;
      closed = true;
      queue.close();
      const active = [...slots];
      slots.clear(); idle.length = 0;
      for (const slot of active) {
        slot.current?.reject(new Error('BC imagery worker pool is closed'));
        slot.current = null;
      }
      return closing = Promise.allSettled(active.map(({ worker }) => worker.terminate()));
    }
  };
}
module.exports = { createBcMattePool };
