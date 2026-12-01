const {test}=require('node:test');
const assert=require('node:assert/strict');
const modulePromise=import('../public/relief-refresh.mjs');
const before={tiles:'/relief-auto/qld/abc-1/{z}/{x}/{y}.png?base=manual'};
const after={tiles:'/relief-auto/qld/abc-2/{z}/{x}/{y}.png?base=manual'};

test('relief requests follow the latest snapshot without changing vector/resource URLs',async()=>{
  const {reliefTileURL}=await modulePromise;
  assert.equal(reliefTileURL('http://localhost/relief-auto/qld/abc-1/17/22/33.png',{qld:after},'http://localhost'),
    'http://localhost/relief-auto/qld/abc-2/17/22/33.png?base=manual');
  for(const url of ['http://localhost/vector/qld/17/22/33.pbf','http://elsewhere/relief-auto/qld/abc-1/17/22/33.png'])assert.equal(reliefTileURL(url,{qld:after},'http://localhost'),url);
});
test('a publication refreshes only changed relief tiles and never replaces the map style',async()=>{
  const {refreshReliefTiles}=await modulePromise,calls=[];
  const tiles=[{z:17,x:22,y:33}],map={getSource:()=>({}),refreshTiles:(...args)=>calls.push(args),setStyle:()=>assert.fail('base map changed')};
  await refreshReliefTiles({map,provider:'qld',before,after,fetchImpl:async url=>{
    assert.equal(url,'/api/relief/changes/qld/abc-1/abc-2');return {ok:true,json:async()=>({tiles})};
  }});
  assert.deepEqual(calls,[['qtopo-relief',tiles]]);
  await refreshReliefTiles({map,provider:'qld',before,after,isCurrent:()=>false,fetchImpl:async()=>({ok:true,json:async()=>({tiles})})});
  assert.equal(calls.length,1,'late response cannot refresh a newly selected style');
});
test('missing history refreshes only relief; an empty change set does no work',async()=>{
  const {refreshReliefTiles}=await modulePromise,calls=[];
  const map={getSource:()=>({}),refreshTiles:(...args)=>calls.push(args)};
  await refreshReliefTiles({map,provider:'qld',before,after,fetchImpl:async()=>{throw Error('offline');}});
  assert.deepEqual(calls,[['qtopo-relief',undefined]]);
  await refreshReliefTiles({map,provider:'qld',before,after,fetchImpl:async()=>({ok:true,json:async()=>({tiles:[]})})});
  assert.equal(calls.length,1);
});

test('mosaic refresh follows its own source and publication history',async()=>{
  const {reliefTileURL,refreshReliefTiles}=await modulePromise,calls=[];
  const before={tiles:'/relief-auto-mosaic/qld/m-1/{z}/{x}/{y}.png'},after={tiles:'/relief-auto-mosaic/qld/m-2/{z}/{x}/{y}.png'};
  assert.equal(reliefTileURL('http://localhost/relief-auto-mosaic/qld/m-1/17/22/33.png',{qld:after},'http://localhost'),'http://localhost/relief-auto-mosaic/qld/m-2/17/22/33.png');
  await refreshReliefTiles({map:{getSource:()=>({}),refreshTiles:(...args)=>calls.push(args)},provider:'qld',before,after,fetchImpl:async url=>{
    assert.equal(url,'/api/relief/mosaic/changes/qld/m-1/m-2');return {ok:true,json:async()=>({tiles:[{z:17,x:22,y:33}]})};
  }});assert.deepEqual(calls,[['qtopo-relief',[{z:17,x:22,y:33}]]]);
});
