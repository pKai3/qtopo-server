const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');

async function setup(){
  const {attachRoutingHelp}=await import('../tools/route-review/display-settings.mjs');
  const button=new EventTarget(),dialog=new EventTarget();
  let opens=0,blocked=false;
  dialog.open=false;
  dialog.showModal=()=>{opens++;dialog.open=true;};
  const guide=attachRoutingHelp({dialog,button,hasOtherDialog:()=>blocked});
  return {guide,button,dialog,openCount:()=>opens,block:value=>{blocked=value;},close:()=>{dialog.open=false;}};
}
test('the routing guide shows once per page load and can always be reopened manually',async()=>{
  const a=await setup();
  assert.equal(a.guide.enter('map'),false);
  assert.equal(a.guide.enter('routing'),true);
  a.close();
  assert.equal(a.guide.enter('map'),false);
  assert.equal(a.guide.enter('routing'),false);
  a.button.dispatchEvent(new Event('click'));
  assert.equal(a.openCount(),2);
  assert.equal((await setup()).guide.enter('routing'),true,'a fresh page starts a new session');
});
test('a second modal is not stacked and Escape stays native without reaching the route editor',async()=>{
  const a=await setup();a.block(true);
  assert.equal(a.guide.enter('routing'),false);
  a.block(false);assert.equal(a.guide.enter('routing'),true);
  const event=new Event('keydown',{cancelable:true});
  let stopped=false;
  Object.assign(event,{key:'Escape',stopPropagation(){stopped=true;}});
  a.dialog.dispatchEvent(event);
  assert.equal(stopped,true);assert.equal(event.defaultPrevented,false);
});
test('both initial routing loads and in-place Map switches activate the help',async()=>{
  const html=await fs.readFile(require.resolve('../tools/route-review/index.html'),'utf8');
  assert.match(html,/id="routing-help-open" class="routing-layer-guide-info" data-routing-only/);
  assert.match(html,/<dialog id="routing-help" aria-labelledby="routing-help-title"/);
  assert.match(html,/aria-label="Controls" title="Controls"><svg/);
  for(const text of [/Double-click/,/Right-click a route waypoint/,/What the routing tools do/,/Terrain area &amp; source/])assert.match(html.slice(html.indexOf('<dialog id="routing-help"')),text);
  const app=await fs.readFile(require.resolve('../tools/route-review/review.mjs'),'utf8');
  assert.match(app,/routingHelp.enter\(mode\)/);
  assert.match(app,/routingHelp.enter\(state.applicationMode\)/);
});
