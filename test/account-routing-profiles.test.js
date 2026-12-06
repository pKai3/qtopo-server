'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('account profile actions export exactly the existing routing JSON format, and require confirmation and revision to delete',async()=>{
  const {createRoutingProfileLibrary}=await import('../public/account-routing-profiles.mjs');
  const {routingProfileExport,readRoutingProfileExport}=await import('../tools/route-review/routing-profiles.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const profiles=[{id:'p1',name:'Rainforest',settings:routingSettings()},{id:'p2',name:'Scramble',settings:routingSettings()}];
  const calls=[],downloads=[],views=[];
  let revision=8,confirm=false,notifications=0;
  const library=createRoutingProfileLibrary({
    read:async(user,body)=>{
      calls.push([user,body]);
      if(body?.revision!==undefined&&body.revision!==revision)throw Object.assign(new Error('Revision conflict'),{status:409});
      return {profiles:body?.profiles??profiles,revision:body?++revision:revision};
    },
    confirm:name=>(assert.equal(name,'Rainforest'),confirm),
    onChanged:()=>notifications++,render:model=>views.push(model),download:(text,name)=>downloads.push([JSON.parse(text),name]),
  });
  library.setUser('mapper');await tick();
  assert.equal(library.exportFile('p1'),true);assert.equal(library.exportFile(),true);
  assert.deepEqual(downloads,[[routingProfileExport([profiles[0]]),'qtopo-routing-profile.json'],[routingProfileExport(profiles),'qtopo-routing-profiles.json']]);
  assert.deepEqual(readRoutingProfileExport(downloads[0][0]),[profiles[0]]);
  assert.equal(await library.remove('p1'),false);
  assert.deepEqual(calls,[['mapper',undefined]]);
  confirm=true;
  assert.equal(await library.remove('p1'),true);
  assert.deepEqual(calls.at(-1),['mapper',{revision:8,profiles:[profiles[1]]}]);
  assert.deepEqual(views.at(-1).profiles,[profiles[1]]);
  assert.equal(notifications,1);
  assert.equal(library.exportFile('p1'),false);
  await library.refresh();
  revision++;
  assert.equal(await library.remove('p1'),false,'a stale revision cannot delete');
  assert.equal(notifications,1);assert.deepEqual(views.at(-1).profiles,[]);
  assert.match(views.at(-1).notice,/refresh and confirm again/i);
});

test('account profile fetches pin the current identity and do not show a different account after sign-out',async()=>{
  const {accountRoutingProfiles,createRoutingProfileLibrary}=await import('../public/account-routing-profiles.mjs');
  const headers=[];
  const request=async(url,options)=>{
    assert.equal(url,'/api/account/routing-profiles');headers.push(options);
    return {ok:true,json:async()=>({profiles:[],revision:2})};
  };
  await accountRoutingProfiles('mapper',{request});
  await accountRoutingProfiles('mapper',{request,body:{profiles:[],revision:2}});
  assert.equal(headers[0].headers['X-QTopo-Account'],'mapper');assert.equal(headers[1].headers['X-QTopo-Account'],'mapper');
  assert.equal(headers[0].cache,'no-store');assert.equal(headers[1].method,'POST');
  let finish;const views=[];
  const library=createRoutingProfileLibrary({read:()=>new Promise(resolve=>{finish=resolve;}),render:state=>views.push(state)});
  library.setUser('mapper');library.setUser(null);
  finish({revision:2,profiles:[{id:'private',name:'Not yours'}]});await tick();
  assert.equal(views.at(-1).user,null);assert.deepEqual(views.at(-1).profiles,[]);
  assert.equal(library.exportFile(),false);
});

test('the profile API refuses a switched account and revision conflicts cannot remove a new profile',async t=>{
  const {createAccounts}=require('../lib/accounts'),{createAccountHttp}=require('../lib/account-http');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {mkdtemp,rm}=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),express=require('express');
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'qtopo-account-profiles-'));
  const seed=createAccounts(dataDir),password='Placeholder profile password';
  const mine=await seed.accept(seed.invite('mapper'),password),other=await seed.accept(seed.invite('another'),password);
  const old={id:'old',name:'Original',settings:routingSettings()},fresh={...old,id:'new',name:'Second saved elsewhere'};
  seed.studies.saveProfiles('mapper',{revision:0,profiles:[old]});seed.close();
  const origin='http://127.0.0.1:8797',http=createAccountHttp({publicUrl:origin,dataDir});
  const app=express();app.use('/api/account',http.router);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));http.close();await rm(dataDir,{recursive:true,force:true});});
  const api=(session,account,body)=>fetch('http://127.0.0.1:'+server.address().port+'/api/account/routing-profiles',{
    headers:{...(session?{Cookie:'qtopo_local_session='+session.token}:{}),'X-QTopo-Account':account,Origin:origin,'Content-Type':'application/json'},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
  });
  assert.equal((await api(null,'mapper')).status,401);
  assert.equal((await api(mine,'another')).status,409);
  assert.deepEqual(await api(other,'another').then(r=>r.json()),{profiles:[],revision:0});
  const model=await api(mine,'mapper').then(r=>r.json());
  assert.deepEqual(model,{profiles:[old],revision:1});
  const update=await api(mine,'mapper',{revision:model.revision,profiles:[old,fresh]});
  assert.equal(update.status,200);
  assert.equal((await api(mine,'mapper',{revision:model.revision,profiles:[]})).status,409);
  const removed=await api(mine,'mapper',{revision:2,profiles:[fresh]});
  assert.deepEqual(await removed.json(),{profiles:[fresh],revision:3});
  assert.deepEqual(await api(mine,'mapper').then(r=>r.json()),{profiles:[fresh],revision:3});
});

test('accepting an open profile deletion dialog cannot write after switching accounts',async()=>{
  const {createRoutingProfileLibrary}=await import('../public/account-routing-profiles.mjs');
  const writes=[];
  let answer;
  const library=createRoutingProfileLibrary({
    read:async(user,body)=>{if(body)writes.push([user,body]);return {revision:1,profiles:[{id:'saved',name:user+'-profile'}]};},
    confirm:()=>new Promise(resolve=>{answer=resolve;}),
  });
  library.setUser('first');await tick();
  const removal=library.remove('saved');
  library.setUser('second');await tick();
  answer(true);
  assert.equal(await removal,false);
  assert.deepEqual(writes,[]);
});
