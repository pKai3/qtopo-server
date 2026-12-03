const {test}=require('node:test');
const assert=require('node:assert/strict');
const waypoints=import('../tools/route-review/waypoints.mjs');
const core=import('../tools/route-review/core.mjs');

test('smart insertion chooses the least added distance between ordered anchors, including A and B',async()=>{
  const {smartWaypointIndex}=await waypoints;
  const endpoints={start:[152,-28],end:[152.03,-28]},stops=[{point:[152.01,-28]},{point:[152.02,-28]}];
  assert.equal(smartWaypointIndex([152.005,-28.0001],endpoints,stops),0);
  assert.equal(smartWaypointIndex([152.015,-28.0001],endpoints,stops),1);
  assert.equal(smartWaypointIndex([152.025,-28.0001],endpoints,stops),2);
  assert.equal(smartWaypointIndex([152.015,-28],endpoints,[]),0);
  assert.equal(smartWaypointIndex([152.015,-28],{start:endpoints.end,end:endpoints.start},stops.toReversed()),1);
  assert.equal(smartWaypointIndex(stops[0].point,endpoints,stops),0,'ties are stable');
  assert.throws(()=>smartWaypointIndex([NaN,0],endpoints,stops),/valid route anchors/);
});
const alignment=import('../tools/route-review/profile-alignment.mjs');
const profile=import('../tools/route-review/profile.mjs');
const point=(x,y=0)=>[x/111195.08,y/111195.08];
const sample=p=>100+p[0]*111195.08+p[1]*111195.08/2;
const waypoint=(id='w')=>({id,name:`Stop ${id}`,point:point(250,20)});
const recording={points:[point(0),point(100),point(200),point(300),point(400)],gaps:[]};
const section={id:'s',name:'Test',notes:'',start:0,end:4,waypoints:[]};

test('Snap projects to segment interiors even with sparse original GPX vertices',async()=>{
  const {snapWaypointToGpx,resolveGpxAnchor,waypointIsSnapped}=await waypoints;
  const sparse={points:[point(0),point(1000)],gaps:[]},range={...section,end:1};
  const input=waypoint(),snapped=snapWaypointToGpx(input,point(333,55),sparse,range);
  assert.equal(waypointIsSnapped(snapped),true);assert.equal(snapped.id,input.id);
  assert.equal(snapped.gpxAnchor.afterIndex,0);assert.ok(Math.abs(snapped.gpxAnchor.fraction-0.333)<1e-12);
  assert.deepEqual(snapped.point,point(333));assert.deepEqual(input.point,point(250,20),'source waypoint remains unchanged');
  const resolved=resolveGpxAnchor(snapped,sparse,range);
  assert.ok(Math.abs(resolved.distance-333)<0.001);assert.equal(resolved.recordingPosition,snapped.gpxAnchor.fraction);
});

test('Snap never projects through recording gaps and can return no available segment',async()=>{
  const {snapWaypointToGpx,resolveGpxAnchor}=await waypoints;
  const broken={points:[point(0),point(10),point(100),point(110)],gaps:[{afterIndex:1}]},range={...section,end:3};
  const snapped=snapWaypointToGpx(waypoint(),point(50),broken,range);
  assert.deepEqual(snapped.point,point(10));assert.deepEqual(snapped.gpxAnchor,{afterIndex:0,fraction:1});
  const forged={...waypoint(),point:point(50),positionMode:'gpx',gpxAnchor:{afterIndex:1,fraction:4/9}};
  assert.equal(resolveGpxAnchor(forged,broken,range),null);
  assert.equal(snapWaypointToGpx(waypoint(),point(50),{points:[point(0),point(100)],gaps:[{afterIndex:0}]},{...section,end:1}),null);
});

test('Snap stays in the selected GPX range and retains a known branch at coincident out-and-back segments',async()=>{
  const {snapWaypointToGpx}=await waypoints;
  const loop={points:[point(0),point(100),point(0),point(100)],gaps:[]};
  const range={...section,start:2,end:3};
  const within=snapWaypointToGpx(waypoint(),point(50,5),loop,range);
  assert.equal(within.gpxAnchor.afterIndex,2);assert.equal(within.gpxAnchor.fraction,0.5);
  const previous={...waypoint(),point:point(40),positionMode:'gpx',gpxAnchor:{afterIndex:2,fraction:0.4}};
  assert.equal(snapWaypointToGpx(previous,point(50,5),loop,{...section,end:3}).gpxAnchor.afterIndex,2);
  const outside=snapWaypointToGpx(waypoint(),point(-100),recording,{...section,start:2,end:4});
  assert.deepEqual(outside.point,point(200),'clamps to selected range, not the full recording');
});

