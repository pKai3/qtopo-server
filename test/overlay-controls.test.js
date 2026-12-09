const {test}=require('node:test');
const assert=require('node:assert/strict');

function documentFixture() {
  const doc={defaultView:{location:{origin:'http://localhost'}}};
  doc.createElement=tag=>({tagName:tag,ownerDocument:doc,children:[],dataset:{},style:{},attributes:{},classList:{add(){}},
    append(...nodes){this.children.push(...nodes);},prepend(...nodes){this.children.unshift(...nodes);},replaceChildren(...nodes){this.children=nodes;},
    setAttribute(key,value){this.attributes[key]=value;}});
  const root=doc.createElement('div');
  const find=(node,predicate)=>predicate(node)?node:node.children.map(child=>find(child,predicate)).find(Boolean);
  return {root,find:predicate=>find(root,predicate)};
}

test('both sources retain Original and effective Processed display choices across restore and source changes',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const {overlaySettings,overlaysFromParams,overlaysToParams}=await import('../public/heatmap-options.mjs');
  const stale={heatmap:true,heatmapSource:'global-v20',heatmapView:'processed',heatmapColor:'hot',heatmapOpacity:.42};
  assert.equal(overlaySettings(stale).heatmapView,'processed');
  assert.equal(overlaysFromParams(new URLSearchParams('stravaSource=global-v20&stravaView=processed')).heatmapView,'processed');
  assert.equal(overlaysToParams(new URLSearchParams(),stale).get('stravaView'),'processed');
  const f=documentFixture(),changes=[],control=attachOverlayControls(f.root,{study:true,value:stale,onChange:value=>changes.push(value),heatmapSources:[{id:'global',name:'v19'},{id:'global-v20',name:'v20'}]});
  const source=f.find(node=>node.attributes['aria-label']==='Map Strava source'),view=f.find(node=>node.attributes['aria-label']==='Strava display');
  const processed=view.children.find(button=>button.dataset.value==='processed');
  assert.equal(control.value.heatmapView,'processed');assert.equal(processed.disabled,false);assert.match(processed.title,/strength curve/);
  view.children[0].onclick();assert.equal(control.value.heatmapView,'original');
  processed.onclick();assert.equal(changes.at(-1).heatmapView,'processed');
  source.value='global';source.onchange();assert.equal(processed.disabled,false);
  processed.onclick();assert.equal(control.value.heatmapView,'processed');
  source.value='global-v20';source.onchange();assert.equal(control.value.heatmapView,'processed');assert.equal(changes.at(-1).heatmapView,'processed');
  assert.equal(control.value.heatmapColor,'hot');assert.equal(control.value.heatmapOpacity,.42);
  control.set(stale);assert.equal(control.value.heatmapView,'processed');assert.equal(processed.disabled,false);
});

test('Original road-filter loading and errors are visible and clear without changing heat settings',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const f=documentFixture(),control=attachOverlayControls(f.root,{study:true,value:{heatmap:true,heatmapView:'original'}});
  control.setHeatmapStatus('Loading roads for heatmap exclusion…');
  const status=f.find(node=>node.textContent==='Loading roads for heatmap exclusion…');
  assert.equal(status.hidden,false);control.set({...control.value,heatmapColor:'gray'});assert.equal(status.hidden,false);
  control.setHeatmapStatus('Heatmap unavailable: temporary failure');assert.equal(status.hidden,false);
  control.setHeatmapStatus('');assert.equal(status.hidden,true);assert.equal(control.value.heatmapView,'original');
  control.setStudyMode(false);control.setHeatmapStatus('Study status');assert.equal(status.hidden,true);
});

