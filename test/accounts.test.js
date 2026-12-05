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
