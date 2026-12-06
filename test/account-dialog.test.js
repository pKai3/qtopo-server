'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
test('Account dialog opens lazily, resumes once after reload, and accepts only its same-origin frame',async t=>{
  const {attachAccountNavigation,accountMessage}=await import('../public/account-nav.mjs');
  const log=[],events={};
  const responses=[];
  const iframe={contentWindow:{postMessage:(...args)=>responses.push(args)},removeAttribute(name){delete this[name];}};
  const trigger={hidden:true,addEventListener(name,fn){events[name]=fn;}};
  const dialog={open:false,querySelector:()=>iframe,addEventListener(name,fn){events[name]=fn;},showModal(){this.open=true;},close(){this.open=false;events.close();}};
  const origin='https://maps.example.test',storage=new Map();
  const env={
    document:{querySelector:()=>trigger,getElementById:()=>dialog},
    window:{addEventListener(name,fn){events[name]=fn;}},
    location:{origin},
    sessionStorage:{setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)},
  };
  for(const [key,value] of Object.entries(env)){const old=globalThis[key];globalThis[key]=value;t.after(()=>{globalThis[key]=old;});}
  const nav=attachAccountNavigation({
    canAddStop:()=>true,mapTools:()=>({showPins:false,canSaveStudy:true}),onMapTool:(...args)=>log.push(args),onItem:(...args)=>log.push(args),onSession:()=>log.push('session'),
    onChanged:()=>log.push('changed'),afterClose:()=>log.push('closed'),
    onGuestRequest:request=>({id:request.id,result:{items:[]}}),onGuestActivity:()=>log.push('activity'),
  });
  assert.equal(iframe.src,undefined);
  events.click();assert.equal(dialog.open,false);
  nav.show(true);events.click();
  assert.equal(dialog.open,true);
  assert.equal(iframe.src,'/account/embed?map=1&addStop=1&showPins=0&saveStudy=1');
  const send=(data,overrides={})=>events.message({data,origin,source:iframe.contentWindow,...overrides});
  const message=accountMessage('item',{action:'stop',id:'dc1af4ac-1a30-4f64-8f7a-a67527ba2222'});
  send(message,{origin:'https://untrusted.example.test'});send(message,{source:{}});send({...message,id:'../something'});
  const guestRequest=accountMessage('guest-request',{request:{id:'guest-request-test',action:'list'}});
  send(guestRequest,{origin:'https://untrusted.example.test'});send(guestRequest,{source:{}});
  assert.deepEqual(responses,[]);
  assert.deepEqual(log,[]);
  send(guestRequest);
  assert.deepEqual(responses,[[accountMessage('guest-result',{response:{id:'guest-request-test',result:{items:[]}}}),origin]]);
  send(accountMessage('map-tool',{action:'show-waypoints',checked:'no'}));
  send(accountMessage('map-tool',{action:'show-waypoints',checked:false}));
  send(accountMessage('guest-activity'));send(message);send(accountMessage('changed'));send(accountMessage('session'));send(accountMessage('close'));
  assert.deepEqual(log,[['show-waypoints',false],'activity',['stop',message.id],'changed','session','closed']);
  assert.equal(dialog.open,false);assert.equal(iframe.src,undefined);
  send(message);
  assert.equal(log.length,6,'a closed modal cannot relay a late map command');
  nav.reopenAfterReload();nav.show(true);assert.equal(dialog.open,true);
  dialog.close();nav.show(true);assert.equal(dialog.open,false,'the reload flag is consumed');
});
