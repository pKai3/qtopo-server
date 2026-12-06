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

test('the new-study picker groups prepared demos and this account’s studies without changing selection',async()=>{
  const {draftRoutingStudyGroups}=await import('../tools/route-review/studies.mjs');
  const option=()=>({children:[],replaceChildren(...children){this.children=children;},append(...children){this.children.push(...children);}});
  const controls=new Map(),$=id=>{if(!controls.has(id))controls.set(id,option());return controls.get(id);};
  const cases=[{id:'demo',title:'Jacobsen'},{id:'mine',title:'Original copy title'},{id:'another',title:'Someone else’s study'}];
  const accountStudies=new Map([['mine',{name:'My custom title'}]]);
  const state={c:cases[1],manifest:{studyPicker:{demoCaseIds:['demo','no-longer-present'],ownCaseIds:['mine'],
    releasedStudies:[{id:'released',title:'Saved traverse'}],
    projectGroups:[{name:'Default',caseIds:['mine','another']},{name:'Glaciers',caseIds:['released']}]}}};
  const {renderCaseOptions}=views(['renderCaseOptions'],{state,$,visibleCases:()=>cases,document:{createElement:option},draftRoutingStudyGroups,accountStudies,foreignStudyCaseId:null,studyDisplayName:c=>accountStudies.get(c.id)?.name||c.title,syncStudyRename(){}});
  renderCaseOptions();
  const [placeholder,demos,mine,glaciers]=$('draft-case-select').children;
  assert.equal(placeholder.textContent,'Choose an existing study');
  assert.equal(placeholder.disabled,true);
  assert.equal(demos.label,'Demo routes');
  assert.deepEqual(demos.children.map(o=>[o.value,o.textContent]),[['demo','Jacobsen']]);
  assert.equal(mine.label,'Project: Default');
  assert.equal(glaciers.label,'Project: Glaciers');
  assert.deepEqual(mine.children.map(o=>[o.value,o.textContent]),[['mine','My custom title']]);
  assert.deepEqual(glaciers.children.map(o=>[o.value,o.textContent]),[['released','Saved traverse (prepare terrain)']]);
  assert.deepEqual($('case-select').children.map(o=>o.label),[undefined,'Demo routes','Project: Default']);
  assert.equal($('draft-case-select').value,'');
  assert.equal($('case-select').value,'mine','the open study does not change');
  assert.equal($('draft-study-picker').hidden,false);
  state.manifest.studyPicker={demoCaseIds:['demo']};
  renderCaseOptions();
  assert.deepEqual($('draft-case-select').children.map(o=>o.label),[undefined,'Demo routes']);
});

test('a released study is rebuilt only by an affirmative selection and uses the existing preparation flow',async()=>{
  const ownId='study-released',calls=[],control={}, state={manifest:{studyPicker:{releasedStudies:[{id:ownId,title:'Saved traverse'}]}}};
  let confirmed=false;
  const {switchStudy}=views(['switchStudy'],{state,$:()=>control,accountUser:'alice',accountAutosave:{flush(){}},
    visibleCases:()=>[],accountStudies:new Map(),askStudyAction:async()=>confirmed,
    studyEditor:{async resume(rebuild){calls.push(await rebuild());}},
    accountWrite:async(path,body)=>{calls.push([path,body]);return {study:{id:ownId,state:'queued'}};}});
  await switchStudy('study-unlisted');assert.deepEqual(calls,[]);
  await switchStudy(ownId);assert.deepEqual(calls,[]);assert.equal(control.value,'');
  confirmed=true;await switchStudy(ownId);
  assert.deepEqual(calls,[['study-storage/rebuild',{caseId:ownId}],{id:ownId,state:'queued'}]);
});