test('satellite choices expose configuration availability and keep the selected source and blend across changes',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const sources=[{id:'world-imagery',label:'World Imagery',available:true,tiles:['/world/{z}/{x}/{y}.jpg']},
    {id:'best-regional',label:'Regional',available:true,tiles:['/regional/{z}/{x}/{y}.img']},
    {id:'copernicus',label:'Copernicus',available:false,tiles:[],setupHint:'Configure a CDSE instance and layers'}];
  const f=documentFixture(),changes=[],control=attachOverlayControls(f.root,{satelliteSources:sources,onChange:value=>changes.push(value)});
  const buttons=f.find(node=>node.attributes['aria-label']==='Satellite imagery').children,input=f.find(node=>node.attributes['aria-label']==='Satellite opacity');
  assert.deepEqual(buttons.map(button=>[button.textContent,button.disabled]),[['Off',false],['World Imagery',false],['Regional',false],['Copernicus',true]]);
  assert.match(buttons[3].title,/CDSE/);buttons[3].onclick();assert.equal(control.value.satellite,'off');assert.equal(changes.length,0);
  buttons[1].onclick();assert.equal(control.value.satellite,'world-imagery');assert.equal(Number(input.value),100);input.value=46;input.oninput();assert.equal(control.value.satelliteOpacity,.46);
  buttons[2].onclick();assert.equal(control.value.satellite,'best-regional');
  buttons[0].onclick();assert.equal(control.value.satellite,'off');assert.equal(control.value.satelliteOpacity,.46);
  buttons[1].onclick();assert.equal(Number(input.value),46);
  control.setSatelliteSources(sources.map(source=>({...source,available:false})));assert.equal(control.value.satellite,'world-imagery','temporarily unavailable services retain the preference');
  assert.equal(input.disabled,true);assert.equal(f.find(node=>node.className==='satellite-status overlay-subtitle').textContent,'Satellite imagery unavailable');
});

test('Copernicus controls use configured layers, validate dates and preserve filters through provider switches',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const {overlaysToParams,overlaysFromParams}=await import('../public/heatmap-options.mjs');
  const sources=[{id:'world-imagery',available:true,tiles:['/world/{z}/{x}/{y}.jpg']},{id:'copernicus',available:true,tiles:['/copernicus/{z}/{x}/{y}.png'],
    defaultLayer:'TRUE-COLOR',layers:[{id:'TRUE-COLOR',label:'True colour'},{id:'SNOW-INDEX',label:'NDSI'},{id:'my-custom',label:'My custom layer'}]}];
  const f=documentFixture(),changes=[],control=attachOverlayControls(f.root,{satelliteSources:sources,onChange:value=>changes.push(value)});
  const buttons=f.find(node=>node.attributes['aria-label']==='Satellite imagery').children,options=f.find(node=>node.className==='copernicus-options');
  const select=f.find(node=>node.attributes['aria-label']==='Copernicus layer'),from=f.find(node=>node.attributes['aria-label']==='Copernicus from date'),to=f.find(node=>node.attributes['aria-label']==='Copernicus to date');
  assert.equal(options.hidden,true);buttons.find(b=>b.dataset.value==='copernicus').onclick();assert.equal(options.hidden,false);assert.equal(select.value,'TRUE-COLOR');
  assert.equal(control.value.copernicusCloudCover,5,'fresh controls use the default cloud limit');
  assert.deepEqual(select.children.map(option=>option.textContent),['True colour','NDSI','My custom layer']);
  select.value='SNOW-INDEX';select.onchange();assert.equal(control.value.copernicusLayer,'SNOW-INDEX');
  const previous=changes.length;from.value='2026-06-01';from.onchange();assert.equal(changes.length,previous,'an incomplete range does not load imagery');
  to.value='2026-05-01';to.onchange();assert.equal(changes.length,previous,'a reversed range does not load imagery');
  assert.match(f.find(node=>node.attributes.role==='alert').textContent,/on or before/);
  to.value='2026-07-31';to.onchange();assert.equal(control.value.copernicusFrom,'2026-06-01');assert.equal(control.value.copernicusTo,'2026-07-31');
  const cloud=f.find(node=>node.attributes['aria-label']==='Copernicus maximum cloud cover');cloud.value=35;cloud.oninput();const beforeRelease=changes.length;cloud.onchange();
  assert.equal(changes.length,beforeRelease+1,'cloud adjustment fetches only on release');assert.equal(control.value.copernicusCloudCover,35);
  for(const value of ['world-imagery','off','copernicus'])buttons.find(b=>b.dataset.value===value).onclick();
  assert.equal(control.value.copernicusLayer,'SNOW-INDEX');assert.equal(control.value.copernicusFrom,'2026-06-01');assert.equal(control.value.copernicusCloudCover,35);
  assert.deepEqual(overlaysFromParams(overlaysToParams(new URLSearchParams(),control.value)),control.value);
  const latest=f.find(node=>node.tagName==='button'&&node.textContent==='Clear dates');assert.match(latest.title,/newest imagery meeting the current cloud limit/);
  cloud.value=10;cloud.oninput();latest.onclick();assert.equal(control.value.copernicusFrom,'');assert.equal(control.value.copernicusTo,'');assert.equal(control.value.copernicusCloudCover,10,'clearing dates also applies the visible cloud value');
});

