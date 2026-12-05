const {test}=require('node:test');
const assert=require('node:assert/strict');

function fixture({phone=true,native=false,reject=false}={}) {
  const listeners=()=>({events:new Map(),addEventListener(name,fn){if(!this.events.has(name))this.events.set(name,new Set());this.events.get(name).add(fn);},removeEventListener(name,fn){this.events.get(name)?.delete(fn);},emit(name,event={}){for(const fn of this.events.get(name)||[])fn(event);}});
  const classes=new Set(),storage=new Map(),timers=new Map();let next=0,resizeCount=0;
  const media={...listeners(),matches:phone};
  const document={...listeners(),body:{classList:{toggle(name,value){value?classes.add(name):classes.delete(name);},remove(...names){names.forEach(name=>classes.delete(name));}}},documentElement:{},querySelector:()=>null};
  const control=()=>({...listeners(),attributes:{},setAttribute(name,value){this.attributes[name]=value;},removeAttribute(name){delete this.attributes[name];},focus(){document.activeElement=this;}});
  const toggle=control(),fullscreen=control(),input=control(),panel={...control(),contains:node=>node===input};
  document.defaultView={matchMedia:()=>media,localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},requestAnimationFrame:fn=>{timers.set(++next,fn);return next;},cancelAnimationFrame:id=>timers.delete(id),setTimeout:fn=>{timers.set(++next,fn);return next;},clearTimeout:id=>timers.delete(id)};
  if(native) {
    document.documentElement.requestFullscreen=async()=>{if(reject)throw Error('Not available');document.fullscreenElement=document.documentElement;document.emit('fullscreenchange');};
    document.exitFullscreen=async()=>{document.fullscreenElement=null;document.emit('fullscreenchange');};
  }
  return {document,panel,toggle,fullscreen,input,media,storage,classes,timers,onResize:()=>resizeCount++,get resizeCount(){return resizeCount;},escape(){let prevented=false;document.emit('keydown',{key:'Escape',preventDefault(){prevented=true;}});return prevented;}};
}

test('phone drawer is fully inert when closed, retains controls, and separates phone/desktop preferences',async()=>{
  const {attachMapShell}=await import('../public/map-shell.mjs');const f=fixture(),shell=attachMapShell(f);
  assert.equal(shell.isOpen,false);assert.equal(f.panel.inert,true);assert.equal(f.panel.attributes['aria-hidden'],'true');
  assert.equal(f.toggle.attributes['aria-label'],'Show map panels');
  f.toggle.emit('click');assert.equal(shell.isOpen,true);assert.equal(f.panel.inert,false);
  f.input.focus();shell.close();assert.equal(f.document.activeElement,f.toggle,'a hidden form cannot retain keyboard focus');
  assert.equal(f.storage.get('qtopo-map-panel:phone'),'closed');
  f.media.matches=false;f.media.emit('change');assert.equal(shell.isOpen,true,'desktop has its own default');
  shell.close();f.media.matches=true;f.media.emit('change');assert.equal(shell.isOpen,false);
  shell.open();assert.equal(f.escape(),true);assert.equal(shell.isOpen,false);
  for(const run of [...f.timers.values()])run();assert.ok(f.resizeCount>0,'layout changes resize the map');
  shell.destroy();assert.equal(f.panel.inert,false);assert.equal(f.timers.size,0);assert.equal(f.document.events.get('keydown').size,0);
});

