const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../tools/route-review/review.mjs'),'utf8');
let routeInputHelpers;
test.before(async()=>{routeInputHelpers={...(await import('../tools/route-review/routing-mode.mjs')),...(await import('../tools/route-review/trails.mjs')),...(await import('../tools/route-review/vegetation.mjs')),...(await import('../tools/route-review/intermittent-water.mjs')),...(await import('../tools/route-review/mapped-polygons.mjs')),...(await import('../public/preview.mjs')),...(await import('../tools/route-review/waypoints.mjs')),...(await import('../tools/route-review/study-bounds.mjs')),HEATMAP_ZOOM:15};});

// Execute the real view functions with small map/network doubles, so the test
// exercises asynchronous publication without starting a browser or downloads.
function functions(names,deps={}) {
  deps={...routeInputHelpers,isGuestRouting:()=>false,comparisonModel:()=>undefined,routeShown:()=>true,satelliteRoutingEnabled:()=>false,applyMapOverlays(){},state:{},routingHeatmapControls:undefined,syncApplicationLayers(){},syncApplicationControls(){},studyCacheTracker:undefined,demCoverageBrowser:undefined,studyEditor:{previewing:false},foreignStudyCaseId:null,studyDisplayName:c=>c.title,syncStudyRename(){},studyCacheFetch:()=>undefined,releaseCopernicusInput(){},syncRoutingEvidence(){},syncRoutingOverlayVisibility(){},syncRouteLegend(){},blockedRouteAnimation:undefined,backroads:undefined,renderBackroadRoutingNote(){},loadBackroadStudyRoads(){},...deps};
  const realDependencies={loadRoutePreferences:['routingEvidenceProvider','loadMappedPolygon'],preferenceMessage:['requestedRoutingSources','sourceData'],renderRouteStatus:['requestedRoutingSources']};
  const needed=[...new Set([...names,...names.flatMap(name=>realDependencies[name]||[])])];
  const bodies=needed.map(name=>{
    const match=new RegExp(`^(?:async )?function ${name}\\(`,'m').exec(source);
    assert.ok(match,`${name} exists`);
    const following=/\n(?:(?:async )?function |(?:const|let) )[A-Za-z]/g;following.lastIndex=match.index+match[0].length;
    const end=following.exec(source)?.index??source.length;
    return source.slice(match.index,end);
  });
  return new Function(...Object.keys(deps),`${bodies.join('\n')}\nreturn {${names.join(',')}};`)(...Object.values(deps));
}
const makeCase=()=>({id:'study',kind:'endpoints',assetRevision:'old',bounds:[152,-29,153,-28],endpoints:{start:[152.1,-28.1],end:[152.9,-28.9]},
  grid:{crs:'EPSG:3857',encoding:'float32-le',width:2,height:2,transform:[0,1,0,2,0,-1],nodata:-9999},
  files:{'elevation.f32':{sha256:'dem',bytes:16},'water.geojson':{sha256:'water',bytes:80}}});

test('route legend follows actual route modes, recording visibility and zero opacity',()=>{
  const items=['full','section','gaps','drawn','trail','heatmap','bushbash','override','anchor-escape','pending'].map(routeKey=>({dataset:{routeKey},hidden:false}));
  const controls={'show-recorded':{checked:false},'show-attempts':{checked:true}},layerOpacities={'show-attempts':{value:1}};
  const state={ready:true,data:{recording:{points:[[0,0],[1,1]],gaps:[]}}};
  const entry={segments:[],routes:[]},attemptGeometrySnapshot={modes:new Set(['bushbash','anchor-escape']),pending:false};
  const view=functions(['syncRouteLegend'],{state,$:id=>controls[id],layerOpacities,attemptGeometrySnapshot,currentEntry:()=>entry,document:{querySelectorAll:()=>items}});
  const shown=()=>items.filter(item=>!item.hidden).map(item=>item.dataset.routeKey);
  view.syncRouteLegend();assert.deepEqual(shown(),['bushbash','anchor-escape']);
  controls['show-recorded'].checked=true;view.syncRouteLegend();assert.deepEqual(shown(),['full','bushbash','anchor-escape']);
  entry.segments.push({});state.data.recording.gaps.push({});attemptGeometrySnapshot.pending=true;
  layerOpacities['show-attempts'].value=0;view.syncRouteLegend();assert.deepEqual(shown(),['full','section','gaps']);
  state.ready=false;view.syncRouteLegend();assert.deepEqual(shown(),[]);
});

test('startup enables study creation before the initial elevation download finishes',async()=>{
  const tail=source.slice(source.indexOf("  await mapReady;"),source.lastIndexOf('\n}\nstart().catch'));
  const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
  let finish,loaded=false,enabled=false;
  const control={},previous={id:'previous'},state={manifest:{cases:[previous]}},deps={state,initialMap:null,initialStudy:previous,routingHelp:{enter(){}},mapReady:Promise.resolve(),syncApplicationControls(){},$:()=>control,
    map:{once:(_event,fn)=>fn()},localStorage:{getItem:()=> 'previous'},visibleCases:()=>state.manifest.cases,save(){},showEmptyStudy(){assert.fail('A saved study exists');},
    selectCase:async()=>{await new Promise(resolve=>{finish=resolve;});loaded=true;},
    studyEditor:{async start(){enabled=true;},async open(){assert.fail('No automatic draft with an existing study');}}};
  const starting=new AsyncFunction(...Object.keys(deps),tail)(...Object.values(deps));
  await new Promise(resolve=>setImmediate(resolve));
  try{assert.equal(enabled,true);assert.equal(loaded,false);assert.equal(control.value,'previous');}
  finally{finish();await starting;}
});

test('drafting cancels a loading study, exposes map settings during preparation and restores the prior tab',async()=>{
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{});return controls.get(id);};
  $('case-select').value='previous';
  const state={ready:false,generation:3,manifest:{application:{qtopo:true}}},abort=new AbortController(),tabs=[],ends=[],refreshes=[];
  const {beginStudyDraft,endStudyDraft}=functions(['beginStudyDraft','endStudyDraft'],{state,$,abort,
    draftReturnReady:false,draftReturnId:undefined,draftReturnTab:undefined,profileMarkers:[],
    routingLayout:{openControls(){}},studyContextView:{clear(){}},renderStudyLoading(){},
    coverage:{deactivate(){}},attempts:{reset(){}},recordedScores:{reset(){}},processedHeatmap:null,overlayControls:{value:{}},notice(){},
    document:{body:{classList:{add(){},remove(){},toggle(){}}}},
    sidebarTabs:{active:'waypoints',select:(...args)=>tabs.push(args)},
    studyMap:{async begin(){},freeze(){},async end(options){ends.push(options);}},refreshLibrary:async options=>refreshes.push(options)});
  await beginStudyDraft();assert.equal(abort.signal.aborted,true);assert.equal(state.generation,4);
  await endStudyDraft({preparing:true});assert.deepEqual(tabs,[['layers',{persist:false}]]);
  await endStudyDraft();assert.deepEqual(tabs.at(-1),['waypoints',{persist:false}]);
  assert.equal(ends.length,1);assert.equal(ends[0].restore,true);assert.equal(ends[0].isCurrent(),true);assert.deepEqual(refreshes,[{preferredId:'previous'}]);
});

test('canceling a draft cannot restore readiness or its camera over a newly selected study',async()=>{
  let finish,restoredCamera=false;
  const state={generation:2,ready:false,c:{id:'previous'}},tabs=[],calls=[];
  const {endStudyDraft}=functions(['endStudyDraft'],{state,draftReturnReady:true,draftReturnId:'previous',draftReturnTab:'waypoints',
    document:{body:{classList:{toggle(){},remove(){calls.push('class');}}}},sidebarTabs:{select:()=>tabs.push('tab')},
    studyMap:{async end({isCurrent}){await new Promise(resolve=>{finish=resolve;});if(isCurrent())restoredCamera=true;}},
    visibleCases:()=>[{id:'new'}],applyLayers:()=>calls.push('layers'),updateAttempts:()=>calls.push('attempts'),renderRoutes:()=>calls.push('routes'),refreshLibrary:async()=>calls.push('library')});
  const closing=endStudyDraft();state.generation++;state.c={id:'new'};state.ready=false;
  finish();await closing;
  assert.equal(state.ready,false);assert.equal(restoredCamera,false);assert.deepEqual(tabs,[]);assert.deepEqual(calls,[]);
});

test('the study selector identifies the preparing study and keeps old study actions disabled',()=>{
  const element=()=>({children:[],replaceChildren(...items){this.children=items;},append(item){this.children.push(item);}});
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,element());return controls.get(id);};
  const state={c:{id:'old'},preparingStudy:{id:'new',title:'Ape Lake Trail'}},cases=[{id:'old',title:'Cordeaux'}];
  const {renderCaseOptions}=functions(['renderCaseOptions'],{state,$,visibleCases:()=>cases,document:{createElement:element}});
  renderCaseOptions();assert.equal($('case-select').value,'preparing:new');
  assert.equal($('case-select').children.at(-1).textContent,'Ape Lake Trail');
  assert.equal($('case-select').disabled,false,'the saved library remains reachable');
  assert.equal($('draft-study-picker').hidden,false);assert.deepEqual($('draft-case-select').children.map(option=>option.value),['','old']);
  assert.equal($('edit-study-area').disabled,true);assert.equal($('delete-study').disabled,true);
  state.preparingStudy=null;renderCaseOptions();assert.equal($('case-select').value,'old');
  assert.deepEqual($('case-select').children.map(option=>option.value),['','old']);assert.equal($('edit-study-area').disabled,false);
  state.c=null;renderCaseOptions();assert.equal($('case-select').value,'');
  assert.equal($('case-select').children[0].textContent,'Choose an existing study');
  assert.equal($('case-select').disabled,false);assert.equal($('delete-study').disabled,true);assert.equal($('edit-study-area').disabled,true);
});

test('background terrain expansion never replaces the selected study name',()=>{
  let preparing=false,renders=0;
  const state={},controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{classList:{toggle(){}},removeAttribute(){}});return controls.get(id);};
  const {renderStudyPreparation}=functions(['renderStudyPreparation'],{state,$,studyMap:null,
    document:{body:{classList:{contains:()=>preparing}}},renderCaseOptions(){renders++;},studyProgress:()=>({percent:null})});
  renderStudyPreparation({id:'coverage-job',title:'Existing hike'});assert.equal(state.preparingStudy,null);assert.equal(renders,0);
  preparing=true;renderStudyPreparation({id:'new',title:'New hike'});assert.equal(state.preparingStudy.title,'New hike');assert.equal(renders,1);
  renderStudyPreparation(null);assert.equal(state.preparingStudy,null);assert.equal(renders,2);
});

