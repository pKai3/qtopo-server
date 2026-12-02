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

test('Study DEM explains its 70% cap while the slider and persisted setting retain the full 0–100% range',async()=>{
  const {attachOverlayControls}=await import('../public/overlay-controls.mjs');
  const f=documentFixture(),changes=[],control=attachOverlayControls(f.root,{study:true,value:{hillshade:'compute',hillshadeOpacity:1},onChange:value=>changes.push(value)});
  const input=f.find(node=>node.attributes['aria-label']==='Hillshade opacity'),note=f.root.children.find(node=>node.className==='overlay-subtitle');
  assert.equal(Number(input.min),0);assert.equal(Number(input.max),100);assert.equal(Number(input.value),100);
  assert.equal(note.hidden,false);assert.match(note.textContent,/100%.*70%/);
  input.value=50;input.oninput();assert.equal(control.value.hillshadeOpacity,.5);assert.equal(changes.at(-1).hillshadeOpacity,.5);
  control.set({hillshade:'global-vector',hillshadeOpacity:1});assert.match(note.textContent,/100%.*40%/);
  control.set({hillshade:'light',hillshadeOpacity:1});assert.match(note.textContent,/Esri World Hillshade/);assert.doesNotMatch(note.textContent,/70%/);
  control.set({hillshade:'off'});assert.equal(note.hidden,true);
  const main=documentFixture();attachOverlayControls(main.root,{value:{hillshade:'compute',hillshadeOpacity:1}});
  assert.equal(main.root.children.find(node=>node.className==='overlay-subtitle').hidden,true,'main-map Compute does not inherit the study-only cap');
});
