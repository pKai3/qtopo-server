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

// A held result is an in-memory snapshot only. It never writes a review or
// changes the active route. One snapshot bounds memory and is scoped to the
// current study/section, so unrelated studies are never compared silently.
export function createCostComparison(container,{onChange=()=>{}}={}) {
  const doc=container.ownerDocument;
  const make=(tag,className,text)=>{const node=doc.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;};
  const heading=make('h3','','Cost comparison'),actions=make('div','cost-chart-actions');
  const keep=make('button','','Keep for comparison'),clear=make('button','text-button','Clear kept result');
  keep.type=clear.type='button';actions.append(keep,clear);
  const legend=make('div','cost-chart-legend'),chart=make('div','cost-comparison-chart'),note=make('p','fine');
  const heldPanel=make('details','route-cost'),heldTitle=make('summary','','Kept result'),heldTable=make('table','cost-breakdown-table');
  heldTable.setAttribute('aria-label','Kept result cost breakdown');
  const thead=make('thead',''),header=make('tr','');header.append(make('th','','Component'),make('th','','Cost'));thead.append(header);
  const heldBody=make('tbody',''),heldNote=make('p','fine');heldTable.append(thead,heldBody);heldPanel.append(heldTitle,heldNote,heldTable);
  container.append(heading,actions,legend,chart,note,heldPanel);
  let current=null,held=null;
  const heldFor=key=>held?.key===key?held:null;
  keep.addEventListener('click',()=>{
    if(!current?.proposed)return;
    held=structuredClone({key:current.key,...current.proposed,settings:current.settings});
    render();onChange();
  });
  clear.addEventListener('click',()=>{held=null;render();onChange();});
  function render() {
    const snapshot=heldFor(current?.key),routes=[];
    if(current?.proposed)routes.push({...current.proposed,label:current.proposed.fallback?'Fallback route':'Proposed Route',colour:current.proposed.fallback?ROUTE_COLORS.blocked:'#7751b5'});
    if(snapshot)routes.push({...snapshot,label:snapshot.fallback?'Kept fallback':'Kept result',colour:'#bc752b'});
    if(current?.recorded?.metrics)routes.push({...current.recorded,label:'Recorded',colour:'#287e94'});
    keep.disabled=!current?.proposed;keep.textContent=snapshot?'Replace kept result':'Keep for comparison';
    clear.hidden=!snapshot;heldPanel.hidden=!snapshot;
    heldTable.hidden=!snapshot?.metrics;
    heldNote.hidden=!snapshot?.fallback;
    heldNote.textContent=snapshot?.fallback?'Outside routing limits. Distance and elevation are retained, but no comparable cost.'+(snapshot.warning?' '+snapshot.warning:''):'';
    renderCostRows(heldBody,snapshot?.metrics);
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
    const changed=snapshot&&JSON.stringify(snapshot.settings)!==JSON.stringify(current.settings);
    note.textContent='Bars share one scale. Zero-only components are omitted; unavailable costs show —. Kept results last for this page session.'+(changed?' Settings have changed since the kept result; its costs retain the previous weights.':'')+(routes.some(route=>route.partial)?' Partial totals exclude unverified legs.':'');
  }
  return {update(value){current=value;render();},heldFor};
}