test('switching studies leaves preparation without restoring the old terrain first',async()=>{
  const order=[],control={};
  const {switchStudy}=functions(['switchStudy'],{accountAutosave:{flush(){}},state:{newStudyFromMap:true},visibleCases:()=>[{id:'other'}],$:()=>control,
    studyEditor:{previewing:true,async close(options){order.push(['close',options]);}},selectCase:async id=>order.push(['select',id])});
  await switchStudy('preparing:new');assert.deepEqual(order,[]);
  await switchStudy('other');assert.deepEqual(order,[['close',{restore:false}],['select','other']]);assert.equal(control.value,'other');
});

test('a completed study cannot override navigation while its library refresh is pending',async()=>{
  const state={generation:1},control={value:'previous'},opened=[];let finish;
  const {openPreparedStudy}=functions(['openPreparedStudy'],{state,$:()=>control,deletedStudyIds:new Set(),
    refreshManifest:()=>new Promise(resolve=>{finish=resolve;}),selectCase:async id=>opened.push(id)});
  const stale=openPreparedStudy('completed');state.generation++;control.value='newer-choice';finish();await stale;
  assert.equal(control.value,'newer-choice');assert.deepEqual(opened,[]);
  const current=openPreparedStudy('completed');finish();await current;
  assert.equal(control.value,'completed');assert.deepEqual(opened,['completed']);
});

test('Automatic studies in Canada and Australia reuse the combined basemap',async()=>{
  const {studyBasemapProvider}=await import('../tools/route-review/study-map.mjs'),requests=[];
  const {loadBasemap}=functions(['routingBasemapProvider','loadBasemap'],{state:{manifest:{application:{qtopo:true}}},$:id=>({value:id==='routing-map-source'?'auto':'default'}),studyBasemapProvider,map:null,overlayCatalog:null,
    baseStyles:new Map(),fetch:async url=>{requests.push(url);return {ok:true,json:async()=>({url})};},providerFor:async()=>null});
  assert.equal((await loadBasemap([-115.57,51.18])).url,'/styles/default/auto.json');
  assert.equal((await loadBasemap([152,-28])).url,'/styles/default/auto.json');
  await loadBasemap([-123,50]);
  assert.deepEqual(requests,['/styles/default/auto.json']);
});

test('explicit routing map sources persist across areas and native raster maps use their supplied tile recipe',async()=>{
  const {studyBasemapProvider}=await import('../tools/route-review/study-map.mjs');
  const {rasterPreviewStyle}=await import('../public/raster-preview.mjs');
  const controls={'routing-map-source':{value:'world'},'routing-basemap':{value:'default'}},requests=[];
  const raster={id:'nsw-topo',type:'raster',raster:'https://map.test/raster/nsw-topo/{z}/{x}/{y}.png',tileSize:256,maxzoom:16,bounds:[140,-38,160,-28],attribution:'NSW'};
  const overlayCatalog={providers:[{id:'world',type:'vector'},{id:'canada',type:'vector'},raster]};
  const {loadBasemap}=functions(['routingBasemapProvider','loadBasemap'],{state:{manifest:{application:{qtopo:true}}},$:id=>controls[id],studyBasemapProvider,map:null,overlayCatalog,rasterPreviewStyle,location:{origin:'https://map.test'},
    baseStyles:new Map(),fetch:async url=>{requests.push(url);return {ok:true,json:async()=>({url})};},providerFor:async()=>assert.fail('An explicit map never selects a geographic fallback')});
  assert.equal((await loadBasemap([-123,50])).url,'/styles/default/world.json');
  assert.equal((await loadBasemap([152,-28])).url,'/styles/default/world.json');
  controls['routing-map-source'].value='canada';
  assert.equal((await loadBasemap([152,-28])).url,'/styles/default/canada.json');
  controls['routing-map-source'].value='nsw-topo';
  const style=await loadBasemap([151,-33]);
  assert.equal(style.metadata['qtopo:raster-basemap'],true);
  assert.deepEqual(style.sources.topo,{type:'raster',tiles:[raster.raster],tileSize:256,maxzoom:16,bounds:raster.bounds,attribution:'NSW'});
  assert.deepEqual(require('@maplibre/maplibre-gl-style-spec').validateStyleMin(style),[]);
  assert.deepEqual(requests,['/styles/default/world.json','/styles/default/canada.json']);
});

test('routing source choices restore a saved supported provider and include vector and raster sources',()=>{
  const catalog={providers:[{id:'world',name:'World Topographic',type:'vector'},{id:'nsw-topo',name:'NSW Topographic (map sheets)',type:'raster'}]};
  for(const [saved,expected]of [['world','world'],['nsw-topo','nsw-topo'],['removed-source','auto'],[null,'auto']]) {
    const control={value:'auto',disabled:true,replaceChildren(...children){this.children=children;}};
    const {renderRoutingMapSources}=functions(['renderRoutingMapSources'],{$:()=>control,localStorage:{getItem:()=>saved},Option:class{constructor(label,value){this.textContent=label;this.value=value;}}});
    renderRoutingMapSources(catalog);
    assert.equal(control.value,expected);assert.equal(control.disabled,false);
    assert.deepEqual(control.children.map(option=>option.value),['auto','world','nsw-topo']);
  }
});

test('routing copy actions use the selected provider and suppress baked-raster hillshade variants',async()=>{
  const preview=await import('../public/preview.mjs'),{studyBasemapProvider}=await import('../tools/route-review/study-map.mjs');
  const profile={id:'default',raster:'https://map.test/default/{z}/{x}/{y}.png',rasterNoHillshade:'https://map.test/default-no-hillshade/{z}/{x}/{y}.png',rasterNoHillshadeProvider:'https://map.test/raster/default-no-hillshade/{provider}/{z}/{x}/{y}.png',rasterGlo30HillshadeProvider:'https://map.test/export/glo30/v1/{opacity}/default/{provider}/{z}/{x}/{y}.png'};
  const raster={id:'nsw-topo',type:'raster',raster:'https://map.test/raster/nsw-topo/{z}/{x}/{y}.png'},copied=[],controls=new Map();
  const $=id=>{if(!controls.has(id))controls.set(id,{value:id==='routing-map-source'?'world':id==='routing-basemap'?'default':'',closest:()=>({open:true})});return controls.get(id);};
  const deps={...preview,overlayControls:{value:{hillshadeOpacity:.6}},$,state:{manifest:{application:{qtopo:true}}},overlayCatalog:{profiles:[profile],providers:[{id:'world',type:'vector'},{id:'canada',type:'vector'},raster]},studyBasemapProvider,
    map:{getCenter:()=>({lng:-123,lat:50})},location:{origin:'https://map.test'},navigator:{clipboard:{writeText:async value=>copied.push(value)}},notice(){},copyIcon(){}};
  const {routingBasemapProvider}=functions(['routingBasemapProvider'],deps);deps.routingBasemapProvider=routingBasemapProvider;
  const copySource=source.slice(source.indexOf('function renderBasemapCopyButtons('),source.indexOf("$('retry-context').onclick="));
  const {renderBasemapCopyButtons}=new Function(...Object.keys(deps),`${copySource};return {renderBasemapCopyButtons};`)(...Object.values(deps));
  renderBasemapCopyButtons();await $('routing-copy-basemap').onclick();await $('routing-copy-glo30-shade').onclick();
  assert.deepEqual(copied,['https://map.test/raster/default/world/{z}/{x}/{y}.png','https://map.test/export/glo30/v1/60/default/world/{z}/{x}/{y}.png']);
  $('routing-map-source').value='auto';await $('routing-copy-unshaded').onclick();
  assert.equal(copied.at(-1),profile.rasterNoHillshade);
  $('routing-map-source').value='nsw-topo';renderBasemapCopyButtons();await $('routing-copy-basemap').onclick();
  assert.equal(copied.at(-1),raster.raster);assert.equal($('routing-basemap').disabled,true);
  for(const id of ['routing-copy-unshaded','routing-copy-vector-shade','routing-copy-glo30-shade'])assert.equal($(id).hidden,true);
});

test('a completed DEM uses the latest basemap even when choices change during style loading',async()=>{
  const waits=[],styles=[],data={basemap:{name:'old'}},controller=new AbortController();
  const deps={overlayGeneration:0,map:{},loadBasemap:()=>new Promise(resolve=>waits.push(resolve)),
    caseStyle:(_c,data)=>data.basemap,setStudyStyle:async(_map,style)=>styles.push(style)};
  const match=source.slice(source.indexOf('async function setCurrentStudyStyle('),source.indexOf('\nfunction fit()'));
  const h=new Function(...Object.keys(deps),`${match}; return {setCurrentStudyStyle,change(){overlayGeneration++;}};`)(...Object.values(deps));
  const loading=h.setCurrentStudyStyle(makeCase(),data,controller.signal);
  h.change();waits.shift()({name:'outdated'});await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(styles,[]);waits.shift()({name:'latest'});await loading;
  assert.deepEqual(styles,[{name:'latest'}]);assert.equal(data.basemap.name,'latest');
});

