'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const express=require('express');
const {DatabaseSync}=require('node:sqlite');
const {createAccounts}=require('../lib/accounts');
const {createAccountHttp}=require('../lib/account-http');
const {emptyReview}=require('../tools/route-review/core.mjs');

const password='example project folder passphrase only';
const gpx='<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>imported references</name><trkseg><trkpt lat="-28" lon="152"/><trkpt lat="-28.01" lon="152.01"/></trkseg></trk></gpx>';
const coordinate=[152,-28],end=[152.01,-28.01];
const studyGpx='<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="QTopo terrain review" xmlns="http://www.topografix.com/GPX/1/1">'+
  '<metadata><desc>Test archive</desc></metadata><trk><name>Fixture</name><desc>Test</desc><trkseg>\n'+
  '<trkpt lat="-28" lon="152"></trkpt>\n<trkpt lat="-28.01" lon="152.01"></trkpt>\n</trkseg></trk></gpx>\n';
function directory(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qtopo-projects-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
async function members(accounts){
  const alice=await accounts.accept(accounts.invite('alice'),password);
  const bob=await accounts.accept(accounts.invite('bob'),password);
  const owner=await accounts.accept(accounts.ownerInvite('owner'),password);
  return {alice,bob,owner};
}
function saveStudy(accounts,username='alice'){
  const caseId='study-00000000-0000-0000-0000-000000000001';
  const pack={datasetId:'c'.repeat(64),case:{id:caseId,kind:'endpoints',endpoints:{start:coordinate,end}}};
  const review=emptyReview({datasetId:pack.datasetId,cases:[pack.case]});
  return accounts.studies.save(username,{caseId,name:'Route study',gpx:studyGpx,
    snapshot:{entry:review.cases[caseId],routing:review.routing}},()=>pack).item;
}

test('folders persist a mixture of saved waypoints, drawn/imported GPX, and studies without copying them',async t=>{
  const dir=directory(t), accounts=createAccounts(dir);
  await members(accounts);
  const waypoint=accounts.library.save('alice',{kind:'waypoint',name:'Trailhead',point:coordinate}).item;
  const drawing=accounts.library.save('alice',{kind:'route',name:'Drawn route',gpx}).item;
  const imported=accounts.library.save('alice',{kind:'route',name:'Imported GPX',gpx}).item;
  const study=saveStudy(accounts);
  assert.ok(study);
  const projects=accounts.projects;
  const defaultProject=projects.list('alice').projects[0];
  assert.equal(defaultProject.name,'Default');
  assert.equal(defaultProject.isDefault,true);
  assert.equal(projects.list('alice').activeId,defaultProject.id);
  assert.ok(projects.list('alice').items.every(item=>item.projectId===defaultProject.id));
  assert.equal(projects.create('alice','').status,400);
  assert.equal(projects.create('alice','unwanted\u0000control').status,400);
  const rid=projects.create('alice','  Ridge project  ').project.id;
  assert.equal(projects.create('alice','ridge project').status,409);
  const alt=projects.create('alice','Alternative').project.id;
  assert.equal(projects.rename('alice',alt,'RIDGE PROJECT').status,409);
  assert.equal(projects.list('alice').activeId,alt);
  assert.equal(projects.rename('alice',defaultProject.id,'Other').status,409);
  const rows=[{kind:'waypoint',id:waypoint.id},{kind:'route',id:drawing.id},{kind:'route',id:imported.id},{kind:'study',id:study.id}];
  for(const row of rows)assert.deepEqual(projects.move('alice',{...row,projectId:rid}),{ok:true});
  assert.deepEqual(projects.move('alice',{kind:'route',id:imported.id,projectId:alt}),{ok:true});
  assert.equal(projects.list('alice').items.find(r=>r.id===imported.id).projectId,alt);
  assert.equal(projects.move('alice',{kind:'route',id:imported.id,projectId:null}).status,400);
  assert.deepEqual(projects.move('alice',{kind:'route',id:imported.id,projectId:rid}),{ok:true});
  assert.equal(projects.rename('alice',rid,'Foothills').project.name,'Foothills');
  assert.equal(projects.list('alice').items.length,4);
  assert.ok(projects.list('alice').items.every(r=>r.projectId===rid&&!('gpx' in r)&&!('snapshot' in r)));
  assert.equal(accounts.library.get('alice',imported.id).gpx,gpx);
  accounts.close();

  const reopen=createAccounts(dir);
  try{
    assert.equal(reopen.projects.list('alice').projects.find(p=>p.id===rid).name,'Foothills');
    assert.equal(reopen.projects.list('alice').items.filter(r=>r.projectId===rid).length,4);
    assert.equal(reopen.projects.list('alice').activeId,alt);
    assert.deepEqual(reopen.projects.activate('alice',rid),{ok:true,activeId:rid});
    const latest=reopen.library.save('alice',{kind:'waypoint',name:'New waypoint',point:end}).item;
    assert.equal(reopen.projects.list('alice').items.find(r=>r.id===latest.id).projectId,rid);
    assert.equal(reopen.projects.list('alice').defaultId,defaultProject.id);
    assert.equal(reopen.library.get('alice',drawing.id).gpx,gpx);
    assert.equal(reopen.studies.get('alice',study.id).id,study.id);
    assert.deepEqual(reopen.projects.move('alice',{kind:'study',id:study.id,projectId:alt}),{ok:true});
    reopen.studies.removeCase(study.caseId);
    assert.equal(reopen.projects.list('alice').items.some(r=>r.id===study.id),false);
    assert.deepEqual(reopen.projects.move('alice',{kind:'waypoint',id:waypoint.id,projectId:alt}),{ok:true});
    reopen.library.remove('alice',waypoint.id);
    assert.equal(reopen.projects.list('alice').items.some(r=>r.id===waypoint.id),false);
  }finally{reopen.close();}
});

test('users cannot move, enumerate, rename, or remove folders or items owned by another account',async t=>{
  const accounts=createAccounts(directory(t));
  try{
    await members(accounts);
    const mine=accounts.projects.create('alice','Together').project;
    const theirs=accounts.projects.create('bob','Together').project;
    const item=accounts.library.save('alice',{kind:'waypoint',name:'Private',point:coordinate}).item;
    const bobItem=accounts.library.save('bob',{kind:'waypoint',name:'Other private',point:end}).item;
    assert.equal(accounts.projects.move('alice',{kind:'route',id:item.id,projectId:mine.id}).status,404);
    assert.equal(accounts.projects.move('alice',{kind:'waypoint',id:item.id,projectId:theirs.id}).status,404);
    assert.equal(accounts.projects.move('alice',{kind:'waypoint',id:bobItem.id,projectId:mine.id}).status,404);
    assert.equal(accounts.projects.rename('alice',theirs.id,'No').status,404);
    const theirsToken=accounts.projects.list('bob').projects.find(p=>p.id===theirs.id).removalToken;
    assert.equal(accounts.projects.reviewRemoval('alice',theirs.id,theirsToken).status,404);
    assert.equal(accounts.projects.activate('alice',theirs.id).status,404);
    assert.ok(!JSON.stringify(accounts.projects.list('owner')).includes(item.id));
    assert.equal(accounts.projects.list('alice').items[0].projectId,mine.id);
    assert.equal(accounts.projects.list('bob').items[0].id,bobItem.id);
  }finally{accounts.close();}
});

test('older accounts receive a Default with all unassigned items while preserving folders and assignments',async t=>{
  const dir=directory(t), accounts=createAccounts(dir);
  await members(accounts);
  const {defaultId:aliceDefault}=accounts.projects.list('alice');
  const ridge=accounts.projects.create('alice','Ridge').project;
  const filed=accounts.library.save('alice',{kind:'waypoint',name:'Cairn',point:coordinate}).item;
  const loose=accounts.library.save('alice',{kind:'route',name:'Old GPX',gpx}).item;
  const study=saveStudy(accounts);
  const bobPoint=accounts.library.save('bob',{kind:'waypoint',name:'Other',point:end}).item;
  accounts.close();
  // Reproduce the previous schema: folders existed, but membership was
  // optional and there was no Default/active state.
  const legacy=new DatabaseSync(path.join(dir,'accounts','accounts.sqlite'));
  for(const trigger of ['user_created','library_added','study_added'])legacy.exec('DROP TRIGGER account_project_'+trigger);
  legacy.exec('DROP TABLE account_project_preferences');
  const unfile=legacy.prepare('DELETE FROM account_project_items WHERE item_id=?');
  for(const item of [loose,study,bobPoint])unfile.run(item.id);
  legacy.prepare('DELETE FROM account_projects WHERE username=?').run('bob');
  legacy.close();
  const reopen=createAccounts(dir);
  try{
    const alice=reopen.projects.list('alice');
    const bob=reopen.projects.list('bob');
    assert.equal(alice.defaultId,aliceDefault,'adopt existing Default');
    assert.equal(alice.activeId,aliceDefault);
    assert.equal(alice.items.find(item=>item.id===filed.id).projectId,ridge.id);
    for(const item of [loose,study])assert.equal(alice.items.find(row=>row.id===item.id).projectId,aliceDefault);
    assert.equal(reopen.library.get('alice',loose.id).gpx,gpx);
    assert.notEqual(bob.defaultId,aliceDefault);
    assert.equal(bob.items[0].projectId,bob.defaultId);
    assert.equal(reopen.projects.list('owner').projects[0].name,'Default');
  }finally{reopen.close();}
});

test('only current confirmed folder contents are deleted, including studies; Default is emptied and active',async t=>{
  const dir=directory(t),seed=createAccounts(dir),origin='http://127.0.0.1:8797';
  const {alice,bob}=await members(seed);
  const defaultItem=seed.library.save('alice',{kind:'waypoint',name:'Original Default item',point:coordinate}).item;
  const projectWithStudy=seed.projects.create('alice','Study project').project;
  const study=saveStudy(seed);
  const sketch=seed.library.save('alice',{kind:'route',name:'Drawn',gpx}).item;
  const demo=seed.library.copyToDemo('owner','alice',{id:sketch.id,name:'Independent demo',expectedUpdated:sketch.updated,confirmPublic:true}).item;
  const other=seed.library.save('bob',{kind:'route',name:'Bob import',gpx}).item;
  seed.close();
  const studyCalls=[];
  let ownerOfStudy=()=>null;
  let deleteStudy;
  const http=createAccountHttp({publicUrl:origin,dataDir:dir},{studies:()=>({
    ownerOfStudy:id=>ownerOfStudy(id),
    deleteOwnedStudy:(id,username)=>deleteStudy(id,username),
  })});
  const app=express();
  app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(resolve=>listener.close(resolve));http.close();});
  const root='http://127.0.0.1:'+listener.address().port+'/api/account/';
  const request=(routeName,session,body,options={})=>fetch(root+routeName,{
    headers:{...(session?{Cookie:'qtopo_local_session='+session.token}:{}),
      ...(body?{Origin:options.origin||origin,'Content-Type':'application/json'}:{}),
      ...(options.account?{'X-QTopo-Account':options.account}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
  });
  const list=session=>request('projects',session).then(res=>res.json());
  const remove=(id,token,session=alice)=>request('projects/remove',session,{id,token,confirm:true});
  const project=(model,id)=>model.projects.find(p=>p.id===id);
  assert.equal((await request('projects')).status,401);
  assert.equal((await request('projects',alice,null,{account:'bob'})).status,409);
  assert.equal((await request('projects/create',alice,{name:'bad'},{origin:'https://outside.example.test'})).status,403);
  assert.equal((await request('projects',alice)).headers.get('Cache-Control'),'no-store');
  let state=await list(alice);
  const defaultId=state.defaultId,givenToken=project(state,projectWithStudy.id).removalToken;
  assert.equal((await remove(projectWithStudy.id,givenToken,bob)).status,404);
  assert.equal((await request('projects/remove',alice,{id:projectWithStudy.id,token:givenToken})).status,400);
  assert.equal((await remove(projectWithStudy.id,givenToken)).status,409,'must verify all study ownership first');
  assert.equal((await request('library/'+sketch.id,alice)).status,200);
  assert.equal((await request('study-storage/'+study.id+'/route.gpx',alice)).status,200);
  const extra=await request('library/save',alice,{kind:'waypoint',name:'Added later',point:end}).then(res=>res.json());
  assert.equal((await remove(projectWithStudy.id,givenToken)).status,409,'stale snapshot rejected');
  assert.deepEqual(studyCalls,[]);
  state=await list(alice);
  assert.equal(state.items.find(i=>i.id===extra.item.id).projectId,projectWithStudy.id);
  ownerOfStudy=id=>id===study.caseId?'alice':null;
  deleteStudy=async(id,username)=>{
    studyCalls.push([id,username]);http.removeStudy(id);
    return {deleted:true,permanent:true,pending:false};
  };
  assert.equal((await remove(projectWithStudy.id,project(state,projectWithStudy.id).removalToken)).status,200);
  assert.deepEqual(studyCalls,[[study.caseId,'alice']]);
  state=await list(alice);
  assert.equal(state.projects.length,1);
  assert.equal(state.activeId,defaultId);
  assert.deepEqual(state.items.map(i=>i.id),[defaultItem.id]);
  assert.equal((await request('library/'+sketch.id,alice)).status,404);
  assert.equal((await request('study-storage/'+study.id+'/route.gpx',alice)).status,404);
  assert.equal((await request('demos/'+demo.id)).status,200);
  assert.deepEqual((await list(bob)).items.map(i=>i.id),[other.id]);

  const created=await request('projects/create',alice,{name:'Survivor'});
  assert.equal(created.status,201);
  const {project:survivor}=await created.json();
  const kept=await request('library/save',alice,{kind:'route',name:'Keep',gpx}).then(res=>res.json());
  const defaultToken=project(await list(alice),defaultId).removalToken;
  const reset=await remove(defaultId,defaultToken);
  assert.equal(reset.status,200);
  assert.equal((await reset.json()).reset,true);
  state=await list(alice);
  assert.equal(state.defaultId,defaultId);
  assert.equal(state.activeId,defaultId);
  assert.deepEqual(state.items.map(i=>[i.id,i.projectId]),[[kept.item.id,survivor.id]]);
  assert.equal((await request('library/'+defaultItem.id,alice)).status,404);
  assert.equal((await remove(defaultId,defaultToken)).status,409,'reset invalidates old confirmation');

  const edit={id:kept.item.id,kind:'route',name:'Renamed track',notes:'A private detail',expectedUpdated:kept.item.updated};
  assert.equal((await request('library/save',bob,edit)).status,404);
  assert.equal((await request('library/save',alice,{...edit,expectedUpdated:edit.expectedUpdated-1})).status,409);
  const edited=await request('library/save',alice,edit);
  assert.equal(edited.status,200);
  const {item}=await edited.json();
  assert.equal((await request('library/'+item.id,alice).then(r=>r.json())).item.gpx,gpx);
  const modified=(await list(alice)).items.find(row=>row.id===item.id);
  assert.equal(modified.notes,edit.notes);
  assert.equal(modified.projectId,survivor.id);
  const removeItem={id:item.id,expectedUpdated:item.updated,confirm:true};
  assert.equal((await request('library/remove',alice,{...removeItem,confirm:false})).status,400);
  assert.equal((await request('library/remove',alice,{...removeItem,expectedUpdated:kept.item.updated})).status,409);
  assert.equal((await request('library/remove',bob,removeItem)).status,404);
  assert.equal((await request('library/remove',alice,removeItem)).status,200);
  assert.deepEqual((await list(alice)).items,[]);
});


test('adding or editing items while confirmed study cleanup runs prevents unrelated deletion',async t=>{
  const accounts=createAccounts(directory(t));
  try{
    await members(accounts);
    const project=accounts.projects.create('alice','Alpine').project;
    const track=accounts.library.save('alice',{kind:'route',name:'GPX',gpx}).item;
    const study=saveStudy(accounts);
    const folder=accounts.projects.list('alice').projects.find(p=>p.id===project.id);
    const review=accounts.projects.reviewRemoval('alice',folder.id,folder.removalToken);
    accounts.studies.removeCase(study.caseId);
    const point=accounts.library.save('alice',{kind:'waypoint',name:'New',point:coordinate}).item;
    assert.equal(accounts.projects.finishRemoval('alice',review).status,409);
    assert.equal(accounts.projects.list('alice').activeId,project.id);
    assert.equal(accounts.library.get('alice',track.id).gpx,gpx);
    assert.deepEqual(accounts.library.get('alice',point.id).point,coordinate);
    const current=accounts.projects.list('alice').projects.find(p=>p.id===project.id);
    const second=accounts.projects.reviewRemoval('alice',current.id,current.removalToken);
    const edited=accounts.library.save('alice',{id:track.id,kind:'route',name:'New title'}).item;
    assert.ok(edited.updated>track.updated);
    assert.equal(accounts.projects.finishRemoval('alice',second).status,409);
    assert.equal(accounts.library.get('alice',track.id).name,'New title');
  }finally{accounts.close();}
});


test('project interactive map links preserve normal and modified browser navigation',async()=>{
  const previous=globalThis.document;
  globalThis.document={querySelector:()=>null};
  let module;
  try{module=await import('../public/account-projects.mjs');}
  finally{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;}
  const {projectLinkAction,projectWaypointCoordinates}=module;
  const calls=[];
  const handle=(...args)=>calls.push(args);
  const click={button:0,preventDefault(){this.defaultPrevented=true;}};
  for(const flags of [{button:1},{ctrlKey:true},{metaKey:true},{shiftKey:true},{altKey:true},{defaultPrevented:true}]){
    const event={...click,...flags};
    assert.equal(projectLinkAction(event,handle,'test-item'),false);
  }
  assert.equal(projectLinkAction({...click},undefined,'test-item'),false);
  assert.deepEqual(calls,[]);
  assert.equal(projectLinkAction(click,handle,'test-route','saved'),true);
  assert.equal(click.defaultPrevented,true);
  assert.deepEqual(calls,[['test-route','saved']]);
  assert.deepEqual(projectWaypointCoordinates('-28.451438295, +152.545342343'),[152.545342343,-28.451438295]);
  for(const point of ['','1','-86, 152','-28, 181','Infinity, 152','-28, 0xff','-28,,152'])
    assert.throws(()=>projectWaypointCoordinates(point));
});

test('opening an assigned own route or study activates its current project without accepting other items or accounts',async t=>{
  const dir=directory(t),seed=createAccounts(dir),origin='http://127.0.0.1:8797';
  const {alice,bob,owner}=await members(seed);
  const defaultId=seed.projects.list('alice').defaultId;
  const routeProject=seed.projects.create('alice','Imported routes').activeId;
  const route=seed.library.save('alice',{kind:'route',name:'Imported',gpx}).item;
  const point=seed.library.save('alice',{kind:'waypoint',name:'Trailhead',point:coordinate}).item;
  const studyProject=seed.projects.create('alice','Prepared studies').activeId;
  const study=saveStudy(seed);
  const unassigned=seed.library.save('alice',{kind:'route',name:'Legacy',gpx}).item;
  const publicDemo=seed.library.copyToDemo('owner','alice',{id:route.id,name:'Public demo',expectedUpdated:route.updated,confirmPublic:true}).item;
  seed.projects.activate('alice',defaultId);
  seed.close();
  const http=createAccountHttp({publicUrl:origin,dataDir:dir});
  // Model a record with no project after migration has finished. Opening it
  // should be a no-op, not silently assign it to the viewer’s current folder.
  const raw=new DatabaseSync(path.join(dir,'accounts','accounts.sqlite'));
  raw.prepare('DELETE FROM account_project_items WHERE item_id=?').run(unassigned.id);
  raw.close();
  const app=express();
  app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(resolve=>listener.close(resolve));http.close();});
  const root='http://127.0.0.1:'+listener.address().port+'/api/account/projects';
  const headers=session=>session?{Cookie:'qtopo_local_session='+session.token}:{};
  const activate=(session,username,body,requestOrigin=origin)=>fetch(root+'/activate-item',{
    method:'POST',headers:{...headers(session),...(username?{'X-QTopo-Account':username}:{}),Origin:requestOrigin,'Content-Type':'application/json'},
    body:JSON.stringify(body),
  });
  const list=session=>fetch(root,{headers:headers(session)}).then(r=>r.json());
  const ownRoute={kind:'route',id:route.id},ownStudy={kind:'study',id:study.id};
  assert.equal((await activate(null,'alice',ownRoute)).status,401);
  assert.equal((await activate(alice,'',ownRoute)).status,409);
  assert.equal((await activate(bob,'alice',ownRoute)).status,409);
  assert.equal((await activate(alice,'alice',ownRoute,'https://other.example.test')).status,403);
  for(const body of [{kind:'waypoint',id:point.id},{kind:'route',caseId:study.caseId},
    {kind:'study',id:study.id,caseId:study.caseId},{kind:'study',caseId:'../routing'}])
    assert.equal((await activate(alice,'alice',body)).status,400);
  for(const [session,username,body]of [
    [bob,'bob',ownRoute],[bob,'bob',ownStudy],[owner,'owner',{kind:'study',caseId:study.caseId}],
    [alice,'alice',{kind:'route',id:publicDemo.id}],[alice,'alice',{kind:'study',caseId:'public-demo'}],
    [alice,'alice',{kind:'route',id:unassigned.id}],[alice,'alice',{kind:'route',id:point.id}],
  ]){
    const missing=await activate(session,username,body);
    assert.equal(missing.status,404);
    assert.deepEqual(await missing.json(),{error:'Saved item not found.'});
  }
  assert.equal((await list(alice)).activeId,defaultId);
  for(const session of [bob,owner]){
    const state=await list(session);
    assert.equal(state.activeId,state.defaultId);
  }
  for(const [body,activeId]of [[ownRoute,routeProject],[ownStudy,studyProject],[ownRoute,routeProject],
    [{kind:'study',caseId:study.caseId},studyProject],[{kind:'study',caseId:study.caseId},studyProject]]){
    const success=await activate(alice,'alice',body);
    assert.equal(success.status,200);
    assert.deepEqual(await success.json(),{activeId});
    assert.equal((await list(alice)).activeId,activeId);
  }
  const move=await fetch(root+'/move',{method:'POST',
    headers:{...headers(alice),Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({...ownRoute,projectId:defaultId})});
  assert.equal(move.status,200);
  assert.deepEqual(await activate(alice,'alice',ownRoute).then(r=>r.json()),{activeId:defaultId},'uses latest assignment');
});

