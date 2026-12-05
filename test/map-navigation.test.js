const {test}=require('node:test');
const assert=require('node:assert/strict');

test('Map and Routing links carry the exact camera while other navigation stays unchanged',async()=>{
  const {navigationCamera,attachMapNavigation}=await import('../public/map-navigation.mjs');
  const location=new URL('https://map.example/routing/?terrain=off'),listeners=new Map();
  const links=['/','/routing/','/status','https://elsewhere.example/'].map(href=>({href,events:new Map(),addEventListener(k,v){this.events.set(k,v);},removeEventListener(k){this.events.delete(k);}}));
  const camera={center:{lng:153.127836412,lat:-28.13478913},zoom:16.124317,bearing:-28.12387,pitch:47.3491};
  const map={getCenter:()=>camera.center,getZoom:()=>camera.zoom,getBearing:()=>camera.bearing,getPitch:()=>camera.pitch,on:(k,v)=>listeners.set(k,v),off:k=>listeners.delete(k)};
  const stop=attachMapNavigation(map,{document:{querySelectorAll:()=>links},location});
  for(const link of links.slice(0,2)){
    const url=new URL(link.href,location);assert.equal(url.searchParams.get('terrain'),'mapterhorn');
    assert.deepEqual(navigationCamera(url),{center:[camera.center.lng,camera.center.lat],zoom:camera.zoom,bearing:camera.bearing,pitch:camera.pitch});
  }
  assert.equal(links[2].href,'/status');assert.equal(links[3].href,'https://elsewhere.example/');
  camera.center={lng:12,lat:35};camera.pitch=0;listeners.get('moveend')();
  assert.deepEqual(navigationCamera(new URL(links[1].href,location)).center,[12,35]);assert.match(links[1].href,/terrain=off/);
  camera.zoom=14.123456789;links[0].events.get('pointerdown')();assert.equal(navigationCamera(new URL(links[0].href,location)).zoom,camera.zoom);
  stop();assert.equal(listeners.has('moveend'),false);assert.equal(links[0].events.size,0);
});

test('invalid or partial camera parameters do not replace page defaults',async()=>{
  const {navigationCamera}=await import('../public/map-navigation.mjs');
  for(const value of ['',',0,10,0,0','0,0,10,0','0,0,10,0,0,1','181,0,10,0,0','0,86,10,0,0','0,0,NaN,0,0','0,0,25,0,0','0,0,10,0,-1'])assert.equal(navigationCamera({search:'?view='+value}),null,value);
});


test('Map enters a new routing study and cancellation carries the current camera back without a new-study marker',async()=>{
  const {attachMapNavigation,navigationCamera,mapNavigationURL}=await import('../public/map-navigation.mjs');
  const location=new URL('https://map.example/?view=1,2,3,4,5'),link={href:'/routing/',addEventListener(){},removeEventListener(){}};
  let center={lng:152.123456789,lat:-28.345678901};
  const map={getCenter:()=>center,getZoom:()=>16.123456789,getBearing:()=>24.123456789,getPitch:()=>40.123456789,on(){},off(){}};
  attachMapNavigation(map,{document:{querySelectorAll:()=>[link]},location});
  const routing=new URL(link.href,location);assert.equal(routing.searchParams.get('new'),'1');
  assert.deepEqual(navigationCamera(routing).center,[center.lng,center.lat]);
  center={lng:153.987654321,lat:-27.123456789};
  const back=new URL(mapNavigationURL(map,'/?new=1',{location:routing}),location);
  assert.equal(back.pathname,'/');assert.equal(back.searchParams.has('new'),false);
  assert.deepEqual(navigationCamera(back),{center:[center.lng,center.lat],zoom:16.123456789,bearing:24.123456789,pitch:40.123456789});
});