test('shared routing heatmap controls recalculate only input changes and preserve display styling',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {excludeUnavailableConsiderations}=await import('../tools/route-review/routing-considerations.mjs');
  const {routingOverlaySettings,visibleRoutingHeatmap}=await import('../tools/route-review/routing-mode.mjs');
  const {heatmapInputKey,heatmapProcessingForSource,overlaySettings}=await import('../public/heatmap-options.mjs');
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{});return controls.get(id);};
  const state={ready:true,review:{routing:routingSettings({...routingSettings(),useHeatmap:true})}},revision='a'.repeat(24);
  const overlayControls={value:overlaySettings({heatmap:false,heatmapActivity:'all',heatmapColor:'orange',heatmapOpacity:.4,heatmapView:'processed'}),set(value){this.value=overlaySettings(value);}};
  let saves=0,recalculations=0,paints=0,sharedControl,sharedChange,renderSources;
  const overlayCatalog={heatmapSources:[{id:'global',name:'Global heatmap',revision:''},{id:'combined',name:'Global + personal heatmaps',revision:'b'.repeat(24)},{id:'personal',name:'Personal heatmap',revision}]};
  const f=functions(['applyRoutingSettings','showRoutingHeatmap','renderRoutingHeatmapSources','routingHeatmapChanged','routingOverlayChanged'],{
    excludeUnavailableConsiderations,routingConsiderationAvailability:()=>({}),heatmapInputKey,heatmapProcessingForSource,
    evidenceDisplay:{},$,state,routingSettings,routingOverlaySettings,visibleRoutingHeatmap,overlayControls,overlayCatalog,
    attachHeatmapControls(_element,options){sharedChange=options.onChange;sharedControl={value:options.value,set(value){this.value=value;},setHeatmapSources(sources){this.sources=sources;}};return sharedControl;},
    document:{addEventListener(){}},localStorage:{setItem(){}},renderWeightControls(){renderSources();},renderAttempts(){},
    copernicusInputSettings:()=>({}),satelliteRoutingEnabled:()=>false,environmentSelectionKey:'{}',renderRoutingEnvironmentStatus(){},
    save(){saves++;},updateAttempts(){recalculations++;},applyMapOverlays(){paints++;},
  });
  renderSources=f.renderRoutingHeatmapSources;renderSources();
  assert.equal(sharedControl.sources,overlayCatalog.heatmapSources);
  assert.equal(sharedControl.value.heatmap,true,'a restored routing setting turns an old hidden overlay back on');
  assert.equal(recalculations,0,'restoring map visibility does not reroute');
  for(const patch of [{heatmapSource:'personal',heatmapRevision:revision},{heatmapSource:'combined',heatmapRevision:'b'.repeat(24)},{heatmapActivity:'sport_Hike'},{heatmapView:'original'}])sharedChange({...sharedControl.value,...patch});
  assert.equal(state.review.routing.heatmapSource,'combined');assert.equal(state.review.routing.heatmapActivity,'sport_Hike');assert.equal(state.review.routing.heatmapProcessing,'original');
  assert.equal(saves,4);assert.equal(recalculations,4);assert.equal(paints,5);
  sharedChange({...sharedControl.value,heatmapColor:'gray',heatmapOpacity:.7,heatmap:false});
  assert.equal(recalculations,4,'color, opacity and visibility never recalculate');assert.equal(saves,4);
  assert.equal(overlayControls.value.heatmapColor,'gray');assert.equal(overlayControls.value.heatmapOpacity,.7);assert.equal(state.review.routing.useHeatmap,true);
  assert.equal(overlayControls.value.heatmap,true);
  overlayControls.set({...overlayControls.value,heatmapView:'processed'});f.routingOverlayChanged(overlayControls.value);
  assert.equal(sharedControl.value.heatmapView,'processed','Map layers updates the routing control');assert.equal(recalculations,5);
  $('routing-heatmap-integration').onchange({target:{checked:true}});
  $('routing-heatmap-integration-width-slider').oninput({target:{value:'18',setCustomValidity(){}}});
  assert.equal(state.review.routing.heatmapAreaIntegration,true);assert.equal(state.review.routing.heatmapIntegrationWidthMetres,18);assert.equal(recalculations,7);
  f.applyRoutingSettings({...state.review.routing,heatmapSource:'global-v20',heatmapProcessing:'processed'});
  assert.equal(sharedControl.value.heatmapSource,'global-v20');assert.equal(sharedControl.value.heatmapView,'processed','v20 retains Effective Heat display selection');assert.equal(state.review.routing.heatmapProcessing,'original');
  f.applyRoutingSettings({...state.review.routing,useHeatmap:false});f.applyRoutingSettings({...state.review.routing,useHeatmap:true});
  assert.equal(overlayControls.value.heatmap,true,'enabling Strava shows its linked layer');
  assert.equal(sharedControl.value.heatmapColor,'gray');assert.equal(sharedControl.value.heatmapOpacity,.7);
  f.applyRoutingSettings();assert.equal(state.review.routing.useHeatmap,false);assert.equal(overlayControls.value.heatmap,false);
});

test('heat averaging controls show half of the total band width and retain it while disabled',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {heatmapProcessingForSource}=await import('../public/heatmap-options.mjs');
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{});return controls.get(id);};
  const state={review:{routing:routingSettings()}},{renderHeatmapIntegrationControls}=functions(['renderHeatmapIntegrationControls'],{$,state,heatmapProcessingForSource});
  renderHeatmapIntegrationControls();
  assert.equal($('routing-heatmap-integration').checked,false);
  assert.equal($('routing-heatmap-integration').disabled,true);
  assert.equal($('routing-heatmap-integration-width-slider').disabled,true);assert.equal($('routing-heatmap-integration-width').value,10);
  assert.match($('routing-heatmap-integration-help').textContent,/5 m each side/);
  assert.match($('routing-heatmap-integration-help').textContent,/Processed heat/);
  state.review.routing=routingSettings({...state.review.routing,useHeatmap:true,heatmapAreaIntegration:true,heatmapIntegrationWidthMetres:15});renderHeatmapIntegrationControls();
  assert.equal($('routing-heatmap-integration').checked,true);
  assert.equal($('routing-heatmap-integration').disabled,false);
  assert.equal($('routing-heatmap-integration-width-slider').disabled,false);assert.equal($('routing-heatmap-integration-width-slider').value,15);
  assert.match($('routing-heatmap-integration-help').textContent,/7\.5 m each side/);
  state.review.routing.useHeatmap=false;renderHeatmapIntegrationControls();
  assert.equal($('routing-heatmap-integration').disabled,true);assert.equal($('routing-heatmap-integration').checked,true);
  assert.equal($('routing-heatmap-integration-width-slider').disabled,true);assert.equal($('routing-heatmap-integration-width').value,15);
  state.review.routing.useHeatmap=true;renderHeatmapIntegrationControls();
  assert.equal($('routing-heatmap-integration-width-slider').disabled,false);
  state.review.routing.heatmapAreaIntegration=false;renderHeatmapIntegrationControls();
  assert.equal($('routing-heatmap-integration-width-slider').disabled,true);assert.equal($('routing-heatmap-integration-width').value,15);
  state.review.routing=routingSettings({...state.review.routing,heatmapSource:'global-v20',heatmapProcessing:'processed'});
  renderHeatmapIntegrationControls();
  assert.match($('routing-heatmap-integration-help').textContent,/Original heat/);
  state.review.routing=routingSettings({...state.review.routing,heatmapSource:'global',heatmapProcessing:'processed'});
  renderHeatmapIntegrationControls();
  assert.match($('routing-heatmap-integration-help').textContent,/Processed heat/);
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
  const {renderCaseDetails}=functions(['renderCaseDetails'],{state,document,$,isEndpointCase:c=>c.kind==='endpoints',sourceResolution:()=> '1 m DEM',qldContextApplies:()=>false,renderWeightControls(){},renderWaterDetails(){},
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
    document:{querySelectorAll:()=>[]},sourceResolution:()=> '1 m DEM',qldContextApplies:()=>false,renderWeightControls(){},renderWaterDetails(){},layerOpacities:{}});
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

