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
  let calls=0;
  let usage={phase:'ready',usedBytes:900,limitBytes:1000,protectedBytes:80,purgeableBytes:415};
  let cache={purgeStatus:{phase:'idle'},browsingUsage(){return usage;},startPurge(){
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
  assert.deepEqual(await (await request(owner)).json(),{phase:'idle',usage});
  const started=await request(owner,confirmed);
  assert.equal(started.status,202);
  assert.equal(started.headers.get('cache-control'),'no-store');
  assert.deepEqual(await started.json(),{phase:'queued',bytes:0,removed:0,usage});
  assert.equal((await request(owner,confirmed)).status,409);
  cache.purgeStatus={phase:'done',bytes:415,removed:3};
  usage={...usage,usedBytes:485,purgeableBytes:0};
  assert.deepEqual(await (await request(owner)).json(),{phase:'done',bytes:415,removed:3,usage});
  cache=null;
  assert.deepEqual(await (await request(owner)).json(),{phase:'unavailable',usage:null});
  assert.equal((await request(owner,confirmed)).status,503);
});

test('admin shows used versus configured cache space, not a zero while reading',async()=>{
  const source=await fs.readFile(require.resolve('../public/account-admin.mjs'),'utf8');
  const start=source.indexOf('function renderBrowsingUsage(');
  const end=source.indexOf('\nfunction renderCachePurge(',start);
  const node={textContent:''};
  const render=new Function('browsingUsage','storageSize',source.slice(start,end)+'\nreturn renderBrowsingUsage;')(node,bytes=>bytes+' B');
  render({phase:'scanning',limitBytes:1000,usedBytes:null});
  assert.equal(node.textContent,'Measuring cache usage… 1000 B allotment.');
  render({phase:'ready',limitBytes:1000,usedBytes:600,purgeableBytes:250,protectedBytes:800});
  assert.match(node.textContent,/600 B used of 1000 B/);
  assert.match(node.textContent,/250 B eligible for purge at last check/);
  assert.match(node.textContent,/800 B study-protected \(outside allotment\)/);
  render({phase:'unavailable',limitBytes:null,usedBytes:600,purgeableBytes:250,protectedBytes:800});
  assert.match(node.textContent,/600 B used · No size limit/);
  assert.match(node.textContent,/Last measured; update unavailable/);
  render(null);
  assert.equal(node.textContent,'Browsing cache usage unavailable.');
});
