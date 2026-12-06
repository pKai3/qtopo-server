'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');

test('account rows flag only their latest attempt, even when old failed attempts were retried later',async()=>{
  const {latestPreparationByStudy,studyPreparationFailure}=await import('../public/account-study-preparation.mjs');
  const jobs=[
    {id:'base-a',state:'ready',createdAt:'2026-12-01',updatedAt:'2026-12-01'},
    {id:'late-retry',caseId:'base-a',mode:'coverage',state:'error',createdAt:'2026-12-02',updatedAt:'2026-12-04'},
    {id:'successful-expansion',caseId:'base-a',mode:'coverage',state:'ready',createdAt:'2026-12-03'},
    {id:'too-big',caseId:'base-b',mode:'coverage',state:'error',createdAt:'2026-12-02',message:'Canadian basemap water validation failed: Canadian basemap area exceeds 16384 coverage cells; use a smaller terrain box'},
    {id:'private-c',state:'error',createdAt:'2026-12-05',message:'Terrain data unavailable.'},
  ];
  const latest=latestPreparationByStudy(jobs);
  assert.equal(latest.get('base-a').id,'successful-expansion');
  assert.equal(studyPreparationFailure(latest.get('base-a')),null);
  assert.deepEqual(studyPreparationFailure(latest.get('base-b')),{
    label:'Terrain expansion failed',message:'Terrain area is too large for basemap feature checks. Use a smaller terrain box.',jobId:'too-big',
  });
  assert.equal(studyPreparationFailure(latest.get('base-b'),{state:'released'}),null);
  assert.equal(studyPreparationFailure(latest.get('base-c')),null,'an unrelated failure cannot be presented');
  assert.equal(studyPreparationFailure(latest.get('private-c')).label,'Terrain preparation failed');
});

test('account state distinguishes display and source-refresh failures and watches active preparations',async()=>{
  const {currentPreparationActive,studyPreparationFailure}=await import('../public/account-study-preparation.mjs');
  const display={id:'demo',state:'ready',display:{contours:{state:'error'},hillshade:{state:'running'}}};
  assert.equal(studyPreparationFailure(display).label,'Map display preparation failed');
  assert.equal(currentPreparationActive(display),true);
  assert.equal(currentPreparationActive({state:'queued'}),true);
  assert.equal(currentPreparationActive({state:'ready'}),false);
  assert.equal(studyPreparationFailure({state:'error',refreshSources:true}).label,'Basemap refresh failed');
  assert.equal(studyPreparationFailure(undefined,{state:'error'}).label,'Terrain preparation failed');
  assert.equal(studyPreparationFailure({state:'running'},{state:'error'}),null,'an in-flight retry supersedes the failure');
});
