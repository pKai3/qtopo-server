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
  const {HeatStateIndex,heatStateLimit,MAX_HEAT_STATES,HEAT_STATES_PER_NODE}=await modulePromise;
  const index=new HeatStateIndex(32),step=index.mask+1;
  for(let i=0;i<32;i++)index.set(i*step,100+i);
  for(let i=0;i<32;i++)assert.equal(index.get(i*step),100+i);
  assert.equal(index.get(32*step),undefined);index.clear();
  for(let i=31;i>=0;i--)index.set(i*step,200+i);
  for(let i=0;i<32;i++)assert.equal(index.get(i*step),200+i);
  assert.equal(heatStateLimit(12),12*HEAT_STATES_PER_NODE);assert.equal(heatStateLimit(2000000),MAX_HEAT_STATES);
  assert.equal(heatStateLimit(2000000,1000),1000);
  for(const invalid of [0,-1,1.5,NaN,MAX_HEAT_STATES+1])assert.throws(()=>new HeatStateIndex(invalid),/capacity/);
});

test('exact-history frontier keeps cost/distance tradeoffs and retires only dominated arrivals',async()=>{
  const {HeatStateFrontier}=await modulePromise,costs=new Float64Array(16);
  const frontier=new HeatStateFrontier(16,i=>costs[i],(a,b)=>a===0||a===b||(a>=64&&b>=64&&a>=b));
  const add=(node,state,cost)=>{const id=frontier.admit(node,state,cost);if(id>=0)costs[id]=cost;return id;};
  const first=add(7,64.125,5),tradeoff=add(7,65.75,6);
  assert.equal(frontier.size,2,'more ramp paid at greater cost remains a separate option');
  assert.equal(add(7,64.125,5),-2);assert.equal(add(7,64.125,4),first,'an exact-history improvement reuses its record');
  const dominant=add(7,66.5,4);
  assert.equal(frontier.live[first],0);assert.equal(frontier.live[tradeoff],0);assert.equal(frontier.live[dominant],1);
  assert.equal(frontier.nodes[first],7);assert.equal(frontier.histories[first],64.125,'retired records remain valid for parent reconstruction');
  const partial=add(7,8.5,7);assert.equal(frontier.live[partial],1,'partial progress is not compared as pending ramp distance');
  assert.ok(add(8,64.125,1)>=0,'histories at another node are independent');
  frontier.discardDominated(7,0,3);
  assert.equal(frontier.live[dominant],0);assert.equal(frontier.live[partial],0);
  assert.ok(add(7,65.5,4)>=0,'an emptied head can accept a later arrival');
});

test('frontier capacity failure preserves live parent records and resets between legs',async()=>{
  const {HeatStateFrontier}=await modulePromise,costs=new Float64Array(2),frontier=new HeatStateFrontier(2,i=>costs[i]);
  const first=frontier.admit(0,1,10);costs[first]=10;
  const second=frontier.admit(0,2,9);costs[second]=9;
  const bytes=frontier.byteLength;
  assert.equal(frontier.admit(1,1,0),-1);assert.equal(frontier.size,2);assert.equal(frontier.live[first],1);assert.equal(frontier.live[second],1);
  assert.equal(frontier.admit(0,2,8),second,'capacity does not prevent improving an existing record');
  frontier.clear();assert.equal(frontier.size,0);assert.equal(frontier.byteLength,bytes);
  assert.equal(frontier.admit(1,3,2),0);assert.equal(frontier.nodes[0],1);assert.equal(frontier.histories[0],3);
});
