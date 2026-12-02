const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../tools/route-review/review.mjs'),'utf8');

// Execute the real view functions with small map/network doubles, so the test
// exercises asynchronous publication without starting a browser or downloads.
function functions(names,deps={}) {
  const bodies=names.map(name=>{
    const match=new RegExp(`^(?:async )?function ${name}\\(`,'m').exec(source);
    assert.ok(match,`${name} exists`);
    const following=/\n(?:async )?function [A-Za-z]/g;following.lastIndex=match.index+match[0].length;
    const end=following.exec(source)?.index??source.length;
    return source.slice(match.index,end);
  });
  return new Function(...Object.keys(deps),`${bodies.join('\n')}\nreturn {${names.join(',')}};`)(...Object.values(deps));
}
const makeCase=()=>({id:'study',kind:'endpoints',assetRevision:'old',bounds:[152,-29,153,-28],endpoints:{start:[152.1,-28.1],end:[152.9,-28.9]},
  grid:{crs:'EPSG:3857',encoding:'float32-le',width:2,height:2,transform:[0,1,0,2,0,-1],nodata:-9999},
  files:{'elevation.f32':{sha256:'dem',bytes:16},'water.geojson':{sha256:'water',bytes:80}}});

test('Canadian studies and Australian studies cache their own basemap styles',async()=>{
  const {studyMapProvider}=await import('../tools/route-review/study-map.mjs'),requests=[];
  const {loadBasemap}=functions(['loadBasemap'],{state:{manifest:{application:{qtopo:true}}},$:()=>({value:'default'}),studyMapProvider,
    baseStyles:new Map(),fetch:async url=>{requests.push(url);return {ok:true,json:async()=>({url})};},providerFor:async()=>null});
  assert.equal((await loadBasemap([-115.57,51.18])).url,'/styles/default/canada.json');
  assert.equal((await loadBasemap([152,-28])).url,'/styles/default/auto.json');
  await loadBasemap([-123,50]);
  assert.deepEqual(requests,['/styles/default/canada.json','/styles/default/auto.json']);
});

test('routing source and activity handlers recalculate without changing independent map display choices',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {routingOverlaySettings}=await import('../tools/route-review/routing-mode.mjs');
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{replaceChildren(...children){this.children=children;}});return controls.get(id);};
  const state={review:{routing:routingSettings({...routingSettings(),useHeatmap:true})}},revision='a'.repeat(24);
  const display={heatmap:false,heatmapSource:'global',heatmapRevision:'',heatmapActivity:'run',heatmapColor:'orange',heatmapOpacity:.4};
  const overlayControls={value:{...display},set(value){this.value=value;}};
  let saves=0,recalculations=0,paints=0;
  const overlayCatalog={heatmapSources:[{id:'global',name:'Global heatmap',revision:''},{id:'combined',name:'Global + personal heatmaps',revision:'b'.repeat(24)},{id:'personal',name:'Personal heatmap',revision}]};
  const {applyRoutingSettings,renderRoutingHeatmapSources}=functions(['applyRoutingSettings','showRoutingHeatmap','renderRoutingHeatmapSources'],{
    $,state,routingSettings,routingOverlaySettings,overlayControls,overlayCatalog,Option:function(text,value){this.textContent=text;this.value=value;},
    document:{addEventListener(){}},localStorage:{setItem(){}},renderWeightControls(){},renderAttempts(){},
    save(){saves++;},updateAttempts(){recalculations++;},applyMapOverlays(){paints++;},
  });
  renderRoutingHeatmapSources();
  assert.deepEqual($('routing-heatmap-source').children.map(option=>[option.value,option.textContent]),overlayCatalog.heatmapSources.map(source=>[source.id,source.name]));
  assert.equal($('routing-heatmap-source-label').hidden,false);
  $('routing-heatmap-source').onchange({target:{value:'personal'}});
  assert.equal(state.review.routing.heatmapSource,'personal');assert.equal(state.review.routing.heatmapRevision,revision);
  $('routing-heatmap-source').onchange({target:{value:'combined'}});
  assert.equal(state.review.routing.heatmapSource,'combined');assert.equal(state.review.routing.heatmapRevision,'b'.repeat(24));
  $('routing-heatmap-activity').onchange({target:{value:'sport_Hike'}});
  assert.equal(state.review.routing.heatmapActivity,'sport_Hike');
  assert.equal(saves,3);assert.equal(recalculations,3);assert.equal(paints,0);
  assert.deepEqual(overlayControls.value,display,'routing edits preserve source, activity, visibility and styling');
  applyRoutingSettings({...state.review.routing,useHeatmap:false});
  applyRoutingSettings({...state.review.routing,useHeatmap:true});
  assert.deepEqual(overlayControls.value,{...display,heatmap:true},'mode and profile changes may show heat without replacing display choices');
  assert.equal(state.review.routing.heatmapSource,'combined');
  overlayCatalog.heatmapSources[1].revision='c'.repeat(24);renderRoutingHeatmapSources();
  assert.equal(state.review.routing.heatmapRevision,'c'.repeat(24),'a restored combined selection adopts the current member revision');
});

test('Show GPX controls the full recording, selected sections and gaps independently of the proposed route',()=>{
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{checked:true});return controls.get(id);};
  const layouts=new Map(),opacities=new Map(),state={ready:true,c:{bounds:[152,-29,153,-28]},interval:5};
  const map={getLayer:()=>({}),setLayoutProperty:(id,key,value)=>layouts.set(id,value),setFilter(){}};
  const {applyLayers}=functions(['applyLayers'],{state,map,$,studyMap:null,updateQldContext(){},applyMapOverlays(){},renderGeometry(){},contourDetail(){},
    layerOpacities:{'show-recorded':{value:.6},'show-attempts':{value:.8}},setLayerOpacity:(id,value)=>opacities.set(id,value)});
  $('show-recorded').checked=false;applyLayers();
  for(const id of ['recorded','recorded-halo','gaps','sections','sections-halo']){assert.equal(layouts.get(id),'none');assert.equal(opacities.get(id),.6);}
  for(const id of ['attempts','attempts-halo','attempts-pending','attempts-pending-halo','attempts-provisional','attempts-provisional-halo','overrides','overrides-halo']){assert.equal(layouts.get(id),'visible');assert.equal(opacities.get(id),.8);}
  $('show-recorded').checked=true;$('show-attempts').checked=false;applyLayers();
  assert.equal(layouts.get('recorded'),'visible');assert.equal(layouts.get('sections'),'visible');assert.equal(layouts.get('attempts'),'none');
});

