'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackroadFire } = require('../lib/backroad-fire');

const tile = { z: 8, x: 40, y: 83 };
const point = { type: 'Point', coordinates: [-123, 53] };
const area = { type: 'Polygon', coordinates: [[[-123, 53], [-122.9, 53], [-122.9, 53.1], [-123, 53]]] };
const marshal = data => new Response(JSON.stringify(data));
const collection = (features = []) => marshal({ type: 'FeatureCollection', features });
const feature = (properties, geometry = point) => ({ type: 'Feature', properties, geometry });
const isPoint = url => url.pathname.includes('ActiveFires');
const isPerimeter = url => url.pathname.includes('FirePerimeters');

test('queries only the public BCWS layers with spatial and result limits and normalizes their data', async () => {
  const calls = [];
  const reader = createBackroadFire({ fetchImpl(url, options) {
    calls.push({ url, options });
    if (isPoint(url)) return collection([
      feature({ OBJECTID: 1, INCIDENT_NAME: 'Example Fire', FIRE_STATUS: 'Being Held', CURRENT_SIZE: 0,
        FIRE_NUMBER: 'B001', IGNITION_DATE: 1700000000000, PRIVATE_FIELD: 'ignore',
        FIRE_URL: 'https://wildfiresituation.nrs.gov.bc.ca/incidents?incidentNumber=B001' }),
      feature({ OBJECTID: 2, FIRE_STATUS: 'Out' }),
      feature({ OBJECTID: 3, FIRE_STATUS: 'Under Control' }),
    ]);
    if (isPerimeter(url)) return collection([
      feature({ OBJECTID: 1, FIRE_NUMBER: 'B001', FIRE_STATUS: 'Being Held', FIRE_SIZE_HECTARES: 1.2 }, area),
      feature({ OBJECTID: 1, FIRE_NUMBER: 'B001', FIRE_STATUS: 'Being Held', FIRE_SIZE_HECTARES: 1.2 }, area),
    ]);
    return collection([feature({ OBJECTID: 1, NAME: 'Example restriction',
      BULLETIN_URL: 'https://evil.example/gov.bc.ca', ACCESS_STATUS_EFFECTIVE_DATE: 1700000000000 }, area)]);
  } });
  const result = await reader.readTile(tile);
  assert.equal(calls.length, 3);
  for (const { url, options } of calls) {
    assert.equal(url.origin, 'https://services6.arcgis.com');
    assert.ok(url.pathname.startsWith('/ubm4tcTYICKBpist/arcgis/rest/services/'));
    assert.ok(url.pathname.endsWith('/query'));
    assert.equal(options.redirect, 'error');
    assert.equal(url.searchParams.get('f'), 'geojson');
    assert.equal(url.searchParams.get('inSR'), '4326');
    assert.equal(url.searchParams.get('outSR'), '4326');
    assert.equal(url.searchParams.get('spatialRel'), 'esriSpatialRelIntersects');
    assert.equal(url.searchParams.get('resultRecordCount'), '256');
    assert.ok(url.searchParams.get('outFields').includes('OBJECTID'));
    assert.equal(url.searchParams.get('geometry').split(',').length, 4);
    if (isPoint(url) || isPerimeter(url)) assert.match(url.searchParams.get('where'), /NOT IN \('Out', 'Under Control'\)/);
    else assert.equal(url.searchParams.get('where'), '1=1');
  }
  assert.equal(result.type, 'FeatureCollection');
  assert.deepEqual(result.features.map(item => item.id), ['fire-point:1', 'fire-perimeter:1', 'fire-restriction:1']);
  assert.deepEqual(result.features[0].properties, {
    id: 'fire-point:1', kind: 'fire-point', name: 'Example Fire', status: 'Being Held',
    url: 'https://wildfiresituation.nrs.gov.bc.ca/incidents?incidentNumber=B001',
    sizeHa: 0, fireNumber: 'B001', observedAt: 1700000000000,
  });
  assert.equal(result.features[1].properties.sizeHa, 1.2);
  assert.equal(result.features[2].properties.status, 'See official bulletin for status');
  assert.match(result.features[2].properties.url, /^https:\/\/www2\.gov\.bc\.ca\/.+fire-bans-and-restrictions$/);
});

test('rejects invalid tile coordinates but skips requests wholly outside the BC bounding box', async () => {
  let calls = 0;
  const reader = createBackroadFire({ fetchImpl() { calls++; return collection(); } });
  for (const invalid of [null, { ...tile, z: 7 }, { ...tile, z: 15 }, { ...tile, x: '40' },
    { ...tile, x: -1 }, { ...tile, x: 256 }, { ...tile, y: 3.2 }]) {
    await assert.rejects(reader.readTile(invalid), { status: 400 });
  }
  assert.deepEqual(await reader.readTile({ z: 8, x: 190, y: 121 }), { type: 'FeatureCollection', features: [] });
  assert.equal(calls, 0);
});

test('deduplicates finer subtiles and concurrent reads; expires even successful empty tiles', async () => {
  let calls = 0;
  let now = 100;
  const reader = createBackroadFire({
    fetchImpl() { calls++; return collection(); },
    now: () => now,
  });
  const children = [
    tile,
    { z: 9, x: tile.x * 2 + 1, y: tile.y * 2 },
    { z: 11, x: tile.x * 8 + 5, y: tile.y * 8 + 7 },
  ];
  const results = await Promise.all(children.map(item => reader.readTile(item)));
  assert.deepEqual(results.map(result => result.features), [[], [], []]);
  assert.equal(calls, 3);
  now += 14 * 60 * 1000;
  await reader.readTile(tile);
  assert.equal(calls, 3);
  now += 60 * 1000;
  await reader.readTile(tile);
  assert.equal(calls, 6);
});

test('never treats source errors, malformed geometry or transfer limits as empty or caches them', async () => {
  const failureCases = [
    [() => new Response(null, { status: 429 }), 503],
    [() => marshal({ error: { code: 400 } }), 502],
    [() => new Response('not json'), 502],
    [() => marshal({ type: 'FeatureCollection', properties: { exceededTransferLimit: true }, features: [] }), 503],
    [() => collection(new Array(256).fill(null)), 503],
    [() => new Response('x'.repeat(2 * 1024 * 1024 + 1)), 503],
    [() => collection([feature({ OBJECTID: 1, FIRE_STATUS: 'Out of Control' }, area)]), 502],
  ];
  for (const [failedResponse, status] of failureCases) {
    let fail = true;
    const reader = createBackroadFire({ fetchImpl(url) { return isPoint(url) && fail ? failedResponse() : collection(); } });
    await assert.rejects(reader.readTile(tile), { status });
    fail = false;
    assert.deepEqual((await reader.readTile(tile)).features, []);
  }
});