test('Copernicus refresh icon publishes fresh layers without interrupting pending date or cloud edits',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const source={id:'copernicus',available:true,tiles:['/copernicus/{z}/{x}/{y}.png'],defaultLayer:'TRUE_COLOR',layers:[{id:'TRUE_COLOR'}]};
  let finish,calls=0;const f=documentFixture(),changes=[];
  const control=attachOverlayControls(f.root,{value:{satellite:'copernicus',copernicusFrom:'2024-07-01',copernicusTo:'2024-08-31',copernicusCloudCover:20},satelliteSources:[source],
    onChange:value=>changes.push(value),onRefreshSatelliteSources:()=>{calls++;return new Promise(resolve=>{finish=resolve;});}});
  const button=f.find(node=>node.attributes['aria-label']==='Refresh Copernicus layers'),select=f.find(node=>node.attributes['aria-label']==='Copernicus layer');
  const from=f.find(node=>node.attributes['aria-label']==='Copernicus from date'),to=f.find(node=>node.attributes['aria-label']==='Copernicus to date'),cloud=f.find(node=>node.attributes['aria-label']==='Copernicus maximum cloud cover');
  assert.equal(button.hidden,false);assert.match(button.innerHTML,/<svg/);
  const loading=button.onclick();assert.equal(button.disabled,true);assert.equal(button.attributes['aria-busy'],'true');
  await button.onclick();assert.equal(calls,1,'repeated clicks cannot start overlapping refreshes');
  from.value='2025-07-01';to.value='';cloud.value='35';cloud.oninput();
  finish([{...source,layers:[{id:'TRUE_COLOR'},{id:'SCENE_CLASSIFICATION',label:'Scene classification'}]}]);await loading;
  assert.equal(button.disabled,false);assert.equal(button.attributes['aria-busy'],'false');
  assert.equal(select.children.length,2);assert.equal(select.value,'TRUE_COLOR');
  assert.equal(from.value,'2025-07-01');assert.equal(to.value,'');assert.equal(cloud.value,'35');
  assert.equal(control.value.copernicusFrom,'2024-07-01');assert.equal(control.value.copernicusTo,'2024-08-31');assert.equal(control.value.copernicusCloudCover,20);
  assert.equal(changes.length,1,'new catalog triggers one reapplication of committed imagery settings');
});

test('a failed layer refresh retains available layers and exposes a retryable inline error',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const f=documentFixture(),source={id:'copernicus',available:true,tiles:['/copernicus/{z}/{x}/{y}.png'],defaultLayer:'TRUE_COLOR',layers:[{id:'TRUE_COLOR'}]};
  const controls=attachOverlayControls(f.root,{value:{satellite:'copernicus'},satelliteSources:[source],onRefreshSatelliteSources:async()=>{throw new Error('temporary upstream failure');}});
  const button=f.find(node=>node.attributes['aria-label']==='Refresh Copernicus layers');await button.onclick();
  assert.equal(button.disabled,false);assert.equal(controls.value.copernicusLayer,'TRUE_COLOR');
  const error=f.find(node=>node.className==='satellite-refresh-error overlay-subtitle');assert.equal(error.hidden,false);assert.match(error.textContent,/Try again/);
});

test('bounded refresh stays pending until discovery completes and preserves edits through polling',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const f=documentFixture(),source={id:'copernicus',available:true,tiles:['/copernicus/{z}/{x}/{y}.png'],defaultLayer:'TRUE_COLOR',layers:[{id:'TRUE_COLOR'}]};
  const controls=attachOverlayControls(f.root,{value:{satellite:'copernicus'},satelliteSources:[source],onRefreshSatelliteSources:async()=>[{...source,pending:true}]});
  const button=f.find(node=>node.attributes['aria-label']==='Refresh Copernicus layers'),from=f.find(node=>node.attributes['aria-label']==='Copernicus from date');
  await button.onclick();assert.equal(button.disabled,true);assert.equal(button.attributes['aria-busy'],'true');
  from.value='2024-07-01';
  controls.setSatelliteSources([{...source,layers:[...source.layers,{id:'SCL'}]}]);
  assert.equal(button.disabled,false);assert.equal(from.value,'2024-07-01');
  controls.setSatelliteSources([{...source,refreshFailed:true,setupHint:'Layer discovery unavailable.'}]);
  const error=f.find(node=>node.className==='satellite-refresh-error overlay-subtitle');assert.equal(error.hidden,false);assert.match(error.textContent,/discovery/);
  controls.setSatelliteSources([source]);assert.equal(error.hidden,true);
});

