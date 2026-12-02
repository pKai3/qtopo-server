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

test('hillshade captions stay concise while slider and persisted setting retain the full 0–100% range',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const f=documentFixture(),changes=[],control=attachOverlayControls(f.root,{study:true,value:{hillshade:'compute',hillshadeOpacity:1},onChange:value=>changes.push(value)});
  const input=f.find(node=>node.attributes['aria-label']==='Hillshade opacity'),note=f.root.children.find(node=>node.className==='overlay-subtitle');
  assert.equal(Number(input.min),0);assert.equal(Number(input.max),100);assert.equal(Number(input.value),100);
  assert.equal(note.hidden,false);assert.equal(note.textContent,'Study DEM hillshade');
  input.value=50;input.oninput();assert.equal(control.value.hillshadeOpacity,.5);assert.equal(changes.at(-1).hillshadeOpacity,.5);
  control.set({hillshade:'global-vector',hillshadeOpacity:1});assert.equal(note.textContent,'Esri vector hillshade');
  control.set({hillshade:'light',hillshadeOpacity:1});assert.equal(note.textContent,'Esri World Hillshade');
  control.set({hillshade:'off'});assert.equal(note.hidden,true);
  const main=documentFixture();attachOverlayControls(main.root,{value:{hillshade:'compute',hillshadeOpacity:1}});
  const computedNote=main.root.children.find(node=>node.className==='overlay-subtitle');
  assert.equal(computedNote.hidden,false);assert.equal(computedNote.textContent,'Regional elevation data · raster fallback elsewhere');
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
  assert.equal(Number(input.value),34);assert.equal(note.textContent,'Esri vector hillshade');
});
