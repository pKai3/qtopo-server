const {test}=require('node:test');
const assert=require('node:assert/strict');

async function harness({storage}={}) {
  const {createRoutingConsiderations}=await import('../tools/route-review/routing-considerations.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const nodes=new Map();
  const document={createElement(tag){return new Element(tag);}};
  class Element {
    constructor(tag){this.tagName=tag;this.children=[];this.ownerDocument=document;this.attributes={};this.classList={toggle(){}};}
    set id(value){this._id=value;nodes.set(value,this);}get id(){return this._id;}
    append(...children){
      for(const child of children){
        if(typeof child==='object'){
          if(child.parentNode)child.parentNode.children=child.parentNode.children.filter(old=>old!==child);
          child.parentNode=this;
        }
        this.children.push(child);
      }
    }
    replaceChildren(...children){this.children=[];this.append(...children);}
    querySelector(selector){return this.children.filter(child=>typeof child==='object').map(child=>`#${child.id}`===selector?child:child.querySelector(selector)).find(Boolean)??null;}
    setAttribute(key,value){this.attributes[key]=value;}setCustomValidity(value){this.validity=value;}
  }
  let settings=routingSettings(),availability={glaciers:{available:true},satellite:{available:true}},display={};
  const container=new Element('div'),changes=[],displayChanges=[],errors=[];
  const mode=new Element('div'),backroads=new Element('div'),heatmapDisplay=new Element('div');
  mode.id='routing-activity-controls';backroads.id='routing-backroad-control';heatmapDisplay.id='routing-heatmap-options';
  mode.append(backroads,heatmapDisplay);
  const controls=createRoutingConsiderations(container,{storage,sections:{activity:[mode]},onChange(value){settings=routingSettings(value);changes.push(settings);controls.update(settings,availability,display);},onDisplayChange(key,value){display={...display,[key]:value};displayChanges.push({key,value});controls.update(settings,availability,display);},onError:message=>errors.push(message)});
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

test('routing controls keep mode above separate trail and Strava columns without losing existing controls',async()=>{
  const h=await harness(),groups=h.container.children.filter(node=>node.className==='consideration-group');
  assert.deepEqual(groups.map(node=>node.children[0].textContent),['Water & glaciers','Vegetation','Trails & activity','Terrain']);
  const descendants=node=>[node,...(node.children||[]).flatMap(child=>typeof child==='object'?descendants(child):[])];
  const groupIds=group=>new Set(descendants(group).map(node=>node.id).filter(Boolean));
  const water=groupIds(groups[0]),vegetation=groupIds(groups[1]),activity=groupIds(groups[2]),terrain=groupIds(groups[3]);
  for(const id of ['consider-useWater','consider-glaciers','consider-copernicusWater','consider-streamCrossings','consider-show-streams','consider-waterBufferMeters','consider-satelliteWaterBufferMeters'])assert.ok(water.has(id),id);
  assert.ok(vegetation.has('consider-copernicusVegetation'));
  for(const id of ['consider-trailCost','consider-heatmapCost','consider-leaveTrail','consider-leaveHeatmap','consider-heatmapCenter'])assert.ok(activity.has(id),id);
  assert.ok(terrain.has('weight-distance'));assert.ok(terrain.has('consider-ascent'));
  const mode=h.nodes.get('routing-activity-controls'),columns=groups[2].children[1].children[1];
  assert.equal(groups[2].children[1].children[0],mode);
  assert.deepEqual(columns.children.map(node=>node.id),['consideration-activity-trails','consideration-activity-strava']);
  const [trails,strava]=columns.children.map(groupIds);
  for(const id of ['consider-trailCost','consider-leaveTrail','consider-includeRoads','consider-trailVegetationPercent','routing-backroad-control']){
    assert.ok(trails.has(id),id);assert.ok(!strava.has(id),id);
  }
  for(const id of ['consider-heatmapCost','consider-leaveHeatmap','consider-heatmapCenter','consider-heatmapGradualExit','consider-heatmapExcludeRoads','heatmap-strength-curve','routing-heatmap-options']){
    assert.ok(strava.has(id),id);assert.ok(!trails.has(id),id);
  }
  const backroadRow=h.nodes.get('routing-backroad-control');
  const includeRoads=h.nodes.get('consider-includeRoads').parentNode;
  assert.equal(backroadRow.parentNode,includeRoads.parentNode);
  assert.equal(backroadRow.parentNode.children.indexOf(backroadRow),includeRoads.parentNode.children.indexOf(includeRoads)+1);
  assert.equal(mode.querySelector('#routing-backroad-control'),null);
  assert.equal(mode.querySelector('#routing-heatmap-options'),null);
  const displayDetails=h.nodes.get('routing-heatmap-options').parentNode;
  assert.equal(displayDetails.hidden,true);
  h.toggle('consider-heatmapCost',true);assert.equal(displayDetails.hidden,false);
  const {WEIGHT_FIELDS}=await import('../tools/route-review/routing-config.mjs');
  for(const field of WEIGHT_FIELDS)assert.ok(h.nodes.has(`weight-${field.key}`),field.key);
});

test('routing groups remember independent disclosure choices without changing settings or remounting controls',async()=>{
  const saved=new Map(),storage={getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value)};
  const h=await harness({storage}),group=id=>h.nodes.get(`consideration-group-${id}`);
  for(const id of ['water','vegetation','activity','terrain'])assert.equal(group(id).open,true);
  h.toggle('consider-heatmapCost',true);h.toggle('consider-heatmapExcludeRoads',true);h.input('consider-heatmapRoadBufferMetres','45');
  const settings=h.settings,changes=h.changes.length,number=h.nodes.get('consider-heatmapRoadBufferMetres');
  group('vegetation').open=false;group('vegetation').ontoggle();
  group('activity').open=false;group('activity').ontoggle();
  assert.equal(group('water').open,true);assert.equal(group('terrain').open,true);
  assert.equal(h.settings,settings);assert.equal(h.changes.length,changes);
  h.update(settings);assert.equal(group('activity').open,false);assert.equal(h.nodes.get('consider-heatmapRoadBufferMetres'),number);
  group('activity').open=true;group('activity').ontoggle();
  h.input('consider-heatmapRoadBufferMetres','46');assert.equal(h.settings.heatmapRoadBufferMetres,46,'mounted input retains its handler after collapsing');
  const restored=await harness({storage});
  assert.equal(restored.nodes.get('consideration-group-vegetation').open,false);
  for(const id of ['water','activity','terrain'])assert.equal(restored.nodes.get(`consideration-group-${id}`).open,true,id);
});

test('malformed or unavailable disclosure storage leaves routing groups usable',async()=>{
  for(const raw of ['not json','null','[]','{"water":"closed","vegetation":false}']) {
    const h=await harness({storage:{getItem:()=>raw,setItem(){throw new Error('storage unavailable');}}});
    const water=h.nodes.get('consideration-group-water');assert.equal(water.open,true);
    water.open=false;assert.doesNotThrow(()=>water.ontoggle());
    h.toggle('consider-useWater',false);assert.equal(h.settings.useWater,false);
    assert.equal(h.errors.length,0,'disclosure storage must not block routing edits');
  }
});

test('Strava advanced options start collapsed and retain edits through open and close',async()=>{
  const h=await harness(),advanced=h.nodes.get('consideration-heatmap-advanced'),number=h.nodes.get('consider-heatmapRoadBufferMetres');
  assert.equal(advanced.open,false);
  h.toggle('consider-heatmapCost',true);advanced.open=true;
  h.toggle('consider-heatmapExcludeRoads',true);h.input('consider-heatmapRoadBufferMetres','52');
  const settings=h.settings,changes=h.changes.length;
  advanced.open=false;h.update(settings);
  assert.equal(advanced.open,false);assert.deepEqual(h.settings,settings);assert.equal(h.changes.length,changes);
  advanced.open=true;h.update(settings);
  assert.equal(advanced.open,true);assert.equal(h.nodes.get('consider-heatmapRoadBufferMetres'),number);
  assert.equal(number.value,52);h.input('consider-heatmapRoadBufferMetres','53');assert.equal(h.settings.heatmapRoadBufferMetres,53);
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

test('selecting unavailable data warns and returns the toggle to off without changing its weight',async()=>{
  const h=await harness(),availability={glaciers:{available:false,hint:'Mapped glacier outlines are not available for this study.'},satellite:{available:false,hint:'Configure Copernicus.'}};
  h.update(h.settings,availability);
  h.toggle('consider-glaciers',true);
  assert.equal(h.nodes.get('consider-glaciers').checked,false);assert.equal(h.settings.useGlaciers,false);
  assert.equal(h.settings.weights.glaciers,1);assert.match(h.errors.at(-1),/Glaciers switched off.*not available/);
  assert.equal(h.nodes.get('weight-status-glaciers').hidden,true,'availability help belongs in the tooltip, not a permanent paragraph');
  h.toggle('consider-copernicusWater',true);
  assert.equal(h.nodes.get('consider-copernicusWater').checked,false);assert.equal(h.settings.useCopernicusWater,false);
  assert.equal(h.nodes.get('weight-copernicusWater').disabled,true);assert.match(h.errors.at(-1),/Satellite water switched off.*Configure Copernicus/);
  h.update(h.settings,{glaciers:{available:true},satellite:{available:true}});
  assert.equal(h.nodes.get('consider-copernicusVegetation').disabled,false);
  h.toggle('consider-copernicusVegetation',true);h.input('weight-slider-copernicusVegetation','2.5');
  assert.equal(h.settings.useCopernicusVegetation,true);assert.equal(h.settings.weights.copernicusVegetation,2.5);
});

test('saved profiles drop confirmed unavailable layers while preserving weights, pending sources and valid empty coverage',async()=>{
  const {excludeUnavailableConsiderations}=await import('../tools/route-review/routing-considerations.mjs');
  const h=await harness(),value={...h.settings,useGlaciers:true,useVegetation:true,useCopernicusWater:true,useCopernicusSnow:true};
  const result=excludeUnavailableConsiderations(value,{glaciers:{available:false,hint:'No glacier data for this study.'},vegetation:{available:true},satellite:{available:false,pending:true}});
  assert.equal(result.settings.useGlaciers,false);assert.equal(value.useGlaciers,true,'the saved profile itself is unchanged');
  assert.equal(result.settings.weights,value.weights);assert.equal(result.settings.useVegetation,true,'available empty coverage remains a valid input');
  assert.equal(result.settings.useCopernicusWater,true);assert.equal(result.settings.useCopernicusSnow,true);
  assert.equal(result.warnings.length,1);assert.match(result.warnings[0],/Glaciers switched off/);
  assert.equal(excludeUnavailableConsiderations(value,{}).settings,value,'unresolved metadata is not absence');
  const missing=excludeUnavailableConsiderations(value,{satellite:{available:false,hint:'Configure Copernicus.'}});
  assert.equal(missing.settings.useCopernicusWater,false);assert.equal(missing.settings.useCopernicusSnow,false);
  assert.equal(missing.warnings.length,1,'related satellite settings share one warning');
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

test('roads and retained vegetation are independent options that survive trail toggles and profile normalization',async()=>{
  const h=await harness();assert.equal(h.settings.includeRoads,false);assert.equal(h.settings.trailVegetationPercent,0);
  h.toggle('consider-includeRoads',true);h.input('consider-slider-trailVegetationPercent','65');
  assert.equal(h.settings.includeRoads,true);assert.equal(h.settings.trailVegetationPercent,65);
  h.toggle('consider-trailCost',false);assert.equal(h.nodes.get('consider-includeRoads').disabled,true);assert.equal(h.nodes.get('consider-trailVegetationPercent').disabled,true);
  h.toggle('consider-trailCost',true);assert.equal(h.nodes.get('consider-includeRoads').checked,true);assert.equal(h.nodes.get('consider-trailVegetationPercent').value,65);
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  assert.deepEqual(routingSettings(JSON.parse(JSON.stringify(h.settings))),h.settings);
  for(const bad of [-1,101,'50',NaN])assert.throws(()=>routingSettings({...h.settings,trailVegetationPercent:bad}),/between 0 and 100/);
  assert.throws(()=>routingSettings({...h.settings,includeRoads:'yes'}),/Invalid routing consideration/);
  const before=h.changes.length;h.input('consider-trailVegetationPercent','101');assert.equal(h.changes.length,before);
});

test('stream crossings keep an independent weight and eye, and unsupported coverage switches off cleanly',async()=>{
  const h=await harness();
  assert.equal(h.settings.useStreamCrossings,false);assert.equal(h.settings.weights.streamCrossings,100);
  assert.equal(h.nodes.get('weight-streamCrossings').disabled,true);assert.equal(h.nodes.get('consider-show-streams').disabled,true);
  h.toggle('consider-streamCrossings',true);h.input('weight-slider-streamCrossings','350');
  assert.equal(h.settings.useStreamCrossings,true);assert.equal(h.settings.weights.streamCrossings,350);
  const settings=h.settings,count=h.changes.length;
  h.toggle('consider-show-streams',false);assert.equal(h.settings,settings);assert.equal(h.changes.length,count);
  assert.deepEqual(h.displayChanges.at(-1),{key:'streams',value:false});
  h.toggle('consider-streamCrossings',false);h.toggle('consider-streamCrossings',true);
  assert.equal(h.settings.weights.streamCrossings,350);assert.equal(h.nodes.get('consider-show-streams').checked,false);
  h.update(h.settings,{streams:{available:false,hint:'Streams are unavailable for this basemap.'}});
  h.toggle('consider-streamCrossings',true);assert.equal(h.settings.useStreamCrossings,false);assert.match(h.errors.at(-1),/Stream crossings switched off/);
  assert.equal(h.nodes.get('weight-streamCrossings').max,2000);assert.equal(h.nodes.get('weight-streamCrossings').step,25);
  assert.match(h.nodes.get('weight-help-streamCrossings').textContent,/Cost = weight ×.*stream crossings/);
});

test('intermittent water has independent avoidance, margin and visibility; unsupported selection warns without failing',async()=>{
  const h=await harness(),number=h.nodes.get('weight-intermittentWater');
  assert.equal(h.settings.useIntermittentWater,true);assert.equal(number.value,100);
  assert.match(number.attributes['aria-label'],/Wetlands & tidal areas avoidance \(%\)/);
  h.input('weight-slider-intermittentWater','60');h.input('consider-slider-intermittentWaterBufferMeters','25');
  assert.equal(h.settings.weights.intermittentWater,60);assert.equal(h.settings.intermittentWaterBufferMeters,25);
  assert.equal(h.settings.weights.water,100);assert.equal(h.settings.waterBufferMeters,0);
  const before=h.settings,count=h.changes.length;
  h.toggle('consider-show-intermittentWater',false);assert.equal(h.settings,before);assert.equal(h.changes.length,count);
  h.toggle('consider-intermittentWater',false);assert.equal(number.disabled,true);
  h.toggle('consider-intermittentWater',true);assert.equal(number.value,60);assert.equal(h.nodes.get('consider-intermittentWaterBufferMeters').value,25);
  assert.equal(h.nodes.get('consider-show-intermittentWater').checked,false);
  h.update(h.settings,{intermittentWater:{available:false,hint:'Only available for the Canadian basemap.'}});
  h.toggle('consider-intermittentWater',true);assert.equal(h.settings.useIntermittentWater,false);
  assert.match(h.errors.at(-1),/Wetlands & tidal areas switched off.*Canadian/);
  assert.equal(h.settings.weights.intermittentWater,60);assert.equal(h.settings.intermittentWaterBufferMeters,25);
});

test('gradual exits and optional refunds use settings changes without altering the departure weight',async()=>{
  const h=await harness(),gradual=h.nodes.get('consider-heatmapGradualExit'),refund=h.nodes.get('consider-heatmapExitRefund');
  assert.equal(gradual.checked,false);assert.equal(gradual.disabled,true);assert.equal(refund.disabled,true);
  h.toggle('consider-heatmapCost',true);assert.equal(gradual.disabled,false);assert.equal(refund.disabled,true);
  h.toggle('consider-heatmapGradualExit',true);assert.equal(h.settings.heatmapGradualExit,true);assert.equal(refund.disabled,false);
  assert.match(h.nodes.get('weight-help-leaveHeatmap').textContent,/off-trace metres \/ 50/);
  h.toggle('consider-heatmapExitRefund',true);assert.equal(h.settings.heatmapExitRefund,true);
  assert.match(h.nodes.get('weight-help-leaveHeatmap').textContent,/refunds the partial fee/);
  h.toggle('consider-heatmapGradualExit',false);assert.equal(refund.disabled,true);assert.equal(refund.checked,true,'disabling gradual mode retains the refund preference');
  assert.match(h.nodes.get('weight-help-leaveHeatmap').textContent,/full penalty/);
  assert.equal(h.settings.weights.leaveHeatmap,100);
  h.toggle('consider-leaveHeatmap',false);assert.equal(gradual.disabled,true);
  assert.equal(h.changes.length,5,'each checkbox edit follows the existing route settings callback');
});

test('strength curve and drop controls change routing settings independently and retain disabled choices',async()=>{
  const h=await harness(),curve=h.nodes.get('heatmap-strength-curve'),drop=h.nodes.get('consider-heatmapDrop');
  assert.equal(curve.tagName,'select');
  assert.deepEqual(curve.children.map(({value})=>value),['linear','sqrt','fourth-root']);
  assert.equal(curve.value,'linear');assert.equal(curve.disabled,true);
  h.input(curve.id,'sqrt');assert.equal(h.changes.length,0,'disabled curves cannot change routing');
  assert.equal(drop.checked,false);assert.equal(drop.disabled,true);assert.equal(h.nodes.get('weight-heatmapDrop').value,200);
  h.toggle('consider-heatmapCost',true);
  const preserved={...h.settings},weights={...h.settings.weights};
  h.input(curve.id,'sqrt');assert.equal(h.settings.heatmapStrengthCurve,'sqrt');assert.equal(curve.value,'sqrt');
  h.input(curve.id,'fourth-root');assert.equal(h.settings.heatmapStrengthCurve,'fourth-root');assert.deepEqual(h.settings.weights,weights);
  for(const key of ['heatmapProcessing','heatmapSource','heatmapAreaIntegration','heatmapGradualExit','heatmapExitRefund','maxSlopeDegrees','maxRouteSlopeDegrees'])assert.equal(h.settings[key],preserved[key],key);
  h.toggle('consider-heatmapDrop',true);assert.equal(h.settings.heatmapStrengthDrop,true);assert.equal(h.nodes.get('weight-heatmapDrop').disabled,false);
  h.input('weight-slider-heatmapDrop','425');assert.equal(h.settings.weights.heatmapDrop,425);assert.equal(h.nodes.get('weight-heatmapDrop').value,425);
  h.toggle('consider-heatmapDrop',false);assert.equal(h.settings.weights.heatmapDrop,425);assert.equal(h.nodes.get('weight-heatmapDrop').disabled,true);
  h.toggle('consider-heatmapDrop',true);assert.equal(h.settings.weights.heatmapDrop,425);
  const valid=h.settings;h.input('weight-heatmapDrop','-1');assert.equal(h.settings,valid);assert.equal(h.errors.length,1);
  h.toggle('consider-heatmapCost',false);assert.equal(curve.disabled,true);assert.equal(drop.disabled,true);assert.equal(h.settings.heatmapStrengthDrop,true);
  h.toggle('consider-heatmapCost',true);assert.equal(curve.disabled,false);assert.equal(curve.value,'fourth-root');assert.equal(drop.checked,true);assert.equal(h.settings.weights.heatmapDrop,425);
  assert.equal(h.displayChanges.length,0,'trial controls never emit display-only changes');
  assert.equal(h.changes.length,9,'each successful edit takes the existing route settings callback');
  h.update({...h.settings,heatmapStrengthCurve:'linear'});assert.equal(h.nodes.get(curve.id),curve,'render updates retain mounted controls');
  assert.equal(curve.value,'linear');
  h.input(curve.id,'linear');h.input(curve.id,'invalid');
  assert.equal(h.changes.length,9,'unchanged or invalid curve selections cannot recalculate');
});

test('road heat exclusion is opt-in, preserves its buffer, and is independent of trail and road routing',async()=>{
  const h=await harness(),toggle=h.nodes.get('consider-heatmapExcludeRoads'),number=h.nodes.get('consider-heatmapRoadBufferMetres'),slider=h.nodes.get('consider-slider-heatmapRoadBufferMetres');
  assert.equal(toggle.checked,false);assert.equal(toggle.disabled,true);assert.equal(number.disabled,true);assert.equal(number.value,30);
  for(const control of [number,slider]){assert.equal(control.min,0);assert.equal(control.max,100);assert.equal(control.step,1);}
  h.update({...h.settings,useTrails:false,includeRoads:false,useHeatmap:true});
  assert.equal(toggle.disabled,false);assert.equal(slider.disabled,true);
  const preserved={...h.settings},weights={...h.settings.weights};
  h.toggle('consider-heatmapExcludeRoads',true);assert.equal(h.settings.heatmapExcludeRoads,true);assert.equal(number.disabled,false);
  h.input('consider-slider-heatmapRoadBufferMetres','47');assert.equal(h.settings.heatmapRoadBufferMetres,47);assert.equal(number.value,47);
  h.toggle('consider-heatmapExcludeRoads',false);assert.equal(number.disabled,true);assert.equal(number.value,47);
  h.toggle('consider-heatmapExcludeRoads',true);assert.equal(number.value,47);
  for(const key of ['useTrails','includeRoads','heatmapSource','heatmapProcessing','heatmapAreaIntegration','heatmapStrengthCurve','maxSlopeDegrees','maxRouteSlopeDegrees'])assert.equal(h.settings[key],preserved[key],key);
  assert.deepEqual(h.settings.weights,weights);assert.equal(h.displayChanges.length,0);
  for(const value of ['-1','101','']){const valid=h.settings;h.input('consider-heatmapRoadBufferMetres',value);assert.equal(h.settings,valid);}
  assert.equal(h.errors.length,3);assert.match(number.validity,/0 and 100/);
  h.input('consider-heatmapRoadBufferMetres','0');assert.equal(h.settings.heatmapRoadBufferMetres,0);assert.equal(number.validity,'');
  h.input('consider-heatmapRoadBufferMetres','100');assert.equal(h.settings.heatmapRoadBufferMetres,100);
  h.toggle('consider-heatmapCost',false);assert.equal(toggle.disabled,true);assert.equal(number.disabled,true);assert.equal(toggle.checked,true);
  h.toggle('consider-heatmapCost',true);assert.equal(toggle.checked,true);assert.equal(number.disabled,false);assert.equal(number.value,100);
  assert.equal(h.changes.length,8,'successful controls use the existing route settings callback');
});

test('mapped water, wetlands, streams and glaciers are grouped before satellite controls',async()=>{
  const {nodes}=await harness();
  const grid=nodes.get('consideration-group-water').children[1];
  assert.deepEqual(grid.children.map(card=>card.className==='consideration-satellite-divider'
    ?card.textContent:card.children.find(child=>child.type==='number'&&child.id?.startsWith('weight-'))?.id),[
    'weight-water','weight-intermittentWater','weight-streamCrossings','weight-glaciers','Satellite','weight-copernicusWater','weight-copernicusSnow',
  ]);
});


test('the Strava eye cannot hide heat the active router is using',async()=>{
  const h=await harness();
  const eye=h.nodes.get('consider-show-heatmap');
  h.toggle('consider-heatmapCost',true);
  h.update(h.settings,{}, {heatmap:false,heatmapRequired:true});
  assert.equal(eye.checked,true);
  assert.equal(eye.disabled,true);
  assert.match(eye.parentNode.title,/Switch Strava off/);
});
