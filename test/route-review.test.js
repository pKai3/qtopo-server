const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createReviewServer } = require('../scripts/route-review-server');
const core = import('../tools/route-review/core.mjs');
const lonLat = (x, y) => [x / 6378137 * 180 / Math.PI, Math.atan(Math.sinh(y / 6378137)) * 180 / Math.PI];
const grid = { width: 3, height: 3, transform: [0, 10, 0, 30, 0, -10], crs: 'EPSG:3857', encoding: 'float32-le', nodata: -9999 };
function buffer(values) { const data = new ArrayBuffer(values.length * 4); const view = new DataView(data); values.forEach((value,i) => view.setFloat32(i*4,value,true)); return data; }
const manifest = { datasetId: 'test-pack', cases: [{id:'case',bounds:[150,-30,154,-26]}] };

test('terrain sampling uses pixel centres, correct north/south orientation, and bilinear heights', async () => {
  const { elevationSampler } = await core;
  const sample = elevationSampler(grid, buffer([10,20,30,40,50,60,70,80,90]));
  assert.ok(Math.abs(sample(lonLat(5,25))-10)<1e-8);
  assert.ok(Math.abs(sample(lonLat(15,15))-50)<1e-8);
  assert.ok(Math.abs(sample(lonLat(10,20))-30)<1e-8);
  assert.equal(sample(lonLat(0,30)),10,'outer half-pixel samples its edge cell');
  assert.equal(sample(lonLat(-1,20)),null);
  assert.equal(sample(lonLat(31,20)),null);
  assert.equal(sample(lonLat(10,-1)),null);
  assert.equal(sample([0,NaN]),null);
  assert.throws(()=>elevationSampler(grid,buffer([1])),/Invalid elevation grid/);
});

test('nodata is never interpolated away or reported as ascent across a gap', async () => {
  const { elevationSampler, routeStats } = await core;
  const sample=elevationSampler(grid,buffer([10,20,30,40,-9999,60,70,80,90]));
  assert.equal(sample(lonLat(10,20)),null);
  assert.ok(Math.abs(sample(lonLat(5,25))-10)<1e-8,'zero-weight nodata neighbour is harmless');
  const result=routeStats([lonLat(5,15),lonLat(25,15)],sample,2);
  assert.equal(result.complete,false);assert.equal(result.ascent,null);assert.equal(result.descent,null);
});

test('ground distances and sampled ascent are independent of GPX recording density', async () => {
  const { distance,routeStats }=await core;
  const a=[152,-28],b=[152.001,-28];
  const length=distance(a,b);assert.ok(length>98&&length<99,'uses ground metres rather than Web Mercator metres');
  const sample=([lon])=>100+(lon-a[0])*100000;
  const sparse=routeStats([a,b],sample);
  const dense=routeStats(Array.from({length:1001},(_,i)=>[a[0]+(b[0]-a[0])*i/1000,a[1]]),sample);
  assert.ok(Math.abs(sparse.ascent-100)<1e-6);
  assert.ok(Math.abs(sparse.ascent-dense.ascent)<1e-6);
  assert.ok(Math.abs(sparse.length-dense.length)<0.001);
  const reversed=routeStats([b,a],sample);assert.equal(reversed.ascent,0);assert.ok(Math.abs(reversed.descent-100)<1e-6);
  assert.throws(()=>routeStats([a,b],sample,0),/spacing/);
});

test('review round trip preserves explanations and rejects other datasets and invalid geometry', async () => {
  const {emptyReview,validateReview}=await core;
  const review=emptyReview(manifest);
  review.cases.case.recordedNotes='Avoid the gully; use the spur.';
  review.cases.case.routes.push({id:'r',name:'Higher spur',notes:'Less sidehilling.',draft:false,points:[[152,-28],[152.001,-28.001]]});
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),manifest),review);
  assert.throws(()=>validateReview(review,{...manifest,datasetId:'other'}),/different terrain/);
  const invalid=structuredClone(review);invalid.cases.case.routes[0].points[1][0]=160;
  assert.throws(()=>validateReview(invalid,manifest),/outside/);
  invalid.cases.case.routes[0].points=[[152,-28]];
  assert.throws(()=>validateReview(invalid,manifest),/Invalid alternative/);
  invalid.cases.case.routes[0].draft=true;
  assert.equal(validateReview(invalid,manifest).cases.case.routes[0].points.length,1,'unfinished drawing can be restored');
});

