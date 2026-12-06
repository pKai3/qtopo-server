const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

function fixture(saved) {
  const ids=['layers','waypoints','routing'],writes=[],elements=ids.map(id=>({dataset:{sidebarTab:id},attributes:{},tabIndex:-1,events:{},
    setAttribute(name,value){this.attributes[name]=value;},focus(options){this.focused=options;},
    addEventListener(event,handler){this.events[event]=handler;},removeEventListener(event){delete this.events[event];}}));
  const panels=ids.map(id=>({dataset:{sidebarPanel:id},hidden:false,child:{value:`retained ${id}`}})),scroll={scrollTop:0};
  const root={querySelectorAll:selector=>selector==='[data-sidebar-tab]'?elements:panels,querySelector:()=>scroll};
  const storage={getItem:()=>saved,setItem:(key,value)=>{writes.push([key,value]);saved=value;}};
  return {root,storage,elements,panels,scroll,writes};
}

test('sidebar defaults to Waypoints, restores a valid preference and hides whole inactive panels',async()=>{
  const {attachSidebarTabs}=await import('../tools/route-review/sidebar.mjs');
  for(const [stored,expected]of [[undefined,'waypoints'],['routing','routing'],['unknown','waypoints']]) {
    const f=fixture(stored),tabs=attachSidebarTabs(f);
    assert.equal(tabs.active,expected);
    for(const tab of f.elements) {
      const active=tab.dataset.sidebarTab===expected;
      assert.equal(tab.attributes['aria-selected'],String(active));assert.equal(tab.tabIndex,active?0:-1);
      assert.equal(f.panels.find(panel=>panel.dataset.sidebarPanel===tab.dataset.sidebarTab).hidden,!active);
    }
    assert.equal(f.writes.length,0,'restoring a tab does not overwrite browser preferences');
  }
});

test('sidebar switches preserve existing forms and per-tab scroll positions while remembering the selection',async()=>{
  const {attachSidebarTabs}=await import('../tools/route-review/sidebar.mjs');
  const f=fixture(),tabs=attachSidebarTabs(f),children=f.panels.map(panel=>panel.child);
  f.scroll.scrollTop=420;f.elements[0].events.click();
  assert.equal(tabs.active,'layers');assert.equal(f.scroll.scrollTop,0);
  f.scroll.scrollTop=80;tabs.select('routing',{focus:true});
  assert.deepEqual(f.elements[2].focused,{preventScroll:true});assert.equal(f.scroll.scrollTop,0);
  tabs.select('waypoints');assert.equal(f.scroll.scrollTop,420);
  tabs.select('layers');assert.equal(f.scroll.scrollTop,80);
  assert.deepEqual(f.writes.at(-1),['qtopo-route-sidebar-tab-v1','layers']);
  f.panels.forEach((panel,index)=>assert.strictEqual(panel.child,children[index],'form nodes and their handlers are never recreated'));
  assert.equal(tabs.select('missing'),false);assert.equal(tabs.active,'layers');
});

test('tabs support roving arrow, Home and End navigation and tolerate blocked browser storage',async()=>{
  const {attachSidebarTabs}=await import('../tools/route-review/sidebar.mjs');
  const f=fixture();f.storage={getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');}};
  const tabs=attachSidebarTabs(f);let prevented=0;
  const press=(index,key)=>f.elements[index].events.keydown({key,preventDefault(){prevented++;}});
  press(1,'ArrowRight');assert.equal(tabs.active,'routing');assert.deepEqual(f.elements[2].focused,{preventScroll:true});
  press(2,'ArrowRight');assert.equal(tabs.active,'layers');
  press(0,'ArrowLeft');assert.equal(tabs.active,'routing');
  press(2,'Home');assert.equal(tabs.active,'layers');
  press(0,'End');assert.equal(tabs.active,'routing');
  press(2,'Tab');assert.equal(prevented,5,'ordinary Tab keeps native focus navigation');
  tabs.destroy();assert.ok(f.elements.every(tab=>Object.keys(tab.events).length===0));
});

test('sidebar markup keeps case and status accessible and preserves the three control groups',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../tools/route-review/index.html'),'utf8');
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]);
  assert.equal(new Set(ids).size,ids.length,'every existing control still has one unique ID');
  const tabs=html.indexOf('class="sidebar-tabs overlay-segments"'),content=html.indexOf('id="sidebar-content"');
  for(const id of ['case-select','new-study','show-attempts','show-recorded','retry-attempts'])assert.ok(html.indexOf(`id="${id}"`)<tabs,`${id} remains outside the panels`);
  const panelStart=id=>html.indexOf(`id="sidebar-panel-${id}"`);
  const layers=html.slice(panelStart('layers'),panelStart('waypoints')),
    waypoints=html.slice(panelStart('waypoints'),panelStart('routing')),
    routing=html.slice(panelStart('routing'),html.indexOf('</aside>'));
  assert.ok(content>tabs);assert.ok(html.indexOf('id="route-status"')>html.indexOf('</aside>'),'map status never disappears with an inactive tab');
  for(const id of ['routing-map-source','routing-basemap','contour-source','routing-map-overlays','grey-outside','source-title'])assert.ok(layers.includes(`id="${id}"`));
  for(const id of ['section-list','waypoint-list','override-legs','route-notes','save-state'])assert.ok(waypoints.includes(`id="${id}"`));
  for(const id of ['routing-settings','routing-mode','max-slope','weight-controls','attempt-summary','attempt-comparison','cost-breakdown'])assert.ok(routing.includes(`id="${id}"`));
  for(const id of ['layers','waypoints','routing']) {
    assert.match(html,new RegExp(`id="sidebar-tab-${id}"[^>]+role="tab"[^>]+aria-controls="sidebar-panel-${id}"`));
    assert.match(html,new RegExp(`id="sidebar-panel-${id}"[^>]+role="tabpanel"[^>]+aria-labelledby="sidebar-tab-${id}"`));
  }
});