test('an imported study keeps the confirmed project across an active-project change and respects later moves',async t=>{
  const accounts=createAccounts(directory(t));t.after(()=>accounts.close());await members(accounts);
  const projects=accounts.projects,active=projects.list('alice').activeId;
  const target=projects.create('alice','From another server',{makeActive:false}).project;
  assert.equal(projects.list('alice').activeId,active,'creating an import destination does not change the current project');
  const later=projects.create('alice','Other work').project;
  const caseId='study-00000000-0000-0000-0000-000000000010';
  const pack={datasetId:'d'.repeat(64),importProjectId:target.id,case:{id:caseId,kind:'endpoints',endpoints:{start:coordinate,end}}};
  const review=emptyReview({datasetId:pack.datasetId,cases:[pack.case]});
  const body={caseId,name:'Imported study',snapshot:{entry:review.cases[caseId],routing:review.routing}};
  assert.equal(projects.activateItem('alice',{kind:'study',caseId}).status,404,'prepared terrain is not yet a project item');
  const {item}=accounts.studies.save('alice',body,()=>pack);
  assert.equal(projects.list('alice').items.find(p=>p.id===item.id).projectId,target.id);
  assert.equal(projects.list('alice').activeId,later.id,'saving alone does not steal the active project');
  assert.deepEqual(projects.activateItem('alice',{kind:'study',caseId}),{activeId:target.id});
  assert.equal(projects.list('alice').activeId,target.id,'opening selects the confirmed project after saving');
  projects.move('alice',{kind:'study',id:item.id,projectId:later.id});
  const updated=accounts.studies.save('alice',{...body,id:item.id,expectedUpdated:item.updated},()=>pack);
  assert.ok(updated.item);
  assert.equal(projects.list('alice').items.find(p=>p.id===item.id).projectId,later.id,'autosave never undoes a manual move');
});