test('GPX visibility controls disappear for endpoint studies and retain their checkbox state when returning',()=>{
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{setAttribute(){}});return controls.get(id);};
  const group={},label={},opacity={},recordingOnly=[group,label,opacity];let syncs=0;
  const state={manifest:{application:{}}},document={querySelectorAll:()=>recordingOnly};
  $('show-recorded').checked=false;
  const {renderCaseDetails}=functions(['renderCaseDetails'],{state,document,$,isEndpointCase:c=>c.kind==='endpoints',sourceResolution:()=> '1 m DEM',qldContextApplies:()=>false,
    layerOpacities:{'show-recorded':{sync(){syncs++;opacity.hidden=!$('show-recorded').checked||label.hidden;}}}});
  const base={id:'study',title:'Study',userStudy:true,source:{title:'DEM',nativeSpacingMetres:1},fullPointCount:10};
  renderCaseDetails({...base,kind:'endpoints'},{distances:[0,1000]});
  assert.ok(recordingOnly.every(element=>element.hidden));
  renderCaseDetails({...base,kind:'recording'},{distances:[0,1000]});
  assert.equal(group.hidden,false);assert.equal(label.hidden,false);assert.equal(opacity.hidden,true,'an unchecked GPX does not reveal its opacity row');
  assert.equal($('show-recorded').checked,false);assert.equal(syncs,2);
});

test('single endpoint routes show only route points while imports and alternatives retain needed selection controls',()=>{
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{setAttribute(){}});return controls.get(id);};
  const state={c:{kind:'endpoints',title:'Study',userStudy:true,source:{title:'DEM',nativeSpacingMetres:1},fullPointCount:10},manifest:{application:{}}},first={id:'one'},entry={segments:[first]};let selected=first;
  const {renderRouteChoices,renderCaseDetails}=functions(['renderRouteChoices','renderCaseDetails'],{state,$,isEndpointCase:c=>c.kind==='endpoints',currentEntry:()=>entry,section:()=>selected,
    document:{querySelectorAll:()=>[]},sourceResolution:()=> '1 m DEM',qldContextApplies:()=>false,layerOpacities:{}});
  renderRouteChoices();
  assert.equal($('sections-title').textContent,'Route points');assert.equal($('section-list').hidden,true);assert.equal($('section-name').hidden,true);
  assert.equal($('fit-section').textContent,'Fit route');assert.equal($('show-route-points').hidden,true);
  renderCaseDetails(state.c,{distances:[0,1000]});
  assert.equal($('sections-title').textContent,'Route points','the initial background metadata refresh cannot overwrite the single-route heading');
  assert.equal($('section-list').hidden,true);assert.equal($('section-name').hidden,true);
  selected=null;renderRouteChoices();assert.equal($('show-route-points').hidden,false,'a drawn alternative cannot strand the only proposed route');
  entry.segments.push({id:'imported'});selected=first;renderRouteChoices();
  assert.equal($('sections-title').textContent,'Route variants');assert.equal($('section-list').hidden,false);assert.equal($('section-name').hidden,false);assert.equal($('remove-section').hidden,false);
  renderCaseDetails(state.c,{distances:[0,1000]});assert.equal($('sections-title').textContent,'Route variants');
  entry.segments.pop();renderRouteChoices();assert.equal($('section-list').hidden,true,'removing a variant restores the compact layout');
  state.c.kind='recording';renderRouteChoices();
  assert.equal($('sections-title').textContent,'Selected sections');assert.equal($('section-list').hidden,false);assert.equal($('section-name').hidden,false);assert.equal($('fit-section').textContent,'Fit section');
  assert.match(source,/const route = alternative\(\), selectedSection=section\(\),endpoint=isEndpointCase\(state.c\);\s+renderRouteChoices\(\);/,'every route-list render refreshes conditional controls');
});

test('default waypoint names are real placeholders and clearing a custom name preserves normalized export names',async()=>{
  const {waypointName}=await import('../tools/route-review/core.mjs');
  function element(){return {children:[],dataset:{},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},setAttribute(){},querySelector(selector){return this.children.find(child=>child.className===selector.slice(1));}};}
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,element());return controls.get(id);};
  const first={id:'one',name:'Stop 9',point:[152,-28]},custom={id:'two',name:'Water crossing',point:[152.01,-28.01]},s={waypoints:[first,custom]};let saves=0;
  const {renderWaypoints}=functions(['renderWaypoints'],{state:{data:{recording:null}},section:()=>s,$,document:{createElement:element},waypointName,waypointIsSnapped:()=>false,sectionLegs:()=>[],save(){saves++;},renderProfile(){},checkpoint(){},changed(){},waypointReorder:{cancel(){},refresh(){}}});
  renderWaypoints();
  const rows=$('waypoint-list').children,inputs=rows.map(row=>row.children.find(child=>child.className==='waypoint-label').children[0]);
  assert.deepEqual(rows.map(row=>row.dataset.waypointId),['one','two']);
  assert.ok(rows.every(row=>row.children.filter(child=>child.dataset.waypointReorder==='').length===1),'each waypoint has one dedicated reorder handle');
  assert.ok(rows.every(row=>row.children.every(child=>!['↑','↓'].includes(child.textContent))),'the old arrow buttons are absent');
  assert.equal(inputs[0].value,'');assert.equal(inputs[0].placeholder,'Stop 1');assert.equal(inputs[1].value,'Water crossing');assert.equal(inputs[1].placeholder,'Stop 2');
  inputs[0].value='Rock saddle';inputs[0].oninput();inputs[0].onchange();assert.equal(first.name,'Rock saddle');assert.equal(inputs[0].value,'Rock saddle');
  inputs[0].value='';inputs[0].oninput();inputs[0].onchange();assert.equal(first.name,'Stop 1');assert.equal(inputs[0].value,'');assert.equal(waypointName(first,0),'Stop 1');assert.equal(saves,2);
});

