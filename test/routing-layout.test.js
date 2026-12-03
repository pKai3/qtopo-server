const {test}=require('node:test');
const assert=require('node:assert/strict');

function fixture({compact=false,profileOpen=true}={}) {
  const element=(id='')=>({id,children:[],events:new Map(),attributes:new Map(),classList:{values:new Set(),contains(name){return this.values.has(name);},toggle(name,on){if(on)this.values.add(name);else this.values.delete(name);},remove(name){this.values.delete(name);}},
    getAttribute(name){return this.attributes.get(name);},setAttribute(name,value){this.attributes.set(name,value);},removeAttribute(name){this.attributes.delete(name);},
    addEventListener(name,fn){this.events.set(name,fn);},removeEventListener(name){this.events.delete(name);},
    emit(name,event){this.events.get(name)?.(event);},
    append(node){this.insertBefore(node,null);},prepend(node){this.insertBefore(node,this.children[0]||null);},
    insertBefore(node,next){
      if(node.parentNode){const siblings=node.parentNode.children;siblings.splice(siblings.indexOf(node),1);}
      const index=next?this.children.indexOf(next):this.children.length;
      this.children.splice(index,0,node);node.parentNode=this;
    },
    get nextSibling(){const siblings=this.parentNode?.children||[];return siblings[siblings.indexOf(this)+1]||null;},
    contains(node){return this===node||this.children.some(child=>child.contains(node));},
  });
  const body=element(),header=element('header'),main=element(),panel=element(),home=element(),tools=element(),afterTools=element(),drawer=element(),profile=element(),profileToggle=element();
  profileToggle.setAttribute('aria-expanded',String(profileOpen));body.ownerDocument={activeElement:null};profileToggle.focus=()=>{body.ownerDocument.activeElement=profileToggle;};
  body.style={values:new Map(),setProperty(key,value){this.values.set(key,value);},removeProperty(key){this.values.delete(key);}};
  profile.height=180;profile.getBoundingClientRect=()=>({height:profile.height});
  let observed,measure,disconnected=false;
  class ResizeObserver { constructor(callback){measure=callback;}observe(node){observed=node;}disconnect(){disconnected=true;} }
  body.append(header);body.append(main);main.append(panel);main.append(home);panel.append(drawer);home.append(tools);home.append(afterTools);
  const media={...element(),matches:compact},calls=[];
  const shell={isPhone:compact,isFullscreen:false,close:options=>calls.push(['close',options]),open:options=>calls.push(['open',options])};
  const resizeCalls=[];
  const button=(id,{disabled=false,point=false,outside=false}={})=>{
    const node=element(id);node.disabled=disabled;node.classList.contains=name=>point&&name==='study-point';
    if(!outside)panel.append(node);
    return {node,click:()=>panel.emit('click',{target:{closest:()=>node}})};
  };
  return {body,root:body,header,main,panel,home,tools,afterTools,drawer,profile,profileToggle,media,shell,calls,button,ResizeObserver,
    profileResize(height){profile.height=height;measure();},get observed(){return observed;},get disconnected(){return disconnected;},
    onResize:()=>resizeCalls.push(true),resizeCalls,
    change(value){media.matches=shell.isPhone=value;media.emit('change');},
  };
}

test('routing layout leaves persistent navigation/search and drawer controls in place across sizes',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  const f=fixture();
  f.panel.prepend(f.header);
  const layout=attachRoutingLayout(f),input={value:'Mount Barney'},onSubmit=()=>{};
  f.tools.input=input;f.tools.onSubmit=onSubmit;
  for(const compact of [true,false,true]) {
    f.change(compact);
    assert.deepEqual(f.body.children,[f.main]);
    assert.equal(f.panel.children[0],f.header);
    assert.deepEqual(f.home.children,[f.tools,f.afterTools]);
    assert.equal(f.tools.input,input);assert.equal(f.tools.onSubmit,onSubmit);
  }
  assert.equal(f.resizeCalls.length,4);
  layout.destroy();
  assert.equal(f.panel.children[0],f.header);assert.deepEqual(f.home.children,[f.tools,f.afterTools]);
  assert.equal(f.media.events.size,0);assert.equal(f.panel.events.size,0);
});

test('floating profile clearance follows open, collapsed, resized and hidden profiles without resizing the map',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  const f=fixture(),layout=attachRoutingLayout(f),value=()=>f.body.style.values.get('--routing-profile-height');
  assert.equal(f.observed,f.profile);assert.equal(value(),'180px');
  const resizes=f.resizeCalls.length;
  for(const height of [29,220.5,0,180]){f.profileResize(height);assert.equal(value(),`${height}px`);}
  assert.equal(f.resizeCalls.length,resizes,'the observer only sizes the drawer, never the map');
  layout.openControls();assert.equal(value(),'180px');
  layout.destroy();assert.equal(f.disconnected,true);assert.equal(value(),undefined);
});