test('shared Map/Routing navigation keeps the map instance, browser history and modified links',async()=>{
  const {attachMapNavigation}=await import('../public/map-navigation.mjs');
  const location=new URL('https://map.example/?provider=canada&profile=default'),events=new Map(),calls=[],historyCalls=[];
  const links=['/','/routing/'].map(href=>({href,attributes:{},events:new Map(),addEventListener(k,v){this.events.set(k,v);},removeEventListener(k){this.events.delete(k);},setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];},hasAttribute(k){return k in this.attributes;}}));
  const map={getCenter:()=>({lng:-115.5,lat:51.2}),getZoom:()=>12.5,getBearing:()=>32,getPitch:()=>45,on(){},off(){}};
  const history={pushState(_s,_t,url){historyCalls.push(url);location.href=new URL(url,location).href;},replaceState(_s,_t,url){location.href=new URL(url,location).href;}};
  const navigation=attachMapNavigation(map,{document:{querySelectorAll:()=>links},location,history,window:{addEventListener(k,v){events.set(k,v);},removeEventListener(k){events.delete(k);}},onNavigate:async value=>calls.push(value)});
  let prevented=false;
  links[1].events.get('click')({button:0,ctrlKey:true,currentTarget:links[1],preventDefault(){prevented=true;}});
  assert.equal(prevented,false);assert.equal(calls.length,0);
  await navigation.navigate('routing');
  assert.deepEqual(calls,[{mode:'routing',newStudy:true}]);assert.equal(location.pathname,'/routing/');
  assert.equal(location.searchParams.get('provider'),'canada');assert.equal(location.searchParams.get('new'),'1');
  assert.equal(links[1].attributes['aria-current'],'page');
  await navigation.navigate('routing');assert.equal(calls.length,1,'current mode does not reset a draft');
  await navigation.navigate('map');assert.equal(location.pathname,'/');assert.equal(location.searchParams.has('new'),false);
  assert.equal(calls.length,2);assert.equal(historyCalls.length,2);
  location.pathname='/routing/';events.get('popstate')();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.at(-1),{mode:'routing',newStudy:true});assert.equal(historyCalls.length,2,'Back does not push another entry');
  navigation();assert.equal(events.size,0);assert.equal(links[0].events.size,0);
});

test('mode changes are serialized and a failed switch restores its URL',async()=>{
  const {attachMapNavigation}=await import('../public/map-navigation.mjs');
  const location=new URL('https://map.example/'),calls=[];let finish;
  const history={pushState(_s,_t,url){location.href=new URL(url,location).href;},replaceState(_s,_t,url){location.href=new URL(url,location).href;}};
  const map={getCenter:()=>({lng:1,lat:2}),getZoom:()=>3,getBearing:()=>0,getPitch:()=>0,on(){},off(){}};
  const navigation=attachMapNavigation(map,{document:{querySelectorAll:()=>[]},location,history,onNavigate:async value=>{calls.push(value.mode);if(value.mode==='routing')await new Promise(resolve=>{finish=resolve;});}});
  const first=navigation.navigate('routing'),second=navigation.navigate('map');
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(calls,['routing']);
  finish();await Promise.all([first,second]);assert.deepEqual(calls,['routing','map']);assert.equal(location.pathname,'/');
  navigation();
  const failing=attachMapNavigation(map,{document:{querySelectorAll:()=>[]},location,history,onNavigate:async()=>{throw new Error('Failed to load controls');}});
  await assert.rejects(failing.navigate('routing'),/Failed to load/);assert.equal(location.pathname,'/');failing();
});


test('legacy map hashes remain valid entry links while full precision view takes precedence',async()=>{
  const {navigationCamera}=await import('../public/map-navigation.mjs');
  assert.deepEqual(navigationCamera(new URL('https://map.example/#12.3/51.2/-115.5/32/45')),{center:[-115.5,51.2],zoom:12.3,bearing:32,pitch:45});
  assert.deepEqual(navigationCamera(new URL('https://map.example/?view=1,2,3,4,5#12.3/51.2/-115.5')),{center:[1,2],zoom:3,bearing:4,pitch:5});
  assert.equal(navigationCamera(new URL('https://map.example/#hello')),null);
});

