const {test}=require('node:test');
const assert=require('node:assert/strict');
const R=6378137,W=2*Math.PI*R,step=W/(2**13*256);
const ll=([x,y])=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const polygon=(a,b,c,d)=>({type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[[a,b],[c,b],[c,d],[a,d],[a,b]].map(ll)]}}]});

test('evidence colours use numeric water/vegetation samples and the same snow, cloud and glacier masks',async()=>{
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
  assert.equal(water[19],0,'mapped glaciers suppress satellite water');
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
  sources.clear();layers.clear();layers.set('boundary',{});view.sync();assert.ok(layers.has('routing-evidence-satelliteWater'));
  view.update({...context,key:'other'});assert.deepEqual(revoked,['blob:1']);assert.equal(workers.length,2);
  workers[0].onmessage({data:response});assert.equal(sequence,1,'old study worker cannot restore an obsolete image');
  view.update(null);workers[1].onmessage({data:response});assert.equal(sequence,1);
  assert.equal(statuses.at(-1).entries.length,0);view.dispose();
});

test('default evidence visibility is independent of route weights and unavailable data never looks ready',async()=>{
  const {evidenceDisplaySettings}=await import('../tools/route-review/routing-evidence-display.mjs');
  assert.deepEqual(evidenceDisplaySettings(),{water:true,glaciers:true,vegetation:true,trails:true,satelliteSnow:true,satelliteWater:true,satelliteVegetation:true});
  assert.deepEqual(evidenceDisplaySettings({satelliteWater:false,water:0,unexpected:true}),{water:true,glaciers:true,vegetation:true,trails:true,satelliteSnow:true,satelliteWater:false,satelliteVegetation:true});
});
