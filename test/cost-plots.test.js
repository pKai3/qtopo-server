const {test}=require('node:test');
const assert=require('node:assert/strict');

test('every cost control has finite labelled plot data at default and extreme weights',async()=>{
  const {costPlot}=await import('../tools/route-review/cost-plots.mjs');
  const {WEIGHT_FIELDS,routingSettings}=await import('../tools/route-review/routing-config.mjs');
  for(const field of WEIGHT_FIELDS)for(const weight of [field.min,field.value,field.max]) {
    const settings=routingSettings();settings.weights[field.key]=weight;
    const plot=costPlot(field.key,settings);
    assert.ok(plot.title&&plot.formula&&plot.note&&plot.charts.length,field.key);
    for(const chart of plot.charts){assert.ok(chart.xLabel&&chart.yLabel);for(const s of chart.series)for(const [x,y]of s.points)assert.ok(Number.isFinite(x)&&Number.isFinite(y)&&y>=0,field.key);}
  }
});

test('plot boundary values expose current thresholds and the 15-percent sidehill reference',async()=>{
  const {costPlot}=await import('../tools/route-review/cost-plots.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {sidehillPenalty,spurPenalty}=await import('../tools/route-review/cost-functions.mjs');
  const s=routingSettings();s.weights.heatmapDrop=1000;
  const drop=costPlot('heatmapDrop',s),points=drop.charts[0].series[0].points;
  assert.equal(points.find(p=>p[0]===0)[1],0);assert.equal(points.find(p=>p[0]===10)[1],0);assert.ok(Math.abs(points.find(p=>p[0]===20)[1]-100)<1e-9);
  assert.ok(points.filter(p=>p[0]<0).every(p=>p[1]===0));
  assert.equal(sidehillPenalty(.15),.15);assert.equal(sidehillPenalty(.30),.60);assert.equal(sidehillPenalty(-.30),.60);
  assert.equal(spurPenalty(.15,.08),.5);assert.equal(spurPenalty(0,.08),0);
  assert.match(costPlot('water',s).setting,/barrier enabled/);
  assert.equal(costPlot('water',s).charts[0].max,99,'never graph a hard barrier as zero cost');
});

test('grouped cost subtotals retain every component exactly once and leave unknown costs unknown',async()=>{
  const {costBreakdownGroups}=await import('../tools/route-review/cost-breakdown.mjs');
  const breakdown={heatmapDrop:12,distance:3.25,ascent:4.5,spur:7,water:0,copernicusUnknown:2,futureCost:9};
  const groups=costBreakdownGroups(breakdown),entries=groups.flatMap(g=>g.entries);
  assert.deepEqual(entries.map(e=>e.key).sort(),Object.keys(breakdown).sort());
  assert.equal(groups.find(g=>g.label==='Travel').total,7.75);
  assert.equal(groups.reduce((n,g)=>n+g.total,0),Object.values(breakdown).reduce((a,b)=>a+b));
  assert.equal(costBreakdownGroups({distance:NaN})[0].total,null);
  assert.deepEqual(costBreakdownGroups({}),[]);
});

test('comparison bars share a scale and distinguish missing costs from real zero',async()=>{
  const {costComparisonData}=await import('../tools/route-review/cost-breakdown.mjs');
  const a={metrics:{breakdown:{distance:500,spur:0,water:0}}},b={metrics:{breakdown:{distance:125,spur:50,water:0,heatmapDrop:NaN}}};
  const {groups,max}=costComparisonData([a,b]),entries=groups.flatMap(g=>g.entries);
  assert.equal(max,500);assert.deepEqual(entries.find(e=>e.key==='distance').values,[500,125]);
  assert.deepEqual(entries.find(e=>e.key==='spur').values,[0,50]);
  assert.deepEqual(entries.find(e=>e.key==='heatmapDrop').values,[null,null]);
  assert.ok(!entries.some(e=>e.key==='water'));
  assert.deepEqual(costComparisonData([]),{groups:[],max:1});
});

test('a completed fallback can be kept and compared by geometry stats without charting its cost',async()=>{
  const {comparisonRouteResult,createCostComparison}=await import('../tools/route-review/cost-breakdown.mjs');
  const stats={length:1200,ascent:90,descent:17},metrics={cost:9999,breakdown:{distance:9999}};
  const result={status:'ok',constraintFallback:true,blockedSegments:[{reasons:['water']}],metrics};
  const fallback=comparisonRouteResult(result,stats);
  assert.equal(comparisonRouteResult({...result,status:'running'},stats),null);
  assert.deepEqual(fallback,{stats,metrics:null,fallback:true,feasible:false,warning:'Red: water exclusions.'});
  const doc={createElement(tag){
    return {tag,ownerDocument:doc,style:{},children:[],attrs:{},listeners:{},
      append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},
      setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k];},
      addEventListener(k,v){this.listeners[k]=v;}};
  }};
  const root=doc.createElement('div'),view=createCostComparison(root);
  const [,actions,legend,chart,,heldPanel]=root.children,[keep]=actions.children;
  view.update({key:'study:route',proposed:fallback,settings:{water:100}});
  assert.equal(keep.disabled,false);
  keep.listeners.click();
  assert.equal(view.heldFor('different-study'),null);
  assert.equal(view.heldFor('study:route').stats.length,1200);
  assert.match(legend.children[1].children[1].textContent,/Kept fallback.*no cost/);
  assert.equal(chart.children[0].textContent,'No comparable routing costs.');
  assert.equal(heldPanel.children[2].hidden,true);
  assert.match(heldPanel.children[1].textContent,/Red: water exclusions/);
  view.update({key:'study:route',proposed:comparisonRouteResult({status:'ok',metrics:{cost:100,breakdown:{distance:100}}},stats),settings:{water:90}});
  assert.equal(keep.textContent,'Replace kept result');
  assert.equal(view.heldFor('study:route').settings.water,100);
  const chartText=node=>[node.textContent||'',...node.children.flatMap(chartText)];
  assert.ok(chartText(chart).includes('100'));
  assert.ok(!chartText(chart).includes('9999'));
});
