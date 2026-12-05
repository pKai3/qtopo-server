import {WEIGHT_FIELDS,waterAvoidanceCost} from './routing-config.mjs';
import {heatmapStrengthCurve,HEATMAP_DROP_FREE_STRENGTH} from './heatmap-strength.mjs';
import {sidehillPenalty,steepGradePenalty,spurPenalty} from './cost-functions.mjs';

const clamp=x=>Math.max(0,Math.min(1,x));
const terrainNote='Before Strava discounts. Mapped trails remove this penalty. Costs are model units, not time.';
const series=(label,fn,min,max,steps=80)=>({label,points:Array.from({length:steps+1},(_,i)=>{const x=min+(max-min)*i/steps;return [x,fn(x)];})});
const graph=(xLabel,yLabel,min,max,fn,label='Current',extra={})=>({xLabel,yLabel,min,max,series:[series(label,fn,min,max)],...extra});

// These are conditional one-dimensional views: the caption names what is held
// fixed. They do not infer terrain or heat at the current map location.
export function costPlot(key,s) {
  const w=s.weights[key]??0,curve=heatmapStrengthCurve(s.heatmapStrengthCurve??'linear');
  const title=WEIGHT_FIELDS.find(f=>f.key===key)?.label||({strengthCurve:'Strength curve',integration:'Average heat across path',roads:'Ignore heat near roads',smoothing:'Smooth route bends'})[key];
  let formula='',note='',charts=[],setting=`Weight ${w}`;
  if(['water','intermittentWater','copernicusWater'].includes(key)) {
    formula='Cost / m = 100 × p / (100 − p), for p < 100%';
    setting=`Avoidance ${w}%${w===100?' · barrier enabled':''}`;
    note='100% is a barrier, not a finite cost. Plot stops at 99%. Applies inside water or its margin; satellite cost also multiplies by water signal. Local marked anchor exits and straight overrides remain exceptions.';
    charts=[graph('Avoidance setting (%)','Cost / m at full water signal',0,99,waterAvoidanceCost,'Current',{marker:w<100?w:null})];
    if(key!=='copernicusWater')note+=' Mapped trails and included roads bypass this layer. Strava does not.';
    if(key==='intermittentWater')note+=' This curve is for tidal and intermittent water, including mangroves. Ordinary wetland cost is linear (p / 100 per metre) and never blocks. Neither is a live water level or flood report.';
    if(key==='copernicusWater')charts.push(graph('NDWI','Water signal',-1,1,x=>clamp((x-.1)/.4)));
    if(key==='copernicusWater')note+=' The signal plot assumes clear pixels outside SCL water/snow classifications. SCL 6 gives full water; snow/ice is excluded.';
  } else if(['distance','ascent','descent','vegetation','glaciers','copernicusSnow'].includes(key)) {
    const units={distance:'Ground distance (m)',ascent:'Ascent (m)',descent:'Descent (m)',vegetation:'Metres inside mapped vegetation',glaciers:'Metres on mapped ice',copernicusSnow:'Metres on satellite snow / ice'};
    formula='Cost = weight × metres';charts=[graph(units[key],'Cost',0,100,x=>w*x)];
    note=['distance','ascent','descent'].includes(key)?'Before trail and Strava discounts.':key==='vegetation'?'Without Strava or trail vegetation discounts. Mapped vegetation is a presence flag, not measured density.':'Shown with this source alone. Overlapping mapped and satellite ice pays the higher weighted cost once, not both.';
  } else if(key==='trailCost') {
    formula='Cost = multiplier × undiscounted travel cost';setting=`Multiplier ${w}`;
    charts=[graph('Undiscounted distance + ascent + descent cost','Cost on mapped trail / road',0,100,x=>w*x)];
    note='Terrain penalties become zero. Vegetation keeps its retained percentage; water and ice remain separate.';
  } else if(key==='heatmapCost'||key==='strengthCurve') {
    const names={linear:'Linear',sqrt:'Square root','fourth-root':'Fourth root'},name=names[s.heatmapStrengthCurve??'linear'];
    setting=`${name} · strong-heat multiplier ${s.weights.heatmapCost}`;
    formula='Travel factor = 1 − (1 − multiplier) × f(heat)';
    charts=[graph('Selected input after any band averaging (%)','Travel strength (%)',0,100,x=>100*curve(x/100),name),graph('Selected input after any band averaging (%)','Terrain cost retained (%)',0,100,x=>100*(1-(1-s.weights.heatmapCost)*curve(x/100)),name)];
    note='Zero heat retains full terrain cost. Full strength reaches the selected multiplier. Vegetation retains 1 − f(heat); water and ice are not discounted. Recognition uses separate unchanged evidence.';
  } else if(key==='crossSlope') {
    formula='Cost / m = weight × grade² / 0.15';
    charts=[graph('Cross-slope grade (%)','Cost / m',0,100,x=>w*sidehillPenalty(x/100),'Quadratic',{marker:15})];
    charts[0].series.push(series('Former linear',x=>w*x/100,0,100));
    note='Equal to the former linear cost at 15% grade (about 8.5°). 30% grade costs twice the former amount; 7.5% costs half. Grade is rise/run across the route. '+terrainNote;
  } else if(key==='steepGrade') {
    formula='Cost / m = weight × max(0, |grade| − 0.35)²';
    charts=[graph('Route slope angle (degrees)','Cost / m',0,60,x=>w*steepGradePenalty(Math.tan(x*Math.PI/180)),'Current',{marker:Math.atan(.35)*180/Math.PI})];
    note='No charge up to 35% grade (19.3°). Uphill and downhill use the same curve. Slope limits still apply. '+terrainNote;
  } else if(key==='spur') {
    formula='Flank score = min(1, slope / 0.15) / (1 + crest / 0.08)';
    charts=[graph('Crest relief / sampling radius (%)','Flank score (0–1)',0,40,x=>spurPenalty(.15,x/100),'Ground grade ≥15%'),graph('Flank score','Cost per 100 m',0,1,x=>100*w*x)];
    charts[0].series.push(series('Ground grade 5%',x=>spurPenalty(.05,x/100),0,40));
    note='Crest = max across 12, 32 and 64 m radii of max(0, min(height above each flank) / radius), sampled perpendicular to the local gradient. Both flanks must be lower. 8% crest relief halves the sloping-ground score; it never reaches zero at finite relief. Flat ground scores zero. '+terrainNote;
  } else if(key==='gully') {
    formula='Gully strength = max(0, min(bank heights) − path height) / 8 m';
    charts=[graph('Depth below the lower bank (m)','Gully strength',0,8,x=>x/8),graph('Gully strength','Cost per 100 m',0,1,x=>100*w*x)];
    note='Banks are sampled 8 m away on opposite sides, in four compass axes. Keep the greatest positive strength. Both banks must be higher. 1 m depth gives strength 0.125; strength can exceed 1 in deeper gullies. '+terrainNote;
  } else if(key==='heatmapDrop') {
    formula='Cost per descending run = weight × max(0, strength fall − 0.10)';
    charts=[graph('Strength decrease (percentage points)','Cost for one decrease',-20,100,x=>w*Math.max(0,x/100-HEATMAP_DROP_FREE_STRENGTH))];
    charts[0].series=[series('Current',x=>w*Math.max(0,x/100-HEATMAP_DROP_FREE_STRENGTH),-20,100,120)];charts[0].marker=10;
    note='The first 10 percentage points of each descending run are free. Flat samples retain the allowance; a rise starts a new run. Splitting a straight run into shorter edges does not renew it. Negative values are rises and cost zero. Strength is measured after the selected curve and band averaging. Repeated dips accumulate; recovery does not refund them. No extra fee just for changing heading.';
    setting=`Weight ${w} · ${s.heatmapStrengthDrop?'enabled':'disabled'} · ${w/100} cost per percentage point beyond 10`;
  } else if(key==='heatmapCenter') {
    formula='Cost / m = weight × min(2, max(0, offset − 5 m) / trace width)';
    charts=[graph('Distance from detected centre (m)','Cost / m',0,20,x=>w*Math.min(2,Math.max(0,x-5)/5))];
    charts[0].marker=5;
    note='Example: a 5 m trace width. The first 5 m of offset are free; the score beyond it is divided by the measured local trace width and caps at 2. Cubed pixel intensity helps locate that centre. Only eligible heat is charged; this is not distance from a mapped trail. Band averaging and the strength curve do not change it.';
  } else if(key==='leaveHeatmap') {
    formula=s.heatmapGradualExit?'Cost = weight × min(off-trace metres / 50, 1)':'Cost = weight once on leaving a committed trace';
    charts=[graph('Distance travelled off trace (m)','Exit cost',0,75,x=>x===0?0:w*(s.heatmapGradualExit?Math.min(1,x/50):1))];
    if(!s.heatmapGradualExit)charts[0].series[0].points=[[0,0],[0,w],[75,w]];
    note='After about 24 m following a trace. Required stops reset the history; simply crossing a trace adds nothing. '+(s.heatmapGradualExit&&s.heatmapExitRefund?'Rejoining before 50 m cancels the partial fee; the plot shows accrued exposure before any refund.':'Rejoining does not refund the charge.');
  } else if(key==='leaveTrail'||key==='streamCrossings') {
    formula='Cost = weight × event count';
    charts=[graph(key==='leaveTrail'?'Trail departures':'Stream crossings','Cost',0,5,x=>w*x,'Current',{integerX:true})];
    note=key==='leaveTrail'?'Each departure from a mapped trail or included road adds one fee.':'Counts changes of bank. Same-bank touches and following a stream without crossing add nothing. Water-area costs remain separate.';
  } else if(key==='copernicusVegetation') {
    formula='Signal = clamp((NDVI − 0.2) / 0.6, 0, 1)';
    charts=[graph('NDVI','Vegetation signal',-1,1,x=>clamp((x-.2)/.6)),graph('Vegetation signal','Cost / m',0,1,x=>w*x)];
    note='Cost shown before Strava and trail vegetation discounts. Cloud, shadow, missing pixels and snow/ice do not become measured vegetation.';
  } else if(key==='integration') {
    const half=s.heatmapIntegrationWidthMetres/2;setting=`Width ${half*2} m · ${s.heatmapAreaIntegration?'enabled':'disabled'}`;
    formula='Relative sampling weight = max(0, 1 − |offset| / half-width)';
    charts=[graph('Distance sideways from candidate path (m)','Relative sampling weight',-half,half,x=>Math.max(0,1-Math.abs(x)/half))];
    note='A normalized triangular weighted average across the path, then averaged along the segment. This is a sampling kernel, not an extra cost.';
  } else if(key==='roads') {
    const r=s.heatmapRoadBufferMetres;setting=`Road buffer ${r} m · ${s.heatmapExcludeRoads?'enabled':'disabled'}`;
    formula='Heat inside the road buffer is set to zero';
    charts=[graph('Distance from mapped road (m)','Heat retained (%)',0,Math.max(60,r*1.5),x=>x<=r?0:100)];
    charts[0].series[0].points=[[0,0],[r,0],[r,100],[charts[0].max,100]];
    note='When enabled, affects routing heat and its display, including crossing traces. Buffer extends this far on each side of roads.';
  } else if(key==='smoothing') {
    setting=`Strength ${s.smoothingStrength}% · ${s.smoothing?'enabled':'disabled'}`;formula='Maximum movement = 4 m × strength / 100';
    charts=[graph('Smoothing strength (%)','Maximum movement (m)',0,100,x=>4*x/100,'Current',{marker:s.smoothingStrength})];
    note='This is a displacement limit, not a routing cost. Changed segments still pass terrain, water, slope and cost checks; anchors stay fixed.';
  }
  return {title,setting,formula,note,charts};
}

