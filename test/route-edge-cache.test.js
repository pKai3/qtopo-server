const {test}=require('node:test');
const assert=require('node:assert/strict');
const modulePromise=import('../tools/route-review/route-edge-cache.mjs');

test('bounded edge memo keeps zero and blocked costs and never aliases evicted keys',async()=>{
  const {createEdgeCostCache,SWITCHBACK_CACHE_BYTES}=await modulePromise,cache=createEdgeCostCache(8);
  assert.equal(cache.get(0),undefined);
  cache.set(0,0);assert.equal(cache.get(0),0);
  cache.set(1,Infinity);assert.equal(cache.get(1),Infinity);
  // A collision replaces the entry, preserving the full key for lookup.
  cache.set(8,42);assert.equal(cache.get(8),42);assert.equal(cache.get(0),undefined);
  cache.set(2**32+8,73);assert.equal(cache.get(2**32+8),73);assert.equal(cache.get(8),undefined);
  assert.equal(cache.byteLength,128);assert.equal(createEdgeCostCache().byteLength,SWITCHBACK_CACHE_BYTES);
  for(const size of [0,3,2**19])assert.throws(()=>createEdgeCostCache(size),/bounded power of two/);
});

test('ordered node-pair keys stay distinct beyond numeric product precision',async()=>{
  const {createNodePairKey}=await modulePromise,small=createNodePairKey(1000),large=createNodePairKey(100000000);
  assert.equal(small(21,37),21037);assert.notEqual(small(21,37),small(37,21));
  assert.equal(99999999*100000000,99999999*100000000+1,'ordinary numeric pairs collide on a full-resolution grid');
  assert.notEqual(large(99999999,0),large(99999999,1));
  assert.notEqual(large(99999999,0),large(0,99999999));
});
