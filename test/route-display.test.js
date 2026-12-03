const {test}=require('node:test');
const assert=require('node:assert/strict');
test('route colours use verified edge modes, share exact joins and never paint over straight overrides',async()=>{
  const {routeDisplayFeatures,ROUTE_COLORS}=await import('../tools/route-review/route-display.mjs');
  const points=Array.from({length:9},(_,i)=>[i,i]);
  const travelSegments=['trail','heatmap','bushbash','override'].map((mode,i)=>({mode,startPointIndex:i*2,endPointIndex:(i+1)*2}));
  const features=routeDisplayFeatures({status:'ok',points,travelSegments},{selected:true});
  assert.deepEqual(features.map(f=>f.properties.travelMode),['trail','heatmap','bushbash']);
  assert.deepEqual(features.map(f=>f.geometry.coordinates),[points.slice(0,3),points.slice(2,5),points.slice(4,7)]);
  assert.ok(features.every(f=>f.properties.selected));assert.equal(new Set(Object.values(ROUTE_COLORS)).size,4);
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
  assert.deepEqual(routeAttemptFeatures(null,anchors),{completed:[],overrides:[],pending:[],provisional:[]});
});

test('a live search prefix replaces only its unfinished connector and never appears as a verified route',async()=>{
  const {routeAttemptFeatures}=await import('../tools/route-review/route-display.mjs');
  const anchors=[[0,0],[2,2],[4,4],[6,6]],points=[anchors[1],[2.5,3],[3,3]];
  const result={status:'running',completedLegs:[{status:'ok',points:anchors.slice(0,2)}],provisionalLegs:[undefined,{points}]};
  const display=routeAttemptFeatures(result,anchors,{id:'s'});
  assert.deepEqual(display.completed[0].geometry.coordinates,anchors.slice(0,2));
  assert.equal(display.provisional.length,1);assert.equal(display.provisional[0].properties.legIndex,1);
  assert.equal(display.provisional[0].properties.provisional,true);assert.equal(display.provisional[0].properties.travelMode,undefined);
  assert.deepEqual(display.provisional[0].geometry.coordinates,points);
  assert.deepEqual(display.pending.map(item=>item.geometry.coordinates),[[points.at(-1),anchors[2]],[anchors[2],anchors[3]]]);
  const failed=routeAttemptFeatures({...result,status:'no-route'},anchors);
  assert.equal(failed.provisional.length,0);assert.deepEqual(failed.pending[0].geometry.coordinates,[anchors[1],anchors[2]]);
  const ready=routeAttemptFeatures({...result,status:'ok',points:anchors},anchors);
  assert.equal(ready.provisional.length,0);assert.equal(ready.pending.length,0);
  const previewOnly=routeAttemptFeatures(result,anchors,{},false);
  assert.equal(previewOnly.completed.length,0,'preview refreshes need not copy unchanged completed paths');
  assert.equal(previewOnly.provisional.length,1);assert.equal(previewOnly.pending.length,2);
});
test('water warning labels match markers in complete and partially calculated routes',async()=>{
  const {routeWarningMessages,routeAnchorMessage}=await import('../tools/route-review/route-display.mjs');
  const warning=(anchorIndex)=>({kind:'anchor-escape',anchorIndex,message:`Required anchor ${anchorIndex+1} is in a mapped water polygon.`});
  assert.deepEqual(routeWarningMessages({warnings:[warning(1)]},5),['Waypoint 1 is in a mapped water polygon.']);
  assert.deepEqual(routeWarningMessages({warnings:[warning(0),warning(6)]},5),['Start A is in a mapped water polygon.','End B is in a mapped water polygon.']);
  const completedLegs=[undefined,undefined,{warnings:[warning(1)]},{warnings:[warning(0)]}];
  assert.deepEqual(routeWarningMessages({completedLegs},5),['Waypoint 3 is in a mapped water polygon.']);
  assert.deepEqual(routeWarningMessages({warnings:[warning(3)],completedLegs},5),['Waypoint 3 is in a mapped water polygon.']);
  assert.equal(routeAnchorMessage({anchorIndex:1,message:'Required anchor 2 is outside the DEM.'},0),'End B is outside the DEM.');
});
