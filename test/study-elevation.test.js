const {test}=require('node:test');
const assert=require('node:assert/strict');
const helper=import('../tools/route-review/study-elevation.mjs');
const all=['qld','nsw','canada-mrdem-30','mapterhorn'];

test('Automatic identifies the intended dataset using the whole area and configured regional sources',async()=>{
  const {studyElevationPlan:plan}=await helper;
  for(const [bounds,expected] of [
    [[-126.34,52.09,-126.17,52.23],'canada-mrdem-30'],
    [[-115.6,51.1,-115.5,51.2],'canada-mrdem-30'],
    [[152,-28,152.1,-27.9],'qld'],
    [[150,-34,150.1,-33.9],'nsw'],
    [[7,46,8,47],'mapterhorn'],
    [[-110.1,51,-109.9,52],'mapterhorn'],
    [[137.9,-28,138.1,-27.9],'mapterhorn'],
  ]) {
    const result=plan(bounds,'auto',all);assert.equal(result.id,expected);assert.match(result.message,/^Planned:/);
    assert.equal(result.available.some(dataset=>dataset.id===expected),true);
    assert.ok(result.available.every(dataset=>dataset.url.startsWith('https://')));
  }
  const qld=[152,-28,152.1,-27.9];
  assert.equal(plan(qld,'auto',['canada-mrdem-30','mapterhorn']).id,'mapterhorn','a disconnected regional fetcher is not promised');
  assert.equal(plan(qld,'mapterhorn',all).id,'mapterhorn','explicit selection remains global inside a regional area');
  assert.equal(plan(qld,'auto',[]).id,undefined);
});

test('Australian plans identify official datasets without promising an undiscovered survey',async()=>{
  const {studyElevationPlan:plan}=await helper;
  const qld=plan([152,-28,152.1,-27.9],'auto',all);
  assert.match(qld.message,/Survey and coverage selected during preparation/);assert.doesNotMatch(qld.message,/1 m|lidar/i);
  const border=plan([152,-28.4,152.1,-28.3],'auto',all);
  assert.equal(border.id,'qld');assert.match(border.message,/NSW 5 m DEM may be used/);
  assert.deepEqual(border.available.map(dataset=>dataset.id),['qld','nsw','mapterhorn']);
  assert.match(qld.available[0].url,/DEM_TimeSeries_AllUsers/);
  assert.match(plan([-126.34,52.09,-126.17,52.23],'auto',all).available[0].url,/18752265-bda3-498c-a4ba-9dfe68cb98da/);
});

test('missing or invalid bounds expose no dataset choices or source links',async()=>{
  const {studyElevationPlan:plan}=await helper;
  for(const bounds of [null,[],[1,1,1,2],[0,0,Infinity,2]])for(const choice of ['auto','mapterhorn','']){
    const result=plan(bounds,choice,all);
    assert.equal(result.id,undefined);assert.match(result.message,/Set route bounds first/);
    assert.deepEqual(result.choices,[]);assert.deepEqual(result.available,[]);assert.equal(result.hasBounds,false);
  }
});

test('available choices follow configured coverage and reject unavailable selections',async()=>{
  const {studyElevationPlan:plan}=await helper;
  assert.deepEqual(plan([152,-28,152.1,-27.9],'auto',['qld']).choices.map(option=>option.id),['auto']);
  const outside=plan([137,-28,152.1,-27.9],'auto',['qld']);
  assert.equal(outside.id,undefined);assert.deepEqual(outside.choices,[]);assert.match(outside.message,/No downloadable/);
  assert.equal(plan([152,-28,152.1,-27.9],'mapterhorn',['qld']).id,undefined);
});