test('unsupported or rejected fullscreen expands the map and restores its prior panel state on exit',async()=>{
  const {attachMapShell}=await import('../public/map-shell.mjs');
  for(const options of [{},{native:true,reject:true}]) {
    const f=fixture(options),shell=attachMapShell(f);shell.open();
    await shell.enterFullscreen();assert.equal(shell.isFullscreen,true);assert.equal(shell.isOpen,false);
    assert.equal(f.fullscreen.attributes['aria-label'],'Exit fullscreen');assert.equal(f.storage.get('qtopo-map-panel:phone'),'open','fullscreen does not overwrite drawer preference');
    f.document.querySelector=()=>({open:true});assert.equal(f.escape(),false,'an open dialog owns Escape');
    f.document.querySelector=()=>null;assert.equal(f.escape(),true);
    assert.equal(shell.isFullscreen,false);assert.equal(shell.isOpen,true);assert.equal(f.document.activeElement,f.fullscreen);
    shell.destroy();
  }
});

test('native fullscreen exit and browser Escape leave controls and map state in sync',async()=>{
  const {attachMapShell}=await import('../public/map-shell.mjs');const f=fixture({phone:false,native:true}),shell=attachMapShell(f);
  await shell.enterFullscreen();assert.equal(f.document.fullscreenElement,f.document.documentElement);
  await shell.exitFullscreen();assert.equal(f.document.fullscreenElement,null);assert.equal(shell.isFullscreen,false);assert.equal(shell.isOpen,true);
  await shell.enterFullscreen();f.document.fullscreenElement=null;f.document.emit('fullscreenchange');
  assert.equal(shell.isFullscreen,false);assert.equal(f.fullscreen.attributes['aria-pressed'],'false');assert.equal(shell.isOpen,true);
  shell.destroy();
});

test('an exit during a pending fullscreen request cannot strand the browser in fullscreen',async()=>{
  const {attachMapShell}=await import('../public/map-shell.mjs');const f=fixture({native:true});let enter;
  f.document.documentElement.requestFullscreen=()=>new Promise(resolve=>{enter=()=>{f.document.fullscreenElement=f.document.documentElement;resolve();};});
  const shell=attachMapShell(f),pending=shell.enterFullscreen();await shell.exitFullscreen();enter();await pending;
  assert.equal(shell.isFullscreen,false);assert.equal(f.document.fullscreenElement,null);
  shell.destroy();
});

test('destroying a shell releases its native fullscreen, including a request still in flight',async()=>{
  const {attachMapShell}=await import('../public/map-shell.mjs');
  for(const delayed of [false,true]) {
    const f=fixture({native:true});let resolveRequest;
    if(delayed)f.document.documentElement.requestFullscreen=()=>new Promise(resolve=>{resolveRequest=()=>{f.document.fullscreenElement=f.document.documentElement;resolve();};});
    const shell=attachMapShell(f),pending=shell.enterFullscreen();
    if(!delayed)await pending;
    shell.destroy();if(delayed)resolveRequest();await pending;
    assert.equal(f.document.fullscreenElement,null);
    assert.equal(shell.isFullscreen,false);
    assert.equal(f.classes.has('map-fullscreen'),false);
  }
});

test('exiting or destroying the map shell preserves fullscreen entered by another control',async()=>{
  const {attachMapShell}=await import('../public/map-shell.mjs');
  for(const destroy of [false,true]) {
    const f=fixture({native:true}),other={};f.document.fullscreenElement=other;
    const shell=attachMapShell(f);await shell.enterFullscreen();
    if(destroy)shell.destroy();else await shell.exitFullscreen();
    assert.equal(f.document.fullscreenElement,other);
    assert.equal(shell.isFullscreen,false);
    if(!destroy)shell.destroy();
  }
});

test('an open native popover gets Escape before the drawer',async()=>{
  const {attachMapShell}=await import('../public/map-shell.mjs');
  const f=fixture(),shell=attachMapShell(f);shell.open();
  let popoverOpen=true;
  f.document.querySelector=selector=>popoverOpen&&selector.includes(':popover-open')?{}:null;
  assert.equal(f.escape(),false,'native Escape can close the popover');
  assert.equal(shell.isOpen,true);
  popoverOpen=false;
  assert.equal(f.escape(),true);
  assert.equal(shell.isOpen,false);
  shell.destroy();
});