test('study export stays with study actions and backup import belongs under New while the legend has its own collapsible drawer',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../tools/route-review/index.html'),'utf8');
  const caseControls=html.slice(html.indexOf('<section class="case-section">'),html.indexOf('<section class="attempt-section">'));
  const studyActions=caseControls.match(/<div class="study-case-actions"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(studyActions);
  assert.deepEqual([...studyActions[1].matchAll(/<button id="([^"]+)"/g)].map(match=>match[1]),
    ['edit-study-area','export-review','delete-study']);
  assert.doesNotMatch(studyActions[1],/<details|<summary/);
  assert.match(caseControls,/id="export-review"[^>]*>Export study<\/button>/);
  assert.doesNotMatch(caseControls,/Load backup|new-study-import/);
  const editor=html.slice(html.indexOf('id="study-editor"'),html.indexOf('<section class="case-section">'));
  assert.match(editor,/id="new-study-import"[^>]*>Import study backup<\/button>/);
  assert.match(html,/id="import-routing-profiles"[^>]*>Import profiles<\/button>/);
  assert.doesNotMatch(html,/source-resolution-label|Local terrain|class="identity"|routing-map-tools-drawer/);
  const key=html.indexOf('class="map-key"');
  assert.ok(key>html.indexOf('id="route-status"')&&key<html.indexOf('class="map-stage"'),'key floats beneath progress outside the drawer');
  assert.match(html.slice(html.indexOf('id="route-hud"'),key),/<details id="map-legend-drawer"[^>]*open>/,'legend can collapse independently of progress');
});

test('compact route controls expose one GPX toggle, with search and detailed preparation outside the fixed cards',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../tools/route-review/index.html'),'utf8');
  const header=html.slice(html.indexOf('<section class="attempt-section">'),html.indexOf('class="sidebar-tabs '));
  assert.match(header,/Proposed Route/);assert.match(header,/id="show-attempts"[^>]+> Show/);
  assert.match(header,/data-recording-only hidden><label[^>]+data-recording-only hidden><input id="show-recorded"[^>]+> Show GPX/);
  assert.doesNotMatch(header,/attempt-summary/);
  assert.equal((html.match(/id="show-recorded"/g)||[]).length,1,'there is no competing GPX visibility control');
  const scroll=html.indexOf('id="sidebar-content"'),panel=html.indexOf('id="sidebar-panel-layers"');
  for(const id of ['study-jobs']){
    const i=html.indexOf(`id="${id}"`);assert.ok(i>scroll&&i<panel,`${id} shares the lower scroll area and remains reachable from every tab`);
  }
  const search=html.indexOf('id="map-search"');
  assert.ok(search>html.indexOf('id="map-toolbar"')&&search<html.indexOf('<aside'),'search stays in the persistent toolbar outside the drawer');
  assert.match(html,/<form id="map-search" class="map-search-panel" role="search">/);
  assert.doesNotMatch(html,/Terrain attempt/i);
  assert.doesNotMatch(html,/deleted-stud|restore a deleted study/i,'permanently deleted studies have no restore bin');
});

test('the route editor groups Start A and End B above the required waypoints in DOM and keyboard order',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../tools/route-review/index.html'),'utf8');
  const order=['route-start-label','section-start','edit-study-start','pick-start','route-end-label','section-end','edit-study-end','pick-end','add-waypoint','waypoint-list'];
  let previous=-1;
  for(const id of order){const position=html.indexOf(`id="${id}"`);assert.ok(position>previous,`${id} follows the preceding stop`);previous=position;}
  assert.match(html,/<div id="study-endpoint-editor">/,'the shared editor must stay visible in recording mode');
  assert.equal((html.match(/data-study-endpoint-coordinate hidden/g)||[]).length,2,'only the two editable coordinate fields start hidden');
  for(const [id,letter]of [['route-start-label','A'],['route-end-label','B']]) {
    assert.match(html,new RegExp(`id="${id}"><span class="waypoint-number endpoint-number" aria-hidden="true">${letter}</span>`));
    assert.match(html,new RegExp(`aria-labelledby="${id}"`));
  }
});