test('import merges conflicting edits without replacing existing notes or routes',async()=>{
  const {emptyReview,mergeReviews}=await core;
  const original=emptyReview(manifest);original.cases.case.recordedNotes='Spur';
  original.cases.case.routes=[{id:'r',name:'Option',notes:'Original',draft:true,points:[]}];
  const incoming=structuredClone(original);incoming.cases.case.recordedNotes='Avoid gully';incoming.cases.case.routes[0].notes='Edited elsewhere';
  const merged=mergeReviews(original,incoming,manifest,()=> 'new-id');
  assert.equal(merged.cases.case.routes.length,2);assert.equal(merged.cases.case.routes[0].notes,'Original');
  assert.equal(merged.cases.case.routes[1].id,'new-id');assert.match(merged.cases.case.recordedNotes,/Spur.*\n.*Imported notes.*\n.*Avoid gully/s);
  assert.deepEqual(mergeReviews(original,original,manifest,()=>assert.fail()),original);
  assert.deepEqual(mergeReviews(merged,incoming,manifest,()=>assert.fail()),merged,'repeat import should not duplicate notes or alternatives');
});

test('GPX export escapes explanations, preserves direction and refuses missing elevations',async()=>{
  const {routeGpx}=await core;
  const route={name:'A&B <spur>',notes:'"North" > South',points:[[152,-28],[152.1,-28.1]]};
  const xml=routeGpx(route,()=>123.456);
  assert.match(xml,/<name>A&amp;B &lt;spur&gt;<\/name>/);assert.match(xml,/<ele>123.46<\/ele>/);
  assert.ok(xml.indexOf('lat="-28.0000000"')<xml.indexOf('lat="-28.1000000"'));
  assert.throws(()=>routeGpx(route,()=>null),/leaves/);
});

test('export marks every automatic anchor-exit point and still requires elevation through the exception',async()=>{
  const {routeGpx}=await core;
  const route={name:'Anchor exit',notes:'',points:[[152,-28],[152.001,-28],[152.002,-28],[152.003,-28]]};
  const anchorEscapes=[{ranges:[{startPointIndex:0,endPointIndex:1}]}];
  const xml=routeGpx(route,()=>100,'Calculated route',{anchorEscapes});
  assert.match(xml,/Automatic anchor exits cross an excluded area/);
  assert.match(xml,/points 1–2/);
  assert.equal((xml.match(/<cmt>Anchor exit:/g)||[]).length,2);
  assert.throws(()=>routeGpx(route,()=>null,'',{anchorEscapes}),/elevation/);
  for(const range of [{startPointIndex:-1,endPointIndex:1},{startPointIndex:0,endPointIndex:4},{startPointIndex:1,endPointIndex:1}])assert.throws(()=>routeGpx(route,()=>100,'',{anchorEscapes:[{ranges:[range]}]}),/Invalid exported anchor exits/);
});

test('multiple selected ranges preserve original points and keep gaps out of exported tracks',async()=>{
  const {emptyReview,validateReview,recordingDistances,indexAtDistance,recordingParts,selectedGpx}=await core;
  const recording={points:[[152,-28,100],[152.001,-28,110],[152.002,-28,120],[152.01,-28,80],[152.011,-28,70]],gaps:[{afterIndex:2,distanceMetres:785}]};
  const pack={...manifest,cases:[{...manifest.cases[0],fullPointCount:5,suggestedSegments:[{id:'a',name:'Ascent',start:0,end:2}]}]};
  const review=emptyReview(pack);review.cases.case.segments.push({id:'b',name:'Descent',notes:'Stay on spur',start:2,end:4,waypoints:[]});
  assert.deepEqual(validateReview(review,pack),review);
  const ds=recordingDistances(recording.points);assert.equal(indexAtDistance(ds,ds[3]+1),3);
  assert.deepEqual(recordingParts(recording.points,recording.gaps),[recording.points.slice(0,3).map(p=>p.slice(0,2)),recording.points.slice(3).map(p=>p.slice(0,2))]);
  const gpx=selectedGpx(review.cases.case,recording);
  assert.equal((gpx.match(/<trk>/g)||[]).length,2);
  assert.equal((gpx.match(/<trkseg>/g)||[]).length,3,'gap creates separate segments rather than a fabricated connector');
  assert.match(gpx,/<ele>120<\/ele>/);assert.match(gpx,/Stay on spur/);
  review.cases.case.segments[0].end=5;
  assert.throws(()=>validateReview(review,pack),/section range/);
});

