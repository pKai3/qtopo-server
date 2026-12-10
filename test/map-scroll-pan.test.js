const {test}=require('node:test');
const assert=require('node:assert/strict');

// Native input supplies Points. MapLibre checks mag() before consuming a delta.
class Point {
  constructor(x,y){this.x=x;this.y=y;}
  clone(){return new Point(this.x,this.y);}
  add(point){return new Point(this.x+point.x,this.y+point.y);}
  mag(){return Math.hypot(this.x,this.y);}
}

async function fixture(){
  const {attachShiftScrollPan}=await import('../public/map-navigation.mjs');
  const listeners=new Map(),windowListeners=new Map(),timers=[],pans=[];
  let time=0,frame=false,zoom=12,dragEnabled=true,stops=0;
  const scrollZoom={},originalHandlers=[{handlerName:'mapEvent',handler:{}},{handlerName:'mousePan',handler:{}},{handlerName:'scrollZoom',handler:scrollZoom},{handlerName:'keyboard',handler:{}}];
  const manager={
    _handlers:[...originalHandlers],_handlersById:{},_eventsInProgress:{},_previousActiveHandlers:{},
    _add(handlerName,handler){this._handlers.push({handlerName,handler});this._handlersById[handlerName]=handler;},
    _triggerRenderFrame(){frame=true;},
    stop(){stops++;for(const entry of this._handlers)entry.handler.reset?.();this._eventsInProgress={};},
  };
  const map={
    _handlerManager:manager,scrollZoom,
    on:(name,fn)=>listeners.set(name,fn),off:name=>listeners.delete(name),
    getCanvas:()=>({clientWidth:1000,clientHeight:600}),dragPan:{isEnabled:()=>dragEnabled},
    panBy:()=>assert.fail('Shift swipes must not create per-frame camera animations'),
  };
  const window={addEventListener:(name,fn)=>windowListeners.set(name,fn),removeEventListener:name=>windowListeners.delete(name)};
  const detach=attachShiftScrollPan(map,{window,now:()=>time});
  const handler=manager._handlersById.qtopoShiftScrollPan;
  const wheel=(options={},point=new Point(500,300))=>{
    const e={deltaX:0,deltaY:0,deltaMode:0,momentum:false,shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,defaultPrevented:false,...options,preventDefault(){this.defaultPrevented=true;}};
    const result=handler.wheel(e,point);
    if(result?.needsRenderFrame)frame=true;
    if(result?.timeout)timers.push({due:time+result.timeout.delay,token:result.timeout.token});
    if(!handler.isActive())zoom+=e.deltaY/100; // The following zoom handler is no longer blocked.
    return e;
  };
  const flush=()=>{
    if(!frame)return;
    frame=false;const result=handler.renderFrame();
    if(result){assert.ok(result.panDelta.mag()>0);pans.push(result);}
  };
  const advance=ms=>{
    time+=ms;
    for(let i=timers.length-1;i>=0;i--)if(timers[i].due<=time){
      const [{token}]=timers.splice(i,1);
      if(handler.onTimeout(token)?.needsRenderFrame)frame=true;
    }
  };
  return {map,manager,handler,originalHandlers,windowListeners,listeners,pans,detach,wheel,flush,advance,
    pendingFrame:()=>frame,zoom:()=>zoom,stops:()=>stops,disableDrag:()=>dragEnabled=false};
}

test('Shift swipes coalesce both axes on the native render frame and remain one active gesture',async()=>{
  const f=await fixture(),point=new Point(20,30);
  assert.equal(f.wheel({shiftKey:true,deltaX:12.5,deltaY:-7}).defaultPrevented,true);
  const last=f.wheel({shiftKey:true,deltaX:3.5,deltaY:2},point);
  assert.equal(f.pendingFrame(),true);assert.equal(f.pans.length,0);assert.equal(f.zoom(),12);
  f.flush();
  assert.deepEqual(f.pans[0],{panDelta:new Point(-16,5),around:new Point(4,35),originalEvent:last,noInertia:true});
  assert.deepEqual(point,new Point(20,30),'the native pointer anchor is not mutated');
  assert.equal(f.handler.isActive(),true,'rendering a delta must not end the swipe');
  f.wheel({shiftKey:true,deltaX:-4,deltaY:9});f.flush();
  assert.deepEqual(f.pans[1].panDelta,new Point(4,-9));assert.equal(f.stops(),0);
  assert.equal(f.pendingFrame(),false,'no competing animation loop or synthetic inertia');
});

