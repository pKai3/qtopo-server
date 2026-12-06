const {test}=require('node:test');
const assert=require('node:assert/strict');
const helpers=import('../tools/route-review/coverage.mjs');
const bounds=[150,-30,154,-26];
const c={id:'hike',assetRevision:'base-pack',bounds,files:{'water.geojson':{sha256:'water'}},water:{coverageBounds:bounds,featureCount:1}};
const recording={points:[[151,-28],[152,-28],[153,-28],[155,-28]],gaps:[]};
const s={id:'one',start:0,end:1,waypoints:[]};
const data={recording,sample:p=>p[0]<=154?100:null};

test('coverage planning includes every selected original point and all section anchors',async()=>{
  const {coveragePlan}=await helpers;
  assert.equal(coveragePlan(c,[s],data).needs,false);
  const expanded=coveragePlan(c,[{...s,end:3}],data);
  assert.equal(expanded.missingTerrain,true,'opening an already saved expanded range needs no edit');
  const sections=[s,{...s,id:'two',start:1,end:2,waypoints:[{point:[155,-27]}]}];
  const plan=coveragePlan(c,sections,data);
  assert.equal(plan.needs,true);
  assert.deepEqual(plan.request,{caseId:'hike',marginMetres:500,segments:[{start:0,end:1,waypoints:[]},{start:1,end:2,waypoints:[[155,-27]]}]});
  assert.equal(coveragePlan(c,[s],data,{outsideAttempt:true}).needs,true,'routing can discover a missing neighbouring cell');
  const sparse={recording:{points:[[151,-28],[155,-28],[153,-28]]},sample:data.sample};
  assert.equal(coveragePlan(c,[{...s,end:2}],sparse).missingTerrain,true,'interior GPX points are not reduced to endpoints');
  assert.equal(coveragePlan(c,[],data).needs,false);
});

test('custom endpoints request expanded coverage without changing the original case',async()=>{
  const {coveragePlan}=await helpers;
  const endpoint={...c,kind:'endpoints',userStudy:true,endpoints:{start:[151,-28],end:[152,-28]}};
  const section={id:'route',endpoints:{start:[151,-28],end:[160,-28]},waypoints:[{point:[159,-27]}]};
  const plan=coveragePlan(endpoint,[section],data);
  assert.equal(plan.needs,true);
  assert.deepEqual(plan.request.segments[0],{endpoints:section.endpoints,waypoints:[[159,-27]]});
  section.endpoints.end[0]=161;
  assert.equal(plan.request.segments[0].endpoints.end[0],160,'pending request geometry is immutable');
  assert.deepEqual(endpoint.endpoints.end,[152,-28]);
});

test('water coverage requires the entire DEM and proof for a genuinely empty query',async()=>{
  const {hasWaterCoverage,coveragePlan}=await helpers;
  assert.equal(hasWaterCoverage(c),true);
  assert.equal(hasWaterCoverage({...c,water:{...c.water,coverageBounds:[151,-30,154,-26]}}),false);
  assert.equal(hasWaterCoverage({...c,water:{...c.water,featureCount:0}}),false);
  const complete={...c,water:{...c.water,featureCount:0,completeQuery:true,queryLayers:[{complete:true,count:0,objectIds:[]}]}};
  assert.equal(hasWaterCoverage(complete),true);
  assert.equal(hasWaterCoverage({...complete,water:{...complete.water,queryLayers:[]}}),false);
  assert.equal(hasWaterCoverage({...complete,water:{...complete.water,queryLayers:[{complete:true,count:2,objectIds:[1,1]}]}}),false);
  assert.equal(coveragePlan({...c,water:null},[s],data).missingWater,true);
});

