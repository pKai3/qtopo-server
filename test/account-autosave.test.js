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
