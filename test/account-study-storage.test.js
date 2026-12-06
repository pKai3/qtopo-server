'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const express=require('express');
const {createAccounts}=require('../lib/accounts');
const {createAccountHttp}=require('../lib/account-http');
const {emptyReview,routeGpx}=require('../tools/route-review/core.mjs');

test('an account can view, release, rebuild and delete only its own study, while archived exports remain private',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-study-storage-http-'));
  const db=createAccounts(dataDir),password='Example long passphrase';
  const member=await db.accept(db.invite('member'),password),other=await db.accept(db.invite('another'),password);
  const owner=await db.accept(db.ownerInvite('mapadmin'),password);
  const start=[152,-28],end=[152.01,-28.01],id='study-12345678-1234-1234-1234-123456789012';
  const datasetId='a'.repeat(64),c={id,kind:'endpoints',endpoints:{start,end}};
  const review=emptyReview({datasetId,cases:[c]});
  const entry=review.cases[id];entry.segments[0].waypoints.push({id:'rest',name:'Water stop',point:start});
  const gpx=routeGpx({name:'Foothills',notes:'',points:[start,end]},()=>150);
  const saved=db.studies.save('member',{caseId:id,name:'Private study',snapshot:{entry,routing:review.routing},gpx},()=>({case:c,datasetId})).item;
  const savedBytes=db.studyStorage.savedUsage('member').studyDataBytes;
  db.close();
  assert.ok(saved?.hasGpx);
  let state='ready',calls=[];
  const viewer={
    ownerOfStudy:caseId=>caseId===id&&state!=='deleted'?'member':null,
    accountStudy:(caseId,user)=>caseId===id&&user.username==='member'&&state==='ready'?{case:c,datasetId}:null,
    ownedStudies:user=>user==='member'&&state!=='deleted'?[{id,title:'Study',state,routingReady:state==='ready'}]:[],
    rawStudyUsage:user=>user==='member'&&state!=='deleted'?{usedBytes:90,studies:[{id,bytes:90}]}:{usedBytes:0,studies:[]},
    releaseOwnedStudy(caseId,user){assert.deepEqual([caseId,user],[id,'member']);state='released';calls.push('release');return {state};},
    rebuildOwnedStudy(caseId,user){assert.deepEqual([caseId,user],[id,'member']);state='ready';calls.push('rebuild');return {state};},
    deleteOwnedStudy(caseId,user){assert.deepEqual([caseId,user],[id,'member']);state='deleted';calls.push('delete');service.removeStudy(id);return {deleted:true};},
  };
  const origin='http://127.0.0.1:8797',service=createAccountHttp({publicUrl:origin,dataDir},{studies:()=>viewer,
    cachePins:()=>({usage:()=>({usedBytes:state==='ready'?25:0,limitBytes:5*1024**3,studies:[{id,bytes:state==='ready'?25:0}]})})});
  const app=express();app.use(service.router);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));service.close();await fs.rm(dataDir,{recursive:true,force:true});});
  const api=(p,user,body,source=origin)=>fetch('http://127.0.0.1:'+server.address().port+'/study-storage'+p,
    {headers:{...(user?{Cookie:'qtopo_local_session='+user.token}:{}),...(body?{Origin:source,'Content-Type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  assert.equal((await api('',null)).status,401);
  assert.deepEqual((await api('',other).then(r=>r.json())).items,[]);
  const before=await api('',member).then(r=>r.json());
  assert.equal(before.items[0].id,saved.id);assert.equal(before.items[0].bytes,25+90+savedBytes);
  assert.equal(before.usedBytes,25+90+savedBytes);assert.equal(before.cacheBytes,25);assert.equal(before.rawStudyBytes,90);
  assert.equal(before.studyDataBytes,savedBytes);
  for(const action of ['/release','/rebuild','/delete'])assert.equal((await api(action,other,{caseId:id,confirm:true})).status,404);
  assert.equal((await api('/release',member,{caseId:id,confirm:false})).status,400);
  assert.equal((await api('/release',member,{caseId:id,confirm:true},'https://elsewhere.test')).status,403);
  assert.equal((await api('/release',member,{caseId:id,confirm:true})).status,200);
  const released=await api('',member).then(r=>r.json());
  assert.equal(released.items[0].state,'released');
  assert.equal(released.usedBytes,90+savedBytes,'release retains raw input and account snapshot/export bytes');
  const exportPath='/'+saved.id+'/route.gpx';
  assert.equal((await api(exportPath,other)).status,404);
  const download=await api(exportPath,member);
  assert.match(download.headers.get('Content-Type'),/^application\/gpx\+xml/);
  assert.match(download.headers.get('Content-Disposition'),/^attachment/);
  assert.equal(await download.text(),gpx);
  assert.equal((await api('/rebuild',member,{caseId:id})).status,202);
  const admin=(p,user,body,source=origin)=>fetch('http://127.0.0.1:'+server.address().port+'/admin'+p,
    {headers:{...(user?{Cookie:'qtopo_local_session='+user.token}:{}),...(body?{Origin:source,'Content-Type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  assert.equal((await admin('/study-storage/member',other)).status,403);
  assert.equal((await admin('/study-storage/member',null)).status,401);
  assert.equal((await admin('/study-storage/member',owner).then(r=>r.json())).items[0].name,'Private study');
  assert.equal((await admin('/studies/member/'+saved.id,other)).status,403);
  assert.equal((await admin('/studies/another/'+saved.id,owner)).status,404);
  assert.equal((await admin('/studies/member/'+saved.id,owner).then(r=>r.json())).item.name,'Private study');
  for(const action of ['release','rebuild','delete']){
    assert.equal((await admin('/study-'+action,other,{username:'member',caseId:id,confirm:true})).status,403);
    assert.equal((await admin('/study-'+action,owner,{username:'another',caseId:id,confirm:true})).status,404);
  }
  assert.equal((await admin('/study-release',owner,{username:'member',caseId:id,confirm:true},'https://bad.test')).status,403);
  assert.equal((await admin('/study-release',owner,{username:'member',caseId:id,confirm:false})).status,400);
  assert.equal((await admin('/study-release',owner,{username:'member',caseId:id,confirm:true})).status,200);
  assert.equal(await api(exportPath,member).then(r=>r.text()),gpx);
  assert.equal((await admin('/study-route/member/'+saved.id,other)).status,403);
  assert.equal((await admin('/study-route/another/'+saved.id,owner)).status,404);
  assert.equal((await admin('/study-route/member/'+saved.id,owner).then(r=>r.json())).item.gpx,gpx);
  const ownRoute='http://127.0.0.1:'+server.address().port+'/study-route/'+saved.id;
  assert.equal((await fetch(ownRoute,{headers:{Cookie:'qtopo_local_session='+other.token}})).status,404);
  assert.equal((await fetch(ownRoute,{headers:{Cookie:'qtopo_local_session='+member.token}}).then(r=>r.json())).item.gpx,gpx);
  assert.equal((await admin('/studies/member/'+saved.id,owner)).status,404,'released terrain stays released when viewing GPX');
  assert.equal((await admin('/study-rebuild',owner,{username:'member',caseId:id})).status,202);
  assert.equal((await admin('/study-delete',owner,{username:'member',caseId:id,confirm:false})).status,400);
  assert.equal((await admin('/study-delete',owner,{username:'member',caseId:id,confirm:true})).status,200);
  assert.equal((await api(exportPath,member)).status,404);
  assert.equal((await api('',member).then(r=>r.json())).usedBytes,0);
  assert.deepEqual(calls,['release','rebuild','release','rebuild','delete']);
  const log=await admin('/library-log',owner).then(r=>r.json());
  assert.deepEqual(log.items.map(a=>a.action),['routing study deleted','study terrain queued','study cache released']);
});

test('owners can rename study metadata after terrain release without touching its project, GPX, or route state',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-study-title-http-'));
  const db=createAccounts(dataDir),password='Example long passphrase';
  const member=await db.accept(db.invite('member'),password),other=await db.accept(db.invite('another'),password);
  const admin=await db.accept(db.ownerInvite('mapadmin'),password);
  const start=[152,-28],end=[152.01,-28.01],caseId='study-12345678-1234-1234-1234-123456789012';
  const datasetId='b'.repeat(64),c={id:caseId,kind:'endpoints',endpoints:{start,end}};
  const review=emptyReview({datasetId,cases:[c]});
  const entry=review.cases[caseId];entry.segments[0].waypoints.push({id:'rest',name:'Water stop',point:start});
  const gpx=routeGpx({name:'Foothills track',notes:'Keep exactly',points:[start,end]},()=>150);
  const snapshot={entry,routing:review.routing,view:{selected:'section:endpoint-route',camera:[152,-28,12,0,0]}};
  const saved=db.studies.save('member',{caseId,name:'Foothills',snapshot,gpx},()=>({case:c,datasetId})).item;
  const initial=db.studies.get('member',saved.id);
  const folder=db.projects.create('member','Hikes').project;
  assert.deepEqual(db.projects.move('member',{kind:'study',id:saved.id,projectId:folder.id}),{ok:true});
  db.close();
  let state='released',viewerRequests=0;
  const viewer={
    accountStudy(id,user){viewerRequests++;return state==='ready'&&id===caseId&&user.username==='member'?{case:c,datasetId}:null;},
    ownedStudies:user=>user==='member'?[{id:caseId,title:'Original prepared file title',state,routingReady:state==='ready'}]:[],
  };
  const origin='http://127.0.0.1:8797',service=createAccountHttp({publicUrl:origin,dataDir},{studies:()=>viewer});
  const app=express();app.use(service.router);
  const listener=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(resolve=>listener.close(resolve));service.close();await fs.rm(dataDir,{recursive:true,force:true});});
  const api=(p,user,body,headers={})=>fetch('http://127.0.0.1:'+listener.address().port+p,{
    headers:{...(user?{Cookie:'qtopo_local_session='+user.token}:{}),...(body?{Origin:origin,'Content-Type':'application/json'}:{}),...headers},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
  });
  const pathToRename='/studies/rename',rename={id:saved.id,name:'  Creek traverse   ',expectedUpdated:saved.updated};
  assert.equal((await api(pathToRename,null,rename)).status,401);
  assert.equal((await api(pathToRename,other,rename)).status,404);
  assert.equal((await api(pathToRename,admin,rename)).status,404,'admins cannot use the owner endpoint for another account');
  assert.equal((await api(pathToRename,member,rename,{Origin:'https://not-qtopo.test'})).status,403);
  assert.equal((await api(pathToRename,member,rename,{'X-QTopo-Account':'another'})).status,409);
  for(const payload of [{...rename,name:' '},{...rename,name:'a'.repeat(161)},{...rename,name:'Creek\0traverse'},
    {...rename,expectedUpdated:null},{...rename,caseId:'other-case'},{...rename,gpx:'altered'}]){
    assert.equal((await api(pathToRename,member,payload)).status,400);
  }
  const responses=await Promise.all([api(pathToRename,member,rename),api(pathToRename,member,rename)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409],'exactly one optimistic update may win');
  const {item}=await responses.find(r=>r.ok).json();
  assert.deepEqual(item,{id:saved.id,caseId,name:'Creek traverse',updated:item.updated,hasGpx:true});
  assert.ok(item.updated>saved.updated);
  assert.equal(viewerRequests,0,'rename must not look up or reprepare terrain');
  const [storage,projects,tracked]=await Promise.all(['/study-storage','/projects','/study-route/'+saved.id].map(p=>api(p,member).then(r=>r.json())));
  assert.equal(storage.items[0].state,'released');assert.equal(storage.items[0].name,item.name);
  assert.equal(projects.activeId,folder.id);
  assert.deepEqual(projects.items.find(row=>row.id===saved.id),
    {id:saved.id,kind:'study',name:item.name,caseId,updated:item.updated,projectId:folder.id});
  assert.deepEqual(tracked.item,{id:saved.id,name:item.name,gpx});
  state='ready';
  const current=await api('/studies/'+saved.id,member).then(r=>r.json());
  assert.deepEqual(current.item,{...initial,name:item.name,updated:item.updated});
  assert.equal((await api('/studies/save',member,{...rename,caseId,snapshot})).status,409,'stale autosave cannot overwrite the new name');
});

test('imports share the configured allowance with original GPX, snapshots and terrain; deleting an item frees its bytes',async t=>{
  const {MAX_IMPORT_FILE_BYTES}=require('../lib/account-study-storage');
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-unified-import-quota-'));
  const db=createAccounts(dataDir),password='Example long quota passphrase';
  const member=await db.accept(db.invite('member'),password);
  const admin=await db.accept(db.ownerInvite('mapadmin'),password);
  const sourceCase='study-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const start=[152,-28],end=[152.01,-28.01],datasetId='e'.repeat(64),c={id:sourceCase,kind:'endpoints',endpoints:{start,end}};
  const review=emptyReview({datasetId,cases:[c]});
  const gpx=routeGpx({name:'Run',notes:'Cairn é',points:[start,end]},()=>150);
  const snapshot={entry:review.cases[sourceCase],routing:review.routing};
  const initial=db.studies.save('member',{caseId:sourceCase,name:'Owned',snapshot,gpx},()=>({case:c,datasetId})).item;
  const studyDataBytes=db.studyStorage.savedUsage('member').studyDataBytes;
  assert.ok(studyDataBytes>Buffer.byteLength(gpx));
  const rawBytes=1200,pinBytes=1900,name='Large import';
  const limitBytes=MAX_IMPORT_FILE_BYTES+Buffer.byteLength(name)+studyDataBytes+rawBytes+pinBytes;
  db.studyStorage.set('member',limitBytes);
  db.close();

  const origin='http://127.0.0.1:8797';
  const rawStudyUsage=username=>username==='member'?{usedBytes:rawBytes,studies:[{id:sourceCase,bytes:rawBytes}]}:{usedBytes:0,studies:[]};
  const service=createAccountHttp({publicUrl:origin,dataDir},{
    studies:()=>({rawStudyUsage,ownedStudies:()=>[]}),
    cachePins:()=>({usage:username=>username==='member'?{usedBytes:pinBytes,studies:[{id:sourceCase,bytes:pinBytes}]}:{usedBytes:0,studies:[]}}),
  });
  const app=express();app.use(service.router);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));service.close();await fs.rm(dataDir,{recursive:true,force:true});});
  const api=(path,user=member,body)=>fetch('http://127.0.0.1:'+server.address().port+path,{
    headers:{Cookie:'qtopo_local_session='+user.token,...(body?{Origin:origin,'Content-Type':'application/json'}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
  });
  const track='<gpx><trk><trkseg><trkpt lat="-28" lon="152"/><trkpt lat="-28.01" lon="152.01"/></trkseg></trk>';
  // Non-ASCII data exposes a check that counts JS characters instead of UTF-8.
  const codepoints=Math.floor((MAX_IMPORT_FILE_BYTES-Buffer.byteLength(track+'</gpx>'))/2);
  const suffix=' '.repeat(MAX_IMPORT_FILE_BYTES-Buffer.byteLength(track+'</gpx>')-codepoints*2)+'</gpx>';
  const largeGpx=track+'é'.repeat(codepoints)+suffix;
  assert.equal(Buffer.byteLength(largeGpx),MAX_IMPORT_FILE_BYTES);
  const tooLarge=await api('/library/save',member,{kind:'route',name,gpx:largeGpx+' '});
  assert.equal(tooLarge.status,413);
  assert.match((await tooLarge.json()).error,/25 MB/);
  const saved=await api('/library/save',member,{kind:'route',name,gpx:largeGpx});
  assert.equal(saved.status,200,'the full 25 MB must fit through HTTP, UTF-8 validation and storage');
  const {item}=await saved.json();
  const storage=await api('/study-storage').then(r=>r.json());
  assert.equal(storage.libraryBytes,MAX_IMPORT_FILE_BYTES+Buffer.byteLength(name));
  assert.equal(storage.usedBytes,limitBytes);assert.equal(storage.limitBytes,limitBytes);
  assert.equal(storage.items[0].id,initial.id);
  assert.equal(storage.items[0].bytes,studyDataBytes+rawBytes+pinBytes,'library GPX is not counted as a study payload');
  assert.equal(service.storageLimit('member'),pinBytes,'cache pins may only use the part of the limit not allocated to other data');
  assert.equal(service.admitRawStudyBytes('member',1),false);
  const blocked=await api('/library/save',member,{kind:'waypoint',name:'Shelter',point:start});
  assert.equal(blocked.status,507);
  assert.match((await blocked.json()).error,/allowance reached/i);
  assert.equal((await api('/library/save',admin,{kind:'waypoint',name:'Admin shelter',point:start})).status,200);
  assert.equal(service.storageLimit('mapadmin'),null);
  assert.equal(service.admitRawStudyBytes('mapadmin',1),true);
  assert.equal((await api('/study-storage',admin).then(r=>r.json())).limitBytes,null);
  assert.equal((await api('/library/remove',member,{id:item.id,expectedUpdated:item.updated,confirm:true})).status,200);
  assert.equal((await api('/study-storage').then(r=>r.json())).usedBytes,studyDataBytes+rawBytes+pinBytes);
  assert.equal(service.admitRawStudyBytes('member',MAX_IMPORT_FILE_BYTES),true);
  assert.equal((await api('/library/save',member,{kind:'waypoint',name:'Shelter',point:start})).status,200);
  assert.ok((await api('/study-storage').then(r=>r.json())).libraryBytes>0);
});
