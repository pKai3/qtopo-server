const {test}=require('node:test');
const assert=require('node:assert/strict');
const summits=import('../tools/route-review/summits.mjs');
const metres=111195.08;
const point=(x,y=0)=>[x/metres,y/metres];
const hill=([lon,lat])=>100+100*Math.exp(-((lon*metres)**2+(lat*metres)**2)/20000);
const recording={points:Array.from({length:61},(_,i)=>point(i*10-300)),gaps:[]};

test('automatic summit stops require a prominent DEM peak and use an original recorded point',async()=>{
  const {findRecordedSummits}=await summits;
  const peaks=findRecordedSummits(recording,hill);
  assert.equal(peaks.length,1);assert.equal(peaks[0].recordingIndex,30);
  assert.deepEqual(peaks[0].point,recording.points[30]);assert.ok(peaks[0].prominenceMetres>90);
  const noisy={...recording,points:recording.points.map((p,i)=>[...p,i%2?10000:-10000])};
  assert.deepEqual(findRecordedSummits(noisy,hill),peaks,'recorded height noise has no influence');
  assert.deepEqual(findRecordedSummits(recording,p=>100+(hill(p)-100)/10),[],'small undulations are not required stops');
});

test('a shoulder, missing terrain and a recording gap cannot invent a summit crossing',async()=>{
  const {findRecordedSummits}=await summits;
  assert.deepEqual(findRecordedSummits(recording,([lon,lat])=>hill([lon,0])+lat*metres),[],'high point on a traverse is not a mountain top');
  assert.deepEqual(findRecordedSummits(recording,p=>p[1]>0.0001?null:hill(p)),[],'radial terrain support must be complete');
  const gap={points:[...recording.points.slice(0,24),...recording.points.slice(37)],gaps:[{afterIndex:23}]};
  assert.deepEqual(findRecordedSummits(gap,hill),[],'does not interpolate a visit inside a gap');
  const oneSide={points:recording.points.slice(30),gaps:[]};
  assert.equal(findRecordedSummits(oneSide,hill)[0].recordingIndex,0,'an actual summit visit at a recording boundary can be recognised');
});

test('separate prominent peaks become ordered visits rather than only the highest mountain',async()=>{
  const {findRecordedSummits}=await summits;
  const route={points:Array.from({length:141},(_,i)=>point(i*10-700)),gaps:[]};
  const sample=([lon,lat])=>100+100*Math.exp(-((lon*metres+350)**2+(lat*metres)**2)/20000)+120*Math.exp(-((lon*metres-350)**2+(lat*metres)**2)/20000);
  const peaks=findRecordedSummits(route,sample);
  assert.deepEqual(peaks.map(p=>p.recordingIndex),[35,105]);
});

test('summit insertion preserves manual stops and order, and avoids duplicate or endpoint stops',async()=>{
  const {findRecordedSummits,applySummitWaypoints}=await summits;
  const peaks=findRecordedSummits(recording,hill);
  const manual={id:'manual',name:'Later stop',point:point(200)};
  const section={id:'s',start:0,end:60,waypoints:[manual]};
  const result=applySummitWaypoints(section,peaks,recording.points);
  assert.equal(section.waypoints.length,1,'does not mutate the input list');
  assert.deepEqual(result.waypoints[1],manual);
  assert.equal(result.waypoints[0].autoSummit.recordingIndex,30);
  assert.deepEqual(applySummitWaypoints(result,peaks,recording.points),result,'reapplying is idempotent');
  const near={...section,waypoints:[{...manual,point:point(10)}]};
  assert.deepEqual(applySummitWaypoints(near,peaks,recording.points),near,'manual summit stop is retained without duplication');
  assert.equal(applySummitWaypoints({...section,start:29,waypoints:[]},peaks,recording.points).waypoints.length,0,'endpoint already requires the summit vicinity');
  const reordered={...section,waypoints:[manual,{id:'early',name:'Earlier place, visited later',point:point(-200)}]};
  assert.deepEqual(applySummitWaypoints(reordered,peaks,recording.points).waypoints.filter(w=>!w.autoSummit),reordered.waypoints);
});

