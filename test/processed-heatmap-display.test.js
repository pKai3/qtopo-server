const {test}=require('node:test');
const assert=require('node:assert/strict');

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const outcome=promise=>promise.then(value=>({value}),error=>({error}));
const settings=(patch={})=>({heatmap:true,heatmapView:'processed',heatmapActivity:'all',heatmapColor:'orange',heatmapOpacity:.7,...patch});
function heat(columns=4,rows=4) {return {z:15,minX:100,minY:100,columns,rows,tileSize:512,data:new Uint8Array(columns*rows*512*512).fill(16)};}
const longitude=x=>x/2**15*360-180;
const latitude=y=>Math.atan(Math.sinh(Math.PI*(1-2*y/2**15)))*180/Math.PI;
const bounds=h=>[longitude(h.minX),latitude(h.minY+h.rows),longitude(h.minX+h.columns),latitude(h.minY)];

async function fixture(t,options={}) {
  const {createProcessedHeatmapDisplay}=await import('../tools/route-review/processed-heatmap-display.mjs');
  const originals={OffscreenCanvas:global.OffscreenCanvas,createImageBitmap:global.createImageBitmap};
  const bitmaps=[],canvases=[],workers=[],calls=[],statuses=[],protocols=new Map();
  class Canvas {
    constructor(width,height){this.width=width;this.height=height;this.drawn=[];this.clips=[];this.clears=[];canvases.push(this);}
    getContext(){return {drawImage:(...args)=>this.drawn.push(args),beginPath(){},rect:(...args)=>this.clips.push(args),clip(){},clearRect:(...args)=>this.clears.push(args),save(){},restore(){}};}
  }
  global.OffscreenCanvas=Canvas;
  global.createImageBitmap=async source=>{const bitmap={width:512,height:512,source,closed:false,close(){this.closed=true;}};bitmaps.push(bitmap);return bitmap;};
  let styleReady=true,style={version:8,sources:{},layers:[{id:'background',type:'background'},{id:'boundary',type:'line'},{id:'labels',type:'symbol'}]};
  const map={
    getStyle:()=>styleReady?style:undefined,getSource:id=>style.sources[id],getLayer:id=>style.layers.find(layer=>layer.id===id),
    addSource(id,value){assert.ok(styleReady,'the style must be ready before adding sources');assert.equal(style.sources[id],undefined);style.sources[id]=value;},
    removeSource(id){assert.ok(!style.layers.some(layer=>layer.source===id));delete style.sources[id];},
    addLayer(layer,before){assert.ok(styleReady,'the style must be ready before adding layers');assert.equal(this.getLayer(layer.id),undefined);const index=style.layers.findIndex(item=>item.id===before);style.layers.splice(index<0?style.layers.length:index,0,structuredClone(layer));},
    removeLayer(id){style.layers=style.layers.filter(layer=>layer.id!==id);},
    setPaintProperty(id,key,value){const layer=this.getLayer(id);assert.ok(layer);layer.paint[key]=value;},moveLayer(){},
    resetStyle(){style={version:8,sources:{},layers:[{id:'labels',type:'symbol'}]};},setStyleReady(value){styleReady=value;},
  };
  const maplibre={addProtocol(name,fn){assert.equal(protocols.has(name),false);protocols.set(name,fn);},removeProtocol(name){protocols.delete(name);}};
  const makeWorker=()=>{
    const worker={terminated:false,onmessage:null,onerror:null,
      postMessage(message,transfer){assert.equal(this.terminated,false);calls.push({worker:this,message,transfer});},
      terminate(){this.terminated=true;},
      finish(call,bytes=new Uint8Array([1,2,3,4]).buffer){this.onmessage?.({data:{id:call.message.id,bytes}});},
    };workers.push(worker);return worker;
  };
  const display=createProcessedHeatmapDisplay(map,maplibre,{workers:1,makeWorker,onStatus:text=>statuses.push(text),...options});
  t.after(()=>{display.dispose();for(const [key,value]of Object.entries(originals)){if(value===undefined)delete global[key];else global[key]=value;}});
  const request=(z,x,y,{controller=new AbortController(),url}={})=>{
    url??=map.getSource('strava-processed').tiles[0].replace('{z}',z).replace('{x}',x).replace('{y}',y);
    return {controller,result:outcome(protocols.get('qtopo-processed-heat')({url},controller))};
  };
  return {display,map,workers,calls,bitmaps,canvases,statuses,protocols,request,Canvas};
}

