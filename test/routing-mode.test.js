const {test}=require('node:test');
const assert=require('node:assert/strict');
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
test('Strava road exclusion requests road data without enabling the mapped-trail graph',async()=>{
  const {routingTrailRequest,routingPreferenceData}=await import('../tools/route-review/routing-mode.mjs');
  const settings={useTrails:false,includeRoads:false,useHeatmap:true,heatmapExcludeRoads:true};
  const data={trails:{type:'FeatureCollection',features:[]},heatmap:{id:'heat'}};
  const request=routingTrailRequest(settings);
  assert.equal(request.enabled,true);assert.equal(request.includeRoads,true);assert.equal(request.roadExclusion,true);
  assert.equal(routingPreferenceData(data,settings).trails,data.trails);
  assert.equal(settings.useTrails,false);assert.equal(settings.includeRoads,false);
  assert.notEqual(request.key,routingTrailRequest({...settings,heatmapExcludeRoads:false,includeRoads:true}).key,'expanded road coverage cannot reuse a smaller trail-only footprint');
  for(const disabled of [{...settings,useHeatmap:false},{...settings,heatmapExcludeRoads:false}]) {
    assert.equal(routingTrailRequest(disabled).enabled,false);
    assert.equal(routingPreferenceData(data,disabled).trails,null);
  }
});
test('exclusive routing modes round-trip existing profiles and synchronize overlay visibility',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {ROUTING_MODES,routingMode,withRoutingMode,routingOverlaySettings,routingPreferenceData}=await import('../tools/route-review/routing-mode.mjs');
  for(const mode of ROUTING_MODES){
    const settings=withRoutingMode(routingSettings(),mode.id);
    assert.equal(routingMode(routingSettings(JSON.parse(JSON.stringify(settings)))).id,mode.id);
    const overlay=routingOverlaySettings({heatmap:!mode.useHeatmap,heatmapColor:'orange',heatmapOpacity:.4},settings);
    assert.equal(overlay.heatmap,mode.useHeatmap);assert.equal(overlay.heatmapColor,'orange');assert.equal(overlay.heatmapOpacity,.4);
    const data={trails:{id:'trail-data'},heatmap:{id:'heat-data'}},selected=routingPreferenceData(data,settings);
    assert.equal(selected.trails,mode.useTrails?data.trails:null);assert.equal(selected.heatmap,mode.useHeatmap?data.heatmap:null);
  }
  assert.equal(routingMode({useTrails:true,useHeatmap:true}).id,'both','legacy combined profiles remain explicit');
  assert.throws(()=>withRoutingMode(routingSettings(),'unknown'),/Unknown/);
});
test('routing mode shares heatmap source and activity while preserving display styling',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {routingOverlaySettings}=await import('../tools/route-review/routing-mode.mjs');
  const settings=routingSettings({...routingSettings(),useHeatmap:true,heatmapSource:'my-hikes',heatmapRevision:'a'.repeat(24),heatmapActivity:'sport_Hike'});
  const display={heatmapSource:'global',heatmapRevision:'',heatmapActivity:'run',heatmapColor:'orange',heatmapOpacity:.4};
  const overlay=routingOverlaySettings(display,settings);
  assert.deepEqual(overlay,{...display,heatmap:true,heatmapSource:'my-hikes',heatmapRevision:'a'.repeat(24),heatmapActivity:'sport_Hike',heatmapView:'processed'});
  overlay.heatmapSource='other';assert.equal(settings.heatmapSource,'my-hikes');
  const original=routingOverlaySettings({...display,heatmapView:'processed'},{...settings,heatmapProcessing:'original'});
  assert.equal(original.heatmapView,'original');assert.equal(original.heatmapColor,display.heatmapColor);assert.equal(original.heatmapOpacity,display.heatmapOpacity);
  const v20=routingOverlaySettings(display,{...settings,heatmapSource:'global-v20',heatmapProcessing:'processed'});
  assert.equal(v20.heatmapView,'original');
  const boosted=routingOverlaySettings({...display,heatmapView:'processed'},routingSettings({...settings,heatmapSource:'global-v20',heatmapProcessing:'processed'}));
  assert.equal(boosted.heatmapView,'processed','v20 can display its curve-adjusted pixels');
  assert.equal(routingSettings({...settings,heatmapSource:'global-v20',heatmapProcessing:'processed'}).heatmapProcessing,'original','display does not enable the v19 processor for v20 routing');
});
test('switching away from Strava cancels its worker and excludes cached heat from the new request',async t=>{
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const {withRoutingMode}=await import('../tools/route-review/routing-mode.mjs');
  const workers=[],queue=createAttemptQueue({delay:0,onUpdate(){},makeWorker(){const w={messages:[],postMessage(m){this.messages.push(m);},terminate(){this.terminated=true;}};workers.push(w);return w;}});
  t.after(()=>queue.reset());
  const settings=withRoutingMode(routingSettings(),'strava'),plan={caseId:'c',dataKey:'same-dem',grid:{},buffer:new ArrayBuffer(12),trails:{test:'cached trails'},heatmap:{test:'cached heat'},settings,sections:[{id:'s',start:[152,-28],end:[152.01,-28]}]};
  queue.update(plan);settings.weights.ascent=40;await tick();
  assert.equal(workers[0].messages[0].settings.weights.ascent,14,'pending initialization owns an immutable settings snapshot');
  assert.equal(workers[0].messages[0].trails,null);
  workers[0].onmessage({data:{type:'ready'}});const old=workers[0].messages[1];
  queue.update({...plan,settings:withRoutingMode(settings,'trails')});await tick();
  assert.ok(workers[0].terminated);assert.equal(workers[1].messages[0].heatmap,null);
  assert.deepEqual(workers[1].messages[0].trails,plan.trails);
  workers[0].onmessage({data:{type:'result',requestId:old.requestId,status:'ok',points:[old.start,old.end]}});
  assert.equal(queue.result('s').status,'queued','late heat-guided result is discarded');
  workers[1].onmessage({data:{type:'ready'}});const next=workers[1].messages[1];
  workers[1].onmessage({data:{type:'result',requestId:next.requestId,status:'ok',points:[next.start,next.end]}});
  assert.equal(queue.result('s').requestId,next.requestId);
});

