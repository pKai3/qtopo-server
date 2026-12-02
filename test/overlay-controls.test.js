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

test('hillshade sources are available on the options while opacity retains the full 0–100% range',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const f=documentFixture(),changes=[],control=attachOverlayControls(f.root,{study:true,value:{hillshade:'compute',hillshadeOpacity:1},onChange:value=>changes.push(value)});
  const input=f.find(node=>node.attributes['aria-label']==='Hillshade opacity'),note=f.root.children.find(node=>node.className==='overlay-subtitle');
  assert.equal(Number(input.min),0);assert.equal(Number(input.max),100);assert.equal(Number(input.value),100);
  assert.equal(note.hidden,true);
  const shade=f.find(node=>node.attributes['aria-label']==='Hillshade');
  assert.deepEqual(shade.children.map(button=>button.title),['No hillshade','Esri vector hillshade','Esri World Hillshade','Mapterhorn elevation · live hillshade','Study DEM hillshade']);
  input.value=50;input.oninput();assert.equal(control.value.hillshadeOpacity,.5);assert.equal(changes.at(-1).hillshadeOpacity,.5);
  control.set({hillshade:'global-vector',hillshadeOpacity:1});assert.equal(note.hidden,true);
  control.set({hillshade:'light',hillshadeOpacity:1});assert.equal(note.hidden,true);
  control.set({hillshade:'off'});assert.equal(note.hidden,true);
  const main=documentFixture();attachOverlayControls(main.root,{value:{hillshade:'compute',hillshadeOpacity:1}});
  const computedNote=main.root.children.find(node=>node.className==='overlay-subtitle');
  assert.equal(computedNote.hidden,true);
  assert.equal(main.find(node=>node.dataset.value==='compute').title,'Regional elevation data · raster fallback elsewhere');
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
  const f=documentFixture(),control=attachOverlayControls(f.root,{heatmapSources:sources,value:{heatmapActivity:'sport_Hike',heatmapColor:'purple'}});
  const select=f.find(node=>node.attributes['aria-label']==='Map Strava source');
  assert.deepEqual(select.children.map(option=>[option.value,option.textContent]),sources.map(source=>[source.id,source.name]));
  select.value='combined';select.onchange();
  const saved=overlaysFromParams(overlaysToParams(new URLSearchParams(),control.value));
  assert.deepEqual(saved,control.value);assert.equal(saved.heatmapSource,'combined');
  assert.equal(overlayTileURL('strava',saved,'https://map.example'),`https://map.example/overlays/strava/sources/combined/sport_Hike/purple/{z}/{x}/{y}.png?rev=${sources[1].revision}`);
  const before=heatmapInputKey(saved);
  control.setHeatmapSources(sources.map(source=>source.id==='combined'?{...source,revision:'d'.repeat(24)}:source));
  assert.equal(control.value.heatmapSource,'combined');assert.notEqual(heatmapInputKey(control.value),before,'adding a personal member cannot reuse the old combined input');
  assert.equal(control.value.heatmapActivity,'sport_Hike');assert.equal(control.value.heatmapColor,'purple');
});
