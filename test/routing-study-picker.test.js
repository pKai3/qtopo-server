const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../tools/route-review/review.mjs'),'utf8');

function views(names,values) {
  const functions=names.map(name=>{
    const start=source.search(new RegExp('^(?:async )?function '+name+'\\(','m'));
    assert.ok(start>=0,name);const end=source.indexOf('\n}',start);
    return source.slice(start,end+2);
  });
  return new Function(...Object.keys(values),functions.join('\n')+'\nreturn {'+names.join(',')+'}')( ...Object.values(values));
}

test('the integrated study picker starts blank even with a remembered study, but honors explicit study links',async()=>{
  const {initialRoutingStudy}=await import('../tools/route-review/studies.mjs');
  const a={id:'a'},b={id:'b'},cases=[a,b];
  assert.equal(initialRoutingStudy(cases,{mode:'routing',integrated:true,preferredId:b.id}),null);
  assert.equal(initialRoutingStudy(cases,{mode:'routing',integrated:true,savedCaseId:b.id}),b);
  assert.equal(initialRoutingStudy(cases,{mode:'routing',integrated:true,savedCaseId:'missing'}),null);
  assert.equal(initialRoutingStudy(cases,{mode:'map',integrated:true,savedCaseId:b.id}),null);
  assert.equal(initialRoutingStudy(cases,{mode:'routing',integrated:true,newStudy:true,savedCaseId:b.id}),null);
  assert.equal(initialRoutingStudy(cases,{mode:'routing',preferredId:b.id}),b);
  assert.equal(initialRoutingStudy(cases,{mode:'routing'}),a);
});

test('refreshing the integrated library does not start a study or fit its bounds',async()=>{
  const state={applicationMode:'routing',manifest:{application:{qtopo:true}},c:null};
  const calls=[],cases=[{id:'a'}];
  const {refreshLibrary}=views(['refreshLibrary'],{state,studyEditor:{previewing:false},visibleCases:()=>cases,
    refreshManifest:async()=>calls.push('refresh'),showEmptyStudy:async()=>calls.push('blank'),
    $:()=>({}),selectCase:async id=>calls.push(id)});
  await refreshLibrary();assert.deepEqual(calls,['refresh','blank']);
  await refreshLibrary({preferredId:'a'});assert.deepEqual(calls,['refresh','blank','refresh','a']);
});

test('the loading scrim blocks map focus and releases it on completion, error and switching to Map',()=>{
  const state={applicationMode:'routing',c:{title:'Long traverse'}},controls=new Map();
  const $=id=>{
    if(!controls.has(id))controls.set(id,{hidden:false,classList:{toggle(k,on){this[k]=on;}},setAttribute(k,value){this[k]=value;}});
    return controls.get(id);
  };
  const {renderStudyLoading,syncStudyLoadingMap}=views(['renderStudyLoading','syncStudyLoadingMap'],{state,$});
  renderStudyLoading(state.c.title);
  assert.equal($('study-loading').hidden,false);assert.equal($('study-loading').classList.loading,true);
  assert.equal($('study-loading-title').textContent,'Loading study…');
  assert.equal($('map').inert,true);assert.equal($('map')['aria-busy'],'true');
  assert.equal($('study-loading-spinner').hidden,false);
  state.applicationMode='map';syncStudyLoadingMap();assert.equal($('map').inert,false);
  state.applicationMode='routing';syncStudyLoadingMap();assert.equal($('map').inert,true);
  renderStudyLoading('No terrain data',true);
  assert.equal($('study-loading').hidden,false);assert.equal($('study-loading').classList.loading,false);
  assert.equal($('map').inert,false);assert.equal($('study-loading-spinner').hidden,true);
  assert.equal($('study-loading-retry').hidden,false);
  renderStudyLoading();assert.equal($('study-loading').hidden,true);assert.equal($('map')['aria-busy'],'false');
});

test('actual terrain loading waits for the loading indicator to paint',async()=>{
  const {waitForStudyLoadingPaint}=await import('../tools/route-review/studies.mjs');
  const frames=[];let waiting=true;
  const result=waitForStudyLoadingPaint(callback=>frames.push(callback)).then(()=>{waiting=false;});
  assert.equal(frames.length,1);frames.shift()();assert.equal(frames.length,1);
  await Promise.resolve();assert.equal(waiting,true);
  frames.shift()();await result;assert.equal(waiting,false);
});