test('processed display reuses routing input, transfers only the neighbouring tile window and preserves the source buffer',async t=>{
  const f=await fixture(t),h=heat(),input=Promise.resolve(h);
  f.display.update(settings(),{key:'study@one',bounds:bounds(h),heat:input});
  assert.strictEqual(f.display.heatmapFor('study@one','all'),input);
  assert.equal(f.display.heatmapFor('other','all'),null);assert.equal(f.display.heatmapFor('study@one','ride'),null);
  await tick();const request=f.request(15,101,101);await tick();
  assert.equal(f.calls.length,1);const call=f.calls[0];
  assert.equal(call.message.size,512);
  assert.equal(call.message.heat.columns,3);assert.equal(call.message.heat.rows,3);
  assert.equal(call.message.heat.data.byteLength,9*512*512);assert.notStrictEqual(call.message.heat.data,h.data);
  assert.deepEqual(call.transfer,[call.message.heat.data.buffer]);assert.equal(h.data.byteLength,16*512*512);
  call.worker.finish(call);const result=await request.result;assert.equal(result.error,undefined);
  assert.equal(f.canvases[0].drawn.length,1);assert.equal(f.bitmaps[0].closed,true,'decoded native tile is released after composition');
  result.value.data.close();
});

test('combined processed heat loans and tile work are invalidated when personal membership changes',async t=>{
  const f=await fixture(t),h=heat(),first=Promise.resolve(h),context={key:'study',bounds:bounds(h)},revision='a'.repeat(24);
  f.display.update(settings({heatmapSource:'combined',heatmapRevision:revision}),{...context,heat:first});await tick();
  assert.strictEqual(f.display.heatmapFor('study','all','combined',revision),first);
  for(const source of ['global','personal'])assert.equal(f.display.heatmapFor('study','all',source,revision),null);
  const old=f.request(15,100,100),oldCall=f.calls[0],next=Promise.resolve({...h,data:h.data.slice()}),updated='b'.repeat(24);
  f.display.update(settings({heatmapSource:'combined',heatmapRevision:updated}),{...context,heat:next});await tick();
  assert.equal((await old.result).error?.name,'AbortError');assert.equal(oldCall.worker.terminated,true);
  assert.equal(f.display.heatmapFor('study','all','combined',revision),null);
  assert.strictEqual(f.display.heatmapFor('study','all','combined',updated),next);
  const current=f.request(15,100,100),call=f.calls.at(-1);assert.notStrictEqual(call,oldCall);
  call.worker.finish(call);assert.equal((await current.result).error,undefined);
});

test('duplicate tiles share work, palette changes preserve heat input and a replacement map style reinstalls the selected view',async t=>{
  const f=await fixture(t),h=heat(),input=Promise.resolve(h),context={key:'study@one',bounds:bounds(h),heat:input};
  f.display.update(settings(),context);await tick();
  const a=f.request(15,100,100),b=f.request(15,100,100);await tick();assert.equal(f.calls.length,1);
  f.calls[0].worker.finish(f.calls[0]);for(const request of [a,b])assert.equal((await request.result).error,undefined);
  const again=f.request(15,100,100);assert.equal((await again.result).error,undefined);assert.equal(f.calls.length,1);
  f.display.update(settings({heatmapOpacity:.3}),context);assert.equal(f.map.getLayer('strava-processed').paint['raster-opacity'],.3);
  assert.equal(f.calls.length,1);f.display.update(settings({heatmapColor:'purple'}),context);
  assert.strictEqual(f.display.heatmapFor('study@one','all'),input);
  const purple=f.request(15,100,100);await tick();assert.equal(f.calls.length,2);assert.equal(f.calls[1].message.color,'purple');
  f.calls[1].worker.finish(f.calls[1]);assert.equal((await purple.result).error,undefined);
  f.map.resetStyle();f.display.update(settings({heatmapColor:'purple'}),context);
  assert.match(f.map.getSource('strava-processed').tiles[0],/purple\.png$/);assert.equal(f.calls.length,2);
});

