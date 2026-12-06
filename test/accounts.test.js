'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const express=require('express');
const {createAccounts}=require('../lib/accounts');
const {createAccountHttp,accountOrigin}=require('../lib/account-http');
const directory=t=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'qtopo-accounts-'));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  return d;
};

test('invites expire, can only be used once, and reset revokes previous sessions',async t=>{
  let time=Date.now();
  const store=createAccounts(directory(t),{now:()=>time});
  try{
    const expired=store.invite('MapMaker');
    time+=3*86400000;
    assert.equal(await store.accept(expired,'test password only'),null);
    const code=store.invite('MapMaker');
    const session=await store.accept(code,'test password only');
    assert.equal(session.username,'mapmaker');
    assert.equal(store.session(session.token),'mapmaker');
    assert.equal(await store.accept(code,'test password only'),null);
    assert.equal(await store.login('mapmaker','incorrect password'),null);
    assert.equal((await store.login('MapMaker','test password only')).username,'mapmaker');
    const reset=store.invite('MapMaker');
    const fresh=await store.accept(reset,'new sample password');
    assert.equal(store.session(session.token),null);
    store.revoke('MapMaker');
    assert.equal(store.session(fresh.token),null);
  }finally{store.close();}
});

test('request access saves privately even without a relay and retries failed notification',t=>{
  let time=Date.now();
  const root=directory(t),store=createAccounts(root,{now:()=>time});
  try{
    assert.equal(store.request('mapper','mapper@example.test'),true);
    assert.equal(store.request('mapper','mapper@example.test'),true);
    assert.equal(store.requests().length,1);
    const mail=store.claimMail();
    assert.equal(mail.email,'mapper@example.test');
    assert.equal(store.claimMail(),undefined);
    time+=3*60000;
    assert.equal(store.claimMail().id,mail.id);
    store.finishMail(mail.id);
    assert.ok(store.requests()[0].notified);
    assert.equal(store.claimMail(),undefined);
    assert.equal(fs.statSync(path.join(root,'accounts')).mode&0o777,0o700);
  }finally{store.close();}
});

test('optional account HTTP sends owner notification and safely signs users in and out',async t=>{
  const dataDir=directory(t),origin='http://127.0.0.1:8797',sent=[];
  const store=createAccounts(dataDir),token=store.invite('brogan-test');store.close();
  const http=createAccountHttp({publicUrl:origin,dataDir},{mailer:{async sendRequest(r){sent.push([r.username,r.email]);}}});
  const app=express();app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const l=app.listen(0,'127.0.0.1',()=>resolve(l));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));http.close();});
  const base='http://127.0.0.1:'+listener.address().port+'/api/account/';
  const post=(path,body,headers={})=>fetch(base+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  assert.deepEqual(await(await fetch(base+'session')).json(),{enabled:true,username:null});
  assert.equal((await post('request',{username:'requester',email:'requester@example.test'},{Origin:'https://other.example.test'})).status,403);
  assert.equal((await post('request',{username:'requester',email:'requester@example.test'})).status,202);
  assert.equal((await post('request',{username:'requester',email:'requester@example.test'})).status,202);
  assert.deepEqual(sent,[['requester','requester@example.test']]);
  const accepted=await post('invite',{token,password:'sample password not real'});
  assert.equal(accepted.status,200);
  const set=accepted.headers.get('set-cookie');assert.match(set,/HttpOnly/i);assert.match(set,/SameSite=Lax/i);
  const cookie=set.split(';')[0];
  assert.deepEqual(await(await fetch(base+'session',{headers:{Cookie:cookie}})).json(),{enabled:true,username:'brogan-test'});
  assert.equal((await post('logout',{}, {Cookie:cookie})).status,200);
  assert.equal((await(await fetch(base+'session',{headers:{Cookie:cookie}})).json()).username,null);
});

test('hosted account origins require HTTPS and disallow URL paths and public HTTP',()=>{
  assert.equal(accountOrigin('https://qtopo.example.test').protocol,'https:');
  for(const v of ['http://example.test','https://example.test/subpath','https://user@example.test',''])
    assert.throws(()=>accountOrigin(v));
});

