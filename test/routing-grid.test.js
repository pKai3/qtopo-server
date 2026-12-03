const {test}=require('node:test');
const assert=require('node:assert/strict');
const config=import('../tools/route-review/routing-config.mjs');

test('search grid choices persist in routing settings and old reviews default to Auto',async()=>{
  const {routingSettings}=await config,defaults=routingSettings();
  assert.equal(defaults.latticeSpacingMetres,null);
  for(const value of [null,1,4.5,8,30,200])assert.equal(routingSettings(JSON.parse(JSON.stringify({...defaults,latticeSpacingMetres:value}))).latticeSpacingMetres,value);
  const old={...defaults};delete old.latticeSpacingMetres;
  assert.equal(routingSettings(old).latticeSpacingMetres,null);
  for(const value of [0,201,-1,NaN,'4'])assert.throws(()=>routingSettings({...defaults,latticeSpacingMetres:value}),/Search grid spacing/);
});

test('search, displayed spacing and worker admission share native rounding and the area cap',async()=>{
  const {routeGridPlan}=await config,{createTerrainRouter}=await import('../tools/route-review/routing.mjs');
  const grid={width:81,height:81,transform:[0,1,0,0,0,-1],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999},buffer=new Float32Array(81*81).fill(100).buffer;
  for(const latticeSpacingMetres of [null,1,4.5,8]){
    const plan=routeGridPlan(grid,{latticeSpacingMetres}),router=createTerrainRouter(grid,buffer,{latticeSpacingMetres,useTrails:false});
    const result=router.route({start:[.00005,-.00005],end:[.0006,-.0006]});
    assert.equal(result.status,'ok');
    assert.deepEqual(result.assumptions.lattice.strideCells,plan.strideCells);
    assert.deepEqual(result.assumptions.lattice.approximateGroundMetres,plan.approximateGroundMetres);
    assert.equal(result.assumptions.lattice.nodes,plan.nodes);
  }
  const large={...grid,width:8896,height:7914},auto=routeGridPlan(large);
  assert.equal(auto.coarsened,true);assert.ok(auto.nodes<=2000000);
  assert.deepEqual(auto.strideCells,[6,6]);
  assert.deepEqual(routeGridPlan(large,{latticeSpacingMetres:null}),auto,'Auto restores the same grid');
  const manual=routeGridPlan(large,{latticeSpacingMetres:1});
  assert.deepEqual(manual.strideCells,[1,1]);assert.equal(manual.coarsened,false);
  assert.equal(manual.nodes,large.width*large.height,'manual resolution spans the whole native dataset');
  const {routeWorkerPlan}=await import('../tools/route-review/attempts.mjs'),{SWITCHBACK_CACHE_BYTES}=await import('../tools/route-review/route-edge-cache.mjs');
  const plan=routeWorkerPlan({grid:large,bufferBytes:large.width*large.height*4,settings:{latticeSpacingMetres:8,useHeatmap:false}});
  assert.equal(plan.perWorkerBytes,routeGridPlan(large,{latticeSpacingMetres:8}).nodes*192+32*1024**2+SWITCHBACK_CACHE_BYTES);
});

test('manual grid bypasses the Auto cap and keeps exact routes with paged search state',async()=>{
  const {createTerrainRouter}=await import('../tools/route-review/routing.mjs');
  const grid={width:1501,height:1501,transform:[0,1,0,0,0,-1],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new Float32Array(grid.width*grid.height).fill(100).buffer;
  const request={start:[.0001,-.0001],end:[.0003,-.0003]};
  const settings={latticeSpacingMetres:1,useTrails:false,smoothing:false,maxLatticeNodes:16};
  const result=createTerrainRouter(grid,buffer,settings).route(request);
  assert.equal(result.status,'ok');assert.deepEqual(result.assumptions.lattice.strideCells,[1,1]);
  assert.equal(result.assumptions.lattice.storage,'paged');assert.equal(result.assumptions.lattice.maxNodes,null);
  const smaller={...grid,width:101,height:101};
  const dense=createTerrainRouter(smaller,new Float32Array(101*101).fill(100).buffer,settings).route(request);
  assert.equal(dense.assumptions.lattice.storage,'dense');
  assert.deepEqual(result.points,dense.points);assert.deepEqual(result.metrics,dense.metrics);
});