test('case and activity changes reject obsolete tile work and never install a late old-study input',async t=>{
  const f=await fixture(t),h=heat(),second=deferred();
  f.display.update(settings(),{key:'one',bounds:bounds(h),heat:h});await tick();
  const old=f.request(15,100,100),oldCall=f.calls[0];
  f.display.update(settings(),{key:'two',bounds:bounds(h),heat:second.promise});
  assert.equal((await old.result).error?.name,'AbortError');assert.equal(oldCall.worker.terminated,true);
  assert.equal(f.map.getSource('strava-processed'),undefined);oldCall.worker.finish(oldCall);await tick();
  assert.equal(f.map.getSource('strava-processed'),undefined);
  second.resolve(h);await tick();const previousURL=f.map.getSource('strava-processed').tiles[0];
  const third=deferred();f.display.update(settings({heatmapActivity:'ride'}),{key:'two',bounds:bounds(h),heat:third.promise});
  assert.equal(f.map.getSource('strava-processed'),undefined);assert.equal(f.display.heatmapFor('two','all'),null);
  third.resolve(h);await tick();assert.notEqual(f.map.getSource('strava-processed').tiles[0],previousURL);
});

test('turning processed view off cancels pixel work instead of dispatching already queued invisible tiles',async t=>{
  const f=await fixture(t),h=heat(),context={key:'one',bounds:bounds(h),heat:h};
  f.display.update(settings(),context);await tick();
  const a=f.request(15,100,100),b=f.request(15,101,100);await tick();assert.equal(f.calls.length,1);
  f.display.update(settings({heatmapView:'original'}),context);assert.equal(f.map.getSource('strava-processed'),undefined);
  const settled=await Promise.race([Promise.all([a.result,b.result]),new Promise(resolve=>setTimeout(()=>resolve(null),100))]);
  assert.ok(settled,'hidden requests settle without waiting for pixel processing');
  assert.ok(settled.every(result=>result.error?.name==='AbortError'));assert.equal(f.calls.length,1,'a queued invisible tile never reaches a worker');
});

test('aborting one duplicate tile interest is prompt and does not cancel the other viewer request',async t=>{
  const f=await fixture(t),h=heat();f.display.update(settings(),{key:'one',bounds:bounds(h),heat:h});await tick();
  const a=f.request(15,100,100),b=f.request(15,100,100);await tick();assert.equal(f.calls.length,1);
  a.controller.abort();
  const cancelled=await Promise.race([a.result,new Promise(resolve=>setTimeout(()=>resolve(null),100))]);
  assert.equal(cancelled?.error?.name,'AbortError','cancelled interest settles before its shared worker completes');
  assert.equal(f.calls[0].worker.terminated,false);
  f.calls[0].worker.finish(f.calls[0]);assert.equal((await b.result).error,undefined);
});

test('a late terminated-worker error cannot remove the current case worker from lifecycle tracking',async t=>{
  const f=await fixture(t),h=heat();f.display.update(settings(),{key:'one',bounds:bounds(h),heat:h});await tick();
  const old=f.request(15,100,100),oldWorker=f.calls[0].worker;
  f.display.update(settings(),{key:'two',bounds:bounds(h),heat:h});await tick();assert.equal((await old.result).error?.name,'AbortError');
  const current=f.request(15,100,100);await tick();const currentWorker=f.calls.at(-1).worker;
  assert.notStrictEqual(currentWorker,oldWorker);oldWorker.onerror?.({message:'late error from terminated worker'});
  f.display.dispose();assert.equal(currentWorker.terminated,true,'dispose retains ownership of the live worker');
  assert.equal((await current.result).error?.name,'AbortError');
});

test('aborting during final bitmap creation closes the obsolete composite rather than returning it',async t=>{
  const f=await fixture(t),h=heat(),final=deferred(),creating=deferred(),original=global.createImageBitmap;
  global.createImageBitmap=source=>source instanceof f.Canvas?(creating.resolve(),final.promise):original(source);
  f.display.update(settings(),{key:'one',bounds:bounds(h),heat:h});await tick();
  const request=f.request(15,100,100);f.calls[0].worker.finish(f.calls[0]);await creating.promise;
  request.controller.abort();const bitmap={closed:false,close(){this.closed=true;}};final.resolve(bitmap);
  const result=await request.result;assert.equal(result.error?.name,'AbortError');assert.equal(bitmap.closed,true);
});

