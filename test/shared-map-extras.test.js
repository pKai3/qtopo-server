const {test}=require('node:test');
const assert=require('node:assert/strict');
function fixture() {
  const events=new Map(),doc={hidden:false,addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)};
  doc.createElement=tag=>({tagName:tag,ownerDocument:doc,children:[],attributes:{},style:{},classList:{add(){}},
    append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},setAttribute(name,value){this.attributes[name]=value;}});
  const container=doc.createElement('div'),listeners=new Map(),changes=[];
  const sources={basemap:{type:'vector'},contours:{type:'vector'},evidence:{type:'geojson'}};
  const layer=(id,source,name,visibility='visible')=>({id,source,'source-layer':name,layout:{visibility}});
  const style={sources,layers:[layer('native-trails','basemap','Paths'),layer('native-contours','basemap','Contours'),layer('native-hidden','basemap','Roads','none'),layer('contours','contours','contours'),layer('routing-evidence-trails','evidence',undefined),layer('attempts','evidence',undefined)]};
  const map={on:(name,fn)=>listeners.set(name,fn),off:name=>listeners.delete(name),getStyle:()=>style,getSource:id=>sources[id],getLayer:id=>style.layers.find(l=>l.id===id),
    getLayoutProperty(id,key){return this.getLayer(id)?.layout?.[key];},setLayoutProperty(id,key,value){const l=this.getLayer(id);l.layout||={};l.layout[key]=value;changes.push(id);},
    addSource(id,s){sources[id]=s;},removeSource(id){delete sources[id];},addLayer(l){style.layers.push(l);},removeLayer(id){style.layers=style.layers.filter(l=>l.id!==id);}};
  const find=(root,predicate)=>{if(typeof root!=='object')return;return predicate(root)?root:root.children?.map(child=>find(child,predicate)).find(Boolean);};
  return {doc,container,events,map,listeners,changes,style,find:predicate=>find(container,predicate)};
}
function watches(){const started=[],stopped=[];return {started,stopped,watch:options=>{started.push(options);return {destroy(){stopped.push(options);}};}};}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('shared Map extras preserve route layers and restore baseline visibility when leaving Map',async()=>{
  const {createSharedMapExtras}=await import('../public/shared-map-extras.mjs'),f=fixture(),w=watches();let mode='vector';
  const panel=createSharedMapExtras({...f,getView:()=>({mode,provider:'auto'}),storage:{getItem:()=> '0'},watchRelief:w.watch,watchContours:w.watch});
  assert.equal(f.container.hidden,true);assert.equal(w.started.length,0);
  panel.setEnabled(true);assert.equal(w.started.length,2);
  const label=f.find(el=>el.tagName==='label'&&el.children.includes('Trails')),input=label.children[0];input.checked=false;input.onchange();
  assert.equal(f.map.getLayoutProperty('native-trails','visibility'),'none');
  assert.equal(f.map.getLayoutProperty('routing-evidence-trails','visibility'),'visible');
  const contours=f.find(el=>el.tagName==='label'&&el.children.includes('Contours')).children[0];contours.checked=false;contours.onchange();
  assert.equal(f.map.getLayoutProperty('native-contours','visibility'),'none');assert.equal(f.map.getLayoutProperty('contours','visibility'),'visible');
  assert.equal(f.map.getLayoutProperty('native-hidden','visibility'),'none','preexisting hidden basemap classes stay hidden');
  panel.setEnabled(true);assert.equal(w.started.length,2,'enabling an enabled panel does not duplicate watchers');
  mode='raster';panel.sync();assert.equal(f.map.getLayoutProperty('native-trails','visibility'),'visible');
  assert.equal(f.find(el=>el.tagName==='fieldset').disabled,true);
  mode='vector';panel.sync();assert.equal(f.map.getLayoutProperty('native-trails','visibility'),'none');
  panel.setEnabled(false);assert.equal(w.stopped.length,2);assert.equal(f.map.getLayoutProperty('native-trails','visibility'),'visible');
  const length=f.changes.length;f.listeners.get('style.load')();assert.equal(f.changes.length,length,'inactive extras do not mutate routing style');
  panel.dispose();assert.equal(f.listeners.size,0);assert.equal(f.events.size,0);assert.equal(f.container.children.length,0);
});

