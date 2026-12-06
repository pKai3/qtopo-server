const {test}=require('node:test');
const assert=require('node:assert/strict');

test('3D terrain survives style changes and toggles while tiles are loading',async()=>{
  const {attachMapTerrain,TERRAIN_SOURCE}=await import('../public/map-terrain.mjs');
  const listeners=new Map(),sources={},saved=new Map();let terrain=null,pitch=0,style={layers:[]},button;
  const document={createElement:tag=>({append(node){button=node;},setAttribute(k,v){this[k]=v;},remove(){}})};
  const map={isStyleLoaded:()=>false,getStyle:()=>style,getSource:id=>sources[id],addSource:(id,s)=>sources[id]=s,removeSource:id=>delete sources[id],
    getTerrain:()=>terrain,setTerrain:value=>terrain=value,getPitch:()=>pitch,easeTo:value=>pitch=value.pitch,
    on:(event,fn)=>listeners.set(event,fn),off:event=>listeners.delete(event),addControl:c=>c.onAdd(map)};
  const location={href:'https://example.test/?terrain=mapterhorn',search:'?terrain=mapterhorn'},urls=[];
  const control=attachMapTerrain(map,{document,location,history:{replaceState:(_,__,url)=>urls.push(String(url))},storage:{setItem:(k,v)=>saved.set(k,v)}});
  assert.equal(terrain.source,TERRAIN_SOURCE,'an already installed style can activate terrain while isStyleLoaded is still false');
  assert.equal(pitch,55);
  listeners.get('style.load')();assert.equal(terrain.source,TERRAIN_SOURCE);
  button.onclick();assert.equal(terrain,null);assert.equal(sources[TERRAIN_SOURCE],undefined);assert.equal(pitch,0);
  button.onclick();assert.equal(terrain.source,TERRAIN_SOURCE,'pending tile downloads do not prevent activating terrain');
  assert.equal(saved.get('qtopo-terrain'),'mapterhorn');assert.match(urls.at(-1),/terrain=mapterhorn/);
  delete sources[TERRAIN_SOURCE];terrain=null;listeners.get('style.load')();assert.equal(terrain.source,TERRAIN_SOURCE);
  style=undefined;button.onclick();listeners.get('style.load')();assert.equal(terrain,null,'preference changed during reload is applied to the next style');
  control.onRemove();assert.equal(listeners.size,0);
});

test('tilting automatically adds terrain and returning to flat releases it after the animation',async()=>{
  const {attachMapTerrain,TERRAIN_SOURCE}=await import('../public/map-terrain.mjs');
  const listeners=new Map(),sources={};let terrain=null,pitch=0,button,animation,touchPitchEnabled=false,rotation;
  const document={createElement:()=>({append(node){button=node;},setAttribute(k,v){this[k]=v;},remove(){}})};
  const map={isStyleLoaded:()=>true,getStyle:()=>({layers:[]}),getSource:id=>sources[id],
    addSource:(id,s)=>sources[id]=s,removeSource:id=>delete sources[id],getTerrain:()=>terrain,setTerrain:value=>terrain=value,
    getPitch:()=>pitch,easeTo:value=>animation=value,dragRotate:{enable:options=>rotation=options},touchPitch:{enable:()=>touchPitchEnabled=true},
    on:(event,fn)=>listeners.set(event,fn),off:event=>listeners.delete(event),addControl:c=>c.onAdd(map)};
  const control=attachMapTerrain(map,{document,location:{search:'?terrain=off'},history:null,storage:null});
  assert.equal(terrain,null);assert.equal(touchPitchEnabled,true,'tilt gestures work from a flat map');
  assert.deepEqual(rotation,{around:'center',movement:'linear'},'right drag must not reverse on opposite sides of the map');
  pitch=20;listeners.get('pitch')();assert.equal(terrain.source,TERRAIN_SOURCE);assert.equal(button['aria-pressed'],'true');
  button.onclick();assert.equal(animation.pitch,0);assert.equal(terrain.source,TERRAIN_SOURCE,'terrain stays under the map until it reaches flat');
  pitch=10;listeners.get('pitch')();assert.equal(terrain.source,TERRAIN_SOURCE);
  pitch=0;listeners.get('pitch')();assert.equal(terrain,null);assert.equal(button['aria-pressed'],'false');
  // A camera restored from a URL also overrides a previous flat preference.
  pitch=45;listeners.get('style.load')();assert.equal(terrain.source,TERRAIN_SOURCE);
  control.onRemove();assert.equal(listeners.size,0);
});