test('display-owned heat downloads are aborted on activity and case changes, off and disposal',async t=>{
  const loads=[],loadHeatmap=(bounds,options)=>{
    const load={...deferred(),bounds,options};loads.push(load);
    options.signal.addEventListener('abort',()=>load.reject(options.signal.reason),{once:true});return load.promise;
  };
  const f=await fixture(t,{loadHeatmap}),h=heat(),context={key:'one',bounds:bounds(h)};
  f.display.update(settings(),context);await tick();assert.equal(loads.length,1);
  f.display.update(settings({heatmapActivity:'ride'}),context);await tick();
  assert.equal(loads[0].options.signal.aborted,true);assert.equal(loads.length,2);
  f.display.update(settings({heatmapActivity:'ride'}),{...context,key:'two'});await tick();
  assert.equal(loads[1].options.signal.aborted,true);assert.equal(loads.length,3);
  f.display.update(settings({heatmap:false,heatmapActivity:'ride'}),{...context,key:'two'});await tick();
  assert.equal(loads[2].options.signal.aborted,true);assert.equal(f.map.getSource('strava-processed'),undefined);
  f.display.update(settings(),context);await tick();assert.equal(loads.length,4);
  f.display.dispose();assert.equal(loads[3].options.signal.aborted,true);
});

test('processed heat and routing loans are isolated by selected owner and source revision',async t=>{
  const loads=[],loadHeatmap=(bounds,options)=>{
    const load={...deferred(),bounds,options};loads.push(load);
    options.signal.addEventListener('abort',()=>load.reject(options.signal.reason),{once:true});return load.promise;
  };
  const f=await fixture(t,{loadHeatmap}),h=heat(),context={key:'one',bounds:bounds(h)},revision='a'.repeat(24);
  f.display.update(settings({heatmapSource:'mine',heatmapRevision:revision}),context);await tick();
  assert.equal(loads[0].options.source,'mine');assert.equal(loads[0].options.revision,revision);
  assert.equal(f.display.heatmapFor('one','all'),null,'global routing cannot borrow personal input');
  assert.equal(f.display.heatmapFor('one','all','mine','b'.repeat(24)),null);
  f.display.update(settings({heatmapSource:'friend',heatmapRevision:revision}),context);await tick();
  assert.equal(loads[0].options.signal.aborted,true);assert.equal(loads[1].options.source,'friend');
  loads[1].resolve(h);await tick();
  assert.equal(f.display.heatmapFor('one','all','mine',revision),null);
  assert.strictEqual(f.display.heatmapFor('one','all','friend',revision),loads[1].promise);
  const pending=f.request(15,100,100);
  f.display.update(settings({heatmapSource:'friend',heatmapRevision:'b'.repeat(24)}),context);await tick();
  assert.equal((await pending.result).error?.name,'AbortError');
  assert.equal(f.display.heatmapFor('one','all','friend',revision),null);
  assert.equal(loads[2].options.revision,'b'.repeat(24));
});

test('a heat input borrowed by routing survives a display-only switch off and resolves for its route consumer',async t=>{
  const input=deferred(),loads=[],loadHeatmap=(bounds,options)=>{loads.push(options);return input.promise;};
  const f=await fixture(t,{loadHeatmap}),h=heat(),context={key:'one',bounds:bounds(h)};
  f.display.update(settings(),context);await tick();const routing=f.display.heatmapFor('one','all');
  assert.ok(routing);assert.equal(loads.length,1);
  f.display.update(settings({heatmapView:'original'}),context);await tick();assert.equal(loads[0].signal.aborted,false);
  input.resolve(h);assert.strictEqual(await routing,h);await tick();assert.equal(f.map.getSource('strava-processed'),undefined);
});

test('native tile admission is bounded and drops stale queued requests rather than growing work without limit',async t=>{
  const f=await fixture(t,{maxPending:2}),h=heat(5,1),requests=[];
  f.display.update(settings(),{key:'one',bounds:bounds(h),heat:h});await tick();
  for(let x=100;x<105;x++)requests.push(f.request(15,x,100));
  const settled=[];for(const request of requests)request.result.then(result=>settled.push(result));await tick();
  assert.ok(settled.filter(result=>result.error?.name==='AbortError').length>=2,'one active worker plus two queue positions cannot retain five unique requests');
  const completed=new Set();
  for(let i=0;i<12&&settled.length<requests.length;i++){
    for(const call of f.calls)if(!completed.has(call)&&!call.worker.terminated){completed.add(call);call.worker.finish(call);}
    await tick();
  }
  assert.equal(settled.length,requests.length);assert.ok(f.calls.length<=3,'evicted requests never allocate worker windows');
  assert.ok(settled.every(result=>result.value||result.error?.name==='AbortError'));
});

