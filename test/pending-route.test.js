const {test}=require('node:test');
const assert=require('node:assert/strict');

const target=()=>{const events=new Map();return {events,addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)};};
async function fixture(blocked=false) {
  const {createPendingRouteAnimation,createBlockedRouteAnimation}=await import('../tools/route-review/pending-route.mjs');
  const document={...target(),hidden:false},motion={...target(),matches:false},events=new Map(),frames=new Map(),paint=[];
  const layers=new Set(blocked?['blocked-route','blocked-route-stripe']:['attempts-pending','attempts-pending-halo']);let next=0,visible=true,layout='visible';
  const map={on:(name,fn)=>events.set(name,fn),off:name=>events.delete(name),getLayer:id=>layers.has(id),getLayoutProperty:()=>layout,
    setPaintProperty:(id,key,value)=>paint.push({id,key,value})};
  const create=blocked?createBlockedRouteAnimation:createPendingRouteAnimation;
  const control=create({map,document,motion,isVisible:()=>visible,requestFrame:fn=>{frames.set(++next,fn);return next;},cancelFrame:id=>frames.delete(id)});
  return {control,map,document,motion,events,frames,paint,layers,setVisible:value=>{visible=value;},setLayout:value=>{layout=value;},
    tick(time){const entry=frames.entries().next().value;assert.ok(entry,'one animation frame is scheduled');frames.delete(entry[0]);entry[1](time);}};
}

test('pending dash phases preserve dash/gap lengths and repeat without changing geometry',async()=>{
  const {pendingDash}=await import('../tools/route-review/pending-route.mjs');
  for(let i=0;i<20;i++) {
    const dash=pendingDash(i*6/20);assert.equal(dash.length,4);assert.ok(dash.every(value=>value>=0));
    assert.ok(Math.abs(dash[0]+dash[2]-3)<1e-9);assert.ok(Math.abs(dash[1]+dash[3]-3)<1e-9);
  }
  assert.deepEqual(pendingDash(0),pendingDash(6));assert.deepEqual(pendingDash(1),pendingDash(7));
});

test('pending connectors use one bounded animation loop and stop when finished or hidden',async()=>{
  const h=await fixture();assert.equal(h.frames.size,0);
  h.control.setPending(true);h.control.sync();h.control.setPending(true);assert.equal(h.frames.size,1);
  h.tick(0);assert.equal(h.paint.length,2);assert.equal(h.frames.size,1);
  assert.deepEqual(h.paint[1].value,h.paint[0].value.map(value=>value/2),'wider white halo dashes align with the purple line');
  h.tick(30);assert.equal(h.paint.length,2,'paint updates are bounded independently of monitor refresh rate');
  h.tick(60);assert.equal(h.paint.length,4);assert.notDeepEqual(h.paint[2].value,h.paint[0].value);
  h.setVisible(false);h.control.sync();assert.equal(h.frames.size,0);
  h.setVisible(true);h.control.sync();assert.equal(h.frames.size,1);
  h.setLayout('none');h.tick(120);assert.equal(h.frames.size,0,'a hidden route cannot keep rendering frames');
  h.setLayout('visible');h.control.sync();h.control.setPending(false);assert.equal(h.frames.size,0);
  h.control.destroy();
});

test('reduced motion stays dashed and static; hidden pages, style changes and map removal cannot accumulate loops',async()=>{
  const h=await fixture();h.motion.matches=true;h.control.setPending(true);
  assert.equal(h.frames.size,0);assert.equal(h.paint.length,2);assert.deepEqual(h.paint[0].value,[3,3,0,0]);
  h.motion.matches=false;h.motion.events.get('change')();assert.equal(h.frames.size,1);
  h.document.hidden=true;h.document.events.get('visibilitychange')();assert.equal(h.frames.size,0);
  h.document.hidden=false;h.document.events.get('visibilitychange')();assert.equal(h.frames.size,1);
  h.layers.clear();h.events.get('style.load')();assert.equal(h.frames.size,0);
  h.layers.add('attempts-pending');h.layers.add('attempts-pending-halo');
  h.events.get('style.load')();h.events.get('style.load')();assert.equal(h.frames.size,1);h.tick(120);
  h.events.get('remove')();assert.equal(h.frames.size,0);assert.equal(h.events.size,0);assert.equal(h.document.events.size,0);assert.equal(h.motion.events.size,0);
  h.control.setPending(true);assert.equal(h.frames.size,0,'a removed map cannot restart');
});

test('the live search prefix animates even when there is no remaining straight connector',async()=>{
  const h=await fixture();h.layers.clear();h.layers.add('attempts-provisional');h.layers.add('attempts-provisional-halo');
  h.control.setPending(true);h.tick(0);h.tick(60);
  assert.equal(h.paint.length,4);assert.equal(h.paint[0].id,'attempts-provisional');assert.notDeepEqual(h.paint[0].value,h.paint[2].value);h.control.destroy();
});

test('blocked routes pulse slowly and move only the white stripe over a continuous red line',async()=>{
  const {blockedRoutePaint}=await import('../tools/route-review/pending-route.mjs');
  assert.equal(blockedRoutePaint(0).width,4.25);
  assert.equal(blockedRoutePaint(1200).width,5.75);
  assert.equal(blockedRoutePaint(2400).width,4.25);
  const h=await fixture(true);
  h.control.setActive(true);h.tick(0);h.tick(50);assert.equal(h.paint.length,2);
  h.tick(1200);assert.equal(h.paint.length,4);
  assert.deepEqual(h.paint.map(({id,key})=>[id,key]),[
    ['blocked-route','line-width'],['blocked-route-stripe','line-dasharray'],
    ['blocked-route','line-width'],['blocked-route-stripe','line-dasharray']]);
  assert.notDeepEqual(h.paint[1].value,h.paint[3].value);
  h.motion.matches=true;h.motion.events.get('change')();
  assert.equal(h.frames.size,0);assert.equal(h.paint.at(-2).value,4.25);
  h.control.destroy();assert.equal(h.events.size,0);
});
