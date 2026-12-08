const {test}=require('node:test');
const assert=require('node:assert/strict');
const R=6378137,W=2*Math.PI*R,step=W/(2**13*256);
const ll=([x,y])=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const polygon=(a,b,c,d)=>({type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[[a,b],[c,b],[c,d],[a,d],[a,b]].map(ll)]}}]});

test('evidence colours use numeric water/vegetation samples and the same current snow and cloud masks without historical glacier exclusion',async()=>{
  const {routingEvidenceRaster}=await import('../tools/route-review/routing-evidence-raster.mjs');
  const pixels=new Uint8Array(256*256*4);
  for(let y=0;y<256;y++)for(let x=0;x<256;x++)pixels.set([255,255,[6,11,9,4,6][x%5],255],(y*256+x)*4);
  const copernicus={tiles:[{z:13,x:4096,y:4096,width:256,height:256,pixels}]};
  const bounds=[...ll([0,-step]),...ll([5*step,0])];
  const result=routingEvidenceRaster({bounds,copernicus,glaciers:polygon(4*step,-2*step,5*step,step),settings:{useCopernicusWater:true,useCopernicusVegetation:true,useCopernicusSnow:true}});
  assert.equal(result.downsampled,false);assert.ok(result.width<=7);assert.ok(result.height<=3);
  const water=result.pixels.satelliteWater,vegetation=result.pixels.satelliteVegetation;
  assert.equal(water[3],175,'clear water is visible');
  assert.equal(water[7],0,'recognized snow is not water');
  assert.equal(water[11],0,'cloud is not clear water');
  assert.equal(vegetation[15],175,'vegetation is shown from numeric NDVI');
  assert.equal(water[19],175,'water inside an old glacier outline remains visible');
  assert.equal(vegetation[7],0);assert.equal(vegetation[11],0);
  assert.equal(result.pixels.satelliteSnow[7],175);assert.equal(result.pixels.satelliteSnow[3],0);assert.equal(result.pixels.satelliteSnow[11],0);
});

test('visibility changes do not rebuild data; stale workers cannot publish and style reloads restore evidence',async()=>{
  const {createRoutingEvidenceDisplay}=await import('../tools/route-review/routing-evidence-display.mjs');
  const layers=new Map([['boundary',{}],['water-fill',{}],['water-shore',{}]]),sources=new Map(),workers=[],revoked=[],statuses=[];
  const map={getLayer:id=>layers.get(id),getSource:id=>sources.get(id),
    addSource(id,value){sources.set(id,{...value,setData(data){this.data=data;}});},addLayer(layer){layers.set(layer.id,layer);},
    removeLayer:id=>layers.delete(id),removeSource:id=>sources.delete(id),moveLayer(){},
    setLayoutProperty(id,key,value){layers.get(id)[key]=value;}};
  let sequence=0;
  const view=createRoutingEvidenceDisplay(map,{makeWorker(){const worker={postMessage(value){this.input=value;},terminate(){this.stopped=true;}};workers.push(worker);return worker;},
    urls:{createObjectURL:()=>`blob:${++sequence}`,revokeObjectURL:url=>revoked.push(url)},onStatus:value=>statuses.push(value)});
  const context={key:'study',bounds:[0,-1,1,0],copernicus:{tiles:[]},settings:{useWater:true,useCopernicusWater:true},display:{}};
  view.update(context);assert.equal(workers.length,1);
  view.update({...context,display:{satelliteWater:false}});assert.equal(workers.length,1);
  const response={images:{satelliteWater:{}},coordinates:[[0,0],[1,0],[1,-1],[0,-1]],sampleSpacingMeters:10};
  workers[0].onmessage({data:response});assert.equal(layers.get('routing-evidence-satelliteWater').visibility,'none');
  view.update(context);assert.equal(layers.get('routing-evidence-satelliteWater').visibility,'visible');
  const originalSource=sources.get('routing-evidence-satelliteWater');
  for(const flag of ['useWater','useIntermittentWater','useGlaciers','useVegetation','useTrails','useStreamCrossings','useCopernicusWater','useCopernicusVegetation','useCopernicusSnow']) {
    for(const enabled of [false,true])view.update({...context,settings:{...context.settings,[flag]:enabled,weights:{copernicusWater:60}}});
    assert.equal(workers.length,1,flag+' must not rebuild raster channels');assert.equal(sources.get('routing-evidence-satelliteWater'),originalSource);assert.equal(revoked.length,0);
  }
  sources.clear();layers.clear();layers.set('boundary',{});view.sync();assert.ok(layers.has('routing-evidence-satelliteWater'));
  view.update({...context,key:'other'});assert.deepEqual(revoked,['blob:1']);assert.equal(workers.length,2);
  workers[0].onmessage({data:response});assert.equal(sequence,1,'old study worker cannot restore an obsolete image');
  view.update(null);workers[1].onmessage({data:response});assert.equal(sequence,1);
  assert.equal(statuses.at(-1).entries.length,0);view.dispose();
});

