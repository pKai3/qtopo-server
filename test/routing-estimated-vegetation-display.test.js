const {test}=require('node:test');
const assert=require('node:assert/strict');
const R=6378137,step=2*Math.PI*R/(2**13*256);
const degrees=([x,y])=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
const metres=([lng,lat])=>[R*lng*Math.PI/180,R*Math.asinh(Math.tan(lat*Math.PI/180))];

test('hatching marks vegetated cloud and shadow gaps, with strengths following estimated greenness',async()=>{
  const {routingEvidenceRaster}=await import('../tools/route-review/routing-evidence-raster.mjs');
  const pixels=new Uint8Array(256*256*4);
  const put=(x,y,rgba)=>pixels.set(rgba,(y*256+x)*4);
  for(let y=0;y<256;y++)for(let x=0;x<256;x++)put(x,y,[0,x<70?145:x<140?165:230,x<140?5:4,255]);
  put(42,100,[0,0,2,255]);       // Low NDVI stays unmarked. The weak green region is also class 5.
  put(162,100,[0,0,2,255]);      // Same hatch phase as 102, but stronger surrounding greenness.
  put(100,100,[0,0,9,255]);      // Cloud: SCL retained, numeric indices masked.
  put(101,100,[0,0,3,255]);      // Cloud shadow.
  put(102,100,[0,0,2,255]);      // Terrain shadow.
  put(105,100,[255,255,0,0]);    // Missing data is not synthesized.
  put(106,100,[255,255,11,255]); // Snow is not synthesized.
  put(107,100,[0,255,4,255]);    // Observed vegetation has its original layer.
  const settings={useCopernicusWater:true,useCopernicusVegetation:true,useCopernicusSnow:true};
  const bounds=[...degrees([35*step,-110*step]),...degrees([170*step,-90*step])];
  const copernicus={tiles:[{z:13,x:4096,y:4096,width:256,height:256,pixels}]};
  const result=routingEvidenceRaster({bounds,copernicus,settings});
  const [left,top]=metres(result.coordinates[0]);
  assert.ok(result.nonempty.satelliteVegetationEstimated);
  function pixel(channel,x,y){
    const col=Math.floor((x+.5)-left/step),row=Math.floor(top/step+y+.5);
    const offset=(row*result.width+col)*4;
    return [...result.pixels[channel].subarray(offset,offset+4)];
  }
  for(const x of [100,101,102]){
    const hatch=pixel('satelliteVegetationEstimated',x,100);
    assert.ok([[48,101,48],[126,175,93]].some(color=>color.every((n,i)=>hatch[i]===n)));
    assert.ok(hatch[3]>0,'supported weak vegetation estimates still have a visible area fill');
    assert.equal(pixel('satelliteVegetation',x,100)[3],0);
    assert.equal(pixel('satelliteWater',x,100)[3],0);
    assert.equal(pixel('satelliteSnow',x,100)[3],0);
  }
  for(const x of [42,99,105,106,107])assert.equal(pixel('satelliteVegetationEstimated',x,100)[3],0);
  assert.ok(pixel('satelliteVegetationEstimated',162,100)[3]>pixel('satelliteVegetationEstimated',102,100)[3]+50);
  assert.equal(pixel('satelliteSnow',106,100)[3],175);
  assert.deepEqual(pixel('satelliteVegetation',107,100),[32,149,69,175]);
  const disabled=routingEvidenceRaster({bounds,copernicus,settings:{...settings,useCopernicusVegetation:false}});
  assert.equal(disabled.pixels.satelliteVegetationEstimated,undefined);
});