test('Copernicus installation defaults initialize fresh controls while explicit Latest and cloud choices survive reloads',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const {overlaysToParams,overlaysFromParams,satelliteTileURLs}=await import('../public/heatmap-options.mjs');
  const source={id:'copernicus',available:true,tiles:['/copernicus/{z}/{x}/{y}.png'],defaultLayer:'TRUE_COLOR',layers:[{id:'TRUE_COLOR',label:'True colour'}],
    defaults:{from:'2026-06-01',to:'2026-08-31',cloudCover:65}};
  const f=documentFixture(),control=attachOverlayControls(f.root,{value:overlaysFromParams(new URLSearchParams('satellite=copernicus')),
    satelliteSources:[{...source,available:false,pending:true,layers:[],defaultLayer:''}]});
  assert.equal(control.value.copernicusFrom,null,'an unfinished catalog does not overwrite inherited defaults');
  control.setSatelliteSources([source]);assert.equal(control.value.copernicusLayer,'TRUE_COLOR');assert.equal(control.value.copernicusFrom,'2026-06-01');assert.equal(control.value.copernicusTo,'2026-08-31');assert.equal(control.value.copernicusCloudCover,65);
  f.find(node=>node.tagName==='button'&&node.textContent==='Clear dates').onclick();
  const cloud=f.find(node=>node.attributes['aria-label']==='Copernicus maximum cloud cover');cloud.value=20;cloud.onchange();
  const saved=control.value,params=overlaysToParams(new URLSearchParams(),saved);
  assert.equal(params.get('copernicusFrom'),'');assert.equal(params.get('copernicusTo'),'');assert.equal(params.get('copernicusCloudCover'),'20');
  const changedSource={...source,defaults:{from:'2020-01-01',to:'2020-12-31',cloudCover:80}};
  for(const restored of [JSON.parse(JSON.stringify(saved)),overlaysFromParams(params)]) {
    const fresh=documentFixture(),loaded=attachOverlayControls(fresh.root,{value:restored,satelliteSources:[changedSource]});
    assert.equal(loaded.value.copernicusFrom,'');assert.equal(loaded.value.copernicusTo,'');assert.equal(loaded.value.copernicusCloudCover,20);
    const url=satelliteTileURLs(changedSource,loaded.value)[0];assert.match(url,/from=&to=$/);assert.match(url,/cloudCover=20/);
  }
  const onlyCloud=documentFixture(),partial=attachOverlayControls(onlyCloud.root,{value:overlaysFromParams(new URLSearchParams('copernicusCloudCover=0')),satelliteSources:[source]});
  assert.equal(partial.value.copernicusFrom,'2026-06-01');assert.equal(partial.value.copernicusCloudCover,0);
});

test('actual acquisition dates are scoped to the map centre and cleared when source selections change',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const satelliteSources=[{id:'copernicus',available:true,tiles:['/copernicus/{z}/{x}/{y}.png'],defaultLayer:'TRUE_COLOR',layers:[{id:'TRUE_COLOR'},{id:'SWIR'}]}];
  const f=documentFixture(),controls=attachOverlayControls(f.root,{value:{satellite:'copernicus'},satelliteSources});
  const note=f.find(node=>node.className==='satellite-acquisition overlay-subtitle');assert.equal(note.hidden,true);
  controls.setSatelliteAcquisition({state:'ready',dates:['2024-08-28']});assert.equal(note.textContent,'Image at map centre: 28 Aug 2024');assert.equal(note.hidden,false);assert.match(note.title,/Different scenes/);
  controls.set({...controls.value,copernicusLayer:'SWIR'});assert.equal(note.hidden,true,'old layer date does not describe a new selection');
  controls.setSatelliteAcquisition({state:'no-data'});assert.equal(note.textContent,'No imagery at map centre');
  controls.set({...controls.value,satellite:'off'});assert.equal(note.hidden,true);
  controls.setSatelliteAcquisition({state:'ready',dates:['2024-08-28']});assert.equal(note.hidden,true,'late callbacks cannot expose dates while switched off');
});