test('OS momentum keeps panning after Shift release and ends once the stream stops',async()=>{
  const f=await fixture();f.wheel({shiftKey:true,deltaX:24,deltaY:18});f.flush();
  for(const [deltaX,deltaY]of [[12,9],[6,4.5],[3,2.25],[1,0.75]]){
    f.advance(16);assert.equal(f.wheel({deltaX,deltaY,momentum:true}).defaultPrevented,true);f.flush();
  }
  assert.equal(f.zoom(),12);assert.equal(f.handler.isActive(),true);
  assert.deepEqual(f.pans.map(p=>[p.panDelta.x,p.panDelta.y]),[[-24,-18],[-12,-9],[-6,-4.5],[-3,-2.25],[-1,-0.75]]);
  assert.ok(f.pans.every(p=>p.noInertia),'MapLibre must not add mouse-drag inertia');
  f.advance(201);assert.equal(f.handler.isActive(),false);assert.equal(f.pendingFrame(),true);
  f.flush();assert.equal(f.pans.length,5,'the ending frame does not move the map');
  assert.equal(f.wheel({deltaY:20}).defaultPrevented,false);assert.equal(f.zoom(),12.2);
});

test('fresh unmodified input immediately returns to zoom and discards pending pan momentum',async()=>{
  const f=await fixture();f.wheel({shiftKey:true,deltaX:20,deltaY:15});f.flush();
  f.advance(16);f.wheel({momentum:true,deltaX:10,deltaY:7});f.flush();
  f.advance(8);f.wheel({momentum:true,deltaX:5,deltaY:3});
  f.advance(1);assert.equal(f.wheel({momentum:false,deltaY:1}).defaultPrevented,false);
  f.flush();assert.equal(f.pans.length,2);assert.equal(f.zoom(),12.01);
  assert.equal(f.wheel({momentum:true,deltaY:2}).defaultPrevented,false,'zoom keeps its own momentum');
});

test('stale idle timeouts cannot end a continuing swipe or a newer gesture',async()=>{
  const f=await fixture();f.wheel({shiftKey:true,deltaX:5});f.flush();
  f.advance(150);f.wheel({shiftKey:true,deltaX:3});f.flush();
  f.advance(50);assert.equal(f.handler.isActive(),true);assert.equal(f.pendingFrame(),false);
  f.wheel({deltaY:1});f.advance(10);f.wheel({shiftKey:true,deltaX:7});f.flush();
  f.advance(140);assert.equal(f.handler.isActive(),true);
  f.advance(60);assert.equal(f.handler.isActive(),false);assert.equal(f.pendingFrame(),true);
});

test('Shift pressed during existing zoom momentum does not change it into a pan',async()=>{
  const f=await fixture();f.wheel({deltaY:10});
  assert.equal(f.wheel({shiftKey:true,momentum:true,deltaY:5}).defaultPrevented,false);
  f.flush();assert.equal(f.pans.length,0);
});

test('older browsers without momentum information use the bounded idle fallback',async()=>{
  const f=await fixture();f.wheel({momentum:undefined,shiftKey:true,deltaX:10,deltaY:10});f.flush();
  f.advance(16);assert.equal(f.wheel({momentum:undefined,deltaX:5,deltaY:5}).defaultPrevented,true);f.flush();
  f.advance(201);assert.equal(f.wheel({momentum:undefined,deltaY:10}).defaultPrevented,false);
  assert.deepEqual(f.pans.map(p=>[p.panDelta.x,p.panDelta.y]),[[-10,-10],[-5,-5]]);
});

