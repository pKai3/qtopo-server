const {test}=require('node:test');
const assert=require('node:assert/strict');
const alignment=import('../tools/route-review/profile-alignment.mjs');
const core=import('../tools/route-review/core.mjs');
const profile=import('../tools/route-review/profile.mjs');
const point=(x,y=0)=>[x/111195.08,y/111195.08];
const sample=p=>100+p[0]*111195.08+p[1]*111195.08/2;

async function example({points=[point(0),point(40),point(100)],route=[point(0),point(0,30),point(40),point(100)],waypoints=[{id:'peak',name:'Peak',point:point(40),autoSummit:{recordingIndex:1,edited:false}}],indices=[0,2,3],gaps=[]}={}) {
  const {routeStats,recordingDistances}=await core,{recordedProfile}=await profile;
  const recording={points,gaps},section={start:0,end:points.length-1,waypoints};
  return {recorded:recordedProfile(recording,sample),calculated:routeStats(route,sample),recording,section,result:{points:route,waypointIndices:indices},sample,distances:recordingDistances(points)};
}

test('shared required stops have identical exact DEM heights on a common axis despite unequal path lengths',async()=>{
  const {alignProfiles}=await alignment,{profileAt}=await profile,args=await example(),original=structuredClone(args.recorded);
  const result=alignProfiles(args);
  assert.equal(result.aligned,true);assert.deepEqual(result.sharedNumbers,[1]);assert.deepEqual(result.unmatchedNumbers,[]);
  assert.equal(result.recorded.length,1);assert.equal(result.calculated.length,1);
  assert.ok(result.calculated.actualLength>result.recorded.actualLength);
  assert.deepEqual(result.anchors.map(a=>[a.label,a.position]),[['A',0],['1',0.5],['B',1]]);
  for(const anchor of result.anchors) {
    const a=profileAt(result.recorded.profile,anchor.position),b=profileAt(result.calculated.profile,anchor.position);
    assert.equal(a.elevation,b.elevation);assert.equal(a.anchor,true);assert.equal(b.anchor,true);
    assert.equal(a.travelDistance,anchor.recordedDistance);assert.equal(b.travelDistance,anchor.calculatedDistance);
  }
  assert.equal(result.guides[0].distance,0.5);assert.equal(result.guides[0].shared,true);
  assert.equal(result.guides[0].travelDistance,result.rawGuides[0].distance);
  assert.deepEqual(args.recorded,original,'display alignment never mutates sampled data');
});

test('raw-distance comparison still inserts exact interior anchors omitted by regular five-metre sampling',async()=>{
  const {alignProfiles}=await alignment,{profileAt}=await profile;
  const p=point(37),args=await example({points:[point(0),p,point(100)],route:[point(0),point(0,30),p,point(100)],waypoints:[{id:'p',name:'Interior',point:p}],indices:[0,2,3]});
  const result=alignProfiles(args),anchor=result.anchors[1];
  assert.ok(!args.calculated.profile.some(p=>p.distance===anchor.calculatedDistance),'original sampling skipped the exact stop');
  assert.equal(profileAt(result.rawCalculated.profile,anchor.calculatedDistance).elevation,137);
  assert.equal(profileAt(result.rawRecorded.profile,anchor.recordedDistance).elevation,137);
  assert.equal(result.rawCalculated.length,args.calculated.length);assert.equal(result.rawRecorded.length,args.recorded.length);
});

test('length-scaled alignment keeps a short first leg short while shared heights still match',async()=>{
  const {alignProfiles}=await alignment,{profileAt}=await profile;
  const points=[point(0),point(2),point(100)],args=await example({points,route:points,waypoints:[{id:'early',name:'Early stop',point:points[1]}],indices:[0,1,2]});
  const scaled=alignProfiles({...args,scaleByLength:true}),equal=alignProfiles(args);
  assert.ok(Math.abs(scaled.anchors[1].position-0.02)<1e-8);
  assert.equal(equal.anchors[1].position,0.5);
  for(const anchor of scaled.anchors)assert.equal(profileAt(scaled.recorded.profile,anchor.position).elevation,profileAt(scaled.calculated.profile,anchor.position).elevation);
  assert.equal(scaled.guides[0].distance,scaled.anchors[1].position);
  assert.equal(scaled.calculated.actualLength,args.calculated.length);
});

test('a manual stop off the original GPX is not falsely aligned or inserted into its profile',async()=>{
  const {alignProfiles}=await alignment;
  const off=point(40,2),args=await example({route:[point(0),off,point(100)],waypoints:[{id:'off',name:'Off the GPX',point:off,autoSummit:{recordingIndex:1,edited:true}}],indices:[0,1,2]});
  const result=alignProfiles(args);
  assert.deepEqual(result.sharedNumbers,[]);assert.deepEqual(result.unmatchedNumbers,[1]);
  assert.equal(result.guides[0].shared,false);assert.ok(result.guides[0].distance>0&&result.guides[0].distance<1);
  assert.deepEqual(result.anchors.map(a=>a.label),['A','B']);
  assert.ok(!result.rawRecorded.profile.some(p=>p.anchorNumber===1));
  assert.ok(result.rawCalculated.profile.some(p=>p.anchorNumber===1&&p.elevation===141));
  const near=await example({route:[point(0),point(40,0.02),point(100)],waypoints:[{id:'near',name:'Two centimetres away',point:point(40,0.02)}],indices:[0,1,2]});
  assert.deepEqual(alignProfiles(near).unmatchedNumbers,[1],'matching tolerance is one centimetre, not nearest-line snapping');
});