test('known earlier packs migrate notes and drawings while keeping the old review immutable',async()=>{
  const {emptyReview,validateReview}=await core;
  const old=emptyReview(manifest);old.version=1;delete old.cases.case.segments;old.cases.case.recordedNotes='Keep this';
  const pack={datasetId:'expanded',compatibleDatasetIds:['test-pack'],cases:[{...manifest.cases[0],fullPointCount:10,suggestedSegments:[{id:'s',name:'Suggested',start:1,end:8}]}]};
  const migrated=validateReview(old,pack);
  assert.equal(migrated.datasetId,'expanded');assert.equal(migrated.cases.case.recordedNotes,'Keep this');
  assert.equal(migrated.cases.case.segments.length,1);assert.equal(old.datasetId,'test-pack');assert.equal(old.cases.case.segments,undefined);
  assert.throws(()=>validateReview({...old,datasetId:'unrelated'},pack),/different terrain/);
});

test('expanded suggestions replace untouched old defaults without replacing user edits or removals',async()=>{
  const {emptyReview,validateReview}=await core;
  const oldPack={datasetId:'old',cases:[{id:'case',bounds:[150,-30,154,-26],fullPointCount:100,suggestedSegments:[{id:'tiny',name:'Small suggestion',start:20,end:30}]}]};
  const fresh={...oldPack,datasetId:'new',compatibleDatasetIds:['old'],previousSuggestions:{old:{case:oldPack.cases[0].suggestedSegments}},cases:[{...oldPack.cases[0],suggestedSegments:[{id:'upper',name:'Upper ridge',start:10,end:40},{id:'lower',name:'Lower ridge',start:60,end:90}]}]};
  const review=emptyReview(oldPack);
  assert.deepEqual(validateReview(review,fresh).cases.case.segments.map(s=>s.id),['upper','lower']);
  assert.equal(review.cases.case.segments[0].id,'tiny','source remains intact');
  for(const changes of [{start:21},{name:'My section'},{notes:'Explanation'},{waypoints:[{id:'w',name:'Stop',point:[152,-28]}]},{ignoredSummits:[24]}]) {
    const edited=structuredClone(review);Object.assign(edited.cases.case.segments[0],changes);
    assert.deepEqual(validateReview(edited,fresh).cases.case.segments,edited.cases.case.segments);
  }
  const removed=structuredClone(review);removed.cases.case.segments=[];
  assert.deepEqual(validateReview(removed,fresh).cases.case.segments,[]);
  const second={id:'second',name:'Second',start:50,end:70};
  const partialPack={...oldPack,cases:[{...oldPack.cases[0],suggestedSegments:[...oldPack.cases[0].suggestedSegments,second]}]};
  const partial=emptyReview(partialPack);partial.cases.case.segments.shift();
  const next={...fresh,previousSuggestions:{old:{case:partialPack.cases[0].suggestedSegments}}};
  assert.deepEqual(validateReview(partial,next).cases.case.segments,partial.cases.case.segments,'a partially removed default set is not restored');
});

test('summit source and removal choices round trip, remain distinct on import and reject invalid metadata',async()=>{
  const {emptyReview,validateReview,mergeReviews}=await core;
  const pack={...manifest,cases:[{...manifest.cases[0],fullPointCount:100,suggestedSegments:[{id:'s',name:'Ridge',start:0,end:99}]}]};
  const review=emptyReview(pack),s=review.cases.case.segments[0];
  s.waypoints=[{id:'auto-summit-30',name:'Summit',point:[152,-28],autoSummit:{recordingIndex:30,edited:true}}];s.ignoredSummits=[60];
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),pack),review);
  const other=structuredClone(review);other.cases.case.segments[0].ignoredSummits=[];
  assert.equal(mergeReviews(review,other,pack,()=> 'other').cases.case.segments.length,2);
  const invalid=structuredClone(review);invalid.cases.case.segments[0].waypoints[0].autoSummit.recordingIndex=100;
  assert.throws(()=>validateReview(invalid,pack),/summit/);
  invalid.cases.case.segments[0].waypoints=[];invalid.cases.case.segments[0].ignoredSummits=[-1];
  assert.throws(()=>validateReview(invalid,pack),/summit/);
});

