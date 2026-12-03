const {test}=require('node:test');
const assert=require('node:assert/strict');

test('paged route arrays allocate only visited pages and retain high indices',async()=>{
  const {routeStorage}=await import('../tools/route-review/route-storage.mjs');
  const memory=routeStorage({paged:true}),scores=memory.array(Float64Array,600000000,NaN),seen=memory.array(Uint32Array,600000000);
  assert.equal(memory.allocatedBytes,0);assert.ok(Number.isNaN(scores.get(500000000)));assert.equal(seen.get(500000000),0);
  scores.set(500000000,42.5);seen.set(500000000,7);
  assert.equal(scores.get(500000000),42.5);assert.equal(seen.get(500000000),7);
  assert.equal(memory.allocatedBytes,256*12);assert.ok(Number.isNaN(scores.get(500000001)));
  seen.fill(0);assert.equal(seen.get(500000000),0);assert.equal(memory.allocatedBytes,256*8);
});

test('paged memory exhaustion is explicit and does not corrupt allocated state',async()=>{
  const {routeStorage}=await import('../tools/route-review/route-storage.mjs');
  const memory=routeStorage({paged:true,maxBytes:256*8}),data=memory.array(Float64Array,10000);
  data.set(10,3);assert.throws(()=>data.set(9000,7),/requested spacing was not changed/);
  assert.equal(data.get(10),3);assert.equal(data.get(9000),0);
  data.fill(0);data.set(9000,7);assert.equal(data.get(9000),7);
});

test('a narrow route across a wide native grid does not allocate every intervening cell',async()=>{
  const {routeStorage}=await import('../tools/route-review/route-storage.mjs');
  const width=8896,cells=width*7914,memory=routeStorage({paged:true,maxBytes:64*1024**2});
  const edges=memory.array(Float64Array,cells*8,NaN),gully=memory.array(Float64Array,cells,NaN),spur=memory.array(Float64Array,cells,NaN);
  const scores=memory.array(Float64Array,cells*2),parents=memory.array(Int32Array,cells*2),seen=memory.array(Uint32Array,cells*2),closed=memory.array(Uint32Array,cells*2);
  // Ten visited columns over three kilometres: sparse in a roughly 9 km-wide
  // dataset, but each successive row is far apart in the flat array indices.
  for(let y=100;y<3100;y++)for(let x=4400;x<4410;x++){
    const id=y*width+x;
    for(let direction=0;direction<8;direction++)edges.set(id*8+direction,1);
    gully.set(id,0);spur.set(id,0);scores.set(id*2,y);parents.set(id*2,(id-width)*2);seen.set(id*2,1);closed.set(id*2,1);
  }
  assert.ok(memory.allocatedBytes<40*1024**2);
  assert.equal(scores.get((3099*width+4400)*2),3099);
  assert.ok(Number.isNaN(edges.get((3099*width+4000)*8)));
});

test('paged arrays preserve typed values, tail boundaries and reset defaults',async()=>{
  const {routeStorage}=await import('../tools/route-review/route-storage.mjs');
  for(const Type of [Float32Array,Float64Array,Uint32Array,Int32Array,Uint8Array]){
    const memory=routeStorage({paged:true}),paged=memory.array(Type,257,-1),dense=new Type(257).fill(-1);
    for(const index of [0,255,256])assert.equal(paged.get(index),dense[index]);
    for(const index of [-1,257,1.5,NaN,Infinity]){
      paged.set(index,7);assert.equal(paged.get(index),dense[index]);
    }
    assert.equal(memory.allocatedBytes,0,'invalid writes do not allocate pages');
    for(const index of [0,255,256]){paged.set(index,2**32+1);dense[index]=2**32+1;assert.equal(paged.get(index),dense[index]);}
    assert.equal(memory.allocatedBytes,257*Type.BYTES_PER_ELEMENT,'the final page contains only the last cell');
    paged.fill(1.1);dense.fill(1.1);
    assert.equal(memory.allocatedBytes,0);assert.equal(paged.get(256),dense[256]);
    paged.set(255,3);assert.equal(paged.get(0),dense[0]);assert.equal(paged.get(256),dense[256]);
  }
});
