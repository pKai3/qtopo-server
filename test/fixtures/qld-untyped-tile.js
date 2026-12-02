const { encode, message } = require('../../lib/vector-values');

// Geometry command bytes from the public QLD tile which triggered a 502 on
// 2026-12-02: /VectorTileServer/tile/17/76282/121123.pbf. Its source SHA-256 is
// e97cc42e8be09d965ba5ce20514ec015cd108543a3c1cff3fc8153de02a02ced.
// Retain representative point, multiline and polygon geometry verbatim;
// use small independent dictionaries and IDs rather than the full source tile.
const features = [
  ['Mountain', 1, 'CdALjgk='],
  ['Camping Ground', 1, 'CbQNLA=='],
  ['Contour (Medium Scale)/label', 2, 'CcAg4h8iBycDtwEELQgV'],
  ['Watercourse (Large Scale)', 2, 'CY4C+hMiZ6QCO54BOY4Bb+IBCfQaowUyQjaYAYIB4AK2AmhSNiY0IAnjAbMaGkRCalw2Lg=='],
  ['National Park', 3, 'CcAgPxoAgCH/IAAA/yAP'],
  ['Vegetation', 3, 'CcAgPxoAgCH/IAAA/yAP'],
  ['Mainland', 3, 'CcAgPxoAgCH/IAAA/yAP'],
];
function qldUntypedTile() {
  return Buffer.concat(features.map(([name, , geometry], i) => message(26, Buffer.concat([
    message(10, Buffer.from(name)), Buffer.from([120, 2, 40]), encode(2048),
    message(18, Buffer.concat([Buffer.from([8, i + 1]), message(18, Buffer.from([0, 0])), message(34, Buffer.from(geometry, 'base64'))])),
    message(26, Buffer.from('_name')), message(34, message(10, Buffer.from(name))),
  ]))));
}
module.exports = { qldUntypedTile, features };