test('required waypoints round trip in order, migrate, export and preserve conflicting edits',async()=>{
  const {emptyReview,validateReview,mergeReviews,selectedGpx}=await core;
  const pack={...manifest,cases:[{...manifest.cases[0],fullPointCount:3,suggestedSegments:[{id:'s',name:'Mountain',start:0,end:2}]}]};
  const review=emptyReview(pack),section=review.cases.case.segments[0];
  section.waypoints=[{id:'summit',name:'Summit & saddle',point:[152,-28]},{id:'saddle',name:'Saddle',point:[152.01,-28.01]}];
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),pack),review);
  const legacy=structuredClone(review);delete legacy.cases.case.segments[0].waypoints;
  assert.deepEqual(validateReview(legacy,pack).cases.case.segments[0].waypoints,[]);
  const changed=structuredClone(review);changed.cases.case.segments[0].waypoints.reverse();
  const merged=mergeReviews(review,changed,pack,()=> 'imported');
  assert.equal(merged.cases.case.segments.length,2);
  assert.equal(merged.cases.case.segments[1].waypoints[0].id,'saddle');
  assert.deepEqual(mergeReviews(merged,changed,pack,()=>assert.fail()),merged);
  const outside=structuredClone(review);outside.cases.case.segments[0].waypoints[0].point=[145,-28];
  assert.equal(validateReview(outside,pack).cases.case.segments[0].waypoints[0].point[0],145,'preserve intended stops outside this crop; router reports unavailable coverage');
  outside.cases.case.segments[0].waypoints[0].point=[Infinity,0];
  assert.throws(()=>validateReview(outside,pack),/waypoint/);
  const xml=selectedGpx(review.cases.case,{points:[[152,-28,100],[152.01,-28,200],[152.02,-28,100]],gaps:[]});
  assert.equal((xml.match(/<wpt /g)||[]).length,2);assert.equal((xml.match(/<trkpt /g)||[]).length,3);
  assert.match(xml,/<name>Summit &amp; saddle<\/name>/);
});

test('routing queue cancels stale geometry, preserves its input buffer and reuses completed results',async t=>{
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs');
  const workers=[];
  const queue=createAttemptQueue({delay:0,onUpdate(){},makeWorker(){
    const worker={messages:[],terminated:false,postMessage(message){this.messages.push(message);},terminate(){this.terminated=true;}};
    workers.push(worker);return worker;
  }});
  t.after(()=>queue.reset());
  const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
  const plan={caseId:'case',grid,buffer:buffer([1,2,3]),sections:[{id:'s',start:[152,-28],end:[152.01,-28],waypoints:[]}]};
  queue.update(plan);await tick();
  const first=workers[0];assert.notEqual(first.messages[0].buffer,plan.buffer);assert.equal(plan.buffer.byteLength,12);
  first.onmessage({data:{type:'ready'}});const old=first.messages[1];
  const newer=structuredClone(plan);newer.sections[0].waypoints=[[152.005,-28.001]];
  queue.update(newer);assert.equal(first.terminated,true);await tick();
  first.onmessage({data:{type:'result',requestId:old.requestId,status:'ok',points:[old.start,old.end]}});
  assert.equal(queue.result('s').status,'queued','obsolete worker result cannot overwrite new selection');
  const second=workers[1];second.onmessage({data:{type:'ready'}});const requested=second.messages[1];
  assert.deepEqual(requested.waypoints,newer.sections[0].waypoints);
  second.onmessage({data:{type:'result',requestId:requested.requestId,status:'ok',points:[requested.start,...requested.waypoints,requested.end]}});
  assert.equal(queue.result('s').status,'ok');assert.equal(second.terminated,true);
  queue.update({...newer,sections:[{...newer.sections[0],name:'New note/name'}]});await tick();assert.equal(workers.length,2);
  queue.reset();queue.update(newer);await tick();assert.equal(workers.length,2,'completed geometry cache survives case changes');
  queue.update(newer,true);await tick();assert.equal(workers.length,3,'explicit retry bypasses cache');
});

test('geometry undo keeps subsequent waypoint names and explanations without mutating its checkpoint',async()=>{
  const {restoreGeometryKeepingNotes}=await core;
  const before={recordedNotes:'Before',routes:[],segments:[{id:'s',name:'Old',notes:'Before',start:0,end:2,waypoints:[{id:'w',name:'Stop 1',point:[152,-28]}]}]};
  const current=structuredClone(before);current.recordedNotes='Later explanation';
  current.segments[0].name='Mountain';current.segments[0].notes='Visit summit';
  current.segments[0].waypoints[0]={id:'w',name:'Summit',point:[152.1,-28.1]};
  const restored=restoreGeometryKeepingNotes(before,current);
  assert.equal(restored.recordedNotes,'Later explanation');assert.equal(restored.segments[0].notes,'Visit summit');
  assert.equal(restored.segments[0].waypoints[0].name,'Summit');assert.deepEqual(restored.segments[0].waypoints[0].point,[152,-28]);
  assert.equal(before.segments[0].waypoints[0].name,'Stop 1');
  const autoBefore=structuredClone(before);autoBefore.segments[0].waypoints[0].autoSummit={recordingIndex:1,edited:false};
  const autoNow=structuredClone(autoBefore);autoNow.segments[0].waypoints[0].name='My summit';autoNow.segments[0].waypoints[0].autoSummit.edited=true;
  assert.equal(restoreGeometryKeepingNotes(autoBefore,autoNow).segments[0].waypoints[0].autoSummit.edited,true,'preserved renamed summit remains an explicit choice');
  autoNow.segments[0].waypoints[0].name=autoBefore.segments[0].waypoints[0].name;
  assert.equal(restoreGeometryKeepingNotes(autoBefore,autoNow).segments[0].waypoints[0].autoSummit.edited,false,'undo of a move may still restore untouched status');
});

