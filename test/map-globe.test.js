const {test}=require('node:test'),assert=require('node:assert/strict');
function element(){
  const events={};
  return {attrs:{},hidden:false,append(child){this.child=child;},setAttribute(k,v){this.attrs[k]=v;},
    addEventListener(k,fn){events[k]=fn;},removeEventListener(k){delete events[k];},fire(k){events[k]?.();},remove(){this.removed=true;}};
}
test('Globe is on by default and preserves the explicit preference across style and page changes',async()=>{
  const {createGlobeControl,OVERVIEW_PROJECTION}=await import('../public/map-globe.mjs');
  const changes=[],handlers=new Map(),storage=new Map();
  let current='mercator',minimum=0;
  const map={getMinZoom:()=>minimum,setMinZoom:z=>{minimum=z;},getStyle:()=>({}),getProjection:()=>({type:current}),setProjection:({type})=>{changes.push(type);current=type;},on:(e,cb)=>handlers.set(e,cb),off:e=>handlers.delete(e)};
  const control=createGlobeControl({document:{createElement:element},storage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
  const container=control.onAdd(map),button=container.child;
  assert.equal(button.attrs['aria-pressed'],'true');
  assert.deepEqual(current,OVERVIEW_PROJECTION);
  assert.match(button.innerHTML,/<svg /);
  assert.equal(button.attrs['aria-label'],'Globe projection');
  current='mercator';handlers.get('style.load')();assert.deepEqual(current,OVERVIEW_PROJECTION);
  button.fire('click');assert.equal(current,'mercator');
  assert.deepEqual(changes,[OVERVIEW_PROJECTION,OVERVIEW_PROJECTION,'mercator']);
  assert.equal(storage.get('qtopo-map-globe'),'off');
  control.onRemove();assert.equal(handlers.size,0);assert.ok(container.removed);
  const reopened=createGlobeControl({document:{createElement:element},storage:{getItem:k=>storage.get(k)}});
  assert.equal(reopened.onAdd(map).child.attrs['aria-pressed'],'false');
  assert.equal(current,'mercator');
  reopened.onRemove();
});

test('regional zooms stay flat without clearing the Globe preference',async()=>{
  const {createGlobeControl,FIRST_FLAT_ZOOM,OVERVIEW_PROJECTION}=await import('../public/map-globe.mjs');
  let current='mercator',zoom=FIRST_FLAT_ZOOM+1,minimum=0;
  const handlers=new Map(),storage=new Map(),changes=[];
  const map={getMinZoom:()=>minimum,setMinZoom:z=>{minimum=z;},getZoom:()=>zoom,getStyle:()=>({}),getProjection:()=>({type:current}),setProjection:({type})=>{changes.push(type);current=type;},
    on:(e,cb)=>handlers.set(e,cb),off:e=>handlers.delete(e)};
  const control=createGlobeControl({document:{createElement:element},storage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
  const button=control.onAdd(map).child;
  assert.deepEqual(current,OVERVIEW_PROJECTION);assert.equal(button.attrs['aria-pressed'],'true');
  assert.match(button.title,/flat at this zoom/);
  zoom=FIRST_FLAT_ZOOM-.01;handlers.get('zoom')();assert.deepEqual(current,OVERVIEW_PROJECTION);
  zoom=FIRST_FLAT_ZOOM;handlers.get('zoom')();handlers.get('zoom')();assert.deepEqual(current,OVERVIEW_PROJECTION);
  assert.deepEqual(changes,[OVERVIEW_PROJECTION]);
  assert.deepEqual(OVERVIEW_PROJECTION.slice(-2),[FIRST_FLAT_ZOOM,'mercator']);assert.equal(storage.size,0);
  button.fire('click');
  zoom=FIRST_FLAT_ZOOM-1;handlers.get('zoom')();assert.equal(current,'mercator');
  control.onRemove();assert.equal(handlers.size,0);
});

test('Globe floors zoom at 2 and restores the active basemap minimum in flat mode',async()=>{
  const {createGlobeControl,GLOBE_MIN_ZOOM,setBasemapMinZoom}=await import('../public/map-globe.mjs');
  const {applyBasemapRegionView}=await import('../public/preview.mjs');
  let minimum=0,zoom=0,current='mercator';
  const map={getMinZoom:()=>minimum,getZoom:()=>zoom,
    setMinZoom:z=>{minimum=z;zoom=Math.max(zoom,z);},setTransformConstrain(){},
    getStyle:()=>({}),getProjection:()=>({type:current}),setProjection:({type})=>{current=type;},
    on(){},off(){}};
  const control=createGlobeControl({storage:new Map(),document:{createElement:element}});
  const button=control.onAdd(map).child;
  assert.equal(GLOBE_MIN_ZOOM,2);
  assert.equal(zoom,2);
  assert.equal(minimum,2);
  setBasemapMinZoom(map,4);
  assert.equal(minimum,4,'preserve a stronger regional floor');
  applyBasemapRegionView(map,{id:'world'});
  assert.equal(minimum,2,'switching basemap cannot drop the Globe floor');
  button.fire('click');
  assert.equal(minimum,0,'flat mode restores the global basemap minimum');
  setBasemapMinZoom(map,1);
  button.fire('click');
  assert.equal(minimum,2);
  control.onRemove();
  assert.equal(minimum,1,'removing the control restores the latest regional floor');
});