test('only the bootstrapped owner can view signup requests or change accounts',async t=>{
  const dataDir=directory(t),origin='http://127.0.0.1:8797';
  let now=Date.now();
  const store=createAccounts(dataDir,{now:()=>now});
  const member=store.invite('mapfriend');
  const expired=store.ownerInvite('brogan');
  now+=31*60000;
  assert.equal(await store.accept(expired,'owner test password'),null);
  assert.throws(()=>store.ownerInvite('mapfriend'),/already configured/);
  assert.throws(()=>store.invite('brogan'),/Owner recovery/);
  const owner=store.ownerInvite('brogan');
  assert.equal(store.request('newmapper','test@example.test'),true);
  store.close();

  const http=createAccountHttp({publicUrl:origin,dataDir});
  const app=express();
  app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const l=app.listen(0,'127.0.0.1',()=>resolve(l));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));http.close();});
  const base='http://127.0.0.1:'+listener.address().port+'/api/account/';
  const get=(p,cookie)=>fetch(base+p,{headers:cookie?{Cookie:cookie}:{}});
  const post=(p,body,cookie,requestOrigin=origin)=>fetch(base+p,{method:'POST',headers:{Origin:requestOrigin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});
  const cookieFrom=res=>res.headers.get('set-cookie').split(';')[0];
  assert.equal((await get('admin')).status,401);
  assert.equal((await post('admin/invite',{username:'testfriend'})).status,401);
  const memberSession=await post('invite',{token:member,password:'member test password'});
  const memberCookie=cookieFrom(memberSession);
  assert.deepEqual(await memberSession.json(),{username:'mapfriend'});
  assert.equal((await get('admin',memberCookie)).status,403);
  assert.equal((await post('admin/dismiss',{id:1},memberCookie)).status,403);

  const accepted=await post('invite',{token:owner,password:'owner test password'});
  const ownerCookie=cookieFrom(accepted);
  assert.deepEqual(await accepted.json(),{username:'brogan',admin:true});
  assert.equal((await post('invite',{token:owner,password:'owner test password'})).status,400);
  assert.equal((await get('session',ownerCookie).then(r=>r.json())).admin,true);
  const response=await get('admin',ownerCookie);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const list=await response.json();
  assert.equal(list.requests[0].email,'test@example.test');
  assert.deepEqual(list.users,[
    {username:'brogan',disabled:0,admin:true,studyStorage:{limitBytes:null,overrideBytes:null}},
    {username:'mapfriend',disabled:0,admin:false,studyStorage:{limitBytes:5*1024**3,overrideBytes:null}},
  ]);
  assert.equal((await post('admin/study-cache-limit',{username:'mapfriend',limitGiB:0},memberCookie)).status,403);
  assert.equal((await post('admin/study-cache-limit',{username:'brogan',limitGiB:0},ownerCookie)).status,400);
  assert.equal((await post('admin/study-cache-limit',{username:'mapfriend',limitGiB:-1},ownerCookie)).status,400);
  assert.equal((await post('admin/study-cache-limit',{username:'mapfriend',limitGiB:0},ownerCookie)).status,200);
  assert.deepEqual(await get('study-storage',memberCookie).then(r=>r.json()),{items:[],usedBytes:0,limitBytes:0,cacheBytes:0,rawStudyBytes:0,libraryBytes:0,studyDataBytes:0});
  assert.equal((await post('admin/study-cache-limit',{username:'mapfriend',limitGiB:null},ownerCookie)).status,200);
  assert.equal((await get('study-storage',memberCookie).then(r=>r.json())).limitBytes,5*1024**3);
  assert.equal((await post('admin/invite',{username:'newmapper'},ownerCookie,'https://external.example.test')).status,403);
  assert.equal((await post('admin/invite',{username:'brogan'},ownerCookie)).status,400);
  assert.equal((await post('admin/revoke',{username:'brogan'},ownerCookie)).status,400);
  const invite=await post('admin/invite',{username:'newmapper'},ownerCookie);
  assert.match((await invite.json()).inviteUrl,/^http:\/\/127\.0\.0\.1:8797\/account\/#invite=[A-Za-z0-9_-]{43}$/);
  assert.equal((await post('admin/cancel',{username:'newmapper'},ownerCookie)).status,200);
  assert.equal((await post('admin/dismiss',{id:list.requests[0].id},ownerCookie)).status,200);
  assert.equal((await post('admin/revoke',{username:'mapfriend'},ownerCookie)).status,200);
  assert.deepEqual(await get('session',memberCookie).then(r=>r.json()),{enabled:true,username:null});
  const updated=await get('admin',ownerCookie).then(r=>r.json());
  assert.equal(updated.requests.length,0);
  assert.equal(updated.invites.length,0);
  assert.equal(updated.users.find(x=>x.username==='mapfriend').disabled,1);
});