test('complete decoded-empty Canadian basemap tiles do not trigger repeated water downloads',async()=>{
  const {hasWaterCoverage}=await helpers,{planTiles}=require('../scripts/canada-water-tiles');
  const bounds=[-116.3,51.44,-116.29,51.45],sha='a'.repeat(64),plan=planTiles(bounds,1,sha,16);
  const proof={complete:true,plan,index:{bytes:100,sha256:sha},tiles:plan.tiles.map(t=>({id:t.id,complete:true,bytes:100,sha256:sha,featureCount:0}))};
  const study={...c,bounds,water:{coverageBounds:bounds,featureCount:0,completeQuery:true,tileCoverage:proof}};
  assert.equal(hasWaterCoverage(study),true);
  let index=1;for(let z=0;z<12;z++)index=Array(4).fill(index);
  const modern=planTiles(bounds,index,sha);
  const updated={...study,water:{...study.water,tileCoverage:{...proof,plan:modern,tiles:modern.tiles.map(t=>({id:t.id,complete:true,bytes:100,sha256:sha,featureCount:0}))}}};
  assert.equal(modern.requestedZoom,12);assert.equal(hasWaterCoverage(updated),true);
  assert.equal(hasWaterCoverage({...updated,water:{...updated.water,tileCoverage:{...updated.water.tileCoverage,plan:{...modern,requestedZoom:16}}}}),false);
  for(const change of [p=>p.tiles.pop(),p=>p.tiles[0].complete=false,p=>p.tiles[0].sha256='bad',p=>p.index.sha256='b'.repeat(64)]) {
    const broken=structuredClone(study);change(broken.water.tileCoverage);assert.equal(hasWaterCoverage(broken),false);
  }
});

test('global Mapterhorn without a water provider can route without pretending water is mapped',async()=>{
  const {coveragePlan,hasWaterCoverage}=await helpers;
  const bounds=[9,44,11,46],study={id:'global',kind:'endpoints',assetRevision:'global-v1',bounds,
    endpoints:{start:[10,45],end:[10.01,45.01]},source:{id:'mapterhorn'},files:{},
    waterCoverage:{state:'unavailable',reason:'no-provider',coverageBounds:bounds}};
  const sections=[{id:'route',waypoints:[]}],data={sample:()=>100};
  assert.equal(hasWaterCoverage(study),false);
  assert.equal(coveragePlan(study,sections,data).needs,false,'unavailable service must not cause an endless preparation loop');
  assert.equal(coveragePlan(study,sections,{sample:()=>null}).needs,true,'real missing elevation still needs preparation');
  assert.equal(coveragePlan(study,sections,data,{outsideAttempt:true}).needs,true);
  for(const change of [c=>delete c.waterCoverage,c=>c.waterCoverage.reason='failed',c=>c.source.id='regional',
    c=>c.waterCoverage.coverageBounds=[9,44,10,45],c=>{c.bounds=[152,-28.1,152.1,-28];c.waterCoverage.coverageBounds=c.bounds;},
    c=>{c.bounds=[-116,51,-115.9,51.1];c.waterCoverage.coverageBounds=c.bounds;},c=>c.files['water.geojson']={sha256:'water'}]) {
    const invalid=structuredClone(study);change(invalid);
    assert.equal(coveragePlan(invalid,sections,data).missingWater,true,'only explicit no-provider results outside supported regions can skip downloads');
  }
});

function clock() {
  let counter=0;const timers=new Map();
  return {setTimer:fn=>{const id=++counter;timers.set(id,fn);return id;},clearTimer:id=>timers.delete(id),
    get count(){return timers.size;},async flush(){const pending=[...timers.values()];timers.clear();for(const fn of pending)await fn();}};
}
const plan=(key='one',revision='old',needs=true)=>({caseId:'hike',key,revision,needs,request:{caseId:'hike',segments:[key],marginMetres:500}});
const job=(state='queued',extras={})=>({id:'job-1',caseId:'hike',mode:'coverage',state,requestFingerprint:'one',requestedFingerprint:'one',requestMatched:true,...extras});