test('Backroad overlays stay in the shared layer panel and ignore map-only basemap filters',async()=>{
  const {createSharedMapExtras}=await import('../public/shared-map-extras.mjs');
  const {attachBackroadStatus,BACKROAD_SOURCE}=await import('../public/backroad-status.mjs');
  const f=fixture(),w=watches(),mapLayers=f.doc.createElement('div'),backroads=f.doc.createElement('div');
  mapLayers.append(backroads,f.container);
  f.map.getBounds=()=>({getWest:()=>-125,getEast:()=>-124,getSouth:()=>49,getNorth:()=>50});
  f.map.getZoom=()=>12;
  const create=f.doc.createElement;
  f.doc.createElement=tag=>{const node=create(tag);node.style.setProperty=()=>{};return node;};
  const instance=attachBackroadStatus(f.map,{container:backroads,enabled:true});
  const dropdown=backroads.children[0],toggle=dropdown.children[1].children[0].children[0];
  dropdown.open=true;toggle.checked=true;toggle.onchange();
  f.map.addSource('qtopo-backroad-context-closures',{type:'vector'});
  f.map.addLayer({id:'qtopo-backroad-context-closures-fill',source:'qtopo-backroad-context-closures','source-layer':'zones'});
  const overlayIds=['qtopo-backroad-road','qtopo-backroad-context-closures-fill'];

  const panel=createSharedMapExtras({...f,getView:()=>({mode:'vector'}),storage:{getItem:()=> '0'},watchRelief:w.watch,watchContours:w.watch});
  panel.setEnabled(true);
  const roads=f.find(el=>el.tagName==='label'&&el.children.includes('Roads')).children[0];
  roads.checked=false;roads.onchange();
  const roadSource=f.map.getSource(BACKROAD_SOURCE);
  for(const enabled of [true,false,true,false]){
    panel.setEnabled(enabled);
    assert.equal(mapLayers.children[0],backroads);
    assert.equal(backroads.children[0],dropdown);
    assert.equal(backroads.hidden,false);
    assert.equal(dropdown.open,true);
    assert.equal(toggle.checked,true);
    assert.equal(f.map.getSource(BACKROAD_SOURCE),roadSource);
    for(const id of overlayIds)assert.notEqual(f.map.getLayoutProperty(id,'visibility'),'none',id);
  }
  instance.setEnabled(false);
  assert.equal(backroads.hidden,true);
  assert.equal(f.map.getSource(BACKROAD_SOURCE),undefined);
  panel.dispose();
});

test('legacy regions, live copy and catalog publication use the same map with bounded lifetimes',async()=>{
  const {createSharedMapExtras}=await import('../public/shared-map-extras.mjs'),f=fixture(),w=watches(),copied=[],published=[];
  const panel=createSharedMapExtras({...f,storage:{getItem:()=> '0'},getView:()=>({mode:'vector',provider:'auto',liveURL:'https://map.example/live/{z}/{x}/{y}.png'}),copy:async url=>copied.push(url),onProfiles:profiles=>published.push(profiles),watchRelief:w.watch,watchContours:w.watch});
  panel.setEnabled(true);
  const regions=f.find(el=>el.className==='shared-map-regions').children[0];regions.checked=true;regions.onchange();
  assert.equal(f.map.getSource('shared-map-regions').data,'/regions.geojson');assert.ok(f.map.getLayer('shared-map-regions-labels'));
  await f.find(el=>el.tagName==='button').onclick();assert.equal(copied.length,1);
  w.started[0].onProfiles([{id:'default',revision:'a'}]);w.started[1].onProfiles([{id:'default',revision:'a'}]);assert.equal(published.length,1);
  panel.setEnabled(false);assert.equal(f.map.getLayoutProperty('shared-map-regions','visibility'),'none');
  w.started[0].onProfiles([{id:'default',revision:'b'}]);assert.equal(published.length,1,'stale watcher results cannot modify Routing');
  panel.setEnabled(true);assert.equal(w.started.length,4);assert.equal(f.map.getLayoutProperty('shared-map-regions','visibility'),'visible');
  panel.dispose();assert.equal(f.map.getSource('shared-map-regions'),undefined);assert.equal(w.stopped.length,4);
});

