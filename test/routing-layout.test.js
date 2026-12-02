const {test}=require('node:test');
const assert=require('node:assert/strict');

function fixture({compact=false,profileOpen=true}={}) {
  const element=(id='')=>({id,children:[],events:new Map(),classList:{contains:()=>false},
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
  const body=element(),header=element('header'),main=element(),panel=element(),home=element(),tools=element(),afterTools=element(),drawer=element(),profile={open:profileOpen};
  body.append(header);body.append(main);main.append(panel);main.append(home);panel.append(drawer);home.append(tools);home.append(afterTools);
  const media={...element(),matches:compact},calls=[];
  const shell={isPhone:compact,isFullscreen:false,close:options=>calls.push(['close',options]),open:options=>calls.push(['open',options])};
  const resizeCalls=[];
  const button=(id,{disabled=false,point=false,outside=false}={})=>{
    const node=element(id);node.disabled=disabled;node.classList.contains=name=>point&&name==='study-point';
    if(!outside)panel.append(node);
    return {node,click:()=>panel.emit('click',{target:{closest:()=>node}})};
  };
  return {body,header,main,panel,home,tools,afterTools,drawer,profile,media,shell,calls,button,
    onResize:()=>resizeCalls.push(true),resizeCalls,
    change(value){media.matches=shell.isPhone=value;media.emit('change');},
  };
}

test('compact routing moves the original header and search into the drawer and restores their desktop order',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  const f=fixture(),layout=attachRoutingLayout(f);
  const input={value:'Mount Barney'},onSubmit=()=>{};
  f.tools.input=input;f.tools.onSubmit=onSubmit;
  assert.deepEqual(f.body.children,[f.header,f.main]);
  assert.deepEqual(f.home.children,[f.tools,f.afterTools]);assert.equal(f.drawer.hidden,true);
  f.change(true);
  assert.equal(f.panel.children[0],f.header);assert.equal(f.drawer.children[0],f.tools);assert.equal(f.drawer.hidden,false);
  f.drawer.open=true;input.value='-28.28, 152.69';
  f.change(false);
  assert.deepEqual(f.body.children,[f.header,f.main]);assert.deepEqual(f.home.children,[f.tools,f.afterTools]);
  assert.equal(f.tools.input,input);assert.equal(f.tools.input.value,'-28.28, 152.69');assert.equal(f.tools.onSubmit,onSubmit);
  f.change(true);assert.equal(f.drawer.open,true,'orientation changes preserve the search disclosure');
  assert.equal(f.resizeCalls.length,4);
  layout.destroy();
  assert.deepEqual(f.body.children,[f.header,f.main]);assert.deepEqual(f.home.children,[f.tools,f.afterTools]);
  assert.equal(f.drawer.hidden,true);assert.equal(f.media.events.size,0);assert.equal(f.panel.events.size,0);
});

test('phone elevation starts collapsed without overwriting the desktop profile preference',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  for(const profileOpen of [false,true]) {
    const f=fixture({compact:true,profileOpen}),layout=attachRoutingLayout(f);
    assert.equal(f.profile.open,false);
    f.profile.open=true;f.change(false);assert.equal(f.profile.open,profileOpen);
    f.profile.open=!profileOpen;f.change(true);assert.equal(f.profile.open,false);
    layout.destroy();assert.equal(f.profile.open,!profileOpen,'teardown restores the most recent desktop state');
  }
});

test('picking actions reveal the compact map while form edits, disabled buttons and desktop controls stay open',async()=>{
  const {attachRoutingLayout}=await import('../tools/route-review/routing-layout.mjs');
  const f=fixture({compact:true}),layout=attachRoutingLayout(f);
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