test('entering routing reopens a collapsed elevation profile on desktop and phone',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  for(const compact of [false,true]) {
    const f=fixture({compact,profileOpen:false}),layout=attachRoutingLayout(f);
    layout.openProfile();
    assert.equal(f.profileToggle.getAttribute('aria-expanded'),'true');
    assert.equal(f.profile.inert,false);
    assert.equal(f.body.style.values.get('--routing-profile-height'),'180px');
    f.profileToggle.emit('click');
    assert.equal(f.profile.inert,true,'manual closing still works during the visit');
    layout.openProfile();assert.equal(f.profile.inert,false,'the next routing visit reopens it');
    layout.destroy();
  }
});

test('map footer moves only when the panel reaches its vertical band',async()=>{
  const {footerInsetForPanel}=await import('../tools/route-review/routing-layout.mjs');
  const map={left:20,right:1220},panel={left:34,right:414,top:130,bottom:700};
  const footer={left:30,right:54,top:950,bottom:974,height:24};
  assert.equal(footerInsetForPanel(map,panel,[footer]),0,'short panel leaves the left edge free');
  assert.equal(footerInsetForPanel(map,{...panel,bottom:970},[footer]),394,'tall panel needs clearance');
  assert.equal(footerInsetForPanel(map,panel,[{...footer,top:680,bottom:704}]),394,'profile raises the footer beside the panel');
  assert.equal(footerInsetForPanel(map,panel,[{...footer,left:424,right:448,top:680,bottom:704}]),394,'already shifted footer stays stable');
  assert.equal(footerInsetForPanel(map,null,[footer]),0,'closed panel releases the inset');
  assert.equal(footerInsetForPanel(map,{...panel,bottom:950},[footer]),394,'keep a gap when panel touches the footer');
  assert.equal(footerInsetForPanel(map,panel,[{...footer,height:0}]),0,'hidden readout does not displace the info button');
});

test('routing opens both drawers on entry and retains separate responsive profile choices afterward',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  for(const profileOpen of [false,true]) {
    const f=fixture({compact:true,profileOpen}),layout=attachRoutingLayout(f);
    assert.deepEqual(f.calls,[['open',{persist:false}]],'opening Routing overrides a previously closed side drawer');
    assert.equal(f.profileToggle.getAttribute('aria-expanded'),String(profileOpen));
    f.profileToggle.emit('click');f.change(false);assert.equal(f.profileToggle.getAttribute('aria-expanded'),String(profileOpen));
    f.profileToggle.emit('click');f.change(true);assert.equal(f.profileToggle.getAttribute('aria-expanded'),'false');
    f.change(false);assert.equal(f.profileToggle.getAttribute('aria-expanded'),String(!profileOpen),'returning to desktop restores its latest state');layout.destroy();
  }
});

test('picking actions reveal the compact map while form edits, disabled buttons and desktop controls stay open',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  const f=fixture({compact:true}),layout=attachRoutingLayout(f);
  f.calls.length=0;
  for(const id of ['study-kind-endpoints','study-append','study-fit-bounds','study-reset-bounds','study-use-search'])f.button(id).click();
  f.button('',{point:true}).click();
  assert.equal(f.calls.length,6);
  assert.ok(f.calls.every(call=>call[0]==='close'&&call[1].persist===false),'picking does not change the saved drawer preference');
  for(const id of ['study-kind-recording','undo-study-point','create-study','close-study'])f.button(id).click();
  f.button('study-append',{disabled:true}).click();f.button('study-append',{outside:true}).click();
  assert.equal(f.calls.length,6);
  const replaced=f.button('',{point:true,outside:true}).node;
  f.panel.emit('click',{target:{closest:()=>replaced},composedPath:()=>[replaced,f.panel]});
  assert.equal(f.calls.length,7,'point selection still closes after its handler rebuilds the point list');
  f.change(false);f.button('study-append').click();assert.equal(f.calls.length,7);
  f.shell.isFullscreen=true;layout.beginMapInteraction();assert.deepEqual(f.calls.at(-1),['close',{persist:false}]);
  layout.openControls();assert.deepEqual(f.calls.at(-1),['open',{persist:false}]);
  layout.destroy();
});


test('elevation handle fully closes the profile, releases clearance and keeps a keyboard-accessible reopen control',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  const f=fixture(),layout=attachRoutingLayout(f),value=()=>f.body.style.values.get('--routing-profile-height');
  assert.equal(f.profileToggle.attributes.get('aria-expanded'),'true');
  f.body.ownerDocument.activeElement=f.profile;
  f.profileToggle.emit('click');
  assert.equal(f.profileToggle.getAttribute('aria-expanded'),'false');assert.equal(f.profile.inert,true);assert.equal(value(),'0px');
  assert.equal(f.body.classList.contains('elevation-panel-closed'),true);
  assert.equal(f.profileToggle.attributes.get('aria-label'),'Show elevation profile');
  assert.equal(f.body.ownerDocument.activeElement,f.profileToggle);
  f.profileToggle.emit('click');
  assert.equal(f.profileToggle.getAttribute('aria-expanded'),'true');assert.equal(f.profile.inert,false);assert.equal(value(),'180px');
  f.profileToggle.emit('click');assert.equal(value(),'0px');
  assert.equal(f.profileToggle.hidden,false,'the handle remains reachable while the drawer is closed');
  f.profileResize(0);assert.equal(f.profileToggle.hidden,true,'no orphaned handle when the study or fullscreen hides the profile');
  f.profileResize(37);assert.equal(f.profileToggle.hidden,false);
  layout.destroy();assert.equal(f.profileToggle.events.size,0);assert.equal(f.profile.events.size,0);assert.equal(f.profile.inert,false);
});