test('released terrain never records a permanent deletion and a rebuilt revision can reappear',()=>{
  const state={manifest:{}},forgotten=[],deletedStudyIds=new Set();
  const {applyStudyDeletions}=views(['applyStudyDeletions'],{state,deletedStudyIds,demoCopies:new Map(),forgetStudy:id=>forgotten.push(id)});
  state.manifest=applyStudyDeletions({cases:[],unavailableCaseIds:['released']});
  assert.deepEqual(forgotten,['released']);assert.equal(deletedStudyIds.has('released'),false);
  assert.deepEqual(applyStudyDeletions({cases:[{id:'released'}]}).cases,[{id:'released'}]);
  applyStudyDeletions({cases:[],deletedCaseIds:['deleted']});
  assert.deepEqual(applyStudyDeletions({cases:[{id:'deleted'}]}).cases,[]);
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
  assert.equal($('route-recenter-control').hidden,true,'do not show a fit control for a failed study');
  state.ready=true;
  renderStudyLoading();assert.equal($('study-loading').hidden,true);assert.equal($('map')['aria-busy'],'false');
  assert.equal($('route-recenter-control').hidden,false,'the map keeps a fit control after the scrim disappears');
  state.applicationMode='map';syncStudyLoadingMap();
  assert.equal($('route-recenter-control').hidden,true);
});

test('actual terrain loading waits for the loading indicator to paint',async()=>{
  const {waitForStudyLoadingPaint}=await import('../tools/route-review/studies.mjs');
  const frames=[];let waiting=true;
  const result=waitForStudyLoadingPaint(callback=>frames.push(callback)).then(()=>{waiting=false;});
  assert.equal(frames.length,1);frames.shift()();assert.equal(frames.length,1);
  await Promise.resolve();assert.equal(waiting,true);
  frames.shift()();await result;assert.equal(waiting,false);
});

test('rename is available for an owned or temporary saved study, never a demo or another owner’s study',()=>{
  const c={id:'mine'},state={c,ready:true,applicationMode:'routing'},
    accountStudies=new Map([[c.id,{name:'New name'}]]),guestStudyState=new Map([['temp',{name:'Temporary name'}]]);
  const setup=(accountUser,foreignStudyCaseId=null)=>views(['canRenameStudy','studyDisplayName'],{
    state,accountUser,foreignStudyCaseId,accountStudies,guestStudyState,studyEditor:{previewing:false},savedPlaces:{canSaveGuest:()=>true}});
  const owned=setup('alice');
  assert.equal(owned.canRenameStudy(),true);
  assert.equal(owned.studyDisplayName(c),'New name');
  assert.equal(setup('alice','mine').canRenameStudy(),false);
  state.c={id:'demo',publicDemo:true};assert.equal(owned.canRenameStudy(),false);
  state.c={id:'temp',publicDemo:true};assert.equal(setup(null).canRenameStudy(),true);
  assert.equal(setup(null).studyDisplayName(state.c),'Temporary name');
  state.preparingStudy={id:'new'};assert.equal(setup(null).canRenameStudy(),false);
});

test('recenter terrain fits the current visible boundary without dismissing drawers or changing the route',()=>{
  const terrain=[1,2,5,6],state={applicationMode:'routing',ready:true,
    c:{id:'study',requestedBounds:terrain,bounds:[0,0,7,8]},selected:'imported'};
  const fitted=[],studyEditor={previewing:false},surface={};
  let padding={left:405,right:20,top:60,bottom:180};
  const {recenterTerrain}=views(['fitBounds','fit','recenterTerrain'],{state,studyEditor,
    $:()=>surface, displayedStudyBounds:c=>c.requestedBounds,
    routingFitPadding:element=>{assert.equal(element,surface);return padding;},
    map:{fitBounds:(bounds,options)=>fitted.push({bounds,padding:options.padding})}});
  recenterTerrain();
  assert.deepEqual(fitted[0],{bounds:[[1,2],[5,6]],padding});
  assert.equal(state.selected,'imported');
  padding={left:20,right:20,top:60,bottom:20};
  recenterTerrain();
  assert.deepEqual(fitted[1],{bounds:[[1,2],[5,6]],padding});
  studyEditor.previewing=true;recenterTerrain();
  assert.equal(fitted.length,2,'do not fit saved bounds over an active terrain edit');
});
