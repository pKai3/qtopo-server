const {test}=require('node:test');
const assert=require('node:assert/strict');
const modulePromise=import('../tools/route-review/heat-state-index.mjs');

test('wide heat keys retain distinct histories beyond uint32 grids',async()=>{
  const {HeatStateIndex,heatStateMemoryBytes}=await modulePromise,index=new HeatStateIndex(32,{wideKeys:true});
  for(const [key,value]of [[0,1],[2**32,2],[2**32+49,3],[5*2**32+49,4]])index.set(key,value);
  for(const [key,value]of [[0,1],[2**32,2],[2**32+49,3],[5*2**32+49,4]])assert.equal(index.get(key),value);
  assert.equal(index.size,4);assert.ok(heatStateMemoryBytes(32,{wideKeys:true})>heatStateMemoryBytes(32));
});

test('typed following index preserves more than the former 262144 histories without unbounded growth',async()=>{
  const {HeatStateIndex,heatStateMemoryBytes}=await modulePromise;
  const count=300000,index=new HeatStateIndex(count),bytes=index.byteLength;
  for(let i=0;i<count;i++)assert.equal(index.set(i*49+i%48+1,i),true);
  assert.equal(index.size,count);assert.equal(index.byteLength,bytes);
  for(let i=0;i<count;i++)assert.equal(index.get(i*49+i%48+1),i);
  assert.equal(index.get(0),undefined);assert.equal(index.set(0,7),false,'a full index explicitly refuses a new history');
  assert.equal(index.set(1,0),true,'updating an existing entry is valid even when full');assert.equal(index.get(1),0);
  assert.ok(heatStateMemoryBytes(count)>bytes+count*24,'admission includes reverse keys, search arrays, heap and profile reserve');
  index.clear();assert.equal(index.size,0);assert.equal(index.get(1),undefined);assert.equal(index.byteLength,bytes);
  assert.equal(index.set(0,21),true);assert.equal(index.get(0),21,'the next leg cannot see stale states and key zero is valid');
});

test('hash collisions and leg resets retain exact distinct histories and graph limits',async()=>{
  const {HeatStateIndex,heatStateLimit,MAX_HEAT_STATES}=await modulePromise;
  const index=new HeatStateIndex(32),step=index.mask+1;
  for(let i=0;i<32;i++)index.set(i*step,100+i);
  for(let i=0;i<32;i++)assert.equal(index.get(i*step),100+i);
  assert.equal(index.get(32*step),undefined);index.clear();
  for(let i=31;i>=0;i--)index.set(i*step,200+i);
  for(let i=0;i<32;i++)assert.equal(index.get(i*step),200+i);
  assert.equal(heatStateLimit(12),12*48);assert.equal(heatStateLimit(2000000),MAX_HEAT_STATES);
  assert.equal(heatStateLimit(2000000,1000),1000);
  for(const invalid of [0,-1,1.5,NaN,MAX_HEAT_STATES+1])assert.throws(()=>new HeatStateIndex(invalid),/capacity/);
});
