'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const express=require('express');
const {createAccounts}=require('../lib/accounts');
const {createAccountHttp}=require('../lib/account-http');
const password='sample passphrase only';
function directory(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qtopo-registration-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('registration waits for proof, respects reserved usernames and consumes only a valid token',async t=>{
  let now=Date.now();
  const store=createAccounts(directory(t),{now:()=>now});
  try{
    const address='Mapper@example.test';
    const owner=store.ownerInvite('mapadmin');
    const invited=store.invite('inviteduser');
    const first=store.beginRegistration(address);
    assert.equal(first.email,'mapper@example.test');
    assert.equal(store.beginRegistration(address),null);
    assert.equal(store.overview().users.length,0);
    assert.equal(await store.accept(first.token,password),null);
    assert.equal(await store.verifyRegistration(owner,'mapper',password),null);
    assert.equal(await store.verifyRegistration(invited,'mapper',password),null);
    assert.deepEqual(await store.verifyRegistration(first.token,'MapAdmin',password),{nameUnavailable:true});
    assert.deepEqual(await store.verifyRegistration(first.token,'InvitedUser',password),{nameUnavailable:true});
    assert.equal(await store.verifyRegistration(first.token,'mapmaker','too short'),null);
    now+=6*60000;
    const later=store.beginRegistration(address);
    assert.notEqual(later.token,first.token);
    const results=await Promise.all([
      store.verifyRegistration(first.token,'mapmaker',password),
      store.verifyRegistration(later.token,'differentname',password),
    ]);
    const sessions=results.filter(Boolean);
    assert.equal(sessions.length,1);
    assert.equal(store.session(sessions[0].token),sessions[0].username);
    assert.equal(store.isOwner(sessions[0].username),false);
    assert.equal(store.beginRegistration(address),null);
    assert.equal(await store.verifyRegistration(first.token,'anothername',password),null);
    const expired=store.beginRegistration('expired@example.test');
    now+=3600000;
    assert.equal(await store.verifyRegistration(expired.token,'expireduser',password),null);
    assert.equal((await store.login(sessions[0].username,password)).username,sessions[0].username);
  }finally{store.close();}
});

test('registration delivery budgets persist across restart and prevent unbounded mail',t=>{
  let now=Date.now();
  const config={now:()=>now},dir=directory(t);
  let store=createAccounts(dir,config);
  try{
    for(let i=0;i<4;i++){assert.ok(store.beginRegistration('same@example.test'));now+=5*60000;}
    store.close();
    store=createAccounts(dir,config);
    assert.equal(store.beginRegistration('same@example.test'),null);
    for(let i=0;i<26;i++)assert.ok(store.beginRegistration('mapper'+i+'@example.test'));
    assert.equal(store.beginRegistration('another@example.test'),null);
    now+=3600000;
    assert.ok(store.beginRegistration('another@example.test'));
  }finally{store.close();}
});

test('registration HTTP is scanner-safe, CSRF-guarded and uses the established session cookie',async t=>{
  const origin='http://127.0.0.1:8797',sent=[];
  const http=createAccountHttp({publicUrl:origin,dataDir:directory(t)},{mailer:{async sendVerification(mail){sent.push(mail);}}});
  const app=express();app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const l=app.listen(0,'127.0.0.1',()=>resolve(l));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));http.close();});
  const base='http://127.0.0.1:'+listener.address().port+'/api/account/';
  const post=(route,body,from=origin)=>fetch(base+route,{method:'POST',headers:{Origin:from,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const session=()=>fetch(base+'session').then(r=>r.json());
  assert.deepEqual(await session(),{enabled:true,registrationEnabled:true,username:null});
  assert.equal((await post('register',{email:'opener@example.test'},'https://external.example.test')).status,403);
  assert.equal((await post('register',{email:'opener@example.test,another@example.test'})).status,400);
  assert.equal((await post('register',{email:'opener@example.test'})).status,400);
  assert.equal(sent.length,0);
  const reply=await post('register',{email:'Opener@example.test',confirm:true});
  assert.equal(reply.status,202);
  const pending=await reply.json();
  assert.equal(pending.resendAfterSeconds,300);
  assert.ok(!JSON.stringify(pending).includes('opener@example.test'));
  assert.equal(sent[0].email,'opener@example.test');
  assert.ok(!JSON.stringify(pending).includes(sent[0].token));
  assert.equal((await post('login',{username:'newmapper',password})).status,401);
  assert.deepEqual(await post('register',{email:'opener@EXAMPLE.test',confirm:true}).then(r=>r.json()),pending);
  assert.equal(sent.length,1);
  assert.equal((await fetch(base+'verify-registration?token='+sent[0].token)).status,405);
  const body={token:sent[0].token,username:'newmapper',password};
  assert.equal((await post('verify-registration',body,'https://external.example.test')).status,403);
  const verified=await post('verify-registration',body);
  assert.equal(verified.status,200);
  assert.deepEqual(await verified.json(),{username:'newmapper'});
  const cookie=verified.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly/i);assert.match(cookie,/SameSite=Lax/i);
  const signedIn=await fetch(base+'session',{headers:{Cookie:cookie.split(';')[0]}}).then(r=>r.json());
  assert.equal(signedIn.username,'newmapper');
  assert.equal((await post('verify-registration',body)).status,400);
  assert.deepEqual(await post('register',{email:'opener@EXAMPLE.test',confirm:true}).then(r=>r.json()),pending);
  assert.equal(sent.length,1);
});