test('M and R activate the live links while Tab from the canvas goes to search, not from other controls',async()=>{
  const {attachMapNavigation,navigationCamera}=await import('../public/map-navigation.mjs');
  const location=new URL('https://map.example/?provider=canada'),calls=[],handlers=new Map(),domListeners=new Map();
  let dialogOpen=false,popoverOpen=false;
  const body={},other={},canvas={matches:selector=>selector==='.maplibregl-canvas'},input={closest:selector=>selector.split(',').includes('input')},editor={isContentEditable:true};
  const search={focus(){doc.activeElement=search;},getClientRects:()=>[{}],closest:selector=>selector.split(',').includes('input')};
  const links=['/','/routing/'].map(href=>({href,attributes:{},events:new Map(),addEventListener(k,v){this.events.set(k,v);},removeEventListener(k){this.events.delete(k);},setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];},hasAttribute(k){return k in this.attributes;},click(){this.events.get('click')({button:0,currentTarget:this,preventDefault(){}});}}));
  const doc={
    body,activeElement:body,querySelectorAll:()=>links,
    querySelector:selector=>(selector.includes('dialog')?dialogOpen:popoverOpen)?{}:null,
    getElementById:id=>id==='map-search-input'?search:null,
    addEventListener:(k,v)=>domListeners.set(k,v),removeEventListener:k=>domListeners.delete(k),
  };
  const key=(key,options={})=>{
    let prevented=false;
    domListeners.get('keydown')({key,target:body,...options,preventDefault(){prevented=true;}});
    return prevented;
  };
  const history={pushState(_s,_t,url){location.href=new URL(url,location).href;},replaceState(_s,_t,url){location.href=new URL(url,location).href;}};
  let zoom=10;
  const map={getCenter:()=>({lng:-115.5,lat:51.2}),getZoom:()=>zoom,getBearing:()=>4,getPitch:()=>0,on:(k,v)=>handlers.set(k,v),off:k=>handlers.delete(k)};
  const detach=attachMapNavigation(map,{document:doc,location,history,onNavigate:async value=>calls.push(value)});
  assert.equal(links[0].attributes['aria-keyshortcuts'],'M');assert.equal(links[1].attributes['aria-keyshortcuts'],'R');
  assert.equal(key('M'),false,'current page is not restarted');
  for(const options of [{repeat:true},{altKey:true},{ctrlKey:true},{metaKey:true},{shiftKey:true},{isComposing:true},{defaultPrevented:true},{target:input},{target:editor}]){
    assert.equal(key('r',options),false);
  }
  dialogOpen=true;assert.equal(key('r'),false);assert.equal(key('Tab',{target:canvas}),false);dialogOpen=false;
  popoverOpen=true;assert.equal(key('r'),false);popoverOpen=false;
  links[1].hidden=true;assert.equal(key('r'),false);links[1].hidden=false;
  zoom=12.583;assert.equal(key('R'),true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[{mode:'routing',newStudy:true}]);
  assert.equal(location.pathname,'/routing/');assert.equal(location.searchParams.get('provider'),'canada');assert.equal(location.searchParams.get('new'),'1');
  assert.equal(navigationCamera(location).zoom,zoom,'opens at the current camera, not the last moveend');
  assert.equal(key('R'),false,'does not reset a routing draft');
  assert.equal(key('m'),true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(location.pathname,'/');assert.equal(location.searchParams.has('new'),false);
  assert.equal(key('Tab',{target:other}),false);
  assert.equal(key('Tab',{target:canvas,shiftKey:true}),false);
  assert.equal(key('Tab',{target:canvas}),true);assert.strictEqual(doc.activeElement,search);
  assert.equal(key('Tab',{target:search}),false,'Tab leaves search normally');
  doc.activeElement=body;assert.equal(key('Tab'),true);assert.strictEqual(doc.activeElement,search);
  detach();assert.equal(domListeners.size,0);
});
