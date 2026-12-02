const {test}=require('node:test');
const assert=require('node:assert/strict');
test('route colours use verified edge modes, share exact joins and never paint over straight overrides',async()=>{
  const {routeDisplayFeatures,ROUTE_COLORS}=await import('../tools/route-review/route-display.mjs');
  const points=Array.from({length:9},(_,i)=>[i,i]);
  const travelSegments=['trail','heatmap','bushbash','override'].map((mode,i)=>({mode,startPointIndex:i*2,endPointIndex:(i+1)*2}));
  const features=routeDisplayFeatures({status:'ok',points,travelSegments},{selected:true});
  assert.deepEqual(features.map(f=>f.properties.travelMode),['trail','heatmap','bushbash']);
  assert.deepEqual(features.map(f=>f.geometry.coordinates),[points.slice(0,3),points.slice(2,5),points.slice(4,7)]);
  assert.ok(features.every(f=>f.properties.selected));assert.equal(new Set(Object.values(ROUTE_COLORS)).size,3);
  assert.deepEqual(routeDisplayFeatures({status:'running'}),[]);
});

test('partial legs keep exact colours and override geometry, with dashes only for unfinished joins',async()=>{
  const {routeAttemptFeatures}=await import('../tools/route-review/route-display.mjs');
  const anchors=[[0,0],[2,2],[4,4],[6,6]],middle=[anchors[1],[3,2],anchors[2]];
  const completedLegs=Array(3);
  completedLegs[1]={status:'ok',points:middle,travelSegments:[{mode:'trail',startPointIndex:0,endPointIndex:1},{mode:'heatmap',startPointIndex:1,endPointIndex:2}]};
  const partial={status:'running',completedLegs},props={id:'s',selected:true};
  const display=routeAttemptFeatures(partial,anchors,props);
  assert.deepEqual(display.completed.map(f=>f.geometry.coordinates),[middle.slice(0,2),middle.slice(1)]);
  assert.deepEqual(display.completed.map(f=>f.properties.travelMode),['trail','heatmap']);
  assert.ok(display.completed.every(f=>f.properties.legIndex===1&&f.properties.selected));
  assert.deepEqual(display.pending.map(f=>f.geometry.coordinates),[[anchors[0],anchors[1]],[anchors[2],anchors[3]]]);
  assert.deepEqual(routeAttemptFeatures({...partial,status:'budget-exceeded'},anchors,props),display);
  completedLegs[0]={status:'ok',points:anchors.slice(0,2),travelSegments:[{mode:'override',startPointIndex:0,endPointIndex:1}],overrides:[{startPointIndex:0,endPointIndex:1}]};
  const withOverride=routeAttemptFeatures(partial,anchors,props);
  assert.equal(withOverride.pending.length,1);assert.equal(withOverride.completed.length,2);
  assert.deepEqual(withOverride.overrides[0].geometry.coordinates,anchors.slice(0,2));
  const ready=routeAttemptFeatures({status:'ok',points:anchors},anchors,props);
  assert.equal(ready.pending.length,0);assert.equal(ready.completed.length,1);
  assert.deepEqual(routeAttemptFeatures(null,anchors),{completed:[],overrides:[],pending:[]});
});
