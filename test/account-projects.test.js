'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const express=require('express');
const {createAccounts}=require('../lib/accounts');
const {createAccountHttp}=require('../lib/account-http');
const {emptyReview}=require('../tools/route-review/core.mjs');

const password='example project folder passphrase only';
const gpx='<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>imported references</name><trkseg><trkpt lat="-28" lon="152"/><trkpt lat="-28.01" lon="152.01"/></trkseg></trk></gpx>';
const coordinate=[152,-28],end=[152.01,-28.01];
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
  return accounts.studies.save(username,{caseId,name:'Route study',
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
  assert.equal(projects.create('alice','').status,400);
  assert.equal(projects.create('alice','unwanted\u0000control').status,400);
  const rid=projects.create('alice','  Ridge project  ').project.id;
  assert.equal(projects.create('alice','ridge project').status,409);
  const alt=projects.create('alice','Alternative').project.id;
  assert.equal(projects.rename('alice',alt,'RIDGE PROJECT').status,409);
  const rows=[{kind:'waypoint',id:waypoint.id},{kind:'route',id:drawing.id},{kind:'route',id:imported.id},{kind:'study',id:study.id}];
  for(const row of rows)assert.deepEqual(projects.move('alice',{...row,projectId:rid}),{ok:true});
  assert.deepEqual(projects.move('alice',{kind:'route',id:imported.id,projectId:alt}),{ok:true});
  assert.equal(projects.list('alice').items.find(r=>r.id===imported.id).projectId,alt);
  assert.deepEqual(projects.move('alice',{kind:'route',id:imported.id,projectId:null}),{ok:true});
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
    assert.deepEqual(reopen.projects.remove('alice',rid),{ok:true});
    assert.ok(reopen.projects.list('alice').items.every(r=>r.projectId===null));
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
    assert.equal(accounts.projects.remove('alice',theirs.id).status,404);
    assert.ok(!JSON.stringify(accounts.projects.list('owner')).includes(item.id));
    assert.equal(accounts.projects.list('alice').items[0].projectId,null);
    assert.equal(accounts.projects.list('bob').items[0].id,bobItem.id);
  }finally{accounts.close();}
});

test('project HTTP endpoints enforce session and request origin and keep folder deletion non-destructive',async t=>{
  const dir=directory(t),seed=createAccounts(dir),origin='http://127.0.0.1:8797';
  const {alice,bob}=await members(seed);
  const route=seed.library.save('alice',{kind:'route',name:'Import',gpx}).item;
  seed.close();
  const http=createAccountHttp({publicUrl:origin,dataDir:dir});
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
  assert.equal((await request('projects')).status,401);
  assert.equal((await request('projects',alice,null,{account:'bob'})).status,409);
  assert.equal((await request('projects/create',alice,{name:'bad'},{origin:'https://outside.example.test'})).status,403);
  const created=await request('projects/create',alice,{name:'Spring project'});
  assert.equal(created.status,201);
  const {project}=await created.json();
  const payload={kind:'route',id:route.id,projectId:project.id};
  assert.equal((await request('projects/move',bob,payload)).status,404);
  assert.equal((await request('projects/move',alice,payload)).status,200);
  const listed=await request('projects',alice);
  assert.equal(listed.headers.get('Cache-Control'),'no-store');
  assert.equal((await listed.json()).items[0].projectId,project.id);
  assert.equal((await request('projects',bob).then(r=>r.json())).items.length,0);
  assert.equal((await request('projects/remove',alice,{id:project.id})).status,400);
  assert.equal((await request('projects/remove',alice,{id:project.id,confirm:true})).status,200);
  assert.equal((await request('projects',alice).then(r=>r.json())).items[0].projectId,null);
  assert.equal((await request('library/'+route.id,alice).then(r=>r.json())).item.gpx,gpx);
});
