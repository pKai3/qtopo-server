const {test}=require('node:test');
const assert=require('node:assert/strict');
const lib=import('../tools/route-review/route-corridor.mjs');
const lon=m=>m/111195;
test('localized steep sections and absent elevations do not turn into a pass',async()=>{
  const {checkCorridor}=await lib;
  const points=[[0,0],[lon(10),0],[lon(20),0],[lon(30),0]];
  const sample=([x])=>x>lon(23)?null:Math.max(0,Math.min(10,(x-lon(6))*111195*2));
  const result=checkCorridor(points,{sample,spacing:[1],sources:['qld']},{maxSlopeDegrees:40,maxRouteSlopeDegrees:40});
  assert.ok(result.metres.checked>0&&result.metres.flagged>0&&result.metres.missing>0);
  assert.ok(result.runs.some(x=>x.kind==='flagged')&&result.runs.some(x=>x.kind==='missing'));
  assert.ok(Math.abs(Object.values(result.metres).reduce((sum,x)=>sum+x,0)-30)<.1);
});
test('refinement windows stop at mandatory anchors, unknown cells and overrides',async()=>{
  const {refinementWindows}=await lib;
  const points=Array.from({length:7},(_,i)=>[lon(i*10),0]);
  const windows=refinementWindows(points,{byEdge:['missing','flagged','flagged','flagged','flagged','override']},[points[3]]);
  assert.deepEqual(windows,[{start:1,end:3},{start:3,end:5}]);
});
test('refinement raster never invents missing values or permits diagonal bbox shortcuts',async()=>{
  const {refinementGrid}=await lib;
  const {grid,buffer}=refinementGrid([[0,0],[lon(100),0],[lon(100),lon(100)]],
    {spacing:[1],sample:([x,y])=>y>lon(80)&&x>lon(85)?null:10},10);
  const height=new Float32Array(buffer);
  const [left,dx,,top,,dy]=grid.transform;
  const cell=(m,n)=>height[Math.floor((n-top)/dy)*grid.width+Math.floor((m-left)/dx)];
  assert.equal(cell(50,0),10);
  assert.equal(cell(70,70),grid.nodata);
  assert.equal(cell(99,90),grid.nodata);
});
test('Canadian automatic reuse demands fine actual grid and continuous published footprint',async()=>{
  const {mayReuseCanadaTerrain}=await lib;
  const coverage={coverageZoom:12,sources:[{id:'cahrdem2',resolutionMetres:2,percent:100}]};
  assert.equal(mayReuseCanadaTerrain(coverage,1.65),true);
  assert.equal(mayReuseCanadaTerrain(coverage,3.3),false);
  assert.equal(mayReuseCanadaTerrain({...coverage,coverageZoom:8},2),false);
  assert.equal(mayReuseCanadaTerrain({...coverage,sources:[{...coverage.sources[0],percent:99}]},2),false);
});
test('worker preserves the original and finds a local detour around a synthetic steep barrier',async()=>{
  const {gzipSync}=require('node:zlib');
  const W=200,H=160,v=new Float32Array(W*H);
  for(let j=0;j<H;j++)for(let i=0;i<W;i++){
    const x=i-40,y=80-j;v[j*W+i]=(x>=50&&x<=65&&Math.abs(y)<=15)?20:0;
  }
  const points=Array.from({length:25},(_,i)=>[lon(i*5),0]);
  const tile={grid:{width:W,height:H,transform:[-40,1,0,80,0,-1],nodata:-32768,encoding:'float32-le'},compression:'gzip',
    data:gzipSync(Buffer.from(v.buffer)).toString('base64'),source:{id:'qld',spacingMetres:1}};
  const replies=[];
  global.self={postMessage:x=>replies.push(x)};
  try {
    await import('../tools/route-review/route-corridor-worker.mjs');
    const settings={maxSlopeDegrees:40,maxRouteSlopeDegrees:30,useHeatmap:false,useTrails:false,useWater:false};
    await self.onmessage({data:{type:'validate',elevation:{tiles:[tile]},points,settings,overrides:[]}});
    assert.equal(replies[0].type,'validated');
    assert.ok(replies[0].checked.metres.flagged>0);
    await self.onmessage({data:{type:'refine',points,settings,anchors:[],preferences:{},width:40}});
    const result=replies[1];
    assert.equal(result.type,'refined');assert.ok(result.count>0);
    assert.deepEqual(result.points[0],points[0]);assert.deepEqual(result.points.at(-1),points.at(-1));
    assert.ok(result.points.some(p=>Math.abs(p[1])>lon(15)));assert.ok(points.every(p=>p[1]===0));
  }finally{delete global.self;}
});
test('corridor progress arrives before completion across split stream boundaries',async()=>{
  const {readCorridorResponse}=await import('../tools/route-review/route-corridor-ui.mjs');
  let stream;
  const packet=text=>stream.enqueue(new TextEncoder().encode(text));
  const response=new Response(new ReadableStream({start(controller){stream=controller;}}),{headers:{'Content-Type':'application/x-ndjson'}});
  let seen;const progress=new Promise(resolve=>{seen=resolve;});
  const result=readCorridorResponse(response,seen);
  packet('{"type":"ch');
  packet('unk","id":4,"state":"downloading"}\n');
  assert.deepEqual(await progress,{type:'chunk',id:4,state:'downloading'});
  packet('{"type":"result","result":{"tiles":[],"missing":[]}}\n');
  stream.close();
  assert.deepEqual(await result,{tiles:[],missing:[]});
});
test('validation worker accumulates and uses independently streamed terrain tiles',async()=>{
  const {gzipSync}=require('node:zlib');
  const width=12,height=12,values=new Float32Array(width*height).fill(30);
  const tile={grid:{width,height,transform:[-6,1,0,6,0,-1],nodata:-32768,encoding:'float32-le'},compression:'gzip',
    data:gzipSync(Buffer.from(values.buffer)).toString('base64'),source:{id:'qld',spacingMetres:1}};
  const replies=[];
  global.self={postMessage:x=>replies.push(x)};
  try {
    await import('../tools/route-review/route-corridor-worker.mjs?stream-test');
    await self.onmessage({data:{type:'tile',tile}});
    assert.equal(replies[0].type,'tile-ready');
    await self.onmessage({data:{type:'validate',streamed:true,elevation:{tiles:[]},points:[[0,0],[lon(2),0]],settings:{maxSlopeDegrees:40,maxRouteSlopeDegrees:30},overrides:[]}});
    assert.equal(replies[1].type,'validated');
    assert.ok(replies[1].checked.metres.checked>1.9);
    assert.equal(replies[1].checked.metres.missing,0);
  }finally{delete global.self;}
});