test('a waypoint drop creates one undo snapshot and updates only the active section through the normal save path',async()=>{
  const {reorderWaypoints}=await import('../tools/route-review/waypoint-reorder.mjs');
  const points=['one','two','three'].map((id,i)=>({id,name:i===1?'Water crossing':`Stop ${i+1}`,point:[152+i/100,-28]}));
  const active={id:'section',notes:'Keep these notes',waypoints:points,straightLegs:[{from:'waypoint:one',to:'waypoint:two'},{from:'waypoint:two',to:'waypoint:three'}]},other={id:'other',waypoints:[]};
  const entry={segments:[active,other],routes:[]},state={ready:true,c:{id:'study'},selected:'section:section',histories:new Map()};let saves=0;
  const currentEntry=()=>entry,section=()=>entry.segments[0];
  const {reorderRequiredWaypoint}=functions(['checkpoint','reorderRequiredWaypoint'],{state,currentEntry,section,reorderWaypoints,changed(){saves++;}});
  reorderRequiredWaypoint({id:'one',beforeId:'two'});reorderRequiredWaypoint({id:'missing',beforeId:null});
  assert.equal(state.histories.size,0);assert.equal(saves,0,'unchanged or obsolete gestures do not create edits');
  reorderRequiredWaypoint({id:'one',beforeId:null});
  assert.equal(saves,1);assert.equal(state.histories.get('study').length,1);assert.equal(entry.segments[1],other);
  assert.deepEqual(entry.segments[0].waypoints.map(w=>w.id),['two','three','one']);
  assert.deepEqual(entry.segments[0].waypoints.map(w=>w.name),['Water crossing','Stop 2','Stop 3']);
  assert.deepEqual(entry.segments[0].straightLegs,[{from:'waypoint:two',to:'waypoint:three'}]);
  const undo=state.histories.get('study')[0];assert.deepEqual(undo.entry.segments[0],active);assert.equal(undo.selected,'section:section');
  state.ready=false;reorderRequiredWaypoint({id:'one',beforeId:'two'});assert.equal(saves,1,'a changing study cannot accept a stale drop');
});

test('Study DEM slider scales to 70% without changing stored ratios, image sources or other hillshade modes',async()=>{
  const {createMapOverlays}=await import('../public/map-overlays.mjs');
  const {expression}=require('@maplibre/maplibre-gl-style-spec');
  const image={type:'image',url:'blob:prepared'},relief={id:'relief',type:'raster',source:'relief',layout:{visibility:'none'},paint:{}};
  const style={version:8,sources:{relief:image},layers:[relief,{id:'boundary',type:'line'}]},added=[];
  const map={getStyle:()=>style,getSource:id=>style.sources[id],getLayer:id=>style.layers.find(l=>l.id===id),
    addSource(id,value){style.sources[id]=value;added.push(id);},removeSource(id){delete style.sources[id];},
    addLayer(layer,before){const i=style.layers.findIndex(l=>l.id===before);style.layers.splice(i<0?style.layers.length:i,0,layer);},
    removeLayer(id){style.layers=style.layers.filter(l=>l.id!==id);},
    setLayoutProperty(id,key,value){this.getLayer(id).layout[key]=value;},setPaintProperty(id,key,value){this.getLayer(id).paint[key]=value;}};
  const overlayControls={value:{hillshade:'compute',hillshadeOpacity:1,heatmap:false,heatmapActivity:'all'}},overlays=createMapOverlays(map);
  const {applyMapOverlays}=functions(['applyMapOverlays'],{map,overlays,overlayControls,overlayCatalog:null,state:{data:null,ready:false},processedHeatmap:undefined,notice:message=>assert.fail(message)});
  for(const [ratio,effective]of [[0,0],[.25,.175],[.5,.35],[1,.7]]) {
    overlayControls.value.hillshadeOpacity=ratio;await applyMapOverlays();
    assert.equal(relief.paint['raster-opacity'],effective);
    assert.equal(relief.layout.visibility,'visible');assert.equal(overlayControls.value.hillshadeOpacity,ratio);
  }
  assert.deepEqual(added,[],'opacity changes reuse the prepared image without creating sources');
  overlayControls.value.hillshade='light';await applyMapOverlays();
  assert.equal(relief.layout.visibility,'none');assert.equal(map.getLayer('world-hillshade').paint['raster-opacity'],1);
  overlayControls.value.hillshade='global-vector';await applyMapOverlays();
  assert.equal(relief.layout.visibility,'none');assert.equal(map.getLayer('world-hillshade'),undefined);
  const parsed=expression.createExpression(map.getLayer('global-vector-hillshade').paint['fill-opacity'],'layers[0].paint.fill-opacity');
  assert.equal(parsed.result,'success');assert.equal(parsed.value.evaluate({zoom:12},{properties:{_symbol:0}}),.4*.509804);
  overlayControls.value.hillshade='compute';await applyMapOverlays();
  assert.equal(relief.paint['raster-opacity'],.7);assert.equal(map.getLayer('global-vector-hillshade'),undefined);
  assert.equal(map.getSource('relief'),image,'mode changes retain the same prepared image');
  overlayControls.value.hillshade='off';await applyMapOverlays();assert.equal(relief.layout.visibility,'none');
});

test('completed-leg geometry updates only on leg, anchor, selection or map-source changes',async()=>{
  const {routeAttemptFeatures}=await import('../tools/route-review/route-display.mjs');
  const anchors=[[152,-28],[152.01,-28.01],[152.02,-28.02]],segment={id:'s',waypoints:[{point:anchors[1]}]};
  const state={ready:true,selected:'section:s',c:{},data:{recording:null}},sources=new Map(),calls=[];
  const install=id=>sources.set(id,{setData(data){this.data=data;calls.push(id);}});
  ['attempts','overrides','attempts-pending','attempts-provisional'].forEach(install);
  let result={status:'running',completedLegs:Array(2)},edited=false;
  const {renderAttemptGeometry}=functions(['renderAttemptGeometry'],{state,currentEntry:()=>({segments:[segment]}),
    attempts:{result:()=>result},sectionEndpoints:()=>({start:anchors[0],end:anchors[2]}),attemptBeingEdited:()=>edited,
    map:{getSource:id=>sources.get(id)},routeAttemptFeatures,attemptGeometrySnapshot:undefined,pendingRouteAnimation:undefined});
  renderAttemptGeometry();assert.equal(sources.get('attempts-pending').data.features.length,2);
  result={...result,progress:{expandedNodes:10000}};renderAttemptGeometry();assert.equal(calls.length,4,'search progress does not serialise the existing GeoJSON again');
  const leg={status:'ok',points:[anchors[1],[152.015,-28.012],anchors[2]]};
  result={...result,completedLegs:[undefined,leg]};renderAttemptGeometry();
  assert.equal(calls.length,8);assert.deepEqual(sources.get('attempts').data.features[0].geometry.coordinates,leg.points);
  assert.equal(sources.get('attempts-pending').data.features.length,1);
  result={...result,provisionalLegs:[{points:[anchors[0],[152.004,-28.005]]}]};renderAttemptGeometry();
  assert.equal(calls.length,10);assert.deepEqual(calls.slice(-2),['attempts-pending','attempts-provisional'],'live snapshots do not upload or serialise unchanged completed paths');
  assert.equal(sources.get('attempts-provisional').data.features.length,1);
  result={...result,status:'budget-exceeded'};renderAttemptGeometry();assert.equal(calls.length,12,'failure clears only provisional paths and restores unfinished joins');
  assert.equal(sources.get('attempts-provisional').data.features.length,0);
  assert.deepEqual(sources.get('attempts').data.features[0].geometry.coordinates,leg.points);
  install('attempts');renderAttemptGeometry();assert.equal(calls.length,16,'a style rebuild restores route sources');
  edited=true;renderAttemptGeometry();assert.equal(sources.get('attempts').data.features.length,0);assert.equal(sources.get('attempts-pending').data.features.length,0);
  edited=false;segment.waypoints[0].point=[152.011,-28.01];result={status:'queued'};renderAttemptGeometry();
  assert.equal(sources.get('attempts').data.features.length,0,'changed stops never retain obsolete finished legs');
  assert.deepEqual(sources.get('attempts-pending').data.features[0].geometry.coordinates[1],segment.waypoints[0].point);
  result={status:'running',provisionalLegs:[{points:[anchors[0],[152.002,-28.003]]}]};renderAttemptGeometry();
  state.ready=false;renderAttemptGeometry();
  for(const item of sources.values())assert.equal(item.data.features.length,0,'leaving a study immediately clears all route geometry');
});

