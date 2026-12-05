const {test}=require('node:test');
const assert=require('node:assert/strict');
const api=import('../tools/route-review/multi-route.mjs');
const p=(lon,lat=-28)=>[lon,lat];
const link=(routeId,refId)=>({mode:'link',routeId,refId});
const copy=(routeId,refId)=>({mode:'copy',routeId,refId});
const stop=(id,lon)=>({id,mode:'new',point:p(lon),name:id});
const {stringify}=JSON;

test('only explicitly linked endpoints and waypoints propagate; identical coordinates stay independent',async()=>{
  const {emptyRouteSet,addRoute,resolveRoute,moveRoutePoint,routesUsingPoint}=await api;
  let set=addRoute(emptyRouteSet(),{id:'r1',name:'First',start:p(151),end:p(152),stops:[stop('camp',151.5)]});
  set=addRoute(set,{id:'r2',name:'Second',start:link('r1','start'),end:copy('r1','end'),stops:[{...link('r1','camp'),id:'shared-camp'}]});
  set=addRoute(set,{id:'r3',name:'Third',start:p(151),end:p(152),stops:[stop('independent',151.5)]});
  const before=stringify(set);
  const shared=resolveRoute(set,'r1').stops[0];
  assert.deepEqual(routesUsingPoint(set,shared.pointId),['r1','r2']);
  assert.equal(resolveRoute(set,'r2').stops[0].name,'camp');
  const a=moveRoutePoint(set,'r2','shared-camp',p(151.61,-28.03));
  assert.deepEqual(a.affectedRouteIds,['r1','r2']);
  assert.deepEqual(resolveRoute(a.model,'r1').stops[0].point,p(151.61,-28.03));
  assert.deepEqual(resolveRoute(a.model,'r3').stops[0].point,p(151.5));
  const b=moveRoutePoint(a.model,'r1','end',p(152.1));
  assert.deepEqual(b.affectedRouteIds,['r1']);
  assert.deepEqual(resolveRoute(b.model,'r2').end.point,p(152));
  assert.equal(stringify(set),before);
  assert.equal(resolveRoute(a.model,'r1').revision,1);
  assert.equal(resolveRoute(a.model,'r3').revision,0);
});

test('break links leaves exact coordinates and cached results unchanged until the copied route is edited',async()=>{
  const {emptyRouteSet,addRoute,resolveRoute,breakRoutePointLink,moveRoutePoint}=await api;
  let set=addRoute(emptyRouteSet(),{id:'one',start:p(151),end:p(152)});
  set=addRoute(set,{id:'two',start:link('one','start'),end:p(153)});
  set.routes[1].result={score:12};
  const independent=breakRoutePointLink(set,'two','start');
  const one=resolveRoute(independent,'one'),two=resolveRoute(independent,'two');
  assert.notEqual(one.start.pointId,two.start.pointId);
  assert.deepEqual(one.start.point,two.start.point);
  assert.deepEqual(two.result,{score:12});
  assert.equal(two.revision,0);
  const moved=moveRoutePoint(independent,'two','start',p(151.1));
  assert.deepEqual(moved.affectedRouteIds,['two']);
  assert.deepEqual(resolveRoute(moved.model,'one').start.point,p(151));
  assert.equal(resolveRoute(moved.model,'two').result,undefined);
});

test('linked moves validate every referring route before committing',async()=>{
  const {emptyRouteSet,addRoute,moveRoutePoint}=await api;
  let set=addRoute(emptyRouteSet(),{id:'one',start:p(151),end:p(152)});
  set=addRoute(set,{id:'two',start:link('one','start'),end:p(153)});
  const before=stringify(set),shown=[];
  assert.throws(()=>moveRoutePoint(set,'one','start',p(151.1),{validate:r=>{shown.push(r.id);return r.id!=='two';}}),/Invalid linked route edit/);
  assert.throws(()=>moveRoutePoint(set,'one','start',p(153)),/must be distinct/);
  assert.deepEqual(shown,['one','two']);
  assert.equal(stringify(set),before);
});

test('reordering and removal stay local, preserve shared refs elsewhere, and prune only stale straight legs',async()=>{
  const {emptyRouteSet,addRoute,resolveRoute,insertRouteStop,removeRouteStop,reorderRouteStop}=await api;
  let set=addRoute(emptyRouteSet(),{id:'one',start:p(151),end:p(152),stops:[stop('west',151.2),stop('east',151.9)],
    straightLegs:[{from:'start',to:'waypoint:west'},{from:'waypoint:east',to:'end'}]});
  set=addRoute(set,{id:'two',start:copy('one','start'),end:copy('one','end'),stops:[{...link('one','west'),id:'linked-west'}]});
  set=insertRouteStop(set,'one',{mode:'new',point:p(151.6)},{id:'middle'});
  assert.deepEqual(resolveRoute(set,'one').stops.map(w=>w.id),['west','middle','east']);
  set=reorderRouteStop(set,'one','west',2);
  assert.deepEqual(resolveRoute(set,'one').straightLegs,[]);
  set=removeRouteStop(set,'one','west');
  assert.deepEqual(resolveRoute(set,'one').stops.map(w=>w.id),['middle','east']);
  assert.deepEqual(resolveRoute(set,'two').stops[0].point,p(151.2));
});

test('existing section geometry, stops, provenance, notes and drawn alternatives migrate independently',async()=>{
  const {migrateLegacyRouteSet,validateRouteSet,resolveRoute}=await api;
  const anchors={start:p(151),end:p(152)};
  const legacy={recordedNotes:'untouched',segments:[{id:'existing',name:'Original',notes:'Keep',endpoints:anchors,waypoints:[
    {id:'summit',name:'Summit',point:p(151.4),positionMode:'gpx',gpxAnchor:{afterIndex:2,fraction:.5}}
  ],straightLegs:[{from:'start',to:'waypoint:summit'}]}],routes:[
    {id:'alt',name:'Drawn',notes:'Alternate',points:[p(151),p(151.3,-28.04),p(152)],draft:false}
  ]};
  const before=stringify(legacy);
  const set=migrateLegacyRouteSet(legacy,{kind:'recording'},null);
  const got=resolveRoute(set,'existing');
  assert.deepEqual(got.start.point,anchors.start);
  assert.deepEqual(got.end.point,anchors.end);
  assert.deepEqual(got.stops[0].gpxAnchor,{afterIndex:2,fraction:.5});
  assert.deepEqual(got.straightLegs,legacy.segments[0].straightLegs);
  assert.equal(got.notes,'Keep');
  assert.deepEqual(resolveRoute(set,'alt').geometry,[legacy.routes[0].points]);
  assert.equal(stringify(legacy),before);
  assert.deepEqual(validateRouteSet(JSON.parse(stringify(set))),set);
});

test('import geometry retains segment gaps and optional elevation; bad point refs are rejected',async()=>{
  const {emptyRouteSet,addRoute,resolveRoute,validateRouteSet}=await api;
  const geometry=[[[151,-28,320],[151.2,-28.1,290]],[[151.5,-28.1],[151.6,-28.1]]];
  let set=addRoute(emptyRouteSet(),{id:'gpx',kind:'imported',geometry});
  assert.deepEqual(resolveRoute(set,'gpx').geometry,geometry);
  assert.throws(()=>addRoute(set,{kind:'imported',geometry:[[[151,-28]]]}),/track segment/);
  set=addRoute(set,{id:'computed',start:p(151),end:p(152)});
  set.routes[1].start.pointId='absent';
  assert.throws(()=>validateRouteSet(set),/reference/);
});