test('an outside waypoint drop asks before saving or rerouting; declining restores the last marker',async()=>{
  const original={id:'stop',name:'Keep this label',point:[152,-28],positionMode:'free'},target={id:'r',waypoints:[original]};
  const state={applicationMode:'routing',ready:true,generation:2,c:{id:'c',bounds:[150,-30,155,-26],requestedBounds:[151,-29,153,-27]}};
  const calls=[];let approved=false;
  const {finishWaypointDrag}=functions(['finishWaypointDrag'],{state,section:()=>target,
    checkpoint:()=>calls.push('undo'),changed:()=>calls.push('write and reroute'),renderGeometry:()=>calls.push('redraw old marker'),
    approveTerrainExpansion:async kind=>{assert.equal(kind,'waypoint');calls.push('ask');return approved;}});
  const edit={generation:2,caseId:'c',sectionId:'r',waypointId:'stop',next:{...original,point:[154,-28]}};
  await finishWaypointDrag(edit);assert.equal(target.waypoints[0],original);assert.deepEqual(calls,['ask','redraw old marker']);
  calls.length=0;approved=true;await finishWaypointDrag(edit);
  assert.deepEqual(target.waypoints[0].point,[154,-28]);assert.deepEqual(calls,['ask','undo','write and reroute']);
  calls.length=0;await finishWaypointDrag({...edit,next:{...original,point:[152.5,-28]}});
  assert.deepEqual(calls,['undo','write and reroute'],'no prompt inside the downloaded area');
  calls.length=0;state.generation++;await finishWaypointDrag(edit);assert.deepEqual(calls,[],'a stale drag cannot change a new selection');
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
  const {basemapDisplayOverlays}=await import('../public/preview.mjs');
  const {expression}=require('@maplibre/maplibre-gl-style-spec');
  const image={type:'image',url:'blob:prepared'},relief={id:'relief',type:'raster',source:'relief',layout:{visibility:'none'},paint:{}};
  const style={version:8,sources:{relief:image},layers:[relief,{id:'boundary',type:'line'}]},added=[];
  const map={getStyle:()=>style,getSource:id=>style.sources[id],getLayer:id=>style.layers.find(l=>l.id===id),
    addSource(id,value){style.sources[id]=value;added.push(id);},removeSource(id){delete style.sources[id];},
    addLayer(layer,before){const i=style.layers.findIndex(l=>l.id===before);style.layers.splice(i<0?style.layers.length:i,0,layer);},
    removeLayer(id){style.layers=style.layers.filter(l=>l.id!==id);},
    setLayoutProperty(id,key,value){this.getLayer(id).layout[key]=value;},setPaintProperty(id,key,value){this.getLayer(id).paint[key]=value;}};
  const overlayControls={value:{hillshade:'compute',hillshadeOpacity:1,heatmap:false,heatmapActivity:'all'}},overlays=createMapOverlays(map);
  const {applyMapOverlays}=functions(['applyMapOverlays'],{map,overlays,overlayControls,overlayCatalog:null,state:{data:null,ready:false},processedHeatmap:undefined,notice:message=>assert.fail(message),basemapDisplayOverlays,routingBasemapProvider:()=>({id:'auto'})});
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

test('cached unfinished geometry stops animating on failure and resumes when requeued',async()=>{
  const {routeAttemptFeatures}=await import('../tools/route-review/route-display.mjs');
  const segment={id:'s',waypoints:[]},anchors=[[152,-28],[152.01,-28.01]],sources=new Map(),uploads=[],animation=[];
  for(const id of ['attempts','overrides','attempts-pending','attempts-provisional'])sources.set(id,{setData(){uploads.push(id);}});
  let result={status:'running',completedLegs:[]};
  const {renderAttemptGeometry}=functions(['renderAttemptGeometry'],{
    state:{ready:true,selected:'section:s',c:{},data:{recording:null}},currentEntry:()=>({segments:[segment]}),
    attempts:{result:()=>result},sectionEndpoints:()=>({start:anchors[0],end:anchors[1]}),attemptBeingEdited:()=>false,
    map:{getSource:id=>sources.get(id)},routeAttemptFeatures,attemptGeometrySnapshot:undefined,
    pendingRouteAnimation:{setPending:value=>animation.push(value)},
  });
  renderAttemptGeometry();assert.equal(animation.at(-1),true);assert.equal(uploads.length,4);
  result={...result,status:'budget-exceeded'};renderAttemptGeometry();
  assert.equal(animation.at(-1),false,'failure stops animation even without any provisional search geometry');
  assert.equal(uploads.length,4,'status-only updates retain the existing sources');
  result={...result,status:'queued'};renderAttemptGeometry();
  assert.equal(animation.at(-1),true);assert.equal(uploads.length,4);
});

test('live preview stays enabled without an obsolete display preference',()=>{
  const html=fs.readFileSync(require('node:path').join(__dirname,'../tools/route-review/index.html'),'utf8');
  assert.doesNotMatch(html,/id="live-search-preview"/);
  const calls=[];
  const {setLiveSearchPreview}=functions(['setLiveSearchPreview'],{attempts:{setSearchPreview:value=>calls.push(value)}});
  setLiveSearchPreview();assert.deepEqual(calls,[true]);
  assert.doesNotMatch(source,/localStorage.getItem\('qtopo-review-live-search-preview'/);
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

test('route GPX export is visible in the status header and refuses incomplete or failed leg previews',async()=>{
  const {routeWarningMessages,blockedRouteRanges}=await import('../tools/route-review/route-display.mjs');
  const html=fs.readFileSync(require('node:path').join(__dirname,'../tools/route-review/index.html'),'utf8');
  assert.equal((html.match(/id="export-attempt"/g)||[]).length,1);
  const button=html.indexOf('id="export-attempt"');
  assert.ok(button>html.indexOf('id="route-status"')&&button<html.indexOf('id="route-status-retry"'));
  assert.match(html.slice(button,html.indexOf('</button>',button)),/disabled><span id="route-status-spinner".*Export route GPX/);
  assert.ok(!html.includes('id="route-settings-jump"'));
  const start=source.indexOf("function proposedRouteSnapshot(){"),end=source.indexOf("\nlet openedAccountStudy",start);
  const control={},exports=[],s={id:'s',name:'Study',notes:'',waypoints:[]};let result={status:'running',completedLegs:[{status:'ok',points:[[1,2],[3,4]]}],provisionalLegs:[{points:[[3,4],[4,5]]}]};
  const deps={blockedRouteRanges,routeWarningMessages,$:()=>control,section:()=>s,attempts:{result:()=>result},state:{c:{id:'study',source:{title:'DEM'}},review:{routing:{}},data:{sample:()=>100}},
    satelliteRoutingEnabled:()=>false,sourceResolution:()=> '1 m DEM',routeGpx:route=>route.points,showExport:(...args)=>exports.push(args),notice:message=>assert.fail(message)};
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
  let persist;const {removeStudyFromBrowser,applyStudyDeletions}=functions(['forgetStudy','applyStudyDeletions','removeStudyFromBrowser','saveDeletedReviewWhenIdle'],{
    state,cache,deletedStudyIds,demoCopies:new Map(),localStorage,storageKey:'review-owner',
    globalThis:{requestIdleCallback:fn=>{persist=fn;}},
    costComparison:{forget(){}},releaseCopernicusInput(){},URL:{revokeObjectURL:url=>revoked.push(url)},draftReturnId:'removed',draftReturnReady:true,abort:{abort:()=>stopped.push('load')},coverage:{deactivate:()=>stopped.push('coverage')},attempts:{reset:()=>stopped.push('route')},recordedScores:{reset:()=>stopped.push('recorded-score')},waypointReorder:{cancel(){}},studyContextView:{clear(){}},
    processedHeatmap:{update:(_settings,context)=>{assert.deepEqual(context,{});stopped.push('processed');}},overlayControls:{value:{}},
    profileMarkers:[{remove:()=>stopped.push('profile')}],$:()=>({}),renderCaseOptions(){},save(){saved++;}});
  removeStudyFromBrowser('removed');
  assert.deepEqual(state.manifest.cases,[kept]);assert.deepEqual(state.review.cases,{kept:{notes:'Keep'}});assert.equal(saved,0);
  persist();assert.equal(saved,1);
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

test('study deletion restores unclipped basemap contours without reloading the map',async()=>{
  const {syncStudyContours}=await import('../tools/route-review/study-map.mjs');
  const full='study-base-contours',outside=full+'-outside-study';
  const layersById={
    [full]:{id:full,metadata:{'qtopo:study-contour':true,'qtopo:base-visibility':'visible'}},
    [outside]:{id:outside,metadata:{'qtopo:study-contour':true,'qtopo:base-visibility':'visible','qtopo:outside-contour':true}},
  };
  const visibility={[full]:'none',[outside]:'visible'};
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{});return controls.get(id);};
  const state={c:null,ready:false,applicationMode:'routing',manifest:{application:{qtopo:true},cases:[]},generation:4};
  let layers=0,options=0,manifestRefreshes=0;
  const {showEmptyStudy,refreshLibrary}=functions(['showEmptyStudy','refreshLibrary','renderEmptyStudyMessage'],{
    state,$,routeCorridor:{clear(){}},studyContextView:{clear:()=>assert.fail('already cleared')},renderStudyLoading(){},studyMap:{setOutside(){}},
    document:{body:{classList:{toggle(){}}}},visibleCases:()=>state.manifest.cases,
    renderCaseOptions(){options++;},syncApplicationLayers(){layers++;},refreshManifest:async()=>{manifestRefreshes++;},syncStudyContours,
    map:{getStyle:()=>assert.fail('Do not serialize the live map style'),setStyle:()=>assert.fail('Do not replace the live basemap'),
      getLayersOrder:()=>Object.keys(layersById),getLayer:id=>layersById[id],
      getLayoutProperty:id=>visibility[id],setLayoutProperty:(id,key,value)=>{assert.equal(key,'visibility');visibility[id]=value;}},
  });
  showEmptyStudy({retainBasemap:true,alreadyCleared:true});
  assert.equal(state.generation,4);
  assert.deepEqual(visibility,{[full]:'visible',[outside]:'none'});
  assert.equal(layers,1);assert.equal(options,1);
  assert.match($('empty-studies').textContent,/No studies/);
  state.manifest.cases=[{id:'remaining'}];
  await refreshLibrary();
  assert.equal(manifestRefreshes,1);assert.equal(layers,1);assert.equal(options,1);
  assert.match($('empty-studies').textContent,/Choose a study/);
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

test('automatic contour filters reveal fine lines on zoom and retain a manual choice on returning to a study',async()=>{
  const {contourIntervals,visibleContourInterval}=await import('../tools/route-review/core.mjs');
  const c={id:'ape',contourIntervalMetres:20,contourMinZoom:10,contourLevels:[{minZoom:10,intervalMetres:100},{minZoom:12,intervalMetres:20}]};
  const state={ready:true,c,data:{basemap:null},interval:'auto'},controls={'show-contours':{checked:true},'contour-controls':{},'contour-detail':{}},filters={},visibility={};let zoom=11;
  const buttons=['auto','1','5','10'].map(value=>({dataset:{interval:value},setAttribute(key,value){this[key]=value;}}));
  const contourPreferences={source:'dem',intervals:{ape:200}};
  const {contourDetail,renderContourIntervals}=functions(['contourDetail','renderContourIntervals'],{state,contourPreferences,contourIntervals,visibleContourInterval,$:id=>controls[id],
    document:{querySelectorAll:selector=>selector.includes(':not')?buttons.slice(1):buttons},syncStudyContours(){},
    map:{getZoom:()=>zoom,getLayer:()=>({}),setFilter:(id,value)=>filters[id]=value,setLayoutProperty:(id,_key,value)=>visibility[id]=value}});
  contourDetail();assert.equal(filters.contours[1][2],100);assert.match(controls['contour-detail'].textContent,/100 m/);
  zoom=12;contourDetail();assert.equal(filters.contours[1][2],20);assert.match(controls['contour-detail'].textContent,/20 m/);
  renderContourIntervals(c);assert.equal(state.interval,200);assert.equal(buttons[3]['aria-pressed'],'true');
  contourDetail();assert.equal(filters.contours[1][2],200);
  renderContourIntervals({...c,id:'another'});assert.equal(state.interval,'auto');assert.equal(buttons[0]['aria-pressed'],'true');
  renderContourIntervals(c);assert.equal(state.interval,200,'automatic defaults on another study do not overwrite an explicit manual interval');
  zoom=9;contourDetail();assert.equal(visibility.contours,'none');assert.match(controls['contour-detail'].textContent,/Zoom in/);
});

test('raster contour help explains baked lines while preparing and hides old detail during source changes',()=>{
  const controls={'show-contours':{checked:false},'contour-controls':{},'contour-detail':{}},state={ready:true,c:{display:{contours:{state:'building'}}},data:{basemap:{metadata:{'qtopo:raster-basemap':true}}},interval:'auto'};
  let ready=false;
  const {contourDetail}=functions(['contourDetail'],{state,$:id=>controls[id],map:{getZoom:()=>12,getLayer:()=>ready?{}:null,setLayoutProperty(){},setFilter(){}},visibleContourInterval:()=>20,syncStudyContours(){}});
  contourDetail();assert.match(controls['contour-detail'].textContent,/part of this map image/);assert.doesNotMatch(controls['contour-detail'].textContent,/no contour layers/);
  controls['show-contours'].checked=true;contourDetail();assert.match(controls['contour-detail'].textContent,/preparing/);assert.match(controls['contour-detail'].textContent,/Map-image contours remain visible/);
  state.c.display.contours.state='error';contourDetail();assert.match(controls['contour-detail'].textContent,/preparation failed/);assert.doesNotMatch(controls['contour-detail'].textContent,/no contour layers/);
  ready=true;contourDetail();assert.match(controls['contour-detail'].textContent,/20 m/);assert.match(controls['contour-detail'].textContent,/cannot be hidden/);
  state.basemapLoading=3;contourDetail();assert.equal(controls['contour-detail'].textContent,'');assert.equal(controls['contour-detail'].hidden,true);
  delete state.basemapLoading;state.ready=false;contourDetail();assert.equal(controls['contour-detail'].hidden,true);
});

test('Study DEM hillshade falls back during preparation and returns to the saved mode when its image arrives',async()=>{
  const {basemapDisplayOverlays}=await import('../public/preview.mjs');
  const overlayControls={value:{hillshade:'compute',hillshadeOpacity:.7}},updates=[],visibility=[];let relief;
  const map={getStyle:()=>({}),getLayer:id=>id==='relief'?relief:null,setLayoutProperty:(_id,_key,value)=>visibility.push(value),setPaintProperty(){}};
  const {applyMapOverlays}=functions(['applyMapOverlays'],{map,overlayControls,overlays:{update:async value=>updates.push(value)},overlayCatalog:null,state:{ready:true},processedHeatmap:null,
    basemapDisplayOverlays,routingBasemapProvider:()=>({id:'auto'}),notice:message=>assert.fail(message)});
  await applyMapOverlays();assert.equal(updates.at(-1).hillshade,'light');assert.equal(overlayControls.value.hillshade,'compute');
  relief={id:'relief'};await applyMapOverlays();assert.equal(updates.at(-1).hillshade,'off');assert.equal(visibility.at(-1),'visible');
  overlayControls.value.hillshade='off';await applyMapOverlays();assert.equal(updates.at(-1).hillshade,'off');assert.equal(visibility.at(-1),'none');
});

test('road heat exclusion uses routing roads in both views and never reveals the unmasked underlay',async()=>{
  const {heatmapInputKey}=await import('../public/heatmap-options.mjs');
  const {basemapDisplayOverlays}=await import('../public/preview.mjs');
  const routing={useHeatmap:true,useTrails:false,heatmapSource:'global',heatmapRevision:'',heatmapActivity:'run',heatmapProcessing:'original',heatmapExcludeRoads:true,heatmapRoadBufferMetres:30};
  const roads={type:'FeatureCollection',features:[]},heat={data:new Uint8Array(1)};
  const overlayControls={value:{heatmap:true,heatmapSource:'global',heatmapActivity:'run',heatmapView:'original',heatmapColor:'hot',heatmapOpacity:1}};
  const state={ready:true,c:makeCase(),review:{routing},data:{trailsStatus:'ready',trailsKey:routeInputHelpers.routingTrailRequest(routing).key,trails:roads,
    heatmapStatus:'ready',heatmapKey:heatmapInputKey(overlayControls.value),heatmap:heat}};
  const displays=[],overlays=[];
  const {applyMapOverlays}=functions(['applyMapOverlays'],{state,overlayControls,heatmapInputKey,basemapDisplayOverlays,caseDataKey:c=>c.id,
    map:{getStyle:()=>({}),getLayer:()=>null},overlayCatalog:null,routingBasemapProvider:()=>({id:'auto'}),notice:message=>assert.fail(message),
    processedHeatmap:{update:(value,options)=>displays.push({value,options})},overlays:{update:async value=>overlays.push(value)}});
  for(const view of ['original','processed']) {
    overlayControls.value.heatmapView=view;routing.heatmapProcessing=view;await applyMapOverlays();
    assert.equal(displays.at(-1).options.heat,heat);assert.equal(displays.at(-1).options.roadFilter.roads,roads);
    assert.equal(displays.at(-1).options.roadFilter.bufferMetres,30);assert.equal(overlays.at(-1).heatmap,false);
  }
  state.data.trailsStatus='loading';overlayControls.value.heatmapView='original';routing.heatmapProcessing='original';await applyMapOverlays();
  assert.equal(displays.at(-1).options.roadFilter.roads,null);assert.equal(overlays.at(-1).heatmap,false,'pending roads cannot flash unfiltered heat');
  state.data.trailsStatus='ready';state.data.trailsKey='obsolete';await applyMapOverlays();
  assert.equal(displays.at(-1).options.roadFilter.roads,null,'roads from another input cannot mask the current heat');
  routing.heatmapExcludeRoads=false;await applyMapOverlays();
  assert.equal(displays.at(-1).options.roadFilter,null);assert.equal(overlays.at(-1).heatmap,true,'unticking restores the normal Original source');
  const before=structuredClone(routing);overlayControls.value.heatmapColor='gray';overlayControls.value.heatmapOpacity=.4;await applyMapOverlays();
  assert.deepEqual(routing,before,'display controls never mutate routing settings');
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
    line:(coordinates,properties)=>feature({type:'LineString',coordinates},properties),ROUTE_COLORS:{trail:'#123',heatmap:'#234',bushbash:'#345','anchor-escape':'#c76516',blocked:'#d21e29'},OVERRIDE_COLOR:'#456',PENDING_ROUTE_COLOR:'#7550b3',GPX_SECTION_COLOR:'#c3356a'});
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
    sha256Hex(){markHashStarted();return deferDigest?new Promise(resolve=>{resolveDigest=resolve;}):Promise.resolve('00'.repeat(32));},
    reviewPath:value=>value,caseAssetBase:c=>`/data/${c.id}`,caseDataKey:c=>`${c.id}@${c.assetRevision}`,
    isEndpointCase:()=>true,loadBasemap:()=>basemapPromise,cache,elevationSampler:()=>()=>0,
    findRecordedSummits:()=>[],globalThis:{crossOriginIsolated:true},
    SharedArrayBuffer:function(bytes){allocations.push(bytes);return new SharedArrayBuffer(bytes);},
  });
  return {c,controller,cache,allocations,cachedData,basemapPromise,hashStarted,
    load:()=>loadData(c,controller.signal,{basemapPromise}),
    finishDigest:()=>resolveDigest('00'.repeat(32)),finishBasemap:()=>resolveBasemap({name:'Late map'}),};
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
  const {basemapOverlaySettings,basemapDisplayOverlays,applyBasemapRegionView}=await import('../public/preview.mjs');
  const {withRasterHillshade}=await import('../public/map-overlays.mjs');
  const {composeReviewStyle}=await import('../tools/route-review/study-map.mjs');
  const start=source.indexOf("$('routing-basemap').onchange=async()=>{"),end=source.indexOf('\nfunction renderBasemapCopyButtons(',start);
  assert.ok(start>=0&&end>start);
  const select={value:''},sourceSelect={value:'auto'},detail={textContent:'Old basemap guidance',hidden:false},loads=new Map(),styles=[],styleLoads=[],notices=[],state={generation:1,ready:true,c:{},data:{}};
  let nextStyleLoaded,applied=0,detailRefreshes=0;
  const overlayControls={value:{hillshade:'compute',hillshadeOpacity:.23,heatmap:true,heatmapColor:'purple'},set(value){this.value={...value};}},saved=[];
  const map={getCenter:()=>({lng:152,lat:-28}),getStyle:()=>({version:8,sources:{'study-context':{type:'geojson',data:{type:'FeatureCollection',features:[]}}},layers:[{id:'study-context-line',type:'line',source:'study-context'}]}),once(_event,callback){nextStyleLoaded=callback;},
    setStyle(style){styles.push(style);styleLoads.push(nextStyleLoaded);if(!deferStyles)nextStyleLoaded?.();}};
  const deps={$:id=>id==='routing-map-source'?sourceSelect:id==='contour-detail'?detail:select,renderBasemapCopyButtons(){},state,map,studyEditor:{previewing:false},overlayGeneration:0,
    overlayCatalog:{profiles},overlayControls,basemapOverlaySettings,basemapDisplayOverlays,withRasterHillshade,applyBasemapRegionView,composeReviewStyle,routingBasemapProvider:()=>({id:sourceSelect.value}),localStorage:{setItem:(key,value)=>saved.push([key,key==='qtopo-review-overlays'?JSON.parse(value):value])},
    loadBasemap:()=>new Promise((resolve,reject)=>loads.set(sourceSelect.value==='auto'?select.value:sourceSelect.value,{resolve,reject})),
    caseStyle:(_case,data)=>data.basemap,applyLayers(){applied++;},contourDetail(){detailRefreshes++;},notice:message=>notices.push(message)};
  new Function(...Object.keys(deps),source.slice(start,end))(...Object.values(deps));
  return {state,select,sourceSelect,detail,loads,styles,styleLoads,notices,overlayControls,saved,get applied(){return applied;},get detailRefreshes(){return detailRefreshes;},change(value){select.value=value;return select.onchange();},changeSource(value){sourceSelect.value=value;return sourceSelect.onchange();}};
}

test('late basemap responses cannot replace the newest selection or disagree with its copy menu',async()=>{
  const h=await basemapSelectionHarness(),first=h.change('first'),second=h.change('second');
  h.loads.get('second').resolve({name:'second'});await second;
  h.loads.get('first').resolve({name:'first'});await first;
  assert.equal(h.select.value,'second');assert.equal(h.state.data.basemap.name,'second');
  assert.deepEqual(h.styles,[{name:'second'}]);assert.equal(h.applied,1);assert.deepEqual(h.notices,[]);
});

test('switching routing sources while terrain loads retains study context and rejects the older source response',async()=>{
  const h=await basemapSelectionHarness();h.state.ready=false;
  const first=h.changeSource('canada'),second=h.changeSource('world');
  h.loads.get('world').resolve({version:8,sources:{},layers:[{id:'world',type:'background'}]});await second;
  h.loads.get('canada').resolve({version:8,sources:{},layers:[{id:'canada',type:'background'}]});await first;
  assert.equal(h.sourceSelect.value,'world');assert.equal(h.styles.length,1);
  assert.ok(h.styles[0].layers.some(layer=>layer.id==='study-context-line'));
  assert.ok(h.styles[0].layers.some(layer=>layer.id==='study-base-world'));
  assert.equal(h.saved.filter(([key])=>key==='qtopo-review-map-source').at(-1)[1],'world');
  assert.equal(h.state.ready,false);assert.deepEqual(h.notices,[]);
});

test('an obsolete basemap failure cannot overwrite the current map status',async()=>{
  const h=await basemapSelectionHarness(),first=h.change('first'),second=h.change('second');
  h.loads.get('second').resolve({name:'second'});await second;
  h.loads.get('first').reject(new Error('Old profile failed'));await first;
  assert.equal(h.state.data.basemap.name,'second');assert.deepEqual(h.notices,[]);
});

test('an older style-load completion cannot apply layers while a newer basemap is pending',async()=>{
  const h=await basemapSelectionHarness({deferStyles:true}),first=h.change('first');
  assert.equal(h.detail.hidden,true);assert.equal(h.detail.textContent,'');assert.ok(h.state.basemapLoading);
  h.loads.get('first').resolve({name:'first'});await new Promise(resolve=>setImmediate(resolve));
  const second=h.change('second');h.loads.get('second').resolve({name:'second'});
  await new Promise(resolve=>setImmediate(resolve));
  h.styleLoads[0]();await first;assert.equal(h.applied,0);assert.equal(h.detailRefreshes,0);assert.ok(h.state.basemapLoading);
  h.styleLoads[1]();await second;assert.equal(h.applied,1);assert.equal(h.state.data.basemap.name,'second');
  assert.equal(h.detailRefreshes,1);assert.equal(h.state.basemapLoading,false);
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

test('Map layers shares Strava inputs with routing while display-only edits do not recalculate',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {heatmapInputKey,heatmapProcessingForSource}=await import('../tools/route-review/heatmap-options.mjs');
  const {copernicusInputSettings,satelliteRoutingEnabled}=await import('../public/routing-input.mjs');
  const state={ready:true,review:{routing:routingSettings({...routingSettings(),useHeatmap:true})}};
  let saves=0,searches=0,draws=0;
  const {routingOverlayChanged}=functions(['routingOverlayChanged','comparisonModel'],{state,heatmapInputKey,heatmapProcessingForSource,routingSettings,copernicusInputSettings,satelliteRoutingEnabled,
    environmentSelectionKey:JSON.stringify(copernicusInputSettings({})),localStorage:{setItem(){}},save(){saves++;},renderWeightControls(){},renderRoutingEnvironmentStatus(){},
    applyMapOverlays(){draws++;},updateAttempts(){searches++;},renderAttempts(){}});
  const display={heatmap:false,heatmapSource:'global',heatmapRevision:'',heatmapActivity:'all',heatmapColor:'orange',heatmapOpacity:.4,heatmapView:'processed'};
  routingOverlayChanged(display);assert.equal(searches,0);assert.equal(state.review.routing.useHeatmap,true);
  routingOverlayChanged({...display,heatmapActivity:'ride'});assert.equal(searches,1);assert.equal(state.review.routing.heatmapActivity,'ride');
  routingOverlayChanged({...display,heatmapActivity:'ride',heatmap:true,heatmapOpacity:.7});assert.equal(searches,1);assert.equal(draws,3);assert.equal(saves,1);
  const original={...display,heatmapActivity:'ride',heatmapView:'original'};
  routingOverlayChanged(original);assert.equal(searches,2);assert.equal(saves,2);assert.equal(state.review.routing.heatmapProcessing,'original');
  routingOverlayChanged({...original,heatmapColor:'purple',heatmapOpacity:.2});assert.equal(searches,2);assert.equal(saves,2,'styling never changes routing input');
  routingOverlayChanged({...original,heatmapView:'processed'});assert.equal(searches,3);assert.equal(state.review.routing.heatmapProcessing,'processed');
  routingOverlayChanged({...original,heatmapView:'processed'});assert.equal(searches,3,'the same input does not repeat the search');
  const v20={...original,heatmapSource:'global-v20'};
  routingOverlayChanged(v20);assert.equal(searches,4);assert.equal(state.review.routing.heatmapProcessing,'original');
  routingOverlayChanged({...v20,heatmapView:'processed'});
  routingOverlayChanged({...v20,heatmapView:'original'});
  assert.equal(searches,4,'switching the curve-adjusted v20 display must not reroute');
  assert.equal(saves,4);
  routingOverlayChanged({...original,heatmapView:'processed'});assert.equal(searches,5);assert.equal(state.review.routing.heatmapProcessing,'processed','v19 still accepts Processed');
  routingOverlayChanged({...original,heatmapView:'processed'}, {heatmapGroup:'off'});
  assert.equal(state.review.routing.useHeatmap,false,'the explicit Strava Off button disables routing too');
  assert.equal(searches,6);
  routingOverlayChanged({...original,heatmapView:'processed'}, {heatmapGroup:'off'});
  assert.equal(searches,6,'selecting Off again does not repeat routing');

});

test('reenabling a routing consideration shows its evidence again without changing its saved weight',async()=>{
  const {excludeUnavailableConsiderations}=await import('../tools/route-review/routing-considerations.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {routingOverlaySettings,visibleRoutingHeatmap}=await import('../tools/route-review/routing-mode.mjs');
  const state={review:{routing:routingSettings({...routingSettings(),useTrails:false})}},evidenceDisplay={satelliteWater:false,vegetation:false,trails:false};
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,{});return controls.get(id);};
  const overlayControls={value:{heatmap:false},set(value){this.value=value;}};
  const {applyRoutingSettings}=functions(['applyRoutingSettings','showRoutingHeatmap'],{state,evidenceDisplay,$,routingSettings,routingOverlaySettings,visibleRoutingHeatmap,overlayControls,
    excludeUnavailableConsiderations,routingConsiderationAvailability:()=>({}),
    localStorage:{setItem(){}},document:{addEventListener(){}},save(){},renderWeightControls(){},renderAttempts(){},updateAttempts(){},applyMapOverlays(){}});
  applyRoutingSettings({...state.review.routing,useCopernicusWater:true,useVegetation:true,useTrails:true});
  assert.deepEqual(evidenceDisplay,{satelliteWater:true,vegetation:true,trails:true});assert.equal(state.review.routing.weights.copernicusWater,100);
});

test('study availability switches off absent layers once, preserving pending and failed downloads and valid empty coverage',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {excludeUnavailableConsiderations}=await import('../tools/route-review/routing-considerations.mjs');
  const state={manifest:{application:{qtopo:true}},c:{water:{}},data:{routingProviderKnown:true,routingProvider:'qld',vegetationStatus:'error'},
    review:{routing:{...routingSettings(),useGlaciers:true,useVegetation:true,useCopernicusVegetation:true}}};
  const satellite={id:'copernicus',available:false,acquisitionUrl:'/configured-service',routingEnvironment:{available:false}};
  const overlayCatalog={satelliteSources:[satellite]},warnings=[];let saves=0;
  const view=functions(['routingConsiderationAvailability','enforceRoutingAvailability'],{state,overlayCatalog,excludeUnavailableConsiderations,
    save(){saves++;},notice(...args){warnings.push(args);}});
  assert.equal(view.enforceRoutingAvailability(),true);
  assert.equal(state.review.routing.useGlaciers,false);assert.equal(state.review.routing.weights.glaciers,1);
  assert.equal(state.review.routing.useVegetation,true,'a vegetation download failure can be retried');
  assert.equal(state.review.routing.useCopernicusVegetation,true,'a configured service with failed discovery can be retried');
  assert.match(warnings[0][0],/Glaciers switched off/);assert.deepEqual(warnings[0].slice(1),[false,true],'brief warning, not a study error');
  assert.equal(view.enforceRoutingAvailability(),false);assert.equal(saves,1);assert.equal(warnings.length,1,'ordinary redraws do not repeat the notice');
  for(const reason of ['pending','refreshFailed']) {
    satellite[reason]=true;delete satellite.acquisitionUrl;
    assert.equal(view.enforceRoutingAvailability(),false);delete satellite[reason];
  }
  assert.equal(view.enforceRoutingAvailability(),true);assert.equal(state.review.routing.useCopernicusVegetation,false,'an unconfigured service is turned off');
  state.c.glaciers={};state.data.glaciers={type:'FeatureCollection',features:[]};state.review.routing.useGlaciers=true;
  assert.equal(view.enforceRoutingAvailability(),false,'prepared empty glacier coverage is valid');
  state.data.routingProvider=null;
  assert.equal(view.enforceRoutingAvailability(),true);assert.equal(state.review.routing.useVegetation,false);assert.equal(state.review.routing.useTrails,false);
});

test('changing road inclusion reloads mapped inputs and ignores an older in-flight response',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const data={preferenceRevision:0},state={c:{bounds:[0,0,1,1]},data,ready:true,review:{routing:routingSettings({...routingSettings(),useIntermittentWater:false,useWater:false})},manifest:{application:{qtopo:true}}};
  const requests=[],finish=[];
  const {loadRoutePreferences}=functions(['loadRoutePreferences'],{state,heatmapInputKey:()=> 'heatmap',studyCacheFetch:()=>async url=>{assert.match(url,/\/api\/routing\/region/);return {ok:true,json:async()=>({provider:'qld'})};},fetchTrails:(_b,_p,options)=>{requests.push(options);return new Promise(resolve=>finish.push(resolve));},
    fetchVegetation:()=>assert.fail('vegetation is off'),loadCopernicusInput(){},copernicusInputSettings:()=>({}),overlayControls:{value:{}},overlayCatalog:{satelliteSources:[]},overlayCatalogFailed:false,
    preferenceMessage:()=>'',renderWeightControls(){},updateAttempts(){},renderAttempts(){}});
  loadRoutePreferences();await new Promise(r=>setImmediate(r));assert.equal(requests[0].includeRoads,false);
  state.review.routing.includeRoads=true;loadRoutePreferences();await new Promise(r=>setImmediate(r));assert.equal(requests[1].includeRoads,true);
  finish[0]({type:'FeatureCollection',features:[]});await new Promise(r=>setImmediate(r));assert.equal(data.trailsStatus,'loading');assert.equal(data.trails,undefined);
  const roads={type:'FeatureCollection',features:[{properties:{kind:'road'}}]};finish[1](roads);await new Promise(r=>setImmediate(r));assert.equal(data.trailsStatus,'ready');assert.equal(data.trails,roads);
  state.review.routing.trailVegetationPercent=75;loadRoutePreferences();assert.equal(requests.length,2,'cost adjustments reuse the current mapped input');
});

test('Strava road exclusion loads complete road context without trail routing and waits on failures',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const bounds=[152.7,-28.30,152.71,-28.29],data={preferenceRevision:0,heatmapKey:'heatmap',heatmapStatus:'ready'};
  const state={c:{bounds},data,ready:true,review:{routing:routingSettings({...routingSettings(),useTrails:false,includeRoads:false,useIntermittentWater:false,useWater:false,useHeatmap:true,heatmapExcludeRoads:true})},manifest:{application:{qtopo:true}}};
  const requests=[];let finish,reject;
  const view=functions(['loadRoutePreferences','preferenceMessage'],{state,heatmapInputKey:()=> 'heatmap',studyCacheFetch:()=>async url=>{assert.match(url,/\/api\/routing\/region/);return {ok:true,json:async()=>({provider:'qld'})};},fetchTrails:(bounds,provider,options)=>{requests.push({bounds,provider,options});return new Promise((resolve,fail)=>{finish=resolve;reject=fail;});},
    fetchVegetation:()=>assert.fail('vegetation is off'),loadCopernicusInput(){},copernicusInputSettings:()=>({}),satelliteRoutingEnabled:()=>false,overlayControls:{value:{}},overlayCatalog:{satelliteSources:[]},overlayCatalogFailed:false,
    renderWeightControls(){},updateAttempts(){},renderAttempts(){}});
  assert.equal(view.loadRoutePreferences(),false);assert.match(view.preferenceMessage(),/Loading mapped trails and roads/i);
  await new Promise(r=>setImmediate(r));assert.equal(requests.length,1);
  assert.equal(requests[0].options.includeRoads,true);assert.equal(requests[0].options.roadExclusion,true);
  assert.deepEqual(requests[0].bounds,routeInputHelpers.heatmapRoadBounds(bounds));
  reject(new Error('Road source unavailable'));await new Promise(r=>setImmediate(r));
  assert.equal(data.trailsStatus,'error');assert.match(view.preferenceMessage(),/Road source unavailable/);assert.equal(view.loadRoutePreferences(),false);
  data.trailsStatus=undefined;view.loadRoutePreferences();await new Promise(r=>setImmediate(r));
  const empty={type:'FeatureCollection',features:[]};finish(empty);await new Promise(r=>setImmediate(r));
  assert.equal(view.loadRoutePreferences(),true);assert.equal(data.trails,empty);
  state.review.routing.heatmapRoadBufferMetres=100;assert.equal(view.loadRoutePreferences(),true);assert.equal(requests.length,2,'buffer edits reuse the full heat footprint and maximum road margin');
  assert.equal(state.review.routing.useTrails,false);assert.equal(state.review.routing.includeRoads,false);
  state.review.routing.heatmapExcludeRoads=false;assert.equal(view.loadRoutePreferences(),true);assert.equal(requests.length,2);
});

test('navigation bypasses study fitting while explicit study selection still fits, and drafting shares unrestricted camera zoom',()=>{
  assert.match(source,/if\(!preserveCamera\)fitBounds\(/);
  assert.match(source,/selectCase\(first.id,\{preserveCamera:!!state.initialCamera\}\)/);
  assert.match(source,/maxZoom:24,minZoom:0/);
  const draft=fs.readFileSync(require('node:path').join(__dirname,'../tools/route-review/study-map.mjs'),'utf8');
  assert.doesNotMatch(draft,/set(?:Min|Max)Zoom\(/,'starting a draft must not clamp the inherited camera');
});

test('the master eye cannot hide heat an active route uses and still restores display-only heat',()=>{
  const layers=new Map([['strava-heatmap',{visibility:'visible'}],['strava-processed',{visibility:'visible'}]]),evidenceDisplay={all:false},changes=[];
  const map={getLayer:id=>layers.get(id),getLayoutProperty:(id,key)=>layers.get(id)[key],setLayoutProperty(id,key,value){changes.push(id);layers.get(id)[key]=value;}};
  const state={applicationMode:'routing',review:{routing:{useHeatmap:false}}};
  const {syncRoutingOverlayVisibility}=functions(['syncRoutingOverlayVisibility'],{map,state,evidenceDisplay});
  syncRoutingOverlayVisibility();assert.ok([...layers.values()].every(l=>l.visibility==='none'));
  syncRoutingOverlayVisibility();assert.equal(changes.length,2,'unchanged visibility cannot restart rendering');
  state.review.routing.useHeatmap=true;syncRoutingOverlayVisibility();assert.ok([...layers.values()].every(l=>l.visibility==='visible'));
  state.review.routing.useHeatmap=false;syncRoutingOverlayVisibility();assert.ok([...layers.values()].every(l=>l.visibility==='none'));
  evidenceDisplay.all=true;syncRoutingOverlayVisibility();assert.ok([...layers.values()].every(l=>l.visibility==='visible'));
});

test('stream routing waits for its own inputs and reuses complete empty coverage when weights change',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const data={preferenceRevision:0},state={c:{bounds:[0,0,1,1]},data,ready:true,review:{routing:routingSettings({...routingSettings(),useTrails:false,useIntermittentWater:false,useWater:false,useStreamCrossings:true})},manifest:{application:{qtopo:true}}};
  const requests=[];let finish;
  const {loadRoutePreferences,preferenceMessage}=functions(['loadRoutePreferences','preferenceMessage'],{state,heatmapInputKey:()=> 'heatmap',studyCacheFetch:()=>async url=>{assert.match(url,/\/api\/routing\/region/);return {ok:true,json:async()=>({provider:'qld'})};},fetchStreams:(bounds,provider)=>{requests.push({bounds,provider});return new Promise(resolve=>{finish=resolve;});},
    fetchTrails:()=>assert.fail('trails are off'),fetchVegetation:()=>assert.fail('vegetation is off'),loadCopernicusInput(){},copernicusInputSettings:()=>({}),satelliteRoutingEnabled:()=>false,overlayControls:{value:{}},overlayCatalog:{satelliteSources:[]},overlayCatalogFailed:false,
    renderWeightControls(){},updateAttempts(){},renderAttempts(){}});
  assert.equal(loadRoutePreferences(),false);assert.match(preferenceMessage(),/Loading mapped streams/i);
  await new Promise(r=>setImmediate(r));assert.equal(requests.length,1);assert.equal(requests[0].provider,'qld');
  finish({type:'FeatureCollection',features:[]});await new Promise(r=>setImmediate(r));
  assert.equal(data.streamsStatus,'ready');assert.equal(preferenceMessage(),'');assert.equal(loadRoutePreferences(),true);
  state.review.routing.weights.streamCrossings=800;assert.equal(loadRoutePreferences(),true);assert.equal(requests.length,1);
});


test('Map entry opens a blank study without selecting or downloading the previously saved study',async()=>{
  const tail=source.slice(source.indexOf("  await mapReady;"),source.lastIndexOf('\n}\nstart().catch'));
  const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
  const state={applicationMode:'routing',newStudyFromMap:true,manifest:{cases:[{id:'previous'}],application:{qtopo:true}}},events=[];
  let readyJobs;
  const jobs=new Promise(resolve=>{readyJobs=resolve;});
  const deps={state,initialMap:null,initialStudy:null,routingHelp:{enter(){}},mapReady:Promise.resolve(),syncApplicationControls(){},$:()=>({}),map:{once:(_event,fn)=>fn()},localStorage:{getItem:()=> 'previous'},visibleCases:()=>state.manifest.cases,save(){},
    showEmptyStudy(){events.push('empty');},selectCase(){assert.fail('No saved-study download on Map entry');},
    location:new URL('https://map.example/routing/?new=1&view=152,-28,12,0,0'),history:{replaceState(_state,_title,url){events.push(url);}},
    studyMap:{refreshBasemap(){events.push('style');return new Promise(()=>{});}},
    studyEditor:{active:false,start(){events.push('jobs');return jobs;},open(){this.active=true;events.push('draft');}}};
  const start=new AsyncFunction(...Object.keys(deps),tail)(...Object.values(deps));
  await new Promise(resolve=>setImmediate(resolve));
  try{assert.deepEqual(events,['jobs','empty','draft','style'],'draft is visible even while jobs and the basemap are both pending');}
  finally{readyJobs();await start;}
  assert.deepEqual(events,['jobs','empty','draft','style','/routing/?view=152%2C-28%2C12%2C0%2C0']);
  assert.equal(state.newStudyFromMap,true,'Cancel retains its return-to-Map destination after consuming the entry URL');
});

test('new-study library refresh never auto-opens the saved study before the draft is active',async()=>{
  const state={newStudyFromMap:true},calls=[];
  const {refreshLibrary}=functions(['refreshLibrary'],{state,studyEditor:{previewing:false},refreshManifest:async()=>calls.push('refresh'),
    visibleCases:()=>[{id:'previous'}],$:()=>({}),selectCase:()=>assert.fail('Saved study must not open'),showEmptyStudy:()=>assert.fail('Entry opens its own blank view')});
  await refreshLibrary();assert.deepEqual(calls,['refresh']);
});

test('Cancel from a Map-entered draft uses shared navigation without restoring old study context',async()=>{
  const state={newStudyFromMap:true},modes=[];
  const {endStudyDraft}=functions(['endStudyDraft'],{state,studyMap:{end:async options=>modes.push(options)},applicationNavigation:{navigate:async mode=>modes.push(mode)}});
  await endStudyDraft({cancelled:true});assert.deepEqual(modes,[{restore:false},'map']);
});

test('shared mode changes preserve loaded study data and camera, and Map-to-Routing opens a blank draft',async()=>{
  const data={sample:'loaded DEM',satellite:'computed raster'},state={applicationMode:'routing',ready:true,data},calls=[];
  const editor={previewing:false,async open(){this.previewing=true;calls.push('new draft');},async close(options){this.previewing=false;calls.push(['close',options]);}};
  const {setApplicationMode}=functions(['setApplicationMode'],{state,applyBasemapRegionView(){},routingBasemapProvider:()=>null,routingHelp:{enter(){}},map:{getCanvas:()=>({style:{}})},applyMapOverlays(){},studyEditor:editor,sidebarTabs:{active:'routing'},
    routingLayout:{openProfile:()=>calls.push('open profile')},
    studyMap:{setOutside:(...args)=>calls.push(['outside',...args])},studyContextView:{clear(){}},profileMarkers:[],pendingRouteAnimation:{setPending(){}},
    syncApplicationControls:()=>calls.push('controls'),location:new URL('https://map.example/routing/?new=1'),history:{replaceState(){}},
    document:{body:{classList:{toggle:()=>{}}}},
    applyLayers:()=>calls.push('layers'),renderRoutes:()=>calls.push('routes'),updateAttempts(){}});
  await setApplicationMode('map');assert.equal(state.data,data);assert.equal(state.ready,true);assert.equal(state.applicationMode,'map');
  assert.equal(calls.includes('new draft'),false);
  assert.equal(calls.includes('open profile'),false,'Map does not reopen the profile');
  await setApplicationMode('routing',{newStudy:true});assert.equal(state.data,data);assert.equal(state.newStudyFromMap,true);
  assert.equal(calls.filter(call=>call==='new draft').length,1);
  assert.equal(calls.filter(call=>call==='open profile').length,1,'entering Routing reopens the profile');
  await setApplicationMode('map');assert.deepEqual(calls.find(call=>Array.isArray(call)&&call[0]==='close'),['close',{restore:false}]);
});

test('mode visibility keeps routing sources and imagery alive while hiding routes, water and draft layers',()=>{
  const state={applicationMode:'map',ready:true},studyEditor={previewing:false},modeHiddenLayers=new Map();
  const layers=[{id:'base',source:'study-base-world'},{id:'imagery',source:'satellite'},{id:'attempts',source:'attempts'},
    {id:'routing-evidence-satelliteVegetation',source:'routing-evidence-satelliteVegetation'},{id:'water-fill',source:'water'},
    {id:'study-draft-line',source:'study-draft'},{id:'waypoints',source:'waypoints'},{id:'waypoint-labels',source:'waypoints'},{id:'ends',source:'ends'}];
  const visibility=new Map(layers.map(layer=>[layer.id,'visible'])),sources={base:{},imagery:{},attempts:{}};
  const map={getLayersOrder:()=>layers.map(l=>l.id),getLayer:id=>layers.find(l=>l.id===id),
    getStyle:()=>assert.fail('Mode changes should not serialize GeoJSON or the basemap style'),
    getLayoutProperty:id=>visibility.get(id),setLayoutProperty:(id,_name,value)=>visibility.set(id,value)};
  const routingModeSources=new Set(['attempts','water','waypoints','ends']);
  const {syncApplicationLayers}=functions(['syncApplicationLayers'],{state,studyEditor,map,modeHiddenLayers,routingModeSources});
  syncApplicationLayers();assert.equal(visibility.get('base'),'visible');assert.equal(visibility.get('imagery'),'visible');
  for(const id of ['attempts','routing-evidence-satelliteVegetation','water-fill','study-draft-line'])assert.equal(visibility.get(id),'none');
  state.applicationMode='routing';syncApplicationLayers();assert.equal(visibility.get('attempts'),'visible');assert.equal(visibility.get('study-draft-line'),'none');
  studyEditor.previewing=true;state.ready=false;syncApplicationLayers();assert.equal(visibility.get('attempts'),'none');assert.equal(visibility.get('study-draft-line'),'visible');
  for(const id of ['waypoints','waypoint-labels','ends'])assert.equal(visibility.get(id),'none','new drafts do not show old route pins');
  studyEditor.editingArea=true;syncApplicationLayers();
  for(const id of ['waypoints','waypoint-labels','ends'])assert.equal(visibility.get(id),'visible','terrain area edits retain route pins');
  assert.equal(visibility.get('attempts'),'none');
  assert.deepEqual(sources,{base:{},imagery:{},attempts:{}},'mode changes only touched visibility');
});


test('published Map profiles preserve selection and only relevant changes rebuild its basemap',()=>{
  const original={id:'default',name:'Default',contourRevision:'nsw-a',relief:{canada:{revision:'ca-a'}}};
  const overlayCatalog={profiles:[original]},control={value:'default',replaceChildren(...options){this.options=options;}},state={applicationMode:'map'};
  let changes=0,overlayUpdates=0;control.onchange=()=>changes++;
  const baseStyles=new Map([['default/canada',{}]]);
  const {adoptMapProfiles}=functions(['adoptMapProfiles'],{overlayCatalog,state,$:()=>control,routingBasemapProvider:()=>({id:'canada'}),
    Option:class {constructor(label,value){this.value=value;}},isBasemap:()=>true,isCopyOnlyBasemap:()=>false,baseStyles,
    renderBasemapCopyButtons(){},applyMapOverlays:()=>overlayUpdates++});
  adoptMapProfiles([{...original,contourRevision:'nsw-b'},{id:'new-map',name:'New map'}]);
  assert.equal(changes,0,'an unrelated NSW publication does not redraw Canada');assert.equal(control.value,'default');assert.equal(control.options.length,2);
  const changed={...original,relief:{canada:{revision:'ca-b'}}};adoptMapProfiles([changed]);
  assert.equal(changes,1);assert.equal(baseStyles.has('default/canada'),false);
  adoptMapProfiles([changed]);assert.equal(changes,1,'unchanged polls keep existing tiles');assert.equal(overlayUpdates,2);
});

test('intermittent-water inputs gate routing independently, retain empty coverage and recover from transient errors',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {excludeUnavailableConsiderations}=await import('../tools/route-review/routing-considerations.mjs');
  const data={preferenceRevision:0,cacheBytes:0},state={c:{water:{},bounds:[0,0,1,1]},data,ready:true,review:{routing:routingSettings({...routingSettings(),useTrails:false})},manifest:{application:{qtopo:true}}};
  const requests=[],warnings=[];let finish,fail,trims=0;
  const view=functions(['loadRoutePreferences','preferenceMessage','routingConsiderationAvailability','enforceRoutingAvailability'],{state,heatmapInputKey:()=> 'heatmap',studyCacheFetch:()=>async url=>{assert.match(url,/\/api\/routing\/region/);return {ok:true,json:async()=>({provider:'canada'})};},loadOptionalIntermittentWater:(bounds,provider)=>{requests.push({bounds,provider});return new Promise((resolve,reject)=>{finish=resolve;fail=reject;});},
    fetchTrails:()=>assert.fail('trails are off'),fetchVegetation:()=>assert.fail('vegetation is off'),loadCopernicusInput(){},copernicusInputSettings:()=>({}),satelliteRoutingEnabled:()=>false,overlayControls:{value:{}},overlayCatalog:{satelliteSources:[]},overlayCatalogFailed:false,
    excludeUnavailableConsiderations,save(){},notice:message=>warnings.push(message),trimDataCache(){trims++;},renderWeightControls(){},updateAttempts(){},renderAttempts(){}});
  assert.equal(view.loadRoutePreferences(),false);assert.match(view.preferenceMessage(),/Loading wetlands & tidal areas/i);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(requests[0].provider,'canada');
  fail(new Error('Temporary download failure'));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(view.enforceRoutingAvailability(),false,'a failed download is not unsupported data');assert.equal(state.review.routing.useIntermittentWater,true);
  assert.equal(view.loadRoutePreferences(),false);assert.match(view.preferenceMessage(),/Temporary download failure/);
  data.intermittentWaterStatus=undefined;view.loadRoutePreferences();await new Promise(resolve=>setImmediate(resolve));
  finish({type:'FeatureCollection',features:[],cacheBytes:40});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(data.intermittentWaterStatus,'ready');assert.equal(data.cacheBytes,40);assert.equal(trims,1,'late polygon completion enforces the retained-study memory budget');assert.equal(view.loadRoutePreferences(),true);
  state.review.routing.weights.intermittentWater=45;state.review.routing.intermittentWaterBufferMeters=50;
  assert.equal(view.loadRoutePreferences(),true);assert.equal(requests.length,2,'weights and margins reuse source coverage');
  data.routingProvider='qld';assert.equal(view.enforceRoutingAvailability(),false);assert.equal(state.review.routing.useIntermittentWater,true);
  data.routingProvider='nsw';assert.equal(view.routingConsiderationAvailability().vegetation.available,false);assert.equal(view.routingConsiderationAvailability().intermittentWater.available,true);
  data.routingProvider='vic';assert.equal(view.enforceRoutingAvailability(),false);assert.equal(state.review.routing.useIntermittentWater,true);
  data.routingProvider=null;assert.equal(view.enforceRoutingAvailability(),true);assert.equal(state.review.routing.useIntermittentWater,false);assert.match(warnings.at(-1),/Wetlands.*switched off/i);
});

test('route-ready labels do not advertise intermittent water without verified available inputs',async()=>{
  const {routeWarningMessages,routeAnchorMessage}=await import('../tools/route-review/route-display.mjs');
  const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{classList:{toggle(){}},setAttribute(){}});return nodes.get(id);};
  const state={ready:true,c:{id:'study'},data:{},review:{routing:{}}};
  const {renderRouteStatus}=functions(['renderRouteStatus'],{routeWarningMessages,routeAnchorMessage,state,$,preferenceMessage:()=>'',satelliteRoutingEnabled:()=>false,routingMode:()=>({label:'Terrain only'}),section:()=>null,attemptBeingEdited:()=>false,routeSearchProgress:()=>null});
  const result={status:'ok',metrics:{length:1000,cost:1000},assumptions:{intermittentWater:{enabled:true,available:false}}};
  renderRouteStatus(result,false);assert.doesNotMatch($('route-status-message').textContent,/tidal areas/);
  result.assumptions.intermittentWater.available=true;renderRouteStatus(result,false);assert.match($('route-status-message').textContent,/tidal areas/);
});

