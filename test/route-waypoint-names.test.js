const {test}=require('node:test');
const assert=require('node:assert/strict');
const core=import('../tools/route-review/core.mjs');
const point=i=>[152+i*0.001,-28];
const stop=(id,name)=>({id,name,point:point(Number(id)||0),positionMode:'free'});
const section=waypoints=>({id:'s',name:'Traverse',notes:'Use the spur',start:0,end:3,waypoints});
const pack={datasetId:'waypoint-names',cases:[{id:'case',fullPointCount:4,bounds:[150,-30,154,-26],suggestedSegments:[{id:'s',name:'Traverse',start:0,end:3}]}]};
const names=s=>s.waypoints.map(w=>w.name);

test('default waypoint names track reordered positions, deletions and additions without changing custom names or anchors',async()=>{
  const {normalizeWaypointNames}=await core;
  const original=section([stop('1','Stop 1'),stop('2','Lookout'),stop('3','Stop 3')]);
  original.waypoints[2].autoSummit={recordingIndex:2,edited:false};
  original.straightLegs=[{from:'waypoint:1',to:'waypoint:2'}];
  const reordered={...original,waypoints:[original.waypoints[2],original.waypoints[1],original.waypoints[0]]};
  const normalized=normalizeWaypointNames(reordered);
  assert.deepEqual(names(normalized),['Stop 1','Lookout','Stop 3']);
  assert.deepEqual(normalized.waypoints.map(w=>w.id),['3','2','1']);
  assert.deepEqual(normalized.waypoints.map(w=>w.point),reordered.waypoints.map(w=>w.point));
  assert.deepEqual(normalized.straightLegs,reordered.straightLegs);
  assert.equal(normalized.waypoints[0].autoSummit.edited,false,'renumbering is not an edited summit');
  assert.deepEqual(names(reordered),['Stop 3','Lookout','Stop 1'],'normalization leaves its source unchanged');
  const removed=normalizeWaypointNames({...normalized,waypoints:normalized.waypoints.slice(1)});
  assert.deepEqual(names(removed),['Lookout','Stop 2']);
  const added=normalizeWaypointNames({...removed,waypoints:[stop('4',''),...removed.waypoints,stop('5','Stop 22')]});
  assert.deepEqual(names(added),['Stop 1','Lookout','Stop 3','Stop 4']);
  assert.strictEqual(normalizeWaypointNames(added),added,'already normalized sections retain object identity');
});

test('blank names and a custom name changed back to Stop N rejoin automatic numbering',async()=>{
  const {waypointName,normalizeWaypointNames}=await core;
  for(const name of ['', '   ', 'Stop 9', ' stop 02 ', 'STOP\t3'])assert.equal(waypointName({name},1),'Stop 2');
  for(const name of ['Lookout', 'Stop', 'Stop 3 lookout', '  My summit  '])assert.equal(waypointName({name},1),name);
  const named=section([stop('1','Lookout'),stop('2','Rest stop')]);
  named.waypoints[0].name='Stop 7';
  assert.deepEqual(names(normalizeWaypointNames({...named,waypoints:[named.waypoints[1],named.waypoints[0]]})),['Rest stop','Stop 2']);
});

test('load and import normalize old default labels and do not duplicate a review for stale numbers',async()=>{
  const {emptyReview,validateReview,mergeReviews}=await core;
  const old=emptyReview(pack);old.cases.case.segments[0]=section([stop('1','Stop 8'),stop('2','Lookout'),stop('3',' ')]);
  const loaded=validateReview(JSON.parse(JSON.stringify(old)),pack);
  assert.deepEqual(names(loaded.cases.case.segments[0]),['Stop 1','Lookout','Stop 3']);
  assert.deepEqual(mergeReviews(loaded,old,pack,()=>assert.fail('default numbering cannot create an import conflict')),loaded);
  const reordered=structuredClone(old);reordered.cases.case.segments[0].waypoints.reverse();
  const merged=mergeReviews(loaded,reordered,pack,()=> 'imported');
  assert.equal(merged.cases.case.segments.length,2);
  assert.deepEqual(names(merged.cases.case.segments[1]),['Stop 1','Lookout','Stop 3']);
  assert.deepEqual(merged.cases.case.segments[1].waypoints.map(w=>w.id),['3','2','1']);
});

test('geometry undo restores numbering to the restored order while retaining later custom names',async()=>{
  const {restoreGeometryKeepingNotes,normalizeWaypointNames}=await core;
  const before={recordedNotes:'',routes:[],segments:[section([stop('1','Stop 1'),stop('2','Stop 2'),stop('3','Stop 3')])]};
  before.segments[0].waypoints[0].autoSummit={recordingIndex:1,edited:false};
  const current=structuredClone(before);
  current.segments[0].waypoints.reverse();
  current.segments[0]=normalizeWaypointNames(current.segments[0]);
  current.segments[0].waypoints[1].name='Lookout';
  const restored=restoreGeometryKeepingNotes(before,current);
  assert.deepEqual(names(restored.segments[0]),['Stop 1','Lookout','Stop 3']);
  assert.deepEqual(restored.segments[0].waypoints.map(w=>w.id),['1','2','3']);
  assert.equal(restored.segments[0].waypoints[0].autoSummit.edited,false);
  assert.deepEqual(names(before.segments[0]),['Stop 1','Stop 2','Stop 3']);
});

test('GPX exports and override labels use current numbering even for an unnormalized section',async()=>{
  const {selectedGpx,sectionLegs}=await core;
  const selected=section([stop('1','Stop 7'),stop('2','Lookout & water'),stop('3','')]);
  const xml=selectedGpx({segments:[selected]},{points:[point(0),point(1),point(2),point(3)],gaps:[]});
  assert.match(xml,/<name>Stop 1<\/name>/);assert.match(xml,/<name>Stop 3<\/name>/);
  assert.match(xml,/<name>Lookout &amp; water<\/name>/);assert.doesNotMatch(xml,/Stop 7/);
  assert.deepEqual(sectionLegs(selected).map(leg=>leg.toLabel),['1 · Stop 1','2 · Lookout & water','3 · Stop 3','B']);
  assert.deepEqual(names(selected),['Stop 7','Lookout & water','']);
});