test('routing settings are validated, migrated and retained in review exports and imports',async()=>{
  const {emptyReview,validateReview,mergeReviews}=await core;
  const review=emptyReview(manifest);review.routing.weights.spur=18;review.routing.smoothing=false;review.routing.maxSlopeDegrees=38;
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),manifest),review);
  const older=structuredClone(review);delete older.routing;
  assert.equal(validateReview(older,manifest).routing.smoothing,true);
  assert.equal(validateReview(older,manifest).routing.maxSlopeDegrees,45);
  const oldSettings=structuredClone(review);delete oldSettings.routing.maxSlopeDegrees;
  const migrated=validateReview(oldSettings,manifest);
  assert.equal(migrated.routing.maxSlopeDegrees,45);assert.equal(migrated.routing.weights.spur,18);
  const imported=emptyReview(manifest);imported.routing.weights.ascent=24;imported.routing.maxSlopeDegrees=40;
  assert.equal(mergeReviews(review,imported,manifest,()=>assert.fail()).routing.weights.ascent,24);
  assert.equal(mergeReviews(review,imported,manifest,()=>assert.fail()).routing.maxSlopeDegrees,40);
  assert.equal(mergeReviews(review,older,manifest,()=>assert.fail()).routing.maxSlopeDegrees,38);
  assert.equal(mergeReviews(review,older,manifest,()=>assert.fail()).routing.weights.spur,18,'legacy imports do not reset current preferences');
  const invalid=structuredClone(review);invalid.routing.weights.distance=0;
  assert.throws(()=>validateReview(invalid,manifest),/Distance weight/);
  invalid.routing.weights.distance=1;invalid.routing.weights.spur=Infinity;
  assert.throws(()=>validateReview(invalid,manifest),/Spur preference/);
  invalid.routing.weights.spur=8;invalid.routing.maxSlopeDegrees=90;
  assert.throws(()=>validateReview(invalid,manifest),/Maximum ground slope/);
});

test('routing settings participate in worker initialization and cached-result identity',async t=>{
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs');const workers=[];
  const queue=createAttemptQueue({delay:0,onUpdate(){},makeWorker(){const w={messages:[],postMessage(m){this.messages.push(m);},terminate(){}};workers.push(w);return w;}});t.after(()=>queue.reset());
  const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
  const plan={caseId:'case',grid,buffer:buffer([1]),settings:{weights:{spur:8},smoothing:true,maxSlopeDegrees:45},sections:[{id:'s',start:[152,-28],end:[152.1,-28],waypoints:[]}]};
  queue.update(plan);await tick();workers[0].onmessage({data:{type:'ready'}});
  const old=workers[0].messages[1];assert.deepEqual(workers[0].messages[0].settings,plan.settings);
  const changed={...plan,settings:{weights:{spur:18},smoothing:false}};queue.update(changed);await tick();
  workers[0].onmessage({data:{type:'result',requestId:old.requestId,status:'ok',points:[old.start,old.end]}});
  assert.equal(queue.result('s').status,'queued');
  assert.deepEqual(workers[1].messages[0].settings,changed.settings);
  workers[1].onmessage({data:{type:'ready'}});const now=workers[1].messages[1];assert.notEqual(now.requestId,old.requestId);
  workers[1].onmessage({data:{type:'result',requestId:now.requestId,status:'ok',points:[now.start,now.end]}});
  const limited={...changed,settings:{...changed.settings,maxSlopeDegrees:35}};
  queue.update(limited);await tick();
  assert.equal(queue.result('s').status,'queued','a tighter limit cannot reuse the old successful route');
  assert.deepEqual(workers[2].messages[0].settings,limited.settings);
  workers[2].onmessage({data:{type:'ready'}});const latest=workers[2].messages[1];
  assert.notEqual(latest.requestId,now.requestId);
  workers[1].onmessage({data:{type:'result',requestId:now.requestId,status:'ok',points:[now.start,now.end]}});
  assert.equal(queue.result('s').status,'running','late old-slope results remain obsolete');
});

