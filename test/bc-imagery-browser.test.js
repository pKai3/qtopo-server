const {test}=require('node:test');
const assert=require('node:assert/strict');
async function fixture(t){
  const saved=Object.fromEntries(['Worker','OffscreenCanvas','createImageBitmap','navigator','location','fetch'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  const workers=[],sent=[];let fetches=0,clock=0;const now=Date.now;Date.now=()=>clock;
  const values={Worker:class{constructor(){workers.push(this);}postMessage(data){sent.push(data.url);}terminate(){this.terminated=true;}},OffscreenCanvas:class{},createImageBitmap:()=>{},navigator:{hardwareConcurrency:2},location:{origin:'http://local.test'},fetch:async()=>{fetches++;return new Response(new Uint8Array([9]));}};
  for(const [k,v]of Object.entries(values))Object.defineProperty(globalThis,k,{value:v,writable:true,configurable:true});
  t.after(()=>{Date.now=now;for(const [k,d]of Object.entries(saved)){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}});
  const {installBrowserRegionalImagery}=await import('../public/bc-imagery-browser.mjs');let protocol;
  installBrowserRegionalImagery({addProtocol:(_,fn)=>protocol=fn});
  return {workers,sent,get fetches(){return fetches;},time:v=>clock=v,
    run:(key='a',controller=new AbortController())=>protocol({url:'qtopo-regional://http://local.test/satellite/best-regional/13/1314/2753.img?v='+key},controller),
    reply:bytes=>workers.at(-1).onmessage({data:{bytes}})};
}
test('completed browser tiles survive transferred buffers and expire from completion, not last access',async t=>{
  const f=await fixture(t),pending=f.run();f.reply(Uint8Array.of(1,2,3).buffer);const first=await pending;
  structuredClone(first.data,{transfer:[first.data]});assert.equal(first.data.byteLength,0);
  f.time(15000);const cached=await f.run();assert.deepEqual(new Uint8Array(cached.data),Uint8Array.of(1,2,3));assert.equal(f.sent.length,1);
  f.time(30001);const expired=f.run();assert.equal(f.sent.length,2);f.reply(Uint8Array.of(4).buffer);assert.deepEqual(new Uint8Array((await expired).data),Uint8Array.of(4));
  const revised=f.run('new-recipe');assert.equal(f.sent.length,3);f.reply(Uint8Array.of(5).buffer);await revised;
});
test('aborted browser work never caches a late result or interferes with the next request',async t=>{
  const f=await fixture(t),controller=new AbortController(),pending=f.run('a',controller),worker=f.workers.at(-1),late=worker.onmessage;
  controller.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(worker.terminated,true);
  late({data:{bytes:Uint8Array.of(99).buffer}});
  const retry=f.run();assert.equal(f.sent.length,2);f.reply(Uint8Array.of(1).buffer);await retry;assert.equal(f.fetches,0);
  const aborted=new AbortController();aborted.abort();await assert.rejects(f.run('a',aborted),{name:'AbortError'});
});
test('completed browser result retention has a byte bound',async t=>{
  const f=await fixture(t);
  for(let i=0;i<4;i++){const p=f.run(String(i));f.reply(new ArrayBuffer(3*1024*1024));await p;}
  const p=f.run('0');assert.equal(f.sent.length,5,'old large tiles are evicted');f.reply(new ArrayBuffer(1));await p;
});

test('a queued repeat reuses the tile completed while it was waiting',async t=>{
  const f=await fixture(t),first=f.run('a'),repeat=f.run('a');
  const controller=new AbortController(),cancelled=f.run('a',controller);
  controller.abort();await assert.rejects(cancelled,{name:'AbortError'});
  f.reply(Uint8Array.of(1,2,3).buffer);
  const [a,b]=await Promise.all([first,repeat]);
  assert.equal(f.sent.length,1,'only one worker processes the same queued tile');
  structuredClone(a.data,{transfer:[a.data]});
  assert.deepEqual(new Uint8Array(b.data),Uint8Array.of(1,2,3));
});
