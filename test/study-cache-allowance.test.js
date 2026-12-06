const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createCachePins, DEFAULT_STUDY_CACHE_BYTES } = require('../lib/cache-pins');
const { createCacheFiles } = require('../lib/cache-files');

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-allowance-'));
  const roots = {vector: path.join(dir, 'vector')};
  const owners = new Map([['first','alice'],['second','alice'],['third','bob'],['owner-study','admin'],['demo',null]]);
  const allowances = new Map([['alice', 10], ['bob', 6], ['admin', null]]);
  const options = {studiesDir: path.join(dir, 'studies'), roots, liveStudyIds: () => [...owners.keys()],
    isLiveStudy: id => owners.has(id), studyOwner: id => owners.get(id), allowanceFor: user => allowances.get(user)};
  const opened = [];
  const open = async (override = {}) => {
    const pins = await createCachePins({...options,...override});
    opened.push(pins);
    return pins;
  };
  const file = async (name, bytes) => {
    const file = path.join(roots.vector, name);
    await fs.writeFile(file, Buffer.alloc(bytes));
    return file;
  };
  t.after(async () => {
    for (const pins of opened) pins.close();
    await fs.rm(dir, {recursive:true, force:true});
  });
  return {owners, allowances, open, file, roots};
}

test('an owner shares cache charges across their studies but not across accounts', async t => {
  const f = await setup(t), pins = await f.open();
  const shared = await f.file('shared', 6), privateTile = await f.file('private', 4), overflow = await f.file('ordinary', 1);
  assert.equal(await pins.pin('first', shared), true);
  assert.equal(await pins.pin('second', shared), true);
  assert.equal(await pins.pin('second', privateTile), true);
  assert.equal(await pins.pin('third', shared), true);
  assert.deepEqual(pins.usage('alice'), {usedBytes:10,limitBytes:10,studies:[{id:'first',bytes:6},{id:'second',bytes:10}]});
  assert.deepEqual(pins.usage('bob'), {usedBytes:6,limitBytes:6,studies:[{id:'third',bytes:6}]});
  assert.equal(await pins.pin('first', overflow), false);
  assert.equal(pins.has(overflow), false);
  const leases = createCacheFiles({isPinned: pins.has});
  assert.equal(await leases.evict(overflow, () => fs.unlink(overflow)), true);
  pins.release('first');
  assert.equal(pins.usage('alice').usedBytes, 10, 'other study still references shared tile');
  pins.release('second');
  assert.equal(pins.usage('alice').usedBytes, 0);
  assert.equal(pins.has(privateTile), false);
  assert.equal(pins.has(shared), true, 'Bob still references shared tile');
  assert.equal(await pins.pin('first', shared), false, 'permanent deletion blocks late pins');
});

test('new references cannot exceed the combined tile and hardlinked-source allowance', async t => {
  const f = await setup(t), pins = await f.open();
  const tile = await f.file('tile', 4);
  assert.equal(await pins.pin('first', tile), true);
  assert.equal(pins.setStudySources('first', [{key:'1:100',bytes:6}]), true);
  assert.equal(pins.setStudySources('second', [{key:'1:100',bytes:6}]), true);
  assert.equal(pins.setStudySources('second', [{key:'1:100',bytes:6}, {key:'1:200',bytes:1}]), false);
  assert.equal(pins.setStudySources('first', [{key:'1:300',bytes:7}]), false, 'failed replacement rolls back old refs');
  assert.deepEqual(pins.usage('alice'), {usedBytes:10,limitBytes:10,studies:[{id:'first',bytes:10},{id:'second',bytes:6}]});
  assert.equal(await pins.pin('second', await f.file('overage', 1)), false);
  pins.clearStudy('first');
  assert.equal(pins.usage('alice').usedBytes, 6);
  assert.equal(pins.has(tile), false);
  assert.equal(await pins.pin('first', tile), true, 'released study can pin again after a rebuild');
});

test('concurrent admissions cannot both spend the same remaining allowance', async t => {
  const f = await setup(t), pins = await f.open();
  const a = await f.file('a', 6), b = await f.file('b', 6);
  const results = await Promise.all([pins.pin('first', a),pins.pin('second', b)]);
  assert.deepEqual(results.sort(), [false,true]);
  assert.equal(pins.usage('alice').usedBytes, 6);
});

test('default is 5 GiB, unlimited accounts remain measurable, public demos are exempt', async t => {
  const f = await setup(t), pins = await f.open();
  const tile = await f.file('tile', 12);
  assert.equal(pins.usage('new-user').limitBytes, DEFAULT_STUDY_CACHE_BYTES);
  assert.equal(await pins.pin('owner-study', tile), true);
  assert.equal(pins.setStudySources('owner-study', [{key:'5:5',bytes:100}]), true);
  assert.deepEqual(pins.usage('admin'), {usedBytes:112,limitBytes:null,studies:[{id:'owner-study',bytes:112}]});
  assert.equal(await pins.pin('demo', tile), true);
  assert.equal(pins.setStudySources('demo', [{key:'5:5',bytes:100}]), true);
  assert.equal(await pins.pin('first', tile), false);
  pins.release('owner-study');
  assert.equal(pins.has(tile), true);
  pins.release('demo');
  assert.equal(pins.has(tile), false);
});

