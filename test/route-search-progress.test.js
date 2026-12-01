const {test}=require('node:test');
const assert=require('node:assert/strict');
test('route progress distinguishes searched cells and budget use from completion',async()=>{
  const {routeSearchProgress}=await import('../tools/route-review/attempts.mjs');
  assert.equal(routeSearchProgress({status:'ok'}),null);
  assert.equal(routeSearchProgress({status:'running'}).budget,null);
  const value=routeSearchProgress({status:'running',progress:{expandedNodes:12500,maxExpandedNodes:500000,leg:2,legs:4}});
  assert.equal(value.count,12500);assert.equal(value.budget,500000);
  assert.match(value.label,/Leg 2 of 4/);assert.match(value.label,/3% of search budget/);
});
