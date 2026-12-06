import {WEIGHT_FIELDS,WATER_BUFFER_METERS} from './routing-config.mjs';
import {createCostPlotControls} from './cost-plots.mjs';

const sources={
  water:{flag:'useWater',label:'Mapped water',availability:'water',display:'water'},
  intermittentWater:{flag:'useIntermittentWater',label:'Wetlands & tidal areas',availability:'intermittentWater',display:'intermittentWater'},
  streamCrossings:{flag:'useStreamCrossings',label:'Stream crossings',availability:'streams',display:'streams'},
  vegetation:{flag:'useVegetation',label:'Mapped vegetation',availability:'vegetation',display:'vegetation'},
  copernicusSnow:{flag:'useCopernicusSnow',label:'Satellite snow / ice',availability:'satellite',display:'satelliteSnow'},
  trailCost:{flag:'useTrails',label:'Mapped trails',availability:'trails',display:'trails'},
  heatmapCost:{flag:'useHeatmap',label:'Strava heatmap',availability:'heatmap',display:'heatmap'},
  heatmapDrop:{flag:'heatmapStrengthDrop',label:'Penalize strength drops',availability:'heatmap'},
  glaciers:{flag:'useGlaciers',label:'Glaciers',availability:'glaciers',display:'glaciers'},
  copernicusWater:{flag:'useCopernicusWater',label:'Satellite water',availability:'satellite',display:'satelliteWater'},
  copernicusVegetation:{flag:'useCopernicusVegetation',label:'Satellite vegetation',availability:'satellite',display:'satelliteVegetation'},
};
const parents={leaveTrail:'useTrails',leaveHeatmap:'useHeatmap',heatmapCenter:'useHeatmap',heatmapDrop:'useHeatmap'};

// Only confirmed unavailable sources are removed. An unresolved capability or
// a transient download failure must not be mistaken for an absent layer.
export function excludeUnavailableConsiderations(value,availability={}) {
  const disabled={},groups=new Map();
  for(const source of Object.values(sources)) {
    const status=availability[source.availability];
    if(!value[source.flag]||status?.available!==false||status.pending)continue;
    disabled[source.flag]=false;
    if(!groups.has(source.availability))groups.set(source.availability,{labels:[],hint:status.hint||'Data is unavailable for this study.'});
    groups.get(source.availability).labels.push(source.label);
  }
  return {settings:groups.size?{...value,...disabled}:value,
    warnings:[...groups.values()].map(({labels,hint})=>`${labels.join(', ')} switched off. ${hint}`)};
}
const fieldGroups=[
  {id:'water',label:'Water & glaciers',fields:['water','intermittentWater','streamCrossings','glaciers','copernicusWater','copernicusSnow']},
  {id:'vegetation',label:'Vegetation',fields:['vegetation','copernicusVegetation']},
  {id:'activity',label:'Trails & activity'},
  {id:'terrain',label:'Terrain',fields:['distance','ascent','descent','crossSlope','spur','gully','steepGrade']},
];

