const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { createCachePins, studyTileIntersects } = require('../lib/cache-pins');
const { createCacheFiles } = require('../lib/cache-files');

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtopo-pins-')), live = new Set(['one', 'two']);
  const options = { studiesDir: path.join(root, 'studies'), roots: { vector: path.join(root, 'vector/v2'),
    raster: path.join(root, 'raster/v2'), resources: path.join(root, 'resources/v2') }, isLiveStudy: id => live.has(id) };
  const opened = [];
  const open = async () => { const pins = await createCachePins(options); opened.push(pins); return pins; };
  t.after(async () => { for (const pins of opened) pins.close(); await fs.rm(root, { recursive: true, force: true }); });
  const write = async (name, bytes = 'tile') => { const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, bytes); return file; };
  return { root, options, live, open, write };
}
test('shared study references survive restart and deleting the final owner releases without unlinking', async t => {
  const f = await setup(t), tile = await f.write('vector/v2/qld/revision/1/2/3.pbf');
  let pins = await f.open();
  assert.equal(await pins.pin('one', tile), true); assert.equal(await pins.pin('two', tile), true);
  assert.equal(pins.has(tile), true); pins.close(); pins = await f.open();
  assert.equal(pins.has(tile), true);
  const leases = createCacheFiles({ isPinned: file => pins.has(file) });
  assert.equal(await leases.evict(tile, () => assert.fail('pinned')), false);
  pins.release('one'); f.live.delete('one'); assert.equal(pins.has(tile), true);
  assert.equal(await fs.readFile(tile, 'utf8'), 'tile');
  pins.release('two'); f.live.delete('two'); assert.equal(pins.has(tile), false);
  assert.equal(await fs.readFile(tile, 'utf8'), 'tile');
  assert.equal(await leases.evict(tile, () => fs.unlink(tile)), true);
});
test('startup reconciliation drops deleted owners before cleanup and rejects malformed stored references', async t => {
  const f = await setup(t), tile = await f.write('resources/v2/tile.image');
  let pins = await f.open(); await pins.pin('one', tile); pins.close(); f.live.delete('one');
  const db = new DatabaseSync(path.join(f.options.studiesDir, '.cache-pins/pins.sqlite'));
  db.prepare('INSERT INTO pins VALUES (?,?)').run('two', 'resources/../../outside'); db.close();
  pins = await f.open(); assert.equal(pins.has(tile), false);
  const reader = new DatabaseSync(path.join(f.options.studiesDir, '.cache-pins/pins.sqlite'));
  assert.equal(reader.prepare('SELECT count(*) AS count FROM pins').get().count, 0); reader.close();
});
test('only live studies and managed paths can be pinned; symlink escapes and late deleted requests are rejected', async t => {
  const f = await setup(t), pins = await f.open();
  const outside = await f.write('outside/secret.bin'), managed = path.join(f.options.roots.vector, 'new/1.pbf');
  assert.equal(await pins.pin('missing', managed), false);
  assert.equal(await pins.pin('../one', managed), false);
  assert.equal(await pins.pin('one', outside), false);
  assert.equal(await pins.pin('one', f.options.roots.vector), false);
  await fs.symlink(path.dirname(outside), path.join(f.options.roots.vector, 'escape'));
  assert.equal(await pins.pin('one', path.join(f.options.roots.vector, 'escape/new.pbf')), false);
  assert.equal(await pins.pin('one', managed), true, 'planned download path can be retained before creation');
  assert.equal(pins.has(managed + '.empty'), true);
  const pending = pins.pin('two', path.join(f.options.roots.raster, 'future/2.png'));
  pins.release('two'); f.live.delete('two'); assert.equal(await pending, false);
});
test('pin index cannot be redirected through a symlink', async t => {
  const f = await setup(t); await fs.mkdir(f.options.studiesDir, { recursive: true });
  const elsewhere = path.join(f.root, 'elsewhere'); await fs.mkdir(elsewhere);
  await fs.symlink(elsewhere, path.join(f.options.studiesDir, '.cache-pins'));
  await assert.rejects(f.open(), /must be a directory/);
  assert.deepEqual(await fs.readdir(elsewhere), []);
});

test('server footprint checks reject distant, invalid and unknown study tiles',()=>{
  const bounds=[-90,0,45,50];
  assert.equal(studyTileIntersects(bounds,{z:'3',x:'2',y:'3'}),true);
  assert.equal(studyTileIntersects(bounds,{z:'3',x:'7',y:'3'}),false);
  assert.equal(studyTileIntersects(bounds,{z:99,x:2,y:3}),false);
  assert.equal(studyTileIntersects(null,{z:3,x:2,y:3}),false);
});
