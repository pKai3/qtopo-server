const {test}=require('node:test');
const assert=require('node:assert/strict');
const load=import('../tools/route-review/multi-attempts.mjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const section=(id,start,grade)=>({id,start:[start,-28],end:[start+.001,-28],waypoints:[],straightLegs:[false],settings:{maxSlopeDegrees:grade,useTrails:false}});
const base=()=>({caseId:'demo',dataKey:'terrain-1',grid:{width:8,height:8,transform:[0,10,0,80,0,-10]},buffer:new ArrayBuffer(256),settings:{maxSlopeDegrees:45,useTrails:false}});
function fake(){
  const history=[],resets=[];
  function createQueue({onUpdate}){
    let current;
    return {
      update(value,retry){
        current={value,retry,results:new Map(value.sections.map(s=>[s.id,{status:'queued'}]))};
        history.push(current);
        onUpdate();
      },
      reset(){resets.push(current);current=null;onUpdate();},
      result(id){return current?.results.get(id);},
      setSearchPreview(enabled){history.preview=enabled;},
      publish(batch,id,result){batch.results.set(id,result);onUpdate();},
    };
  }
  let live;
  return {history,resets,createQueue(options){live=createQueue(options);return live;},publish(...args){live.publish(...args);}};
}
const ids=batch=>batch.value.sections.map(s=>s.id);
const ok=tag=>({status:'ok',tag});

test('profiles share one bounded queue, group by settings, and prioritize the selected route',async()=>{
  const {createMultiAttemptQueue}=await load;
  const mock=fake(),queue=createMultiAttemptQueue({createQueue:mock.createQueue});
  const plan={...base(),sections:[section('a',151,45),section('b',152,20),section('c',153,45)],prioritySectionId:'b',
    inputsForSettings:settings=>({dataKey:`local-coverage-${settings.maxSlopeDegrees}`})};
  queue.update(plan);
  await tick();
  assert.equal(mock.history.length,1);
  const b=mock.history[0];
  assert.deepEqual(ids(b),['b']);
  assert.equal(b.value.dataKey,'local-coverage-20');
  assert.equal(b.value.settings.maxSlopeDegrees,20);
  assert.equal('settings' in b.value.sections[0],false);
  assert.equal(queue.result('a').status,'queued');
  mock.publish(b,'b',{status:'running',progress:{expandedNodes:17}});
  await tick();
  assert.equal(mock.history.length,1,'progress never admits another profile');
  assert.equal(queue.result('b').progress.expandedNodes,17);
  mock.publish(b,'b',ok('first b'));
  await tick();
  const ac=mock.history[1];
  assert.deepEqual(ids(ac),['a','c']);
  assert.deepEqual(queue.result('b'),ok('first b'));
  mock.publish(ac,'a',ok('first a'));
  queue.update({...plan,sections:[plan.sections[0],section('b',150,20),plan.sections[2]]});
  assert.equal(queue.result('b').status,'queued');
  assert.deepEqual(queue.result('a'),ok('first a'));
  await tick();
  assert.equal(mock.history.length,2,'editing a different profile does not interrupt a pending batch');
  mock.publish(ac,'c',ok('first c'));
  await tick();
  assert.deepEqual(ids(mock.history[2]),['b'],'only changed geometry is rescheduled');
  mock.publish(mock.history[2],'b',ok('second b'));
  await tick();
  assert.deepEqual(queue.result('b'),ok('second b'));
});

test('an edit cancels its active batch, old callbacks cannot publish, and targeted retry preserves other results',async()=>{
  const {createMultiAttemptQueue}=await load;
  const mock=fake(),queue=createMultiAttemptQueue({createQueue:mock.createQueue});
  const inputs=base(),a=section('a',151,45),b=section('b',152,45);
  queue.update({...inputs,sections:[a,b]});
  await tick();
  const first=mock.history[0];
  mock.publish(first,'a',ok('a v1'));
  queue.update({...inputs,sections:[a,section('b',153,45)]});
  mock.publish(first,'b',ok('obsolete b'));
  await tick();
  assert.equal(mock.resets.length,1);
  const second=mock.history[1];
  assert.deepEqual(ids(second),['b']);
  assert.deepEqual(queue.result('a'),ok('a v1'));
  assert.equal(queue.result('b').status,'queued');
  mock.publish(second,'b',{status:'outside-coverage'});
  await tick();
  assert.equal(queue.result('b').status,'outside-coverage');
  queue.update({...inputs,sections:[a,section('b',153,45)]},'b');
  await tick();
  assert.deepEqual(ids(mock.history[2]),['b']);
  assert.equal(mock.history[2].retry,true);
  assert.deepEqual(queue.result('a'),ok('a v1'));
  queue.reset();
  assert.equal(queue.result('a'),null);
  assert.equal(queue.result('b'),null);
});

test('deferred map inputs, settings order, and updated memory reservations have distinct meanings',async()=>{
  const {createMultiAttemptQueue}=await load;
  const mock=fake(),queue=createMultiAttemptQueue({createQueue:mock.createQueue});
  const inputs=base(),a=section('a',151,45),b=section('b',152,45);
  let dataReady=false;
  const plan=()=>({...inputs,memoryReservation:{id:'memory-1'},sections:[a,{...b,settings:{useTrails:false,maxSlopeDegrees:45}}],inputsForSettings:()=>dataReady?{}:null});
  queue.update(plan());
  await tick();
  assert.equal(mock.history.length,0);
  assert.match(queue.result('b').message,/Waiting/);
  dataReady=true;
  queue.update(plan());
  await tick();
  assert.deepEqual(ids(mock.history[0]),['a','b']);
  mock.publish(mock.history[0],'a',ok('a'));
  queue.update({...plan(),memoryReservation:{id:'memory-2'}});
  await tick();
  assert.deepEqual(queue.result('a'),ok('a'));
  assert.equal(mock.resets.length,1,'the active pool was readmitted, not retained under old memory accounting');
  assert.deepEqual(ids(mock.history[1]),['b']);
  assert.equal(mock.history[1].value.memoryReservation.id,'memory-2');
});

test('real queue adapter does not start a second set of workers before the preceding profile terminates',async()=>{
  const {createMultiAttemptQueue}=await load;
  const live=new Set(),initialised=[],routed=[];
  const makeWorker=()=>{
    const worker={
      postMessage(msg){
        if(msg.type==='init'){
          initialised.push(msg.settings.maxSlopeDegrees);
          queueMicrotask(()=>worker.onmessage({data:{type:'ready'}}));
        } else {
          routed.push(msg);
          queueMicrotask(()=>worker.onmessage({data:{type:'result',status:'no-route',requestId:msg.requestId}}));
        }
      },
      terminate(){live.delete(worker);},
    };
    live.add(worker);
    assert.equal(live.size,1,'non-shared deployment allows one underlying worker only');
    return worker;
  };
  let queue;
  const settled=new Promise(resolve=>{
    queue=createMultiAttemptQueue({makeWorker,maxWorkers:1,sharedMemory:false,delay:0,onUpdate(){
      if(queue.result('a')?.status==='no-route'&&queue.result('b')?.status==='no-route')resolve();
    }});
  });
  queue.update({...base(),sections:[section('a',151,45),section('b',152,20)],prioritySectionId:'b'});
  await settled;
  assert.deepEqual(initialised,[20,45]);
  assert.equal(routed.length,2);
  assert.equal(live.size,0);
});