test('live preview defaults on and remembers an explicit off preference separately from route costs',()=>{
  const html=fs.readFileSync(require('node:path').join(__dirname,'../tools/route-review/index.html'),'utf8');
  const input=html.match(/<input id="live-search-preview"[^>]*>/)?.[0];
  assert.ok(input);assert.match(input,/checked/);assert.ok(html.indexOf(input)>html.indexOf('id="routing-settings"'));
  const control={},calls=[],writes=[];
  const {setLiveSearchPreview}=functions(['setLiveSearchPreview'],{$:()=>control,attempts:{setSearchPreview:value=>calls.push(value)},
    localStorage:{setItem:(...value)=>writes.push(value)}});
  setLiveSearchPreview(true,false);assert.equal(control.checked,true);assert.deepEqual(calls,[true]);assert.deepEqual(writes,[]);
  setLiveSearchPreview(false);assert.equal(control.checked,false);assert.deepEqual(writes,[['qtopo-review-live-search-preview','false']]);
  const restore=source.match(/^  try\{setLiveSearchPreview\(localStorage\.getItem\('qtopo-review-live-search-preview'\).*$/m)[0];
  for(const saved of [null,'true','false','unavailable']) {
    const localStorage={getItem(){if(saved==='unavailable')throw new Error('Storage unavailable');return saved;}};
    new Function('localStorage','setLiveSearchPreview',restore)(localStorage,setLiveSearchPreview);
    assert.equal(control.checked,saved!=='false');
  }
  assert.equal(writes.length,1,'restoring the default does not overwrite the saved choice');
});

test('map A and B retain orange identity for endpoint, GPX and drawn routes',()=>{
  const points=[[152,-28],[152.01,-28.01]],s={id:'s',waypoints:[{id:'stop',point:[152.005,-28.005]}]},sources=new Map();let route=null;
  const state={ready:true,c:{kind:'endpoints'},data:{recording:null},selected:'section:s',drawing:false,picking:null};
  const feature=(geometry,properties)=>({geometry,properties});
  const {renderGeometry}=functions(['renderGeometry'],{state,currentEntry:()=>({routes:[],segments:[s]}),alternative:()=>route,section:()=>s,
    isEndpointCase:c=>c.kind==='endpoints',sectionEndpoints:()=>({start:points[0],end:points[1]}),selectedPoints:()=>points,recordingParts:()=>[points],
    feature,line:(coordinates,properties)=>feature({type:'LineString',coordinates},properties),ENDPOINT_COLOR:'#c26a31',renderAttemptGeometry(){},$:()=>({checked:true}),
    map:{getSource(id){if(!sources.has(id))sources.set(id,{setData(value){this.data=value;}});return sources.get(id);},getCanvas:()=>({style:{}})}});
  for(const kind of ['endpoints','recording','drawn']) {
    state.c.kind=kind;state.data.recording=kind==='recording'?{points,gaps:[]}:null;route=kind==='drawn'?{points}:null;
    renderGeometry();assert.deepEqual(sources.get('ends').data.features.map(item=>[item.properties.label,item.properties.color]),[['A','#c26a31'],['B','#c26a31']]);
    assert.equal(sources.get('waypoints').data.features[0].properties.label,'1');
  }
});

test('route GPX export is visible in the status header and refuses incomplete or failed leg previews',()=>{
  const html=fs.readFileSync(require('node:path').join(__dirname,'../tools/route-review/index.html'),'utf8');
  assert.equal((html.match(/id="export-attempt"/g)||[]).length,1);
  const button=html.indexOf('id="export-attempt"');
  assert.ok(button>html.indexOf('id="route-status"')&&button<html.indexOf('id="route-status-retry"'));
  assert.match(html.slice(button,button+110),/disabled>Export route GPX/);
  const start=source.indexOf("$('export-attempt').onclick=()=>{"),end=source.indexOf("\n$('remove-section')",start);
  const control={},exports=[],s={id:'s',name:'Study',notes:'',waypoints:[]};let result={status:'running',completedLegs:[{status:'ok',points:[[1,2],[3,4]]}],provisionalLegs:[{points:[[3,4],[4,5]]}]};
  const deps={$:()=>control,section:()=>s,attempts:{result:()=>result},state:{c:{id:'study',source:{title:'DEM'}},review:{routing:{}},data:{sample:()=>100}},
    sourceResolution:()=> '1 m DEM',routeGpx:route=>route.points,showExport:(...args)=>exports.push(args),notice:message=>assert.fail(message)};
  new Function(...Object.keys(deps),source.slice(start,end))(...Object.values(deps));
  control.onclick();result={...result,status:'budget-exceeded'};control.onclick();assert.deepEqual(exports,[]);
  result={status:'ok',points:[[1,2],[2,3],[3,4]]};control.onclick();assert.equal(exports.length,1);assert.deepEqual(exports[0][1],result.points);
});

test('the elevation view publishes live legs, skips numeric-only progress and replaces previews on completion',async()=>{
  const {routeAttemptProfile,profileTravelParts}=await import('../tools/route-review/profile.mjs');
  const {routeStats,recordingDistances}=await import('../tools/route-review/core.mjs');
  const s={id:'s',waypoints:[]},state={ready:true,c:{id:'study'},data:{recording:null,sample:()=>100}},updates=[],pending=[];
  const first={length:100,profile:[]},second={length:140,profile:[]};
  let result={status:'ok',points:[[0,0],[1,1]],stats:first};
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{checked:true});return controls.get(id);};
  const {renderProfile}=functions(['renderProfile'],{state,section:()=>s,alternative:()=>null,attempts:{result:()=>result},
    attemptBeingEdited:()=>false,preferenceMessage:()=>null,preparationStatus:()=>null,profileKey:undefined,profileSnapshot:undefined,$,
    sourceResolution:()=> '1 m DEM',calculatedStats:value=>value.stats||routeStats(value.points,state.data.sample),recordingDistances,profileWithAnchors:value=>value,
    sectionEndpoints:()=>({start:[0,0],end:[.001,0]}),routeAttemptProfile,
    elevationChart:{pending:message=>pending.push(message),update:(series,note,guides,axis,status)=>updates.push({series,note,guides,axis,status})}});
  renderProfile();assert.equal(updates[0].series[0].stats,first);
  result={status:'running',completedLegs:[],provisionalLegs:[{points:[[0,0],[.0005,0]]}]};
  renderProfile();assert.equal(updates.length,2);assert.equal(updates[1].series[0].stats.partial,true);
  assert.equal(profileTravelParts(updates[1].series[0].stats,'purple')[0].provisional,true);
  assert.equal(updates[1].status,'Calculating route…');
  result={...result,progress:{expanded:1000}};renderProfile();assert.equal(updates.length,2,'numeric progress does not resample/redraw unchanged geometry');
  result={...result,provisionalLegs:[]};renderProfile();
  assert.deepEqual(profileTravelParts(updates[2].series[0].stats,'purple'),[],'disabling removes the live curve immediately');
  assert.deepEqual(updates[2].guides.map(g=>g.number),['A','B'],'guides remain with previews off');
  result={...result,completedLegs:[{status:'ok',points:[[0,0],[.001,0]]}]};renderProfile();
  assert.equal(profileTravelParts(updates[3].series[0].stats,'purple')[0].provisional,false);
  assert.deepEqual(pending,[],'live curves never use the dimmed previous-profile state');
  result={status:'ok',points:[[0,0],[1,1]],stats:second};renderProfile();
  assert.equal(updates.length,5);assert.equal(updates[4].series[0].stats,second);
  assert.equal(updates[4].status,'');assert.equal(updates[4].guides.at(-1).distance,140,'completion replaces both the plotted series and its endpoint guide');
});