test('hillshade sources are available on the options while opacity retains the full 0–100% range',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const f=documentFixture(),changes=[],control=attachOverlayControls(f.root,{study:true,value:{hillshade:'compute',hillshadeOpacity:1},onChange:value=>changes.push(value)});
  const input=f.find(node=>node.attributes['aria-label']==='Hillshade opacity'),note=f.root.children.find(node=>node.className==='overlay-subtitle');
  assert.equal(Number(input.min),0);assert.equal(Number(input.max),100);assert.equal(Number(input.value),100);
  assert.equal(note.hidden,true);
  const shade=f.find(node=>node.attributes['aria-label']==='Hillshade');
  assert.deepEqual(shade.children.map(button=>button.title),['No hillshade','Esri vector hillshade','Esri World Hillshade','Mapterhorn elevation · live hillshade','Study DEM hillshade']);
  assert.deepEqual(shade.children.map(button=>button.textContent),['Off','Vector','ESRI','Mapterhorn','Study DEM']);
  input.value=50;input.oninput();assert.equal(control.value.hillshadeOpacity,.5);assert.equal(changes.at(-1).hillshadeOpacity,.5);
  control.set({hillshade:'global-vector',hillshadeOpacity:1});assert.equal(note.hidden,true);
  control.set({hillshade:'light',hillshadeOpacity:1});assert.equal(note.hidden,true);
  control.set({hillshade:'off'});assert.equal(note.hidden,true);
  const main=documentFixture(),mainControls=attachOverlayControls(main.root,{value:{hillshade:'compute',hillshadeOpacity:1}});
  assert.equal(main.find(node=>node.dataset.value==='compute'),undefined);
  assert.equal(mainControls.value.hillshade,'mapterhorn','old browsing links fall back to Mapterhorn');
  assert.equal(main.find(node=>node.dataset.value==='mapterhorn').attributes['aria-pressed'],'true');
  assert.equal(mainControls.value.hillshadeOpacity,1);
  mainControls.setStudyMode(true);
  assert.equal(main.find(node=>node.dataset.value==='compute').textContent,'Study DEM');
  assert.equal(mainControls.value.hillshade,'compute');
  mainControls.setStudyMode(false);
  assert.equal(main.find(node=>node.dataset.value==='compute'),undefined);
  assert.equal(mainControls.value.hillshade,'mapterhorn');
  mainControls.set({hillshade:'glo30'});
  assert.equal(mainControls.value.hillshade,'glo30','existing GLO-30 links still work');
  assert.equal(main.find(node=>node.dataset.value==='glo30'),undefined);
  mainControls.set({hillshade:'mapterhorn-smooth'});
  assert.equal(mainControls.value.hillshade,'mapterhorn','retired smoothing preferences select standard Mapterhorn');
  assert.equal(main.find(node=>node.dataset.value==='mapterhorn-smooth'),undefined);
});

test('baked basemap shade hides additional shade controls without changing saved preference or other overlays',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const {overlaysToParams,overlaysFromParams}=await import('../public/heatmap-options.mjs');
  const f=documentFixture(),changes=[],control=attachOverlayControls(f.root,{value:{hillshade:'global-vector',hillshadeOpacity:.34,heatmapOpacity:.7},onChange:value=>changes.push(value)});
  const shade=f.find(node=>node.attributes['aria-label']==='Hillshade'),input=f.find(node=>node.attributes['aria-label']==='Hillshade opacity');
  const note=f.root.children.find(node=>node.className==='overlay-subtitle'),before=control.value;
  control.setHillshadeIncluded(true);
  assert.equal(shade.hidden,true);assert.ok(shade.children.every(button=>button.disabled));assert.equal(input.disabled,true);
  assert.equal(note.hidden,false);assert.equal(note.textContent,'Hillshade included in basemap');
  assert.deepEqual(control.value,before);assert.equal(changes.length,0,'source changes do not persist an Off preference');
  shade.children[0].onclick();input.value=10;input.oninput();assert.deepEqual(control.value,before,'disabled controls cannot overwrite stored settings');
  const heat=f.find(node=>node.attributes['aria-label']==='Strava opacity');heat.value=42;heat.oninput();
  assert.equal(changes.at(-1).heatmapOpacity,.42);assert.equal(changes.at(-1).hillshade,'global-vector');assert.equal(changes.at(-1).hillshadeOpacity,.34);
  const restored=overlaysFromParams(overlaysToParams(new URLSearchParams(),control.value));
  assert.equal(restored.hillshade,'global-vector');assert.equal(restored.hillshadeOpacity,.34,'shared URLs retain the preference too');
  control.setHillshadeIncluded(false);
  assert.equal(shade.hidden,false);assert.ok(shade.children.every(button=>!button.disabled));assert.equal(input.disabled,false);
  assert.equal(Number(input.value),34);assert.equal(note.hidden,true);
});

