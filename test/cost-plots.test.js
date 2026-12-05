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