test('elevation guides use lightweight context while the DEM itself is still loading',async()=>{
  const {recordingDistances}=await import('../tools/route-review/core.mjs');
  const state={ready:false},updates=[];
  const {renderLoadingProfile}=functions(['renderLoadingProfile'],{state,recordingDistances,
    elevationChart:{update:(series,note,guides,axis,status)=>updates.push({series,guides,axis,status})}});
  const markers=['A','1','2','B'].map((label,i)=>({label,point:[i*.001,0]}));
  renderLoadingProfile({markers});
  assert.deepEqual(updates[0].guides.map(g=>g.number),['A','1','2','B']);
  assert.deepEqual(updates[0].series,[]);assert.equal(updates[0].status,'Loading elevation data…');
  state.ready=true;renderLoadingProfile({markers});assert.equal(updates.length,1,'ready route curves are left intact');
});

test('elevation guides are ready while routing inputs load and before any leg starts',async()=>{
  const {routeAttemptProfile,profileTravelParts}=await import('../tools/route-review/profile.mjs');
  const {recordingDistances}=await import('../tools/route-review/core.mjs');
  const s={id:'s',waypoints:[{name:'Saddle',point:[.001,0]},{name:'Summit',point:[.002,0]}]};
  const state={ready:true,c:{id:'study'},data:{recording:null}},updates=[];
  let result=null,waiting='Loading Strava heatmap',preparing=null;
  const {renderProfile}=functions(['renderProfile'],{state,section:()=>s,alternative:()=>null,attempts:{result:()=>result},
    attemptBeingEdited:()=>false,preferenceMessage:()=>waiting,preparationStatus:()=>preparing,profileKey:undefined,profileSnapshot:undefined,
    $:()=>({checked:true}),sourceResolution:()=> '1 m DEM',calculatedStats:()=>assert.fail('No route exists to sample'),recordingDistances,
    sectionEndpoints:()=>({start:[0,0],end:[.003,0]}),routeAttemptProfile,
    elevationChart:{update:(series,note,guides,axis,status)=>updates.push({series,guides,axis,status})}});
  for(const phase of ['inputs','terrain','queued','running']) {
    waiting=phase==='inputs'?'Loading Strava heatmap':null;preparing=phase==='terrain'?{phase:'download'}:null;
    result=['queued','running'].includes(phase)?{status:phase}:null;
    renderProfile();const view=updates.at(-1);
    assert.deepEqual(view.guides.map(g=>g.number),['A',1,2,'B'],phase);
    assert.ok(view.guides.every((g,i)=>i===0||g.distance>view.guides[i-1].distance));
    assert.ok(view.guides.every(g=>g.partial));assert.equal(view.axis.provisional,true);
    assert.deepEqual(profileTravelParts(view.series[0].stats,'purple'),[]);
    assert.equal(view.status,'Calculating route…');
  }
});

test('metadata-only area revisions retain numeric buffers and route results; real grid/water changes do not',()=>{
  const before=makeCase(),next={...structuredClone(before),assetRevision:'new',requestedBounds:[152.01,-28.99,152.99,-28.01]},route={points:[[152.1,-28.1],[152.9,-28.9]]};
  const data={buffer:new ArrayBuffer(16),route,shade:'blob:existing'},state={c:before,data},cache=new Map([['study@old',data]]);
  const {retainNumericData,routingDataIdentity}=functions(['routingDataIdentity','retainNumericData'],{state,cache,caseDataKey:c=>`${c.id}@${c.assetRevision}`,coverageAssessment:null});
  assert.equal(routingDataIdentity(before),routingDataIdentity(next));assert.equal(retainNumericData(next),true);
  assert.equal(state.data,data);assert.equal(state.data.route,route);assert.equal(cache.get('study@new'),data);assert.equal(cache.has('study@old'),false);
  const shifted=structuredClone(next);shifted.grid.transform[0]=1;assert.equal(retainNumericData(shifted),false);
  const changedWater=structuredClone(next);changedWater.files['water.geojson'].sha256='new-water';assert.equal(retainNumericData(changedWater),false);
});

