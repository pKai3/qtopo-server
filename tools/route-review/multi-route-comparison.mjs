import {costBreakdownGroups} from './cost-breakdown.mjs';

const componentColours=Object.freeze({
  distance:'#25608b',ascent:'#4186b2',descent:'#7ab0cd',
  steepGrade:'#79529a',crossSlope:'#9f65aa',spur:'#7159bd',gully:'#c27baf',
  leaveTrail:'#ba6c22',leaveHeatmap:'#dd8740',heatmapCenter:'#a75725',heatmapDrop:'#ecc077',
  water:'#157d91',intermittentWater:'#3896ac',copernicusWater:'#0f5e75',streamCrossings:'#68afbc',
  glaciers:'#79a4b5',copernicusSnow:'#9bc7d3',vegetation:'#45834d',copernicusVegetation:'#6d9e63',copernicusUnknown:'#797e86',
});
const stateLabels=Object.freeze({
  queued:'Queued',running:'Scoring…',pending:'Pending',stale:'Needs recalculation',
  'outside-coverage':'Missing terrain','recording-gap':'GPS recording gap','no-route':'No route',
  'blocked-water':'Blocked by mapped water','blocked-slope':'Blocked by slope',
  'budget-exceeded':'Search limit',error:'Could not score',
});
const typeLabels=Object.freeze({computed:'Computed',drawn:'Drawn',imported:'GPS import',recorded:'Recording'});
const isKnown=Number.isFinite;
const finite=v=>isKnown(v)?v:null;
const precise=new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
const kilometres=new Intl.NumberFormat(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
const amount=v=>isKnown(v)?precise.format(v):'—';
export function comparisonComponentColour(key) {
  if(Object.hasOwn(componentColours,key))return componentColours[key];
  // Keep future evaluators' added components stable between route selections.
  let hash=0;
  for(const c of key)hash=(Math.imul(hash,31)+c.charCodeAt(0))>>>0;
  return `hsl(${hash%360} 37% 44%)`;
}

function summarize(route,mode){
  const score=mode==='common'?route.commonScore:route.score;
  // A worker can have a prior generation's metrics while a new one queues.
  // Status, not the mere presence of numbers, controls whether costs show.
  const status=score?.status??(score?.metrics?'ok':'unavailable');
  const valid=status==='ok'||status==='partial';
  const metrics=valid?(score?.verifiedTerrainMetrics??score?.metrics):null;
  const partial=valid&&(status==='partial'||score?.partial===true||!!score?.overrides?.length||
    (!!score?.verifiedTerrainMetrics&&finite(score.metrics?.cost)===null));
  const rawBreakdown=metrics?.breakdown;
  const breakdown=new Map(rawBreakdown&&typeof rawBreakdown==='object'?Object.entries(rawBreakdown).map(([key,value])=>[key,finite(value)]):[]);
  const stats=route.stats??(valid?score?.metrics:null)??{};
  const total=finite(metrics?.cost);
  const coveragePercent=finite(metrics?.copernicusCoveragePercent);
  const feasibility=valid?(score?.feasible===false?'Violates constraints':partial?'Not verified in full':score?.feasible===true?'Feasible under settings':'Not established'):status==='no-route'||status==='blocked-water'||status==='blocked-slope'?'No feasible result':'Not established';
  const costStatus=!valid?(stateLabels[status]??'Not scored'):partial?'Partial cost':total===null?'Cost unavailable':'Complete cost';
  return {
    id:route.id,label:String(route.label||route.name||'Untitled route'),kind:typeLabels[route.kind]??'Route',
    settingsLabel:mode==='own'&&route.settingsLabel?String(route.settingsLabel):null,
    length:finite(stats.length),ascent:finite(stats.ascent),descent:finite(stats.descent),
    total,breakdown,partial,coveragePercent,feasibility,costStatus,message:typeof score?.message==='string'?score.message:'',
  };
}

/*
 * View only: the caller supplies scores from the native evaluator. In common
 * mode each provided commonScore must already have been evaluated against the
 * chosen settings; this module will not fall back to the route's own result.
 */
export function multiRouteComparisonData({routes=[],basis={}}={}) {
  const mode=basis.mode==='common'?'common':'own';
  const label=mode==='common'?(basis.label||'Common scoring profile'):'Each route’s own settings';
  const columns=routes.filter(route=>route&&route.selected!==false).map(route=>summarize(route,mode));
  const presentKeys=new Set(columns.flatMap(route=>[...route.breakdown.keys()]));
  // Object.fromEntries keeps any future component name as data, not a prototype setter.
  const keys=Object.fromEntries([...presentKeys].sort().map(key=>[key,0]));
  const groups=costBreakdownGroups(keys).map(group=>{
    const entries=group.entries.map(entry=>({key:entry.key,label:entry.label,colour:comparisonComponentColour(entry.key),
      values:columns.map(route=>route.breakdown.get(entry.key)??null)}));
    return {label:group.label,entries,subtotals:columns.map((_,i)=>{
      const values=entries.map(entry=>entry.values[i]);
      return values.every(isKnown)?values.reduce((sum,value)=>sum+value,0):null;
    })};
  });
  const plotSegments=columns.map((column,index)=>{
    let positive=0,negative=0;
    const segments=[];
    for(const group of groups)for(const entry of group.entries){
      const value=entry.values[index];
      if(!isKnown(value)||value===0)continue;
      const start=value>0?positive:negative;
      const end=start+value;
      if(value>0)positive=end;else negative=end;
      segments.push({key:entry.key,label:entry.label,colour:entry.colour,value,start,end});
    }
    return {segments,positive,negative,missingComponents:groups.some(g=>g.entries.some(e=>e.values[index]===null))};
  });
  const min=Math.min(0,...plotSegments.map(s=>s.negative));
  const max=Math.max(0,...plotSegments.map(s=>s.positive));
  return {mode,label,routes:columns,groups,plotSegments,domain:{min,max:min===max?min+1:max}};
}

export function createMultiRouteComparison(container){
  const doc=container.ownerDocument;
  const make=(tag,text,className)=>{
    const node=doc.createElement(tag);
    if(text!=null)node.textContent=text;
    if(className)node.className=className;
    return node;
  };
  const makeSvg=tag=>doc.createElementNS('http://www.w3.org/2000/svg',tag);
  const rowCell=(tag,value,scope)=>{
    const cell=make(tag,value);
    if(scope)cell.scope=scope;
    return cell;
  };
  const tableWithHeader=(caption,headings)=>{
    const table=make('table',null,'cost-breakdown-table multi-route-table');
    table.append(make('caption',caption));
    const header=make('thead'),row=make('tr'),body=make('tbody');
    row.append(...headings.map(label=>rowCell('th',label,'col')));
    header.append(row);table.append(header,body);
    const wrapper=make('div',null,'multi-route-table-wrap');
    wrapper.style.overflowX='auto';
    wrapper.append(table);
    return {wrapper,body};
  };
  const totalLabel=route=>route.total===null?'—':amount(route.total)+(route.partial?' (partial)':'');
  function renderSummary(data){
    const table=tableWithHeader('Route summary',['Route','Type','Distance (km)','Ascent (m)','Descent (m)','Feasibility','Total cost','Cost status']);
    for(const route of data.routes){
      const row=make('tr');
      const routeHeader=rowCell('th',route.label,'row');
      if(route.settingsLabel){
        const settings=make('small',route.settingsLabel,'multi-route-settings-label');
        settings.style.display='block';routeHeader.append(settings);
      }
      row.append(routeHeader,rowCell('td',route.kind),rowCell('td',route.length===null?'—':kilometres.format(route.length/1000)),
        rowCell('td',amount(route.ascent)),rowCell('td',amount(route.descent)),rowCell('td',route.feasibility),rowCell('td',totalLabel(route)));
      const statusCell=rowCell('td',route.costStatus);
      if(route.message)statusCell.title=route.message;
      row.append(statusCell);
      table.body.append(row);
    }
    return table.wrapper;
  }
  function renderBreakdown(data){
    const table=tableWithHeader('Grouped component costs',['Component',...data.routes.map(r=>r.label)]);
    for(const group of data.groups){
      const heading=make('tr',null,'cost-category');
      heading.append(rowCell('th',group.label+' subtotal','row'),...group.subtotals.map((value,i)=>
        rowCell('td',value===null?'—':amount(value)+(data.routes[i].partial?'*':''))));
      table.body.append(heading);
      for(const entry of group.entries){
        const row=make('tr',null,'cost-component'),label=rowCell('th',entry.label,'row');
        const swatch=make('span',null,'cost-chart-swatch');
        swatch.style.backgroundColor=entry.colour;
        swatch.style.display='inline-block';
        swatch.style.marginInlineEnd='0.4em';
        swatch.setAttribute('aria-hidden','true');
        label.prepend(swatch);
        row.append(label,...entry.values.map(value=>rowCell('td',amount(value))));
        table.body.append(row);
      }
    }
    const total=make('tr',null,'cost-total');
    total.append(rowCell('th','Total cost','row'),...data.routes.map(route=>rowCell('td',totalLabel(route))));
    table.body.append(total);
    return table.wrapper;
  }
  function renderPlot(data){
    const plot=make('figure',null,'multi-route-plot');
    plot.style.marginInline='0';
    const {min,max}=data.domain;
    plot.append(make('figcaption',`Cost components · shared scale ${amount(min)} to ${amount(max)}`));
    const x=value=>100*(value-min)/(max-min);
    for(const [i,route] of data.routes.entries()){
      const {segments,missingComponents}=data.plotSegments[i];
      const row=make('div',null,'multi-route-plot-row');
      const reason=route.total===null?route.costStatus:route.partial?'Partial cost':(missingComponents?'Some components unavailable':'');
      row.append(make('div',route.label+(reason?' · '+reason:''),'multi-route-plot-label'));
      if(!segments.length){
        row.append(make('div',route.total===0&&!missingComponents?'0':'No available non-zero components','fine'));
        plot.append(row);continue;
      }
      const svg=makeSvg('svg');
      svg.setAttribute('viewBox','0 0 100 12');
      svg.setAttribute('preserveAspectRatio','none');
      svg.setAttribute('width','100%');svg.setAttribute('height','16');
      svg.setAttribute('role','img');
      svg.setAttribute('aria-label',`${route.label}: ${segments.map(s=>s.label+' '+amount(s.value)).join(', ')}${reason?'; '+reason:''}`);
      const backdrop=makeSvg('rect');
      backdrop.setAttribute('width','100');backdrop.setAttribute('height','12');backdrop.setAttribute('fill','#dce3dc');
      svg.append(backdrop);
      for(const s of segments){
        const rectangle=makeSvg('rect');
        rectangle.setAttribute('x',String(Math.min(x(s.start),x(s.end))));
        rectangle.setAttribute('width',String(Math.abs(x(s.end)-x(s.start))));
        rectangle.setAttribute('height','12');
        rectangle.setAttribute('fill',s.colour);
        const title=makeSvg('title');
        title.textContent=s.label+': '+amount(s.value);
        rectangle.append(title);svg.append(rectangle);
      }
      if(min<0&&max>0){
        const zero=makeSvg('line');
        for(const [key,value]of Object.entries({x1:x(0),x2:x(0),y1:0,y2:12,stroke:'#46594a','stroke-width':'.35'}))zero.setAttribute(key,String(value));
        svg.append(zero);
      }
      row.append(svg);plot.append(row);
    }
    return plot;
  }
  function update(value){
    const data=multiRouteComparisonData(value);
    const intro=make('p',data.mode==='common'?
      `Scoring basis: ${data.label}. Existing geometry is being compared; scoring does not reroute it.`:
      `Scoring basis: ${data.label}. Costs across different weights are not directly comparable.`,'fine');
    if(!data.routes.length){
      container.replaceChildren(intro,make('p','Select alternatives to compare their geometry, feasibility and costs.','fine'));
      return data;
    }
    const note=make('p','— means unavailable, not zero. A partial cost includes only verified legs; * marks a partial subtotal. Satellite data gaps and hard constraint violations do not establish passability.','fine');
    const coverage=data.routes.filter(r=>r.coveragePercent!==null).map(r=>r.label+' '+amount(r.coveragePercent)+'%');
    if(coverage.length)note.append(' Satellite data coverage: '+coverage.join('; ')+'.');
    container.replaceChildren(intro,renderSummary(data),renderBreakdown(data),...(data.groups.length?[renderPlot(data)]:[]),note);
    return data;
  }
  return {update};
}
