const {test}=require('node:test');
const assert=require('node:assert/strict');
const profile=import('../tools/route-review/profile.mjs');
const point=(metres,z)=>[metres/111195.08,0,z];

test('profile colours match map travel modes, survive waypoint rescaling and preserve gaps',async()=>{
  const {profileTravelParts,profileTravelColor}=await profile;
  const {ROUTE_COLORS,OVERRIDE_COLOR,routeProfileRanges}=await import('../tools/route-review/route-display.mjs');
  const points=[0,10,20,30,40].map(m=>point(m));
  const result={points,travelSegments:['trail','heatmap','bushbash','override'].map((mode,i)=>({mode,startPointIndex:i,endPointIndex:i+1}))};
  const ranges=routeProfileRanges(result),distances=[0,...ranges.map(s=>s.endDistance)];
  const stats={profile:points.map((coordinate,i)=>({coordinate,distance:i/4,travelDistance:distances[i],elevation:100+i})),travelSegments:ranges};
  const parts=profileTravelParts(stats,'purple');
  assert.deepEqual(parts.map(p=>p.color),[ROUTE_COLORS.trail,ROUTE_COLORS.heatmap,ROUTE_COLORS.bushbash,OVERRIDE_COLOR]);
  assert.deepEqual(parts.map(p=>p.points.map(p=>p.distance)),[[0,.25],[.25,.5],[.5,.75],[.75,1]]);
  assert.equal(profileTravelColor(stats,15, 'purple'),ROUTE_COLORS.heatmap);
  const gap={...stats,profile:stats.profile.map((p,i)=>i===2?{...p,elevation:null}:p)};
  assert.deepEqual(profileTravelParts(gap,'purple').map(p=>p.color),[ROUTE_COLORS.trail,OVERRIDE_COLOR]);
});

test('profile comparison uses one elevation scale and each path’s actual distance',async()=>{
  const {profileBounds,profileAt}=await profile;
  const a={length:100,profile:[{distance:0,elevation:100,coordinate:[0,0]},{distance:100,elevation:200,coordinate:[1,0]}]};
  const b={length:200,profile:[{distance:0,elevation:50,coordinate:[0,0]},{distance:200,elevation:250,coordinate:[1,0]}]};
  const bounds=profileBounds([{stats:a},{stats:b}]);
  assert.equal(bounds.length,200);assert.ok(bounds.min<=50&&bounds.max>=250);
  assert.equal(profileAt(a.profile,50).elevation,150);
  assert.equal(profileAt(b.profile,50).elevation,100);
  assert.equal(profileAt(a.profile,150),null,'shorter route is not stretched to match');
  assert.equal(profileBounds([{stats:b}]).length,200,'route-only case needs no GPX');
  assert.equal(profileBounds([]),null);
});

test('recorded range samples DEM consistently and starts at distance zero',async()=>{
  const {recordedProfile}=await profile;
  const recording={points:[point(0,9),point(10,9),point(20,9),point(30,9)],gaps:[]};
  const stats=recordedProfile(recording,p=>100+p[0]*111195.08,1,3);
  assert.equal(stats.source,'dem');assert.equal(stats.profile[0].distance,0);
  assert.equal(stats.profile[0].elevation,110);assert.equal(stats.profile.at(-1).elevation,130);
  assert.ok(Math.abs(stats.length-20)<0.001);assert.ok(Math.abs(stats.ascent-20)<0.001);
});

test('GPX gaps never become chart or hover connections',async()=>{
  const {recordedProfile,profileSegments,profileAt}=await profile;
  const recording={points:[point(0,100),point(10,110),point(1000,200),point(1010,210)],gaps:[{afterIndex:1}]};
  const stats=recordedProfile(recording,()=>500);
  assert.equal(stats.source,'dem');assert.equal(stats.ascent,null);assert.equal(stats.gaps,1);
  assert.equal(profileSegments(stats.profile).length,2);assert.ok(profileSegments(stats.profile).flat().every(p=>p.elevation===500));
  assert.equal(profileAt(stats.profile,500),null);
  assert.equal(profileAt(stats.profile,0).elevation,500);
});

test('missing DEM remains blank even when the GPX supplies sensor heights',async()=>{
  const {recordedProfile,profileSegments,profileAt}=await profile;
  const recording={points:[point(0,100),point(10,null),point(20,120)],gaps:[]};
  const stats=recordedProfile(recording,()=>null);
  assert.equal(stats.source,'dem');assert.equal(stats.coverage,0);assert.equal(stats.descent,null);
  assert.equal(profileSegments(stats.profile).length,0);assert.equal(profileAt(stats.profile,10),null);
});

