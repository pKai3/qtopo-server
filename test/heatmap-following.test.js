const {test}=require('node:test');
const assert=require('node:assert/strict');
const following=import('../tools/route-review/heatmap-following.mjs');
const STATES=49;
const samples=(hot,axis=0,offset)=>{
  const normal=[[1,0],[0,1],[Math.SQRT1_2,-Math.SQRT1_2],[Math.SQRT1_2,Math.SQRT1_2]][axis];
  return {travel:(x,y)=>hot(x,y)?1:0,direction:()=>axis,offset:offset||((x,y)=>Math.abs(x*normal[0]+y*normal[1])),pixelGrid:{x:0,y:0,size:1}};
};
const decode=value=>({state:value%STATES,departures:Math.floor(value/STATES)});
const progress=state=>state?Math.floor((state-1)/2)%6+1:0;
function walk(model,points,state=0) {
  let departures=0;
  for(let i=1;i<points.length;i++){const next=decode(model.advance(state,model.profile(points[i-1],points[i])));state=next.state;departures+=next.departures;}
  return {state,departures};
}
function split(a,b,maximum=.25) {
  const count=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/maximum);
  return Array.from({length:count+1},(_,i)=>a.map((value,k)=>value+(b[k]-value)*i/count));
}

test('following requires about 24 m and preserves sub-metre progress across edge boundaries',async()=>{
  const {createHeatmapFollowing,HEAT_FOLLOWING}=await following;
  assert.equal(HEAT_FOLLOWING.commitmentMetres,24);assert.equal(HEAT_FOLLOWING.gapMetres,8);
  const model=createHeatmapFollowing(samples((x,y)=>y>=0&&y<32),{originX:0,originY:0,groundScale:1});
  const start=[0,.25],short=[0,20.25],committed=[0,24.25],end=[0,48.25];
  assert.equal(progress(walk(model,[start,short]).state),5);assert.equal(progress(walk(model,[start,committed]).state),6);
  const expected=walk(model,[start,end]);assert.deepEqual(expected,{state:0,departures:1});
  for(const spacing of [.1,.25,.7,1,3.7])assert.deepEqual(walk(model,split(start,end,spacing)),expected,`splitting at ${spacing} m cannot change the accumulated commitment`);
  const shortModel=createHeatmapFollowing(samples((x,y)=>y>=0&&y<20),{originX:0,originY:0,groundScale:1});
  assert.equal(walk(shortModel,split([0,.25],[0,40.25],.1)).departures,0,'short traces are not made committed by rounding individual samples');
});

test('8 m aligned gaps are carried across short edges and only a complete exit is charged',async()=>{
  const {createHeatmapFollowing}=await following;
  const model=createHeatmapFollowing(samples((x,y)=>y>=0&&y<32),{originX:0,originY:0,groundScale:1});
  const initial=walk(model,[[0,.25],[0,32]]);assert.equal(progress(initial.state),6);
  const short=walk(model,split([0,32],[0,37],.2),initial.state);assert.equal(short.departures,0);assert.equal(progress(short.state),6);
  const exit=walk(model,split([0,37],[0,41],.2),short.state);assert.deepEqual(exit,{state:0,departures:1});
  const far=walk(model,[[0,41],[0,100]],exit.state);assert.deepEqual(far,{state:0,departures:0},'continued open terrain does not repeatedly charge departure');
  for(const gap of [7,9]) {
    const interrupted=createHeatmapFollowing(samples((x,y)=>y>=0&&(y<32||y>=32+gap)),{originX:0,originY:0,groundScale:1});
    const one=walk(interrupted,[[0,.25],[0,72.25]]),many=walk(interrupted,split([0,.25],[0,72.25],.3));
    assert.deepEqual(many,one);assert.equal(one.departures,gap===7?0:1);
  }
});

test('perpendicular and 45-degree crossings never acquire commitment, even for a broad hot band',async()=>{
  const {createHeatmapFollowing}=await following;
  const model=createHeatmapFollowing(samples(x=>Math.abs(x)<20),{originX:0,originY:0,groundScale:1});
  for(const points of [[[-50,0],[50,0]],[[-50,-50],[50,50]],[[50,-50],[-50,50]]]) {
    assert.deepEqual(walk(model,points),{state:0,departures:0});
    assert.deepEqual(walk(model,split(...points,.25)),{state:0,departures:0});
  }
});

test('a near-parallel crossing that follows the trace long enough can commit and depart',async()=>{
  const {createHeatmapFollowing}=await following;
  const model=createHeatmapFollowing(samples(x=>Math.abs(x)<8),{originX:0,originY:0,groundScale:1});
  const points=[[-12,-80],[12,80]];
  const result=walk(model,points);assert.equal(result.departures,1);
  assert.deepEqual(walk(model,split(...points,.2)),result);
});

test('a short transverse hop from a followed trace to its nearby parallel arm still charges one exit',async()=>{
  const {createHeatmapFollowing}=await following;
  const model=createHeatmapFollowing(samples(x=>Math.abs(x)<1||Math.abs(x-6)<1,0,x=>Math.min(Math.abs(x),Math.abs(x-6))),{originX:0,originY:0,groundScale:1});
  const followed=walk(model,[[0,.25],[0,32.25]]);assert.equal(progress(followed.state),6);
  assert.deepEqual(walk(model,[[0,32.25],[6,32.25]],followed.state),{state:0,departures:1});
  assert.deepEqual(walk(model,split([0,32.25],[6,32.25],.2),followed.state),{state:0,departures:1});
});

