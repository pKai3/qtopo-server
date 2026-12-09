'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createFindMyLocationControl,createStartupMapLocation,shouldCenterOnOpen}=require('../public/startup-map-location.mjs');
const {attachMapNavigation}=require('../public/map-navigation.mjs');
const position={coords:{longitude:-123.12345678,latitude:49.12345678}};
const url=(path='/')=>new URL('https://www.example.test'+path);
const nav=type=>({getEntriesByType:name=>name==='navigation'?[{type}]:[]});
const flushed=()=>new Promise(resolve=>setImmediate(resolve));
function harness({location=url(),type='navigate',permission='granted',permissions}={}){
  let success,failure;const jumps=[],requested=[],events=new Map();
  const container=new EventTarget(),map={
    getContainer:()=>container,getZoom:()=>10,
    on:(event,fn)=>events.set(event,new Set([...(events.get(event)||[]),fn])),
    off:(event,fn)=>events.get(event)?.delete(fn),
    jumpTo:camera=>{jumps.push(camera);map.fire('moveend');},
    fire:(event,payload)=>{for(const fn of events.get(event)||[])fn(payload);},
  };
  const startup=createStartupMapLocation({location,performance:nav(type),
    permissions:permissions??{query:async value=>{assert.deepEqual(value,{name:'geolocation'});return {state:permission};}},
    geolocation:{getCurrentPosition(ok,err,options){success=ok;failure=err;requested.push(options);}},
  });
  return {map,container,startup,requested,jumps,success:value=>success(value),failure:e=>failure(e)};
}

test('only a fresh plain Map URL may use browser location to centre',()=>{
  assert.equal(shouldCenterOnOpen(url(),nav('navigate')),true);
  for(const path of ['/?view=1,2,3,0,0','/?viewRoute=saved&route=id','/?provider=world','/?utm_source=test','/#13/48/152','/#other','/routing/','/account/'])
    assert.equal(shouldCenterOnOpen(url(path),nav('navigate')),false,path);
  for(const type of ['reload','back_forward','prerender'])
    assert.equal(shouldCenterOnOpen(url(),nav(type)),false,type);
  assert.equal(shouldCenterOnOpen(url(),{navigation:{type:1}}),false);
  assert.equal(shouldCenterOnOpen(url(),{navigation:{type:0}}),true);
});

test('a fresh browse map uses its granted startup fix once without making it shareable',async()=>{
  const h=harness();
  h.startup.attach(h.map);h.startup.attach(h.map);
  await flushed();
  assert.deepEqual(h.requested,[{enableHighAccuracy:false,maximumAge:0,timeout:10000}]);
  h.success(position);h.success(position);
  assert.deepEqual(h.jumps,[{center:[position.coords.longitude,position.coords.latitude],zoom:13}]);
  assert.equal(h.startup.mayWriteCamera(),false);
  h.map.fire('movestart',{originalEvent:{}});
  assert.equal(h.startup.mayWriteCamera(),true);
  h.startup.dispose();
});

test('undecided permission can be requested on a targeted Map or reload without centering',async()=>{
  for(const args of [{location:url('/?provider=canada')},{type:'reload'}]){
    const h=harness({...args,permission:'prompt'});
    h.startup.attach(h.map);await flushed();
    assert.equal(h.requested.length,1);
    h.success(position);
    assert.deepEqual(h.jumps,[]);
    assert.equal(h.startup.mayWriteCamera(),true);
  }
  const granted=harness({location:url('/?view=-45,10,12,0,0')});
  granted.startup.attach(granted.map);await flushed();
  assert.equal(granted.requested.length,0);
  const denied=harness({permission:'denied'});
  denied.startup.attach(denied.map);await flushed();
  assert.equal(denied.requested.length,0);
  const routing=harness({location:url('/routing/'),permission:'prompt'});
  routing.startup.attach(routing.map);await flushed();
  assert.equal(routing.requested.length,0);
});

test('late location replies cannot override a map gesture, search choice, routing entry or removed map',async()=>{
  for(const cancel of [
    h=>h.container.dispatchEvent(new Event('pointerdown')),h=>h.startup.cameraInput(),
    h=>h.startup.cancel(),h=>h.map.fire('remove'),
  ]){
    const h=harness();h.startup.attach(h.map);await flushed();
    cancel(h);h.success(position);
    assert.equal(h.jumps.length,0);
  }
  let browsing=true;
  const h=harness();h.startup.attach(h.map,{isBrowsing:()=>browsing});await flushed();
  browsing=false;h.success(position);assert.equal(h.jumps.length,0);
});

test('unqueryable permission falls back gracefully, and a late permission denial is silent',async()=>{
  const h=harness({location:url('/?view=0,0,10,0,0'),permissions:{query:()=>{throw new Error('Unsupported');}}});
  h.startup.attach(h.map);await flushed();assert.equal(h.requested.length,1);
  h.success(position);assert.equal(h.jumps.length,0);
  const fresh=harness({permission:'prompt'});fresh.startup.attach(fresh.map);await flushed();
  fresh.failure({code:1});fresh.success(position);assert.equal(fresh.jumps.length,0);
});

test('private startup coordinates stay out of both the current URL and mode links',async()=>{
  const location=url(),h=harness({location});
  const mapLink=new EventTarget(),routingLink=new EventTarget();
  mapLink.href=location.origin+'/';routingLink.href=location.origin+'/routing/';
  let center={lng:153,lat:-27},written=[];
  Object.assign(h.map,{getCenter:()=>center,getBearing:()=>0,getPitch:()=>0,jumpTo(camera){
    center={lng:camera.center[0],lat:camera.center[1]};this.fire('moveend');
  }});
  const history={state:{},replaceState:(_state,_title,path)=>{written.push(path);location.href=new URL(path,location).href;}};
  const document={querySelectorAll:()=>[mapLink,routingLink],addEventListener(){},removeEventListener(){}};
  attachMapNavigation(h.map,{document,location,history,writeMapAddress:true,mayWriteCamera:h.startup.mayWriteCamera});
  h.startup.attach(h.map);await flushed();
  const before=written.length;
  h.success(position);h.map.fire('moveend');
  assert.equal(written.length,before);
  for(const value of [location.href,mapLink.href,routingLink.href])assert.doesNotMatch(value,/123\.12345678/);
  h.startup.cameraInput();
  center={lng:-122,lat:49};h.map.fire('moveend');
  assert.equal(location.searchParams.get('view'),'-122,49,10,0,0');
});


test('Find my location keeps MapLibre tracking and limits the flight to at most three seconds',()=>{
  class GeolocateControl {constructor(options){this.options=options;}}
  const {options}=createFindMyLocationControl(GeolocateControl);
  assert.equal(options.trackUserLocation,true);
  assert.equal(options.positionOptions.enableHighAccuracy,true);
  assert.deepEqual(options.fitBoundsOptions,{maxZoom:15,maxDuration:3000});
});