test('display-only validation preserves rendered waypoint references so later edits are saved',()=>{
  const {preserveValidatedEntries}=functions(['preserveValidatedEntries']);
  const old={cases:{study:{segments:[{waypoints:[{id:'one',name:'Before'}]}]}}},waypoint=old.cases.study.segments[0].waypoints[0];
  const migrated=structuredClone(old);migrated.cases.new={segments:[]};
  const review=preserveValidatedEntries(old,migrated);
  waypoint.name='Typed after contours completed';assert.equal(review.cases.study.segments[0].waypoints[0].name,waypoint.name);
  const changed=structuredClone(review);changed.cases.study.segments.push({waypoints:[]});
  assert.notEqual(preserveValidatedEntries(review,changed).cases.study,review.cases.study,'actual migrations are retained');
});

test('successful study deletion removes only its browser work and cached assets, and stale manifests cannot revive it',()=>{
  const removed={id:'removed'},kept={id:'kept'},oldManifest={datasetId:'same',cases:[removed,kept]};
  const state={manifest:oldManifest,review:{cases:{removed:{notes:'Delete'},kept:{notes:'Keep'}}},histories:new Map([['removed',[1]],['kept',[2]]]),c:removed,data:{buffer:1},ready:true,generation:4};
  const deletedStudyIds=new Set(),cache=new Map([['removed@one',{shade:'blob:one'}],['removed@two',{shade:'blob:two'}],['kept@one',{shade:'blob:keep'}]]);
  const values=new Map([['qtopo-study-context:removed','old'],['qtopo-study-context:kept','keep'],['qtopo-review-last-case','removed'],['routing-preferences','keep']]);
  const localStorage={getItem:key=>values.get(key),removeItem:key=>values.delete(key)},revoked=[],stopped=[];let saved=0;
  const {removeStudyFromBrowser,applyStudyDeletions}=functions(['forgetStudy','applyStudyDeletions','removeStudyFromBrowser'],{state,cache,deletedStudyIds,localStorage,
    URL:{revokeObjectURL:url=>revoked.push(url)},draftReturnId:'removed',draftReturnReady:true,abort:{abort:()=>stopped.push('load')},coverage:{deactivate:()=>stopped.push('coverage')},attempts:{reset:()=>stopped.push('route')},recordedScores:{reset:()=>stopped.push('recorded-score')},waypointReorder:{cancel(){}},studyContextView:{clear(){}},
    processedHeatmap:{update:(_settings,context)=>{assert.deepEqual(context,{});stopped.push('processed');}},overlayControls:{value:{}},
    profileMarkers:[{remove:()=>stopped.push('profile')}],$:()=>({}),renderCaseOptions(){},save(){saved++;}});
  removeStudyFromBrowser('removed');
  assert.deepEqual(state.manifest.cases,[kept]);assert.deepEqual(state.review.cases,{kept:{notes:'Keep'}});assert.equal(saved,1);
  assert.deepEqual([...state.histories.keys()],['kept']);assert.deepEqual([...cache.keys()],['kept@one']);assert.deepEqual(revoked,['blob:one','blob:two']);
  assert.deepEqual([...values.keys()],['qtopo-study-context:kept','routing-preferences']);assert.equal(state.c,null);assert.equal(state.data,null);assert.equal(state.ready,false);assert.equal(state.generation,5);
  assert.deepEqual(stopped,['load','coverage','route','recorded-score','processed','profile']);
  assert.deepEqual(applyStudyDeletions(oldManifest).cases,[kept],'an already requested manifest with the old case is filtered by permanent deletion proof');
  assert.deepEqual(revoked,['blob:one','blob:two'],'already released assets are not released again');
});

test('deleting the selected study chooses a remaining case or empty view while an unrelated draft stays open',async()=>{
  let cases=[{id:'kept'}],fail=false,empty=0;const selected=[],state={c:null},studyEditor={previewing:false},control={};
  const {refreshLibrary}=functions(['refreshLibrary'],{state,studyEditor,$:()=>control,visibleCases:()=>cases,
    refreshManifest:async()=>{if(fail)throw new Error('Offline');},selectCase:async id=>selected.push(id),showEmptyStudy:()=>empty++});
  await refreshLibrary();assert.deepEqual(selected,['kept']);assert.equal(control.value,'kept');
  cases=[];await refreshLibrary();assert.equal(empty,1);
  studyEditor.previewing=true;cases=[{id:'other'}];await refreshLibrary();assert.deepEqual(selected,['kept']);
  studyEditor.previewing=false;fail=true;await assert.rejects(refreshLibrary(),/Offline/);
  assert.deepEqual(selected,['kept','other'],'a successful deletion can still fall back from its local manifest if the refresh fails');
});

function displayHarness({fetchAsset=async()=>new ArrayBuffer(32),data:initial={}}={}) {
  const c=makeCase(),data={shade:null,shadeBytes:0,cacheBytes:16,...initial},state={c,data,ready:true,generation:1};
  const cache=new Map([['study@old',data]]),sources=new Map(),routeLayer={id:'attempts'},layers=new Map([['attempts',routeLayer]]),created=[],revoked=[],updated=[];
  const map={getSource:id=>sources.get(id),getLayer:id=>layers.get(id),addSource(id,s){sources.set(id,{...s,updateImage(value){updated.push(value);this.url=value.url;},setTiles(tiles){this.tiles=tiles;}});},addLayer(layer){layers.set(layer.id,layer);}};
  const caseStyle=(c,data)=>({sources:{...(c.files['contours.mbtiles']?{contours:{tiles:[`/${c.assetRevision}/contours`]}}:{}),...(data.shade?{relief:{url:data.shade,coordinates:[]}}:{})},
    layers:[...(data.shade?[{id:'relief'}]:[]),...(c.files['contours.mbtiles']?[{id:'contours'},{id:'contour-labels'}]:[]),routeLayer]});
  const funcs=functions(['refreshDisplay'],{state,cache,map,caseStyle,fetchAsset,abort:{signal:{aborted:false}},caseDataKey:c=>`${c.id}@${c.assetRevision}`,
    renderDisplayProgress(){},applyLayers(){},trimDataCache(){},$(){return {};},Blob,
    URL:{createObjectURL(){const url=`blob:${created.length+1}`;created.push(url);return url;},revokeObjectURL(url){revoked.push(url);}}});
  return {c,data,state,cache,map,layers,sources,created,revoked,updated,routeLayer,...funcs};
}

test('contours and hillshade arriving separately add only their display layers without replacing the route',async()=>{
  const h=displayHarness();h.c.files['contours.mbtiles']={sha256:'contours'};
  await h.refreshDisplay(h.c);assert.equal(h.layers.get('attempts'),h.routeLayer);assert.equal(h.layers.size,3);
  h.c.files['hillshade.png']={sha256:'shade'};await h.refreshDisplay(h.c);
  assert.equal(h.layers.get('attempts'),h.routeLayer);assert.equal(h.layers.size,4);assert.equal(h.created.length,1);
  await h.refreshDisplay(h.c);assert.equal(h.created.length,1);assert.equal(h.sources.size,2);
});