test('geometry edits debounce once; weights/recalculations cannot repeat a failed request',async()=>{
  const {createCoverageCoordinator}=await helpers,t=clock();let requests=0,retries=0,p=plan();
  const coordinator=createCoverageCoordinator({...t,prepare:async()=>{requests++;return job('error',{message:'Provider has no data'});},retry:async()=>{retries++;return job();}});
  coordinator.update(p);coordinator.update(p);assert.equal(t.count,1);
  p=plan('two');coordinator.update(p);assert.equal(t.count,1,'new geometry replaces the pending request');
  await t.flush();assert.equal(requests,1);assert.equal(coordinator.status().state,'error');
  for(let i=0;i<8;i++)coordinator.update(p);
  await coordinator.observe([job('error')]);await t.flush();assert.equal(requests,1);
  coordinator.update(p,{retry:true});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(retries,1);
});

test('matching completion with true DEM holes stops without repeatedly re-fetching or reloading',async()=>{
  const {createCoverageCoordinator}=await helpers,t=clock();let requests=0,loads=0,p=plan(),coordinator;
  coordinator=createCoverageCoordinator({...t,prepare:async()=>{requests++;return job();},retry:async()=>job(),
    onReady:async()=>{loads++;p=plan('one','job-1',true);},onChange:()=>coordinator.update(p)});
  coordinator.update(p);await t.flush();
  await coordinator.observe([job('ready',{assetRevision:'job-1'})]);
  assert.equal(coordinator.status().state,'error');assert.match(coordinator.status().message,/still has missing/);
  for(let i=0;i<5;i++){coordinator.update(p);await coordinator.observe([job('ready',{assetRevision:'job-1'})]);await t.flush();}
  assert.equal(requests,1);assert.equal(loads,1);assert.equal(t.count,0);
});

test('an immediate already-covered answer refreshes once and a client/server discrepancy does not loop',async()=>{
  const {createCoverageCoordinator}=await helpers,t=clock();let requests=0,loads=0,p=plan(),coordinator;
  coordinator=createCoverageCoordinator({...t,prepare:async()=>{requests++;return job('ready',{id:null,assetRevision:'old'});},onReady:async()=>{loads++;},onChange:()=>coordinator.update(p)});
  coordinator.update(p);await t.flush();
  for(let i=0;i<3;i++){coordinator.update(p);await t.flush();}
  assert.equal(requests,1);assert.equal(loads,1);assert.equal(coordinator.status().state,'error');
});

test('a later selection waits for an older job, then submits its own missing region',async()=>{
  const {createCoverageCoordinator}=await helpers,t=clock();let requests=0,p=plan('two'),coordinator;
  coordinator=createCoverageCoordinator({...t,prepare:async()=>{requests++;return requests===1?job('running',{requestedFingerprint:'two',requestMatched:false}):job('queued',{id:'job-2',requestFingerprint:'two',requestedFingerprint:'two'});},
    onReady:async()=>{p=plan('two','job-1',true);},onChange:()=>coordinator.update(p)});
  coordinator.update(p);await t.flush();assert.equal(requests,1);
  await coordinator.observe([job('ready',{assetRevision:'job-1',requestedFingerprint:undefined,requestMatched:undefined})]);
  assert.equal(t.count,1);await t.flush();assert.equal(requests,2);
  assert.equal(coordinator.status().id,'job-2');
});

