const {test}=require('node:test');
const assert=require('node:assert/strict');

async function harness() {
  const {createRoutingConsiderations}=await import('../tools/route-review/routing-considerations.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const nodes=new Map();
  const document={createElement(tag){return new Element(tag);}};
  class Element {
    constructor(tag){this.tagName=tag;this.children=[];this.ownerDocument=document;this.attributes={};this.classList={toggle(){}};}
    set id(value){this._id=value;nodes.set(value,this);}get id(){return this._id;}
    append(...children){this.children.push(...children);}replaceChildren(...children){this.children=children;}
    setAttribute(key,value){this.attributes[key]=value;}setCustomValidity(value){this.validity=value;}
  }
  let settings=routingSettings(),availability={glaciers:{available:true},satellite:{available:true}},display={};
  const container=new Element('div'),changes=[],displayChanges=[],errors=[];
  const controls=createRoutingConsiderations(container,{onChange(value){settings=routingSettings(value);changes.push(settings);controls.update(settings,availability,display);},onDisplayChange(key,value){display={...display,[key]:value};displayChanges.push({key,value});controls.update(settings,availability,display);},onError:message=>errors.push(message)});
  controls.update(settings,availability,display);
  return {nodes,container,changes,displayChanges,errors,get settings(){return settings;},
    update(value,available=availability,visible=display){settings=routingSettings(value);availability=available;display=visible;controls.update(settings,availability,display);},
    toggle(id,checked){const node=nodes.get(id);assert.ok(node,id);assert.equal(node.disabled===true,false,`${id} is enabled`);node.checked=checked;node.onchange();},
    input(id,value){const node=nodes.get(id);node.value=value;(node.type==='range'?node.oninput:node.onchange)();}};
}

test('considerations switch the engine sources and mode shortcuts while preserving their weights',async()=>{
  const {routingMode,withRoutingMode}=await import('../tools/route-review/routing-mode.mjs');
  const h=await harness();
  assert.equal(h.nodes.get('consider-useWater').checked,true);
  assert.equal(h.nodes.get('consider-glaciers').checked,false);
  h.toggle('consider-trailCost',false);assert.equal(h.settings.useTrails,false);assert.equal(routingMode(h.settings).id,'terrain');
  assert.equal(h.nodes.get('weight-trailCost').disabled,true);assert.equal(h.nodes.get('consider-leaveTrail').disabled,true);
  h.toggle('consider-heatmapCost',true);assert.equal(h.settings.useHeatmap,true);assert.equal(routingMode(h.settings).id,'strava');
  h.update(withRoutingMode(h.settings,'both'));assert.equal(h.nodes.get('consider-trailCost').checked,true);assert.equal(h.nodes.get('consider-heatmapCost').checked,true);
  h.toggle('consider-useWater',false);assert.equal(h.settings.useWater,false);
  h.toggle('consider-glaciers',true);assert.equal(h.settings.useGlaciers,true);assert.equal(h.nodes.get('weight-glaciers').disabled,false);
  assert.equal(h.settings.weights.trailCost,.2);assert.equal(h.settings.weights.glaciers,1);
});

test('routing factors are grouped ahead of activity details without losing existing controls',async()=>{
  const h=await harness(),groups=h.container.children.filter(node=>node.tagName==='fieldset');
  assert.deepEqual(groups.map(node=>node.children[0].textContent),['Water & glaciers','Vegetation','Trails & activity','Terrain']);
  const descendants=node=>[node,...(node.children||[]).flatMap(child=>typeof child==='object'?descendants(child):[])];
  const groupIds=group=>new Set(descendants(group).map(node=>node.id).filter(Boolean));
  const water=groupIds(groups[0]),vegetation=groupIds(groups[1]),activity=groupIds(groups[2]),terrain=groupIds(groups[3]);
  for(const id of ['consider-useWater','consider-glaciers','consider-copernicusWater','consider-waterBufferMeters','consider-satelliteWaterBufferMeters'])assert.ok(water.has(id),id);
  assert.ok(vegetation.has('consider-copernicusVegetation'));
  for(const id of ['consider-trailCost','consider-heatmapCost','consider-leaveTrail','consider-leaveHeatmap','consider-heatmapCenter'])assert.ok(activity.has(id),id);
  assert.ok(terrain.has('weight-distance'));assert.ok(terrain.has('consider-ascent'));
  const details=groups[2].children.find(node=>node.tagName==='details');
  assert.ok(details);assert.notEqual(details.open,true);assert.ok(groupIds(details).has('consider-leaveTrail'));
  const {WEIGHT_FIELDS}=await import('../tools/route-review/routing-config.mjs');
  for(const field of WEIGHT_FIELDS)assert.ok(h.nodes.has(`weight-${field.key}`),field.key);
});

test('map visibility defaults on and never changes routing settings or recalculates a route',async()=>{
  const h=await harness();
  for(const key of ['water','glaciers','satelliteWater','satelliteVegetation'])assert.equal(h.nodes.get(`consider-show-${key}`).checked,true);
  assert.equal(h.nodes.get('consider-show-water').disabled,false);
  assert.equal(h.nodes.get('consider-show-satelliteWater').disabled,true);
  assert.match(h.nodes.get('consideration-visibility-help').textContent,/visibility only/);
  const before=h.settings;
  h.toggle('consider-show-water',false);
  assert.equal(h.changes.length,0);assert.equal(h.settings,before);assert.deepEqual(h.displayChanges,[{key:'water',value:false}]);
  h.toggle('consider-useWater',false);assert.equal(h.nodes.get('consider-show-water').disabled,true);
  h.toggle('consider-useWater',true);assert.equal(h.nodes.get('consider-show-water').checked,false,'routing changes preserve the display preference');
  h.toggle('consider-glaciers',true);h.toggle('consider-copernicusWater',true);h.toggle('consider-copernicusVegetation',true);
  const count=h.changes.length;
  for(const key of ['glaciers','satelliteWater','satelliteVegetation'])h.toggle(`consider-show-${key}`,false);
  assert.equal(h.changes.length,count,'all display checkboxes use only their separate callback');
  assert.deepEqual(h.displayChanges.map(value=>value.key),['water','glaciers','satelliteWater','satelliteVegetation']);
  assert.match(h.nodes.get('consider-show-satelliteVegetation').attributes['aria-label'],/satellite vegetation on map/);
  h.update(h.settings,undefined,{});
  assert.equal(h.nodes.get('consider-show-water').checked,true,'absent persisted display settings default on');
});

test('mapped and satellite water margins are independent metre settings with preserved values and bounded inputs',async()=>{
  const h=await harness();
  for(const key of ['waterBufferMeters','satelliteWaterBufferMeters']) {
    const number=h.nodes.get(`consider-${key}`),slider=h.nodes.get(`consider-slider-${key}`);
    for(const control of [number,slider]){assert.equal(control.min,0);assert.equal(control.max,200);assert.equal(control.step,5);assert.equal(control.value,0);}
  }
  assert.match(h.nodes.get('consider-waterBufferMeters').attributes['aria-label'],/Shoreline clearance in metres/);
  assert.match(h.nodes.get('consider-satelliteWaterBufferMeters').attributes['aria-label'],/Avoidance margin in metres/);
  assert.equal(h.nodes.get('consider-satelliteWaterBufferMeters').disabled,true);
  h.input('consider-slider-waterBufferMeters','15');assert.equal(h.settings.waterBufferMeters,15);
  assert.equal(h.settings.satelliteWaterBufferMeters,0);assert.equal(Object.hasOwn(h.settings.weights,'waterBufferMeters'),false);
  h.toggle('consider-copernicusWater',true);h.input('consider-satelliteWaterBufferMeters','200');
  assert.equal(h.settings.satelliteWaterBufferMeters,200);assert.equal(h.settings.waterBufferMeters,15);
  h.toggle('consider-copernicusWater',false);assert.equal(h.nodes.get('consider-satelliteWaterBufferMeters').disabled,true);
  h.toggle('consider-copernicusWater',true);assert.equal(h.nodes.get('consider-satelliteWaterBufferMeters').value,200);
  const before=h.changes.length;
  for(const invalid of ['201','-1','','not a number'])h.input('consider-waterBufferMeters',invalid);
  assert.equal(h.changes.length,before);assert.match(h.errors.at(-1),/between 0 and 200 metres/);
  h.input('consider-waterBufferMeters','0');assert.equal(h.settings.waterBufferMeters,0);
});

test('terrain factors restore their previous strength and sliders keep DOM identity and labelled controls',async()=>{
  const h=await harness(),slider=h.nodes.get('weight-slider-ascent'),labelledNumber=h.nodes.get('weight-ascent');
  h.input('weight-slider-ascent','22');assert.equal(h.settings.weights.ascent,22);
  h.toggle('consider-ascent',false);assert.equal(h.settings.weights.ascent,0);assert.equal(slider.disabled,true);
  h.toggle('consider-ascent',true);assert.equal(h.settings.weights.ascent,22);assert.equal(slider.disabled,false);
  assert.equal(h.nodes.get('weight-slider-ascent'),slider,'slider updates must not replace the pointer/focus target');
  h.input('weight-ascent','0');assert.equal(h.nodes.get('consider-ascent').checked,false);
  h.toggle('consider-ascent',true);assert.equal(h.settings.weights.ascent,22);
  assert.match(slider.attributes['aria-label'],/Ascent.*slider/);assert.match(labelledNumber.attributes['aria-label'],/Ascent/);
  assert.match(h.nodes.get('consider-ascent').attributes['aria-describedby'],/weight-help-ascent/);
  assert.equal(h.nodes.has('consider-distance'),false,'base distance is mandatory');
  const before=h.changes.length;h.input('weight-distance','0');assert.equal(h.changes.length,before);assert.match(h.errors.at(-1),/Distance/);
});

test('unavailable environmental data explains setup and allows saved opt-ins to be disabled without silently changing them',async()=>{
  const h=await harness(),availability={glaciers:{available:false,hint:'Prepare terrain again to gather glacier data.'},satellite:{available:false,hint:'Configure Copernicus.'}};
  h.update(h.settings,availability);
  assert.equal(h.nodes.get('consider-glaciers').disabled,true);assert.equal(h.nodes.get('consider-copernicusWater').disabled,true);
  assert.match(h.nodes.get('weight-status-glaciers').textContent,/Prepare terrain again/);
  assert.match(h.nodes.get('weight-status-copernicusVegetation').textContent,/Configure Copernicus/);
  h.update({...h.settings,useCopernicusWater:true},availability);
  assert.equal(h.nodes.get('consider-copernicusWater').checked,true);assert.equal(h.nodes.get('consider-copernicusWater').disabled,false);
  assert.equal(h.nodes.get('weight-copernicusWater').disabled,true);assert.equal(h.settings.useCopernicusWater,true);
  h.toggle('consider-copernicusWater',false);assert.equal(h.settings.useCopernicusWater,false);
  h.update(h.settings,{glaciers:{available:true},satellite:{available:true}});
  assert.equal(h.nodes.get('consider-copernicusVegetation').disabled,false);
  h.toggle('consider-copernicusVegetation',true);h.input('weight-slider-copernicusVegetation','2.5');
  assert.equal(h.settings.useCopernicusVegetation,true);assert.equal(h.settings.weights.copernicusVegetation,2.5);
});

test('water avoidance has a 0–100% scale and does not enable satellite data by itself',async()=>{
  const h=await harness(),number=h.nodes.get('weight-copernicusWater'),slider=h.nodes.get('weight-slider-copernicusWater');
  assert.equal(h.settings.useCopernicusWater,false);assert.equal(h.settings.weights.copernicusWater,100);
  for(const control of [number,slider]){assert.equal(control.min,0);assert.equal(control.max,100);assert.equal(control.step,1);assert.equal(control.value,100);}
  h.toggle('consider-copernicusWater',true);h.input('weight-slider-copernicusWater','99');
  assert.equal(h.settings.weights.copernicusWater,99);assert.equal(Number.isFinite(h.settings.weights.copernicusWater),true);
  const count=h.changes.length;h.input('weight-copernicusWater','101');assert.equal(h.changes.length,count);assert.match(h.errors.at(-1),/between 0 and 100/);
  h.input('weight-copernicusWater','0');assert.equal(h.settings.weights.copernicusWater,0,'zero remains an explicit allowed weight');
});