test('restart preserves old tile refs and source replay never discards an existing over-limit study', async t => {
  const f = await setup(t), oldPins = await f.open({studyOwner: () => null});
  const legacyTile = await f.file('legacy', 8);
  assert.equal(await oldPins.pin('first', legacyTile), true); oldPins.close();
  const pins = await f.open();
  assert.equal(pins.usage('alice').usedBytes, 8);
  assert.equal(pins.has(legacyTile), true);
  assert.equal(pins.setStudySources('first',[{key:'11:22',bytes:5}],{restore:true}), true);
  assert.equal(pins.usage('alice').usedBytes, 13);
  assert.equal(pins.setStudySources('first',[{key:'11:24',bytes:5}]), true, 'no increase while over allowance');
  assert.equal(pins.setStudySources('first',[{key:'11:25',bytes:6}]), false, 'growth is still rejected');
  assert.equal(await pins.pin('second', legacyTile), true, 'shared tile does not increase usage');
  pins.close();
  const reopened = await f.open();
  assert.equal(reopened.usage('alice').usedBytes, 8, 'only live source replay restores source refs');
  assert.equal(reopened.setStudySources('first',[{key:'11:24',bytes:5}],{restore:true}), true);
  assert.deepEqual(reopened.usage('alice'), {usedBytes:13,limitBytes:10,studies:[{id:'first',bytes:13},{id:'second',bytes:8}]});
});

test('changing limits applies to new bytes immediately; a grown tile cannot hold excess cache', async t => {
  const f = await setup(t), pins = await f.open();
  const tile = await f.file('tile', 6);
  assert.equal(await pins.pin('first', tile), true);
  assert.equal(await pins.pin('third', tile), true);
  f.allowances.set('alice', 8); f.allowances.set('bob', 12);
  await f.file('tile', 9);
  await pins.refresh(tile);
  assert.equal(pins.usage('alice').usedBytes, 0);
  assert.equal(pins.usage('bob').usedBytes, 9);
  assert.equal(pins.has(tile), true);
  assert.equal(await pins.pin('first', tile), false);
  f.allowances.set('alice', 10);
  assert.equal(await pins.pin('first', tile), true);
});

test('finite studies cannot reserve unknown byte counts or re-pin an in-flight release', async t => {
  const f = await setup(t), pins = await f.open();
  assert.equal(await pins.pin('first', path.join(f.roots.vector, 'missing')), false);
  const data = await f.file('small', 1), pending = pins.pin('first', data);
  pins.clearStudy('first');
  assert.equal(await pending, false);
  assert.equal(pins.has(data), false);
  assert.equal(await pins.pin('first', data), true);
});

test('a release recorded before an unclean restart cannot leave stale protected tiles', async t => {
  const f = await setup(t), pins = await f.open(), file = await f.file('tiled', 2);
  assert.equal(await pins.pin('first', file), true);
  pins.close();
  // A released study may remain in the restored jobs list for rebuild, but it
  // is no longer a live cache owner while the durable release is reconciled.
  const reopened = await f.open({isLiveStudy:id => id !== 'first' && f.owners.has(id)});
  assert.equal(reopened.has(file), false);
  assert.equal(reopened.usage('alice').usedBytes, 0);
});

test('demo cache usage is separate, deduplicated and recovered after restarting', async t => {
  const f=await setup(t);
  f.owners.set('second-demo',null);
  let pins=await f.open();
  const tile=await f.file('shared-demo',6), bonus=await f.file('bonus-demo',4);
  await pins.pin('demo',tile);
  await pins.pin('second-demo',tile);
  await pins.pin('second-demo',bonus);
  await pins.pin('first',tile);
  pins.setStudySources('demo',[{key:'7:2',bytes:21}]);
  pins.setStudySources('second-demo',[{key:'7:2',bytes:21}]);
  const ids=['demo','second-demo','first','missing','demo'];
  const expected={usedBytes:31,studies:[{id:'demo',bytes:27},{id:'second-demo',bytes:31}]};
  assert.deepEqual(pins.publicUsage(ids),expected);
  assert.equal(pins.usage('alice').usedBytes,6);
  pins.close();
  pins=await f.open();
  assert.equal(pins.publicUsage(ids).usedBytes,10);
  pins.setStudySources('demo',[{key:'7:2',bytes:21}],{restore:true});
  pins.setStudySources('second-demo',[{key:'7:2',bytes:21}],{restore:true});
  assert.deepEqual(pins.publicUsage(ids),expected);
  pins.clearStudy('second-demo');
  assert.equal(pins.publicUsage(ids).usedBytes,27);
});