test('lower zoom tiles compose native analyses with limited concurrent workers',async t=>{
  const f=await fixture(t,{workers:2}),h=heat();f.display.update(settings(),{key:'one',bounds:bounds(h),heat:h});await tick();
  const request=f.request(13,25,25);let result;request.result.then(value=>{result=value;});
  const completed=new Set();
  for(let i=0;i<30&&!result;i++) {
    for(const call of f.calls)if(!completed.has(call)){completed.add(call);call.worker.finish(call);}
    await tick();
  }
  assert.ok(result);assert.equal(result.error,undefined);assert.equal(f.workers.length,2);assert.equal(f.calls.length,16);
  assert.equal(new Set(f.calls.map(call=>`${call.message.x}/${call.message.y}`)).size,16);
  assert.ok(f.calls.every(call=>call.message.size===128),'workers preserve strongest signal at the requested overview resolution');
  const draws=f.canvases[0].drawn.map(([,left,top,width,height])=>[left,top,width,height]);
  assert.ok(draws.every(([, ,width,height])=>width===128&&height===128));
  assert.ok(draws.some(([left,top])=>left===384&&top===384));assert.ok(f.bitmaps.slice(0,-1).every(bitmap=>bitmap.closed));
});

test('processed cache keeps native and pooled overview outputs separate',async t=>{
  const f=await fixture(t),h=heat(1,1);f.display.update(settings(),{key:'one',bounds:bounds(h),heat:h});await tick();
  const native=f.request(15,100,100);f.calls[0].worker.finish(f.calls[0]);assert.equal((await native.result).error,undefined);
  const overview=f.request(14,50,50);await tick();
  assert.equal(f.calls.length,2);assert.equal(f.calls[0].message.size,512);assert.equal(f.calls[1].message.size,256);
  f.calls[1].worker.finish(f.calls[1]);assert.equal((await overview.result).error,undefined);
  assert.equal((await f.request(14,50,50).result).error,undefined);assert.equal(f.calls.length,2);
});

test('changing palette while a replacement style loads defers installation until that style is ready',async t=>{
  const f=await fixture(t),h=heat(),context={key:'one',bounds:bounds(h),heat:h};
  f.display.update(settings(),context);await tick();f.map.resetStyle();f.map.setStyleReady(false);
  assert.doesNotThrow(()=>f.display.update(settings({heatmapColor:'purple'}),context));
  assert.equal(f.map.getSource('strava-processed'),undefined);
  f.map.setStyleReady(true);f.display.update(settings({heatmapColor:'purple'}),context);
  assert.match(f.map.getSource('strava-processed').tiles[0],/purple\.png$/);
  assert.ok(!f.statuses.some(status=>status.includes('unavailable')));
});

test('completed PNG cache evicts by byte size while keeping the recently reused tiles',async t=>{
  const f=await fixture(t),h=heat();f.display.update(settings(),{key:'one',bounds:bounds(h),heat:h});await tick();
  for(let x=100;x<103;x++) {
    const request=f.request(15,x,100),call=f.calls.at(-1);call.worker.finish(call,new ArrayBuffer(12*1024*1024));
    assert.equal((await request.result).error,undefined);
  }
  assert.equal(f.calls.length,3);
  assert.equal((await f.request(15,101,100).result).error,undefined);assert.equal(f.calls.length,3,'the recent PNG remains cached');
  const evicted=f.request(15,100,100);assert.equal(f.calls.length,4,'36 MiB of completed PNGs cannot remain in the 32 MiB cache');
  const call=f.calls.at(-1);call.worker.finish(call);assert.equal((await evicted.result).error,undefined);
});

test('processed composition clips the edge tile to the selected study bounds',async t=>{
  const f=await fixture(t),h=heat(),box=[longitude(100.25),latitude(103.75),longitude(103.75),latitude(100.25)];
  f.display.update(settings(),{key:'one',bounds:box,heat:h});await tick();
  const request=f.request(15,100,100),call=f.calls[0];call.worker.finish(call);assert.equal((await request.result).error,undefined);
  const clears=f.canvases[0].clears,cleared=(x,y)=>clears.some(([left,top,width,height])=>x>=left&&x<left+width&&y>=top&&y<top+height);
  assert.ok(cleared(0,0)&&cleared(127,511)&&cleared(511,127),'the west/north quarter strips are excluded using the actual Mercator study box');
  assert.equal(cleared(129,129),false,'the first valid interior pixels remain visible');
});
