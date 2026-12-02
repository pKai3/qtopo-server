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

test('preparation progress reports verified chunks and keeps later processing indeterminate',async()=>{
  const {studyProgress}=await import('../tools/route-review/studies.mjs');
  const progress=studyProgress({phase:'download',completed:16,total:25,activeDownloads:8,downloadedBytes:45.9*1024**2,retries:3});
  assert.equal(progress.percent,64);assert.match(progress.label,/64%/);assert.match(progress.detail,/16\/25 chunks checked · 8 active/);
  assert.equal(studyProgress({phase:'preparation',message:'Preparing contours',completed:25,total:25}).percent,null);
  assert.equal(studyProgress({phase:'water',completed:2,total:5}).percent,40);
  const failed=studyProgress({state:'error',phase:'download',message:'Invalid upstream elevations',completed:16,total:25,missingChunks:2});
  assert.equal(failed.percent,null);assert.equal(failed.label,'Invalid upstream elevations');
  assert.match(failed.detail,/16\/25 chunks checked · 2 without DEM coverage/);
});

test('DEM overlay preserves each chunk footprint and download state',async()=>{
  const {downloadChunks,composeDraftStyle}=await import('../tools/route-review/study-map.mjs');
  const chunks=downloadChunks([{id:3,bounds:[152,-28,152.01,-27.99],state:'downloading'}]);
  assert.deepEqual(chunks.features[0].geometry.coordinates[0],[[152,-28],[152.01,-28],[152.01,-27.99],[152,-27.99],[152,-28]]);
  assert.equal(chunks.features[0].properties.state,'downloading');
  const style=composeDraftStyle();
  assert.ok(style.layers.findIndex(l=>l.id==='study-download-fill')<style.layers.findIndex(l=>l.id==='study-draft-line'));
});