test('reordered stops match only a monotonic subsequence of actual recorded visits',async()=>{
  const {alignProfiles}=await alignment;
  const points=[0,20,40,60,80,100].map(x=>point(x)),stops=[points[3],points[1],points[4]];
  const args=await example({points,route:[points[0],...stops,points.at(-1)],waypoints:stops.map((p,i)=>({id:String(i),name:String(i),point:p})),indices:[0,1,2,3,4]});
  const result=alignProfiles(args);
  assert.deepEqual(result.sharedNumbers,[1,3]);assert.deepEqual(result.unmatchedNumbers,[2]);
  assert.deepEqual(result.anchors.map(a=>a.recordingIndex),[0,3,4,5]);
  assert.ok(result.recorded.profile.every((p,i,all)=>!i||p.distance>=all[i-1].distance));
  assert.ok(result.calculated.profile.every((p,i,all)=>!i||p.distance>=all[i-1].distance));
});

test('alignment retains every recording gap and never matches a waypoint interpolated inside one',async()=>{
  const {alignProfiles}=await alignment,{profileAt,profileSegments}=await profile;
  const points=[point(0),point(10),point(100),point(110)],inside=point(50);
  const args=await example({points,gaps:[{afterIndex:1}],route:[points[0],points[1],inside,points[2],points[3]],
    waypoints:[{id:'edge',name:'Gap edge',point:points[1]},{id:'inside',name:'Inside missing recording',point:inside},{id:'back',name:'Recording returns',point:points[2]}],indices:[0,1,2,3,4]});
  const result=alignProfiles(args);
  assert.deepEqual(result.sharedNumbers,[1,3]);assert.deepEqual(result.unmatchedNumbers,[2]);
  assert.equal(result.rawRecorded.profile.filter(p=>p.gap).length,args.recorded.profile.filter(p=>p.gap).length);
  assert.equal(result.recorded.profile.filter(p=>p.gap).length,args.recorded.profile.filter(p=>p.gap).length);
  assert.equal(profileSegments(result.recorded.profile).length,2);
  assert.equal(profileAt(result.recorded.profile,0.5),null);
  const edge=result.anchors.find(a=>a.number===1);
  assert.equal(profileAt(result.recorded.profile,edge.position).elevation,110);
  assert.equal(profileAt(result.recorded.profile,edge.position+0.0001),null,'anchor insertion cannot bridge the gap immediately after it');
});

test('standalone anchor insertion preserves null breaks after coincident finite samples',async()=>{
  const {profileWithAnchors}=await alignment,{profileAt}=await profile;
  const stats={length:100,profile:[{distance:0,elevation:100,coordinate:point(0)},{distance:10,elevation:null,gap:true},{distance:100,elevation:200,coordinate:point(100)}]};
  const filled=profileWithAnchors(stats,[{distance:10,coordinate:point(10),elevation:110,number:1}]);
  assert.equal(profileAt(filled.profile,10).elevation,110);
  assert.equal(profileAt(filled.profile,11),null);
  assert.equal(filled.profile.filter(p=>p.gap).length,1);assert.equal(filled.length,100);
  assert.equal(filled.actualLength,100);assert.equal(filled.profile[1].travelDistance,10);
});

test('a missing shared DEM height stays blank in both profiles instead of using a recorded height',async()=>{
  const {alignProfiles}=await alignment,{profileAt}=await profile,args=await example();
  args.sample=p=>Math.abs(p[0]-point(40)[0])<1e-12?null:sample(p);
  const result=alignProfiles(args),position=result.anchors[1].position;
  assert.deepEqual(result.sharedNumbers,[1]);
  assert.equal(profileAt(result.recorded.profile,position),null);
  assert.equal(profileAt(result.calculated.profile,position),null);
  assert.equal(result.rawRecorded.profile.find(p=>p.anchorNumber===1).elevation,null);
});

test('different section endpoints or zero-length paths cannot create a false aligned comparison',async()=>{
  const {alignProfiles}=await alignment;
  const args=await example(),moved={...args,result:{...args.result,points:[point(2),...args.result.points.slice(1)]}};
  assert.equal(alignProfiles(moved).aligned,false);
  const zero={...args,calculated:{length:0,profile:[{distance:0,elevation:100,coordinate:point(0)}]}};
  assert.equal(alignProfiles(zero).aligned,false);
});