test('routing queue surfaces worker failure on every pending section',async t=>{
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs');let worker;
  const queue=createAttemptQueue({delay:0,onUpdate(){},makeWorker(){return worker={postMessage(){},terminate(){}};}});t.after(()=>queue.reset());
  queue.update({caseId:'case',grid,buffer:buffer([1]),sections:['a','b'].map((id,i)=>({id,start:[152+i/100,-28],end:[152.1,-28],waypoints:[]}))});
  await new Promise(resolve=>setTimeout(resolve,5));worker.onerror({message:'Test failure'});
  for(const id of ['a','b']){assert.equal(queue.result(id).status,'error');assert.equal(queue.result(id).message,'Test failure');}
});

test('local server serves only review assets and rejects foreign hosts, writes and traversal',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-review-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const pack={version:2,datasetId:'a'.repeat(64),cases:['one','two','three'].map(id=>({id,source:{nativeSpacingMetres:1},files:{}}))};
  pack.cases.push({id:'endpoints',kind:'endpoints',source:{nativeSpacingMetres:30},bounds:[-127,51,-125,53],endpoints:{start:[-126.33,52.22],end:[-126.21,52.11]},contourIntervalMetres:10,contourMinZoom:10,contourMaxZoom:16,files:{}});
  const {DatabaseSync}=require('node:sqlite');const {createHash}=require('node:crypto');const {gzipSync}=require('node:zlib');
  const tileBytes=gzipSync(Buffer.from('vector-tile-fixture'));
  pack.cases[0].water={file:'water.geojson'};
  pack.cases[0].glaciers={file:'glaciers.geojson'};
  for(const c of pack.cases){
    await fs.mkdir(path.join(dir,c.id));
    for(const name of ['elevation.f32','hillshade.png',...(c.kind==='endpoints'?[]:['full-route.json','recorded.geojson'])])await fs.writeFile(path.join(dir,c.id,name),'fixture');
    const dbPath=path.join(dir,c.id,'contours.mbtiles'),db=new DatabaseSync(dbPath);
    db.exec('CREATE TABLE tiles (zoom_level INTEGER,tile_column INTEGER,tile_row INTEGER,tile_data BLOB)');
    db.prepare('INSERT INTO tiles VALUES (?,?,?,?)').run(12,1,4093,tileBytes);
    if(c.kind==='endpoints')db.prepare('INSERT INTO tiles VALUES (?,?,?,?)').run(10,1,1021,tileBytes);
    db.close();
    c.files['contours.mbtiles']={sha256:createHash('sha256').update(await fs.readFile(dbPath)).digest('hex')};
    if(c.water) {
      const bytes=Buffer.from(JSON.stringify({type:'FeatureCollection',features:[]}));
      await fs.writeFile(path.join(dir,c.id,'water.geojson'),bytes);
      c.files['water.geojson']={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
    }
    if(c.glaciers) {
      const bytes=Buffer.from(JSON.stringify({type:'FeatureCollection',features:[]}));
      await fs.writeFile(path.join(dir,c.id,'glaciers.geojson'),bytes);
      c.files['glaciers.geojson']={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
    }
  }
  await fs.writeFile(path.join(dir,'manifest.json'),JSON.stringify(pack));
  const vendor=path.join(dir,'vendor');await fs.mkdir(vendor);for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'])await fs.writeFile(path.join(vendor,name),'fixture');
  let terrainRequests=0;
  const server=createReviewServer({dataDir:dir,vendorDir:vendor,terrainFetch:async()=>{terrainRequests++;return new Response(null,{status:404});}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const request=(route,headers={},method='GET')=>new Promise((resolve,reject)=>{
    http.request({hostname:'127.0.0.1',port:server.address().port,path:route,headers,method},res=>{let body='';res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));}).on('error',reject).end();
  });
  const home=await request('/');assert.equal(home.status,200);assert.match(home.body,/Bushbash review/);
  assert.match(home.headers['content-security-policy'],/connect-src 'self'/);
  assert.equal(home.headers['cross-origin-opener-policy'],'same-origin');
  assert.equal(home.headers['cross-origin-embedder-policy'],'require-corp');
  assert.equal((await request('/map-terrain.mjs')).status,200);
  const elevationPlan=await request('/study-elevation.mjs');assert.equal(elevationPlan.status,200);
  assert.match(elevationPlan.body,/export function studyElevationPlan/);
  assert.equal((await request('/terrain/mapterhorn/16/1/1.webp')).status,404);
  assert.equal((await request('/terrain/mapterhorn/16/1/1.webp')).status,404);assert.equal(terrainRequests,1);
  assert.equal((await request('/terrain/mapterhorn/17/1/1.webp')).status,400);assert.equal(terrainRequests,1);
  assert.equal((await request('/data/one/elevation.f32')).status,200);
  assert.equal((await request('/data/endpoints/elevation.f32')).status,200);
  assert.equal((await request('/data/endpoints/hillshade.png')).status,200);
  assert.equal((await request('/data/endpoints/full-route.json')).status,404);
  assert.equal((await request('/data/endpoints/recorded.geojson')).status,404);
  assert.equal((await request('/vendor/maplibre-gl-worker.mjs?v=6.19.0')).status,200);
  for (const name of ['asset-checksum.mjs', 'vendor/hashes/sha2.js', 'vendor/hashes/_md.js', 'vendor/hashes/_u64.js', 'vendor/hashes/utils.js']) {
    const response=await request('/'+name);assert.equal(response.status,200,name);
    assert.match(response.headers['content-type'],/javascript/);
  }
  const coordinates=await request('/map-coordinates.mjs');assert.equal(coordinates.status,200);
  assert.match(coordinates.body,/export function attachMapCoordinates/);
  const worker=await request('/routing-worker.mjs');assert.equal(worker.status,200);
  assert.equal(worker.headers['cross-origin-embedder-policy'],'require-corp');
  for(const name of ['recorded-score.mjs','recorded-score-worker.mjs']) {
    const module=await request(`/${name}`);assert.equal(module.status,200);assert.match(module.headers['content-type'],/javascript/);
  }
  assert.equal((await request('/routing.mjs')).status,200);
  assert.equal((await request('/routing-profiles.mjs')).status,200);
  assert.equal((await request('/display-settings.mjs')).status,200);
  assert.equal((await request('/routing-considerations.mjs')).status,200);
  assert.equal((await request('/water.mjs')).status,200);
  assert.equal((await request('/waypoints.mjs')).status,200);
  const reorder=await request('/waypoint-reorder.mjs');assert.equal(reorder.status,200);
  assert.match(reorder.headers['content-type'],/javascript/);assert.match(reorder.body,/export function createWaypointReorder/);
  assert.equal((await request('/sidebar.mjs')).status,200);
  const attribution=await request('/map-attribution.mjs');assert.equal(attribution.status,200);
  assert.match(attribution.body.toString(),/export function collapsedAttributionControl/);
  const toolbar=await request('/map-toolbar.mjs');assert.equal(toolbar.status,200);
  assert.match(toolbar.body,/export function attachMapToolbar/);
  const navigation=await request('/navigation.css');assert.equal(navigation.status,200);
  assert.match(navigation.body,/\.app-navigation/);
  assert.equal((await request('/data/one/water.geojson')).status,200);
  assert.equal((await request('/data/two/water.geojson')).status,404);
  assert.equal((await request('/data/one/glaciers.geojson')).status,200);
  assert.equal((await request('/data/two/glaciers.geojson')).status,404);
  const publicPack=JSON.parse((await request('/data/manifest.json')).body);
  assert.equal((await request(`/data/one/revisions/${publicPack.cases[0].assetRevision}/glaciers.geojson`)).status,200);
  const tile=await request('/data/one/contours/12/1/2.pbf');assert.equal(tile.status,200);assert.equal(tile.headers['content-encoding'],'gzip');
  assert.equal((await request('/data/endpoints/contours/12/1/2.pbf')).status,200);
  assert.equal((await request('/data/endpoints/contours/10/1/2.pbf')).status,200);
  assert.equal((await request('/data/endpoints/contours/9/1/2.pbf')).status,404);
  assert.equal((await request('/data/endpoints/contours/16/1/2.pbf')).status,204);
  assert.equal((await request('/data/endpoints/contours/17/1/2.pbf')).status,404);
  assert.equal((await request('/data/one/contours/12/1/3.pbf')).status,204);
  assert.equal((await request('/data/one/contours/19/1/2.pbf')).status,404);
  assert.equal((await request('/data/one/contours.mbtiles')).status,404);
  assert.equal((await request('/data/manifest.json',{},'HEAD')).body,'');
  for(const route of ['/server.js','/.git/config','/data/one/../../manifest.json','/%2e%2e/README.md','/data/one/%2e%2e%2fmanifest.json'])assert.equal((await request(route)).status,404,route);
  assert.equal((await request('/',{Host:'evil.example'})).status,403);
  assert.equal((await request('/',{Origin:'https://evil.example'})).status,403);
  assert.equal((await request('/',{'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await request('/',{},'POST')).status,405);
  const health=await request('/healthz');assert.equal(health.status,200);assert.equal(JSON.parse(health.body).cases,4);
  const originalGlaciers=await fs.readFile(path.join(dir,'one','glaciers.geojson'));
  await fs.writeFile(path.join(dir,'one','glaciers.geojson'),'corrupted');
  assert.throws(()=>createReviewServer({dataDir:dir,vendorDir:vendor}),/glacier checksum/);
  await fs.writeFile(path.join(dir,'one','glaciers.geojson'),originalGlaciers);
  await fs.writeFile(path.join(dir,'one','water.geojson'),'corrupted');
  assert.throws(()=>createReviewServer({dataDir:dir,vendorDir:vendor}),/water checksum/);
});

test('free GPX anchors survive backup validation without moving or trimming the recording',async()=>{
  const {emptyReview,validateReview,sectionEndpoints,mergeReviews}=await core;
  const m={datasetId:'gpx',cases:[{id:'walk',fullPointCount:3,bounds:[150,-30,154,-26],suggestedSegments:[{id:'s',name:'Walk',start:0,end:2}]}]};
  const review=emptyReview(m),s=review.cases.walk.segments[0],recording={points:[[151,-28],[151.5,-28],[152,-28]]};
  assert.deepEqual(sectionEndpoints(m.cases[0],s,recording),{start:[151,-28],end:[152,-28]});
  s.endpoints={start:[151.1,-28.1],end:[152.1,-28.1]};
  const loaded=validateReview(JSON.parse(JSON.stringify(review)),m);
  assert.deepEqual(sectionEndpoints(m.cases[0],loaded.cases.walk.segments[0],recording),s.endpoints);
  assert.deepEqual([s.start,s.end],[0,2]);assert.deepEqual(recording.points[0],[151,-28]);
  const returned=sectionEndpoints(m.cases[0],s,recording);returned.end[0]=160;
  assert.equal(s.endpoints.end[0],152.1,'returning anchors never hands out mutable review coordinates');
  assert.deepEqual(mergeReviews(emptyReview(m),loaded,m,()=>'imported-anchor').cases.walk.segments.find(s=>s.endpoints).endpoints,s.endpoints);
});

test('saved proposed GPX keeps route-only stops as ordered waypoints without changing track geometry',async()=>{
  const {routeGpx}=await core;
  const route={name:'Ridge route',notes:'',points:[[152,-28],[152.2,-28.2],[152.3,-28.3]]};
  const sample=()=>100;
  const stops=[{name:'Creek & camp',point:[152.2,-28.2]},{name:'Ridge <saddle>',point:[152.3,-28.3]}];
  const gpx=routeGpx(route,sample,'Terrain proposal',{routeStops:stops});
  assert.match(gpx,/<wpt lat="-28\.2" lon="152\.2"><name>Creek &amp; camp<\/name>/);
  assert.match(gpx,/<wpt lat="-28\.3" lon="152\.3"><name>Ridge &lt;saddle&gt;<\/name>/);
  assert.equal([...gpx.matchAll(/<type>QTopo route stop<\/type>/g)].length,2);
  assert.equal(gpx.slice(gpx.indexOf('<trk>')),routeGpx(route,sample,'Terrain proposal').split('</metadata>')[1]);
  assert.doesNotMatch(routeGpx(route,sample),/<wpt /);
});

test('fixed comparison GPX export preserves track gaps and does not invent connector elevations',async()=>{
  const {fixedComparisonGpx}=await core;
  const gpx=fixedComparisonGpx({name:'Compare & keep gaps',geometry:[[[152,-28,10],[152.001,-28.001]],[[152.004,-28.004],[152.005,-28.005]] ]});
  assert.match(gpx,/Compare &amp; keep gaps/);
  assert.equal([...gpx.matchAll(/<trkseg>/g)].length,2);
  assert.equal([...gpx.matchAll(/<trkpt/g)].length,4);
  assert.equal([...gpx.matchAll(/<ele>/g)].length,1);
});
