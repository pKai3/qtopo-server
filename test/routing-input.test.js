const {test}=require('node:test');
const assert=require('node:assert/strict');
const input=import('../public/routing-input.mjs');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function harness(loadCopernicusInput) {
  const data={},calls=[],updates=[];
  const options={bounds:[0,0,1,1],settings:{useCopernicusWater:true},selection:{from:'2024-07-01',to:'2024-08-31',cloudCover:20},source:{},
    identity:s=>JSON.stringify(s),onChange:complete=>updates.push(complete),
    fetchInput:(_bounds,options)=>new Promise((resolve,reject)=>calls.push({options,resolve,reject}))};
  return {data,calls,updates,options,load:()=>loadCopernicusInput(data,options)};
}
test('routing defaults to five percent cloud cover without overriding explicit imagery choices',async()=>{
  const {copernicusInputSettings}=await input;
  assert.deepEqual(copernicusInputSettings(),{from:'',to:'',cloudCover:5});
  assert.equal(copernicusInputSettings({copernicusCloudCover:null}).cloudCover,5);
  for(const cloudCover of [0,20,65])assert.equal(copernicusInputSettings({copernicusCloudCover:cloudCover}).cloudCover,cloudCover);
});
test('satellite inputs only load when enabled and reuse ready data for slider changes',async()=>{
  const {loadCopernicusInput}=await input,h=harness(loadCopernicusInput);
  h.options.settings={};h.load();await flush();assert.equal(h.calls.length,0);
  h.options.settings={useCopernicusVegetation:true};h.load();await flush();assert.equal(h.calls.length,1);
  h.calls[0].options.onProgress(1,2);assert.equal(h.data.copernicusProgress,'1/2 tiles');
  h.calls[0].resolve({tiles:['first']});await h.data.copernicusPromise;
  h.options.settings.weights={copernicusVegetation:8};h.load();await flush();
  assert.equal(h.calls.length,1);assert.equal(h.data.copernicusStatus,'ready');assert.equal(h.data.preferenceRevision,1);
});
test('changed dates cancel old requests and late responses cannot replace the new recipe',async()=>{
  const {loadCopernicusInput}=await input,h=harness(loadCopernicusInput);
  h.load();await flush();const old=h.data.copernicusPromise;
  h.options.selection={...h.options.selection,from:'2024-08-01'};h.load();await flush();
  assert.equal(h.calls[0].options.signal.aborted,true);
  h.calls[1].resolve({tiles:['new']});await h.data.copernicusPromise;
  h.calls[0].resolve({tiles:['stale']});await old;
  assert.deepEqual(h.data.copernicus,{tiles:['new']});assert.equal(h.data.preferenceRevision,1);
});
test('turning satellite routing off cancels loading and ignores its late errors',async()=>{
  const {loadCopernicusInput}=await input,h=harness(loadCopernicusInput);
  h.load();await flush();const old=h.data.copernicusPromise;
  h.options.settings={};h.load();assert.equal(h.calls[0].options.signal.aborted,true);
  h.calls[0].reject(new Error('old failure'));await old;
  assert.equal(h.data.copernicusStatus,undefined);assert.deepEqual(h.updates,[]);
  h.options.settings={useCopernicusWater:true};h.load();await flush();assert.equal(h.calls.length,2);
  h.calls[1].resolve({tiles:[]});await h.data.copernicusPromise;
});
test('catalog loading waits without silently routing, then starts and exposes errors until retry',async()=>{
  const {loadCopernicusInput}=await input,h=harness(loadCopernicusInput);
  h.options.pending=true;h.load();await flush();assert.equal(h.calls.length,0);assert.equal(h.data.copernicusStatus,'loading');
  h.options.pending=false;h.load();await flush();h.calls[0].reject(new Error('No clear pixels'));await h.data.copernicusPromise;
  assert.equal(h.data.copernicusStatus,'error');assert.equal(h.data.copernicusError,'No clear pixels');
  h.load();await flush();assert.equal(h.calls.length,1);
  h.data.copernicusStatus=undefined;h.load();await flush();assert.equal(h.calls.length,2);
  h.calls[1].resolve({tiles:['retry']});await h.data.copernicusPromise;assert.equal(h.data.copernicusStatus,'ready');
});
test('eviction cancels pending downloads and decoded satellite memory is included in the cache budget',async()=>{
  const {loadCopernicusInput,releaseCopernicusInput}=await input,h=harness(loadCopernicusInput);
  h.data.cacheBytes=1000;h.load();await flush();
  h.calls[0].resolve({tiles:[{pixels:new Uint8Array(256*256*4)}]});await h.data.copernicusPromise;
  assert.equal(h.data.cacheBytes,1000+256*256*4);
  h.options.selection={...h.options.selection,cloudCover:40};h.load();await flush();
  assert.equal(h.data.cacheBytes,1000);const pending=h.data.copernicusPromise,count=h.updates.length;
  releaseCopernicusInput(h.data);assert.equal(h.calls[1].options.signal.aborted,true);
  h.calls[1].resolve({tiles:[{pixels:new Uint8Array(400)}]});await pending;
  assert.equal(h.data.copernicus,null);assert.equal(h.data.cacheBytes,1000);assert.equal(h.updates.length,count);
});
