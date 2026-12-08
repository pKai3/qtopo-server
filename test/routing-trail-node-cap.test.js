const {test}=require('node:test');
const assert=require('node:assert/strict');

test('mapped trails accept 250,000 routing nodes but reject the next node',async()=>{
  const {createTrailGraph}=await import('../tools/route-review/trails.mjs');
  const coordinates=Array.from({length:250_000},(_,i)=>[i*1e-7,0]);
  const trails={type:'FeatureCollection',features:[{geometry:{type:'LineString',coordinates}}]};
  const options={toVertex:()=>({}),inside:()=>true};
  assert.equal(createTrailGraph(trails,options).nodes.length,250_000);
  coordinates.push([0.025,0]);
  assert.throws(()=>createTrailGraph(trails,options),/Mapped trail network exceeds 250,000 routing nodes/);
});