test('map notices keep full text for copy and dismiss after five seconds',async()=>{
  let callback,delay,cancelled=0,copied;
  const nodes={'notice-close':{},notice:{hidden:true,classList:{toggle(){}}},'notice-message':{textContent:''},'notice-copy':{setAttribute(){}}};
  const {notice}=functions(['notice'],{$:id=>nodes[id],noticeTimer:undefined,positionNotice(){},navigator:{clipboard:{async writeText(text){copied=text;}}},
    setTimeout(fn,ms){callback=fn;delay=ms;return 1;},clearTimeout(){cancelled++;}});
  notice('Map error: https://example.test/long/path',true);
  assert.equal(nodes['notice-message'].textContent,'Map error: https://example.test/long/path');
  assert.equal(nodes.notice.hidden,false);assert.equal(delay,5000);
  await nodes['notice-copy'].onclick();assert.equal(copied,nodes['notice-message'].textContent);
  const previous=cancelled;notice(nodes['notice-message'].textContent,true);
  assert.equal(cancelled,previous,'repeated identical tile errors cannot extend the timeout');
  callback();assert.equal(nodes.notice.hidden,true);assert.equal(nodes['notice-message'].textContent,'');
  notice('Another error',true);nodes['notice-close'].onclick();assert.equal(nodes.notice.hidden,true);
});