const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=x=>Number(x.toPrecision(3)).toLocaleString();
function chartSVG(g,width) {
  const height=180,left=48,right=14,top=12,bottom=28,maxY=Math.max(1,...g.series.flatMap(s=>s.points.map(p=>p[1])));
  const x=v=>left+(v-g.min)/(g.max-g.min)*(width-left-right),y=v=>height-bottom-v/maxY*(height-top-bottom);
  let marks='';
  for(let i=0;i<=4;i++) {const v=maxY*i/4;marks+=`<line x1="${left}" x2="${width-right}" y1="${y(v)}" y2="${y(v)}" class="plot-grid"/><text x="${left-6}" y="${y(v)+4}" text-anchor="end">${number(v)}</text>`;}
  const ticks=g.integerX?Array.from({length:g.max+1},(_,i)=>i):[g.min,(g.min+g.max)/2,g.max];
  for(const v of ticks)marks+=`<text x="${x(v)}" y="${height-7}" text-anchor="middle">${number(v)}</text>`;
  if(g.marker!=null)marks+=`<line x1="${x(g.marker)}" x2="${x(g.marker)}" y1="${top}" y2="${height-bottom}" class="plot-marker"/>`;
  g.series.forEach((s,i)=>{marks+=`<polyline class="plot-series plot-series-${i}" points="${s.points.map(p=>`${x(p[0])},${y(p[1])}`).join(' ')}"/>`;});
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(g.yLabel+' against '+g.xLabel)}"><title>${esc(g.yLabel+' against '+g.xLabel)}</title>${marks}</svg>`;
}