test('email invitations expire after 48 hours and can be cancelled across restarts',async t=>{
  let now=Date.now();
  const dir=directory(t), config={now:()=>now};
  let store=createAccounts(dir,config);
  try{
    const first=store.beginEmailInvite('Friendly@example.test');
    assert.equal(first.email,'friendly@example.test');
    assert.equal(first.expires,now+48*3600000);
    assert.equal(store.beginEmailInvite(first.email).status,409);
    store.close();
    store=createAccounts(dir,config);
    assert.deepEqual(store.overview().emailInvites.map(r=>({...r})),[{email:first.email,expires:first.expires}]);
    store.cancelEmailInvite(first.email);
    assert.equal(await store.verifyRegistration(first.token,'friendly',password),null);
    const second=store.beginEmailInvite(first.email);
    assert.notEqual(second.token,first.token);
    store.discardEmailInvite(first.token);
    assert.equal(store.overview().emailInvites.length,1);
    now+=48*3600000;
    assert.equal(await store.verifyRegistration(second.token,'friendly',password),null);
  }finally{store.close();}
});

test('only the owner can send email invitations and a successful recipient chooses their username',async t=>{
  const origin='http://127.0.0.1:8797',sent=[];
  let fail=true;
  const dataDir=directory(t),store=createAccounts(dataDir);
  const owner=await store.accept(store.ownerInvite('mapadmin'),password);
  const member=await store.accept(store.invite('otheruser'),password);
  t.after(()=>store.close());
  const http=createAccountHttp({publicUrl:origin,dataDir},{mailer:{
    async sendInvitation(mail){sent.push(mail);if(fail)throw new Error('SMTP details must stay private');},
  }});
  const app=express();app.use('/api/account',http.router);
  const listener=await new Promise(resolve=>{const l=app.listen(0,'127.0.0.1',()=>resolve(l));});
  t.after(async()=>{listener.closeAllConnections();await new Promise(r=>listener.close(r));http.close();});
  const base='http://127.0.0.1:'+listener.address().port+'/api/account/';
  const cookie=s=>({Cookie:'qtopo_local_session='+s.token});
  const post=(route,body,s,from=origin)=>fetch(base+route,{method:'POST',headers:{Origin:from,'Content-Type':'application/json',...(s?cookie(s):{})},body:JSON.stringify(body)});
  const email='Invitee@example.test';
  assert.equal((await post('admin/invite-email',{email})).status,401);
  assert.equal((await post('admin/invite-email',{email},member)).status,403);
  assert.equal((await post('admin/invite-email',{email},owner,'https://elsewhere.example.test')).status,403);
  assert.equal((await post('admin/invite-email',{email:'alice@example.test,bob@example.test'},owner)).status,400);
  assert.equal(sent.length,0);
  const failure=await post('admin/invite-email',{email},owner);
  assert.equal(failure.status,502);
  assert.doesNotMatch(await failure.text(),/SMTP details/);
  assert.equal(store.overview().emailInvites.length,0);
  assert.equal(await store.verifyRegistration(sent[0].token,'faileduser',password),null);
  fail=false;
  const success=await post('admin/invite-email',{email},owner);
  assert.equal(success.status,201);
  assert.deepEqual(await success.json(),{email:'invitee@example.test',expires:sent[1].expires});
  assert.equal((await post('admin/invite-email',{email},owner)).status,409);
  assert.equal(sent.length,2);
  const invite={token:sent[1].token,username:'chosenname',password};
  assert.equal((await fetch(base+'verify-registration?token='+invite.token)).status,405);
  const accepted=await post('verify-registration',invite);
  assert.equal(accepted.status,200);
  assert.deepEqual(await accepted.json(),{username:'chosenname'});
  assert.match(accepted.headers.get('set-cookie'),/HttpOnly/i);
  assert.equal((await post('verify-registration',invite)).status,400);
  assert.equal((await post('admin/invite-email',{email},owner)).status,409);
  assert.equal(store.overview().emailInvites.length,0);
});
