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
  const start=[152,-28],end=[152.01,-28.01],id='study-12345678-1234-1234-1234-123456789012';
  const datasetId='a'.repeat(64),c={id,kind:'endpoints',endpoints:{start,end}};
  const review=emptyReview({datasetId,cases:[c]});
  const entry=review.cases[id];entry.segments[0].waypoints.push({id:'rest',name:'Water stop',point:start});
  const gpx=routeGpx({name:'Foothills',notes:'',points:[start,end]},()=>150);
  const saved=db.studies.save('member',{caseId:id,name:'Private study',snapshot:{entry,routing:review.routing},gpx},()=>({case:c,datasetId})).item;
  db.close();
  assert.ok(saved?.hasGpx);
  let state='ready',calls=[];
  const viewer={
    ownerOfStudy:caseId=>caseId===id&&state!=='deleted'?'member':null,
    ownedStudies:user=>user==='member'&&state!=='deleted'?[{id,title:'Study',state,routingReady:state==='ready'}]:[],
    releaseOwnedStudy(){state='released';calls.push('release');return {state};},
    rebuildOwnedStudy(){state='ready';calls.push('rebuild');return {state};},
    deleteOwnedStudy(){state='deleted';calls.push('delete');service.removeStudy(id);return {deleted:true};},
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
  assert.equal(before.items[0].id,saved.id);assert.equal(before.items[0].bytes,25);
  for(const action of ['/release','/rebuild','/delete'])assert.equal((await api(action,other,{caseId:id,confirm:true})).status,404);
  assert.equal((await api('/release',member,{caseId:id,confirm:false})).status,400);
  assert.equal((await api('/release',member,{caseId:id,confirm:true},'https://elsewhere.test')).status,403);
  assert.equal((await api('/release',member,{caseId:id,confirm:true})).status,200);
  assert.equal((await api('',member).then(r=>r.json())).items[0].state,'released');
  const exportPath='/'+saved.id+'/route.gpx';
  assert.equal((await api(exportPath,other)).status,404);
  const download=await api(exportPath,member);
  assert.match(download.headers.get('Content-Type'),/^application\/gpx\+xml/);
  assert.match(download.headers.get('Content-Disposition'),/^attachment/);
  assert.equal(await download.text(),gpx);
  assert.equal((await api('/rebuild',member,{caseId:id})).status,202);
  assert.equal((await api('/delete',member,{caseId:id,confirm:true})).status,200);
  assert.equal((await api(exportPath,member)).status,404);
  assert.deepEqual(calls,['release','rebuild','delete']);
});
