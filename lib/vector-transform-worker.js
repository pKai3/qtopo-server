const { parentPort } = require('node:worker_threads');
const { gunzipSync } = require('node:zlib');
const { normalizeVectorValues } = require('./vector-values');
const { clipRegionTile } = require('./vector-regions');
const { clipContourTile } = require('./vector-clip');

parentPort.on('message', ({ id, bytes, options }) => {
  try {
    let data = Buffer.from(bytes);
    if (options.normalize) {
      if (data[0] === 0x1f && data[1] === 0x8b) data = gunzipSync(data, { maxOutputLength: 32 * 1024 * 1024 });
      data = normalizeVectorValues(data);
    }
    if (options.region) data = clipRegionTile(data, options.region, options.tile, { detailZoom: options.regionDetail });
    if (options.exclusion) data = clipContourTile(data, options.exclusion, options.tile);
    // Buffer's small-allocation slab cannot be transferred. An exact owned
    // array also prevents transferring unrelated bytes from a shared slab.
    const output = Uint8Array.from(data);
    parentPort.postMessage({ id, bytes: output.buffer }, [output.buffer]);
  } catch (error) {
    parentPort.postMessage({ id, error: { message: error.message, name: error.name, status: error.status || 502 } });
  }
});