test('signed-in password change checks current password and rotates all sessions and reset links',async t=>{
  const dataDir=directory(t),origin='http://127.0.0.1:8797';
  const store=createAccounts(dataDir);
  const owner='brogan-test';
  const oldPassword='previous owner password',newPassword='next owner password';
  const first=await store.accept(store.ownerInvite(owner),oldPassword);
  const second=await store.login(owner,oldPassword);
  const reset=store.ownerInvite(owner);
  store.close();
  const http=createAccountHttp({publicUrl:origin,dataDir});
  const app=express();
  app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const l=app.listen(0,'127.0.0.1',()=>resolve(l));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));http.close();});
  const base='http://127.0.0.1:'+listener.address().port+'/api/account/';
  const cookie=s=>'qtopo_local_session='+s.token;
  const post=(path,body,session)=>fetch(base+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(session?{Cookie:cookie(session)}:{})},body:JSON.stringify(body)});
  const body={currentPassword:oldPassword,newPassword};
  assert.equal((await post('password',body)).status,401);
  assert.equal((await post('password',{...body,currentPassword:'wrong owner password'},first)).status,403);
  assert.equal((await post('password',{...body,newPassword:'short'},first)).status,400);
  const changed=await post('password',body,first);
  assert.equal(changed.status,200);
  assert.deepEqual(await changed.json(),{username:owner,admin:true});
  const fresh=changed.headers.get('set-cookie').split(';')[0];
  for(const session of [first,second]){
    assert.equal((await fetch(base+'session',{headers:{Cookie:cookie(session)}}).then(r=>r.json())).username,null);
  }
  assert.equal((await fetch(base+'session',{headers:{Cookie:fresh}}).then(r=>r.json())).admin,true);
  assert.equal((await post('login',{username:owner,password:oldPassword})).status,401);
  assert.equal((await post('login',{username:owner,password:newPassword})).status,200);
  assert.equal((await post('invite',{token:reset,password:'unused reset password'})).status,400);
});

test('saved route snapshots and waypoint pins are private to each authenticated account, including against another owner',async t=>{
  const dataDir=directory(t),origin='http://127.0.0.1:8797';
  const store=createAccounts(dataDir);
  const member=await store.accept(store.invite('mapper'),'member test password');
  const owner=await store.accept(store.ownerInvite('brogan-test'),'owner test password');
  store.close();
  const http=createAccountHttp({publicUrl:origin,dataDir});
  const app=express();
  app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const l=app.listen(0,'127.0.0.1',()=>resolve(l));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));http.close();});
  const base='http://127.0.0.1:'+listener.address().port+'/api/account/library';
  const cookie=s=>s?{Cookie:'qtopo_local_session='+s.token}:{};
  const get=(path='',s)=>fetch(base+path,{headers:cookie(s)});
  const post=(path,body,s,from=origin)=>fetch(base+path,{method:'POST',headers:{Origin:from,'Content-Type':'application/json',...cookie(s)},body:JSON.stringify(body)});
  assert.equal((await get()).status,401);
  const pin={kind:'waypoint',name:'Creek camp',notes:'North side',point:[152.69,-28.28]};
  assert.equal((await post('/save',pin,member,'https://another.example.test')).status,403);
  assert.equal((await post('/save',{...pin,point:[152,-90]},member)).status,400);
  const created=(await post('/save',pin,member).then(r=>r.json())).item;
  assert.deepEqual(created.point,pin.point);
  const gpx='<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="-28" lon="152"/><trkpt lat="-29" lon="152"/></trkseg></trk></gpx>';
  assert.equal((await post('/save',{kind:'route',name:'bad',gpx:'<!DOCTYPE gpx>'+gpx},member)).status,400);
  const route=(await post('/save',{kind:'route',name:'Ridge route',gpx},member).then(r=>r.json())).item;
  assert.equal((await get('',member)).headers.get('cache-control'),'no-store');
  const items=(await get('',member).then(r=>r.json())).items;
  assert.equal(items.length,2);
  assert.equal(items.some(x=>x.gpx),false);
  assert.equal((await get('/'+route.id,member).then(r=>r.json())).item.gpx,gpx);
  assert.deepEqual(await get('',owner).then(r=>r.json()),{items:[]});
  assert.equal((await get('/'+route.id,owner)).status,404);
  assert.equal((await post('/save',{...pin,id:created.id},owner)).status,404);
  assert.equal((await post('/remove',{id:created.id},owner)).status,404);
  assert.equal((await post('/save',{kind:'route',id:route.id,name:'New title'},member)).status,200);
  assert.equal((await get('/'+route.id,member).then(r=>r.json())).item.gpx,gpx);
  assert.equal((await post('/remove',{id:route.id},member)).status,200);
  assert.equal((await get('/'+route.id,member)).status,404);
});