test('routing resumes only after current geometry is covered and ready jobs survive a browser reload',async()=>{
  const {createCoverageCoordinator}=await helpers,t=clock();let p=plan(),loads=0,coordinator;
  coordinator=createCoverageCoordinator({...t,prepare:async()=>job(),onReady:async()=>{loads++;p=plan('one','job-1',false);},onChange:()=>coordinator.update(p)});
  coordinator.update(p);await t.flush();assert.ok(coordinator.status());
  await coordinator.observe([job('ready',{assetRevision:'job-1',updatedAt:'2026-12-01'})]);
  assert.equal(coordinator.status(),null);assert.equal(coordinator.update(p),null);
  const reload=createCoverageCoordinator({...t,prepare:async()=>{throw Error('not needed');},onReady:async()=>{loads++;}});
  await reload.observe([job('ready',{assetRevision:'older',updatedAt:'2026-11-30'}),job('ready',{assetRevision:'job-1',updatedAt:'2026-12-01'})]);
  await reload.observe([job('ready',{assetRevision:'job-1',updatedAt:'2026-12-01'})]);
  assert.equal(loads,2,'one latest-revision refresh on reload');
});

test('abandoning a pending edit cancels its download and revision asset URLs cannot alias old data',async()=>{
  const {createCoverageCoordinator,caseAssetBase,caseDataKey}=await helpers,t=clock();let requests=0;
  const coordinator=createCoverageCoordinator({...t,prepare:async()=>{requests++;return job();}});
  coordinator.update(plan());coordinator.deactivate();await t.flush();assert.equal(requests,0);
  coordinator.update(plan());await t.flush();assert.equal(requests,1);
  assert.notEqual(caseDataKey(c),caseDataKey({...c,assetRevision:'new'}));
  assert.equal(caseAssetBase({...c,assetRevision:'new'}),'/data/hike/revisions/new');
});

test('a failed revision load pauses until explicit retry instead of polling the manifest forever',async()=>{
  const {createCoverageCoordinator}=await helpers,t=clock();let loads=0,p=plan(),coordinator;
  coordinator=createCoverageCoordinator({...t,prepare:async()=>job('ready',{assetRevision:'new'}),onReady:async()=>{loads++;if(loads===1)throw Error('Offline');p=plan('one','new',false);},onChange:()=>coordinator.update(p)});
  coordinator.update(p);await t.flush();
  assert.equal(coordinator.status().state,'error');assert.match(coordinator.status().message,/Offline/);
  for(let i=0;i<3;i++)await coordinator.observe([job('ready',{assetRevision:'new'})]);
  assert.equal(loads,1);
  coordinator.update(p,{retry:true});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(loads,2);assert.equal(coordinator.status(),null);
});

test('moved GPX anchors retain coverage for the original recording as well as their new positions',async()=>{
  const {coveragePlan}=await helpers;
  const moved={...s,endpoints:{start:[151.5,-28],end:[155,-28]}};
  const plan=coveragePlan(c,[moved],data);
  assert.equal(plan.missingTerrain,true);
  assert.deepEqual(plan.request.segments[0],{start:0,end:1,endpoints:moved.endpoints,waypoints:[]});
  moved.endpoints.end[0]=153;
  assert.equal(plan.request.segments[0].endpoints.end[0],155);
  const sparse={recording:{points:[[151,-28],[155,-28],[153,-28]]},sample:data.sample};
  assert.equal(coveragePlan(c,[{...moved,end:2}],sparse).missingTerrain,true,'moving anchors must not hide missing elevation on the GPX comparison');
});

test('a point outside the displayed area expands it even inside the retained DEM',async()=>{
  const {coveragePlan}=await helpers;
  const endpoint={...c,kind:'endpoints',requestedBounds:[150.9,-28.2,152.2,-27.8],endpoints:{start:[151,-28],end:[152,-28]}};
  const moved={id:'route',endpoints:{start:[151,-28],end:[153,-28]},waypoints:[]};
  const plan=coveragePlan(endpoint,[moved],data);
  assert.equal(plan.missingTerrain,false);assert.equal(plan.needs,true);
  assert.ok(plan.request.bounds[2]>153);
  assert.deepEqual(plan.request.bounds.slice(0,2),endpoint.requestedBounds.slice(0,2));
  assert.equal(coveragePlan({...endpoint,requestedBounds:plan.request.bounds},[moved],data).needs,false);
});
