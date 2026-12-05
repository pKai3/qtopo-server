const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const html = readFileSync(join(__dirname, '../tools/route-review/index.html'), 'utf8');
const guide = /<dialog id="routing-layer-guide"[^>]*>([\s\S]*?)<\/dialog>/.exec(html)[1];
const rows = new Map([...guide.matchAll(/<tr><th scope="row">([^<]+)<\/th>((?:<td>[^<]+<\/td>)+)<\/tr>/g)]
  .map(([, label, cells]) => [label, [...cells.matchAll(/<td>([^<]+)<\/td>/g)].map(([, cell]) => cell)]));
const regions = ['qld', 'nsw', 'vic', 'canada', 'world'];

test('the routing considerations header has an accessible info trigger and native modal close', () => {
  const summary = /<summary class="consideration-summary"[^>]*>([\s\S]*?)<\/summary>/.exec(html)[1];
  assert.match(summary, /<button type="button" id="routing-layer-guide-open"[^>]*aria-haspopup="dialog" aria-controls="routing-layer-guide"/);
  assert.match(summary, /class="consideration-summary-controls"[\s\S]+id="routing-layer-guide-open"[\s\S]+id="consider-show-all"/);
  assert.match(html, /<dialog id="routing-layer-guide" aria-labelledby="routing-layer-guide-title"/);
  assert.match(guide, /<form method="dialog"><button type="submit" autofocus>Close<\/button><\/form>/);
  for (const cells of rows.values()) assert.equal(cells.length, regions.length);
  assert.match(guide, /World Topo<\/strong> supplies fallback routing inputs/);
  assert.match(guide, /Copernicus Sentinel-2[\s\S]+Strava[\s\S]+elevation data/);
});

test('mapped vegetation and wetland coverage in the table matches routing support', async () => {
  const {supportsTidalRouting} = await import('../tools/route-review/intermittent-water.mjs');
  const {supportsVegetationRouting} = await import('../tools/route-review/vegetation.mjs');
  assert.deepEqual(rows.get('Wetlands &amp; tidal areas').map(cell => cell !== 'Not wired'), regions.map(supportsTidalRouting));
  assert.deepEqual(rows.get('Mapped vegetation').map(cell => cell !== 'Not wired'), regions.map(supportsVegetationRouting));
  assert.match(rows.get('Wetlands &amp; tidal areas')[0], /Mangroves and swamps/);
  assert.doesNotMatch(rows.get('Mapped vegetation')[0], /mangrove/i);
});


test('World and Vicmap expose only supported mapped inputs in the guide',()=>{
  assert.match(rows.get('Mapped water')[2], /Vicmap waterbody polygons/);
  assert.match(rows.get('Mapped trails')[2], /walking paths/);
  assert.match(rows.get('Stream crossings')[4], /perennial and intermittent/);
  assert.match(rows.get('Wetlands &amp; tidal areas')[4], /swamps, marshes/);
  assert.match(rows.get('Glaciers')[4], /ice mass/);
  assert.equal(rows.get('Mapped vegetation')[4], 'Not wired');
});
