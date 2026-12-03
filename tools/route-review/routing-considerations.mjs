import {WEIGHT_FIELDS} from './routing-config.mjs';

const sources={
  trailCost:{flag:'useTrails',label:'Mapped trails'},
  heatmapCost:{flag:'useHeatmap',label:'Strava heatmap'},
  glaciers:{flag:'useGlaciers',label:'Glaciers',availability:'glaciers'},
  copernicusWater:{flag:'useCopernicusWater',label:'Satellite water',availability:'satellite'},
  copernicusVegetation:{flag:'useCopernicusVegetation',label:'Satellite vegetation',availability:'satellite'},
};
const groups={leaveTrail:'useTrails',leaveHeatmap:'useHeatmap',heatmapCenter:'useHeatmap'};
const order=['trailCost','leaveTrail','heatmapCost','leaveHeatmap','heatmapCenter','glaciers','copernicusWater','copernicusVegetation','distance','ascent','descent','crossSlope','spur','gully','steepGrade'];

// Keep the same inputs while values change: replacing a range input on every
// input event interrupts pointer dragging and keyboard focus.
export function createRoutingConsiderations(container,{onChange,onError=()=>{}}) {
  const doc=container.ownerDocument,rows=[],remembered=new Map();
  let settings,availability={};
  const element=(tag,className)=>{const node=doc.createElement(tag);if(className)node.className=className;return node;};
  const input=(type,id)=>{const node=element('input');node.type=type;node.id=id;return node;};
  function commit(next,control) {
    try{onChange(next);control?.setCustomValidity('');}
    catch(error){control?.setCustomValidity(error.message);onError(error.message);}
  }
  const water=element('div','consideration-source'),waterLabel=element('label','compact-check'),waterToggle=input('checkbox','consider-useWater'),waterHelp=element('span','weight-help');
  waterHelp.id='consider-water-help';waterHelp.textContent='Exclude mapped water from the route.';
  waterToggle.setAttribute('aria-describedby',waterHelp.id);waterLabel.append(waterToggle,'Mapped water barriers');water.append(waterLabel,waterHelp);
  waterToggle.onchange=()=>commit({...settings,useWater:waterToggle.checked},waterToggle);
  container.replaceChildren(water);
  const fields=[...WEIGHT_FIELDS].sort((a,b)=>order.indexOf(a.key)-order.indexOf(b.key));
  for(const field of fields) {
    const source=sources[field.key],labelText=source?.label||field.label;
    const row=element('div',`weight-row consideration-weight${groups[field.key]?' consideration-detail':''}`),label=element('label'),number=input('number',`weight-${field.key}`),slider=input('range',`weight-slider-${field.key}`),help=element('span','sr-only'),status=element('span','weight-help consideration-status');
    const toggle=source||field.min===0?input('checkbox',`consider-${field.key}`):null;
    if(toggle){label.className='compact-check';label.append(toggle,labelText);}
    else{label.htmlFor=number.id;label.textContent=`${labelText} (required)`;}
    help.id=`weight-help-${field.key}`;help.textContent=field.help;row.title=field.help;
    status.id=`weight-status-${field.key}`;status.hidden=true;
    for(const control of [number,slider]){
      control.min=field.min;control.max=field.max;control.step=field.step;
      control.setAttribute('aria-label',`${labelText} ${source?'strength':'weight'}${control===slider?' slider':''}`);
      control.setAttribute('aria-describedby',`${help.id} ${status.id}`);
    }
    if(toggle){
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
    row.append(label,number,slider,help,status);container.append(row);
    rows.push({field,source,row,number,slider,toggle,status});
  }
  function update(value,available={}) {
    settings=value;availability=available;waterToggle.checked=settings.useWater!==false;
    for(const {field,source,row,number,slider,toggle,status} of rows) {
      const value=settings.weights[field.key];if(value>0)remembered.set(field.key,value);
      const checked=source?settings[source.flag]===true:field.min===0?value>0:true;
      const unavailable=source?.availability&&availability[source.availability]?.available===false;
      const parentOff=groups[field.key]&&settings[groups[field.key]]!==true;
      const inactive=!checked||parentOff||unavailable;
      if(toggle){toggle.checked=checked;toggle.disabled=!!parentOff||!!unavailable&&!checked;}
      number.value=slider.value=value;number.disabled=slider.disabled=!!inactive;
      row.classList.toggle('inactive-weight',!!inactive);
      status.textContent=unavailable?availability[source.availability].hint||'Data unavailable for this study.':'';
      status.hidden=!status.textContent;
    }
  }
  return {update};
}