// Keep inputs mounted while values change so sliders retain pointer and keyboard focus.
export function createRoutingConsiderations(container,{onChange,onError=()=>{},onUnavailable=onError,onDisplayChange=()=>{},sections={},afterSections={},heatmapIntegration,smoothing,storage}) {
  const doc=container.ownerDocument,rows=[],margins=[],displays=[],remembered=new Map();
  let settings,availability={},display={};
  const plots=createCostPlotControls(doc,()=>settings);
  const disclosureKey='qtopo-routing-consideration-groups';
  let disclosureState={};
  try {
    storage??=globalThis.localStorage;
    const saved=JSON.parse(storage?.getItem(disclosureKey)||'{}');
    if(saved&&typeof saved==='object'&&!Array.isArray(saved))for(const {id}of fieldGroups)if(typeof saved[id]==='boolean')disclosureState[id]=saved[id];
  }catch{}
  const element=(tag,className)=>{const node=doc.createElement(tag);if(className)node.className=className;return node;};
  const input=(type,id)=>{const node=element('input');node.type=type;node.id=id;return node;};
  function commit(next,control) {
    try{const result=excludeUnavailableConsiderations(next,availability);onChange(result.settings);control?.setCustomValidity('');if(result.warnings.length)onUnavailable(result.warnings.join(' '));}
    catch(error){control?.setCustomValidity(error.message);onError(error.message);}
  }
  const visibilityNote=element('p','sr-only');
  visibilityNote.id='consideration-visibility-help';visibilityNote.textContent='Show on map changes visibility only.';
  container.replaceChildren(visibilityNote);
  function addDisplay(heading,key,flag,labelText) {
    const label=element('label','compact-check consideration-display'),toggle=input('checkbox',`consider-show-${key}`);
    toggle.setAttribute('aria-label',`Show ${labelText.toLowerCase()} on map`);
    toggle.setAttribute('aria-describedby',visibilityNote.id);
    const text=element('span','sr-only');text.textContent='Show on map';label.append(toggle,text);heading.append(label);
    toggle.onchange=()=>{
      const previous=display[key]!==false;
      try{onDisplayChange(key,toggle.checked);display={...display,[key]:toggle.checked};}
      catch(error){toggle.checked=previous;onError(error.message);}
    };
    displays.push({toggle,label,key,flag});
  }
  function addMargin(card,key,flag,labelText,availabilityKey) {
    const row=element('div','consideration-margin'),label=element('label'),number=input('number',`consider-${key}`),slider=input('range',`consider-slider-${key}`);
    row.title='Extends water avoidance by this many ground metres. Margin cost uses the same water signal × 100 × p/(100-p) as the source. At 100%, the margin also blocks crossing.';
    label.htmlFor=number.id;label.textContent=`${labelText} (m)`;
    for(const control of [number,slider]) {
      Object.assign(control,{min:WATER_BUFFER_METERS.min,max:WATER_BUFFER_METERS.max,step:WATER_BUFFER_METERS.step});
      control.setAttribute('aria-label',`${labelText} in metres${control===slider?' slider':''}`);
    }
    const apply=control=>{
      const value=control.value===''?NaN:Number(control.value);
      if(!Number.isFinite(value)||value<WATER_BUFFER_METERS.min||value>WATER_BUFFER_METERS.max) {
        const message=`${labelText} must be between ${WATER_BUFFER_METERS.min} and ${WATER_BUFFER_METERS.max} metres`;
        number.setCustomValidity(message);onError(message);return;
      }
      commit({...settings,[key]:value},number);
    };
    number.onchange=()=>apply(number);slider.oninput=()=>apply(slider);
    row.append(label,slider,number);card.append(row);margins.push({row,number,slider,key,flag,availabilityKey});
  }
  let roads,trailVegetation,gradualExit,exitRefund,heatmapRoadControls,curveSelect,activityMapDisplay;
  function addHeatmapRoadOptions(parent) {
    const card=element('div','consideration-card'),label=element('label','compact-check'),toggle=input('checkbox','consider-heatmapExcludeRoads');
    card.title='Ignore and hide all Strava heat inside the road buffer, including crossings, within the loaded study heatmap. Applies to Original and Processed, v19 and v20. Works independently of mapped trails and Include roads.';
    label.append(toggle,'Ignore heat near roads');toggle.onchange=()=>commit({...settings,heatmapExcludeRoads:toggle.checked},toggle);
    const row=element('div','consideration-margin'),caption=element('label'),number=input('number','consider-heatmapRoadBufferMetres'),slider=input('range','consider-slider-heatmapRoadBufferMetres');
    caption.htmlFor=number.id;caption.textContent='Road buffer (m)';row.title='Ground distance from each mapped road; 30 m extends 30 m on either side.';
    for(const control of [number,slider]){Object.assign(control,{min:0,max:100,step:1});control.setAttribute('aria-label',`Road buffer (m)${control===slider?' slider':''}`);}
    const apply=control=>{
      const value=control.value===''?NaN:Number(control.value);
      if(!Number.isFinite(value)||value<0||value>100){const message='Road buffer must be between 0 and 100 metres';number.setCustomValidity(message);onError(message);return;}
      commit({...settings,heatmapRoadBufferMetres:value},number);
    };
    number.onchange=()=>apply(number);slider.oninput=()=>apply(slider);
    row.append(caption,slider,number);card.append(label,row);parent.append(card);heatmapRoadControls={toggle,number,slider};
    card.className+=' has-cost-plot';plots.add(card,'roads','Ignore heat near roads');
  }
  function addHeatmapStrengthOptions(parent) {
    const row=element('div','heatmap-options has-cost-plot'),caption=element('label','overlay-heading');
    row.id='routing-heatmap-strength';caption.textContent='Strength curve';plots.add(row,'strengthCurve','Strength curve');
    curveSelect=element('select');curveSelect.id='heatmap-strength-curve';caption.htmlFor=curveSelect.id;
    curveSelect.title='Apply after any band averaging. Square root and Fourth root give weaker heat more influence on travel and vegetation costs. Linear keeps the original strength. Recognition and slope checks use unchanged evidence.';
    const options=[['linear','Linear'],['sqrt','Square root'],['fourth-root','Fourth root']];
    for(const [value,label]of options) {
      const option=element('option');option.value=value;option.textContent=label;curveSelect.append(option);
    }
    curveSelect.onchange=()=>{
      if(curveSelect.disabled||!options.some(([value])=>value===curveSelect.value))return;
      if(curveSelect.value!==(settings.heatmapStrengthCurve??'linear'))commit({...settings,heatmapStrengthCurve:curveSelect.value},curveSelect);
    };
    row.append(caption,curveSelect);parent.append(row);
  }
  function addHeatmapExitOptions(card) {
    const label=element('label','compact-check consideration-trail-options');
    gradualExit=input('checkbox','consider-heatmapGradualExit');
    label.append(gradualExit,'Gradual exit penalty');
    label.title='Spread the exit penalty over the first 50 m travelled off trace after following it for about 24 m. Off: charge the full penalty when leaving.';
    gradualExit.onchange=()=>commit({...settings,heatmapGradualExit:gradualExit.checked},gradualExit);card.append(label);
    const refundLabel=element('label','compact-check consideration-trail-options');
    exitRefund=input('checkbox','consider-heatmapExitRefund');refundLabel.append(exitRefund,'Refund on rejoining');
    refundLabel.title='With Gradual exit penalty: rejoining before 50 m off trace refunds the partial exit fee. A completed 50 m departure keeps its full charge.';
    exitRefund.onchange=()=>commit({...settings,heatmapExitRefund:exitRefund.checked},exitRefund);card.append(refundLabel);
  }
  function addTrailOptions(card,backroads) {
    const label=element('label','compact-check consideration-trail-options');
    roads=input('checkbox','consider-includeRoads');label.append(roads,'Include roads');
    label.title='Include published road lines with the trail cost multiplier and retained vegetation setting. Road access is not verified.';
    roads.onchange=()=>commit({...settings,includeRoads:roads.checked},roads);card.append(label);
    if(backroads)card.append(backroads);
    const row=element('div','consideration-margin'),caption=element('label'),number=input('number','consider-trailVegetationPercent'),slider=input('range','consider-slider-trailVegetationPercent');
    row.title='Vegetation cost on trails and included roads = normal vegetation cost × retained percentage / 100 × (1 − Strava strength). Applies to mapped and satellite vegetation. 0% removes vegetation cost; 100% retains it all before any Strava reduction.';
    caption.htmlFor=number.id;caption.textContent='Vegetation retained (%)';
    for(const control of [number,slider]){Object.assign(control,{min:0,max:100,step:1});control.setAttribute('aria-label',`Trail vegetation cost retained (%)${control===slider?' slider':''}`);control.title=row.title;}
    const apply=control=>{const value=control.value===''?NaN:Number(control.value);if(!Number.isFinite(value)||value<0||value>100){onError('Trail vegetation retained must be between 0 and 100 percent');return;}commit({...settings,trailVegetationPercent:value},control);};
    number.onchange=()=>apply(number);slider.oninput=()=>apply(slider);row.append(caption,slider,number);card.append(row);trailVegetation={number,slider};
  }
  function addField(parent,key,{heatmapDisplay,backroads}={}) {
    const field=WEIGHT_FIELDS.find(field=>field.key===key),source=sources[key],labelText=source?.label||field.label;
    const column=['heatmapCost','copernicusWater','copernicusVegetation','copernicusSnow'].includes(key)?' consideration-right':source?' consideration-left':'';
    const row=element('div','weight-row consideration-weight consideration-card'+column),heading=element('div','consideration-heading'),label=element('label'),number=input('number',`weight-${field.key}`),slider=input('range',`weight-slider-${field.key}`),help=element('span','sr-only'),status=element('span','weight-help consideration-status');
    const toggle=source||field.min===0?input('checkbox',field.key==='water'?'consider-useWater':`consider-${field.key}`):null;
    if(toggle){label.className='compact-check';label.append(toggle,labelText);}
    else{label.htmlFor=number.id;label.textContent=`${labelText} (required)`;}
    heading.append(label);
    if(source?.display)addDisplay(heading,source.display,source.flag,labelText);
    row.className+=' has-cost-plot';plots.add(heading,key,labelText);
    help.id=`weight-help-${field.key}`;help.textContent=field.help;row.title=field.help;
    status.id=`weight-status-${field.key}`;status.hidden=true;
    for(const control of [number,slider]) {
      control.min=field.min;control.max=field.max;control.step=field.step;
      control.setAttribute('aria-label',key==='heatmapDrop'?`Strength drop penalty${control===slider?' slider':''}`:`${labelText} ${['water','intermittentWater','copernicusWater'].includes(key)?'avoidance (%)':source&&key!=='streamCrossings'?'strength':'weight'}${control===slider?' slider':''}`);
      control.setAttribute('aria-describedby',`${help.id} ${status.id}`);
    }
    if(toggle) {
      toggle.setAttribute('aria-describedby',`${help.id} ${status.id}`);
      toggle.onchange=()=>{
        if(source)return commit({...settings,[source.flag]:toggle.checked},toggle);
        const value=toggle.checked?(remembered.get(field.key)||field.value):0;
        commit({...settings,weights:{...settings.weights,[field.key]:value}},toggle);
      };
    }
    const apply=control=>{
      const value=control.value===''?NaN:Number(control.value);
      if(!Number.isFinite(value)||value<field.min||value>field.max){const message=`${field.label} must be between ${field.min} and ${field.max}`;number.setCustomValidity(message);onError(message);return;}
      commit({...settings,weights:{...settings.weights,[field.key]:value}},number);
    };
    number.onchange=()=>apply(number);slider.oninput=()=>apply(slider);
    row.append(heading,slider,number,help);
    row.append(status);
    if(key==='trailCost')addTrailOptions(row,backroads);
    if(key==='heatmapCost') {
      row.className+=' consideration-heatmap';
      if(heatmapDisplay){
        const summary=element('summary');
        activityMapDisplay=element('details','consideration-heatmap-advanced');
        summary.textContent='Map display';activityMapDisplay.append(summary,heatmapDisplay);row.append(activityMapDisplay);
      }
      const advanced=element('details','consideration-heatmap-advanced'),summary=element('summary'),options=element('div','consideration-heatmap-options');
      advanced.id='consideration-heatmap-advanced';advanced.open=false;summary.textContent='Advanced';advanced.append(summary,options);
      addHeatmapStrengthOptions(options);
      if(heatmapIntegration){options.append(heatmapIntegration);heatmapIntegration.className+=' has-cost-plot';plots.add(heatmapIntegration,'integration','Average heat across path');}
      addHeatmapRoadOptions(options);addField(options,'heatmapDrop');addField(options,'leaveHeatmap');addField(options,'heatmapCenter');row.append(advanced);
    }
    if(key==='leaveHeatmap')addHeatmapExitOptions(row);
    if(key==='water')addMargin(row,'waterBufferMeters',source.flag,'Shoreline clearance');
    if(key==='intermittentWater')addMargin(row,'intermittentWaterBufferMeters',source.flag,'Avoidance margin',source.availability);
    if(key==='copernicusWater')addMargin(row,'satelliteWaterBufferMeters',source.flag,'Avoidance margin',source.availability);
    parent.append(row);rows.push({field,source,row,number,slider,toggle,status,help});
  }
  for(const group of fieldGroups) {
    const section=element('details','consideration-group'),summary=element('summary'),grid=element('div','consideration-grid');
    section.id=`consideration-group-${group.id}`;summary.textContent=group.label;section.open=disclosureState[group.id]!==false;
    section.ontoggle=()=>{
      disclosureState[group.id]=section.open;
      try{storage?.setItem(disclosureKey,JSON.stringify(disclosureState));}catch{}
    };
    section.append(summary,grid);container.append(section);
    for(const node of sections[group.id]||[])if(node)grid.append(node);
    if(group.id==='activity'){
      const mode=(sections.activity||[]).find(node=>node?.id==='routing-activity-controls');
      const backroads=mode?.querySelector('#routing-backroad-control');
      const heatmapDisplay=mode?.querySelector('#routing-heatmap-options');
      const columns=element('div','consideration-activity-columns'),trails=element('div','consideration-activity-column'),strava=element('div','consideration-activity-column');
      trails.id='consideration-activity-trails';strava.id='consideration-activity-strava';
      columns.append(trails,strava);grid.append(columns);
      addField(trails,'trailCost',{backroads});
      addField(trails,'leaveTrail');
      addField(strava,'heatmapCost',{heatmapDisplay});
    }
    for(const key of group.fields||[]){
      if(group.id==='water'&&key==='copernicusWater'){
        const divider=element('p','consideration-satellite-divider');
        divider.textContent='Satellite';grid.append(divider);
      }
      addField(grid,key);
    }
    if(group.id==='terrain'&&smoothing){grid.append(smoothing);smoothing.className+=' has-cost-plot';plots.add(smoothing,'smoothing','Smooth route bends');}
    for(const node of afterSections[group.id]||[])if(node)section.append(node);
  }
  function update(value,available={},displayValue={}) {
    settings=value;availability=available;display=displayValue;
    if(activityMapDisplay)activityMapDisplay.hidden=settings.useHeatmap!==true;
    roads.checked=settings.includeRoads===true;roads.disabled=settings.useTrails!==true||availability.trails?.available===false;
    gradualExit.checked=settings.heatmapGradualExit===true;gradualExit.disabled=settings.useHeatmap!==true||settings.weights.leaveHeatmap===0;
    exitRefund.checked=settings.heatmapExitRefund===true;exitRefund.disabled=gradualExit.disabled||!settings.heatmapGradualExit;
    heatmapRoadControls.toggle.checked=settings.heatmapExcludeRoads===true;heatmapRoadControls.toggle.disabled=settings.useHeatmap!==true;
    for(const control of [heatmapRoadControls.number,heatmapRoadControls.slider]){control.value=settings.heatmapRoadBufferMetres??30;control.disabled=settings.useHeatmap!==true||!settings.heatmapExcludeRoads;}
    curveSelect.value=settings.heatmapStrengthCurve??'linear';
    curveSelect.disabled=settings.useHeatmap!==true||availability.heatmap?.available===false;
    for(const control of Object.values(trailVegetation)){control.value=settings.trailVegetationPercent??0;control.disabled=roads.disabled;}
    for(const {field,source,row,number,slider,toggle,status,help} of rows) {
      const value=settings.weights[field.key];if(value>0)remembered.set(field.key,value);
      const checked=source?settings[source.flag]===true:field.min===0?value>0:true;
      const unavailable=source?.availability&&availability[source.availability]?.available===false;
      const parentOff=parents[field.key]&&settings[parents[field.key]]!==true;
      const inactive=!checked||parentOff||unavailable;
      if(toggle){toggle.checked=checked;toggle.disabled=!!parentOff;}
      number.value=slider.value=value;number.disabled=slider.disabled=!!inactive;
      row.classList.toggle('inactive-weight',!!inactive);
      status.textContent=unavailable?availability[source.availability].hint||'Data unavailable for this study.':'';
      status.hidden=true;
      help.textContent=field.key==='leaveHeatmap'&&settings.heatmapGradualExit?`After about 24 m following a trace, cost = weight × off-trace metres / 50, capped at one full penalty. ${settings.heatmapExitRefund?'Rejoining before 50 m refunds the partial fee.':'Rejoining stops further charging.'} Required stops reset the history.`:field.help;
      row.title=unavailable?status.textContent:help.textContent;
    }
    for(const {row,number,slider,key,flag,availabilityKey} of margins) {
      const enabled=settings[flag]!==false,unavailable=availabilityKey&&availability[availabilityKey]?.available===false;
      number.value=slider.value=settings[key]??WATER_BUFFER_METERS.value;
      number.disabled=slider.disabled=!enabled||!!unavailable;row.hidden=!enabled;
    }
    for(const {toggle,label,key,flag} of displays) {
      const required=key==='heatmap'&&display.heatmapRequired===true;
      toggle.checked=required||display[key]!==false;toggle.disabled=required||settings[flag]!==true;
      label.title=required?'Shown while routing uses this heatmap. Switch Strava off to hide it.':
        toggle.disabled?'Enable this routing consideration to show it on the map.':'Changes map visibility only; the route is unchanged.';
    }
    plots.refresh();
  }
  return {update};
}