test('fullscreen retracts the profile but its handle reopens it, then restores the windowed preference',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  for(const profileOpen of [true,false]) {
    const f=fixture({profileOpen}),layout=attachRoutingLayout(f);
    f.shell.isFullscreen=true;layout.syncFullscreen();
    assert.equal(f.profile.inert,true);assert.equal(f.profileToggle.hidden,false);
    assert.equal(f.profileToggle.getAttribute('aria-label'),'Show elevation profile');
    f.profileToggle.emit('click');assert.equal(f.profile.inert,false);
    layout.syncFullscreen();assert.equal(f.profile.inert,false,'opening the side drawer does not reset the profile');
    f.shell.isFullscreen=false;layout.syncFullscreen();
    assert.equal(f.profile.inert,!profileOpen);
    assert.equal(f.profileToggle.getAttribute('aria-expanded'),String(profileOpen));layout.destroy();
  }
});

test('fullscreen resize keeps its profile usable and restores the appropriate windowed layout',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  const f=fixture(),layout=attachRoutingLayout(f);
  f.shell.isFullscreen=true;layout.syncFullscreen();f.profileToggle.emit('click');
  f.change(true);assert.equal(f.profile.inert,false);
  f.shell.isFullscreen=false;layout.syncFullscreen();assert.equal(f.profile.inert,true);
  f.change(false);assert.equal(f.profile.inert,false,'desktop preference is retained');layout.destroy();
});

test('fitting keeps bounds clear of the current drawers, toolbar and map controls',async()=>{
  const {fitPaddingForOverlays}=await import('../tools/route-review/routing-layout.mjs');
  const view={width:1200,height:1000},toolbar={left:14,top:14,right:394,bottom:220},
    drawer={left:14,top:228,right:394,bottom:986},profile={left:408,top:760,right:1186,bottom:986},
    status={left:580,top:10,right:1140,bottom:52};
  const rect=p=>({left:p.left,top:p.top,right:view.width-p.right,bottom:view.height-p.bottom});
  const overlaps=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
  for(const side of [false,true])for(const bottom of [false,true]) {
    const blocks=[toolbar,status,...(side?[drawer]:[]),...(bottom?[profile]:[])];
    const p=fitPaddingForOverlays(view,blocks),r=rect(p);
    assert.ok(r.right-r.left>500);assert.ok(r.bottom-r.top>400);
    assert.ok(blocks.every(block=>!overlaps(r,block)),`fits without covering content with drawers ${side}/${bottom}`);
  }
  const both=fitPaddingForOverlays(view,[toolbar,drawer,profile,status]);
  const neither=fitPaddingForOverlays(view,[toolbar,status]);
  assert.ok(both.left>neither.left);assert.ok(both.bottom>neither.bottom);
  assert.deepEqual(fitPaddingForOverlays(view,[]),{left:20,right:20,top:20,bottom:20});
  assert.deepEqual(fitPaddingForOverlays(view,[{left:-400,right:-2,top:10,bottom:980},{left:10,right:1190,top:1010,bottom:1220}]),
    {left:20,right:20,top:20,bottom:20},'offscreen drawers do not consume fit space');
});

test('fit padding stays valid in a small viewport and ignores hidden or retracted UI',async()=>{
  const {routingFitPadding,fitPaddingForOverlays}=await import('../tools/route-review/routing-layout.mjs');
  const view={width:390,height:844,left:20,top:10};
  const visible={left:34,right:336,top:24,bottom:230};
  const element=(rect,{hidden=false,visibility='visible'}={})=>({
    closest:()=>hidden, getClientRects:()=>[rect],getBoundingClientRect:()=>rect,visibility,
  });
  const doc={defaultView:{getComputedStyle:element=>({visibility:element.visibility})},querySelectorAll:()=>[
    element(visible),element({left:20,right:410,top:240,bottom:800},{hidden:true}),
    element({left:20,right:410,top:240,bottom:800},{visibility:'hidden'}),
  ]};
  const padding=routingFitPadding({ownerDocument:doc,getBoundingClientRect:()=>view});
  assert.deepEqual(padding,{left:20,right:20,top:240,bottom:20});
  const tiny=fitPaddingForOverlays({width:30,height:20},[]);
  assert.ok(tiny.left+tiny.right<30);assert.ok(tiny.top+tiny.bottom<20);
});
