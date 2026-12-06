import {WEIGHT_FIELDS} from './routing-config.mjs';
import {blockedRouteRanges,blockedRouteWarning,ROUTE_COLORS} from './route-display.mjs';

const categories=[
  ['Travel',['distance','ascent','descent']],
  ['Terrain',['steepGrade','crossSlope','spur','gully']],
  ['Trails & Strava',['leaveTrail','leaveHeatmap','heatmapCenter','heatmapDrop']],
  ['Water & glaciers',['water','intermittentWater','copernicusWater','streamCrossings','glaciers','copernicusSnow']],
  ['Vegetation',['vegetation','copernicusVegetation']],
  ['Data coverage',['copernicusUnknown']],
];
export function costBreakdownGroups(breakdown={}) {
  const remaining=new Set(Object.keys(breakdown));
  const group=(label,keys)=>{
    const entries=keys.filter(key=>remaining.has(key)).map(key=>{
      remaining.delete(key);
      return {key,label:WEIGHT_FIELDS.find(f=>f.key===key)?.label||({copernicusUnknown:'Satellite data unknown'})[key]||key,value:breakdown[key]};
    });
    return {label,entries,total:entries.every(e=>Number.isFinite(e.value))?entries.reduce((n,e)=>n+e.value,0):null};
  };
  const result=categories.map(([label,keys])=>group(label,keys)).filter(g=>g.entries.length);
  if(remaining.size)result.push(group('Other',[...remaining]));
  return result;
}

export function renderCostRows(body,metrics) {
  const doc=body.ownerDocument,rows=[];
  const row=(label,value,className,heading=false)=>{
    const tr=doc.createElement('tr');tr.className=className;
    const title=doc.createElement(heading?'th':'td'),cost=doc.createElement('td');
    if(heading)title.scope='row';title.textContent=label;
    cost.textContent=Number.isFinite(value)?Math.round(value).toLocaleString():'—';
    tr.append(title,cost);rows.push(tr);
  };
  for(const group of costBreakdownGroups(metrics?.breakdown)) {
    row(group.label,group.total,'cost-category',true);
    for(const entry of group.entries)row(entry.label,entry.value,'cost-component');
  }
  if(Number.isFinite(metrics?.cost))row('Total',metrics.cost,'cost-total',true);
  body.replaceChildren(...rows);
}

export function costComparisonData(routes) {
  const keys={};
  for(const route of routes)for(const key of Object.keys(route.metrics?.breakdown||{}))keys[key]=0;
  const groups=costBreakdownGroups(keys).map(group=>({...group,entries:group.entries.map(entry=>({
    ...entry,values:routes.map(route=>{
      const value=route.metrics?.breakdown?.[entry.key];
      return Number.isFinite(value)?value:null;
    }),
  })).filter(entry=>entry.values.some(value=>value===null||value!==0))})).filter(group=>group.entries.length);
  return {groups,max:Math.max(1,...groups.flatMap(group=>group.entries.flatMap(entry=>entry.values.filter(Number.isFinite))))};
}

// Completed fallbacks are comparable by distance and elevation, but their
// costs were calculated outside the selected limits and cannot be ranked.
export function comparisonRouteResult(result,{length,ascent,descent}={}) {
  if(result?.status!=='ok')return null;
  const fallback=!!result.constraintFallback||blockedRouteRanges(result).length>0;
  const stats={length,ascent,descent};
  if(fallback)return {stats,metrics:null,fallback:true,feasible:false,warning:blockedRouteWarning(result)};
  const metrics=result.verifiedTerrainMetrics||result.metrics;
  return metrics?{stats,metrics,partial:!!result.overrides?.length}:null;
}

export const MAX_KEPT_ROUTES=5;
const heldColours=['#bc752b','#4671aa','#667b38','#a64f83','#4c6475'];