test('moving a route endpoint outside the displayed boundary requires confirmation before checkpoint or reroute',async()=>{
  const s={id:'r',endpoints:{start:[152.1,-28.1],end:[152.9,-28.9]}},calls=[];
  const state={applicationMode:'routing',ready:true,generation:2,c:{...makeCase(),requestedBounds:[152.05,-28.95,152.95,-28.05]},data:{recording:null}};
  let decide;
  const {commitStudyEndpoint}=functions(['commitStudyEndpoint','checkStudyEndpoint'],{state,
    sectionEndpoints:(_c,section)=>section.endpoints,checkpoint:()=>calls.push('undo'),changed:()=>calls.push('reroute'),
    section:()=>s,approveTerrainExpansion:()=>{calls.push('ask');return new Promise(resolve=>{decide=resolve;});}});
  let pending=commitStudyEndpoint(s,'end',[152.98,-28.9]);
  assert.deepEqual(calls,['ask']);assert.deepEqual(s.endpoints.end,[152.9,-28.9]);
  decide(false);assert.equal(await pending,false);
  assert.deepEqual(s.endpoints.end,[152.9,-28.9]);assert.deepEqual(calls,['ask']);
  calls.length=0;pending=commitStudyEndpoint(s,'end',[152.98,-28.9]);
  decide(true);assert.equal(await pending,true);
  assert.deepEqual(s.endpoints.end,[152.98,-28.9]);assert.deepEqual(calls,['ask','undo','reroute']);
  pending=commitStudyEndpoint(s,'end',[152.99,-28.9]);
  state.generation++;decide(true);assert.equal(await pending,false);
  assert.deepEqual(s.endpoints.end,[152.98,-28.9]);
});