// One lazily created native popover for the entire controls panel. It stays out
// of the scrolling grid, supports Escape/outside-click, and never edits settings.
export function createCostPlotControls(doc,getSettings) {
  let panel,content,active,trigger;
  const position=()=>{
    if(!panel||!trigger)return;
    const rect=trigger.getBoundingClientRect(),win=doc.defaultView,w=Math.min(410,win.innerWidth-20);
    panel.style.width=`${w}px`;panel.style.left=`${Math.max(10,Math.min(rect.right-w,win.innerWidth-w-10))}px`;
    panel.style.top=`${Math.max(10,Math.min(rect.bottom+6,win.innerHeight-panel.offsetHeight-10))}px`;
  };
  const refresh=()=>{
    if(!active||!content)return;
    const p=costPlot(active,getSettings()),width=Math.max(220,Math.min(378,doc.defaultView.innerWidth-52));
    content.innerHTML=`<h3 id="routing-cost-plot-title">${esc(p.title)}</h3><p class="cost-plot-setting">${esc(p.setting)}</p><p class="cost-plot-formula">${esc(p.formula)}</p>${p.charts.map(g=>`<figure><figcaption>${esc(g.yLabel)}</figcaption>${chartSVG(g,width)}<div class="cost-plot-axis">${esc(g.xLabel)}</div>${g.series.length>1?`<div class="cost-plot-legend">${g.series.map((s,i)=>`<span class="plot-legend-${i}">${esc(s.label)}</span>`).join('')}</div>`:''}</figure>`).join('')}<p class="cost-plot-note">${esc(p.note)}</p>`;
    position();
  };
  function open(key,button) {
    if(!panel) {
      panel=doc.createElement('div');panel.id='routing-cost-plot';panel.className='cost-plot-popover';panel.setAttribute('popover','auto');panel.setAttribute('role','dialog');panel.setAttribute('aria-labelledby','routing-cost-plot-title');
      const close=doc.createElement('button');close.type='button';close.className='cost-plot-close';close.textContent='×';close.setAttribute('aria-label','Close cost plot');close.onclick=()=>{panel.hidePopover();trigger?.focus();};
      content=doc.createElement('div');panel.append(close,content);doc.body.append(panel);
      panel.addEventListener('toggle',event=>{trigger?.setAttribute('aria-expanded',String(event.newState==='open'));if(event.newState==='closed')active=null;});
      doc.defaultView.addEventListener('resize',refresh);doc.addEventListener('scroll',position,true);
    }
    if(active===key&&panel.matches(':popover-open')){panel.hidePopover();return;}
    trigger?.setAttribute('aria-expanded','false');active=key;trigger=button;refresh();
    if(!panel.matches(':popover-open'))panel.showPopover();
    button.setAttribute('aria-expanded','true');position();
  }
  return {refresh,add(parent,key,label) {
    const button=doc.createElement('button');button.type='button';button.className='cost-plot-info';button.textContent='ⓘ';button.title='';button.id=`cost-plot-info-${key}`;
    button.setAttribute('aria-label',`Explain ${label||key}`);button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls','routing-cost-plot');
    button.onclick=()=>open(key,button);parent.append(button);return button;
  }};
}