test('live elevation profiles show out-of-order completed legs and dashed search prefixes without sampling unsolved joins',async()=>{
  const {routeAttemptProfile,profileAt,profileTravelParts}=await profile;
  const {routeStats}=await import('../tools/route-review/core.mjs');
  const {routeProfileRanges,ROUTE_COLORS}=await import('../tools/route-review/route-display.mjs');
  const anchors=[0,100,200,300,400].map(m=>point(m)),samples=[];
  const finished=(a,b,mode)=>({status:'ok',points:[anchors[a],anchors[b]],travelSegments:[{startPointIndex:0,endPointIndex:1,mode}]});
  const attempt={status:'running',completedLegs:[finished(0,1,'trail'),undefined,undefined,finished(3,4,'heatmap')],
    provisionalLegs:[undefined,{points:[anchors[1],point(140)]}]};
  const statsForLeg=leg=>({...routeStats(leg.points,p=>{samples.push(p[0]*111195.08);return 100+p[0]*111195.08;}),travelSegments:routeProfileRanges(leg)});
  const live=routeAttemptProfile(attempt,anchors,statsForLeg);
  assert.equal(live.stats.partial,true);assert.equal(live.stats.complete,false);assert.equal(live.stats.ascent,null);
  assert.ok(samples.every(m=>m<=140.001||m>=299.999),'unsearched joins do not query the DEM');
  assert.ok(profileAt(live.stats.profile,120));assert.equal(profileAt(live.stats.profile,160),null);
  assert.equal(profileAt(live.stats.profile,250),null);assert.ok(profileAt(live.stats.profile,350));
  const parts=profileTravelParts(live.stats,ROUTE_COLORS.bushbash);
  assert.deepEqual(parts.map(p=>[p.color,p.provisional]),[[ROUTE_COLORS.trail,false],[ROUTE_COLORS.bushbash,true],[ROUTE_COLORS.heatmap,false]]);
  assert.deepEqual(live.result.waypointIndices.map(i=>live.result.points[i]),anchors);
  assert.equal(attempt.completedLegs.filter(Boolean).length,2,'display construction never changes route results');
});

test('live profile alignment preserves unknown spans, shared GPX heights and missing terrain',async()=>{
  const {routeAttemptProfile,recordedProfile,profileAt,profileTravelParts}=await profile;
  const {routeStats}=await import('../tools/route-review/core.mjs');
  const {alignProfiles}=await import('../tools/route-review/profile-alignment.mjs');
  const anchors=[0,100,200,300].map(m=>point(m)),recording={points:anchors,gaps:[]};
  const sample=p=>p[0]*111195.08>225?null:100+p[0]*111195.08;
  const attempt={status:'running',completedLegs:[undefined,undefined,{status:'ok',points:anchors.slice(2)}],
    provisionalLegs:[{points:[anchors[0],point(40)]}]};
  const live=routeAttemptProfile(attempt,anchors,leg=>routeStats(leg.points,sample));
  const section={start:0,end:3,waypoints:anchors.slice(1,3).map((p,i)=>({point:p,name:`Stop ${i+1}`}))};
  for(const scaleByLength of [true,false]) {
    const comparison=alignProfiles({recorded:recordedProfile(recording,sample),calculated:live.stats,recording,section,result:live.result,sample,scaleByLength});
    assert.equal(comparison.aligned,true);
    assert.equal(profileAt(comparison.calculated.profile,1/3),null,'an unsolved waypoint cannot gain an invented profile sample');
    assert.equal(profileAt(comparison.calculated.profile,.5),null,'alignment cannot fill a missing leg');
    assert.equal(profileAt(comparison.calculated.profile,.95),null,'missing DEM stays blank');
    const shared=comparison.anchors.find(a=>a.number===2).position;
    assert.equal(profileAt(comparison.calculated.profile,shared).elevation,profileAt(comparison.recorded.profile,shared).elevation);
    assert.equal(profileTravelParts(comparison.calculated,'purple')[0].provisional,true);
  }
});

test('completed legs replace live prefixes and disabling, failure or a fresh attempt removes provisional profiles',async()=>{
  const {routeAttemptProfile,profileAt,profileTravelParts}=await profile;
  const {routeStats}=await import('../tools/route-review/core.mjs');
  const anchors=[0,100,200].map(m=>point(m)),finished={status:'ok',points:anchors.slice(0,2)};
  const stats=leg=>routeStats(leg.points,()=>100),preview={points:[anchors[0],point(40)]};
  const running={status:'running',completedLegs:[],provisionalLegs:[preview]};
  assert.equal(profileTravelParts(routeAttemptProfile(running,anchors,stats).stats,'purple')[0].provisional,true);
  for(const attempt of [null,{...running,provisionalLegs:[]},{...running,status:'error'},{status:'queued'}]) {
    const waiting=routeAttemptProfile(attempt,anchors,()=>assert.fail('Unsolved legs must not be sampled'));
    assert.deepEqual(waiting.result.points,anchors);
    assert.deepEqual(waiting.result.waypointIndices,[0,1,2]);
    assert.ok(Math.abs(waiting.stats.length-200)<.01);
    assert.deepEqual(profileTravelParts(waiting.stats,'purple'),[]);
    assert.equal(profileAt(waiting.stats.profile,75),null);
  }
  const completed={...running,completedLegs:[finished]},live=routeAttemptProfile(completed,anchors,stats);
  assert.ok(profileAt(live.stats.profile,75));assert.equal(profileAt(live.stats.profile,150),null);
  assert.equal(profileTravelParts(live.stats,'purple')[0].provisional,false,'completed geometry wins even if an older prefix is present');
  assert.equal(routeAttemptProfile({...completed,status:'ok'},anchors,stats),null,'final results use the normal exact full-route profile');
});

