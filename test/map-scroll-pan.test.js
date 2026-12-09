const {test}=require('node:test');
const assert=require('node:assert/strict');

async function fixture(){
  const {attachShiftScrollPan}=await import('../public/map-navigation.mjs');
  const listeners=new Map(),windowListeners=new Map(),frames=new Map(),pans=[];
  let time=0,nextFrame=0,zoom=12,stops=0,dragEnabled=true;
  const map={
    on:(name,fn)=>listeners.set(name,fn),off:name=>listeners.delete(name),
    getCanvas:()=>({clientWidth:1000,clientHeight:600}),
    dragPan:{isEnabled:()=>dragEnabled},stop:()=>stops++,
    panBy:(offset,options,event)=>pans.push({offset,options,event}),
  };
  const window={addEventListener:(name,fn)=>windowListeners.set(name,fn),removeEventListener:name=>windowListeners.delete(name)};
  const detach=attachShiftScrollPan(map,{window,now:()=>time,requestFrame:fn=>{frames.set(++nextFrame,fn);return nextFrame;},cancelFrame:id=>frames.delete(id)});
  const wheel=(options={})=>{
    const originalEvent={deltaX:0,deltaY:0,deltaMode:0,momentum:false,shiftKey:false,ctrlKey:false,altKey:false,metaKey:false,defaultPrevented:false,...options,preventDefault(){this.defaultPrevented=true;}};
    const event={originalEvent,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}};
    listeners.get('wheel')?.(event);
    // MapLibre's normal wheel handler only runs if its map event is not cancelled.
    if(!event.defaultPrevented)zoom+=originalEvent.deltaY/100;
    return event;
  };
  return {map,windowListeners,listeners,frames,pans,detach,wheel,
    flush:()=>{const pending=[...frames.values()];frames.clear();pending.forEach(fn=>fn());},
    advance:ms=>time+=ms,zoom:()=>zoom,stops:()=>stops,disableDrag:()=>dragEnabled=false};
}

test('Shift swipes retain both axes and curved motion, coalesced once per frame at fixed zoom',async()=>{
  const f=await fixture();
  const first=f.wheel({shiftKey:true,deltaX:12.5,deltaY:-7});
  const last=f.wheel({shiftKey:true,deltaX:3.5,deltaY:2});
  assert.equal(first.defaultPrevented,true);assert.equal(first.originalEvent.defaultPrevented,true);
  assert.equal(f.frames.size,1);assert.equal(f.pans.length,0);assert.equal(f.zoom(),12);
  f.flush();
  assert.deepEqual(f.pans[0],{offset:[16,-5],options:{duration:0},event:{originalEvent:last.originalEvent}});
  f.wheel({shiftKey:true,deltaX:-4,deltaY:9});f.flush();
  assert.deepEqual(f.pans[1].offset,[-4,9]);assert.equal(f.stops(),1);
  assert.equal(f.frames.size,0,'no extra animation runs after the native events stop');
});

test('native momentum keeps panning after Shift release, then an idle new swipe zooms normally',async()=>{
  const f=await fixture();
  f.wheel({shiftKey:true,deltaX:24,deltaY:18});f.flush();
  for(const [deltaX,deltaY] of [[12,9],[6,4.5],[3,2.25],[1,0.75]]){
    f.advance(16);assert.equal(f.wheel({deltaX,deltaY,momentum:true}).defaultPrevented,true);f.flush();
  }
  assert.equal(f.zoom(),12);
  assert.deepEqual(f.pans.map(p=>p.offset),[[24,18],[12,9],[6,4.5],[3,2.25],[1,0.75]]);
  f.advance(201);assert.equal(f.wheel({deltaY:20}).defaultPrevented,false);
  assert.equal(f.zoom(),12.2);assert.equal(f.frames.size,0);
  f.advance(16);f.wheel({shiftKey:true,deltaX:5,deltaY:5});f.flush();
  assert.deepEqual(f.pans.at(-1).offset,[5,5]);assert.equal(f.stops(),2);
});