test('publication watchers follow the active region without adding preparation status to the map menu',async()=>{
  const {createSharedMapExtras}=await import('../public/shared-map-extras.mjs'),f=fixture(),relief=watches(),contours=watches();let provider='canada';
  const panel=createSharedMapExtras({...f,getView:()=>({mode:'vector',provider}),storage:{getItem:()=> '0'},watchRelief:relief.watch,watchContours:contours.watch});
  panel.setEnabled(true);assert.equal(relief.started.length,1);assert.equal(contours.started.length,0);
  assert.ok(relief.started[0].element,'hillshade status stays available inside Server activity');
  provider='auto';f.listeners.get('moveend')();assert.equal(contours.started.length,1);
  assert.equal(contours.started[0].element,undefined,'NSW preparation belongs on Status');
  provider='qld';panel.sync();assert.equal(contours.stopped.length,1);
  provider='nsw';panel.sync();assert.equal(contours.started.length,2);
  provider='canada';f.listeners.get('moveend')();assert.equal(contours.stopped.length,2);
  panel.setEnabled(false);provider='auto';f.listeners.get('moveend')();assert.equal(contours.started.length,2,'routing mode never restarts map watchers');panel.dispose();
});

test('activity polling cancels hidden work and cannot spawn duplicate timers after fast mode switches',async()=>{
  const {createSharedMapExtras}=await import('../public/shared-map-extras.mjs'),f=fixture(),w=watches(),requests=[],timers=new Map();let id=0;
  const fetchImpl=(url,{signal})=>new Promise(resolve=>requests.push({url,signal,resolve}));
  const panel=createSharedMapExtras({...f,storage:{getItem:()=> '1',setItem(){}},fetchImpl,watchRelief:w.watch,watchContours:w.watch,setTimer:(fn,delay)=>{timers.set(++id,{fn,delay});return id;},clearTimer:id=>timers.delete(id)});
  panel.setEnabled(true);assert.equal(requests.length,1);assert.equal(requests[0].url,'/readyz');
  panel.setEnabled(false);assert.equal(requests[0].signal.aborted,true);
  panel.setEnabled(true);assert.equal(requests.length,2);
  const response=()=>Response.json({renderer:{activeByPriority:{requested:1,neighbours:0,zoom:0},queuedByPriority:{requested:0},concurrency:4},prefetch:{enabled:true},settings:{renderQueueLimit:20,prefetchQueueLimit:20}});
  requests[0].resolve(response());requests[1].resolve(response());await tick();
  assert.equal([...timers.values()].filter(t=>t.delay===1000).length,1,'only the current generation schedules its next request');
  f.doc.hidden=true;f.events.get('visibilitychange')();assert.equal(timers.size,0);
  f.doc.hidden=false;f.events.get('visibilitychange')();assert.equal(requests.length,3);
  panel.dispose();assert.equal(requests[2].signal.aborted,true);requests[2].resolve(response());await tick();assert.equal(timers.size,0);
});


test('Server activity has a separate icon link that preserves the map tab',async()=>{
  const {createSharedMapExtras}=await import('../public/shared-map-extras.mjs'),f=fixture(),w=watches();
  const panel=createSharedMapExtras({...f,storage:{getItem:()=> '0'},watchRelief:w.watch,watchContours:w.watch});
  const wrapper=f.find(el=>el.className==='map-status-access');
  const [activity,link]=wrapper.children;
  assert.equal(activity.children[0].textContent,'Server activity');
  assert.equal(activity.open,false);assert.equal(link.tagName,'a');
  assert.equal(link.href,'/status');assert.equal(link.target,'_blank');assert.equal(link.rel,'noopener');
  assert.match(link.attributes['aria-label'],/server status/);
  panel.dispose();
});

test('the same Show on map disclosure keeps DEM coverage available in both Map and Routing',async()=>{
  const {createSharedMapExtras}=await import('../public/shared-map-extras.mjs'),f=fixture(),w=watches();
  const coverage=f.doc.createElement('div');coverage.id='dem-coverage-browser';
  const panel=createSharedMapExtras({...f,showOnMapContent:coverage,watchRelief:w.watch,watchContours:w.watch,getView:()=>({mode:'vector',provider:'auto'})});
  const disclosure=f.find(el=>el.tagName==='details'&&el.children[0]?.textContent==='Show on map');
  assert.equal(disclosure.children.includes(coverage),true);
  panel.setEnabled(false);
  assert.equal(f.container.hidden,false);
  assert.equal(f.find(el=>el.tagName==='fieldset').hidden,true);
  assert.equal(f.find(el=>el.className==='map-status-access').hidden,true);
  assert.equal(w.started.length,0);
  panel.setEnabled(true);
  assert.equal(f.find(el=>el.tagName==='fieldset').hidden,false);
  assert.equal(f.find(el=>el.className==='map-status-access').hidden,false);
  assert.equal(w.started.length,2);
  panel.dispose();
});
