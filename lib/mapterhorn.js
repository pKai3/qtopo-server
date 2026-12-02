const path = require('node:path');
const { httpError } = require('./utils');

const TTL = 7 * 24 * 60 * 60 * 1000;
const MAX_ZOOM = 16;
const MAX_BYTES = 2 * 1024 ** 2;

// Height channels must survive unchanged: accept lossless 512px WebP tiles,
// never convert them through a colour-managed image renderer.
function validateTile(data) {
  if (data.length < 25 || data.length > MAX_BYTES || data.toString('ascii', 0, 4) !== 'RIFF'
      || data.toString('ascii', 8, 12) !== 'WEBP' || data.readUInt32LE(4) + 8 !== data.length)
    throw httpError('Invalid Mapterhorn elevation tile');
  let lossless = false;
  for (let offset = 12; offset + 8 <= data.length;) {
    const kind = data.toString('ascii', offset, offset + 4), size = data.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > data.length || kind === 'ANIM' || kind === 'ANMF' || kind === 'VP8 ')
      throw httpError('Invalid Mapterhorn elevation tile');
    if (kind === 'VP8L') {
      if (size < 5 || data[start] !== 0x2f) throw httpError('Invalid Mapterhorn elevation tile');
      const dimensions = data.readUInt32LE(start + 1);
      if ((dimensions & 0x3fff) + 1 !== 512 || ((dimensions >>> 14) & 0x3fff) + 1 !== 512)
        throw httpError('Unexpected Mapterhorn tile dimensions');
      lossless = true;
    }
    offset = start + size + (size & 1);
  }
  if (!lossless) throw httpError('Mapterhorn elevation requires lossless WebP');
  return data;
}

function createMapterhornTiles(config, cache) {
  return {
    async readTile({ z, x, y }, hold = async () => {}) {
      if (![z,x,y].every(Number.isInteger) || z < 0 || z > MAX_ZOOM || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z)
        throw httpError('Invalid Mapterhorn tile coordinates', 400);
      // .image files participate in QTopo's existing storage budget/eviction.
      const file = path.join(config.resourceDir, 'v2', 'mapterhorn', String(z), String(x), `${y}.image`);
      await hold(file);
      return cache.get({ file, url: `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`, ttl: TTL,
        kind: 'binary', maxBytes: MAX_BYTES, emptyStatuses: [404], allowEmptyBody: false, transform: validateTile, logTag: 'TERRAIN', provider: 'mapterhorn' });
    },
  };
}

module.exports = { createMapterhornTiles, validateTile, TTL, MAX_ZOOM };