test('normalization migrates only untouched automatic stops and never reverses an explicit Free choice',async()=>{
  const {normalizeWaypointModes,freeWaypoint}=await waypoints,{applySummitWaypoints}=await import('../tools/route-review/summits.mjs');
  const auto={id:'auto-summit-2',name:'Summit',point:point(200),autoSummit:{recordingIndex:2,edited:false}};
  const migrated=normalizeWaypointModes({...section,waypoints:[auto,waypoint()]},recording);
  assert.deepEqual(migrated.waypoints[0].gpxAnchor,{afterIndex:2,fraction:0});assert.equal(migrated.waypoints[0].autoSummit.edited,false);
  assert.equal(migrated.waypoints[1].positionMode,'free');
  const freed=freeWaypoint(migrated.waypoints[0]);
  assert.equal(freed.positionMode,'free');assert.equal(freed.gpxAnchor,undefined);assert.equal(freed.autoSummit.edited,true);
  const synced=applySummitWaypoints({...section,waypoints:[freed]},[{recordingIndex:2,point:point(200),elevation:300}],recording.points);
  assert.equal(normalizeWaypointModes(synced,recording).waypoints[0].positionMode,'free');
  const explicitUnedited={...auto,positionMode:'free'};
  assert.equal(normalizeWaypointModes({...section,waypoints:[explicitUnedited]},recording).waypoints[0].positionMode,'free');
  assert.equal(applySummitWaypoints({...section,start:3,waypoints:[explicitUnedited]},[],recording.points).waypoints.length,1);
  const edited={...auto,autoSummit:{...auto.autoSummit,edited:true}};
  assert.equal(normalizeWaypointModes({...section,waypoints:[edited]},recording).waypoints[0].positionMode,'free');
  const atGap=normalizeWaypointModes({...section,waypoints:[auto]},{...recording,gaps:[{afterIndex:2}]}).waypoints[0];
  assert.deepEqual(atGap.gpxAnchor,{afterIndex:1,fraction:1},'uses the real segment before a gap-edge peak');
});

test('invalid stored snapping becomes Free without moving coordinates or removing straight overrides',async()=>{
  const {normalizeWaypointModes,snapWaypointToGpx}=await waypoints;
  const a=snapWaypointToGpx(waypoint('a'),point(250,5),recording,section),b=waypoint('b');
  const selected={...section,waypoints:[a,b],straightLegs:[{from:'waypoint:a',to:'waypoint:b'}]};
  const smaller=normalizeWaypointModes({...selected,start:3},recording);
  assert.equal(smaller.waypoints[0].positionMode,'free');assert.deepEqual(smaller.waypoints[0].point,a.point);
  assert.deepEqual(smaller.straightLegs,selected.straightLegs);
  const moved=normalizeWaypointModes({...selected,waypoints:[{...a,point:point(250,5)}]},recording);
  assert.equal(moved.waypoints[0].positionMode,'free');assert.deepEqual(moved.waypoints[0].point,point(250,5));
});

