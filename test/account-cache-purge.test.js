'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const express=require('express');
const {createAccounts}=require('../lib/accounts');
const {createAccountHttp}=require('../lib/account-http');

test('only a signed-in administrator with same-site explicit confirmation can queue or inspect a browsing purge',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-purge-http-'));
  const db=createAccounts(dataDir),password='Example long passphrase';
  const member=await db.accept(db.invite('member'),password);
  const owner=await db.accept(db.ownerInvite('mapadmin'),password);
  db.close();
  let calls=0,cache={purgeStatus:{phase:'idle'},startPurge(){
    calls++;
    if(calls>1)throw Object.assign(new Error('busy'),{status:409});
    return (this.purgeStatus={phase:'queued',bytes:0,removed:0});
  }};
  const origin='http://127.0.0.1:8797';
  const service=createAccountHttp({publicUrl:origin,dataDir},{browsingCache:()=>cache});
  const app=express();app.use(service.router);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));service.close();await fs.rm(dataDir,{recursive:true,force:true});});
  const request=(user,body,source=origin)=>
    fetch('http://127.0.0.1:'+server.address().port+'/admin/cache/purge',{
      headers:{...(user?{Cookie:'qtopo_local_session='+user.token}:{}),...(body?{Origin:source,'Content-Type':'application/json'}:{})},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  const confirmed={confirm:'purge-browsing-cache'};
  for(const body of [undefined,confirmed]){
    assert.equal((await request(null,body)).status,401);
    assert.equal((await request(member,body)).status,403);
  }
  assert.equal((await request(owner,confirmed,'https://elsewhere.test')).status,403);
  assert.equal((await request(owner,{confirm:true})).status,400);
  assert.equal((await request(owner,{...confirmed,path:'/data'})).status,400);
  assert.equal(calls,0);
  const started=await request(owner,confirmed);
  assert.equal(started.status,202);
  assert.equal(started.headers.get('cache-control'),'no-store');
  assert.deepEqual(await started.json(),{phase:'queued',bytes:0,removed:0});
  assert.equal((await request(owner,confirmed)).status,409);
  cache.purgeStatus={phase:'done',bytes:415,removed:3};
  assert.deepEqual(await (await request(owner)).json(),{phase:'done',bytes:415,removed:3});
  cache=null;
  assert.equal((await request(owner,confirmed)).status,503);
});
