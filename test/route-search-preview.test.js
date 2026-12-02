const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {Worker}=require('node:worker_threads');
const {pathToFileURL}=require('node:url');
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));
const anchors=[[152,-28],[152.0001,-28.0001],[152.0002,-28.0002],[152.0003,-28.0003]];
const prefix=(index=0)=>({points:[anchors[index],[anchors[index][0]+.00003,anchors[index][1]-.00002]],expandedNodes:1024,estimatedRemainingMetres:10});
async function harness(t,{parallel=false,enabled=false,sections}={}) {
  const {createAttemptQueue}=await import('../tools/route-review/attempts.mjs'),workers=[];
  const grid={width:32,height:32,transform:[0,1,0,0,0,-1],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const plan={caseId:'c',grid,buffer:new ArrayBuffer(32*32*4),sections:sections||[{id:'s',start:anchors[0],end:anchors[2],waypoints:[anchors[1]]}]};
  let updates=0;
  const queue=createAttemptQueue({delay:0,sharedMemory:parallel,maxWorkers:2,liveSearchPreview:enabled,onUpdate(){updates++;},makeWorker(){
    const worker={messages:[],postMessage(message){this.messages.push(message);},terminate(){this.terminated=true;}};workers.push(worker);return worker;
  }});t.after(()=>queue.reset());
  queue.update(plan);await tick();workers.forEach(worker=>worker.onmessage({data:{type:'ready'}}));
  const send=(worker,data)=>worker.onmessage({data});
  const preview=(worker,legIndex,value=prefix(legIndex))=>send(worker,{type:'preview',requestId:worker.messages.at(-1).requestId,legIndex,preview:value});
  return {queue,plan,workers,send,preview,get updates(){return updates;}};
}

test('live search is opt-in, its preference never reroutes or changes cached answers, and disabling clears it immediately',async t=>{
  const h=await harness(t),{queue,plan,workers,preview,send}=h,first=workers[0];
  assert.equal(first.messages.at(-1).streamSearch,false);preview(first,0);
  assert.ok(!queue.result('s').provisionalLegs.some(Boolean));
  queue.setSearchPreview(true);queue.update(plan);await tick();
  assert.equal(workers.length,1);assert.equal(first.messages.length,2,'enabling does not restart the active calculation');
  preview(first,0);assert.ok(!queue.result('s').provisionalLegs.some(Boolean),'a request begun with previews off stays off');
  queue.update(plan,true);await tick();const worker=workers[1];send(worker,{type:'ready'});
  const request=worker.messages.at(-1);assert.equal(request.streamSearch,true);
  preview(worker,0);const current=queue.result('s');assert.deepEqual(current.provisionalLegs[0],prefix());
  assert.equal(current.points,undefined);assert.equal(current.metrics,undefined);
  queue.setSearchPreview(false);assert.ok(!queue.result('s').provisionalLegs.some(Boolean));
  assert.equal(worker.terminated,undefined);assert.equal(worker.messages.length,2);
  preview(worker,0);assert.ok(!queue.result('s').provisionalLegs.some(Boolean));
  queue.setSearchPreview(true);preview(worker,0);
  assert.deepEqual(queue.result('s').provisionalLegs[0],prefix());
  send(worker,{type:'result',requestId:request.requestId,status:'ok',points:anchors.slice(0,3),metrics:{length:20}});
  const finished=queue.result('s');assert.equal(finished.status,'ok');assert.equal(finished.provisionalLegs,undefined);
  queue.setSearchPreview(false);queue.setSearchPreview(true);queue.update(plan);await tick();
  assert.equal(queue.result('s'),finished);assert.equal(workers.length,2,'display preference shares the original result cache');
});

test('sequential previews retain their own leg state through progress, disappear on completion/failure, and reject stale or malformed messages',async t=>{
  const {queue,plan,workers,preview,send}=await harness(t,{enabled:true}),worker=workers[0],request=worker.messages.at(-1);
  for(const [index,value]of [[-1,prefix()],[2,prefix()],[0,{points:[anchors[1],anchors[2]]}],[0,{points:[anchors[0],[NaN,-28]]}],[0,{points:[]}]] )preview(worker,index,value);
  assert.ok(!queue.result('s').provisionalLegs.some(Boolean));
  preview(worker,0);const previews=queue.result('s').provisionalLegs;
  send(worker,{type:'progress',requestId:request.requestId,progress:{expandedNodes:2000,leg:1,legs:2}});
  assert.equal(queue.result('s').provisionalLegs,previews,'numeric progress does not recreate path geometry');
  const leg={status:'ok',points:anchors.slice(0,2)};
  send(worker,{type:'leg',requestId:request.requestId,legIndex:0,result:leg});
  assert.equal(queue.result('s').completedLegs[0],leg);assert.equal(queue.result('s').provisionalLegs[0],undefined);
  preview(worker,0);assert.equal(queue.result('s').provisionalLegs[0],undefined,'completed legs cannot be replaced by late search snapshots');
  preview(worker,1);assert.deepEqual(queue.result('s').provisionalLegs[1],prefix(1));
  send(worker,{type:'result',requestId:request.requestId,status:'no-route',message:'No connection'});
  const failed=queue.result('s');assert.equal(failed.provisionalLegs,undefined);assert.equal(failed.completedLegs[0],leg);
  assert.equal(failed.points,undefined);assert.equal(failed.metrics,undefined);
  queue.update({...plan,caseId:'different-study'});await tick();
  send(worker,{type:'preview',requestId:request.requestId,legIndex:1,preview:prefix(1)});
  assert.equal(queue.result('s').status,'queued');assert.equal(queue.result('s').provisionalLegs,undefined);
  queue.reset();assert.equal(queue.result('s'),null);
});

test('parallel previews map local leg zero to each task and never overwrite finished legs or a newer generation',async t=>{
  const {queue,plan,workers,preview,send}=await harness(t,{parallel:true,enabled:true}),[a,b]=workers;
  const first=a.messages.at(-1),second=b.messages.at(-1);
  preview(b,0,prefix(1));preview(a,0,prefix());
  assert.deepEqual(queue.result('s').provisionalLegs,[prefix(),prefix(1)]);
  preview(b,1,prefix(1));assert.deepEqual(queue.result('s').provisionalLegs,[prefix(),prefix(1)],'one-leg worker reports may only use local index zero');
  const before=queue.result('s').provisionalLegs;
  send(a,{type:'progress',requestId:first.requestId,progress:{expandedNodes:2000}});
  assert.equal(queue.result('s').provisionalLegs,before);
  const leg={status:'ok',points:anchors.slice(0,2)};
  send(a,{type:'result',requestId:first.requestId,...leg});
  assert.equal(queue.result('s').provisionalLegs[0],undefined);assert.deepEqual(queue.result('s').provisionalLegs[1],prefix(1));
  send(a,{type:'preview',requestId:first.requestId,legIndex:0,preview:prefix()});
  assert.equal(queue.result('s').provisionalLegs[0],undefined);
  send(b,{type:'result',requestId:second.requestId,status:'no-route',message:'No connection'});
  const result=queue.result('s');assert.equal(result.status,'no-route');assert.equal(result.provisionalLegs,undefined);
  assert.deepEqual(result.completedLegs[0].points,leg.points);assert.equal(result.points,undefined);
  queue.update({...plan,sections:[{...plan.sections[0],end:anchors[3]}]});await tick();
  send(b,{type:'preview',requestId:second.requestId,legIndex:0,preview:prefix(1)});
  assert.equal(queue.result('s').status,'queued');assert.equal(queue.result('s').provisionalLegs,undefined);
});

test('one parallel section failing clears only its search preview while the other continues',async t=>{
  const sections=[{id:'a',start:anchors[0],end:anchors[1]},{id:'b',start:anchors[1],end:anchors[2]}];
  const {queue,workers,preview,send}=await harness(t,{parallel:true,enabled:true,sections}),[a,b]=workers;
  preview(a,0,prefix());preview(b,0,prefix(1));
  send(a,{type:'result',requestId:a.messages.at(-1).requestId,status:'no-route'});
  assert.equal(queue.result('a').provisionalLegs,undefined);
  assert.deepEqual(queue.result('b').provisionalLegs[0],prefix(1));assert.equal(queue.result('b').status,'running');
  b.onerror({message:'Worker failed'});assert.equal(queue.result('b').provisionalLegs,undefined);
});

test('worker supplies no snapshot callback by default and tags opted-in snapshots with request and leg identity',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../tools/route-review/routing-worker.mjs'),'utf8').replace(/^import .*;\n/,'');
  const sent=[],callbacks=[];
  const self={postMessage:data=>sent.push(data)},createTerrainRouter=()=>({assumptions:{},route(request,onProgress,onLeg,onSearchProgress){
    callbacks.push(onSearchProgress);onSearchProgress?.(1,prefix(1));return {status:'no-route'};
  }});
  vm.runInNewContext(source,{self,createTerrainRouter});self.onmessage({data:{type:'init'}});
  self.onmessage({data:{type:'route',requestId:'off'}});assert.equal(callbacks[0],undefined);
  self.onmessage({data:{type:'route',requestId:'on',streamSearch:true}});
  const message=sent.find(value=>value.type==='preview');assert.equal(message.requestId,'on');assert.equal(message.legIndex,1);
  assert.deepEqual(message.preview,prefix(1));assert.equal(sent.filter(value=>value.type==='preview').length,1);
});