test('diagonal following and reversed profiles retain identical spatial-boundary accounting across subdivisions',async()=>{
  const {createHeatmapFollowing}=await following;
  for(const [axis,tangent]of [[0,[0,1]],[1,[1,0]],[2,[Math.SQRT1_2,Math.SQRT1_2]],[3,[-Math.SQRT1_2,Math.SQRT1_2]]]) {
    const projection=(x,y)=>x*tangent[0]+y*tangent[1];
    const model=createHeatmapFollowing(samples((x,y)=>projection(x,y)>=0&&projection(x,y)<40,axis),{originX:0,originY:0,groundScale:.8});
    const a=tangent.map(v=>v*-16.3),b=tangent.map(v=>v*56.3),points=split(a,b,.2);
    const forward=walk(model,[a,b]),reverse=walk(model,[b,a]);
    assert.deepEqual(walk(model,points),forward,`axis ${axis} forward subdivision`);
    assert.deepEqual(walk(model,points.toReversed()),reverse,`axis ${axis} reverse subdivision`);
    assert.deepEqual(decode(model.advance(0,model.profile(a,b),true)),reverse,`axis ${axis} cached reverse profile`);
    assert.equal(forward.departures,1);assert.equal(reverse.departures,1);
  }
});

test('anchors start uncommitted and zero-length connectors preserve an existing following state',async()=>{
  const {createHeatmapFollowing}=await following;
  const model=createHeatmapFollowing(samples(x=>Math.abs(x)<1),{originX:0,originY:0,groundScale:1});
  assert.deepEqual(walk(model,[[0,0],[20,0]]),{state:0,departures:0},'an anchor placed on heat does not invent prior following');
  const committed=walk(model,[[0,0],[0,32]]);
  assert.equal(progress(committed.state),6);
  assert.deepEqual(walk(model,[[0,32],[0,32]],committed.state),{state:committed.state,departures:0});
});

test('short lattice zigzags inside one narrow trace cannot evade its eventual departure charge',async()=>{
  const {createHeatmapFollowing}=await following;
  const model=createHeatmapFollowing(samples(x=>Math.abs(x)<3),{originX:0,originY:0,groundScale:1});
  const zigzag=Array.from({length:26},(_,i)=>[i%2?1:-1,i*2]);zigzag.push([20,50]);
  const straight=walk(model,[[0,0],[0,50],[20,50]]);assert.equal(straight.departures,1);
  assert.equal(walk(model,zigzag).departures,straight.departures,'repeated45°edges still follow the same narrow trace for50m');
});

test('short hot and cold sidesteps cannot erase partial following to avoid a later departure',async()=>{
  const {createHeatmapFollowing}=await following;
  for(const [halfWidth,side]of [[8,5],[1,2]]) {
    const model=createHeatmapFollowing(samples(x=>Math.abs(x)<halfWidth),{originX:0,originY:0,groundScale:1});
    const approach=walk(model,[[0,.25],[0,20.25]]);assert.equal(progress(approach.state),5);
    const sidestep=walk(model,[[0,20.25],[side,20.25],[0,20.25]],approach.state);
    assert.equal(sidestep.departures,0);assert.equal(progress(sidestep.state),5,`${halfWidth===8?'hot halo':'short cold'} sidestep retains accumulated progress`);
    const exit=walk(model,[[0,20.25],[0,28.25],[20,28.25]],sidestep.state);
    assert.equal(exit.departures,1);
  }
});

test('actual broad faint heat can gain travel strength without a transverse crossing paying a departure fee',async()=>{
  const {createHeatmapFollowing}=await following,{heatmapTraceSamplers,HEATMAP_TRACE_THRESHOLD}=await import('../tools/route-review/heatmap.mjs');
  const heat={z:15,minX:30000,minY:19000,columns:1,rows:1,tileSize:512,data:new Uint8Array(512*512)};
  for(let y=0;y<512;y++)for(let x=0;x<512;x++)heat.data[y*512+x]=Math.round(90*Math.exp(-(((x-256)/8)**2)));
  const field=heatmapTraceSamplers(heat,{directions:true}),{x,y,size}=field.pixelGrid,center=[x+256.5*size,y-256.5*size];
  assert.ok(field.raw(...center)<HEATMAP_TRACE_THRESHOLD);assert.ok(field.travel(...center)>=HEATMAP_TRACE_THRESHOLD);assert.equal(field.direction(...center),0);
  const model=createHeatmapFollowing(field,{originX:x,originY:y,groundScale:1});
  for(const direction of [[1,0],[Math.SQRT1_2,Math.SQRT1_2]]) {
    const a=center.map((v,i)=>v-direction[i]*100),b=center.map((v,i)=>v+direction[i]*100);
    assert.deepEqual(walk(model,[a,b]),{state:0,departures:0});
    assert.deepEqual(walk(model,split(a,b,.5)),{state:0,departures:0});
  }
  const along=[center[0],center[1]+40],followed=walk(model,[center,along]);assert.equal(progress(followed.state),6);
  assert.equal(walk(model,[along,[along[0]+100,along[1]]],followed.state).departures,1);
});