test('ordinary scrolling and pinch or other modifier gestures are not captured',async()=>{
  for(const options of [{},{ctrlKey:true},{metaKey:true},{altKey:true}]){
    const f=await fixture();
    if(Object.keys(options).length)f.wheel({shiftKey:true,deltaX:10,deltaY:10});
    const event=f.wheel({shiftKey:!!Object.keys(options).length,deltaY:20,...options});
    assert.equal(event.defaultPrevented,false);f.flush();assert.equal(f.pans.length,0);assert.equal(f.zoom(),12.2);
  }
});

test('pointer, keyboard and native manager resets discard pending motion and release the gesture',async()=>{
  for(const action of ['pointerdown','keydown','native-reset']){
    const f=await fixture();f.wheel({shiftKey:true,deltaX:10,deltaY:10});
    if(action==='pointerdown')f.windowListeners.get(action)();
    else if(action==='keydown')f.handler.keydown({key:'ArrowLeft'});
    else f.handler.reset(); // MapLibre uses reset on blur, stop and a conflicting mouse/touch gesture.
    f.flush();assert.equal(f.pans.length,0);assert.equal(f.handler.isActive(),false);
    assert.equal(f.wheel({deltaY:10}).defaultPrevented,false);
  }
});

test('modifier key presses do not change which gesture owns a pan coast',async()=>{
  const f=await fixture();f.wheel({shiftKey:true,deltaX:10});f.flush();
  for(const key of ['Shift','Control','Alt','Meta'])f.handler.keydown({key});
  assert.equal(f.handler.isActive(),true);
  assert.equal(f.wheel({shiftKey:true,momentum:true,deltaX:5}).defaultPrevented,true);f.flush();
  assert.equal(f.zoom(),12);assert.equal(f.pans.length,2);
});

test('form controls, consumed wheels and disabled map dragging cannot initiate a pan',async()=>{
  for(const options of [{target:{isContentEditable:true}},{target:{closest:()=>({})}},{defaultPrevented:true}]){
    const f=await fixture();f.wheel({shiftKey:true,deltaX:10,deltaY:10,...options});f.flush();
    assert.equal(f.pans.length,0);assert.equal(f.handler.isActive(),false);
  }
  const f=await fixture();f.wheel({shiftKey:true,deltaX:2});f.disableDrag();f.wheel({shiftKey:true,deltaX:10});f.flush();
  assert.equal(f.pans.length,0);assert.equal(f.handler.isActive(),false);
});

test('line and page scroll units retain both screen axes',async()=>{
  const f=await fixture();f.wheel({shiftKey:true,deltaMode:1,deltaX:2,deltaY:-3});f.flush();
  assert.deepEqual(f.pans[0].panDelta,new Point(-32,48));
  f.wheel({shiftKey:true,deltaMode:2,deltaX:-1,deltaY:1});f.flush();
  assert.deepEqual(f.pans[1].panDelta,new Point(1000,-600));assert.equal(f.zoom(),12);
});

test('registration respects existing handlers and disposal removes only its own registration',async()=>{
  const f=await fixture();
  assert.deepEqual(f.manager._handlers.map(h=>h.handlerName),['mapEvent','mousePan','qtopoShiftScrollPan','scrollZoom','keyboard']);
  f.wheel({shiftKey:true,deltaX:10});f.manager._eventsInProgress.drag={handlerName:'qtopoShiftScrollPan'};
  f.manager._previousActiveHandlers.qtopoShiftScrollPan=f.handler;
  f.listeners.get('remove')();f.flush();f.detach();
  assert.deepEqual(f.manager._handlers,f.originalHandlers);assert.deepEqual(f.manager._handlersById,{});
  assert.deepEqual(f.manager._previousActiveHandlers,{});assert.equal(f.pans.length,0);
  assert.equal(f.stops(),1);assert.equal(f.listeners.size,0);assert.equal(f.windowListeners.size,0);
});

test('a changed MapLibre handler contract is detected before accepting wheel input',async()=>{
  const {attachShiftScrollPan}=await import('../public/map-navigation.mjs');
  assert.throws(()=>attachShiftScrollPan({}),/pinned MapLibre/);
});