test('the estimated raster and its legend use the existing satellite vegetation eye',async()=>{
  const {createRoutingEvidenceDisplay}=await import('../tools/route-review/routing-evidence-display.mjs');
  const layers=new Map([['boundary',{}]]),sources=new Map(),workers=[],statuses=[],revoked=[];
  const map={getLayer:id=>layers.get(id),getSource:id=>sources.get(id),
    addSource(id,value){sources.set(id,value);},addLayer(layer){layers.set(layer.id,layer);},
    removeLayer:id=>layers.delete(id),removeSource:id=>sources.delete(id),moveLayer(){},
    setLayoutProperty(id,key,value){layers.get(id)[key]=value;}};
  let sequence=0;
  const view=createRoutingEvidenceDisplay(map,{makeWorker(){const worker={postMessage(){},terminate(){}};workers.push(worker);return worker;},
    urls:{createObjectURL:()=>`blob:${++sequence}`,revokeObjectURL:url=>revoked.push(url)},onStatus:value=>statuses.push(value)});
  const context={key:'study',bounds:[0,-1,1,0],copernicus:{tiles:[]},settings:{useCopernicusWater:true,useCopernicusVegetation:true},display:{}};
  const channel='satelliteVegetationEstimated',estimate='routing-evidence-'+channel,measured='routing-evidence-satelliteVegetation',water='routing-evidence-satelliteWater';
  view.update(context);
  workers[0].onmessage({data:{images:{[channel]:{},satelliteVegetation:{},satelliteWater:{}},nonempty:{[channel]:true,satelliteVegetation:true,satelliteWater:true},coordinates:[[0,0],[1,0],[1,-1],[0,-1]]}});
  const legend=()=>statuses.at(-1).entries.find(entry=>entry.label==='Satellite vegetation · estimated');
  const visibility=id=>layers.get(id).visibility??'visible';
  assert.equal(visibility(estimate),'visible');
  assert.equal(legend().pattern,'estimated-vegetation');
  assert.match(legend().detail,/average NDVI across surrounding clear land/);
  const source=sources.get(estimate);
  view.update({...context,display:{satelliteVegetation:false}});
  for(const id of [estimate,measured])assert.equal(layers.get(id).visibility,'none');
  assert.equal(visibility(water),'visible');assert.equal(legend(),undefined);
  view.update({...context,display:{all:false}});assert.equal(layers.get(estimate).visibility,'none');
  view.update(context);assert.equal(layers.get(estimate).visibility,'visible');
  assert.strictEqual(sources.get(estimate),source);assert.equal(workers.length,1);
  view.dispose();assert.equal(sources.has(estimate),false);assert.equal(revoked.length,3);
});


test('the estimated raster fills a supported cloud patch through its centre',async()=>{
  const {routingEvidenceRaster}=await import('../tools/route-review/routing-evidence-raster.mjs');
  const pixels=new Uint8Array(256*256*4);
  for(let y=0;y<256;y++)for(let x=0;x<256;x++)
    pixels.set(x>=100&&x<=175&&y>=100&&y<=175?[0,0,9,255]:[0,210,4,255],(y*256+x)*4);
  const copernicus={tiles:[{z:13,x:4096,y:4096,width:256,height:256,pixels}]};
  const bounds=[...degrees([97*step,-181*step]),...degrees([181*step,-97*step])];
  const result=routingEvidenceRaster({bounds,copernicus,settings:{useCopernicusVegetation:true}});
  const [left,top]=metres(result.coordinates[0]),estimate=result.pixels.satelliteVegetationEstimated;
  function alpha(x,y){
    const col=Math.floor(x+.5-left/step),row=Math.floor(top/step+y+.5);
    return estimate[(row*result.width+col)*4+3];
  }
  for(let y=100;y<=175;y++)for(let x=100;x<=175;x++)assert.ok(alpha(x,y)>50,`missing green area fill at ${x},${y}`);
  assert.equal(alpha(99,100),0);assert.equal(alpha(176,100),0);
});

test('a study with no supported green estimates has no estimated vegetation overlay',async()=>{
  const {routingEvidenceRaster}=await import('../tools/route-review/routing-evidence-raster.mjs');
  const pixels=new Uint8Array(256*256*4);
  for(let y=0;y<256;y++)for(let x=0;x<256;x++)
    pixels.set(x===100&&y===100?[0,0,2,255]:[0,145,5,255],(y*256+x)*4);
  const copernicus={tiles:[{z:13,x:4096,y:4096,width:256,height:256,pixels}]};
  const bounds=[...degrees([90*step,-110*step]),...degrees([110*step,-90*step])];
  const result=routingEvidenceRaster({bounds,copernicus,settings:{useCopernicusVegetation:true}});
  assert.equal(result.pixels.satelliteVegetationEstimated,undefined);
  assert.equal(result.nonempty.satelliteVegetationEstimated,undefined);
});