test('default evidence visibility is independent of route weights and unavailable data never looks ready',async()=>{
  const {evidenceDisplaySettings}=await import('../tools/route-review/routing-evidence-display.mjs');
  assert.deepEqual(evidenceDisplaySettings(),{all:true,water:true,intermittentWater:true,glaciers:true,vegetation:true,trails:true,streams:true,satelliteSnow:true,satelliteWater:true,satelliteVegetation:true});
  assert.deepEqual(evidenceDisplaySettings({satelliteWater:false,water:0,unexpected:true}),{all:true,water:true,intermittentWater:true,glaciers:true,vegetation:true,trails:true,streams:true,satelliteSnow:true,satelliteWater:false,satelliteVegetation:true});
});


test('trail and road confirmation overlays use separate white-backed dashes; master eye preserves each preference and every cached image',async()=>{
  const {createRoutingEvidenceDisplay}=await import('../tools/route-review/routing-evidence-display.mjs');
  const {EVIDENCE_COLORS}=await import('../tools/route-review/routing-evidence-raster.mjs');
  const native={id:'native-trail',type:'line',paint:{'line-color':'brown'}},layers=new Map([[native.id,structuredClone(native)],['boundary',{}],['water-fill',{}],['water-shore',{}]]),sources=new Map(),workers=[],statuses=[];
  const map={getLayer:id=>layers.get(id),getSource:id=>sources.get(id),addSource(id,value){sources.set(id,{...value,setData(data){this.data=data;}});},addLayer(l){layers.set(l.id,l);},removeLayer:id=>layers.delete(id),removeSource:id=>sources.delete(id),moveLayer(){},setLayoutProperty(id,key,value){layers.get(id)[key]=value;}};
  const view=createRoutingEvidenceDisplay(map,{makeWorker(){const worker={postMessage(){},terminate(){}};workers.push(worker);return worker;},urls:{createObjectURL:()=> 'blob:test',revokeObjectURL:()=>assert.fail('visibility does not discard images')},onStatus:value=>statuses.push(value)});
  const trails={type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[[0,0],[1,1]]}},{type:'Feature',properties:{kind:'road'},geometry:{type:'LineString',coordinates:[[0,1],[1,0]]}}]};
  const context={key:'study',bounds:[0,0,1,1],trails,copernicus:{tiles:[]},settings:{useTrails:true,includeRoads:true,useWater:true,useCopernicusWater:true,useCopernicusVegetation:true},display:{satelliteVegetation:false}};
  view.update(context);workers[0].onmessage({data:{images:{satelliteWater:{},satelliteVegetation:{}},coordinates:[[0,1],[1,1],[1,0],[0,0]]}});
  for(const kind of ['trails','roads']){
    const layer=layers.get('routing-evidence-'+kind);assert.equal(layer.paint['line-color'],EVIDENCE_COLORS[kind]);assert.deepEqual(layer.paint['line-dasharray'],[3,2]);assert.equal(layers.get(layer.id+'-halo').paint['line-color'],'#ffffff');
    assert.deepEqual(layer.filter,[kind==='roads'?'==':'!=',['get','kind'],'road']);
  }
  assert.ok(statuses.at(-1).entries.some(e=>e.label.startsWith('Mapped roads')));
  const image=sources.get('routing-evidence-satelliteWater'),data=sources.get('routing-evidence-trails');
  view.update({...context,display:{...context.display,all:false}});
  for(const id of ['water-fill','routing-evidence-trails','routing-evidence-roads','routing-evidence-satelliteWater'])assert.equal(layers.get(id).visibility,'none');
  assert.deepEqual(statuses.at(-1).entries,[]);assert.deepEqual(layers.get(native.id),native,'the basemap remains unchanged');
  view.update(context);assert.equal(layers.get('routing-evidence-satelliteWater').visibility,'visible');assert.equal(layers.get('routing-evidence-satelliteVegetation').visibility,'none','restore the individual hidden state');
  assert.equal(sources.get('routing-evidence-satelliteWater'),image);assert.equal(sources.get('routing-evidence-trails'),data);assert.equal(workers.length,1);
  view.update({...context,settings:{...context.settings,includeRoads:false}});assert.equal(layers.get('routing-evidence-roads').visibility,'none');assert.equal(statuses.at(-1).entries.some(e=>e.label.startsWith('Mapped roads')),false);
});