// Kept results retain small snapshots of scores and settings for this page
// session, not route geometry. Only results for the current section are scored
// side by side; the study-wide list lets users manage its five slots.
export function createCostComparison(container,{onChange=()=>{}}={}) {
  const doc=container.ownerDocument;
  const make=(tag,className,text)=>{const node=doc.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;};
  const heading=make('h3','','Cost comparison'),actions=make('div','cost-chart-actions');
  const keep=make('button','','Keep for comparison'),clear=make('button','text-button','Clear kept routes');
  keep.type=clear.type='button';actions.append(keep,clear);
  const legend=make('div','cost-chart-legend'),chart=make('div','cost-comparison-chart'),note=make('p','fine');
  const heldPanel=make('details','route-cost'),heldTitle=make('summary','','Kept routes');
  const heldPicker=make('select',''),remove=make('button','','Remove'),heldActions=make('div','cost-chart-actions kept-route-actions');
  heldPicker.setAttribute('aria-label','Kept route to inspect');remove.type='button';heldActions.append(heldPicker,remove);
  const heldTable=make('table','cost-breakdown-table');heldTable.setAttribute('aria-label','Kept route cost breakdown');
  const thead=make('thead',''),header=make('tr','');header.append(make('th','','Component'),make('th','','Cost'));thead.append(header);
  const heldBody=make('tbody',''),heldNote=make('p','fine');heldTable.append(thead,heldBody);heldPanel.append(heldTitle,heldActions,heldNote,heldTable);
  container.append(heading,actions,legend,chart,note,heldPanel);
  let current=null,nextResult=0;
  const studies=new Map(),resultIds=new WeakMap();
  const heldFor=(studyKey,sectionKey)=>studies.get(studyKey)?.routes.filter(route=>route.sectionKey===sectionKey)||[];
  const study=()=>studies.get(current?.studyKey);
  const resultIdentity=()=>{
    const result=current?.result;
    if(!result)return null;
    if(!resultIds.has(result))resultIds.set(result,++nextResult);
    return resultIds.get(result);
  };
  const keptCurrent=routes=>{
    const resultId=resultIdentity();
    return resultId!==null&&routes.some(route=>route.resultId===resultId&&route.sectionKey===current.sectionKey);
  };
  keep.addEventListener('click',()=>{
    if(!current?.proposed||current.studyKey==null)return;
    const kept=study()||{routes:[],nextId:0};
    if(kept.routes.length>=MAX_KEPT_ROUTES||keptCurrent(kept.routes))return;
    const id=++kept.nextId;
    kept.routes.push({...structuredClone(current.proposed),settings:structuredClone(current.settings),id,
      label:current.proposed.fallback?`Kept fallback ${id}`:`Kept route ${id}`,
      colour:heldColours.find(colour=>!kept.routes.some(route=>route.colour===colour)),
      sectionKey:current.sectionKey,sectionLabel:current.sectionLabel,resultId:resultIdentity()});
    kept.selected=id;studies.set(current.studyKey,kept);render();onChange();
  });
  clear.addEventListener('click',()=>{studies.delete(current?.studyKey);render();onChange();});
  heldPicker.addEventListener('change',()=>{const kept=study();if(kept){kept.selected=Number(heldPicker.value);render();}});
  remove.addEventListener('click',()=>{
    const kept=study();if(!kept)return;
    kept.routes=kept.routes.filter(route=>route.id!==kept.selected);
    kept.selected=kept.routes[0]?.id;
    if(!kept.routes.length)studies.delete(current.studyKey);
    render();onChange();
  });
  function render() {
    const kept=study(),allHeld=kept?.routes||[],snapshots=heldFor(current?.studyKey,current?.sectionKey),routes=[];
    const inspected=allHeld.find(route=>route.id===kept.selected);
    if(current?.proposed)routes.push({...current.proposed,label:current.proposed.fallback?'Fallback route':'Proposed Route',colour:current.proposed.fallback?ROUTE_COLORS.blocked:'#7751b5'});
    routes.push(...snapshots);
    if(current?.recorded?.metrics)routes.push({...current.recorded,label:'Recorded',colour:'#287e94'});
    const full=allHeld.length>=MAX_KEPT_ROUTES,alreadyKept=keptCurrent(allHeld);
    keep.disabled=!current?.proposed||full||alreadyKept;keep.textContent=full?'Comparison full (5/5)':alreadyKept?'Already kept':'Keep for comparison';
    clear.hidden=heldPanel.hidden=!allHeld.length;
    heldTitle.textContent=`Kept routes (${allHeld.length}/${MAX_KEPT_ROUTES})`;
    heldPicker.replaceChildren(...allHeld.map(route=>{
      const option=make('option','',route.label+(route.sectionLabel?` · ${route.sectionLabel}`:''));option.value=String(route.id);return option;
    }));
    if(inspected)heldPicker.value=String(inspected.id);
    heldTable.hidden=!inspected?.metrics;
    heldNote.hidden=!inspected?.fallback;
    heldNote.textContent=inspected?.fallback?'Outside routing limits. Distance and elevation are retained, but no comparable cost.'+(inspected.warning?' '+inspected.warning:''):'';
    renderCostRows(heldBody,inspected?.metrics);
    legend.replaceChildren(...routes.map(route=>{
      const item=make('div','cost-chart-key'),swatch=make('span','cost-chart-swatch');swatch.style.backgroundColor=route.colour;
      const summary=route.fallback?'outside limits · no cost':(Number.isFinite(route.metrics?.cost)?Math.round(route.metrics.cost).toLocaleString():'—')+(route.partial?' · partial':route.feasible===false?' · violates constraints':'');
      item.append(swatch,make('span','',`${route.label} · ${summary}`));return item;
    }));
    const scored=routes.filter(route=>route.metrics),{groups,max}=costComparisonData(scored),sections=[];
    for(const group of groups) {
      const section=make('section','cost-chart-category');section.append(make('h4','',group.label));
      for(const entry of group.entries) {
        const row=make('div','cost-chart-component');row.append(make('div','cost-chart-label',entry.label));
        scored.forEach((route,index)=>{
          const value=entry.values[index],line=make('div','cost-chart-line'),track=make('div','cost-chart-track'),bar=make('div','cost-chart-bar');
          bar.style.width=`${100*(value??0)/max}%`;bar.style.backgroundColor=route.colour;
          track.append(bar);line.setAttribute('aria-label',`${route.label}, ${entry.label}: ${value===null?'unavailable':value}`);
          line.title=line.getAttribute('aria-label');line.append(track,make('span','cost-chart-value',value===null?'—':Math.round(value).toLocaleString()));row.append(line);
        });section.append(row);
      }sections.push(section);
    }
    if(!sections.length)sections.push(make('p','fine',scored.length?'All reported cost components are zero.':routes.length?'No comparable routing costs.':'Calculate a route to see its costs.'));
    chart.replaceChildren(...sections);
    const changed=snapshots.some(snapshot=>JSON.stringify(snapshot.settings)!==JSON.stringify(current.settings));
    note.textContent='Bars share one scale. Zero-only components are omitted; unavailable costs show —. Kept routes last for this page session.'+(allHeld.length!==snapshots.length?' Costs compare routes for the current section only.':'')+(changed?' Some kept costs retain their original settings.':'')+(routes.some(route=>route.partial)?' Partial totals exclude unverified legs.':'');
  }
  return {update(value){current=value;render();},heldFor,forget(studyKey){studies.delete(studyKey);}};
}