test('switching Original and Processed replaces an in-flight solver without refetching source pixels',async t=>{
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs');
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const workers=[],queue=createAttemptQueue({delay:0,onUpdate(){},makeWorker(){const w={messages:[],postMessage(m){this.messages.push(m);},terminate(){this.terminated=true;}};workers.push(w);return w;}});
  t.after(()=>queue.reset());
  const heatmap={test:'same source pixels'},settings=routingSettings({...routingSettings(),useTrails:false,useHeatmap:true});
  const plan={caseId:'c',dataKey:'same-dem-and-source',grid:{},buffer:new ArrayBuffer(12),heatmap,settings,sections:[{id:'s',start:[152,-28],end:[152.01,-28]}]};
  queue.update(plan);await tick();workers[0].onmessage({data:{type:'ready'}});const old=workers[0].messages.at(-1);
  queue.update({...plan,settings:{...settings,heatmapProcessing:'original'}});await tick();
  assert.ok(workers[0].terminated);assert.equal(workers[1].messages[0].settings.heatmapProcessing,'original');
  assert.equal(workers[1].messages[0].heatmap,heatmap,'existing source pixels are reused for the new sampler');
  workers[0].onmessage({data:{type:'result',requestId:old.requestId,status:'ok',points:[old.start,old.end]}});
  assert.equal(queue.result('s').status,'queued','a stale Processed route cannot replace the Original request');
  workers[1].onmessage({data:{type:'ready'}});const current=workers[1].messages.at(-1);
  workers[1].onmessage({data:{type:'result',requestId:current.requestId,status:'ok',points:[current.start,current.end]}});
  assert.equal(queue.result('s').requestId,current.requestId);
});


test('Strava routing restores hidden or zero-opacity heat while map-only viewing stays independent',async()=>{
  const {visibleRoutingHeatmap}=await import('../tools/route-review/routing-mode.mjs');
  const base={heatmap:false,heatmapOpacity:0,heatmapColor:'purple',heatmapActivity:'all'};
  const route={useHeatmap:true,heatmapSource:'global-v20',heatmapActivity:'foot',heatmapProcessing:'original'};
  const restored=visibleRoutingHeatmap(base,route,'routing');
  assert.equal(restored.heatmap,true);
  assert.ok(restored.heatmapOpacity>0);
  assert.equal(restored.heatmapActivity,'foot');
  assert.equal(restored.heatmapColor,'purple');
  assert.equal(visibleRoutingHeatmap(base,route,'map'),base);
  assert.equal(visibleRoutingHeatmap(base,{...route,useHeatmap:false},'routing'),base);
  assert.equal(visibleRoutingHeatmap({...base,heatmapOpacity:.7},route,'routing').heatmapOpacity,.7);
});