test('demo cache usage is available only to the account administrator',async t=>{
  const dataDir=directory(t),origin='http://127.0.0.1:8797';
  const store=createAccounts(dataDir);
  const member=await store.accept(store.invite('mapper'),'member test password');
  const owner=await store.accept(store.ownerInvite('brogan-test'),'owner test password');
  store.close();
  const demo={id:'jacobsen',title:'Jacobsen Glacier Access',preparedBytes:2048};
  const http=createAccountHttp({publicUrl:origin,dataDir},{
    studies:()=>({demoStudies:()=>[demo]}),
    cachePins:()=>({publicUsage(ids){assert.deepEqual(ids,['jacobsen']);return {usedBytes:128,studies:[{id:'jacobsen',bytes:128}]};}}),
  });
  const app=express();app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const l=app.listen(0,'127.0.0.1',()=>resolve(l));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));http.close();});
  const url='http://127.0.0.1:'+listener.address().port+'/api/account/admin/demo-storage';
  const get=s=>fetch(url,{headers:s?{Cookie:'qtopo_local_session='+s.token}:{}});
  assert.equal((await get()).status,401);
  assert.equal((await get(member)).status,403);
  const response=await get(owner);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  assert.deepEqual(await response.json(),{usedBytes:128,items:[{...demo,bytes:128}]});
});

test('admin GPX deletion confirms owner and revision without deleting a public demo copy',async t=>{
  const dataDir=directory(t),origin='http://127.0.0.1:8797';
  const store=createAccounts(dataDir);
  const member=await store.accept(store.invite('mapper'),'member test password');
  const owner=await store.accept(store.ownerInvite('brogan-test'),'owner test password');
  const gpx='<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="-28" lon="152"/><trkpt lat="-29" lon="152"/></trkseg></trk></gpx>';
  const route=store.library.save('mapper',{kind:'route',name:'Route',gpx}).item;
  const demo=store.library.copyToDemo('brogan-test','mapper',{id:route.id,expectedUpdated:route.updated,name:'Demo route',confirmPublic:true}).item;
  assert.ok(demo);
  const waypoint=store.library.save('mapper',{kind:'waypoint',name:'Camp',point:[152,-28]}).item;
  const http=createAccountHttp({publicUrl:origin,dataDir});
  const app=express();app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const l=app.listen(0,'127.0.0.1',()=>resolve(l));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));http.close();store.close();});
  const url='http://127.0.0.1:'+listener.address().port+'/api/account/admin/library-delete-route';
  const post=(s,overrides={})=>fetch(url,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:'qtopo_local_session='+s.token},body:JSON.stringify({username:'mapper',id:route.id,expectedUpdated:route.updated,confirm:true,...overrides})});
  assert.equal((await post(member)).status,403);
  assert.equal((await post(owner,{username:'brogan-test'})).status,404);
  assert.equal((await post(owner,{confirm:false})).status,400);
  assert.equal((await post(owner,{expectedUpdated:route.updated-1})).status,409);
  assert.equal((await post(owner,{id:waypoint.id,expectedUpdated:waypoint.updated})).status,404);
  assert.equal((await post(owner)).status,200);
  assert.equal(store.library.get('mapper',route.id),null);
  assert.ok(store.library.getDemo(demo.id));
  assert.equal(store.library.adminHistory()[0].action,'GPX snapshot deleted');
});