test('an ELVIS corridor shows dataset, offsets and blocks before requesting elevation',async()=>{
  const {createRouteCorridorControls}=await import('../tools/route-review/route-corridor-ui.mjs');
  const nodes=new Map(),featureFrames=[],tileFrames=[],calls=[];
  const node=id=>{
    if(!nodes.has(id))nodes.set(id,{value:'',hidden:false,disabled:false,textContent:''});
    return nodes.get(id);
  };
  const source=node('route-corridor-source'),options={'auto':{},'direct':{},'nsw-lidar':{}};
  source.value='auto';
  source.querySelector=selector=>options[selector.split('"')[1]];
  Object.defineProperty(source,'selectedOptions',{get:()=>[options[source.value]]});
  const area={type:'Polygon',coordinates:[[[150,-34],[151,-34],[151,-33],[150,-33],[150,-34]]]};
  const ctx={caseId:'nsw-case',sectionId:'a',points:[[150.25,-33.7],[150.26,-33.7]],nsw:true,settings:{}};
  const original={document:global.document,fetch:global.fetch,Worker:global.Worker};
  global.document={getElementById:node};
  global.fetch=async(url,init)=>{
    calls.push({url,body:init?.body});
    if(url.endsWith('corridor-options'))return Response.json({elvis:true});
    if(url.endsWith('corridor-plan'))return Response.json({label:'NSW ELVIS LiDAR DEM',spacingMetres:2,corridor:area,coverage:[area],
      chunks:[{id:0,bounds:[150,-34,151,-33],state:'covered'},{id:1,bounds:[151,-34,152,-33],state:'unavailable'}]});
    return Response.json({tiles:[],missing:[]});
  };
  global.Worker=class {postMessage(){} terminate(){}};
  try{
    const controls=createRouteCorridorControls({context:()=>ctx,preferences:()=>({}),setGeometry:f=>featureFrames.push(f),
      setDownloadGeometry:f=>tileFrames.push(f),keep:()=>{}});
    controls.refresh();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(options['nsw-lidar'].disabled,false);
    source.value='nsw-lidar';
    await node('route-validate').onclick();
    assert.deepEqual(calls.map(c=>c.url.split('/').at(-1)),['corridor-options','corridor-plan']);
    assert.equal(JSON.parse(calls[1].body).source,'nsw-lidar');
    assert.match(node('route-corridor-status').textContent,/NSW ELVIS LiDAR DEM · 2 m grid/);
    assert.deepEqual(featureFrames.at(-1).map(f=>f.properties.kind),['coverage','offset']);
    assert.deepEqual(tileFrames.at(-1).features.map(f=>f.properties.state),['covered','unavailable']);
    assert.equal(node('route-corridor-confirm').hidden,false);
    await node('route-corridor-confirm').onclick();
    assert.equal(calls.at(-1).url.split('/').at(-1),'corridor');
    assert.equal(calls[1].body,calls[2].body);
    controls.clear();
    assert.equal(tileFrames.at(-1).features.length,0);
  }finally{Object.assign(global,original);}
});
