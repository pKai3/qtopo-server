const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../lib/config');

test('storage and request limits use the chosen defaults and are independently configurable', () => {
  const defaults = loadConfig({});
  assert.equal(defaults.cacheMaxBytes, 10 * 1024 ** 3);
  assert.equal(defaults.cacheMinFreeBytes, 5 * 1024 ** 3);
  assert.equal(defaults.requestTimeoutMs, 120000);
  assert.equal(defaults.reliefDownloadConcurrency,32);assert.equal(defaults.reliefConcurrency,4);
  assert.equal(loadConfig({UPSTREAM_CONCURRENCY:'8'}).reliefDownloadConcurrency,32);
  assert.equal(loadConfig({RELIEF_DOWNLOAD_CONCURRENCY:'12'}).reliefDownloadConcurrency,12);
  const custom = loadConfig({ CACHE_MAX_GIB: '0', CACHE_MIN_FREE_GIB: '2.5', REQUEST_TIMEOUT_SECONDS: '240', CACHE_CHECK_INTERVAL_SECONDS: '10' });
  assert.equal(custom.cacheMaxBytes, 0); assert.equal(custom.cacheMinFreeBytes, 2.5 * 1024 ** 3);
  assert.equal(custom.requestTimeoutMs, 240000); assert.equal(custom.cacheCheckIntervalMs, 10000);
  for (const [key, value] of [['CACHE_MAX_GIB', '-1'], ['CACHE_MIN_FREE_GIB', 'NaN'], ['REQUEST_TIMEOUT_SECONDS', '0'], ['CACHE_CHECK_INTERVAL_SECONDS', '0']]) {
    assert.throws(() => loadConfig({ [key]: value }), new RegExp(key));
  }
});

test('NSW contour preparation starts at boot with retained storage outside disposable caches', () => {
  const defaults = loadConfig({ DATA_DIR: '/data' });
  assert.equal(defaults.nswContoursEnabled, true);
  assert.equal(defaults.nswContoursDir, '/data/contours/nsw');
  assert.equal(defaults.nswContoursCatalog,path.join(defaults.root,'assets/nsw-contours-catalog.json'));
  assert.equal(defaults.nswContoursThreads, 8);
  assert.equal(defaults.nswContoursDownloadWorkers, 2);
  assert.equal(defaults.nswContoursRetryMs, 60000);
  const custom = loadConfig({ DATA_DIR: '/data', NSW_CONTOURS_ENABLED: '0', NSW_CONTOURS_DIR: '/retained/nsw', NSW_CONTOURS_CATALOG:'/retained/selected-contours.json', NSW_CONTOURS_THREADS: '4', NSW_CONTOURS_DOWNLOAD_WORKERS: '3', NSW_CONTOURS_RETRY_SECONDS: '120' });
  assert.equal(custom.nswContoursEnabled, false);
  assert.equal(custom.nswContoursDir, '/retained/nsw');
  assert.equal(custom.nswContoursCatalog,'/retained/selected-contours.json');
  assert.equal(custom.nswContoursThreads, 4);
  assert.equal(custom.nswContoursDownloadWorkers, 3);
  assert.equal(custom.nswContoursRetryMs, 120000);
  for (const directory of ['/data', '/data/vector', '/data/vector/v2/nsw', '/data/resources']) {
    assert.throws(() => loadConfig({ DATA_DIR: '/data', NSW_CONTOURS_DIR: directory }), /separate from disposable/);
  }
  for (const [key, value] of [['NSW_CONTOURS_ENABLED', 'yes'], ['NSW_CONTOURS_THREADS', '0'], ['NSW_CONTOURS_THREADS', '9'], ['NSW_CONTOURS_DOWNLOAD_WORKERS', '0'], ['NSW_CONTOURS_DOWNLOAD_WORKERS', '5'], ['NSW_CONTOURS_DOWNLOAD_WORKERS', '1.5'], ['NSW_CONTOURS_RETRY_SECONDS', '0']]) {
    assert.throws(() => loadConfig({ [key]: value }), new RegExp(key));
  }
});

test('the shipped contour selection is bounded and statewide preparation requires an explicit catalogue',()=>{
  const defaults=loadConfig({}),selected=JSON.parse(fs.readFileSync(defaults.nswContoursCatalog,'utf8'));
  const statewidePath=path.join(defaults.root,'assets/nsw-contours-statewide-catalog.json');
  const statewide=JSON.parse(fs.readFileSync(statewidePath,'utf8'));
  assert.deepEqual(selected.sheets.map(sheet=>sheet.id),['MountLindesay-CONT-AHD_56_2m']);
  assert.equal(selected.sheets[0].bytes,167601779);
  assert.equal(statewide.sheets.length,343);
  assert.deepEqual(selected,{...statewide,sheets:statewide.sheets.filter(sheet=>sheet.id===selected.sheets[0].id)},'source version, attribution and bounds are unchanged');
  assert.equal(loadConfig({NSW_CONTOURS_CATALOG:statewidePath}).nswContoursCatalog,statewidePath);
  assert.equal(loadConfig({NSW_CONTOURS_CATALOG:''}).nswContoursCatalog,defaults.nswContoursCatalog);
});

test('retired Mosaic source configuration fails clearly without silently selecting Compute',()=>{
  assert.equal(loadConfig({}).reliefQldSource,'survey');
  assert.equal(loadConfig({RELIEF_QLD_SOURCE:'survey'}).reliefQldSource,'survey');
  assert.throws(()=>loadConfig({RELIEF_QLD_SOURCE:'mosaic'}),/Mosaic hillshade has been removed/);
  assert.throws(()=>loadConfig({RELIEF_QLD_SOURCE:'other'}),/RELIEF_QLD_SOURCE must be survey/);
});