test('removed and edited summit choices survive recalculation and range edits',async()=>{
  const {findRecordedSummits,applySummitWaypoints}=await summits;
  const peaks=findRecordedSummits(recording,hill),section={id:'s',start:0,end:60,waypoints:[]};
  const added=applySummitWaypoints(section,peaks,recording.points);
  const removed={...section,ignoredSummits:[30]};
  assert.deepEqual(applySummitWaypoints(removed,peaks,recording.points),removed,'removal is not silently undone');
  assert.equal(applySummitWaypoints({...removed,ignoredSummits:[]},peaks,recording.points).waypoints.length,1,'explicit restore works');
  assert.equal(applySummitWaypoints({...added,start:40},peaks,recording.points).waypoints.length,0,'untouched stop outside edited range is removed');
  const edited=structuredClone(added);edited.waypoints[0].autoSummit.edited=true;edited.waypoints[0].point=point(100);
  assert.deepEqual(applySummitWaypoints({...edited,start:40},peaks,recording.points).waypoints,edited.waypoints,'a user edit stays required');
});

test('removing a manual summit stop also suppresses its automatic replacement',async()=>{
  const {findRecordedSummits,applySummitWaypoints,removeRequiredWaypoint}=await summits;
  const peaks=findRecordedSummits(recording,hill),section={id:'s',start:0,end:60,waypoints:[{id:'manual',name:'Mountain visit',point:point(10)}]};
  const removed=removeRequiredWaypoint(section,'manual',peaks,recording.points);
  assert.deepEqual(removed.ignoredSummits,[30]);
  assert.equal(applySummitWaypoints(removed,peaks,recording.points).waypoints.length,0);
  assert.equal(section.waypoints.length,1);
});

test('a prominent ridge crossing can be a required stop without being called a summit',async()=>{
  const {findRecordedSummits,applySummitWaypoints}=await summits;
  const ridge=([lon,lat])=>hill([lon,0])+lat*metres*0.12;
  assert.deepEqual(findRecordedSummits(recording,ridge),[]);
  const stops=findRecordedSummits(recording,ridge,{includeRidgeCrossings:true});
  assert.equal(stops.length,1);assert.equal(stops[0].kind,'ridge');
  assert.equal(stops[0].recordingIndex,30);
  const section=applySummitWaypoints({id:'s',start:0,end:60,waypoints:[]},stops,recording.points);
  assert.match(section.waypoints[0].name,/Ridge crossing/);
  assert.equal(section.waypoints[0].autoSummit.kind,'ridge');
  const {emptyReview,validateReview}=await import('../tools/route-review/core.mjs');
  const pack={datasetId:'ridge-pack',cases:[{id:'r',fullPointCount:61,suggestedSegments:[{id:'s',name:'Off-track',start:0,end:60}]}]};
  const review=emptyReview(pack);review.cases.r.segments[0].waypoints=section.waypoints;
  assert.deepEqual(validateReview(review,pack),review,'ridge classification survives saving');
});

test('minor bumps and unsupported flanks do not create automatic ridge stops',async()=>{
  const {findRecordedSummits}=await summits;
  const ridge=([lon,lat])=>100+(hill([lon,0])-100)*0.4+lat*metres*0.12;
  assert.deepEqual(findRecordedSummits(recording,ridge,{includeRidgeCrossings:true}),[]);
  assert.deepEqual(findRecordedSummits(recording,p=>p[1]>0.0001?null:hill([p[0],0])+p[1]*metres*0.12,{includeRidgeCrossings:true}),[]);
});

test('named mapped summits require an actual nearby recorded visit and supported heights',async()=>{
  const {findRecordedSummits}=await summits;
  const named={name:'Example Peak',point:point(0,5)};
  const found=findRecordedSummits(recording,hill,{mappedPeaks:[named]});
  assert.equal(found.length,1);assert.equal(found[0].name,'Example Peak');
  assert.deepEqual(found[0].point,recording.points[30]);
  const noVisit={points:[point(-200),point(200)],gaps:[]};
  assert.equal(findRecordedSummits(noVisit,()=>100,{mappedPeaks:[named]}).length,0,'interpolated line crossing is not a recorded visit');
  assert.equal(findRecordedSummits(recording,p=>p[1]===0?100:200,{mappedPeaks:[named]}).length,0,'height mismatch rejects nearby horizontal point');
});