test('first open activates an imported study project only after the shelf row is committed',async()=>{
  const {activateProjectForOpenedItem}=await import('../public/account-nav.mjs');
  const {createAccountAutosave}=await import('../tools/route-review/account-autosave.mjs');
  const caseId='portable-copy',state={ready:true,generation:5,c:{id:caseId},applicationMode:'routing',
    manifest:{studyPicker:{ownCaseIds:[caseId]}}},accountStudies=new Map();
  const requests=[],warnings=[],folderRefreshes=[];
  const realActivation=(item,options)=>activateProjectForOpenedItem(item,{...options,onActivated:()=>folderRefreshes.push('active project changed'),
    request:async(_url,request)=>{
      requests.push(JSON.parse(request.body));
      return accountStudies.has(caseId)?{ok:true,json:async()=>({activeId:'new-project'})}:{ok:false};
    }});
  const {activateOpenedStudyProject}=functions(['activateOpenedStudyProject'],{state,accountStudies,accountUser:'alice',
    activateProjectForOpenedItem:realActivation,notice:message=>warnings.push(message)});
  assert.equal(await activateOpenedStudyProject(caseId),false,'terrain already owned, but its saved item is not in the project yet');
  assert.deepEqual(requests,[]);
  let saveCompleted;
  const completion=new Promise(resolve=>{saveCompleted=resolve;});
  const autosave=createAccountAutosave({async write(key){
    await completion;
    const item={id:'new-shelf-item',caseId};
    accountStudies.set(key,item);
    await activateOpenedStudyProject(key,item);
  }});
  autosave.schedule(caseId,JSON.stringify({name:'New import'}));autosave.flush();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests,[],'do not POST activate-item while save is in flight');
  saveCompleted();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests,[{kind:'study',caseId}]);
  assert.deepEqual(folderRefreshes,['active project changed']);
  assert.deepEqual(warnings,[]);
});

test('a saved import finishing after navigation does not activate its previously opened project',async()=>{
  const {activateProjectForOpenedItem}=await import('../public/account-nav.mjs'),requests=[];
  const id='portable-copy',state={ready:true,generation:5,c:{id:'another-study'},applicationMode:'routing'};
  const {activateOpenedStudyProject}=functions(['activateOpenedStudyProject'],{state,accountUser:'alice',accountStudies:new Map(),
    activateProjectForOpenedItem:(item,options)=>activateProjectForOpenedItem(item,{...options,request:async()=>requests.push(item)})});
  assert.equal(await activateOpenedStudyProject(id,{id:'shelf-item',caseId:id}),false);
  assert.deepEqual(requests,[]);
});