test('tilted basemap polygons use bounded consistent detail while contour and elevation sources retain their own LOD',async()=>{
  const {attachMapTerrain,TERRAIN_SOURCE}=await import('../public/map-terrain.mjs');
  const listeners=new Map(),calls=[],previous=()=>7,base={calculateTileZoom:previous};
  let sources={base,contours:{},shade:{}},terrain=null,pitch=0;
  let style={sources:{base:{type:'vector'},contours:{type:'vector'},shade:{type:'raster-dem'}},layers:[
    {id:'glacier',type:'fill',source:'base'},{id:'glacier-pattern',type:'fill',source:'base'},
    {id:'contours',type:'line',source:'contours'},{id:'shade',type:'hillshade',source:'shade'},
  ]};
  const document={createElement:()=>({append(){},setAttribute(){},remove(){}})};
  const map={isStyleLoaded:()=>true,getStyle:()=>style,getSource:id=>sources[id],
    addSource:(id,s)=>sources[id]=s,removeSource:id=>delete sources[id],getTerrain:()=>terrain,setTerrain:value=>terrain=value,
    getPitch:()=>pitch,easeTo(){},on:(event,fn)=>listeners.set(event,fn),off:event=>listeners.delete(event),addControl:c=>c.onAdd(map),
    setSourceTileLodParams:(levels,budget,id)=>{calls.push([levels,budget,id]);sources[id].calculateTileZoom=()=>levels;listeners.get('styledata')?.();},
  };
  const control=attachMapTerrain(map,{document,location:{search:''},history:null,storage:null});
  assert.equal(calls.length,0,'flat maps keep existing source policies');
  pitch=55;listeners.get('pitch')();
  assert.deepEqual(calls,[[1,3,'base']]);assert.equal(terrain.source,TERRAIN_SOURCE);
  assert.equal(sources.contours.calculateTileZoom,undefined);assert.equal(sources.shade.calculateTileZoom,undefined);
  listeners.get('styledata')();assert.equal(calls.length,1,'style updates do not repeatedly change the source');
  const next={};sources={base:next,contours:{},shade:{}};terrain=null;listeners.get('style.load')();
  assert.equal(base.calculateTileZoom,previous,'detached sources recover their original custom policy');
  assert.deepEqual(calls,[[1,3,'base'],[1,3,'base']]);
  pitch=0;listeners.get('pitch')();
  assert.equal(next.calculateTileZoom,undefined,'returning flat restores the library default');
  pitch=55;listeners.get('pitch')();control.onRemove();
  assert.equal(next.calculateTileZoom,undefined);assert.equal(listeners.size,0);
});

