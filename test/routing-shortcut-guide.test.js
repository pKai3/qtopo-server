const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');

function page(jar,secure=false) {
  return {get cookie(){return jar.value;},set cookie(value){jar.writes.push(value);jar.value=value.includes('Max-Age=0')?'':value.split(';')[0];},
    secure,querySelectorAll(){return this.modals||[];}};
}
async function setup(jar={value:'',writes:[]},secure=false){
  const {attachSiteTour}=await import('../public/site-tour.mjs');
  const button=new EventTarget(),dialog=new EventTarget(),doc=page(jar,secure);
  let opens=0;
  const headings=[{focus(){this.focused=true;}},{focus(){this.focused=true;}},{focus(){this.focused=true;}}];
  const panels=headings.map(heading=>({querySelector:()=>heading}));
  const controls=Object.fromEntries(['skip','next','back','hide','progress'].map(name=>[name,new EventTarget()]));
  dialog.open=false;
  dialog.showModal=()=>{opens++;dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  dialog.querySelectorAll=()=>panels;
  dialog.querySelector=key=>controls[key.slice(11,-1)];
  const tour=attachSiteTour({dialog,button,doc,secure});
  const click=name=>controls[name].dispatchEvent(new Event('click'));
  return {tour,button,dialog,doc,click,controls,panels,headings,openCount:()=>opens,jar};
}
test('skip is immediate, auto-show happens once per document, and manual replay starts from step one',async()=>{
  const a=await setup();
  assert.equal(a.tour.enter(),true);
  assert.equal(a.controls.progress.textContent,'Step 1 of 3');
  assert.deepEqual(a.panels.map(p=>p.hidden),[false,true,true]);
  a.click('next');assert.equal(a.headings[1].focused,true);
  assert.equal(a.controls.progress.textContent,'Step 2 of 3');
  a.click('skip');assert.equal(a.dialog.open,false);
  assert.equal(a.tour.enter(),false);
  a.button.dispatchEvent(new Event('click'));
  assert.equal(a.openCount(),2);
  assert.equal(a.controls.progress.textContent,'Step 1 of 3');
  assert.equal((await setup(a.jar)).tour.enter(),true,'skip alone does not suppress the next full load');
});
test('Don’t show next time survives a fresh document without disabling replay',async()=>{
  const a=await setup(undefined,true);a.tour.enter();
  a.controls.hide.checked=true;
  a.click('skip');
  assert.match(a.jar.writes[0],/^qtopo_controls_tour_v1=hidden; Path=\/; Max-Age=31536000; SameSite=Lax; Secure$/);
  const b=await setup(a.jar,true);
  assert.equal(b.tour.enter(),false);
  assert.equal(b.tour.open(),true);
  assert.equal(b.controls.hide.checked,true);
  b.controls.hide.checked=false;
  b.click('next');b.click('back');assert.equal(b.controls.progress.textContent,'Step 1 of 3');
  b.click('next');b.click('next');assert.equal(b.controls.next.textContent,'Done');
  b.click('next');assert.equal(b.dialog.open,false);
  assert.equal((await setup(a.jar)).tour.enter(),true,'unchecking opts back in');
});
test('the tour does not stack over another dialog and Escape closes it without reaching the map',async()=>{
  const a=await setup();a.doc.modals=[{}];
  assert.equal(a.tour.enter(),false);
  assert.equal(a.tour.open(),false);
  a.doc.modals=[];assert.equal(a.tour.enter(),true);
  const event=new Event('keydown',{cancelable:true});
  let stopped=false;
  Object.assign(event,{key:'Escape',stopPropagation(){stopped=true;}});
  a.dialog.dispatchEvent(event);
  assert.equal(stopped,true);assert.equal(event.defaultPrevented,true);
  assert.equal(a.dialog.open,false);
  assert.equal(a.jar.value,'');
  assert.equal(a.tour.enter(),false,'Escape does not reopen the tour in this document');
  assert.equal(a.tour.open(),true);
  a.controls.hide.checked=true;
  const cancel=new Event('cancel',{cancelable:true});
  a.dialog.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented,true);
  assert.equal(a.dialog.open,false);
  assert.ok(a.jar.value.includes('hidden'));
});
test('the Map/Routing tour reuses existing controls and the lower-left attribution popup can replay it',async()=>{
  const html=await fs.readFile(require.resolve('../tools/route-review/index.html'),'utf8');
  assert.match(html,/class="site-tour" aria-labelledby="routing-help-title"/);
  const tour=html.slice(html.indexOf('<dialog id="routing-help"'),html.indexOf('<dialog id="routing-layer-guide"'));
  for(const text of [/Explore the map/,/Double-click/,/Right-click a route waypoint/,/What the routing tools do/,/Terrain area &amp; source/,/Don’t show next time/])assert.match(tour,text);
  const standalone=await fs.readFile(require.resolve('../public/index.html'),'utf8');
  assert.match(standalone,/id="routing-help" class="site-tour"/);
  const app=await fs.readFile(require.resolve('../tools/route-review/review.mjs'),'utf8');
  assert.match(app,/collapsedAttributionControl\(maplibregl.AttributionControl,\{onTour:routingHelp.open\}\),'bottom-left'/);
  assert.match(app,/await mapReady;\s*routingHelp.enter\(\);/);
  const attribution=await fs.readFile(require.resolve('../public/map-attribution.mjs'),'utf8');
  assert.match(attribution,/Replay controls tour/);
  assert.match(attribution,/panel.append\(button,credits\)/);
});

test('the actual attribution control keeps changing credits and independently replays the tour',async()=>{
  const {collapsedAttributionControl}=await import('../public/map-attribution.mjs');
  const classes=new Set(),events={};
  const node=()=>({children:[],attributes:{},append(...nodes){this.children.push(...nodes);},
    setAttribute(name,v){this.attributes[name]=v;},addEventListener(name,fn){events[name]=fn;}});
  const summary=node(),credits=node(),outer=node();
  Object.assign(outer,{classList:{add:(...names)=>names.forEach(n=>classes.add(n)),remove:name=>classes.delete(name)},
    querySelector:key=>key==='summary'?summary:credits,removeAttribute(){},ownerDocument:{createElement:node}});
  class NativeAttribution { onAdd(){return outer;} }
  let replays=0;
  const control=collapsedAttributionControl(NativeAttribution,{onTour:()=>replays++});
  assert.equal(control.onAdd({}),outer);assert.ok(classes.has('qtopo-attribution-with-tour'));
  const [[button,movingCredits]]=outer.children.map(panel=>panel.children);
  assert.equal(movingCredits,credits);assert.equal(button.textContent,'Replay controls tour');
  credits.children=['Updated map attribution'];events.click();
  assert.equal(replays,1);assert.deepEqual(movingCredits.children,['Updated map attribution']);
});
