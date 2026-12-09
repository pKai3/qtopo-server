#!/usr/bin/env node
// Reuse the exact ABS land vertices already shipped for regional ownership.
// The automatic map draws QTopo's QLD border once, so this asset contains only
// NSW's other state borders plus the standalone Victoria–SA segment.
// These are display lines, not regional coverage masks.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

function buildNswBorderLines(bytes, exclusionBytes) {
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
  const exclusions = JSON.parse(exclusionBytes).features;
  const state = code => exclusions.find(f => f.properties.state_code_2021 === code && f.properties.qtopoExclude === 'state');
  const pointKey = p => p.join(',');
  const edgeKey = (a, b) => [pointKey(a), pointKey(b)].sort().join(';');
  const saEdges = new Set(rings(state('4').geometry).flatMap(ring => ring.slice(1).map((p, i) => edgeKey(ring[i], p))));
  const vicSa = [];
  for (const ring of rings(state('2').geometry)) {
    let line;
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      if (!saEdges.has(edgeKey(a, b))) { line = undefined; continue; }
      if (!line) { line = [a]; vicSa.push(line); }
      line.push(b);
    }
  }
  assert.ok(vicSa.some(line => line.some(p => p[1] < -38)), 'Missing the main ABS Victoria–SA border');
  return {
    type: 'FeatureCollection',
    source: source.source, sourceUrl: source.sourceUrl, license: source.license,
    sourceSha256: createHash('sha256').update(bytes).digest('hex'),
    exclusionSha256: createHash('sha256').update(exclusionBytes).digest('hex'),
    description: 'Unmodified ABS 2021 NSW land-border vertices, from the QLD/SA junction along SA and Victoria to the coast, plus the ACT and Victoria–SA boundaries. QLD owns the common QLD/NSW border in the automatic map. No coast or marine ownership boundary is drawn.',
    features: [
      { type: 'Feature', properties: { id: 'nsw-sa-vic', name: 'NSW / South Australia / Victoria' }, geometry: { type: 'LineString', coordinates: otherBorders } },
      { type: 'Feature', properties: { id: 'act', name: 'Australian Capital Territory' }, geometry: { type: 'MultiLineString', coordinates: rings(feature('8').geometry) } },
      { type: 'Feature', properties: { id: 'vic-sa', name: 'Victoria / South Australia' }, geometry: { type: 'MultiLineString', coordinates: vicSa } },
    ],
  };
}

if (require.main === module) {
  const root = path.join(__dirname, '..'), source = fs.readFileSync(path.join(root, 'assets/basemap-land-regions.geojson'));
  const exclusions = fs.readFileSync(path.join(root, 'assets/basemap-land-exclusions.geojson'));
  const output = JSON.stringify(buildNswBorderLines(source, exclusions)) + '\n';
  fs.writeFileSync(path.join(root, 'assets/nsw-other-state-borders.geojson'), output);
  process.stdout.write(`Prepared NSW's other state borders (${Buffer.byteLength(output)} bytes).\n`);
}
module.exports = { buildNswBorderLines };
