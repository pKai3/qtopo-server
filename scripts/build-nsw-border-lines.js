#!/usr/bin/env node
// Reuse the exact ABS land vertices already shipped for regional ownership.
// The automatic map draws QTopo's QLD border once, so this asset contains only
// NSW's other state borders. It is not a replacement for any coverage mask.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

function buildNswBorderLines(bytes) {
  const source = JSON.parse(bytes), features = source.features;
  const feature = code => features.find(f => f.properties.state_code_2021 === code);
  const rings = geometry => (geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates]).flat();
  const mainland = rings(feature('1').geometry).reduce((a, b) => a.length > b.length ? a : b);
  // These are exact ABS vertices shared with SA/QLD and Victoria respectively,
  // not hand-drawn junctions or rounded replacements for the border.
  const junction = [140.999265, -28.9991], coast = [149.976192, -37.505159];
  const index = point => mainland.findIndex(p => p[0] === point[0] && p[1] === point[1]);
  const from = index(junction), to = index(coast);
  assert.ok(from >= 0 && to >= 0, 'ABS junction vertices changed; review the border extraction');
  const forward = from < to ? mainland.slice(from, to + 1) : [...mainland.slice(from, -1), ...mainland.slice(0, to + 1)];
  const reverse = from > to ? mainland.slice(to, from + 1).reverse() : [...mainland.slice(to, -1), ...mainland.slice(0, from + 1)].reverse();
  const otherBorders = [forward, reverse].find(line => line.some(([lon, lat]) => lon < 141.01 && lat < -33.9));
  assert.ok(otherBorders && otherBorders.every(([lon, lat]) => lon <= 150 && lat <= -28.99), 'Unexpected NSW western/southern border arc');
  return {
    type: 'FeatureCollection',
    source: source.source, sourceUrl: source.sourceUrl, license: source.license,
    sourceSha256: createHash('sha256').update(bytes).digest('hex'),
    description: 'Unmodified ABS 2021 NSW land-border vertices, from the QLD/SA junction along SA and Victoria to the coast, plus the ACT boundary. QLD owns the common QLD/NSW border in the automatic map. No coast or marine ownership boundary is drawn.',
    features: [
      { type: 'Feature', properties: { id: 'nsw-sa-vic', name: 'NSW / South Australia / Victoria' }, geometry: { type: 'LineString', coordinates: otherBorders } },
      { type: 'Feature', properties: { id: 'act', name: 'Australian Capital Territory' }, geometry: { type: 'MultiLineString', coordinates: rings(feature('8').geometry) } },
    ],
  };
}

if (require.main === module) {
  const root = path.join(__dirname, '..'), source = fs.readFileSync(path.join(root, 'assets/basemap-land-regions.geojson'));
  const output = JSON.stringify(buildNswBorderLines(source)) + '\n';
  fs.writeFileSync(path.join(root, 'assets/nsw-other-state-borders.geojson'), output);
  process.stdout.write(`Prepared NSW's other state borders (${Buffer.byteLength(output)} bytes).\n`);
}
module.exports = { buildNswBorderLines };
