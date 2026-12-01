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

test('PNG refresh ignores distant publications and includes metatile buffers, overzoom and both states',async()=>{
  const {refreshRasterTiles,affectedRasterTiles}=await modulePromise,calls=[];
  const requested=[{z:15,x:30258,y:19054},{z:15,x:30270,y:19054},{z:18,x:30258*8,y:19054*8}];
  const local={z:17,x:30258*4,y:19054*4},distant={z:17,x:30258*4+1000,y:19054*4};
  assert.deepEqual(affectedRasterTiles([distant],requested),[]);
  assert.deepEqual(affectedRasterTiles([local],requested),[requested[0],requested[2]]);
  assert.deepEqual(affectedRasterTiles([{z:17,x:30258*4-1,y:19054*4}],[requested[0]]),[requested[0]],'the buffer crosses the metatile boundary');
  const map={getSource:()=>({}),refreshTiles:(...args)=>calls.push(args)};
  const options={map,provider:'auto',before:{qld:before,nsw:before},after:{qld:after,nsw:after},requested};
  await refreshRasterTiles({...options,fetchImpl:async url=>({ok:true,json:async()=>({tiles:[url.includes('/nsw/')?local:distant]})})});
  assert.deepEqual(calls,[['topo',[requested[0],requested[2]]]]);
  await refreshRasterTiles({...options,fetchImpl:async()=>({ok:true,json:async()=>({tiles:[distant]})})});
  assert.equal(calls.length,1,'no tile requests when a remote area finishes');
  await refreshRasterTiles({...options,isCurrent:()=>false,fetchImpl:async()=>({ok:true,json:async()=>({tiles:[local]})})});
  assert.equal(calls.length,1,'late responses cannot refresh a newly selected view');
  await refreshRasterTiles({...options,fetchImpl:async()=>{throw Error('history expired');}});
  assert.deepEqual(calls.at(-1),['topo'],'missing history still refreshes safely');
});
