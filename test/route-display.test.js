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
