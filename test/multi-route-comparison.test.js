const {test}=require('node:test');
const assert=require('node:assert/strict');
const comparison=import('../tools/route-review/multi-route-comparison.mjs');

test('one comparison retains measured zeroes while omitting no missing component or subtotal',async()=>{
  const {multiRouteComparisonData}=await comparison;
  const result=multiRouteComparisonData({routes:[
    {id:'a',label:'A',kind:'computed',stats:{length:2400,ascent:320,descent:0},score:{status:'ok',feasible:true,metrics:{cost:100,breakdown:{distance:100,ascent:0}}}},
    {id:'b',label:'B',kind:'imported',score:{status:'outside-coverage',metrics:{cost:0,breakdown:{distance:0}}}},
    {id:'c',label:'Excluded',selected:false,score:{status:'ok',metrics:{cost:1000,breakdown:{glaciers:1000}}}},
  ]});
  assert.deepEqual(result.routes.map(r=>r.total),[100,null]);
  assert.equal(result.routes[0].descent,0);
  assert.equal(result.routes[0].feasibility,'Feasible under settings');
  assert.equal(result.routes[1].costStatus,'Missing terrain');
  assert.deepEqual(result.groups[0].subtotals,[100,null]);
  assert.deepEqual(result.groups[0].entries.map(e=>[e.key,e.values]),[['distance',[100,null]],['ascent',[0,null]]]);
  assert.deepEqual(result.domain,{min:0,max:100});
});

test('comparison profile never falls back to an own-settings or stale score',async()=>{
  const {multiRouteComparisonData}=await comparison;
  const result=multiRouteComparisonData({basis:{mode:'common',label:'Winter travel'},routes:[
    {id:'a',score:{status:'ok',metrics:{cost:100,breakdown:{distance:100}}}},
    {id:'b',commonScore:{status:'queued',metrics:{cost:90,breakdown:{distance:90}}}},
    {id:'c',commonScore:{status:'ok',feasible:false,metrics:{cost:500,breakdown:{distance:500}}}},
  ]});
  assert.equal(result.label,'Winter travel');
  assert.deepEqual(result.routes.map(r=>r.total),[null,null,500]);
  assert.deepEqual(result.routes.map(r=>r.costStatus),['Not scored','Queued','Complete cost']);
  assert.equal(result.routes[2].feasibility,'Violates constraints');
});

test('straight overrides retain geometric metrics but identify verified-legs-only cost and use common component scales and colors',async()=>{
  const {multiRouteComparisonData,comparisonComponentColour}=await comparison;
  const result=multiRouteComparisonData({routes:[
    {id:'a',score:{status:'ok',overrides:[{}],metrics:{length:2500,cost:null},verifiedTerrainMetrics:{cost:50,breakdown:{distance:55,spur:-5}}}},
    {id:'b',score:{status:'ok',feasible:true,metrics:{length:1200,cost:80,breakdown:{distance:70,spur:10}}}},
  ]});
  assert.equal(result.routes[0].partial,true);
  assert.equal(result.routes[0].length,2500);
  assert.equal(result.routes[0].total,50);
  assert.deepEqual(result.domain,{min:-5,max:80});
  assert.deepEqual(result.plotSegments.map(s=>s.segments[0].colour),[comparisonComponentColour('distance'),comparisonComponentColour('distance')]);
  assert.equal(result.plotSegments[0].segments[1].end,-5);
});

test('comparison renders only selected routes into accessible shared tables and bars',async()=>{
  const {createMultiRouteComparison}=await comparison;
  const make=tag=>({tag,attributes:{},children:[],style:{},setAttribute(k,v){this.attributes[k]=v;},
    append(...nodes){this.children.push(...nodes);},prepend(...nodes){this.children.unshift(...nodes);},replaceChildren(...nodes){this.children=nodes;}});
  const root=make('div');root.ownerDocument={createElement:make,createElementNS:(_,tag)=>make(tag)};
  createMultiRouteComparison(root).update({routes:[
    {id:'a',label:'North ridge',score:{status:'ok',metrics:{cost:71,breakdown:{distance:70,ascent:1}}}},
    {id:'b',label:'South ridge',score:{status:'recording-gap'}},
    {id:'c',label:'Hidden ridge',selected:false},
  ]});
  const items=function* visit(n){if(typeof n==='string')return;yield n;for(const child of n.children)yield* visit(child);};
  const nodes=[...items(root)];
  assert.deepEqual(nodes.filter(n=>n.tag==='caption').map(n=>n.textContent),['Route summary','Grouped component costs']);
  assert.equal(nodes.filter(n=>n.tag==='svg').length,1);
  assert.match(nodes.find(n=>n.tag==='svg').attributes['aria-label'],/Distance 70, Ascent 1/);
  assert.ok(nodes.some(n=>n.textContent==='GPS recording gap'));
  assert.ok(nodes.every(n=>n.textContent!=='Hidden ridge'));
});