test('stream evidence keeps its geometry through individual and master visibility toggles',async()=>{
  const {createRoutingEvidenceDisplay}=await import('../tools/route-review/routing-evidence-display.mjs');
  const {EVIDENCE_COLORS}=await import('../tools/route-review/routing-evidence-raster.mjs');
  const layers=new Map([['boundary',{}]]),sources=new Map(),statuses=[];
  const map={getLayer:id=>layers.get(id),getSource:id=>sources.get(id),addSource(id,value){sources.set(id,{...value,setData(data){this.data=data;}});},addLayer(l){layers.set(l.id,l);},removeLayer:id=>layers.delete(id),removeSource:id=>sources.delete(id),moveLayer(){},setLayoutProperty(id,key,value){layers.get(id)[key]=value;}};
  const view=createRoutingEvidenceDisplay(map,{makeWorker:()=>assert.fail('stream visibility requires no raster computation'),onStatus:value=>statuses.push(value)});
  const streams={type:'FeatureCollection',features:[{type:'Feature',properties:{kind:'stream'},geometry:{type:'LineString',coordinates:[[0,0],[1,1]]}}]};
  const context={key:'study',bounds:[0,0,1,1],streams,settings:{useStreamCrossings:true},display:{}};
  view.update(context);const source=sources.get('routing-evidence-streams'),layer=layers.get('routing-evidence-streams');
  assert.equal(layer.paint['line-color'],EVIDENCE_COLORS.streams);assert.notEqual(layer.paint['line-color'],EVIDENCE_COLORS.trails);
  assert.ok(statuses.at(-1).entries.some(e=>e.label==='Stream crossings · penalty'));
  for(const display of [{streams:false},{all:false}]){view.update({...context,display});assert.equal(layer.visibility,'none');assert.equal(sources.get('routing-evidence-streams'),source);assert.equal(statuses.at(-1).entries.length,0);}
  view.update(context);assert.equal(layer.visibility,'visible');assert.equal(sources.get('routing-evidence-streams'),source);
  view.update({...context,settings:{useStreamCrossings:false}});assert.equal(layer.visibility,'none');assert.equal(statuses.at(-1).entries.length,0);
  view.dispose();assert.equal(layers.has('routing-evidence-streams'),false);assert.equal(sources.has('routing-evidence-streams'),false);
});