test('3D caps the camera at z15 and restores the flat limit after the map untilts',async()=>{
  const {attachMapTerrain,MAPTERHORN_DEM}=await import('../public/map-terrain.mjs');
  const listeners=new Map(),sources={},limits=[];
  let maxZoom=24,zoom=17,pitch=0,terrain,button,movePulses=0;
  const document={createElement:()=>({append(node){button=node;},setAttribute(){},remove(){}})};
  const map={isStyleLoaded:()=>true,getStyle:()=>({layers:[]}),getSource:id=>sources[id],
    addSource:(id,s)=>sources[id]=s,removeSource:id=>delete sources[id],getTerrain:()=>terrain,setTerrain:value=>terrain=value,
    getPitch:()=>pitch,easeTo(){},getMaxZoom:()=>maxZoom,getZoom:()=>zoom,fire:e=>{assert.equal(e,'move');movePulses++;},
    setMaxZoom:value=>{limits.push(value);maxZoom=value;zoom=Math.min(zoom,maxZoom);},
    on:(event,fn)=>listeners.set(event,fn),off:event=>listeners.delete(event),addControl:c=>c.onAdd(map)};
  const control=attachMapTerrain(map,{document,location:{search:'?terrain=off'},storage:null,history:null});
  assert.equal(maxZoom,24);assert.equal(zoom,17);
  button.onclick();assert.equal(maxZoom,15);assert.equal(zoom,15);
  assert.equal(sources[terrain.source].maxzoom,MAPTERHORN_DEM.maxzoom,'leave native source detail unchanged');
  pitch=55;listeners.get('pitch')();
  listeners.get('style.load')();
  button.onclick();
  pitch=15;listeners.get('pitch')();assert.equal(maxZoom,15);
  pitch=0;listeners.get('pitch')();assert.equal(maxZoom,24);assert.equal(movePulses,1);
  pitch=30;listeners.get('style.load')();assert.equal(maxZoom,15);
  control.onRemove();assert.equal(maxZoom,24);
  assert.deepEqual(limits,[15,24,15,24]);
});

test('3D motion halves resolution without stopping the active drag',async()=>{
  const {attachMapTerrain}=await import('../public/map-terrain.mjs');
  const listeners=new Map(),sources={},ratios=[];
  let terrain,pitch=0,pixelRatio=2,active=false;
  const document={createElement:()=>({append(){},setAttribute(){},remove(){}})};
  const emit=event=>listeners.get(event)?.();
  const map={isStyleLoaded:()=>true,getStyle:()=>({layers:[]}),getSource:id=>sources[id],
    addSource:(id,s)=>sources[id]=s,removeSource:id=>delete sources[id],getTerrain:()=>terrain,setTerrain:value=>terrain=value,
    getPitch:()=>pitch,isMoving:()=>active,getPixelRatio:()=>pixelRatio,
    setPixelRatio:()=>assert.fail('MapLibre public resize cancels the active drag'),
    _resizeInternal(shouldConstrain){assert.equal(shouldConstrain,false);ratios.push(this._overridePixelRatio);pixelRatio=this._overridePixelRatio;emit('movestart');emit('moveend');},
    on:(event,fn)=>listeners.set(event,fn),off:event=>listeners.delete(event),addControl:c=>c.onAdd(map)};
  const control=attachMapTerrain(map,{document,location:{search:'?terrain=off'},history:null,storage:null});
  active=true;emit('movestart');assert.deepEqual(ratios,[],'flat panning keeps full resolution');
  pitch=35;emit('pitch');assert.equal(pixelRatio,1);
  emit('movestart');emit('style.load');assert.deepEqual(ratios,[1]);
  active=false;emit('moveend');assert.equal(pixelRatio,2);
  emit('movestart');emit('moveend');assert.deepEqual(ratios,[1,2],'resize events do not lower resolution');
  active=true;emit('movestart');assert.equal(pixelRatio,1);
  pitch=0;emit('pitch');assert.equal(pixelRatio,2,'untitling restores sharpness even if still moving');
  pitch=35;emit('pitch');control.onRemove();assert.equal(pixelRatio,2);
  assert.deepEqual(ratios,[1,2,1,2,1,2]);
  assert.equal(listeners.size,0);
});

