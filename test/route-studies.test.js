const {test}=require('node:test');
const assert=require('node:assert/strict');
const core=import('../tools/route-review/core.mjs');
const c={id:'base',kind:'endpoints',bounds:[151,-29,153,-27],endpoints:{start:[152,-28],end:[152.1,-28.1]},source:{nativeSpacingMetres:1}};
const custom={...c,id:'study-123',userStudy:true};
const pack={datasetId:'same',cases:[c]},expanded={...pack,cases:[c,custom]};

test('adding a user study preserves the current browser review without changing the base identity',async()=>{
  const {emptyReview,validateReview}=await core;
  const review=emptyReview(pack);review.cases.base.recordedNotes='Keep my work';
  review.cases.base.segments[0].waypoints=[{id:'water',name:'Water side',point:[152,-28],positionMode:'free'}];
  const migrated=validateReview(review,expanded);
  assert.deepEqual(migrated.cases.base,review.cases.base);
  assert.deepEqual(migrated.cases[custom.id],emptyReview(expanded).cases[custom.id]);
  const missing=structuredClone(migrated);delete missing.cases.base;
  assert.throws(()=>validateReview(missing,expanded),/case notes/,'ordinary missing cases remain an error');
});

test('custom endpoint edits survive export/import and geometry undo without changing the manifest',async()=>{
  const {emptyReview,validateReview,sectionEndpoints,restoreGeometryKeepingNotes,mergeReviews}=await core;
  const original=emptyReview(expanded),review=structuredClone(original),s=review.cases[custom.id].segments[0];
  s.endpoints={start:[152.2,-28.2],end:[152.3,-28.3]};s.notes='A different spur';
  assert.deepEqual(validateReview(review,expanded),review);
  assert.deepEqual(sectionEndpoints(custom,s,null),s.endpoints);
  assert.deepEqual(custom.endpoints,c.endpoints);
  const restored=restoreGeometryKeepingNotes(original.cases[custom.id],review.cases[custom.id]);
  assert.equal(restored.segments[0].endpoints,undefined);
  assert.equal(restored.segments[0].notes,'A different spur');
  const both=mergeReviews(original,review,expanded,()=> 'other');
  assert.equal(both.cases[custom.id].segments.length,2,'distinct endpoint routes do not disappear on import');
  for(const endpoints of [{start:[160,-28],end:[152,-28]},{start:[152,-28],end:[152,-28]},{start:[NaN,-28],end:[152,-28]}]) {
    s.endpoints=endpoints;assert.throws(()=>validateReview(review,expanded),/study endpoints/);
  }
  const legacy=emptyReview(pack);legacy.cases.base.segments[0].endpoints={start:[152.2,-28.2],end:[152.3,-28.3]};
  assert.throws(()=>validateReview(legacy,pack),/study endpoints/);
});

test('new study coordinates use labelled latitude, longitude order and reject invalid input',async()=>{
  const {parseStudyCoordinate}=await import('../tools/route-review/studies.mjs');
  assert.deepEqual(parseStudyCoordinate('-28.28, 152.69'),[152.69,-28.28]);
  assert.deepEqual(parseStudyCoordinate('52.220794 -126.33085'),[-126.33085,52.220794]);
  for(const text of ['', '152.69,-28.28','90,0','0,181','1,2,3','hello'])assert.throws(()=>parseStudyCoordinate(text),/latitude/);
});
