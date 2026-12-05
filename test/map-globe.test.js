const {test}=require('node:test'),assert=require('node:assert/strict');
function element(){
  const events={};
  return {attrs:{},hidden:false,append(child){this.child=child;},setAttribute(k,v){this.attrs[k]=v;},
    addEventListener(k,fn){events[k]=fn;},removeEventListener(k){delete events[k];},fire(k){events[k]?.();},remove(){this.removed=true;}};
}
test('Globe map toggle preserves camera, survives style swaps, and stays off in Routing',async()=>{
  const {createGlobeControl}=await import('../public/map-globe.mjs');
  const changes=[],handlers=new Map(),storage=new Map();
  let current='mercator',mapMode=true;
  const map={getStyle:()=>({}),getProjection:()=>({type:current}),setProjection:({type})=>{changes.push(type);current=type;},on:(e,cb)=>handlers.set(e,cb),off:e=>handlers.delete(e)};
  const control=createGlobeControl({mapMode:()=>mapMode,document:{createElement:element},storage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
  const container=control.onAdd(map),button=container.child;
  assert.equal(button.attrs['aria-pressed'],'false');
  button.fire('click');assert.equal(current,'globe');assert.equal(button.attrs['aria-pressed'],'true');
  current='mercator';handlers.get('style.load')();assert.equal(current,'globe');
  mapMode=false;control.sync();assert.equal(current,'mercator');assert.equal(container.hidden,true);
  button.fire('click');assert.equal(current,'mercator');
  mapMode=true;control.sync();assert.equal(current,'globe');assert.equal(container.hidden,false);
  button.fire('click');assert.equal(current,'mercator');
  assert.deepEqual(changes,['globe','globe','mercator','globe','mercator']);
  control.onRemove();assert.equal(handlers.size,0);assert.ok(container.removed);
});
