const {test}=require('node:test');
const assert=require('node:assert/strict');

class Target {
  constructor(){this.listeners=new Map();}
  addEventListener(type,handler){if(!this.listeners.has(type))this.listeners.set(type,new Set());this.listeners.get(type).add(handler);}
  removeEventListener(type,handler){this.listeners.get(type)?.delete(handler);}
}
const dataKey=name=>name.slice(5).replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase());
class Element extends Target {
  constructor(document,attributes={}){super();this.ownerDocument=document;this.attributes={};this.dataset={};this.style={};this.children=[];this.clientHeight=200;this.scrollHeight=160;this._scrollTop=0;for(const [name,value]of Object.entries(attributes))this.setAttribute(name,value);}
  setAttribute(name,value){this.attributes[name]=String(value);if(name.startsWith('data-'))this.dataset[dataKey(name)]=String(value);}
  removeAttribute(name){delete this.attributes[name];if(name.startsWith('data-'))delete this.dataset[dataKey(name)];}
  hasAttribute(name){return Object.hasOwn(this.attributes,name);}
  matches(selector){return this.hasAttribute(selector.slice(1,-1));}
  closest(selector){return this.matches(selector)?this:this.parentElement?.closest(selector);}
  contains(element){return element===this||this.children.some(child=>child.contains(element));}
  querySelectorAll(selector){return this.children.flatMap(child=>[...(child.matches(selector)?[child]:[]),...child.querySelectorAll(selector)]);}
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
  append(...children){for(const child of children){child.parentElement=this;child.parentNode=this;this.children.push(child);}}
  replaceChildren(...children){for(const child of this.children){child.parentElement=null;child.parentNode=null;}this.children=[];this.append(...children);}
  getBoundingClientRect(){return this.rect?.()||{left:0,right:240,top:0,bottom:this.clientHeight};}
  focus(options){this.ownerDocument.activeElement=this;this.focusOptions=options;}
  setPointerCapture(id){this.capture=id;}
  releasePointerCapture(id){if(this.capture===id)this.capture=null;}
  get scrollTop(){return this._scrollTop;}
  set scrollTop(value){this._scrollTop=Math.max(0,Math.min(this.scrollHeight-this.clientHeight,value));}
}
function dispatch(target,type,properties={}) {
  const event={type,target,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...properties};
  for(let current=target;current;current=current.parentNode)for(const listener of current.listeners.get(type)||[])listener(event);
  return event;
}
function fixture(module,{compact=false}={}) {
  const window=new Target(),document=new Target(),frames=new Map(),messages=[],edits=[];let frameId=0;
  document.defaultView=window;document.parentNode=window;window.innerHeight=200;
  window.requestAnimationFrame=callback=>{frames.set(++frameId,callback);return frameId;};window.cancelAnimationFrame=id=>frames.delete(id);
  window.getComputedStyle=element=>({overflowY:element.style.overflowY||'visible'});
  const outer=new Element(document),scroll=new Element(document),container=new Element(document);
  outer.parentNode=document;outer.append(scroll);scroll.append(container);
  scroll.style.overflowY=compact?'visible':'auto';scroll.clientHeight=compact?160:200;
  outer.style.overflowY='auto';outer.clientHeight=compact?80:200;
  let section={id:'section',name:'Ridge',start:0,end:9,notes:'Keep this note',waypoints:[
    {id:'a',name:'Stop 1',point:[152,-28],autoSummit:{recordingIndex:1,edited:false}},
    {id:'b',name:'Lookout',point:[152.1,-28],autoSummit:{recordingIndex:2,edited:false}},
    {id:'c',name:'Stop 3',point:[152.2,-28]},
    {id:'d',name:'Stop 4',point:[152.3,-28],autoSummit:{recordingIndex:4,edited:false}}],
    straightLegs:[{from:'waypoint:a',to:'waypoint:b'},{from:'waypoint:c',to:'waypoint:d'}]};
  const original=structuredClone(section);
  function render(){container.replaceChildren(...section.waypoints.map((w,index)=>{
    const row=new Element(document,{'data-waypoint-id':w.id}),handle=new Element(document,{'data-waypoint-reorder':''}),input=new Element(document);
    row.rect=()=>({left:0,right:240,top:index*40-outer.scrollTop-scroll.scrollTop,bottom:(index+1)*40-outer.scrollTop-scroll.scrollTop});
    row.append(handle,input);row.handle=handle;row.input=input;return row;
  }));}
  render();
  const controller=module.createWaypointReorder({container,scrollContainer:scroll,announce:message=>messages.push(message),onReorder:edit=>{
    const next=module.reorderWaypoints(section,edit.id,edit.beforeId);if(next===section)return;
    edits.push({edit,before:section});section=next;controller.cancel('');render();controller.refresh();
  }});
  const row=id=>container.children.find(row=>row.dataset.waypointId===id);
  const pointer=(target,type,values={})=>dispatch(target,type,{pointerId:1,button:0,isPrimary:true,clientX:20,clientY:20,...values});
  return {window,document,outer,scroll,container,controller,messages,edits,frames,row,pointer,render,original,
    get section(){return section;},frame(){const scheduled=[...frames];frames.clear();for(const [,callback]of scheduled)callback();}};
}