test('map source choices retain display settings, follow source revisions and expose unavailable saved selections',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const f=documentFixture(),changes=[],personal={id:'my-hikes',name:'My hikes',revision:'a'.repeat(24)},global={id:'global',name:'Global heatmap',revision:''};
  const control=attachOverlayControls(f.root,{value:{heatmapActivity:'sport_Hike',heatmapColor:'purple',heatmapOpacity:.4},onChange:value=>changes.push(value)});
  const label=f.find(node=>node.className==='heatmap-source'),select=f.find(node=>node.attributes['aria-label']==='Map Strava source');
  assert.equal(label.hidden,true,'global-only installations keep the existing simple controls');
  control.setHeatmapSources([global,personal]);assert.equal(label.hidden,false);
  select.value=personal.id;select.onchange();
  assert.equal(control.value.heatmapSource,'my-hikes');assert.equal(control.value.heatmapRevision,personal.revision);
  assert.equal(control.value.heatmapActivity,'sport_Hike');assert.equal(control.value.heatmapColor,'purple');assert.equal(control.value.heatmapOpacity,.4);
  assert.equal(changes.at(-1).heatmapSource,'my-hikes');
  control.setHeatmapSources([global,{...personal,revision:'b'.repeat(24)}]);
  assert.equal(control.value.heatmapRevision,'b'.repeat(24),'new source data cannot reuse the old tile revision');
  control.setHeatmapSources([global]);
  assert.equal(control.value.heatmapSource,'my-hikes','an unavailable personal source is never replaced silently with global');
  assert.equal(label.hidden,false);assert.match(select.children.at(-1).textContent,/Unavailable source/);
  select.value='global';select.onchange();assert.equal(control.value.heatmapRevision,'');assert.equal(label.hidden,true);
});

test('the combined source uses the existing selector and survives saved links and membership revisions',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const {overlaysToParams,overlaysFromParams,overlayTileURL,heatmapInputKey}=await import('../public/heatmap-options.mjs');
  const sources=[{id:'global',name:'Global heatmap',revision:''},{id:'combined',name:'Global + personal heatmaps',revision:'a'.repeat(24)},
    {id:'mine',name:'My heatmap',revision:'b'.repeat(24)},{id:'friend',name:'Friend heatmap',revision:'c'.repeat(24)}];
  const f=documentFixture(),control=attachOverlayControls(f.root,{heatmapSources:sources,value:{heatmap:true,heatmapActivity:'sport_Hike',heatmapColor:'purple'}});
  const select=f.find(node=>node.attributes['aria-label']==='Map Strava source');
  assert.deepEqual(select.children.map(option=>[option.value,option.textContent]),sources.map(source=>[source.id,['global','combined'].includes(source.id)?`${source.name} (v19)`:source.name]));
  select.value='combined';select.onchange();
  const saved=overlaysFromParams(overlaysToParams(new URLSearchParams(),control.value));
  assert.deepEqual(saved,control.value);assert.equal(saved.heatmapSource,'combined');
  assert.equal(overlayTileURL('strava',saved,'https://map.example'),`https://map.example/overlays/strava/sources/combined/sport_Hike/purple/{z}/{x}/{y}.png?rev=${sources[1].revision}`);
  const before=heatmapInputKey(saved);
  control.setHeatmapSources(sources.map(source=>source.id==='combined'?{...source,revision:'d'.repeat(24)}:source));
  assert.equal(control.value.heatmapSource,'combined');assert.notEqual(heatmapInputKey(control.value),before,'adding a personal member cannot reuse the old combined input');
  assert.equal(control.value.heatmapActivity,'sport_Hike');assert.equal(control.value.heatmapColor,'purple');
});