test('waypoint modes and fractional provenance survive validation, merge, undo and GPX exports',async()=>{
  const {snapWaypointToGpx,freeWaypoint}=await waypoints,{emptyReview,validateReview,mergeReviews,restoreGeometryKeepingNotes,selectedGpx}=await core;
  const pack={datasetId:'waypoint-modes',cases:[{id:'case',fullPointCount:5,bounds:[-1,-1,1,1],suggestedSegments:[section]}]};
  const saved=emptyReview(pack);saved.cases.case.segments[0].waypoints=[snapWaypointToGpx(waypoint(),point(250,20),recording,section)];
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(saved)),pack),saved);
  const free=structuredClone(saved);free.cases.case.segments[0].waypoints[0]=freeWaypoint(free.cases.case.segments[0].waypoints[0]);
  const merged=mergeReviews(saved,free,pack,()=> 'imported');assert.equal(merged.cases.case.segments.length,2);
  assert.equal(mergeReviews(merged,free,pack,()=> 'unused').cases.case.segments.length,2);
  const before=structuredClone(free.cases.case),now=structuredClone(saved.cases.case);now.segments[0].waypoints[0].name='Renamed while snapped';
  const undo=restoreGeometryKeepingNotes(before,now);
  assert.equal(undo.segments[0].waypoints[0].positionMode,'free');assert.equal(undo.segments[0].waypoints[0].gpxAnchor,undefined);
  assert.equal(undo.segments[0].waypoints[0].name,'Renamed while snapped');
  const xml=selectedGpx(saved.cases.case,recording);
  assert.match(xml,/xmlns:qtopo="urn:qtopo:route-review:1"/);assert.match(xml,/<qtopo:positionMode>gpx<\/qtopo:positionMode>/);
  assert.ok(xml.includes(`<qtopo:gpxAnchor afterIndex="2" fraction="${saved.cases.case.segments[0].waypoints[0].gpxAnchor.fraction}"/>`));
  for(const bad of [{positionMode:'unknown'},{positionMode:'free',gpxAnchor:{afterIndex:2,fraction:0.5}},
    {positionMode:'gpx',gpxAnchor:{afterIndex:4,fraction:0}},{positionMode:'gpx',gpxAnchor:{afterIndex:2,fraction:1.01}},
    {positionMode:'gpx',gpxAnchor:{afterIndex:2,fraction:0.5,extra:true}}]) {
    const invalid=structuredClone(saved);Object.assign(invalid.cases.case.segments[0].waypoints[0],bad);
    assert.throws(()=>validateReview(invalid,pack),/waypoint|anchor|mode/i);
  }
  const endpointPack={datasetId:'no-gpx',cases:[{id:'case',kind:'endpoints',bounds:[-1,-1,1,1],endpoints:{start:point(0),end:point(400)}}]};
  const endpointReview=emptyReview(endpointPack);endpointReview.cases.case.segments[0].waypoints=structuredClone(saved.cases.case.segments[0].waypoints);
  assert.throws(()=>validateReview(endpointReview,endpointPack),/snapped GPX/,'endpoint-only cases cannot claim a GPX anchor');
});

async function alignedSparse(points,stops,sampleElevation=sample,gaps=[]) {
  const {routeStats,recordingDistances}=await core,{recordedProfile}=await profile,{alignProfiles}=await alignment;
  const original={points,gaps},range={...section,end:points.length-1,waypoints:stops};
  const route=[points[0],...stops.map(w=>w.point),points.at(-1)];
  return alignProfiles({recording:original,section:range,result:{points:route,waypointIndices:route.map((_,i)=>i)},
    recorded:recordedProfile(original,sampleElevation),calculated:routeStats(route,sampleElevation),sample:sampleElevation,distances:recordingDistances(points),scaleByLength:true});
}

test('fractional snapped stops align at their exact GPX distance and DEM height, while Free interiors remain unmatched',async()=>{
  const {snapWaypointToGpx,freeWaypoint}=await waypoints,{profileAt}=await profile;
  const sparse={points:[point(0),point(1000)],gaps:[]},range={...section,end:1};
  const a=snapWaypointToGpx(waypoint('a'),point(250,30),sparse,range),b=snapWaypointToGpx(waypoint('b'),point(750,40),sparse,range);
  const result=await alignedSparse(sparse.points,[a,b]);
  assert.deepEqual(result.sharedNumbers,[1,2]);assert.deepEqual(result.unmatchedNumbers,[]);
  assert.ok(Math.abs(result.anchors[1].recordedDistance-250)<0.001);assert.equal(result.anchors[1].recordingPosition,0.25);
  assert.ok(Math.abs(result.anchors[2].recordingPosition-0.75)<1e-12);
  for(const anchor of result.anchors)assert.equal(profileAt(result.recorded.profile,anchor.position).elevation,profileAt(result.calculated.profile,anchor.position).elevation);
  assert.deepEqual((await alignedSparse(sparse.points,[freeWaypoint(a)])).unmatchedNumbers,[1]);
  const reordered=await alignedSparse(sparse.points,[b,a]);assert.deepEqual(reordered.sharedNumbers,[1]);assert.deepEqual(reordered.unmatchedNumbers,[2]);
});

test('snapped provenance cannot align through a gap or fill missing DEM elevations',async()=>{
  const {snapWaypointToGpx}=await waypoints,{profileAt}=await profile;
  const sparse={points:[point(0),point(1000)],gaps:[]},range={...section,end:1},a=snapWaypointToGpx(waypoint(),point(250,10),sparse,range);
  const missing=await alignedSparse(sparse.points,[a],p=>Math.abs(p[0]-a.point[0])<1e-12?null:sample(p));
  assert.deepEqual(missing.sharedNumbers,[1]);assert.equal(profileAt(missing.recorded.profile,missing.anchors[1].position),null);
  assert.equal(profileAt(missing.calculated.profile,missing.anchors[1].position),null);
  const gap=await alignedSparse(sparse.points,[a],sample,[{afterIndex:0}]);
  assert.deepEqual(gap.unmatchedNumbers,[1]);assert.equal(profileAt(gap.recorded.profile,0.25),null);
});