test('handle pointer reordering commits once, preserves model identities, and cancel leaves editing and undo state untouched',async()=>{
  const module=await import('../tools/route-review/waypoint-reorder.mjs'),f=fixture(module);
  assert.equal(f.pointer(f.row('a').input,'pointerdown').defaultPrevented,false,'text inputs keep their normal pointer behavior');
  assert.equal(f.controller.active,false);
  const original=f.section,handle=f.row('a').handle;
  f.pointer(handle,'pointerdown',{pointerType:'touch'});assert.equal(handle.capture,1);
  f.pointer(f.document,'pointermove',{clientY:75,pointerType:'touch'});
  assert.ok(f.row('a').hasAttribute('data-reorder-active'));assert.ok(f.row('c').hasAttribute('data-reorder-before'));
  f.pointer(f.document,'pointercancel');
  assert.strictEqual(f.section,original);assert.equal(f.edits.length,0);assert.equal(handle.capture,null);
  assert.ok(f.container.children.every(row=>!row.hasAttribute('data-reorder-active')&&!row.hasAttribute('data-reorder-before')));
  f.pointer(handle,'pointerdown');f.pointer(f.document,'pointerup');assert.equal(f.edits.length,0,'a click does not edit the route');
  f.pointer(handle,'pointerdown');f.pointer(f.document,'pointermove',{clientY:75});f.pointer(f.document,'pointerup',{clientY:75});
  assert.equal(f.edits.length,1);assert.deepEqual(f.edits[0].edit,{id:'a',beforeId:'c'});
  assert.deepEqual(f.section.waypoints.map(w=>w.id),['b','a','c','d']);
  assert.deepEqual(f.section.waypoints.map(w=>w.name),['Lookout','Stop 2','Stop 3','Stop 4']);
  assert.deepEqual(f.section.waypoints.filter(w=>w.autoSummit).map(w=>w.autoSummit.edited),[true,true,false]);
  for(const w of f.section.waypoints)assert.strictEqual(w.point,original.waypoints.find(old=>old.id===w.id).point,'coordinates are never changed by reordering');
  assert.deepEqual(f.section.straightLegs,[{from:'waypoint:c',to:'waypoint:d'}],'only the still-adjacent crossing override survives');
  assert.deepEqual(f.edits[0].before,f.original,'one untouched checkpoint can restore the original order and crossing decisions');
  assert.strictEqual(f.document.activeElement,f.row('a').handle,'focus follows the same identity after rendering new rows');
  assert.equal(f.row('a').handle.style.touchAction,'none');
  f.pointer(f.document,'pointerup',{clientY:75});assert.equal(f.edits.length,1);
  assert.strictEqual(module.reorderWaypoints(f.section,'a','c'),f.section);
  assert.strictEqual(module.reorderWaypoints(f.section,'a','missing'),f.section);
  f.controller.destroy();
});

test('keyboard pickup supports cancellation and ordered drops, while stale rows and outside drops cannot change the route',async()=>{
  const module=await import('../tools/route-review/waypoint-reorder.mjs'),f=fixture(module),key=(target,key)=>dispatch(target,'keydown',{key});
  assert.equal(key(f.row('a').input,'ArrowDown').defaultPrevented,false);
  key(f.row('a').handle,' ');key(f.row('a').handle,'ArrowDown');assert.ok(f.row('c').hasAttribute('data-reorder-before'));
  key(f.row('a').handle,'Escape');assert.equal(f.edits.length,0);assert.equal(f.controller.active,false);
  key(f.row('a').handle,'Enter');key(f.row('a').handle,'End');assert.ok(f.container.hasAttribute('data-reorder-end'));
  key(f.row('a').handle,'Enter');assert.deepEqual(f.section.waypoints.map(w=>w.id),['b','c','d','a']);assert.equal(f.edits.length,1);
  assert.strictEqual(f.document.activeElement,f.row('a').handle);assert.equal(f.row('a').handle.focusOptions.preventScroll,false);
  key(f.row('b').handle,' ');assert.equal(key(f.row('b').handle,'Tab').defaultPrevented,false);assert.equal(f.controller.active,false);
  f.pointer(f.row('b').handle,'pointerdown');f.pointer(f.document,'pointermove',{clientY:140});
  f.render();f.pointer(f.document,'pointerup',{clientY:140});assert.equal(f.edits.length,1,'a rerender invalidates captured row identities even before refresh');
  f.controller.refresh();f.pointer(f.row('b').handle,'pointerdown');f.pointer(f.document,'pointerup',{clientX:400,clientY:140});
  assert.equal(f.edits.length,1,'dropping outside the waypoint column cancels');
  f.controller.destroy();key(f.row('b').handle,' ');assert.equal(f.controller.active,false);assert.equal(f.frames.size,0);
});

test('compact layouts autoscroll their actual ancestor and cancel pending frames without committing',async()=>{
  const module=await import('../tools/route-review/waypoint-reorder.mjs'),f=fixture(module,{compact:true});
  f.window.innerHeight=60; // The 80px scrollport extends below the visible browser viewport.
  f.pointer(f.row('a').handle,'pointerdown');f.pointer(f.document,'pointermove',{clientY:58});assert.equal(f.frames.size,1);
  f.frame();assert.ok(f.outer.scrollTop>0);assert.equal(f.scroll.scrollTop,0,'the overflowing ancestor scrolls when sidebar-content has expanded');
  assert.equal(f.frames.size,1);dispatch(f.window,'blur');assert.equal(f.frames.size,0);assert.equal(f.controller.active,false);
  assert.equal(f.edits.length,0);assert.deepEqual(f.section,f.original);f.controller.destroy();
});