test('resolution comparison is available before choosing within the defined region',async()=>{
  const {studyElevationPlan:plan}=await helper;
  for(const choice of ['', 'auto', 'mapterhorn']) {
    const {available}=plan([152,-28.4,152.1,-28.3],choice,all),byId=Object.fromEntries(available.map(dataset=>[dataset.id,dataset]));
    assert.equal(byId['canada-mrdem-30'],undefined);
    assert.equal(byId.qld.resolution,'1 m public surveys; availability checked during preparation');
    assert.equal(byId.nsw.resolution,'nominal 5 m');
    assert.match(byId.mapterhorn.resolution,/varies by location; 30 m global baseline, finer local data/);
    assert.doesNotMatch(byId.mapterhorn.resolution,/tile|11\.72|1 m/);
    assert.deepEqual(byId.mapterhorn.links,[{name:'Coverage',url:'https://mapterhorn.com/coverage/'},{name:'Source attribution',url:'https://mapterhorn.com/attribution/'}]);
  }
});

test('coverage preview lets users compare providers without changing the study dataset',async()=>{
  const {studyCoverageLayers,studyElevationPlan,coverageColor,coveragePaint}=await import('../tools/route-review/study-elevation.mjs');
  const bounds=[-123.15,49.69,-123.1,49.71];
  assert.deepEqual(studyCoverageLayers(bounds,'canada-mrdem-30').map(v=>v.id),['mapterhorn','canada-mrdem-30','canada-hrdem']);
  assert.equal(studyElevationPlan(bounds,'auto',['canada-mrdem-30','mapterhorn']).id,'canada-mrdem-30');
  assert.notEqual(coverageColor(.5),coverageColor(1));
  assert.ok(coveragePaint().includes(coverageColor(.5)));
});

test('coverage requests retry transient errors but not invalid windows',async()=>{
  const {fetchCoverageJSON}=await import('../tools/route-review/study-elevation.mjs');
  let calls=0,retries=0;
  const fetchImpl=async()=>++calls<3?new Response('{}',{status:502}):Response.json({sources:[]});
  assert.deepEqual(await fetchCoverageJSON('/coverage',{delays:[1,1],fetchImpl,onRetry:()=>retries++}),{sources:[]});
  assert.equal(calls,3);assert.equal(retries,2);
  await assert.rejects(fetchCoverageJSON('/coverage',{delays:[1,1],fetchImpl:async()=>{calls++;return Response.json({error:'Zoom in'},{status:400});}}),/Zoom in/);
  assert.equal(calls,4);
});

test('changing the coverage view cancels a retry that is waiting on Retry-After',async()=>{
  const {fetchCoverageJSON}=await import('../tools/route-review/study-elevation.mjs');
  const controller=new AbortController();
  let calls=0;
  const request=fetchCoverageJSON('/coverage',{signal:controller.signal,delays:[1],fetchImpl:async()=>{
    calls++;return new Response('{}',{status:429,headers:{'Retry-After':'60'}});
  },onRetry:()=>controller.abort()});
  await assert.rejects(request,{name:'AbortError'});
  assert.equal(calls,1);
});

test('NSW 5 m stays selectable while ELVIS is hidden even when provisioned',async()=>{
  const {studyElevationPlan:plan}=await helper;
  const border=[152,-28.4,152.1,-28.3],configured=[...all,'nsw-lidar'];
  assert.equal(plan(border,'nsw-5m',all).id,'nsw');
  assert.equal(plan(border,'nsw-lidar',all).id,undefined);
  assert.equal(plan(border,'nsw-lidar',configured).id,undefined);
  assert.ok(!plan(border,'auto',configured).choices.some(choice=>choice.id==='nsw-lidar'));
  assert.ok(!plan(border,'auto',configured).available.some(dataset=>dataset.id==='nsw-lidar'));
  assert.equal(plan(border,'auto',configured).id,'qld');
  assert.equal(plan([150,-34,150.1,-33.9],'auto',configured).id,'nsw');
  assert.equal(plan([7,45,8,46],'nsw-lidar',configured).id,undefined);
});

test('study requests preserve both explicit NSW DEM choices',()=>{
  const {validateRequest}=require('../scripts/route-study-jobs');
  const request={title:'NSW test',endpoints:{start:[150.2,-33.7],end:[150.21,-33.71]}};
  for(const demSource of ['nsw-5m','nsw-lidar'])assert.equal(validateRequest({...request,demSource}).demSource,demSource);
});
