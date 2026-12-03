const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../lib/config');

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-config-storage-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const actual = path.join(root, 'actual'), alias = path.join(root, 'alias');
  await fs.mkdir(actual);
  await fs.symlink(actual, alias, 'dir');
  return { root, actual, alias, env: { DATA_DIR: path.join(actual, 'data') } };
}

test('storage roots retain lexical overlap checks before filesystem validation', () => {
  for (const env of [
    { QTOPO_STUDY_CACHE_DIR: '/data/routing/studies/pool' },
    { QTOPO_STUDY_CACHE_DIR: '/data/routing' },
    { QTOPO_STUDY_CACHE_DIR: '/data/vector' },
    { QTOPO_STUDY_CACHE_DIR: '/data/styles/pool' },
  ]) assert.throws(() => loadConfig(env), /QTOPO_STUDY_CACHE_DIR must be separate/);
  assert.throws(() => loadConfig({ NSW_CONTOURS_DIR: '/data/vector/contours' }), /NSW_CONTOURS_DIR must be separate/);
  assert.throws(() => loadConfig({ RELIEF_DIR: '/data/raster/relief' }), /RELIEF_DIR must be separate/);
});

test('source pool cannot alias a study directory or its absent descendants or parents', async t => {
  const s = await setup(t);
  await fs.mkdir(path.join(s.actual, 'data/routing/studies'), { recursive: true });
  for (const relative of ['data/routing/studies', 'data/routing/studies/new-study/pool', 'data/routing']) {
    assert.throws(() => loadConfig({ ...s.env, QTOPO_STUDY_CACHE_DIR: path.join(s.alias, relative) }), /QTOPO_STUDY_CACHE_DIR must be separate/);
  }
  assert.throws(() => loadConfig({ ...s.env, REVIEW_STUDIES_DIR: path.join(s.alias, 'missing/studies'),
    QTOPO_STUDY_CACHE_DIR: path.join(s.actual, 'missing/studies/new-study/pool') }), /QTOPO_STUDY_CACHE_DIR must be separate/);
  assert.throws(() => loadConfig({ ...s.env, REVIEW_STUDIES_DIR: path.join(s.alias, 'missing/pool/studies'),
    QTOPO_STUDY_CACHE_DIR: path.join(s.actual, 'missing/pool') }), /QTOPO_STUDY_CACHE_DIR must be separate/);
});

test('source pool cannot alias any other managed storage root through existing ancestors', async t => {
  const s = await setup(t);
  for (const relative of ['vector', 'raster', 'resources', 'contours/nsw', 'styles', 'relief']) {
    assert.throws(() => loadConfig({ ...s.env, QTOPO_STUDY_CACHE_DIR: path.join(s.alias, 'data', relative, 'not-created/pool') }),
      /QTOPO_STUDY_CACHE_DIR must be separate/, relative);
  }
  assert.throws(() => loadConfig({ ...s.env, NSW_CONTOURS_DIR: path.join(s.alias, 'data/vector/contours') }), /NSW_CONTOURS_DIR must be separate/);
  assert.throws(() => loadConfig({ ...s.env, RELIEF_DIR: path.join(s.alias, 'data/resources/relief') }), /RELIEF_DIR must be separate/);
});

test('separate roots through aliases are allowed without creating missing directories', async t => {
  const s = await setup(t);
  const cache = path.join(s.alias, 'new/storage/pool');
  const config = loadConfig({ ...s.env, QTOPO_STUDY_CACHE_DIR: cache });
  assert.equal(config.routeStudyCacheDir, cache, 'configuration keeps the administrator-selected path');
  assert.equal(config.routeStudiesDir, path.join(s.actual, 'data/routing/studies'));
  assert.deepEqual(await fs.readdir(s.actual), []);
  const defaults = loadConfig({ DATA_DIR: path.join(s.alias, 'new-data') });
  assert.equal(defaults.routeStudyCacheDir, path.join(s.alias, 'new-data/routing/study-cache'));
});

test('storage validation rejects dangling and cyclic aliases instead of treating them as missing paths', async t => {
  const s = await setup(t);
  const broken = path.join(s.root, 'broken'), loop = path.join(s.root, 'loop');
  await fs.symlink(path.join(s.root, 'not-created'), broken, 'dir');
  await fs.symlink(loop, loop, 'dir');
  for (const root of [broken, loop]) {
    assert.throws(() => loadConfig({ ...s.env, QTOPO_STUDY_CACHE_DIR: path.join(root, 'pool') }),
      error => ['ENOENT', 'ELOOP'].includes(error.code));
  }
});

test('storage validation rejects a regular file ancestor', async t => {
  const s = await setup(t), file = path.join(s.root, 'file');
  await fs.writeFile(file, 'not a directory');
  assert.throws(() => loadConfig({ ...s.env, QTOPO_STUDY_CACHE_DIR: file }), /non-directory ancestor/);
  assert.throws(() => loadConfig({ ...s.env, QTOPO_STUDY_CACHE_DIR: path.join(file, 'pool') }), { code: 'ENOTDIR' });
});
