const {test}=require('node:test');
const assert=require('node:assert/strict');
const {encode,message}=require('../lib/vector-values');
const load=()=>import('../public/backroad-routing.mjs');
const int=(key,value)=>Buffer.concat([encode(key),encode(value)]);
const string=(key,value)=>message(key,Buffer.from(value));
const packed=(key,items)=>message(key,Buffer.concat(items.map(encode)));
const signed=n=>n<0?-2*n-1:2*n;
function lineCommands(lines){
  let x=0,y=0;
  const point=([a,b])=>{const result=[signed(a-x),signed(b-y)];x=a;y=b;return result;};
  return lines.flatMap(([a,...rest])=>[9,...point(a),rest.length*8+2,...rest.flatMap(point)]);
}
function layer(name,rows){
  const keys=[],values=[],features=[];
  for(const [i,{props={},type=2,lines,commands}] of rows.entries()){
    const tags=[];
    for(const [key,value] of Object.entries(props)){
      let k=keys.indexOf(key),v=values.indexOf(value);
      if(k<0){k=keys.length;keys.push(key);}
      if(v<0){v=values.length;values.push(value);}
      tags.push(k,v);
    }
    features.push(message(18,Buffer.concat([int(8,i+1),packed(18,tags),int(24,type),packed(34,commands??lineCommands(lines))])));
  }
  return message(26,Buffer.concat([int(120,2),...features,string(10,name),int(40,4096),...keys.map(k=>string(26,k)),
    ...values.map(v=>message(34,typeof v==='boolean'?int(56,Number(v)):string(10,v)))]));
}
const tile={z:14,x:2589,y:5562}, max=4096;
const tileUrl='/overlays/backroad-status/14/2589/5562.mvt';
const longitude=x=>(tile.x+x/max)/2**tile.z*360-180;
const latitude=y=>Math.atan(Math.sinh(Math.PI*(1-2*(tile.y+y/max)/2**tile.z)))*180/Math.PI;
const at=(x,y)=>[longitude(x),latitude(y)];
const extent=(l,t,r,b)=>[longitude(l),latitude(b),longitude(r),latitude(t)];
const response=data=>new Response(data,{headers:{'Content-Type':'application/vnd.mapbox-vector-tile'}});
const getLines=result=>result.features.map(f=>f.geometry.coordinates);

test('loads exact study tiles and selects only line geometry from roads without claims of access',async()=>{
  const {fetchBackroadRoads}=await load();
  const bounds=extent(500,500,3500,3500),calls=[];
  const a=[[20,1000],[900,1000],[3900,1000]],b=[[1300,1200],[3000,2100]];
  const payload=Buffer.concat([
    layer('road-features',[{lines:[[[600,777],[1500,777]]]}]),
    layer('roads',[
      {props:{condition:'NOMINAL'},lines:[a,b]},
      {props:{condition:'UNKNOWN'},lines:[[[1000,2700],[1200,2700]]]},
      {type:1,commands:[9,2200,2200]},
      {props:{condition:'IMPASSABLE'},lines:[[[1000,2800],[1200,2800]]]},
      {props:{status:'temporarily closed'},lines:[[[1000,2900],[1200,2900]]]},
      {props:{isClosed:true},lines:[[[1000,3000],[1200,3000]]]},
      {props:{passable:false},lines:[[[1000,3100],[1200,3100]]]},
    ]),
  ]);
  const data=await fetchBackroadRoads(bounds,{fetchImpl:async url=>{calls.push(url);return response(payload);}});
  assert.deepEqual(calls,[tileUrl]);
  assert.deepEqual(getLines(data),[[at(500,1000),at(900,1000),at(3500,1000)],b.map(p=>at(...p)),[at(1000,2700),at(1200,2700)]]);
  for(const f of data.features)assert.deepEqual(f.properties,{kind:'road',source:'backroadstatus'});
});

test('deduplicates tile-buffer edges across adjacent tiles and excludes a coincident reported closure',async()=>{
  const {fetchBackroadRoads}=await load();
  const bounds=extent(3600,500,4600,3500),calls=[];
  const a=[3900,1500],b=[4150,1600],c=[4220,1700],d=[4250,1750];
  const rel=x=>[x[0]-max,x[1]];
  const first=layer('roads',[{lines:[[a,b,c,d]]}]);
  const second=layer('roads',[{lines:[[rel(d),rel(c),rel(b)]]},{props:{condition:'IMPASSABLE'},lines:[[rel(c),rel(b)]]}]);
  const data=await fetchBackroadRoads(bounds,{fetchImpl:async url=>{calls.push(url);return response(url===tileUrl?first:second);}});
  assert.deepEqual(calls,[tileUrl,tileUrl.replace('/2589/','/2590/')]);
  assert.deepEqual(getLines(data),[[a,b].map(p=>at(...p)),[c,d].map(p=>at(...p))]);
});

test('handles absences, rejects partial failures and avoids requesting tiles outside coverage',async()=>{
  const {fetchBackroadRoads}=await load();
  const absent={type:'FeatureCollection',features:[]};
  assert.deepEqual(await fetchBackroadRoads([151,-34,151.1,-33.9],{fetchImpl:()=>assert.fail('outside Canada')}),absent);
  assert.deepEqual(await fetchBackroadRoads(extent(500,500,3500,3500),{fetchImpl:async()=>new Response(null,{status:204})}),absent);
  const same=extent(3600,500,4600,3500);
  await assert.rejects(fetchBackroadRoads(same,{fetchImpl:async url=>url===tileUrl?response(layer('roads',[{lines:[[[3900,1500],[4100,1700]]]}])):new Response(null,{status:502})}),/could not load/);
  const controller=new AbortController();
  const promise=fetchBackroadRoads(same,{signal:controller.signal,fetchImpl:(_, {signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))});
  controller.abort();await assert.rejects(promise,{name:'AbortError'});
});

test('rejects abusive bounds, malformed geometry and excessive decoded or transferred data',async()=>{
  const {fetchBackroadRoads}=await load(), bounds=extent(500,500,3500,3500),noFetch=()=>assert.fail('not a valid study');
  await assert.rejects(fetchBackroadRoads([0,0,-1,1],{fetchImpl:noFetch}),/Invalid Backroad Status study bounds/);
  await assert.rejects(fetchBackroadRoads([-135,49,-120,60],{fetchImpl:noFetch}),/too large/);
  await assert.rejects(fetchBackroadRoads(bounds,{fetchImpl:async()=>response(layer('roads',[{commands:[9,2000,2000,10,2]}]))}),/Invalid Backroad Status vector tile/);
  await assert.rejects(fetchBackroadRoads(bounds,{fetchImpl:async()=>response(layer('roads',[{lines:[[[700,700],[300000,300000]]]}]))}),/Invalid Backroad Status vector tile/);
  const oversizedFeatures=layer('roads',Array.from({length:20001},()=>({lines:[[[700,700],[900,900]]]})));
  await assert.rejects(fetchBackroadRoads(bounds,{fetchImpl:async()=>response(oversizedFeatures)}),/too large/);
  await assert.rejects(fetchBackroadRoads(bounds,{fetchImpl:async()=>response(new Uint8Array(2*1024**2+1))}),/too large/);
});