test('an image completing after its case was evicted cannot retain an orphaned blob',async()=>{
  let resolve;const h=displayHarness({fetchAsset:()=>new Promise(done=>{resolve=done;})});h.c.files['hillshade.png']={sha256:'shade'};
  const loading=h.refreshDisplay(h.c);h.state.data={};h.state.generation++;h.cache.clear();resolve(new ArrayBuffer(32));await loading;
  assert.deepEqual(h.created,[]);assert.equal(h.data.shade,null);
});

test('a replaced image updates its source, revokes the previous blob and accounts for replacement size',async()=>{
  const h=displayHarness({data:{shade:'blob:old',installedShade:'blob:old',shadeKey:'old',shadeBytes:16,cacheBytes:1016}});
  h.map.addSource('relief',{url:'blob:old'});h.layers.set('relief',{id:'relief'});h.c.files['hillshade.png']={sha256:'new'};
  await h.refreshDisplay(h.c);
  assert.deepEqual(h.revoked,['blob:old']);assert.equal(h.sources.get('relief').url,'blob:1');assert.equal(h.data.cacheBytes,1032);
});

test('failed or missing DEM contours never claim absent basemap contours are visible',()=>{
  const controls={'show-contours':{checked:true},'contour-controls':{},'contour-detail':{}},state={ready:true,c:{display:{contours:{state:'error'}}},data:{basemap:null},interval:5};
  const {contourDetail}=functions(['contourDetail'],{state,$:id=>controls[id],map:{getZoom:()=>15,getLayer:()=>null},visibleContourInterval:()=>5,syncStudyContours(){}});
  contourDetail();assert.match(controls['contour-detail'].textContent,/preparation failed/);assert.match(controls['contour-detail'].textContent,/no contour layers/);
  assert.doesNotMatch(controls['contour-detail'].textContent,/remain visible|remain enabled/);
});

test('combined basemap contours have one active source per region and local review fonts resolve explicitly',async()=>{
  const {composeReviewStyle,syncStudyContours,downloadChunkLayers}=await import('../tools/route-review/study-map.mjs');
  const base={version:8,glyphs:'/resources/auto/fonts/{fontstack}/{range}.pbf',metadata:{'qtopo:combined':true},sources:{},layers:[{id:'auto-background',type:'background'}]};
  for(const region of ['qld','nsw','world']) {
    base.sources[region]={type:'vector',tiles:[`/vector/${region==='world'?'world-contours':region}/{z}/{x}/{y}.pbf?region=${region}`]};
    for(const kind of ['line','symbol'])base.layers.push({id:`${region}-contours-${kind}`,type:kind,source:region,'source-layer':'Contour',...(kind==='symbol'?{layout:{'text-field':'height','text-font':['local__Open Sans Regular']}}:{})});
  }
  const c={...makeCase(),source:{title:'Terrain'},files:{'contours.mbtiles':{sha256:'contours'}}},state={interval:5};
  const empty=()=>({type:'FeatureCollection',features:[]}),feature=(geometry,properties={})=>({type:'Feature',geometry,properties});
  const {caseStyle}=functions(['caseStyle'],{state,composeReviewStyle,downloadChunkLayers,font:['Open Sans Regular,Arial Unicode MS Regular'],
    location:{origin:'http://localhost'},reviewPath:x=>x,caseAssetBase:c=>`/data/${c.id}/revisions/${c.assetRevision}`,empty,feature,
    line:(coordinates,properties)=>feature({type:'LineString',coordinates},properties),ROUTE_COLORS:{trail:'#123',heatmap:'#234',bushbash:'#345'},OVERRIDE_COLOR:'#456',PENDING_ROUTE_COLOR:'#7550b3',GPX_SECTION_COLOR:'#c3356a'});
  const style=caseStyle(c,{basemap:base,recording:null});
  assert.equal(style.layers.find(layer=>layer.id==='sections').paint['line-color'],'#c3356a');
  assert.equal(style.layers.find(layer=>layer.id==='recorded').paint['line-color'],'#77857d');
  assert.equal(style.layers.find(layer=>layer.id==='attempts-pending').paint['line-color'],'#7550b3');
  assert.deepEqual(require('@maplibre/maplibre-gl-style-spec').validateStyleMin(style),[],'the animated dash base style remains valid MapLibre style JSON');
  const map={getStyle:()=>style,setLayoutProperty(id,key,value){const layer=style.layers.find(l=>l.id===id);layer.layout={...layer.layout,[key]:value};}};
  syncStudyContours(map,true);
  for(const region of ['qld','nsw','world'])for(const kind of ['line','symbol']) {
    assert.equal(style.layers.find(l=>l.id===`study-base-${region}-contours-${kind}`).layout.visibility,'none');
    assert.equal(style.layers.find(l=>l.id===`study-base-${region}-contours-${kind}-outside-study`).layout.visibility,'visible');
  }
  assert.equal(Object.keys(style.sources).filter(id=>id.endsWith('-outside-contours')).length,3);
  for(const id of ['contour-labels','end-labels','waypoint-labels']) {
    const stack=style.layers.find(l=>l.id===id).layout['text-font'].join(',');
    assert.deepEqual(require('../lib/combined-style').combinedGlyphRequest(stack),{provider:'local',fontstack:'Open Sans Regular,Arial Unicode MS Regular'});
  }
  syncStudyContours(map,false);
  assert.equal(style.layers.filter(l=>l.metadata?.['qtopo:outside-contour']).every(l=>l.layout.visibility==='none'),true);
});

