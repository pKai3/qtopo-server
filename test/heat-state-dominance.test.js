const {test}=require('node:test');
const assert=require('node:assert/strict');
const following=import('../tools/route-review/heatmap-following.mjs');

// Each run exposes core progress, a trace halo or cold travel. Dyadic distances
// make retained charges exact multiples of1/400; the zero-bin long cold run
// represents tiny backtracking edges that never cross a commitment boundary.
const run=(code,count,metres,header=15)=>Float64Array.of(header,code,count,count,count,count,metres);
const alphabet=[
  ['halo',run(5,0,1)],
  ...[0,1,2,5,6].map(n=>[`core${n}`,run(1,n,4*n)]),
  ...[[.125,0],[1,0],[7.5,1],[24.5,2],[49.875,6],[50,6],[75,6],[50,0]]
    .map(([metres,count])=>[`cold${metres}/${count}`,run(0,count,metres)]),
  ['transverse',run(0,0,1,0)],
];
async function model(options={}) {
  const {createHeatmapFollowing}=await following;
  return createHeatmapFollowing({travel:()=>0,direction:()=>0,pixelGrid:{x:0,y:0,size:1}},
    {originX:0,originY:0,groundScale:1,...options});
}

// Explore the product automaton until closure. For a given state pair only the
// largest charge difference matters; lower differences cannot expose a worse
// suffix. This prevents harmless negative-cost-difference cycles from creating
// unbounded test histories. Equal states have identical future/terminal costs.
function assertAllSuffixesDominated(m,initialPairs) {
  const queue=initialPairs.map(([a,b])=>({a,b,difference:0,parent:-1,action:'start'}));
  const seen=new Map(queue.map(p=>[`${p.a},${p.b}`,0]));
  for(let next=0;next<queue.length;next++) {
    const pair=queue[next];
    const terminalDifference=Math.round(400*(m.terminalCharge(pair.a)-m.terminalCharge(pair.b)));
    assert.ok(pair.difference+terminalDifference<=0,'stopping at this node must preserve dominance too');
    if(pair.a===pair.b||pair.difference<seen.get(`${pair.a},${pair.b}`))continue;
    for(const [action,profile] of alphabet) {
      const a=m.advance(pair.a,profile),b=m.advance(pair.b,profile);
      const difference=pair.difference+Math.round(400*(a.charge-b.charge));
      if(difference>0) {
        const suffix=[action];let ancestor=next;
        while(ancestor>=0){suffix.push(queue[ancestor].action);ancestor=queue[ancestor].parent;}
        assert.fail(`Discarded history becomes cheaper after ${suffix.reverse().join(' → ')}`);
      }
      const key=`${a.state},${b.state}`;
      if(seen.has(key)&&seen.get(key)>=difference)continue;
      seen.set(key,difference);queue.push({a:a.state,b:b.state,difference,parent:next,action});
      assert.ok(queue.length<500000,'finite transition alphabet should reach closure within its test budget');
    }
  }
  assert.ok(seen.size>100,'exercise saturation, rejoining, partial resets and recommitment');
}

for(const refundExit of [false,true])test(`gradual ${refundExit?'refundable':'retained'} dominance survives every finite-alphabet suffix and endpoint`,async()=>{
  const m=await model({gradualExit:true,refundExit});
  const partial=Array.from({length:5},(_,i)=>[0,.125,1,7.5].map(gap=>(i+1)*8+gap)).flat();
  const pending=[0,.125,1,7.5,24.5,49.875].map(gap=>64+gap);
  const histories=[0,...partial,...pending],pairs=[];
  for(const a of histories)for(const b of histories)if(a!==b&&m.historyDominates(a,b))pairs.push([a,b]);
  assert.equal(m.historyDominates(64,113),refundExit,'refunding reverses which pending history has less future liability');
  assert.equal(m.historyDominates(113,64),!refundExit);
  assertAllSuffixesDominated(m,pairs);
});

test('legacy uncommitted dominance preserves its fixed-fee semantics',async()=>{
  const m=await model();
  assertAllSuffixesDominated(m,Array.from({length:48},(_,i)=>[0,i+1]));
  assert.equal(m.historyDominates(11,12),false,'legacy pending histories are not merged by a gradual-mode ordering');
});

test('partial commitment states cannot use the pending-distance numeric dominance order',async()=>{
  const m=await model({gradualExit:true});
  const suffix=[run(0,0,1),run(1,5,20),run(0,6,50)];
  const cost=initial=>{
    let state=initial,total=0;
    for(const profile of suffix){const next=m.advance(state,profile);state=next.state;total+=next.charge;}
    return total+m.terminalCharge(state);
  };
  assert.equal(cost(8),1,'small partial gap survives, then commits');
  assert.equal(cost(15),0,'larger partial gap resets first and never commits');
  assert.equal(m.historyDominates(8,15),false);assert.equal(m.historyDominates(15,8),false);
});

test('a cheaper less-saturated arrival must coexist with a dearer more-saturated retained ramp',async()=>{
  const m=await model({gradualExit:true}),cheaper={g:0,state:64},dearer={g:.1,state:113};
  assert.ok(cheaper.g<dearer.g,'ending immediately favours the cheap arrival');
  const off=run(0,6,50);
  assert.ok(cheaper.g+m.advance(cheaper.state,off).charge>dearer.g+m.advance(dearer.state,off).charge,
    'continuing off-trace favours the almost-paid arrival');
});

test('tiny cold wiggles reset partial progress before it can invalidate gradient dominance',async()=>{
  const m=await model({gradualExit:true});
  const suffix=[run(1,5,20),run(0,0,50),run(1,1,4),run(0,0,49),run(5,0,1),run(0,0,49)];
  const cost=initial=>{
    let state=initial,total=0;
    for(const profile of suffix){const next=m.advance(state,profile);state=next.state;total+=next.charge;}
    return total;
  };
  assert.equal(cost(0),0,'the stale20m partial commitment is gone before the4m reentry');
  assert.equal(cost(64),1,'the existing commitment pays one completed ramp');
});