test('the actual worker streams bounded search prefixes without changing the finished route',async t=>{
  const R=6378137,width=129,height=129,pixel=4/(6371008.8/R*Math.cos(-28*Math.PI/180));
  const x0=R*152*Math.PI/180,y0=R*Math.asinh(Math.tan(-28*Math.PI/180));
  const grid={width,height,transform:[x0,pixel,0,y0,0,-pixel],crs:'EPSG:3857',encoding:'float32-le',nodata:-9999};
  const buffer=new ArrayBuffer(width*height*4),values=new Float32Array(buffer);values.fill(100);
  for(let y=0;y<116;y++)for(let x=61;x<=66;x++)values[y*width+x]=-9999;
  const coordinate=(x,y)=>[(x0+(x+.5)*pixel)/R*180/Math.PI,Math.atan(Math.sinh((y0-(y+.5)*pixel)/R))*180/Math.PI];
  const url=pathToFileURL(path.join(__dirname,'../tools/route-review/routing-worker.mjs')).href;
  // A deterministic clock exercises throttled snapshots on a small bounded
  // search without making the test depend on host speed or an arbitrary sleep.
  const worker=new Worker(`const {parentPort}=require('node:worker_threads');let time=0;global.performance={now:()=>time+=250};global.self={postMessage:data=>parentPort.postMessage(data)};import(${JSON.stringify(url)}).then(()=>parentPort.on('message',data=>self.onmessage({data})));`,{eval:true,execArgv:[]});
  t.after(()=>worker.terminate());
  const receive=(message,type)=>new Promise((resolve,reject)=>{
    const messages=[],timer=setTimeout(()=>{cleanup();reject(new Error('Worker preview timed out'));},10000);
    function cleanup(){clearTimeout(timer);worker.off('message',onMessage);worker.off('error',onError);}
    function onError(error){cleanup();reject(error);}
    function onMessage(data){messages.push(data);if(data.type===type){cleanup();resolve(messages);}}
    worker.on('message',onMessage);worker.on('error',onError);worker.postMessage(message);
  });
  await receive({type:'init',grid,buffer,settings:{useTrails:false,useHeatmap:false}},'ready');
  const request={type:'route',start:coordinate(8,8),end:coordinate(120,8)};
  const messages=await receive({...request,requestId:'live',streamSearch:true},'result'),result=messages.at(-1);
  const previews=messages.filter(message=>message.type==='preview');
  assert.equal(result.status,'ok');assert.ok(previews.length>0,'a long enough search emits an advancing candidate');
  let previous=0;
  for(const {requestId,legIndex,preview}of previews){
    assert.equal(requestId,'live');assert.equal(legIndex,0);assert.deepEqual(preview.points[0],request.start);
    assert.ok(preview.points.length>=2&&preview.points.length<=32769);assert.ok(preview.expandedNodes-previous>=1024);previous=preview.expandedNodes;
    assert.equal(preview.metrics,undefined);assert.ok(preview.estimatedRemainingMetres>=0);
  }
  const plain=await receive({...request,requestId:'plain'},'result');assert.ok(plain.every(message=>message.type!=='preview'));
  assert.deepEqual(result.points,plain.at(-1).points);assert.deepEqual(result.metrics,plain.at(-1).metrics);
});