test('fresh and reset overlay controls keep Strava off while a saved on choice is preserved',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const {routingDisplaySettings}=await import('../tools/route-review/display-settings.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  for(const value of [undefined,routingDisplaySettings().overlays]) {
    const f=documentFixture(),control=attachOverlayControls(f.root,{value});
    assert.equal(control.value.heatmap,false);
    const group=f.find(node=>node.attributes['aria-label']==='Strava activity group');
    assert.equal(group.children.find(button=>button.dataset.value==='off').attributes['aria-pressed'],'true');
    control.set({...control.value,heatmap:true});assert.equal(control.value.heatmap,true);
    control.set({});assert.equal(control.value.heatmap,false);
  }
  const saved=attachOverlayControls(documentFixture().root,{value:{heatmap:true,heatmapActivity:'run'}});
  assert.equal(saved.value.heatmap,true);assert.equal(saved.value.heatmapActivity,'run');
  assert.equal(routingSettings().useHeatmap,false,'reset routing costs also leave Strava disabled');
});

test('routing and Map layers use the same linked heatmap controls and source version labels',async()=>{
  const {attachOverlayControls,attachHeatmapControls}=await import('../public/overlay-controls.mjs');
  const sources=[{id:'global',name:'Strava Global Heatmap'},{id:'global-v20',name:'Strava Global heatmap (v20)'},{id:'combined',name:'Global + personal heatmaps'}];
  const map=documentFixture(),route=documentFixture();let mapControl,routeControl,changes=0;
  const share=value=>{changes++;mapControl.set(value);routeControl.set(value);};
  const options={study:true,heatmapSources:sources,value:{heatmap:true,heatmapView:'processed'},onChange:share};
  mapControl=attachOverlayControls(map.root,options);routeControl=attachHeatmapControls(route.root,options);
  const group=(f,label)=>f.find(node=>node.attributes['aria-label']===label);
  assert.deepEqual(group(route,'Map Strava source').children.map(option=>option.textContent),['Global heatmap (v19)','Global heatmap (v20)','Global + personal heatmaps (v19)']);
  group(route,'Strava display').children[0].onclick();assert.equal(mapControl.value.heatmapView,'original');
  const source=group(map,'Map Strava source');source.value='global-v20';source.onchange();
  assert.equal(routeControl.value.heatmapSource,'global-v20');assert.equal(group(route,'Strava display').children[1].disabled,false);
  group(route,'Strava display').children[1].onclick();assert.equal(changes,3);assert.equal(mapControl.value.heatmapView,'processed');
  source.value='global';source.onchange();group(route,'Strava display').children[1].onclick();
  assert.equal(mapControl.value.heatmapView,'processed');assert.equal(changes,5,'synchronizing controls does not create a callback loop');
  const opacity=group(route,'Strava opacity');opacity.value=37;opacity.oninput();
  assert.equal(mapControl.value.heatmapOpacity,.37);
  group(map,'Strava activity group').children.find(button=>button.dataset.value==='off').onclick();
  assert.equal(routeControl.value.heatmap,false);assert.equal(routeControl.value.heatmapOpacity,.37);
  assert.deepEqual(routeControl.value,mapControl.value);
});


test('Strava palettes are full swatches with accessible names and a selected state',async()=>{
  const {attachHeatmapPalette}=await import('../public/overlay-controls.mjs');
  const {HEATMAP_COLORS}=await import('../public/heatmap-options.mjs');
  const f=documentFixture(),changes=[];
  attachHeatmapPalette(f.root,{value:'orange',onChange:value=>changes.push(value)});
  assert.deepEqual(f.root.children.map(b=>b.attributes['aria-label']),HEATMAP_COLORS.map(p=>p.label));
  assert.ok(f.root.children.every(b=>!b.textContent&&b.children[0].attributes['aria-hidden']==='true'));
  assert.equal(f.root.children.find(b=>b.dataset.value==='orange').attributes['aria-pressed'],'true');
  f.root.children.find(b=>b.dataset.value==='gray').onclick();
  assert.deepEqual(changes,['gray']);
  assert.equal(f.root.children.filter(b=>b.attributes['aria-pressed']==='true').length,1);
});


