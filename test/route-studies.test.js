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
  s.endpoints={start:[152.2,-28.2],end:[154,-28.3]};s.notes='A different spur outside the original terrain';
  assert.deepEqual(validateReview(review,expanded),review);
  assert.deepEqual(sectionEndpoints(custom,s,null),s.endpoints);
  assert.deepEqual(custom.endpoints,c.endpoints);
  const restored=restoreGeometryKeepingNotes(original.cases[custom.id],review.cases[custom.id]);
  assert.equal(restored.segments[0].endpoints,undefined);
  assert.equal(restored.segments[0].notes,'A different spur outside the original terrain');
  const both=mergeReviews(original,review,expanded,()=> 'other');
  assert.equal(both.cases[custom.id].segments.length,2,'distinct endpoint routes do not disappear on import');
  for(const endpoints of [{start:[181,-28],end:[152,-28]},{start:[152,86],end:[152,-28]},{start:[152,-28],end:[152,-28]},{start:[NaN,-28],end:[152,-28]}]) {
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

test('coverage job polling and refresh leave the selected study and open New Study form alone',async()=>{
  const {createStudyEditor}=await import('../tools/route-review/studies.mjs');
  const originals={document:global.document,fetch:global.fetch,setTimeout:global.setTimeout,clearTimeout:global.clearTimeout};
  const elements=new Map();let closed=0;
  function element(){return {dataset:{},children:[],append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;},setAttribute(){},close(){closed++;},showModal(){},files:[]};}
  global.document={getElementById:id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);},createElement:element};
  global.setTimeout=()=>1;global.clearTimeout=()=>{};
  const coverage={id:'coverage',mode:'coverage',caseId:'old-case',title:'Old case',state:'ready',assetRevision:'revision'},study={id:'new',caseId:'new-case',title:'New study',state:'ready'};
  global.fetch=async()=>({ok:true,json:async()=>({enabled:true,jobs:[coverage,study]})});
  const selected=[],observed=[],refreshed=[];
  try {
    const editor=createStudyEditor({getCentre:()=>({lat:0,lng:0}),onReady:async id=>selected.push(id),onCoverageJobs:async jobs=>observed.push(jobs),onCoverageReady:async job=>refreshed.push(job)});
    await editor.start();
    assert.equal(observed.length,1);assert.deepEqual(selected,[]);assert.equal(closed,0);
    const items=elements.get('study-job-list').children;
    await items.find(item=>item.dataset.jobId==='coverage').children.at(-1).onclick();
    assert.deepEqual(refreshed,[coverage]);assert.deepEqual(selected,[]);assert.equal(closed,0,'coverage completion cannot dismiss an unrelated New Study form');
    await items.find(item=>item.dataset.jobId==='new').children.at(-1).onclick();
    assert.deepEqual(selected,['new-case']);assert.equal(closed,1,'new study Open retains its intended behavior');
  }finally{for(const [key,value]of Object.entries(originals)){if(value===undefined)delete global[key];else global[key]=value;}}
});
