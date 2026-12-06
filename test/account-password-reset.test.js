'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const {createAccounts}=require('../lib/accounts');
const {createAccountHttp}=require('../lib/account-http');
const {createAccountMailer}=require('../lib/account-mail');
const express=require('express');

const original='Old example passphrase',replacement='New example passphrase';
const addr='hiker@example.test';
function directory(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qtopo-password-reset-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
async function verified(store,email=addr,username='hiker'){
  const signup=store.beginRegistration(email);
  return store.verifyRegistration(signup.token,username,original);
}
const hash=value=>createHash('sha256').update(value).digest('hex');

test('reset tokens are hashed, expire, and atomically revoke every previous login and recovery token',async t=>{
  const dir=directory(t);let now=Date.now();
  const store=createAccounts(dir,{now:()=>now});
  try{
    const signup=await verified(store),device=await store.login('hiker',original);
    const first=store.beginPasswordReset(addr.toUpperCase());
    assert.equal(first.email,addr);assert.equal(store.beginPasswordReset(addr),null);
    assert.equal(store.session(signup.token),'hiker');
    now+=5*60000;
    const second=store.beginPasswordReset(addr);
    const db=new DatabaseSync(path.join(dir,'accounts','accounts.sqlite'),{readOnly:true});
    try{
      const tokens=db.prepare('SELECT hash,expires FROM account_password_reset_tokens ORDER BY expires').all();
      assert.deepEqual(tokens.map(row=>row.hash),[hash(first.token),hash(second.token)]);
      assert.equal(tokens[1].expires,now+3600000);
    }finally{db.close();}
    const results=await Promise.all([store.completePasswordReset(first.token,replacement),store.completePasswordReset(second.token,replacement)]);
    assert.deepEqual(results.filter(Boolean),['hiker']);
    assert.equal(await store.completePasswordReset(first.token,replacement),null);
    assert.equal(await store.completePasswordReset(second.token,replacement),null);
    assert.equal(store.session(signup.token),null);assert.equal(store.session(device.token),null);
    assert.equal(await store.login('hiker',original),null);
    const live=await store.login('hiker',replacement);assert.equal(live.username,'hiker');
    now+=5*60000;
    const later=store.beginPasswordReset(addr);
    now+=3600000;
    assert.equal(await store.completePasswordReset(later.token,original),null);
    assert.equal(store.session(live.token),'hiker','expiry does not modify current login');
  }finally{store.close();}
});

test('legacy or admin notification addresses are not verified identities, and disabling or changing passwords invalidates outstanding links',async t=>{
  let now=Date.now();
  const store=createAccounts(directory(t),{now:()=>now});
  try{
    store.request('manual','legacy@example.test');
    await store.accept(store.invite('manual'),original);
    await store.accept(store.ownerInvite('admin'),original);
    for(const email of ['legacy@example.test','admin@example.test','invalid'])
      assert.equal(store.beginPasswordReset(email),null);
    const signup=await verified(store);
    const beforeChange=store.beginPasswordReset(addr);
    const changed=await store.changePassword(signup.token,original,replacement);
    assert.equal(await store.completePasswordReset(beforeChange.token,original),null);
    assert.equal(store.session(changed.token),'hiker');
    now+=5*60000;
    const beforeInvite=store.beginPasswordReset(addr);
    await store.accept(store.invite('hiker'),original);
    assert.equal(await store.completePasswordReset(beforeInvite.token,replacement),null);
    now+=5*60000;
    const beforeDisable=store.beginPasswordReset(addr);
    store.revoke('hiker');
    assert.equal(await store.completePasswordReset(beforeDisable.token,replacement),null);
    now+=5*60000;
    assert.equal(store.beginPasswordReset(addr),null);
  }finally{store.close();}
});

test('per-address and global reset request limits persist across restart and expire',async t=>{
  const dir=directory(t);let now=Date.now();
  const opts={now:()=>now};
  let store=createAccounts(dir,opts);
  try{
    await verified(store);
    await verified(store,'other@example.test','another');
    for(let index=0;index<4;index++){assert.ok(store.beginPasswordReset(addr));now+=5*60000;}
    store.close();store=createAccounts(dir,opts);
    assert.equal(store.beginPasswordReset(addr),null);
    for(let index=0;index<296;index++)assert.equal(store.beginPasswordReset('missing-'+index+'@example.test'),null);
    store.close();store=createAccounts(dir,opts);
    assert.equal(store.beginPasswordReset('other@example.test'),null,'valid addresses cannot exceed the global quota by changing addresses');
    now+=86400000;
    assert.ok(store.beginPasswordReset('other@example.test'));
    assert.ok(store.beginPasswordReset(addr));
  }finally{store.close();}
});

async function fixture(t,{mailer,includeOwner=false}={}){
  const dataDir=directory(t),origin='http://127.0.0.1:8797',seed=createAccounts(dataDir);
  const sessions=await Promise.all([
    verified(seed),verified(seed,'other@example.test','another'),verified(seed,'third@example.test','third'),
  ]);
  if(includeOwner)sessions.push(await seed.accept(seed.ownerInvite('admin'),original));
  seed.close();
  const http=createAccountHttp({publicUrl:origin,dataDir},{mailer}),app=express();
  app.use('/api/account',http.router);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));http.close();});
  const request=(route,body,{session,source=origin}={})=>fetch('http://127.0.0.1:'+server.address().port+'/api/account/'+route,{
    headers:{...(session?{Cookie:'qtopo_local_session='+session.token}:{}),...(body?{Origin:source,'Content-Type':'application/json'}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
  });
  return {request,sessions};
}

test('HTTP is neutral and scanner-safe; completed reset leaves an unrelated browser session alone',async t=>{
  let sent;const delivered=new Promise(resolve=>{sent=resolve;});
  const {request,sessions}=await fixture(t,{mailer:{async sendPasswordReset(reset){sent(reset);}}});
  assert.equal((await request('session').then(r=>r.json())).passwordResetEnabled,true);
  const body=email=>({email,confirm:true});
  assert.equal((await request('forgot-password',body(addr),{source:'https://foreign.example.test'})).status,403);
  assert.equal((await request('forgot-password',{email:addr})).status,400);
  const known=await request('forgot-password',body(addr));
  const unknown=await request('forgot-password',body('missing@example.test'));
  assert.equal(known.status,202);assert.equal(unknown.status,202);
  const reply=await known.json();
  assert.deepEqual(await unknown.json(),reply);assert.equal(reply.resendAfterSeconds,300);
  const reset=await delivered;
  assert.equal(reset.email,addr);
  assert.ok(!JSON.stringify(reply).includes(reset.token));
  assert.equal((await request('reset-password?token='+reset.token)).status,405);
  assert.equal((await request('session',null,{session:sessions[0]}).then(r=>r.json())).username,'hiker');
  const data={token:reset.token,password:replacement};
  assert.equal((await request('reset-password',data,{source:'https://foreign.example.test'})).status,403);
  const recovered=await request('reset-password',data,{session:sessions[1]});
  assert.equal(recovered.status,200);
  assert.deepEqual(await recovered.json(),{reset:true,username:'another'});
  assert.equal(recovered.headers.get('set-cookie'),null);
  assert.equal((await request('session',null,{session:sessions[0]}).then(r=>r.json())).username,null);
  assert.equal((await request('reset-password',data)).status,400);
  assert.equal((await request('login',{username:'hiker',password:replacement})).status,200);
});

test('SMTP in-flight cap applies before requests can dispatch another reset email',async t=>{
  const pending=[];
  const {request}=await fixture(t,{mailer:{sendPasswordReset:details=>new Promise(resolve=>{pending.push({details,resolve});})}});
  t.after(()=>pending.forEach(item=>item.resolve()));
  const start=email=>request('forgot-password',{email,confirm:true});
  const replies=await Promise.all([start(addr),start('other@example.test'),start('third@example.test')]);
  assert.deepEqual(replies.map(response=>response.status),[202,202,202]);
  assert.equal(pending.length,2);
  assert.equal(new Set(pending.map(p=>p.details.email)).size,2);
});

test('SMTP reset email sends only to the verified recipient with the configured origin and fragment token',async()=>{
  const captured=[];
  const mailer=createAccountMailer({ACCOUNT_SMTP_HOST:'smtp.example.test',ACCOUNT_SMTP_FROM:'qtopo@example.test',ACCOUNT_NOTIFICATION_EMAIL:'admin@example.test'},{
    publicUrl:'https://maps.example.test',createTransport:()=>({async sendMail(message){captured.push(message);return {accepted:[addr]};}}),
  });
  const token='a'.repeat(43);
  await mailer.sendPasswordReset({email:addr,token,publicUrl:'https://not-qtopo.example.test',to:'admin@example.test'});
  assert.equal(captured[0].subject,'Reset your QTopo password');
  assert.deepEqual(captured[0].envelope.to,[addr]);
  assert.match(captured[0].html,/https:\/\/maps\.example\.test\/account\/#reset=a{43}/);
  assert.match(captured[0].text,/works only once/);
  assert.doesNotMatch(captured[0].text,/not-qtopo|admin@example/);
  await assert.rejects(mailer.sendPasswordReset({email:addr,token:'bad-token'}),/Could not send QTopo password reset email/);
  assert.equal(captured.length,1);
});


test('administrator verifies an address using their password and session, then can reset by email',async t=>{
  const email='owner-recovery@example.test',sent=[],reset=[];
  const {request,sessions}=await fixture(t,{includeOwner:true,mailer:{
    async sendOwnerVerification(link){sent.push(link);},
    async sendPasswordReset(link){reset.push(link);},
  }});
  const admin=sessions.at(-1),member=sessions[0],body={email,currentPassword:original,confirm:true};
  assert.equal((await request('owner-recovery-email',body,{session:member})).status,403);
  assert.equal((await request('owner-recovery-email',body,{session:admin,source:'https://other.test'})).status,403);
  assert.equal((await request('owner-recovery-email',{...body,currentPassword:replacement},{session:admin})).status,403);
  assert.equal((await request('owner-recovery-email',{...body,email:addr},{session:admin})).status,409);
  assert.equal((await request('owner-recovery-email',body,{session:admin})).status,202);
  assert.deepEqual(await request('owner-recovery-email',null,{session:admin}).then(r=>r.json()),{email:null,enabled:true});
  assert.equal((await request('owner-recovery-email',body,{session:admin})).status,429);
  assert.equal(sent.length,1);assert.equal(sent[0].email,email);
  assert.equal((await request('owner-recovery-verify?token='+sent[0].token)).status,405);
  const proof={token:sent[0].token};
  assert.equal((await request('owner-recovery-verify',proof,{session:member})).status,403);
  assert.equal((await request('owner-recovery-verify',proof)).status,401);
  assert.equal((await request('owner-recovery-verify',proof,{session:admin,source:'https://mail.example.test'})).status,403);
  assert.equal((await request('owner-recovery-verify',proof,{session:admin})).status,200);
  assert.equal((await request('owner-recovery-verify',proof,{session:admin})).status,400);
  assert.deepEqual(await request('owner-recovery-email',null,{session:admin}).then(r=>r.json()),{email,enabled:true});
  assert.equal((await request('forgot-password',{email,confirm:true})).status,202);
  assert.equal(reset.length,1);assert.equal(reset[0].email,email);
  assert.equal((await request('reset-password',{token:reset[0].token,password:replacement})).status,200);
  assert.equal((await request('session',null,{session:admin}).then(r=>r.json())).username,null);
  const login=await request('login',{username:'admin',password:replacement});
  assert.deepEqual(await login.json(),{username:'admin',admin:true});
});