test('3D clicks before the first style installs are applied when that style arrives',async()=>{
  const {attachMapTerrain,TERRAIN_SOURCE}=await import('../public/map-terrain.mjs');
  const listeners=new Map(),sources={};let terrain=null,style,pitch=0,button,installs=0;
  const document={createElement:()=>({append(node){button=node;},setAttribute(){},remove(){}})};
  const map={getStyle:()=>style,getSource:id=>sources[id],addSource:(id,source)=>{assert.ok(style);sources[id]=source;},
    removeSource:id=>delete sources[id],getTerrain:()=>terrain,setTerrain:value=>{installs++;terrain=value;},
    getPitch:()=>pitch,easeTo:options=>pitch=options.pitch,
    on:(event,listener)=>listeners.set(event,listener),off:event=>listeners.delete(event),addControl:control=>control.onAdd(map)};
  const control=attachMapTerrain(map,{document,location:{search:'?terrain=off'},storage:null,history:null});
  button.onclick();assert.equal(terrain,null);assert.equal(pitch,55);
  style={version:8,layers:[],sources:{}};
  listeners.get('style.load')();
  assert.equal(terrain.source,TERRAIN_SOURCE);assert.equal(installs,1);
  listeners.get('style.load')();assert.equal(installs,1);
  control.onRemove();
});

test('transient Mapterhorn failures retry only errored DEM tiles without reloading the source',async()=>{
  const {attachMapterhornRetry,TERRAIN_SOURCE}=await import('../public/map-terrain.mjs');
  const handlers=new Map(),browser=new Map(),calls=[];
  const sources=new Map([[TERRAIN_SOURCE,{}],['mapterhorn-hillshade',{}]]);
  const map={on:(type,fn)=>handlers.set(type,fn),off:type=>handlers.delete(type),
    getSource:id=>sources.get(id),refreshTiles:(...args)=>calls.push(args)};
  let now=0,timer;
  const recovery=attachMapterhornRetry(map,{
    events:{addEventListener:(type,fn)=>browser.set(type,fn),removeEventListener:type=>browser.delete(type)},
    now:()=>now,schedule:(fn,ms)=>(timer={fn,ms}),cancel:()=>{timer=undefined;},delays:[10,20],
  });
  const tick=()=>{const {fn,ms}=timer;timer=undefined;now+=ms;fn();};
  const tile={state:'errored',tileID:{canonical:{z:6,x:4,y:6}}};
  const other={state:'errored',tileID:{canonical:{z:6,x:5,y:6}}};
  const fail=(sourceId,tile,status)=>{
    const event={sourceId,tile,error:{status}};handlers.get('error')(event);return recovery.handles(event);
  };
  assert.equal(fail('basemap',tile,502),false,'other layers are unaffected');
  assert.equal(fail(TERRAIN_SOURCE,tile,404),false,'missing fine coverage retains MapLibre parent fallback');
  assert.equal(fail(TERRAIN_SOURCE,tile,403),false,'permanent HTTP errors are not retried');
  assert.equal(fail(TERRAIN_SOURCE,tile,502),true);
  assert.equal(fail(TERRAIN_SOURCE,other,429),true);
  assert.equal(fail('mapterhorn-hillshade',tile,undefined),true,'transport errors are retried');
  assert.equal(timer.ms,10);
  tick();
  assert.deepEqual(calls,[[TERRAIN_SOURCE,[tile.tileID.canonical,other.tileID.canonical]],['mapterhorn-hillshade',[tile.tileID.canonical]]]);
  tile.state='loaded';
  handlers.get('sourcedata')({sourceId:TERRAIN_SOURCE,tile,sourceDataType:'content'});
  assert.equal(fail(TERRAIN_SOURCE,other,502),true);
  assert.equal(timer.ms,20);tick();
  assert.deepEqual(calls.at(-1),[TERRAIN_SOURCE,[other.tileID.canonical]]);
  assert.equal(fail(TERRAIN_SOURCE,other,502),false,'persistent failures surface instead of retrying forever');
  assert.equal(timer,undefined);
  browser.get('online')();
  sources.set('mapterhorn-hillshade',{});
  handlers.get('styledata')();
  tick();
  assert.deepEqual(calls.at(-1),[TERRAIN_SOURCE,[other.tileID.canonical]],'reconnect recovers the failing source but does not touch a replaced source');
  recovery.dispose();
  assert.equal(handlers.size,0);
  assert.equal(browser.size,0);
});
