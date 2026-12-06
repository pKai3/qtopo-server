const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const points=[[-123.5,50.4],[-123.49,50.4],[-123.48,50.4],[-123.47,50.4]];
const blocked={startPointIndex:1,endPointIndex:2,reasons:['route-slope']};
const travelSegments=[{startPointIndex:0,endPointIndex:1,mode:'trail'},{...blocked,mode:'blocked'},{startPointIndex:2,endPointIndex:3,mode:'bushbash'}];
const result={status:'ok',points,travelSegments,blockedSegments:[blocked],constraintFallback:true};
test('only the out-of-limits range uses the blocked color in both map and profile, including partial legs',async()=>{
  const display=await import('../tools/route-review/route-display.mjs');
  const {routeAttemptFeatures,routeProfileRanges,routeWarningMessages,ROUTE_COLORS}=display;
  const values=routeAttemptFeatures(result,[points[0],points.at(-1)]);
  assert.deepEqual(values.completed.map(f=>f.properties.travelMode),['trail','blocked','bushbash']);
  assert.deepEqual(values.completed[1].geometry.coordinates,points.slice(1,3));
  assert.equal(ROUTE_COLORS.blocked,'#d21e29');
  const ranges=routeProfileRanges(result);
  assert.equal(ranges[1].mode,'blocked');
  assert.ok(ranges[1].endDistance>ranges[1].startDistance);
  const forming={status:'running',completedLegs:[result]};
  assert.equal(routeWarningMessages(forming,1)[0],'Red: route slope.');
  assert.equal(routeAttemptFeatures(forming,[points[0],points.at(-1),[1,3]]).completed[1].properties.travelMode,'blocked');
});
test('GPX identifies fallback sections, and missing elevation is still an error',async()=>{
  const {routeGpx}=await import('../tools/route-review/core.mjs');
  const route={name:'Fallback',notes:'Check map.',points};
  const xml=routeGpx(route,()=>100,'Proposed route',{blockedSegments:[blocked]});
  assert.match(xml,/WARNING: fallback route/);
  assert.equal((xml.match(/<cmt>Warning: fallback section outside routing limits<\/cmt>/g)||[]).length,2);
  assert.throws(()=>routeGpx(route,()=>null,'',{blockedSegments:[blocked]}),/available elevation/);
});
test('the user must confirm before exporting a fallback',async()=>{
  const {blockedRouteRanges,routeWarningMessages}=await import('../tools/route-review/route-display.mjs');
  const source=fs.readFileSync(require.resolve('../tools/route-review/review.mjs'),'utf8');
  const block=source.slice(source.indexOf('function proposedRouteSnapshot(){'),source.indexOf('\nlet openedAccountStudy'));
  const control={},calls=[],prompts=[];let confirm=false;
  const deps={blockedRouteRanges,routeWarningMessages,$:()=>control,section:()=>({name:'Ridge',notes:'',waypoints:[]}),attempts:{result:()=>result},
    state:{c:{id:'ridge',source:{title:'DEM'}},review:{routing:{}},data:{sample:()=>100}},satelliteRoutingEnabled:()=>false,
    sourceResolution:()=> '1 m DEM',routeGpx:(_route,_sample,_description,options)=>options,
    askStudyAction:async options=>{prompts.push(options);return confirm;},
    showExport:(...args)=>calls.push(args),notice:err=>assert.fail(err)};
  new Function(...Object.keys(deps),block)(...Object.values(deps));
  await control.onclick();assert.deepEqual(calls,[]);
  assert.equal(prompts[0].title,'Export fallback route?');
  confirm=true;await control.onclick();
  assert.equal(calls[0][0],'ridge-fallback-route.gpx');
  assert.deepEqual(calls[0][1].blockedSegments,[blocked]);
});
