const { test } = require('node:test');
const assert = require('node:assert/strict');
const core = import('../tools/route-review/core.mjs');
const oldCase={id:'ridge',bounds:[150,-30,154,-26],source:{nativeSpacingMetres:1},fullPointCount:5,suggestedSegments:[{id:'s',name:'Ridge',start:1,end:4}]};
const endpointCase={id:'bc',kind:'endpoints',bounds:[-127,51,-125,53],endpoints:{start:[-126.33085,52.22079444444444],end:[-126.2114111111111,52.10856388888889]},source:{nativeSpacingMetres:30},contourIntervalMetres:10,contourMinZoom:10,contourMaxZoom:16,contourLevels:[{minZoom:10,intervalMetres:50},{minZoom:12,intervalMetres:10}]};
const oldPack={datasetId:'old',cases:[oldCase]};
const pack={datasetId:'new',compatibleDatasetIds:['old'],previousCaseIds:{old:['ridge']},cases:[oldCase,endpointCase]};

test('endpoint sections use exact immutable manifest anchors without a recording range',async()=>{
  const {emptyReview,validateReview,sectionEndpoints,isEndpointCase}=await core;
  const review=emptyReview(pack),section=review.cases.bc.segments[0];
  assert.equal(isEndpointCase(endpointCase),true);
  assert.deepEqual(section,{id:'endpoint-route',name:'Start to end',notes:'',waypoints:[]});
  const anchors=sectionEndpoints(endpointCase,section,null);
  assert.deepEqual(anchors,endpointCase.endpoints);
  anchors.start[0]=0;assert.equal(endpointCase.endpoints.start[0],-126.33085,'returned anchors cannot change the manifest');
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),pack),review);
  const recording={points:[[152,-28,100],[152.1,-28,200],[152.2,-28,300]]};
  assert.deepEqual(sectionEndpoints(oldCase,{start:0,end:2},recording),{start:[152,-28],end:[152.2,-28]});
});

test('endpoint stops and alternatives persist without recording or automatic summit metadata',async()=>{
  const {emptyReview,validateReview,selectedGpx}=await core;
  const review=emptyReview(pack),entry=review.cases.bc,section=entry.segments[0];
  section.waypoints=[{id:'w',name:'Saddle',point:[-126.28,52.17]},{id:'outside',name:'Needs wider terrain',point:[-130,52]}];
  section.notes='Prefer the western spur.';
  entry.routes=[{id:'drawn',name:'Alternative',notes:'Compare this ridge',draft:false,points:[endpointCase.endpoints.start,[-126.29,52.18]]}];
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),pack),review);
  assert.throws(()=>selectedGpx(entry,null),/no recorded GPX/);
  for(const change of [s=>{s.start=0;s.end=1;},s=>s.ignoredSummits=[1],s=>s.waypoints[0].autoSummit={recordingIndex:1,edited:false}]) {
    const invalid=structuredClone(review);change(invalid.cases.bc.segments[0]);
    assert.throws(()=>validateReview(invalid,pack),/section range|summit|terrain stop/);
  }
  const removed=structuredClone(review);removed.cases.bc.segments=[];
  assert.throws(()=>validateReview(removed,pack),/selected sections/);
});

test('compatible migration initializes only new cases and retains all old review data',async()=>{
  const {emptyReview,validateReview}=await core;
  const review=emptyReview(oldPack);
  review.cases.ridge.recordedNotes='Keep this recording';
  review.cases.ridge.segments[0].notes='Custom section';
  review.cases.ridge.segments[0].start=2;
  review.cases.ridge.segments[0].waypoints=[{id:'w',name:'Required',point:[152,-28]}];
  const original=structuredClone(review),migrated=validateReview(review,pack);
  assert.deepEqual(migrated.cases.ridge,review.cases.ridge);
  assert.deepEqual(migrated.cases.bc,emptyReview(pack).cases.bc);
  assert.deepEqual(review,original,'migration does not mutate the old saved review');
  const missingOld=structuredClone(review);delete missingOld.cases.ridge;
  assert.throws(()=>validateReview(missingOld,pack),/case notes/);
  assert.throws(()=>validateReview({...review,datasetId:'new'},pack),/case notes/);
  assert.throws(()=>validateReview(review,{...pack,previousCaseIds:undefined}),/case notes/);
  assert.throws(()=>validateReview(review,{...pack,previousCaseIds:undefined,previousSuggestions:{old:{}}}),/case notes/,'partial suggestion metadata cannot prove a case is new');
  assert.throws(()=>validateReview({...review,datasetId:'unrelated'},pack),/different terrain/);
});

test('legacy import leaves new endpoint work unchanged and conflicting endpoint stops stay separate',async()=>{
  const {emptyReview,mergeReviews}=await core;
  const current=emptyReview(pack),entry=current.cases.bc;
  entry.segments[0].notes='My route';entry.segments[0].waypoints=[{id:'a',name:'Spur',point:[-126.28,52.17]}];
  const merged=mergeReviews(current,emptyReview(oldPack),pack,()=>assert.fail('old import cannot add an endpoint variant'));
  assert.deepEqual(merged.cases.bc,entry);
  const other=structuredClone(current);other.cases.bc.segments[0].waypoints[0].point=[-126.29,52.18];
  const both=mergeReviews(current,other,pack,()=> 'imported-endpoints');
  assert.equal(both.cases.bc.segments.length,2);
  assert.deepEqual(both.cases.bc.segments[0],entry.segments[0]);
  assert.deepEqual(both.cases.bc.segments[1].waypoints,other.cases.bc.segments[0].waypoints);
  assert.deepEqual(mergeReviews(both,other,pack,()=>assert.fail('repeat import must be idempotent')),both);
});

test('source labels and contour availability respect coarse terrain and old QLD tiers',async()=>{
  const {sourceResolution,contourIntervals,visibleContourInterval}=await core;
  assert.equal(sourceResolution(endpointCase),'30 m DEM');
  assert.deepEqual(contourIntervals(endpointCase),[10,50,100]);
  assert.equal(visibleContourInterval(endpointCase,9,10),null);
  assert.equal(visibleContourInterval(endpointCase,11.5,10),50);
  assert.equal(visibleContourInterval(endpointCase,12,10),10);
  assert.equal(visibleContourInterval(endpointCase,17,100),100,'overzoom retains the requested existing contour interval');
  assert.deepEqual(contourIntervals(oldCase),[1,5,10]);
  assert.equal(visibleContourInterval(oldCase,11.5,1),null);
  assert.equal(visibleContourInterval(oldCase,13.5,5),50);
  assert.equal(visibleContourInterval(oldCase,14,5),10);
  assert.equal(visibleContourInterval(oldCase,15,1),1);
});