test('a fresh unmodified swipe immediately zooms during pan momentum, even in the same frame',async()=>{
  const f=await fixture();
  f.wheel({shiftKey:true,deltaX:20,deltaY:15});f.flush();
  f.advance(16);f.wheel({momentum:true,deltaX:10,deltaY:7});f.flush();
  f.advance(8);f.wheel({momentum:true,deltaX:5,deltaY:3});
  f.advance(1);assert.equal(f.wheel({momentum:false,deltaY:1}).defaultPrevented,false);
  f.flush();assert.equal(f.pans.length,2,'pending old momentum cannot move the new zoom gesture');
  assert.equal(f.zoom(),12.01);
  assert.equal(f.wheel({momentum:true,deltaY:2}).defaultPrevented,false,'the new zoom keeps ownership of its own momentum');
});

test('pressing Shift during zoom momentum does not turn an existing zoom fling into a pan',async()=>{
  const f=await fixture();f.wheel({deltaY:10});
  assert.equal(f.wheel({shiftKey:true,momentum:true,deltaY:5}).defaultPrevented,false);
  f.flush();assert.equal(f.pans.length,0);
});

test('older browsers without momentum information use a bounded idle fallback',async()=>{
  const f=await fixture();f.wheel({momentum:undefined,shiftKey:true,deltaX:10,deltaY:10});f.flush();
  f.advance(16);assert.equal(f.wheel({momentum:undefined,deltaX:5,deltaY:5}).defaultPrevented,true);f.flush();
  assert.deepEqual(f.pans.map(p=>p.offset),[[10,10],[5,5]]);
  f.advance(201);assert.equal(f.wheel({momentum:undefined,deltaY:10}).defaultPrevented,false);
});

test('ordinary scrolling, pinch zoom and other modifier gestures are not captured',async()=>{
  for(const options of [{},{ctrlKey:true},{metaKey:true},{altKey:true}]){
    const f=await fixture();
    if(Object.keys(options).length)f.wheel({shiftKey:true,deltaX:10,deltaY:10});
    const event=f.wheel({shiftKey:!!Object.keys(options).length,deltaY:20,...options});
    assert.equal(event.defaultPrevented,false);assert.equal(event.originalEvent.defaultPrevented,false);
    f.flush();assert.equal(f.pans.length,0);assert.equal(f.zoom(),12.2);
  }
});

test('new pointer input, window blur and map removal cancel pending pan and momentum',async()=>{
  for(const action of ['pointerdown','blur','remove']){
    const f=await fixture();f.wheel({shiftKey:true,deltaX:10,deltaY:10});
    if(action==='remove')f.listeners.get('remove')();else f.windowListeners.get(action)();
    f.flush();assert.equal(f.pans.length,0);assert.equal(f.frames.size,0);
    f.advance(16);assert.equal(f.wheel({deltaY:10}).defaultPrevented,false);
    if(action==='remove'){assert.equal(f.listeners.size,0);assert.equal(f.windowListeners.size,0);}
    else {f.detach();assert.equal(f.listeners.size,0);assert.equal(f.windowListeners.size,0);}
  }
});

test('route marker dragging, form fields and cancelled wheel events do not initiate a pan',async()=>{
  for(const options of [{target:{isContentEditable:true}},{target:{closest:()=>({})}},{defaultPrevented:true}]){
    const f=await fixture(),event=f.wheel({shiftKey:true,deltaX:10,deltaY:10,...options});
    f.flush();assert.equal(event.defaultPrevented,false);assert.equal(f.pans.length,0);
  }
  const f=await fixture();f.disableDrag();f.wheel({shiftKey:true,deltaX:10,deltaY:10});f.flush();
  assert.equal(f.pans.length,0);
});

test('non-pixel wheel units convert to screen distances without losing an axis',async()=>{
  const f=await fixture();
  f.wheel({shiftKey:true,deltaMode:1,deltaX:2,deltaY:-3});f.flush();
  assert.deepEqual(f.pans[0].offset,[32,-48]);
  f.wheel({shiftKey:true,deltaMode:2,deltaX:-1,deltaY:1});f.flush();
  assert.deepEqual(f.pans[1].offset,[-1000,600]);assert.equal(f.zoom(),12);
});
