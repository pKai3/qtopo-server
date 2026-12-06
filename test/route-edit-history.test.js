const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../tools/route-review/review.mjs'),'utf8');
const slice=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));

test('undo and redo restore anchor and waypoint geometry per study, keep notes, and invalidate future edits',async()=>{
  const {restoreGeometryKeepingNotes}=await import('../tools/route-review/core.mjs');
  const entry={recordedNotes:'',routes:[],segments:[{id:'s',name:'Route',notes:'',endpoints:{start:[0,0],end:[1,1]},waypoints:[{id:'w',name:'Stop',point:[.5,.5]}]}]};
  const state={ready:true,c:{id:'one'},selected:'section:s',histories:new Map(),review:{cases:{one:structuredClone(entry),two:structuredClone(entry)}}};
  let changes=0;
  const deps={state,isGuestRouting:()=>false,drag:null,currentEntry:()=>state.review.cases[state.c.id],alternative:()=>null,restoreGeometryKeepingNotes,changed:()=>changes++};
  const {checkpoint,restoreRouteEdit}=new Function(...Object.keys(deps),slice('function checkpoint()','function syncSummits()')+slice('function restoreRouteEdit(',"$('undo').onclick")+'return {checkpoint,restoreRouteEdit};')(...Object.values(deps));
  checkpoint();state.review.cases.one.segments[0].endpoints.end=[2,2];
  checkpoint();state.review.cases.one.segments[0].waypoints[0].point=[.7,.7];
  state.review.cases.one.segments[0].notes='Keep this explanation';
  assert.equal(restoreRouteEdit(),true);
  assert.deepEqual(state.review.cases.one.segments[0].waypoints[0].point,[.5,.5]);
  assert.equal(restoreRouteEdit(),true);assert.deepEqual(state.review.cases.one.segments[0].endpoints.end,[1,1]);
  assert.equal(restoreRouteEdit(),false);
  assert.equal(restoreRouteEdit(true),true);assert.deepEqual(state.review.cases.one.segments[0].endpoints.end,[2,2]);
  assert.equal(restoreRouteEdit(true),true);assert.deepEqual(state.review.cases.one.segments[0].waypoints[0].point,[.7,.7]);
  assert.equal(state.review.cases.one.segments[0].notes,'Keep this explanation');
  restoreRouteEdit();checkpoint();state.review.cases.one.segments[0].endpoints.start=[.1,.1];
  assert.equal(restoreRouteEdit(true),false,'a new edit discards the redo branch');
  state.c.id='two';assert.equal(restoreRouteEdit(),false,'histories cannot leak across studies');
  state.c.id='one';assert.equal(restoreRouteEdit(),true);assert.equal(changes,6);
});
