const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const moduleReady = import('../public/study-cache.mjs');
test('study request tags stay on same-origin cache routes and preserve tile identity', async () => {
  const { studyCacheRequest } = await moduleReady, origin = 'https://map.example';
  for (const url of ['/vector/qld/1/2/3.pbf?values=2', '/satellite/copernicus/1/2/3.png', '/terrain/mapterhorn/1/2/3.webp',
    '/overlays/strava/all/1/2/3.png', '/api/routing/streams/qld/1/2/3.json', '/api/routing/polygons/vic/14/1/2.json?kind=water', '/resources/qld/fonts/a/0.pbf']) {
    const result = studyCacheRequest(url, 'one', { origin });
    assert.equal(result.url, url); assert.equal(result.headers['X-QTopo-Study'], 'one');
  }
  for (const url of ['https://external.example/vector/qld/1/2/3.pbf', '//external.example/satellite/1.png',
    '/api/studies', '/api/providers', '/status', '/styles/default.json', 'data:image/png;base64,a'])
    assert.equal(studyCacheRequest(url, 'one', { origin }).headers, undefined);
  for (const id of [null, undefined, '', '../one']) assert.equal(studyCacheRequest('/vector/qld/1/2/3.pbf', id, { origin }).headers, undefined);
  assert.equal(studyCacheRequest('https://external.example/tile', 'one', { origin, headers: {'x-qtopo-study':'old'} }).headers['x-qtopo-study'], undefined);
  assert.deepEqual(studyCacheRequest('/vector/qld/1/0/0.pbf', 'one', { origin, headers: {'x-qtopo-study':'old'} }).headers, {'X-QTopo-Study':'one'});
});
test('optional-input fetch wrappers capture their owner and preserve cancellation and existing headers', async () => {
  const { studyCacheFetch } = await moduleReady, calls = [], signal = new AbortController().signal;
  const load = studyCacheFetch('one', { origin: 'https://map.example', fetchImpl: async (...args) => { calls.push(args); return 'ok'; } });
  assert.equal(await load('/api/routing/vegetation/qld/plan', { signal, headers: { Accept: 'application/json' } }), 'ok');
  assert.equal(calls[0][1].signal, signal); assert.equal(calls[0][1].headers.accept, 'application/json');
  assert.equal(calls[0][1].headers['X-QTopo-Study'], 'one');
  await load('https://other.example/tile'); assert.equal(calls[1][1].headers, undefined);
});
test('shared map only tags a selected routing study, never Map mode or a new-study draft', async () => {
  const source = await fs.readFile(path.join(__dirname, '../tools/route-review/review.mjs'), 'utf8');
  const expression = /const activeCacheStudy=\(\)=>([^;]+);/.exec(source)[1];
  const evaluate = new Function('state', 'studyEditor', 'foreignStudyCaseId', 'isGuestRouting', `return (${expression});`);
  assert.equal(evaluate({ applicationMode: 'routing', c: { id: 'one' } }, { previewing: false }, null, () => false), 'one');
  assert.equal(evaluate({ applicationMode: 'map', c: { id: 'one' } }, { previewing: false }, null, () => false), null);
  assert.equal(evaluate({ applicationMode: 'routing', c: { id: 'one' } }, { previewing: true }, null, () => false), null);
  assert.equal(evaluate({ applicationMode: 'routing', c: { id: 'one' } }, { previewing: false }, 'one', () => false), null, 'admin previews do not pin another account’s cache');
  assert.equal(evaluate({ applicationMode: 'routing', c: null }, { previewing: false }, null, () => false), undefined);
  assert.equal(evaluate({ applicationMode: 'routing', c: { id: 'one' } }, { previewing: false }, null, () => true), null, 'guest routing does not pin terrain');
});

test('resident tile registration uses bounded HEAD requests only inside the selected study',async()=>{
  const {createStudyCacheTracker}=await moduleReady;let study=null,active=0,peak=0;
  const calls=[],pending=[],tracker=createStudyCacheTracker({getStudy:()=>study,origin:'https://map.example',maxEntries:3,concurrency:2,
    fetchImpl:(url,options)=>{active++;peak=Math.max(peak,active);calls.push({url,options});return new Promise(resolve=>pending.push(()=>{active--;resolve({ok:true});}));}});
  for(let x=0;x<5;x++)tracker.request(`/vector/qld/3/${x}/3.pbf`,'Tile');
  tracker.request('https://external.example/vector/qld/3/4/3.pbf','Tile');
  study={id:'one',bounds:[-90,0,45,50]};tracker.sync();await new Promise(r=>setImmediate(r));
  assert.equal(calls.length,2);assert.equal(peak,2);
  for(const call of calls){assert.equal(call.options.method,'HEAD');assert.equal(call.options.headers['X-QTopo-Study'],'one');}
  assert.equal(tracker.request('/vector/qld/3/7/3.pbf','Tile').headers,undefined,'new outside tiles also remain ordinary cache');
  while(pending.length){pending.shift()();await new Promise(r=>setImmediate(r));}
  assert.equal(calls.length,3,'old entries evicted from the bounded history are not registered');
  tracker.sync();await new Promise(r=>setImmediate(r));assert.equal(calls.length,3,'same study does not poll or repeat registration');
  tracker.dispose();
});

test('changing study or leaving Routing cancels registration without stale repinning',async()=>{
  const {createStudyCacheTracker}=await moduleReady;let study=null;
  const calls=[],pending=[],tracker=createStudyCacheTracker({getStudy:()=>study,origin:'https://map.example',concurrency:1,
    fetchImpl:(url,options)=>{calls.push({url,options});return new Promise(resolve=>pending.push(()=>resolve({ok:true})));}});
  for(let x=2;x<5;x++)tracker.request(`/vector/qld/3/${x}/3.pbf`,'Tile');
  study={id:'one',bounds:[-90,0,45,50]};tracker.sync();await new Promise(r=>setImmediate(r));
  study=null;tracker.sync();assert.equal(calls[0].options.signal.aborted,true);
  pending.shift()();await new Promise(r=>setImmediate(r));assert.equal(calls.length,1,'queued tiles are discarded');
  study={id:'two',bounds:[-90,0,45,50]};tracker.sync();await new Promise(r=>setImmediate(r));
  assert.equal(calls.at(-1).options.headers['X-QTopo-Study'],'two');tracker.dispose();
  pending.shift()();await new Promise(r=>setImmediate(r));assert.equal(calls.length,2);
});
