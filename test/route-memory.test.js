const {test}=require('node:test');
const assert=require('node:assert/strict');
const MiB=1024*1024;
const attemptsModule=import('../tools/route-review/attempts.mjs');
const scoreModule=import('../tools/route-review/recorded-score.mjs');
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));
const mockWorker=()=>({messages:[],postMessage(message){this.messages.push(message);},terminate(){this.terminated=true;}});
function fixture() {
  const grid={width:16,height:16,transform:[17000000,1,0,-3200000,0,-1]},buffer=new SharedArrayBuffer(16*16*4);
  return {caseId:'case',grid,buffer,settings:{useTrails:false,useHeatmap:false},sections:[{id:'s',start:[152,-28],end:[152.01,-28.01]}]};
}
function reservation(id=1,bytes=64*MiB) {
  let release;const value={id,bytes,active:true,until:new Promise(resolve=>{release=resolve;})};
  return {value,release(){value.active=false;release();}};
}

test('large shared studies reserve concurrent recorded scoring before admitting route workers',async()=>{
  const {routeWorkerPlan}=await attemptsModule,{recordedScoreMemoryBytes}=await scoreModule;
  for(const [cells,heatMiB]of [[25000000,128],[100000000,64]]) {
    const options={grid:{width:5000,height:cells/5000,transform:[17000000,1,0,-3200000,0,-1]},bufferBytes:cells*4,
      sharedBuffer:true,sharedMemory:true,taskCount:6,maxWorkers:4,memoryBudgetBytes:2048*MiB,heatmapBytes:heatMiB*MiB,settings:{useHeatmap:true}};
    const original=routeWorkerPlan(options);
    const reservedBytes=recordedScoreMemoryBytes({...options,recordedPoints:67937});
    assert.equal(original.workers,1);
    assert.equal(original.maxHeatStates,4194304,'large studies retain the full bounded history allowance');
    assert.ok(original.estimatedBytes<=options.memoryBudgetBytes);
    assert.ok(original.estimatedBytes+reservedBytes>options.memoryBudgetBytes,'concurrent scoring and a full history search cannot fit');
    const bounded=routeWorkerPlan({...options,reservedBytes});
    assert.equal(bounded.workers,0);assert.equal(bounded.waitingForMemory,true);assert.equal(bounded.reservedBytes,reservedBytes);
    assert.equal(bounded.maxHeatStates,original.maxHeatStates,'early scoring finishes before shrinking the route allowance');
    assert.ok(bounded.estimatedBytes<=options.memoryBudgetBytes);
  }
});

test('scoring reserve includes its private DEM copy and enabled heat caches; no recording keeps full capacity',async()=>{
  const {recordedScoreMemoryBytes}=await scoreModule,{routeWorkerPlan}=await attemptsModule;
  const input={bufferBytes:100*MiB,recordedPoints:500000,heatmapBytes:32*MiB,settings:{useHeatmap:true}};
  const shared=recordedScoreMemoryBytes({...input,sharedBuffer:true});
  assert.equal(recordedScoreMemoryBytes(input)-shared,100*MiB);
  assert.equal(shared-recordedScoreMemoryBytes({...input,sharedBuffer:true,settings:{useHeatmap:true,weights:{leaveHeatmap:0}}}),32*MiB);
  assert.equal(shared-recordedScoreMemoryBytes({...input,sharedBuffer:true,settings:{useHeatmap:false}}),128*MiB);
  assert.equal(recordedScoreMemoryBytes({...input,recordedPoints:0}),0);
  const f=fixture(),plan=routeWorkerPlan({...f,bufferBytes:f.buffer.byteLength,sharedBuffer:true,sharedMemory:true,taskCount:4,maxWorkers:4,memoryBudgetBytes:1024*MiB});
  assert.equal(plan.workers,4);assert.equal(plan.reservedBytes,0);
});

test('routing waits for the early scorer when both cannot fit, including browsers without shared memory',async t=>{
  const {createAttemptQueue}=await attemptsModule;
  for(const sharedMemory of [true,false]) {
    const workers=[],held=reservation(),f=fixture();
    const queue=createAttemptQueue({delay:0,sharedMemory,maxWorkers:4,memoryBudgetBytes:40*MiB,onUpdate(){},makeWorker(){const w=mockWorker();workers.push(w);return w;}});
    t.after(()=>queue.reset());queue.update({...f,memoryReservation:held.value});await tick();
    assert.equal(workers.length,0);assert.equal(queue.result('s').status,'queued');assert.match(queue.result('s').message,/Scoring the recording/);
    held.release();await tick();assert.equal(workers.length,1);assert.equal(workers[0].messages[0].type,'init');
    queue.reset();
  }
});

