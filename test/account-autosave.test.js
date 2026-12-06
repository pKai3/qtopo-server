const test=require('node:test'),assert=require('node:assert/strict');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('autosave coalesces edits and never overlaps writes for the same study',async()=>{
  const {createAccountAutosave}=await import('../tools/route-review/account-autosave.mjs');
  const calls=[],finish=[];
  const saver=createAccountAutosave({delay:10_000,write:(key,value)=>new Promise(resolve=>{calls.push([key,value]);finish.push(resolve);})});
  saver.schedule('study','1');saver.schedule('study','2');saver.flush();
  saver.schedule('study','3');saver.schedule('study','4');saver.flush();
  assert.deepEqual(calls,[['study',2]]);
  finish.shift()();await tick();
  assert.deepEqual(calls,[['study',2],['study',4]]);
  finish.shift()();await tick();assert.equal(saver.pending(),false);
  saver.schedule('study','4');saver.flush();assert.equal(calls.length,2);
});
test('autosave does not overwrite a newer version after conflict',async()=>{
  const {createAccountAutosave}=await import('../tools/route-review/account-autosave.mjs');
  const status=[];let calls=0;
  const saver=createAccountAutosave({delay:10_000,status:(...args)=>status.push(args),write:async()=>{calls++;throw Object.assign(new Error('Version conflict'),{status:409});}});
  saver.schedule('study','1');saver.flush();await tick();
  saver.schedule('study','2');saver.flush();await tick();
  assert.equal(calls,1);assert.equal(saver.pending(),true);
  assert.deepEqual(status.at(-1),['study','Not synced: Version conflict',true]);
});

test('external profile changes wait for pending writes; a stale response cannot replace local profiles',async()=>{
  const {createAccountAutosave,createAccountProfileRefresh}=await import('../tools/route-review/account-autosave.mjs');
  let revision=2,username='mapper',applied=[],write;
  const reads=[];
  const saver=createAccountAutosave({delay:10_000,write:()=>new Promise(resolve=>{write=resolve;})});
  const refresh=createAccountProfileRefresh({
    current:()=>({username,revision}),busy:()=>saver.pending('profiles'),
    read:user=>new Promise(resolve=>reads.push({user,resolve})),
    apply:data=>{revision=data.revision;applied.push(data.profiles);saver.markSaved('profiles',JSON.stringify(data.profiles));},
  });
  void refresh.refresh();
  assert.equal(reads.length,1);
  saver.schedule('profiles','["local draft"]');
  saver.flush();assert.equal(saver.pending('profiles'),true);
  assert.equal(saver.pending('unrelated-study'),false);
  reads[0].resolve({revision:3,profiles:['older server response']});await tick();
  assert.deepEqual(applied,[]);
  assert.equal(reads.length,1,'busy profiles keep the external refresh queued');
  revision=4;write();await tick();
  void refresh.resume();
  reads[1].resolve({revision:5,profiles:['server after local write']});await tick();
  assert.deepEqual(applied,[['server after local write']]);
  assert.equal(saver.pending('profiles'),false);
  saver.schedule('profiles','["server after local write"]');
  assert.equal(saver.pending('profiles'),false,'refresh marks existing profile state, not another write');
  void refresh.refresh();
  username='another';
  reads[2].resolve({revision:6,profiles:['former account']});await tick();
  assert.deepEqual(applied,[['server after local write']]);
});