test('intermittent-water polygons and margins stay separate from permanent water and toggles retain other imagery',async()=>{
  const {createRoutingEvidenceDisplay}=await import('../tools/route-review/routing-evidence-display.mjs');
  const {EVIDENCE_COLORS}=await import('../tools/route-review/routing-evidence-raster.mjs');
  const layers=new Map([['boundary',{}],['water-fill',{}],['water-shore',{}]]),sources=new Map(),workers=[],statuses=[];
  const map={getLayer:id=>layers.get(id),getSource:id=>sources.get(id),addSource(id,value){sources.set(id,{...value,setData(data){this.data=data;}});},addLayer(l){layers.set(l.id,l);},removeLayer:id=>layers.delete(id),removeSource:id=>sources.delete(id),moveLayer(){},setLayoutProperty(id,key,value){layers.get(id)[key]=value;}};
  const view=createRoutingEvidenceDisplay(map,{makeWorker(){const worker={postMessage(value){this.input=value;},terminate(){}};workers.push(worker);return worker;},urls:{createObjectURL:()=>`blob:${workers.length}`,revokeObjectURL(){}},onStatus:value=>statuses.push(value)});
  const context={key:'study',bounds:[0,-1,1,0],copernicus:{tiles:[]},settings:{useWater:true,useIntermittentWater:true,useCopernicusWater:true,intermittentWaterBufferMeters:0,weights:{water:100,intermittentWater:60}},display:{}};
  view.update(context);workers[0].onmessage({data:{images:{satelliteWater:{}},coordinates:[[0,0],[1,0],[1,-1],[0,-1]]}});
  const satellite=sources.get('routing-evidence-satelliteWater'),intermittentWater=polygon(20,-20,40,0),ready={...context,intermittentWater};
  view.update(ready);assert.equal(workers.length,1,'late polygons without a margin do not rebuild satellite images');
  const polygonSource=sources.get('routing-evidence-intermittentWater');
  assert.equal(polygonSource.data,intermittentWater);assert.notEqual(EVIDENCE_COLORS.intermittentWater,EVIDENCE_COLORS.water);
  assert.deepEqual(layers.get('routing-evidence-intermittentWater-edge').paint['line-dasharray'],[2,2]);
  for(const value of [{...ready,display:{intermittentWater:false}},{...ready,settings:{...ready.settings,useIntermittentWater:false}},{...ready,display:{all:false}}]) {
    view.update(value);assert.equal(layers.get('routing-evidence-intermittentWater').visibility,'none');
    assert.equal(sources.get('routing-evidence-intermittentWater'),polygonSource);assert.equal(sources.get('routing-evidence-satelliteWater'),satellite);assert.equal(workers.length,1);
  }
  view.update(ready);assert.equal(layers.get('routing-evidence-intermittentWater').visibility,'visible');
  assert.ok(statuses.at(-1).entries.some(entry=>entry.label==='Tidal areas · avoidance'));
  const margin={...ready,settings:{...ready.settings,intermittentWaterBufferMeters:25}};
  view.update(margin);assert.equal(workers.length,2);assert.equal(workers[1].input.intermittentWater,intermittentWater);assert.equal(workers[1].input.settings.useIntermittentWater,true);
  workers[1].onmessage({data:{images:{satelliteWater:{},intermittentWaterMargin:{}},coordinates:[[0,0],[1,0],[1,-1],[0,-1]]}});
  const image=sources.get('routing-evidence-intermittentWaterMargin');
  view.update({...margin,display:{intermittentWater:false}});assert.equal(layers.get('routing-evidence-intermittentWaterMargin').visibility,'none');assert.equal(sources.get('routing-evidence-intermittentWaterMargin'),image);assert.equal(workers.length,2);
  view.dispose();assert.equal(sources.has('routing-evidence-intermittentWater'),false);assert.equal(layers.has('routing-evidence-intermittentWater-edge'),false);
});

test('intermittent margin pixels use their own polygon geometry and buffer without broadening permanent water',async()=>{
  const {routingEvidenceRaster}=await import('../tools/route-review/routing-evidence-raster.mjs');
  const {createWaterBarrier}=await import('../tools/route-review/water.mjs');
  const intermittentWater=polygon(20,-40,40,-20),water=polygon(100,-40,120,-20),bounds=[...ll([0,-60]),...ll([140,0])];
  const result=routingEvidenceRaster({bounds,water,intermittentWater,settings:{useWater:true,waterBufferMeters:0,useIntermittentWater:true,intermittentWaterBufferMeters:10}});
  assert.deepEqual(Object.keys(result.pixels),['intermittentWaterMargin']);assert.equal(result.nonempty.intermittentWaterMargin,true);
  const barrier=createWaterBarrier(intermittentWater,{bufferMeters:10}),project=p=>[R*p[0]*Math.PI/180,R*Math.asinh(Math.tan(p[1]*Math.PI/180))];
  const left=project(result.coordinates[0])[0],top=project(result.coordinates[0])[1],right=project(result.coordinates[1])[0],bottom=project(result.coordinates[2])[1];
  for(let row=0;row<result.height;row++)for(let col=0;col<result.width;col++) {
    const p=[left+(col+.5)*(right-left)/result.width,top+(row+.5)*(bottom-top)/result.height],alpha=result.pixels.intermittentWaterMargin[(row*result.width+col)*4+3];
    const expected=p[0]>=0&&p[0]<=140&&p[1]>=-60&&p[1]<=0&&barrier.sampleProjected(p).margin;
    assert.equal(alpha,expected?175:0,'displayed margin matches routing barrier at this pixel');
  }
});