test('cancelled scoring waits cannot revive an obsolete route and new scorer generations reapply admission',async t=>{
  const {createAttemptQueue}=await attemptsModule,workers=[],first=reservation(),second=reservation(2),f=fixture();
  const queue=createAttemptQueue({delay:0,sharedMemory:true,memoryBudgetBytes:40*MiB,onUpdate(){},makeWorker(){const w=mockWorker();workers.push(w);return w;}});
  t.after(()=>queue.reset());queue.update({...f,memoryReservation:first.value});await tick();
  queue.update({...f,memoryReservation:second.value});await tick();first.release();await tick();
  assert.equal(workers.length,0,'the earlier scoring completion cannot bypass the current memory reservation');
  second.release();await tick();assert.equal(workers.length,1);
  const third=reservation(3);queue.update({...f,memoryReservation:third.value});await tick();
  assert.equal(workers[0].terminated,true,'new scoring does not overlap a pool admitted after old scoring finished');
  assert.equal(workers.length,1);queue.reset();third.release();await tick();assert.equal(workers.length,1);
});

test('scoring reservation settles on completion, errors and cancellation; cached totals need no reservation',async t=>{
  const {createRecordedScoreQueue}=await scoreModule,workers=[],f=fixture();
  const value={...f,recording:{points:[f.sections[0].start,f.sections[0].end],gaps:[]},sections:[{id:'s',start:0,end:1,waypoints:[]}]};
  const queue=createRecordedScoreQueue({delay:0,makeWorker(){const w=mockWorker();workers.push(w);return w;}});t.after(()=>queue.reset());
  queue.update(value);const first=queue.memoryReservation();assert.ok(first.active&&first.bytes>=64*MiB);await tick();
  const w=workers[0];w.onmessage({data:{type:'ready'}});
  w.onmessage({data:{type:'result',requestId:w.messages.at(-1).requestId,status:'ok',metrics:{cost:1}}});
  await first.until;assert.equal(first.active,false);assert.equal(w.terminated,true);
  queue.reset();queue.update(value);assert.equal(queue.memoryReservation(),null,'completed totals do not construct another scoring worker');
  queue.update(value,true);const failed=queue.memoryReservation();await tick();workers[1].onerror({message:'fixture failure'});
  await failed.until;assert.equal(failed.active,false);assert.equal(workers[1].terminated,true);
  queue.update(value,true);const cancelled=queue.memoryReservation();queue.reset();await cancelled.until;assert.equal(cancelled.active,false);
});

test('resource admission changes reuse completed route results instead of changing route cache identity',async t=>{
  const {createAttemptQueue}=await attemptsModule,workers=[],f=fixture();
  const queue=createAttemptQueue({delay:0,sharedMemory:true,onUpdate(){},makeWorker(){const w=mockWorker();workers.push(w);return w;}});t.after(()=>queue.reset());
  queue.update(f);await tick();const w=workers[0];w.onmessage({data:{type:'ready'}});const request=w.messages.at(-1);
  w.onmessage({data:{type:'result',requestId:request.requestId,status:'ok',points:[request.start,request.end],metrics:{cost:1}}});
  const completed=queue.result('s'),held=reservation();queue.update({...f,memoryReservation:held.value});await tick();
  assert.equal(queue.result('s'),completed);assert.equal(workers.length,1);held.release();
});

test('fallback mode reserves extra memory and is sent in sequential and parallel route requests',async t=>{
  const {createAttemptQueue,routeWorkerPlan}=await attemptsModule;
  const f=fixture(),options={...f,bufferBytes:f.buffer.byteLength,sharedBuffer:true,sharedMemory:true,taskCount:4,maxWorkers:4};
  assert.ok(routeWorkerPlan({...options,allowConstraintFallback:true}).perWorkerBytes>routeWorkerPlan(options).perWorkerBytes);
  for(const sharedMemory of [false,true]){
    const workers=[];
    const queue=createAttemptQueue({delay:0,sharedMemory,maxWorkers:2,onUpdate(){},makeWorker(){const w=mockWorker();workers.push(w);return w;}});
    t.after(()=>queue.reset());
    queue.update({...f,allowConstraintFallback:true,sections:[{...f.sections[0],waypoints:[[152.005,-28.005]]}]});
    await tick();
    assert.ok(workers.length);
    for(const worker of workers)worker.onmessage({data:{type:'ready',assumptions:{}}});
    const messages=workers.flatMap(worker=>worker.messages).filter(message=>message.type==='route');
    assert.ok(messages.length);assert.ok(messages.every(message=>message.allowConstraintFallback===true));
    queue.reset();
  }
});