test('Strava uses a plain heading with its copy action inline in Map and Routing',async()=>{
  const {attachOverlayControls,attachHeatmapControls}=await import('../public/overlay-controls.mjs');
  for(const [attach,study] of [[attachOverlayControls,false],[attachOverlayControls,true],[attachHeatmapControls,true]]){
    const f=documentFixture(),control=attach(f.root,{study});
    const heading=f.find(node=>node.textContent==='Strava heatmap');
    assert.equal(heading.tagName,'div');
    assert.ok(f.root.children.includes(heading),'not inside a disclosure menu');
    const copy=heading.children.find(node=>node.className==='overlay-copy');
    assert.equal(copy.hidden,true,'no link to copy while heatmap is off');
    control.set({heatmap:true,heatmapView:'original'});
    assert.equal(copy.hidden,false);
    assert.ok(copy.children.some(node=>node.title==='Copy Strava overlay URL'));
    assert.ok(f.root.children.some(node=>node.attributes['aria-label']==='Strava activity group'));
  }
});

test('satellite display toggle defaults to map detail and keeps the blended opacity',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const f=documentFixture(),changes=[],source={id:'world-imagery',available:true,tiles:['/imagery/{z}/{x}/{y}.jpg']};
  attachOverlayControls(f.root,{value:{satellite:source.id,satelliteOpacity:.42},onChange:v=>changes.push(v),satelliteSources:[source]});
  const mode=f.find(n=>n.attributes['aria-label']==='Satellite display'),slider=f.find(n=>n.attributes['aria-label']==='Satellite opacity');
  assert.equal(mode.children[0].attributes['aria-pressed'],'true');
  mode.children[1].onclick();assert.equal(changes.at(-1).satelliteView,'imagery');assert.equal(slider.disabled,true);
  mode.children[0].onclick();assert.equal(changes.at(-1).satelliteOpacity,.42);assert.equal(slider.disabled,false);
});

test('the BC fallback checkbox controls labels rather than the always-on edge',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const {overlaysFromParams,overlaysToParams,satelliteTileURLs}=await import('../public/heatmap-options.mjs');
  const source={id:'best-regional',available:true,fallbackLabels:true,tiles:['/regional/{z}/{x}/{y}.img?v=1']};
  const f=documentFixture(),changes=[],control=attachOverlayControls(f.root,{satelliteSources:[source],value:{satellite:source.id},onChange:v=>changes.push(v)});
  const row=f.find(n=>n.className==='overlay-fallback'),input=row.children[0];
  assert.equal(row.hidden,false);assert.equal(input.checked,false);
  input.checked=true;input.onchange();
  assert.equal(changes.at(-1).fallbackLabels,true);
  assert.deepEqual(satelliteTileURLs(source,control.value),source.tiles);
  const worldRow=f.find(n=>n.className==='overlay-world-fallback overlay-fallback'),world=worldRow.children[0];
  assert.equal(world.checked,true);
  world.checked=false;world.onchange();
  assert.equal(changes.at(-1).worldFallback,false);
  assert.equal(row.hidden,true);
  assert.equal(satelliteTileURLs(source,control.value)[0],'/regional/{z}/{x}/{y}.img?v=1&worldFallback=0&regionalRecipe=raw1');
  assert.equal(overlaysFromParams(overlaysToParams(new URLSearchParams(),control.value)).worldFallback,false);
  world.checked=true;world.onchange();assert.equal(row.hidden,false);assert.equal(input.checked,true);
  const old=overlaysFromParams(new URLSearchParams('satellite=best-regional&fallbackOutline=1'));
  assert.equal(old.fallbackLabels,true);
  assert.equal(overlaysToParams(new URLSearchParams('fallbackOutline=1'),old).get('fallbackOutline'),null);
});

test('browser imagery is an opt-in Regional fallback preference that survives links',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const {overlaysToParams,overlaysFromParams}=await import('../public/heatmap-options.mjs');
  const f=documentFixture();
  const ctl=attachOverlayControls(f.root,{value:{satellite:'best-regional'},browserRegionalAvailable:true,
    satelliteSources:[{id:'best-regional',available:true,browserProcessing:true,tiles:['/regional/{z}/{x}/{y}.img']}]});
  const caption=f.find(e=>e.textContent==='Process imagery in browser');
  const row=f.find(e=>e.children.includes(caption)),input=row.children[0];
  assert.equal(row.hidden,false);
  assert.equal(input.checked,false);
  input.checked=true;input.onchange();
  assert.equal(overlaysToParams(new URLSearchParams(),ctl.value).get('regionalCompute'),'browser');
  assert.equal(overlaysFromParams(new URLSearchParams('regionalCompute=browser')).regionalCompute,true);
  ctl.set({...ctl.value,worldFallback:false});
  assert.equal(row.hidden,true);
  assert.equal(ctl.value.regionalCompute,true);
});