test('preparation progress reports verified chunks and keeps later processing indeterminate',async()=>{
  const {studyProgress}=await import('../tools/route-review/studies.mjs');
  const progress=studyProgress({phase:'download',completed:16,total:25,activeDownloads:8,downloadedBytes:45.9*1024**2,retries:3});
  assert.equal(progress.percent,64);assert.match(progress.label,/64%/);assert.match(progress.detail,/16\/25 chunks checked · 8 active/);
  assert.equal(studyProgress({phase:'preparation',message:'Preparing contours',completed:25,total:25}).percent,null);
  assert.equal(studyProgress({phase:'water',completed:2,total:5}).percent,40);
  const decoding=studyProgress({phase:'processing',message:'Decoding Mapterhorn elevation tiles',unit:'tiles',completed:6,total:12,processingWorkers:4});
  assert.equal(decoding.label,'Processing elevation data · 50%');assert.equal(decoding.percent,50);assert.match(decoding.detail,/6\/12 tiles processed · 4 processing workers/);
  const cached=studyProgress({phase:'water',unit:'tiles',completed:2,total:5,reusedBytes:3*1024**2});
  assert.match(cached.detail,/2\/5 tiles checked · 3.0 MiB from cache/);
  const failed=studyProgress({state:'error',phase:'download',message:'Invalid upstream elevations',completed:16,total:25,missingChunks:2});
  assert.equal(failed.percent,null);assert.equal(failed.label,'Invalid upstream elevations');
  assert.match(failed.detail,/16\/25 chunks checked · 2 without DEM coverage/);
});

test('terrain preparation labels are shared across providers without hiding errors, counters or local milestones',async()=>{
  const {studyProgress}=await import('../tools/route-review/studies.mjs');
  for(const message of ['Checking Canadian basemap features…','Checking water geometry…','Checking mapped glacier outlines…']){
    assert.deepEqual(studyProgress({phase:'water-processing',state:'running',message,completed:2,total:2}),
      {label:'Checking basemap features…',percent:null,detail:''});
  }
  for(const unit of ['tiles','layers']) {
    const progress=studyProgress({phase:'water',state:'running',unit,completed:2,total:5,activeDownloads:2,downloadWorkers:4,
      message:'Provider-specific download text'});
    assert.equal(progress.label,'Fetching basemap features · 40%');
    assert.equal(progress.detail,`2/5 ${unit} checked · 2/4 active`);
  }
  assert.equal(studyProgress({phase:'discovery',message:'Using Mapterhorn: no configured regional elevation source covers this area.'}).label,'Finding elevation data…');
  assert.equal(studyProgress({phase:'download',message:'Canadian 30 m terrain ready'}).label,'Downloading terrain');
  assert.equal(studyProgress({phase:'probe',message:'Checking selected elevation survey…'}).label,'Checking elevation data…');
  assert.equal(studyProgress({phase:'request',state:'running',message:'Reading GPX recording…'}).label,'Reading GPX recording…');
  assert.equal(studyProgress({phase:'loading',state:'running',message:'Opening study…'}).label,'Opening study…');
  assert.equal(studyProgress({phase:'water-processing',state:'error',message:'Incomplete Canadian basemap water proof'}).label,'Incomplete Canadian basemap water proof');
  assert.equal(studyProgress({state:'error',message:'Canadian basemap water validation failed: Canadian basemap area exceeds 16384 coverage cells; use a smaller terrain box'}).label,
    'Terrain area is too large for basemap feature checks. Use a smaller terrain box.');
  assert.equal(studyProgress({state:'error',message:'Canadian basemap water validation failed: Features unavailable'}).label,
    'Basemap feature validation failed: Features unavailable');
  assert.equal(studyProgress({phase:'unexpected',state:'running',message:'Arbitrary provider progress'}).label,'Preparing terrain…');
});

test('DEM overlay preserves each chunk footprint and download state',async()=>{
  const {downloadChunks,composeDraftStyle}=await import('../tools/route-review/study-map.mjs');
  const chunks=downloadChunks([{id:3,bounds:[152,-28,152.01,-27.99],state:'downloading'}]);
  assert.deepEqual(chunks.features[0].geometry.coordinates[0],[[152,-28],[152.01,-28],[152.01,-27.99],[152,-27.99],[152,-28]]);
  assert.equal(chunks.features[0].properties.state,'downloading');
  const style=composeDraftStyle();
  assert.ok(style.layers.findIndex(l=>l.id==='study-download-fill')<style.layers.findIndex(l=>l.id==='study-draft-line'));
});
