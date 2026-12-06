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
    window:{addEventListener(name,fn){events[name]=fn;},dispatchEvent(event){log.push(event.type);}},
    location:{origin},
    sessionStorage:{setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)},
  };
  for(const [key,value] of Object.entries(env)){const old=globalThis[key];globalThis[key]=value;t.after(()=>{globalThis[key]=old;});}
  const nav=attachAccountNavigation({
    onStudyRenamed:(item,expected)=>log.push(['renamed',item.name,expected]),mapTools:()=>({showPins:false,canSaveStudy:true}),onMapTool:(...args)=>log.push(args),onItem:(...args)=>log.push(args),onSession:()=>log.push('session'),
    onChanged:()=>log.push('changed'),afterClose:()=>log.push('closed'),
    onGuestRequest:request=>({id:request.id,result:{items:[]}}),onGuestActivity:()=>log.push('activity'),
  });
  assert.equal(iframe.src,undefined);
  events.click();assert.equal(dialog.open,false);
  nav.show(true);events.click();
  assert.equal(dialog.open,true);
  assert.equal(iframe.src,'/account/embed?map=1&showPins=0&saveStudy=1');
  const send=(data,overrides={})=>events.message({data,origin,source:iframe.contentWindow,...overrides});
  const message=accountMessage('item',{action:'waypoint',id:'dc1af4ac-1a30-4f64-8f7a-a67527ba2222'});
  send(message,{origin:'https://untrusted.example.test'});send(message,{source:{}});send({...message,id:'../something'});
  const guestRequest=accountMessage('guest-request',{request:{id:'guest-request-test',action:'list'}});
  send(guestRequest,{origin:'https://untrusted.example.test'});send(guestRequest,{source:{}});
  assert.deepEqual(responses,[]);
  assert.deepEqual(log,[]);
  send(guestRequest);
  assert.deepEqual(responses,[[accountMessage('guest-result',{response:{id:'guest-request-test',result:{items:[]}}}),origin]]);
  send(accountMessage('map-tool',{action:'show-waypoints',checked:'no'}));
  send(accountMessage('map-tool',{action:'show-waypoints',checked:false}));
  const rename=accountMessage('study-renamed',{item:{id:message.id,caseId:'study-test',name:'East ridge',updated:123},expectedUpdated:122});
  send(rename,{source:{}});
  send({...rename,expectedUpdated:124});
  send({...message,action:'stop'});
  send(rename);
  send(accountMessage('routing-profiles'),{source:{}});
  send(accountMessage('routing-profiles'),{origin:'https://untrusted.example.test'});
  send(accountMessage('routing-profiles'));
  send(accountMessage('guest-activity'));send(message);send(accountMessage('changed'));send(accountMessage('session'));send(accountMessage('close'));
  assert.deepEqual(log,[['show-waypoints',false],['renamed','East ridge',122],'qtopo-routing-profiles-changed','activity',['waypoint',message.id],'changed','session','closed']);
  assert.equal(dialog.open,false);assert.equal(iframe.src,undefined);
  send(message);
  assert.equal(log.length,8,'a closed modal cannot relay a late map command');
  nav.reopenAfterReload();nav.show(true);assert.equal(dialog.open,true);
  dialog.close();nav.show(true);assert.equal(dialog.open,false,'the reload flag is consumed');
});

test('only the Account embed URL accepts same-origin frames and serves the canonical account view',async t=>{
  const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
  const {loadConfig}=require('../lib/config'),{createApp}=require('../server');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-account-dialog-'));
  let app,listener;
  t.after(async()=>{
    if(listener){listener.closeAllConnections();await new Promise(resolve=>listener.close(resolve));}
    app?.close();
    await fs.rm(dir,{recursive:true,force:true});
  });
  app=await createApp(loadConfig({
    DATA_DIR:dir,PUBLIC_URL:'http://127.0.0.1:8797',ACCOUNTS_ENABLED:'1',REVIEW_ENABLED:'0',NSW_CONTOURS_ENABLED:'0',
    RELIEF_AUTO_ENABLED:'0',CACHE_MAX_GIB:'0',CACHE_MIN_FREE_GIB:'0',CLEANUP_INTERVAL_MINUTES:'0',
  }),{renderer:{stats:{},close(){}}});
  listener=await new Promise(resolve=>{const s=app.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const origin='http://127.0.0.1:'+listener.address().port;
  const [direct,embed,staticAlias]=await Promise.all(['/account/','/account/embed?map=1','/account-page.html'].map(url=>fetch(origin+url)));
  for(const response of [direct,embed,staticAlias]){
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
  }
  for(const response of [direct,staticAlias]){
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    assert.equal(response.headers.get('x-frame-options'),'DENY');
  }
  assert.match(embed.headers.get('content-security-policy'),/frame-ancestors 'self'/);
  assert.equal(embed.headers.get('x-frame-options'),'SAMEORIGIN');
  const [source,embedded,alias]=await Promise.all([direct.text(),embed.text(),staticAlias.text()]);
  assert.equal(source,embedded);assert.equal(source,alias);
  assert.match(source,/id="verify-registration"/);
  assert.match(source,/id="account-projects"/);
  assert.match(source,/id="admin"/);
  const [map,status]=await Promise.all(['/','/status'].map(url=>fetch(origin+url)));
  assert.equal(status.status,200);
  assert.match(await fs.readFile(path.join(__dirname,'../tools/route-review/index.html'),'utf8'),/aria-label="QTopo pages"/);
  const surfaces=[source,embedded,await map.text(),await status.text(),await fs.readFile(path.join(__dirname,'../tools/route-review/index.html'),'utf8')];
  for(const html of surfaces)assert.doesNotMatch(html,/<a[^>]+href=["']\/status(?:\.html)?["']/i);

});