function numericLoadHarness({deferDigest=false, cached=false}={}) {
  const c=makeCase();delete c.files['water.geojson'];c.files['elevation.f32']={bytes:16,sha256:'00'.repeat(32)};
  const controller=new AbortController(),cache=new Map(),allocations=[],original=new ArrayBuffer(16);
  const cachedData={buffer:original,recording:null,basemap:{name:'Previously loaded map'}};
  if(cached)cache.set('study@old',cachedData);
  let resolveDigest,resolveBasemap,markHashStarted;
  const hashStarted=new Promise(resolve=>{markHashStarted=resolve;});
  const basemapPromise=new Promise(resolve=>{resolveBasemap=resolve;});
  const {loadData}=functions(['fetchAsset','loadData'],{
    fetch:async()=>({ok:true,arrayBuffer:async()=>original}),
    crypto:{subtle:{digest(){markHashStarted();return deferDigest?new Promise(resolve=>{resolveDigest=resolve;}):Promise.resolve(new Uint8Array(32).buffer);}}},
    reviewPath:value=>value,caseAssetBase:c=>`/data/${c.id}`,caseDataKey:c=>`${c.id}@${c.assetRevision}`,
    isEndpointCase:()=>true,loadBasemap:()=>basemapPromise,cache,elevationSampler:()=>()=>0,
    findRecordedSummits:()=>[],globalThis:{crossOriginIsolated:true},
    SharedArrayBuffer:function(bytes){allocations.push(bytes);return new SharedArrayBuffer(bytes);},
  });
  return {c,controller,cache,allocations,cachedData,basemapPromise,hashStarted,
    load:()=>loadData(c,controller.signal,{basemapPromise}),
    finishDigest:()=>resolveDigest(new Uint8Array(32).buffer),finishBasemap:()=>resolveBasemap({name:'Late map'}),};
}

test('cancelling a downloaded DEM during checksum prevents shared allocation and stale caching',async()=>{
  const h=numericLoadHarness({deferDigest:true}),loading=h.load();
  await h.hashStarted;h.controller.abort();h.finishDigest();h.finishBasemap();
  await assert.rejects(loading,{name:'AbortError'});
  assert.deepEqual(h.allocations,[],'an obsolete 250M-cell grid must not allocate a second 1GB buffer');
  assert.equal(h.cache.size,0);
});

test('cancelling after numeric preparation while the basemap is pending never caches obsolete data',async()=>{
  const h=numericLoadHarness(),loading=h.load();
  await h.hashStarted;await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.allocations,[16]);
  h.controller.abort();h.finishBasemap();await assert.rejects(loading,{name:'AbortError'});
  assert.equal(h.cache.size,0,'late basemap completion cannot repopulate a cache already trimmed for another study');
});

test('cancelling a cached numeric load rejects a late basemap without changing the cached map',async()=>{
  const h=numericLoadHarness({cached:true}),loading=h.load();
  h.controller.abort();h.finishBasemap();await assert.rejects(loading,{name:'AbortError'});
  assert.equal(h.cache.get('study@old'),h.cachedData);
  assert.deepEqual(h.cachedData.basemap,{name:'Previously loaded map'});
  assert.deepEqual(h.allocations,[]);
});

async function basemapSelectionHarness({deferStyles=false,profiles=[]}={}) {
  const {basemapOverlaySettings}=await import('../public/preview.mjs');
  const start=source.indexOf("$('routing-basemap').onchange=async()=>{"),end=source.indexOf('\nfunction renderBasemapCopyButtons(',start);
  assert.ok(start>=0&&end>start);
  const select={value:''},loads=new Map(),styles=[],styleLoads=[],notices=[],state={generation:1,ready:true,c:{},data:{}};
  let nextStyleLoaded,applied=0;
  const overlayControls={value:{hillshade:'compute',hillshadeOpacity:.23,heatmap:true,heatmapColor:'purple'},set(value){this.value={...value};}},saved=[];
  const map={getCenter:()=>({lng:152,lat:-28}),once(_event,callback){nextStyleLoaded=callback;},
    setStyle(style){styles.push(style);styleLoads.push(nextStyleLoaded);if(!deferStyles)nextStyleLoaded();}};
  const deps={$:()=>select,renderBasemapCopyButtons(){},state,map,studyEditor:{previewing:false},overlayGeneration:0,
    overlayCatalog:{profiles},overlayControls,basemapOverlaySettings,localStorage:{setItem:(key,value)=>saved.push([key,JSON.parse(value)])},
    loadBasemap:()=>new Promise((resolve,reject)=>loads.set(select.value,{resolve,reject})),
    caseStyle:(_case,data)=>data.basemap,applyLayers(){applied++;},notice:message=>notices.push(message)};
  new Function(...Object.keys(deps),source.slice(start,end))(...Object.values(deps));
  return {state,select,loads,styles,styleLoads,notices,overlayControls,saved,get applied(){return applied;},change(value){select.value=value;return select.onchange();}};
}

test('late basemap responses cannot replace the newest selection or disagree with its copy menu',async()=>{
  const h=await basemapSelectionHarness(),first=h.change('first'),second=h.change('second');
  h.loads.get('second').resolve({name:'second'});await second;
  h.loads.get('first').resolve({name:'first'});await first;
  assert.equal(h.select.value,'second');assert.equal(h.state.data.basemap.name,'second');
  assert.deepEqual(h.styles,[{name:'second'}]);assert.equal(h.applied,1);assert.deepEqual(h.notices,[]);
});

test('an obsolete basemap failure cannot overwrite the current map status',async()=>{
  const h=await basemapSelectionHarness(),first=h.change('first'),second=h.change('second');
  h.loads.get('second').resolve({name:'second'});await second;
  h.loads.get('first').reject(new Error('Old profile failed'));await first;
  assert.equal(h.state.data.basemap.name,'second');assert.deepEqual(h.notices,[]);
});

test('an older style-load completion cannot apply layers while a newer basemap is pending',async()=>{
  const h=await basemapSelectionHarness({deferStyles:true}),first=h.change('first');
  h.loads.get('first').resolve({name:'first'});await new Promise(resolve=>setImmediate(resolve));
  const second=h.change('second');h.loads.get('second').resolve({name:'second'});
  await new Promise(resolve=>setImmediate(resolve));
  h.styleLoads[0]();await first;assert.equal(h.applied,0);
  h.styleLoads[1]();await second;assert.equal(h.applied,1);assert.equal(h.state.data.basemap.name,'second');
});

test('legacy routing basemap events preserve and save independent live overlay choices',async()=>{
  const preset={id:'default-vector-hillshade',hillshadeMode:'global-vector',rasterShade:{mode:'global-vector',opacity:.7,styleOpacityScale:.4}};
  const h=await basemapSelectionHarness({profiles:[preset,{id:'default',hillshadeMode:'light'}]});
  const before={...h.overlayControls.value},first=h.change(preset.id);
  assert.deepEqual(h.overlayControls.value,before);
  assert.deepEqual(h.saved.at(-1),['qtopo-review-overlays',h.overlayControls.value]);
  h.loads.get(preset.id).resolve({name:preset.id});await first;
  h.overlayControls.value={...before,hillshade:'off'};
  const next=h.change('default');h.loads.get('default').resolve({name:'default'});await next;
  assert.deepEqual(h.overlayControls.value,{...before,hillshade:'off'},'ordinary basemap changes preserve explicit overlay preferences');
});
