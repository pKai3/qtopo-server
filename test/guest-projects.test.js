'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createGuestProjectsStore,createGuestProjectsClient,GUEST_CACHE_BYTES}=require('../public/guest-projects.mjs');
const sixHours=6*60*60*1000;

function clock(){
  let time=0,next=0;
  const timers=new Map();
  return {
    now:()=>time,
    schedule(fn,ms){const id=++next;timers.set(id,{fn,at:time+ms});return id;},
    cancel:id=>timers.delete(id),
    advance(to,{run=true}={}){
      time=to;
      if(run)for(const [id,timer] of timers)if(timer.at<=time){timers.delete(id);timer.fn();}
    },
    timers,
  };
}

test('guest project is a single fresh Default per tab; edits and imports are local and do not copy data',async()=>{
  const a=createGuestProjectsStore(),b=createGuestProjectsStore();
  assert.equal(a.request('list').projects[0].name,'Default');
  const first=a.request('save',{kind:'waypoint',name:'Temporary',point:[152,-28]}).item;
  const gpx='<gpx><trkseg><trkpt/></trkseg></gpx>';
  const route=a.request('save',{kind:'route',name:'Imported',gpx}).item;
  const workspace=a.updateStudy('demo-route','Edited demo',80).item;
  assert.deepEqual(a.items().map(item=>item.kind).sort(),['route','study','waypoint']);
  assert.deepEqual(b.items(),[]);
  assert.equal(a.request('get',{id:workspace.id}).item.caseId,'demo-route');
  assert.equal(a.request('get',{id:route.id}).item.gpx,gpx);
  assert.ok(!('gpx' in a.items().find(item=>item.id===route.id)));
  const modified=a.request('save',{...first,name:'Edited',expectedUpdated:first.updated}).item;
  assert.throws(()=>a.request('remove',{id:first.id,expectedUpdated:first.updated,confirm:true}),/Confirm the current item/);
  assert.equal(a.request('remove',{id:modified.id,expectedUpdated:modified.updated,confirm:true}).ok,true);
  assert.throws(()=>a.request('save',{kind:'route',name:'Unsafe markup',gpx:'<!DOCTYPE gpx []><gpx/>'}),/valid GPX/);
  assert.equal(createGuestProjectsStore().items().length,0);
  a.dispose();b.dispose();
});

test('guest workspace and GPX accounting obey one configurable budget and Default reset invalidates old confirmations',()=>{
  const resets=[];
  const store=createGuestProjectsStore({maxBytes:800,onResetStudies:()=>resets.push('reset')});
  const original=store.request('list');
  assert.equal(original.limitBytes,GUEST_CACHE_BYTES);
  store.updateStudy('demo-route','Draft',335);
  assert.throws(()=>store.request('save',{kind:'route',name:'Large',gpx:'<gpx>'+'.'.repeat(100)+'</gpx>'}),/temporary project is full/);
  assert.throws(()=>store.updateStudy('demo-route','Draft',550),/temporary project is full/);
  assert.equal(store.items().length,1);
  assert.throws(()=>store.request('reset',{id:original.activeId,token:original.projects[0].removalToken,confirm:true}),/folder changed/);
  const model=store.request('list');
  assert.equal(store.request('reset',{id:model.activeId,token:model.projects[0].removalToken,confirm:true}).reset,true);
  assert.deepEqual(resets,['reset']);
  assert.equal(store.request('list').usedBytes,0);
  store.dispose();
});

test('background reads never extend six-hour expiry; a real interaction extends the deadline',()=>{
  const device=clock(),expired=[];
  const store=createGuestProjectsStore({...device,onExpire:()=>expired.push('expired')});
  store.request('save',{kind:'waypoint',name:'Temporary',point:[152,-28]});
  assert.equal(store.request('list').expiresAt,sixHours);
  device.advance(sixHours-10);
  store.request('list');
  assert.equal(store.request('list').expiresAt,sixHours);
  assert.equal(store.activity(),true);
  assert.equal(device.timers.size,1);
  device.advance(sixHours);
  assert.equal(store.request('list').expired,false);
  assert.equal(store.items().length,1);
  assert.equal(store.request('list').expiresAt,2*sixHours-10);
  device.advance(2*sixHours-10);
  assert.deepEqual(expired,['expired']);
  assert.equal(store.request('list').expired,true);
  assert.throws(()=>store.request('save',{kind:'waypoint',name:'Too late',point:[152,-28]}),/expired/);
  assert.equal(store.items().length,0);
  store.request('start');
  assert.equal(store.request('list').expired,false);
  assert.equal(store.items().length,0);
  store.dispose();
});

test('a resumed suspended tab expires before processing a gesture or any stale request',()=>{
  const device=clock();let expired=0;
  const store=createGuestProjectsStore({...device,onExpire:()=>expired++});
  store.updateStudy('demo-route','Temporary',20);
  device.advance(sixHours+500,{run:false});
  assert.equal(store.activity(),false);
  assert.equal(store.items().length,0);
  assert.equal(expired,1);
  store.dispose();
});

test('guest project request bridge correlates concurrent results and propagates safe errors',async()=>{
  let receive;
  const messages=[];
  const client=createGuestProjectsClient({send:message=>messages.push(message),listen:callback=>receive=callback});
  const store=createGuestProjectsStore();
  const list=client.request('list');
  const failure=client.request('get',{id:'missing'});
  receive({id:crypto.randomUUID(),result:{projects:[]}});
  receive(store.respond(messages[1]));
  receive(store.respond(messages[0]));
  await assert.rejects(failure,/Temporary saved item not found/);
  assert.equal((await list).projects[0].name,'Default');
  assert.equal(store.respond({id:messages[0].id,action:'updateStudy'}),null);
  store.dispose();
});

test('renaming a guest study preserves its case and uses the existing in-tab budget',()=>{
  const store=createGuestProjectsStore();
  const {item}=store.updateStudy('demo-route','First',335);
  try{
    assert.throws(()=>store.request('rename-study',{id:item.id,name:'East ridge',expectedUpdated:item.updated+1}),/study changed/);
    const {item:renamed}=store.request('rename-study',{id:item.id,name:'East ridge',expectedUpdated:item.updated});
    assert.equal(renamed.name,'East ridge');
    assert.equal(renamed.id,item.id);assert.equal(renamed.caseId,item.caseId);assert.ok(renamed.updated>item.updated);
    assert.equal(store.request('get',{id:item.id}).item.name,'East ridge');
  }finally{store.dispose();}
});
