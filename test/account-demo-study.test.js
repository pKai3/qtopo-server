'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const express=require('express');
const {DatabaseSync}=require('node:sqlite');
const {createAccounts}=require('../lib/accounts');
const {createAccountHttp}=require('../lib/account-http');
const {proof}=require('../lib/demo-study');
const {createReviewHandler}=require('../scripts/route-review-server');
const {emptyReview,validateReview}=require('../tools/route-review/core.mjs');
const {addRoute,emptyRouteSet}=require('../tools/route-review/multi-route.mjs');

test('admin publishes a complete independent public study, without the source identity, notes, or raw GPX',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-public-prepared-'));
  const dataDir=path.join(root,'pack'),studiesDir=path.join(root,'work'),accountsRoot=path.join(root,'accounts');
  const id='study-12345678-1234-1234-1234-123456789012',legacy='legacy-demo',datasetId='d'.repeat(64);
  const privateTitle='PRIVATE_TRAVERSE_TITLE',secret='PRIVATE_MEMBER_ONLY',points=[[152,-28,100],[152.001,-28.001,102],[152.002,-28.002],[152.003,-28.003,107]];
  const bounds=[151.99,-28.02,152.02,-27.99],section={id:'PRIVATE_SECTION',name:secret,start:0,end:3};
  const fixture={id,title:privateTitle,kind:'recording',assetRevision:id,bounds,fullBounds:[152,-28.003,152.003,-28],
    fullPointCount:4,suggestedSegments:[section],source:{title:'Terrain provider',nativeSpacingMetres:1,privateField:secret},
    grid:{width:2,height:2,encoding:'float32-le',crs:'EPSG:3857',transform:[1,1,0,1,0,-1],nodata:-9999},
    recorded:{sourceSha256:secret,startIndex:0,endIndex:3,pointCount:4},studyInputFiles:{gpx:secret},routeEvidence:{note:secret}};
  const gpx='<gpx><metadata><name>'+secret+'</name></metadata></gpx>';
  async function buildAssets(c,dir){
    await fs.mkdir(dir,{recursive:true});
    const contents={'elevation.f32':Buffer.alloc(16), 'hillshade.png':'prepared image',
      'recorded.geojson':JSON.stringify({type:'Feature',properties:{name:secret},geometry:{type:'LineString',coordinates:points}}),
      'full-route.json':JSON.stringify({points,gaps:[{afterIndex:1,reason:secret}],timestamps:[secret],metadata:secret})};
    for(const [name,data] of Object.entries(contents))await fs.writeFile(path.join(dir,name),data);
    const db=new DatabaseSync(path.join(dir,'contours.mbtiles'));db.exec('CREATE TABLE tiles(zoom_level INTEGER,tile_column INTEGER,tile_row INTEGER,tile_data BLOB)');db.close();
    contents['contours.mbtiles']=await fs.readFile(path.join(dir,'contours.mbtiles'));
    return {...c,files:Object.fromEntries(Object.entries(contents).map(([name,data])=>[name,proof(data)]))};
  }
  const base=await buildAssets({...fixture,id:legacy,title:'Existing demo',assetRevision:legacy},path.join(dataDir,legacy));
  await fs.writeFile(path.join(dataDir,'manifest.json'),JSON.stringify({version:2,datasetId,cases:[base]}));
  const job=path.join(studiesDir,id),prepared=await buildAssets(fixture,path.join(job,'output',id));
  await Promise.all([
    fs.writeFile(path.join(job,'output','case.json'),JSON.stringify(prepared)),
    fs.writeFile(path.join(job,'request.json'),JSON.stringify({id,title:privateTitle,kind:'recording'})),
    fs.writeFile(path.join(job,'status.json'),JSON.stringify({id,owner:'member',state:'ready',createdAt:'2025-01-01',updatedAt:'2025-01-01'})),
    fs.writeFile(path.join(job,'original.gpx'),gpx),
  ]);
  const accounts=createAccounts(accountsRoot),password='Test long passphrase';
  const member=await accounts.accept(accounts.invite('member'),password),owner=await accounts.accept(accounts.ownerInvite('owner'),password),visitor=await accounts.accept(accounts.invite('visitor'),password);
  const review=emptyReview({datasetId,cases:[prepared]}),entry=review.cases[id];
  review.routing.weights.ascent=24;
  Object.assign(entry.segments[0],{notes:secret,waypoints:[{id:'PRIVATE_WAYPOINT',name:secret,point:points[1].slice(0,2),positionMode:'free'}],
    straightLegs:[{from:'start',to:'waypoint:PRIVATE_WAYPOINT'}]});
  entry.recordedNotes=secret;
  entry.routes=[{id:'PRIVATE_DRAWING',name:secret,notes:secret,draft:false,points:points.slice(0,2).map(p=>p.slice(0,2))}];
  entry.comparison=addRoute(emptyRouteSet(),{id:'PRIVATE_COMPARISON',kind:'imported',geometry:[points.slice(0,2),points.slice(2)],name:secret,notes:secret,settings:review.routing});
  const snapshot={entry,routing:review.routing,view:{selected:'section:'+section.id,camera:[152,-28,16,0,0]}};
  const saved=accounts.studies.save('member',{caseId:id,name:privateTitle,snapshot},()=>({case:prepared,datasetId})).item;
  assert.ok(saved);
  const prior=accounts.studies.get('member',saved.id);
  accounts.close();
  const origin='http://127.0.0.1:8797';
  let viewer;
  const accountHttp=createAccountHttp({publicUrl:origin,dataDir:accountsRoot},{studies:()=>viewer});
  function openViewer(){return createReviewHandler({dataDir,studiesDir,studyStatfs:()=>({bavail:100000000,bsize:4096}),
    embedded:true,requireStudyAccount:true,studyIdentity:accountHttp.studyIdentity});}
  viewer=openViewer();
  const app=express();app.use('/account',accountHttp.router);app.use('/routing',(...args)=>viewer.handle(...args));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));viewer.close();accountHttp.close();await fs.rm(root,{recursive:true,force:true});});
  const api=(p,user,body,source=origin)=>fetch('http://127.0.0.1:'+server.address().port+p,{
    headers:{...(user?{Cookie:'qtopo_local_session='+user.token}:{}),...(body?{Origin:source,'Content-Type':'application/json'}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  const admin='/account/admin/',publish=admin+'study-demo-copy',manifest='/routing/data/manifest.json';
  const body={username:'member',id:saved.id,name:'Public traverse',expectedUpdated:saved.updated,confirmPublic:true};
  assert.equal((await api(publish,visitor,body)).status,403);
  assert.equal((await api(publish,null,body)).status,401);
  assert.equal((await api(publish,owner,body,'https://other.test')).status,403);
  assert.equal((await api(publish,owner,{...body,confirmPublic:false})).status,400);
  assert.equal((await api(publish,owner,{...body,expectedUpdated:saved.updated-1})).status,409);
  assert.equal((await api(publish,owner,{...body,username:'visitor'})).status,404);
  const published=await api(publish,owner,body);
  const payload=await published.json();
  assert.equal(published.status,201,JSON.stringify(payload));
  const copy=payload.item.id,data='/routing/data/'+copy;
  const publicManifest=await api(manifest).then(r=>r.json());
  assert.deepEqual(publicManifest.studyPicker.demoCaseIds,[legacy,copy]);
  const c=publicManifest.cases.find(c=>c.id===copy);
  assert.notEqual(copy,id);
  assert.ok(c.publicDemo);
  assert.deepEqual(c.bounds,bounds);
  const output=await api(data+'/revisions/'+copy+'/demo-study.json').then(r=>r.json());
  assert.ok(validateReview({version:2,datasetId,routing:output.routing,cases:{[copy]:output.entry}},{version:2,datasetId,cases:[c]}));
  assert.equal(output.routing.weights.ascent,24);
  assert.deepEqual(output.entry.routes[0].points,entry.routes[0].points);
  assert.deepEqual(output.entry.segments[0].waypoints[0].point,[152.001,-28.001]);
  assert.deepEqual(output.entry.segments[0].straightLegs,[{from:'start',to:'waypoint:'+output.entry.segments[0].waypoints[0].id}]);
  assert.equal(output.view.selected,'section:'+output.entry.segments[0].id);
  assert.deepEqual(output.entry.comparison.routes[0].geometry,entry.comparison.routes[0].geometry);
  const track=await api(data+'/full-route.json').then(r=>r.json());
  assert.deepEqual(track,{points,gaps:[{afterIndex:1,reason:'GPX segment boundary'}]});
  const features=await api(data+'/recorded.geojson').then(r=>r.json());
  assert.deepEqual(features.properties,{name:'Public traverse'});
  assert.ok(!JSON.stringify({c,output,track,features}).match(/PRIVATE|member|123456789012/));
  assert.equal((await api(data+'/original.gpx')).status,404);
  assert.equal((await api('/routing/data/'+id+'/elevation.f32')).status,404);
  const bytes=await api(data+'/elevation.f32').then(r=>r.arrayBuffer());
  assert.equal(bytes.byteLength,16);
  assert.equal((await api(admin+'study-demo-remove',owner,{id:legacy,confirmRemove:true})).status,404);
  assert.equal((await api('/routing/api/studies/delete',owner,{caseId:copy},'http://127.0.0.1:'+server.address().port)).status,403);
  assert.equal((await api(admin+'demo-storage',owner).then(r=>r.json())).items.find(s=>s.id===copy).publishedCopy,true);
  assert.deepEqual((await api(admin+'studies/member/'+saved.id,owner).then(r=>r.json())).item,prior);
  // Guests cannot persist an edit. A member's edited save can only create
  // a new private study; it never replaces the public starting point.
  const edited=structuredClone(output);
  edited.routing.weights.ascent=37;
  assert.equal((await api('/account/studies/save',null,{caseId:copy,name:'Anonymous edit',snapshot:edited})).status,401);
  assert.equal((await api('/routing/api/studies/delete',visitor,{caseId:legacy},'http://127.0.0.1:'+server.address().port)).status,403);
  assert.equal((await api('/routing/api/studies/delete',visitor,{caseId:copy},'http://127.0.0.1:'+server.address().port)).status,403);
  const saveResponse=await api('/account/studies/save',visitor,{caseId:copy,name:'Personal copy',snapshot:edited});
  const saveResult=await saveResponse.json();
  assert.equal(saveResponse.status,200,JSON.stringify(saveResult));
  const privateCopy=saveResult.item.caseId;
  assert.notEqual(privateCopy,copy);
  const privateData=await api('/account/studies/'+saveResult.item.id,visitor).then(r=>r.json());
  assert.equal(privateData.item.snapshot.routing.weights.ascent,37);
  const ownCatalog=await api('/account/studies',visitor).then(r=>r.json());
  assert.equal(ownCatalog.items.find(item=>item.caseId===privateCopy).sourceCaseId,copy);
  const otherCatalog=await api('/account/studies',member).then(r=>r.json());
  assert.ok(!otherCatalog.items.some(item=>item.caseId===privateCopy));
  assert.deepEqual(await api(data+'/demo-study.json').then(r=>r.json()),output);
  assert.equal((await api('/routing/data/'+privateCopy+'/elevation.f32')).status,404);
  assert.equal((await api('/routing/data/'+privateCopy+'/elevation.f32',visitor)).status,200);
  assert.equal((await api('/routing/data/'+privateCopy+'/demo-study.json',visitor)).status,404);
  // Restart proves published study registration and seed are durable.
  viewer.close();viewer=openViewer();
  assert.deepEqual(await api(data+'/demo-study.json').then(r=>r.json()),output);
  assert.equal((await api(admin+'study-release',owner,{username:'member',caseId:id,confirm:true})).status,200);
  assert.equal((await api(publish,owner,body)).status,409,'released source needs preparation before another publish');
  assert.equal((await api(data+'/elevation.f32')).status,200);
  const unpublished=await api(admin+'study-demo-remove',owner,{id:copy,confirmRemove:true});
  assert.equal(unpublished.status,200,await unpublished.text());
  assert.equal((await api(data+'/demo-study.json')).status,404);
  assert.deepEqual((await api(manifest).then(r=>r.json())).studyPicker.demoCaseIds,[legacy]);
  assert.equal((await api('/routing/data/'+privateCopy+'/elevation.f32',visitor)).status,200);
});

test('endpoint demos retain linked route stops, straight leg references, and per-route settings',()=>{
  const {sanitizeDemoSnapshot,makeDemoCase}=require('../lib/demo-study');
  const datasetId='c'.repeat(64),sourceId='source',start=[152,-28],stop=[152.001,-28.001],end=[152.003,-28.003];
  const source={id:sourceId,kind:'endpoints',bounds:[151,-29,153,-27],endpoints:{start,end},initialWaypoints:[stop]};
  const review=emptyReview({datasetId,cases:[source]}),entry=review.cases[sourceId],settings=structuredClone(review.routing);
  settings.weights.descent=18;
  const waypoint=entry.segments[0].waypoints[0];
  entry.segments[0].straightLegs=[{from:'start',to:'waypoint:'+waypoint.id}];
  const first=addRoute(emptyRouteSet(),{id:'PRIVATE_COMPUTED_ID',sourceSectionId:'endpoint-route',kind:'computed',name:'PRIVATE_LABEL',
    settings,start,end,stops:[{mode:'new',point:stop,id:waypoint.id,name:'PRIVATE_STOP'}]});
  const reference=first.routes[0].stops[0];
  entry.comparison=addRoute(first,{id:'PRIVATE_ALTERNATE_ID',kind:'computed',name:'PRIVATE_ALT',settings,start,end,
    stops:[{mode:'link',pointId:reference.pointId,name:'PRIVATE_LINK',id:'PRIVATE_REF'}]});
  entry.comparison.routes[0].straightLegs=entry.segments[0].straightLegs;
  const sanitized=sanitizeDemoSnapshot({entry,routing:review.routing,view:{selected:'PRIVATE_COMPUTED_ID'}},source,datasetId);
  const [primary,standby]=sanitized.entry.comparison.routes;
  assert.equal(primary.sourceSectionId,sanitized.entry.segments[0].id);
  assert.equal(primary.settings.weights.descent,18);
  assert.equal(sanitized.view.selected,primary.id);
  assert.deepEqual(primary.straightLegs,[{from:'start',to:'waypoint:'+primary.stops[0].id}]);
  assert.equal(primary.stops[0].pointId,standby.stops[0].pointId);
  assert.ok(!JSON.stringify(sanitized).match(/PRIVATE/));
  const copy=makeDemoCase(source,'demo','Endpoint demo');
  assert.deepEqual(copy.endpoints,source.endpoints);
  assert.deepEqual(copy.initialWaypoints,source.initialWaypoints);
});