test('legend explanations use stable, accessible info buttons and only live status remains inline',async()=>{
  const {renderRoutingEvidenceKey}=await import('../tools/route-review/routing-evidence-display.mjs');
  const doc={createElement(tag){
    return {tag,style:{},attrs:{},children:[],setAttribute(name,value){this.attrs[name]=value;},
      addEventListener(){},append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;}};
  }};
  const key=doc.createElement('div');key.ownerDocument=doc;
  const status={entries:[{label:'Satellite vegetation · estimated',color:'#308030',pattern:'estimated-vegetation',detail:'An explanation about NDVI.'}],
    message:'Satellite inputs loading…',detail:'Uncoloured means low signal or no data.'};
  renderRoutingEvidenceKey(key,status);
  assert.equal(key.hidden,false);
  const [first,summary,loading]=key.children;
  assert.equal(first.children[1],status.entries[0].label);
  const [, , info,tip]=first.children;
  assert.equal(info.tag,'button');assert.equal(info.title,status.entries[0].detail);
  assert.equal(info.attrs.popovertarget,tip.id);assert.equal(info.attrs['aria-describedby'],tip.id);
  assert.equal(tip.attrs.popover,'auto');assert.equal(tip.textContent,status.entries[0].detail);
  assert.equal(summary.children[0],'Routing evidence');assert.equal(summary.children[2].textContent,status.detail);
  assert.equal(loading.textContent,status.message);
  renderRoutingEvidenceKey(key,structuredClone(status));assert.equal(key.children[0],first);
  renderRoutingEvidenceKey(key,{});assert.equal(key.hidden,true);assert.deepEqual(key.children,[]);
});

test('area overlays stay below basemap roads and paths without covering route geometry',async()=>{
  const {createRoutingEvidenceDisplay}=await import('../tools/route-review/routing-evidence-display.mjs');
  const entries=[
    {id:'study-base-relief',type:'raster'},
    {id:'study-base-road-casing',type:'line','source-layer':'RoadSegment'},
    {id:'study-base-junction',type:'line','source-layer':'QPWS Trails'},
    {id:'water-fill',type:'fill'},{id:'water-shore',type:'line'},
    {id:'strava-heatmap',type:'raster'},{id:'boundary',type:'line'},
    {id:'attempts',type:'line'},{id:'waypoints',type:'circle'},
  ];
  const layers=new Map(entries.map(l=>[l.id,l])),order=entries.map(l=>l.id),sources=new Map();
  let moves=0,worker;
  const insert=(id,before)=>order.splice(before===undefined?order.length:order.indexOf(before),0,id);
  const map={
    getStyle:()=>({layers:order.map(id=>layers.get(id))}),getLayer:id=>layers.get(id),getSource:id=>sources.get(id),
    addSource(id,s){sources.set(id,{...s,setData(v){this.data=v;}});},
    addLayer(layer,before){layers.set(layer.id,layer);insert(layer.id,before);},
    moveLayer(id,before){moves++;order.splice(order.indexOf(id),1);insert(id,before);},
    setLayoutProperty(id,key,value){layers.get(id)[key]=value;},
  };
  const display=createRoutingEvidenceDisplay(map,{makeWorker:()=>worker={terminate(){},postMessage(){}},urls:{createObjectURL:()=>'blob:test'}});
  const data={type:'FeatureCollection',features:[]};
  display.update({settings:{useWater:true,useTrails:true,includeRoads:true,useIntermittentWater:true,useCopernicusWater:true},
    water:data,vegetation:data,glaciers:data,trails:data,streams:data,intermittentWater:data,copernicus:{}});
  worker.onmessage({data:{coordinates:[[0,1],[1,1],[1,0],[0,0]],images:{satelliteWater:{}}}});
  for(const area of ['water-fill','water-shore','routing-evidence-vegetation','routing-evidence-glaciers',
    'routing-evidence-intermittentWater','routing-evidence-satelliteWater']){
    assert.ok(order.indexOf(area)>order.indexOf('study-base-relief'));
    for(const path of ['study-base-road-casing','study-base-junction','routing-evidence-trails','routing-evidence-roads'])
      assert.ok(order.indexOf(area)<order.indexOf(path),area+' should be below '+path);
  }
  assert.ok(order.indexOf('routing-evidence-roads')<order.indexOf('strava-heatmap'));
  assert.ok(order.indexOf('strava-heatmap')<order.indexOf('attempts'));
  assert.ok(order.indexOf('attempts')<order.indexOf('waypoints'));
  const before=moves;display.sync();assert.equal(moves,before);
});
