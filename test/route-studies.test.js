const {test}=require('node:test');
const assert=require('node:assert/strict');
const core=import('../tools/route-review/core.mjs');
const c={id:'base',kind:'endpoints',bounds:[151,-29,153,-27],endpoints:{start:[152,-28],end:[152.1,-28.1]},source:{nativeSpacingMetres:1}};
const custom={...c,id:'study-123',userStudy:true};
const pack={datasetId:'same',cases:[c]},expanded={...pack,cases:[c,custom]};

test('adding a user study preserves the current browser review without changing the base identity',async()=>{
  const {emptyReview,validateReview}=await core;
  const review=emptyReview(pack);review.cases.base.recordedNotes='Keep my work';
  review.cases.base.segments[0].waypoints=[{id:'water',name:'Water side',point:[152,-28],positionMode:'free'}];
  const migrated=validateReview(review,expanded);
  assert.deepEqual(migrated.cases.base,review.cases.base);
  assert.deepEqual(migrated.cases[custom.id],emptyReview(expanded).cases[custom.id]);
  const missing=structuredClone(migrated);delete missing.cases.base;
  assert.throws(()=>validateReview(missing,expanded),/case notes/,'ordinary missing cases remain an error');
});

test('custom endpoint edits survive export/import and geometry undo without changing the manifest',async()=>{
  const {emptyReview,validateReview,sectionEndpoints,restoreGeometryKeepingNotes,mergeReviews}=await core;
  const original=emptyReview(expanded),review=structuredClone(original),s=review.cases[custom.id].segments[0];
  s.endpoints={start:[152.2,-28.2],end:[154,-28.3]};s.notes='A different spur outside the original terrain';
  assert.deepEqual(validateReview(review,expanded),review);
  assert.deepEqual(sectionEndpoints(custom,s,null),s.endpoints);
  assert.deepEqual(custom.endpoints,c.endpoints);
  const restored=restoreGeometryKeepingNotes(original.cases[custom.id],review.cases[custom.id]);
  assert.equal(restored.segments[0].endpoints,undefined);
  assert.equal(restored.segments[0].notes,'A different spur outside the original terrain');
  const both=mergeReviews(original,review,expanded,()=> 'other');
  assert.equal(both.cases[custom.id].segments.length,2,'distinct endpoint routes do not disappear on import');
  for(const endpoints of [{start:[181,-28],end:[152,-28]},{start:[152,86],end:[152,-28]},{start:[152,-28],end:[152,-28]},{start:[NaN,-28],end:[152,-28]}]) {
    s.endpoints=endpoints;assert.throws(()=>validateReview(review,expanded),/study endpoints/);
  }
  const legacy=emptyReview(pack);legacy.cases.base.segments[0].endpoints={start:[152.2,-28.2],end:[152.3,-28.3]};
  assert.deepEqual(validateReview(legacy,pack).cases.base.segments[0].endpoints,legacy.cases.base.segments[0].endpoints);
});

test('permanent deletion records prune saved and imported studies without relaxing unknown-case validation',async()=>{
  const {emptyReview,validateReview,mergeReviews}=await core;
  const original=emptyReview(expanded);original.cases.base.recordedNotes='Keep this';original.cases[custom.id].recordedNotes='Deleted notes';
  const manifest={...pack,deletedCaseIds:[custom.id]},validated=validateReview(original,manifest);
  assert.deepEqual(Object.keys(validated.cases),['base']);assert.equal(validated.cases.base.recordedNotes,'Keep this');
  assert.equal(original.cases[custom.id].recordedNotes,'Deleted notes','validation does not rewrite an imported file');
  assert.deepEqual(mergeReviews(validated,original,manifest).cases,validated.cases);
  assert.throws(()=>validateReview(original,pack),/Unknown case/,'only proven deleted IDs may be omitted');
  const unknown=structuredClone(original);unknown.cases.other=unknown.cases[custom.id];
  assert.throws(()=>validateReview(unknown,manifest),/Unknown case/);
});

test('new study coordinates use labelled latitude, longitude order and reject invalid input',async()=>{
  const {parseStudyCoordinate}=await import('../tools/route-review/studies.mjs');
  assert.deepEqual(parseStudyCoordinate('-28.28, 152.69'),[152.69,-28.28]);
  assert.deepEqual(parseStudyCoordinate('52.220794 -126.33085'),[-126.33085,52.220794]);
  for(const text of ['', '152.69,-28.28','90,0','0,181','1,2,3','hello'])assert.throws(()=>parseStudyCoordinate(text),/latitude/);
});

test('typed and pasted study coordinates update the draft before change, preserve incomplete text and submit exact endpoints',async()=>{
  const {createStudyEditor}=await import('../tools/route-review/studies.mjs');
  const originals={document:global.document,fetch:global.fetch,setTimeout:global.setTimeout,clearTimeout:global.clearTimeout};
  const elements=new Map(),drafts=[],requests=[];
  const element=()=>({dataset:{},children:[],value:'',files:[],append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;},setAttribute(){},focus(){},reset(){}});
  const $=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
  global.document={getElementById:$,createElement:element};global.setTimeout=()=>1;global.clearTimeout=()=>{};
  global.fetch=async(url,options)=>{if(options?.body)requests.push(JSON.parse(options.body));return {ok:true,json:async()=>options?.body?{id:'created',state:'queued'}:{enabled:true,supportedFetchProviders:['canada-mrdem-30','mapterhorn'],jobs:[]}};};
  try {
    const editor=createStudyEditor({onReady(){},onDraftChange:(points,options)=>drafts.push({points:structuredClone(points),...options})});
    await editor.start();await editor.open();
    assert.equal($('study-dem-source').value,'','new studies ask for an elevation dataset');
    assert.equal($('study-dem-source').disabled,true);
    $('study-start').value='51.17, -115.58';$('study-start').oninput();
    assert.equal($('study-points').children.length,1);assert.equal($('create-study').disabled,true);
    $('study-end').value='51.18, -115.57';$('study-end').oninput();
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    const points=[[-115.58,51.17],[-115.57,51.18]];
    assert.deepEqual(drafts.at(-1).points,points);assert.equal(drafts.at(-1).fit,false,'typing does not repeatedly pan the map');
    assert.equal($('study-points').children.length,2);assert.equal($('create-study').disabled,false);assert.equal($('study-fit-bounds').disabled,false);
    assert.match($('study-footprint').textContent,/30 m spacing/);assert.doesNotMatch($('study-footprint').textContent,/at 1 m/);
    assert.equal($('study-start').value,'51.17, -115.58','input preserves the text/caret instead of formatting each key');
    $('study-end').onblur();assert.equal(drafts.at(-1).fit,true,'committing coordinates shows their map area');
    $('study-start').value='51.17,';$('study-start').oninput();
    assert.equal($('create-study').disabled,true);assert.equal($('study-start').value,'51.17,');
    await $('study-form').onsubmit({preventDefault(){}});assert.deepEqual(requests,[],'invalid text cannot submit an earlier valid point');
    $('study-end').onchange();assert.equal($('study-start').value,'51.17,','committing one field cannot erase unfinished text in the other');
    $('study-start').value='51.17, -115.58';$('study-start').oninput();
    $('study-title').value='Banff coordinates';await $('study-form').onsubmit({preventDefault(){}});
    assert.deepEqual(requests,[{title:'Banff coordinates',marginMetres:500,endpoints:{start:points[0],end:points[1]}}]);
  }finally{for(const [key,value]of Object.entries(originals)){if(value===undefined)delete global[key];else global[key]=value;}}
});

test('completed studies stay out of preparation while active or failed display work keeps its actions without disrupting a draft',async()=>{
  const {createStudyEditor}=await import('../tools/route-review/studies.mjs');
  const originals={document:global.document,fetch:global.fetch,setTimeout:global.setTimeout,clearTimeout:global.clearTimeout};
  const elements=new Map();let closed=0;
  function element(){return {dataset:{},children:[],value:'',append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;},setAttribute(){},focus(){},reset(){},files:[]};}
  global.document={getElementById:id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);},createElement:element};
  global.setTimeout=()=>1;global.clearTimeout=()=>{};
  const coverage={id:'coverage',mode:'coverage',caseId:'old-case',title:'Old case',state:'ready',assetRevision:'revision'},study={id:'new',caseId:'new-case',title:'New study',state:'ready'};
  let jobs=[coverage,study];
  global.fetch=async()=>({ok:true,json:async()=>({enabled:true,jobs})});
  const selected=[],observed=[],refreshed=[];
  try {
    const editor=createStudyEditor({onReady:async id=>selected.push(id),onCoverageJobs:async jobs=>observed.push(jobs),onCoverageReady:async job=>refreshed.push(job),onDraftEnd:async()=>closed++});
    await editor.start();
    assert.deepEqual(elements.get('study-job-list').children,[]);assert.equal(elements.get('study-jobs').hidden,true,'the selector already lists complete studies');
    await elements.get('new-study').onclick();assert.equal(editor.active,true);
    assert.equal(observed.length,1);assert.deepEqual(selected,[]);assert.equal(closed,0);
    const workingCoverage={...coverage,state:'running',routingReady:true},displayFailed={...study,display:{contours:{state:'error'}}};
    jobs=[workingCoverage,displayFailed];await editor.start();
    assert.equal(elements.get('study-jobs').hidden,false);
    const items=elements.get('study-job-list').children;
    await items.find(item=>item.dataset.jobId==='coverage').children.at(-1).onclick();
    assert.deepEqual(refreshed,[workingCoverage]);assert.deepEqual(selected,[]);assert.equal(closed,0,'coverage completion cannot dismiss an unrelated New Study form');
    assert.ok(items.find(item=>item.dataset.jobId==='new').children.some(child=>child.textContent==='Retry display layers'));
    await items.find(item=>item.dataset.jobId==='new').children.find(child=>child.textContent==='Open study ↗').onclick();
    assert.deepEqual(selected,['new-case']);assert.equal(closed,1,'new study Open retains its intended behavior');
    jobs=[coverage,study];await editor.start();
    assert.equal(elements.get('study-jobs').hidden,true);assert.deepEqual(elements.get('study-job-list').children,[]);
  }finally{for(const [key,value]of Object.entries(originals)){if(value===undefined)delete global[key];else global[key]=value;}}
});

test('preparation retains failed studies and retries until all terrain and display work is complete',async()=>{
  const {studyNeedsAttention}=await import('../tools/route-review/studies.mjs');
  for(const state of ['queued','running','error'])assert.equal(studyNeedsAttention({state}),true);
  assert.equal(studyNeedsAttention({state:'ready'}),false);
  assert.equal(studyNeedsAttention({state:'ready',display:{contours:{state:'ready'},hillshade:{state:'ready'}}}),false);
  for(const state of ['queued','running','error'])assert.equal(studyNeedsAttention({state:'ready',routingReady:true,display:{contours:{state}}}),true);
});

test('newest terrain expansion replaces older failures even after it finishes',async()=>{
  const {studyPreparationRows}=await import('../tools/route-review/studies.mjs');
  const job=(id,state,createdAt,caseId='study-a',refreshSources=false)=>({id,caseId,mode:'coverage',state,createdAt,refreshSources});
  const older=job('first','error','2026-12-05T00:01:00Z'),latest=job('second','running','2026-12-05T00:02:00Z');
  const refresh=job('separate','error','2026-12-05T00:00:00Z','study-a',true),other=job('other','error','2026-12-05T00:00:00Z','study-b');
  assert.deepEqual(studyPreparationRows([latest,other,older,refresh]),[latest,other,refresh]);
  assert.deepEqual(studyPreparationRows([{...latest,state:'ready'},other,older,refresh]),[other,refresh]);
  assert.deepEqual(studyPreparationRows([older,{...latest,state:'error'}]).map(j=>j.id),['second']);
});

async function deletionEditor(run,{onDraftStart=()=>{},onDraftChange=()=>{},onDraftEnd=async()=>{},onCoverageReady=async()=>{},onCoverageRequest,onLibraryChange=async()=>{},onCreateRequest,onReady=async()=>{},confirmDelete=()=>true}={}) {
  const {createStudyEditor}=await import('../tools/route-review/studies.mjs');
  const originals={document:global.document,fetch:global.fetch,setTimeout:global.setTimeout,clearTimeout:global.clearTimeout};
  const elements=new Map(),requests=[],deleted=[],opened=[],ended=[],observed=[],coverageReady=[],preparations=[],scheduled=[];
  const element=()=>({dataset:{},children:[],value:'',files:[],append(...c){this.children.push(...c);},replaceChildren(...c){this.children=c;},setAttribute(){},focus(){},reset(){}});
  const $=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
  let list={enabled:true,supportedFetchProviders:['qld','nsw','canada-mrdem-30','mapterhorn'],jobs:[],deletedCaseIds:[]},deletion={id:'case-a',deleted:true,permanent:true},getOverride;
  const response=(body,ok=true)=>({ok,json:async()=>body});
  global.document={getElementById:$,createElement:element};global.setTimeout=(_,delay)=>scheduled.push(delay);global.clearTimeout=()=>{};
  global.fetch=async(url,options)=>{
    const route=String(url),body=options?.body&&JSON.parse(options.body);requests.push({route,body});
    if(route.endsWith('/delete')) {
      if(deletion.error)return response({message:deletion.error},false);
      list={...list,jobs:list.jobs.filter(job=>(job.caseId||job.id)!==body.caseId),deletedCaseIds:[...list.deletedCaseIds,body.caseId]};
      return response({...deletion,id:body.caseId});
    }
    if(route.endsWith('/coverage')){const job=onCoverageRequest?await onCoverageRequest(body):{id:'coverage-job',caseId:body.caseId,state:'queued',mode:'coverage',title:'Area'};list.jobs=[job];return response(job);}
    if(route.endsWith('/api/studies')&&body){const job=onCreateRequest?await onCreateRequest(body):{id:'new-study',caseId:'new-study',state:'queued',title:body.title};list.jobs.push(job);return response(job);}
    if(route.endsWith('/cleanup')){list.deletionCleanup={pending:0,failed:0};return response({deletionCleanup:list.deletionCleanup});}
    if(getOverride){const get=getOverride;getOverride=null;return get();}
    return response(structuredClone(list));
  };
  const editor=createStudyEditor({confirmDelete,onDraftStart,onDraftChange,onDelete:id=>deleted.push(id),onReady:async id=>{opened.push(id);await onReady(id);},onDraftEnd:async opts=>{ended.push(opts);await onDraftEnd(opts);},
    onLibraryChange,onCoverageJobs:async jobs=>observed.push(jobs),onCoverageReady:async job=>{coverageReady.push(job);await onCoverageReady(job);},onPreparation:job=>preparations.push(job)});
  try{await editor.start();await run({editor,$,elements,requests,deleted,opened,ended,observed,coverageReady,preparations,scheduled,
    setList:value=>{list={...list,...value};},setDeletion:value=>{deletion=value;},nextGet:fn=>{getOverride=fn;},response});}
  finally{for(const [key,value]of Object.entries(originals)){if(value===undefined)delete global[key];else global[key]=value;}}
}

test('portable imports select the terrain progress view before the new case is ready',async()=>{
  for(const inDraft of [false,true]){
    const events=[];
    await deletionEditor(async({editor,$,requests,opened,ended,setList,preparations})=>{
      const backup={title:'Imported ridge',bounds:[152,-28.03,152.03,-28],
        endpoints:{start:[152.01,-28.01],end:[152.02,-28.02]},targetProjectId:'project-2',portableReview:{}};
      if(inDraft)editor.open();
      await editor.importPortable(backup);
      await new Promise(resolve=>setImmediate(resolve)); // Let the initial background poll settle.
      assert.equal(editor.active,false);
      assert.equal(editor.previewing,true);
      assert.deepEqual(events[0],['start']);
      assert.deepEqual(events.filter(e=>e[0]==='start'),[['start']],'reuse an existing draft map');
      assert.deepEqual(events.at(-1),['preview',Object.values(backup.endpoints),backup.bounds,false]);
      assert.deepEqual(requests.find(r=>r.body).body,backup);
      assert.equal($('study-editor').hidden,true);
      assert.equal($('study-jobs').open,true);
      assert.equal(ended[0].preparing,true);
      assert.equal(preparations.at(-1).title,backup.title);
      assert.deepEqual(opened,[],'do not load unprepared routing assets');

      const job={id:'new-study',caseId:'new-study',title:backup.title};
      setList({jobs:[{...job,state:'running',phase:'download',completed:1,total:4}]});
      await editor.start();
      assert.equal(preparations.at(-1).phase,'download');
      assert.equal($('study-jobs').hidden,true,'the map already shows download progress');
      const unrelated={id:'other-study',title:'Other study',state:'error'};
      setList({jobs:[unrelated,{...job,state:'error'}]});
      await editor.start();
      assert.deepEqual($('study-job-list').children.map(item=>item.dataset.jobId),['new-study']);
      assert.equal($('study-jobs').hidden,false,'retain Retry only for the current failure');
      setList({jobs:[{...job,state:'ready',routingReady:true}]});
      await editor.start();
      assert.deepEqual(opened,['new-study']);
      assert.equal(editor.previewing,false);
      assert.equal(preparations.at(-1),null);
    },{
      onDraftStart:()=>events.push(['start']),
      onDraftChange:(points,{bounds,fit,picking})=>{if(fit)events.push(['preview',points,bounds,picking]);},
    });
  }
});

test('leaving preparation keeps its background job without reopening it when it finishes',async()=>{
  await deletionEditor(async({editor,$,opened,ended,setList})=>{
    await editor.open();editor.pick([152,-28]);editor.pick([152.01,-28.01]);$('study-title').value='New hike';
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    await $('study-form').onsubmit({preventDefault(){}});assert.equal(editor.previewing,true);
    await editor.close({restore:false});assert.equal(editor.previewing,false);
    assert.deepEqual(ended.at(-1),{preparing:false,restore:false});
    setList({enabled:true,jobs:[{id:'new-study',caseId:'new-study',state:'ready',title:'New hike',routingReady:true}]});
    await editor.start();assert.deepEqual(opened,[],'a completed background job cannot steal the selected study');
    assert.equal($('new-study').disabled,false);
  });
});

test('New accepts and focuses draft inputs before jobs or map style finish loading',async()=>{
  const {createStudyEditor}=await import('../tools/route-review/studies.mjs');
  const originals={document:global.document,fetch:global.fetch,setTimeout:global.setTimeout,clearTimeout:global.clearTimeout};
  const controls=new Map(),drafts=[],focused=[],writes=[];
  const element=()=>({dataset:{},children:[],value:'',files:[],hidden:true,append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=children;},setAttribute(){},focus(){focused.push(this);},reset(){}});
  const $=id=>{if(!controls.has(id))controls.set(id,element());return controls.get(id);};
  global.document={getElementById:$,createElement:element};global.setTimeout=()=>1;global.clearTimeout=()=>{};
  let completeJobs,rejectMap;
  global.fetch=(_url,options)=>{
    if(options?.body){writes.push(JSON.parse(options.body));throw Error('No terrain request before readiness');}
    return new Promise(resolve=>{completeJobs=()=>resolve({ok:true,json:async()=>({enabled:true,supportedFetchProviders:['mapterhorn'],jobs:[]})});});
  };
  try{
    let starts=0;
    const editor=createStudyEditor({onReady(){},onDraftChange:points=>drafts.push(structuredClone(points)),
      onDraftStart:()=>++starts===1?new Promise((_resolve,reject)=>{rejectMap=reject;}):Promise.resolve()});
    const jobs=editor.start();
    assert.equal($('new-study').disabled,false,'initial jobs request is unresolved');
    $('new-study').onclick();
    assert.equal($('study-editor').hidden,false);
    assert.deepEqual(focused,[$('study-title')]);
    editor.pick([152,-28]);editor.pick([152.01,-28.01]);
    assert.deepEqual(drafts.at(-1),[[152,-28],[152.01,-28.01]],'unfinished style never blocks editing geometry');
    assert.equal($('create-study').disabled,true,'cannot submit without confirmed terrain support');
    await $('study-form').onsubmit({preventDefault(){}});assert.deepEqual(writes,[]);
    completeJobs();await jobs;
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    assert.equal($('create-study').disabled,false);
    await editor.close({restore:false});$('new-study').onclick();
    rejectMap(new Error('Stale style failure'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal($('study-error').hidden,true);
    assert.equal(editor.active,true,'a stale style cannot close or annotate a newer draft');
  }finally{for(const [key,value]of Object.entries(originals)){if(value===undefined)delete global[key];else global[key]=value;}}
});

test('New replaces visible preparation immediately without waiting or stealing the newer draft',async()=>{
  let completePrevious;
  await deletionEditor(async({editor,$,opened,ended,setList})=>{
    editor.open();editor.pick([152,-28]);editor.pick([152.01,-28.01]);$('study-title').value='First';
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    await $('study-form').onsubmit({preventDefault(){}});assert.equal(editor.previewing,true);
    $('new-study').onclick();
    assert.equal(editor.active,true);
    assert.equal($('study-editor').hidden,false);
    assert.deepEqual(ended.at(-1),{restore:false,replacing:true});
    editor.pick([153,-28]);assert.match($('study-start').value,/153/);
    setList({jobs:[{id:'new-study',caseId:'new-study',state:'ready',title:'First',routingReady:true}]});
    completePrevious();await editor.start();
    assert.deepEqual(opened,[]);assert.match($('study-start').value,/153/);
  },{onDraftEnd:opts=>opts.replacing?new Promise(resolve=>{completePrevious=resolve;}):Promise.resolve()});
});

test('new studies require an explicit elevation choice and send Mapterhorn to preparation',async()=>{
  await deletionEditor(async({editor,$,requests})=>{
    await editor.open();editor.pick([10,45]);editor.pick([10.01,45.01]);$('study-title').value='Global hike';
    assert.equal($('create-study').disabled,true);
    await $('study-form').onsubmit({preventDefault(){}});
    assert.match($('study-error').textContent,/Choose an elevation dataset/);
    assert.equal(requests.some(r=>r.body?.title==='Global hike'),false);
    $('study-dem-source').value='mapterhorn';$('study-dem-source').onchange();
    assert.equal($('create-study').disabled,false);
    await $('study-form').onsubmit({preventDefault(){}});
    assert.equal(requests.find(r=>r.body?.title==='Global hike').body.demSource,'mapterhorn');
  });
});

test('new-study progress covers request validation, draft teardown and opening without invented percentages',async()=>{
  let accept,finishDraft,finishOpen;
  const {studyProgress}=await import('../tools/route-review/studies.mjs');
  await deletionEditor(async({editor,$,preparations,setList})=>{
    await editor.open();editor.pick([152,-28]);editor.pick([152.01,-28.01]);$('study-title').value='New hike';
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    const request=$('study-form').onsubmit({preventDefault(){}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(preparations.at(-1).message,/Checking study request and available storage/);
    assert.equal(preparations.at(-1).title,'New hike');assert.equal(studyProgress(preparations.at(-1)).percent,null);
    const start=preparations.length;accept();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(typeof finishDraft,'function');assert.equal(preparations.at(-1).state,'queued','accepted job displays before teardown finishes');
    assert.ok(preparations.slice(start).every(Boolean),'handoff never clears the progress overlay');
    finishDraft();await request;
    // An older list response can arrive just after the creation request.
    setList({jobs:[]});const before=preparations.length;await editor.start();
    assert.equal(preparations.length,before,'missing job in a stale list cannot blank the last known stage');
    setList({jobs:[{id:'new-study',caseId:'new-study',state:'ready',title:'New hike',routingReady:true}]});
    const opening=editor.start();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(typeof finishOpen,'function');assert.equal(preparations.at(-1).message,'Opening study…');
    assert.equal(studyProgress(preparations.at(-1)).percent,null);
    finishOpen();await opening;assert.equal(preparations.at(-1),null);
  },{onCreateRequest:body=>new Promise(resolve=>{accept=()=>resolve({id:'new-study',caseId:'new-study',state:'queued',phase:'queued',title:body.title,message:'Waiting for terrain preparation'});}),
    onDraftEnd:({preparing})=>preparing?new Promise(resolve=>{finishDraft=resolve;}):Promise.resolve(),
    onReady:()=>new Promise(resolve=>{finishOpen=resolve;})});
});

test('rejected or abandoned create requests clear feedback and cannot replace a newer draft',async()=>{
  for(const abandoned of [false,true]) {
    let settle;
    await deletionEditor(async({editor,$,preparations})=>{
      await editor.open();editor.pick([152,-28]);editor.pick([152.01,-28.01]);$('study-title').value='Original';
      $('study-dem-source').value='auto';$('study-dem-source').onchange();
      const request=$('study-form').onsubmit({preventDefault(){}});await new Promise(resolve=>setImmediate(resolve));
      if(abandoned){await editor.close({restore:false});await editor.open();$('study-title').value='New draft';}
      const count=preparations.length;settle();await request;
      assert.equal(preparations.at(-1),null);assert.equal(editor.active,true);
      if(abandoned){assert.equal($('study-title').value,'New draft');assert.equal(preparations.length,count,'late acceptance cannot restart progress or close another draft');}
      else assert.equal($('study-error').textContent,'Not enough space');
    },{onCreateRequest:body=>new Promise((resolve,reject)=>{settle=()=>abandoned?resolve({id:'old-request',state:'queued',title:body.title}):reject(new Error('Not enough space'));})});
  }
});

test('switching away during the ready transition cancels automatic study navigation',async()=>{
  let wait=false,finish;
  await deletionEditor(async({editor,$,opened,setList})=>{
    await editor.open();editor.pick([152,-28]);editor.pick([152.01,-28.01]);$('study-title').value='New hike';
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    await $('study-form').onsubmit({preventDefault(){}});
    setList({enabled:true,jobs:[{id:'new-study',caseId:'new-study',state:'ready',title:'New hike',routingReady:true}]});
    wait=true;const ready=editor.start();await new Promise(resolve=>setImmediate(resolve));
    try{assert.equal(typeof finish,'function');await editor.close({restore:false});}
    finally{finish?.();await ready;}
    assert.deepEqual(opened,[]);
  },{onDraftEnd:async({restore})=>{if(wait&&!restore)await new Promise(resolve=>{finish=resolve;});}});
});

for(const stage of ['terrain refresh','retry request','closing'])test(`leaving terrain preparation during ${stage} preserves a newer draft and keeps polling`,async()=>{
  const queued={id:'coverage-job',caseId:'case-a',state:'queued',mode:'coverage',title:'Area',requestedFingerprint:'wanted'};
  let waiting=false,finish,requests=0;
  const pause=()=>new Promise(resolve=>{finish=resolve;});
  await deletionEditor(async({editor,$,coverageReady,preparations,scheduled,setList})=>{
    const points=[[152,-28],[152.01,-28.01]];
    await editor.openArea({title:'Area',points,requiredPoints:points,parts:[points],bounds:[151.99,-28.02,152.02,-27.99],request:{caseId:'case-a',segments:[{endpoints:{start:points[0],end:points[1]},waypoints:[]}]}});
    await $('study-form').onsubmit({preventDefault(){}});
    setList({enabled:true,jobs:[{...queued,state:'ready',routingReady:true,requestFingerprint:stage==='retry request'?'previous':'wanted'}]});
    waiting=true;const refresh=editor.start();await new Promise(resolve=>setImmediate(resolve));
    let scheduledBefore,preparationsBefore;
    try {
      assert.equal(typeof finish,'function');
      if(stage!=='closing')await editor.close({restore:false});
      await editor.open();
      scheduledBefore=scheduled.length;preparationsBefore=preparations.length;
    } finally {finish?.();await refresh;}
    assert.equal(editor.active,true,'the stale terrain operation cannot close the new draft');
    assert.equal(coverageReady.length,1,'no stale follow-up terrain refresh is applied');
    assert.equal(preparations.length,preparationsBefore,'late preparation and close callbacks cannot update the new draft');
    assert.equal($('new-study').disabled,true,'the active draft keeps its new-study action disabled');
    assert.equal($('study-job-error').textContent,'');
    assert.ok(scheduled.length>scheduledBefore,'ignoring the stale response still schedules the next poll');
  },{
    onCoverageReady:async()=>{if(waiting&&stage==='terrain refresh')await pause();},
    onCoverageRequest:async()=>{requests++;if(requests>1&&stage==='retry request'){await pause();return {...queued,id:'retry-job',state:'ready'};}return queued;},
    onDraftEnd:async()=>{if(waiting&&stage==='closing')await pause();},
  });
});

test('permanent deletion discards a stale ready poll without closing an unrelated draft or restoring the removed row',async()=>{
  await deletionEditor(async({editor,$,elements,deleted,opened,ended,observed,setList,nextGet,response})=>{
    const ready={id:'case-a',caseId:'case-a',title:'Deleted',state:'ready',routingReady:true};
    await editor.open();let resolve;
    nextGet(()=>new Promise(done=>{resolve=done;}));const oldPoll=editor.start();
    const removing=editor.deleteCase('case-a');await new Promise(done=>setImmediate(done));
    resolve(response({enabled:true,jobs:[ready],deletedCaseIds:[]}));await Promise.all([oldPoll,removing]);
    setList({enabled:true,jobs:[ready],deletedCaseIds:['case-a']});await editor.start();
    assert.deepEqual(deleted,['case-a']);assert.deepEqual(opened,[]);assert.deepEqual(ended,[]);assert.equal(editor.active,true);
    assert.ok(observed.every(jobs=>jobs.every(job=>job.caseId!=='case-a')));
    assert.deepEqual($('study-job-list').children,[]);assert.equal($('study-jobs').hidden,true);
    assert.equal(elements.has('deleted-studies'),false,'the editor has no restore-bin dependency');
  });
});

test('deleting a case ends its differently named pending coverage job and reports deferred file cleanup',async()=>{
  await deletionEditor(async({editor,$,deleted,coverageReady,ended,setList,setDeletion})=>{
    const points=[[152,-28],[152.01,-28.01]];
    await editor.openArea({title:'Area',points,requiredPoints:points,parts:[points],bounds:[151.99,-28.02,152.02,-27.99],request:{caseId:'case-a',segments:[{endpoints:{start:points[0],end:points[1]},waypoints:[]}]}});
    await $('study-form').onsubmit({preventDefault(){}});assert.equal(editor.previewing,true);
    setDeletion({deleted:true,permanent:true,pending:true});
    const result=await editor.deleteCase('case-a');assert.equal(result.pending,true);assert.equal(editor.previewing,false);assert.deepEqual(deleted,['case-a']);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(ended.map(value=>value.preparing),[true,false]);
    setList({enabled:true,jobs:[{id:'coverage-job',caseId:'case-a',mode:'coverage',state:'ready',routingReady:true}],deletedCaseIds:['case-a'],deletionCleanup:{pending:1,failed:0}});
    await editor.start();assert.deepEqual(coverageReady,[]);assert.equal($('study-jobs').hidden,false);assert.match($('study-job-error').textContent,/cleanup will finish/);
    setList({enabled:true,jobs:[],deletedCaseIds:['case-a'],deletionCleanup:{pending:0,failed:0}});await editor.start();assert.equal($('study-jobs').hidden,true);
  });
});

test('confirmed deletion completes while the library refresh is still blocked',async()=>{
  let refreshed=0,finishLibrary,announceRefresh;
  const started=new Promise(resolve=>announceRefresh=resolve);
  await deletionEditor(async({editor,deleted})=>{
    const notified=editor.deleteCase('case-a','Selected');
    try{
      await started;
      assert.equal(await Promise.race([notified.then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]),true);
      assert.deepEqual(deleted,['case-a']);
    }finally{finishLibrary?.();}
    await editor.start();
  },{onLibraryChange:async()=>{
    if(++refreshed===2)await new Promise(resolve=>{finishLibrary=resolve;announceRefresh();});
  }});
});

test('failed deletion keeps the study and its active draft intact',async()=>{
  await deletionEditor(async({editor,deleted,ended,setDeletion})=>{
    await editor.open({title:'Failed study',endpoints:{start:[152,-28],end:[152.01,-28.01]}},'case-a');
    setDeletion({error:'Could not delete study files'});
    await assert.rejects(editor.deleteCase('case-a'),/Could not delete/);
    assert.deepEqual(deleted,[]);assert.deepEqual(ended,[]);assert.equal(editor.active,true);
  });
});

test('failed permanent file cleanup has a retry action without restoring study controls',async()=>{
  await deletionEditor(async({editor,$,elements,requests,setList})=>{
    setList({enabled:true,jobs:[],deletedCaseIds:['case-a'],deletionCleanup:{pending:0,failed:1,message:'Storage is busy'}});
    await editor.start();assert.equal($('study-jobs').hidden,false);assert.equal($('retry-study-cleanup').hidden,false);
    await $('retry-study-cleanup').onclick();
    assert.ok(requests.some(request=>request.route.endsWith('/cleanup')&&JSON.stringify(request.body)==='{}'));
    assert.equal($('study-jobs').hidden,true);assert.equal($('retry-study-cleanup').hidden,true);assert.equal(elements.has('deleted-studies'),false);
  });
});

test('clicked routes retain ordered intermediate stops when first opened and after review migration',async()=>{
  const {emptyReview,validateReview}=await core;
  const created={...custom,initialWaypoints:[[152.05,-28.03],[152.08,-28.02]]},manifest={...pack,cases:[c,created]};
  const review=validateReview(emptyReview(pack),manifest),stops=review.cases[created.id].segments[0].waypoints;
  assert.deepEqual(stops.map(w=>w.point),created.initialWaypoints);
  assert.deepEqual(stops.map(w=>w.positionMode),['free','free']);
  stops[0].point=[152.06,-28.04];stops.pop();
  assert.deepEqual(validateReview(review,manifest),review,'saved edits override original creation stops');
  assert.deepEqual(created.initialWaypoints,[[152.05,-28.03],[152.08,-28.02]]);
});

test('map drafting labels endpoints, preserves point order and supports moving, removal and undo snapshots',async()=>{
  const {editDraft,draftRequest,draftLabel}=await import('../tools/route-review/study-draft.mjs');
  const a=[152,-28],b=[152.01,-28.01],c=[152.02,-28.02];
  const first=editDraft([],{type:'append',point:a}),two=editDraft(first,{type:'append',point:b}),three=editDraft(two,{type:'append',point:c});
  assert.deepEqual(three.map((_,i)=>draftLabel(i,three.length)),['A','1','B']);
  assert.deepEqual(draftRequest(three),{endpoints:{start:a,end:c},waypoints:[b]});
  const moved=editDraft(three,{type:'move',index:1,point:[152.05,-28.03]});
  assert.deepEqual(three,[a,b,c],'prior undo snapshots are immutable');
  assert.deepEqual(editDraft(moved,{type:'remove',index:1}),[a,c]);
  assert.throws(()=>draftRequest(first),/start and an end/);
  assert.throws(()=>editDraft(two,{type:'append',point:b}),/different positions/);
  assert.throws(()=>editDraft(two,{type:'move',index:0,point:[181,2]}),/coordinate limits/);
  assert.throws(()=>editDraft(Array.from({length:22},(_,i)=>[152+i/100,-28]),{type:'append',point:c}),/20 intermediate/);
});

test('new-route basemap uses QTopo sources while retaining terrain and excluding old route geometry',async()=>{
  const {composeDraftStyle,studyMapProvider}=await import('../tools/route-review/study-map.mjs');
  const base={version:8,sources:{qld:{type:'vector',tiles:['http://localhost/vector/qld/{z}/{x}/{y}.pbf?values=2']}},layers:[{id:'roads',type:'line',source:'qld','source-layer':'Roads'}]};
  const review={version:8,sources:{contours:{type:'vector',tiles:['http://localhost/routing/tiles/{z}/{x}/{y}.pbf']},attempts:{type:'geojson',data:{type:'FeatureCollection',features:[]}}},layers:[{id:'contours',type:'line',source:'contours','source-layer':'contours'},{id:'attempts',type:'line',source:'attempts'}]};
  const before=JSON.stringify([base,review]),result=composeDraftStyle(base,review);
  assert.equal(JSON.stringify([base,review]),before);
  assert.equal(result.layers.find(l=>l.id==='study-base-roads').source,'study-base-qld');
  assert.equal(result.layers.some(l=>l.id==='attempts'),false);assert.equal(result.sources.attempts,undefined);
  assert.ok(result.layers.some(l=>l.id==='contours'));assert.ok(result.sources['study-draft']);
  assert.deepEqual(require('@maplibre/maplibre-gl-style-spec').validateStyleMin(result),[]);
  assert.equal(studyMapProvider([152.7,-28.28]),'qld');assert.equal(studyMapProvider([150.2,-33.7]),'nsw');assert.equal(studyMapProvider([-123,50]),'canada');
});

test('panning during basemap loading keeps the pending map, and closing a draft rejects late responses',async()=>{
  const {createStudyMap}=await import('../tools/route-review/study-map.mjs');
  const originalFetch=global.fetch,requests=[],listeners=new Map(),once=new Map();
  const original={version:8,sources:{},layers:[{id:'original',type:'background'}]},errors=[];
  let style=original,provider='nsw',profile='default';
  const map={on:(event,fn)=>listeners.set(event,fn),once:(event,fn)=>once.set(event,fn),getStyle:()=>style,
    getCenter:()=>({lng:152.4,lat:-28.6}),getZoom:()=>14,getCanvas:()=>({style:{}}),getSource:()=>null,jumpTo(){},
    setStyle(value){style=value;queueMicrotask(()=>{const fn=once.get('style.load');once.delete('style.load');fn?.();});}};
  global.fetch=url=>new Promise(resolve=>requests.push({url,resolve}));
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  try{
    const editor=createStudyMap({map,Marker:class{},onMove(){},onError:e=>errors.push(e),providerFor:async()=>provider,getProfile:()=>profile});
    await editor.begin(true);await tick();
    assert.equal(requests.length,1);assert.equal(requests[0].url,'/styles/default/auto.json','one style includes both sides of the border');
    listeners.get('moveend')();await tick();
    assert.equal(requests.length,1,'panning within the state shares the pending style');
    requests[0].resolve({ok:true,json:async()=>({version:8,sources:{},layers:[{id:'nsw-background',type:'background'}]})});await tick();
    assert.ok(style.layers.some(l=>l.id==='study-base-nsw-background'));
    provider='qld';listeners.get('moveend')();await tick();assert.equal(requests.length,1,'crossing the border does not reload the style');
    provider='canada';listeners.get('moveend')();await tick();assert.equal(requests.length,1,'Canada does not trigger a style reload either');
    profile='mobile';void editor.refreshBasemap();await tick();assert.equal(requests.length,2);
    await editor.end();
    requests[1].resolve({ok:true,json:async()=>({version:8,sources:{},layers:[{id:'late-background',type:'background'}]})});await tick();
    assert.deepEqual(style,original);assert.deepEqual(errors,[]);
  }finally{global.fetch=originalFetch;}
});

test('draft and preparing maps share explicit source choices and cancellation restores the study on the latest source',async()=>{
  const {createStudyMap}=await import('../tools/route-review/study-map.mjs');
  const original={version:8,sources:{attempts:{type:'geojson',data:{type:'FeatureCollection',features:[]}}},layers:[{id:'original',type:'background'},{id:'attempts',type:'line',source:'attempts'}]};
  const requests=[],errors=[],once=new Map();let style=original,source='world',profile='default';
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const map={on(){},once:(event,fn)=>once.set(event,fn),getStyle:()=>style,getCenter:()=>({lng:-123,lat:50}),getZoom:()=>12,
    getCanvas:()=>({style:{}}),getSource:()=>null,jumpTo(){},
    setStyle(value){style=value;queueMicrotask(()=>{const fn=once.get('style.load');once.delete('style.load');fn?.();});}};
  const editor=createStudyMap({map,Marker:class{},onMove(){},onError:error=>errors.push(error),getProfile:()=>profile,getSource:()=>source,
    providerFor:()=>assert.fail('Explicit sources do not depend on the draft location'),
    loadBasemap:(point,options={})=>new Promise(resolve=>requests.push({point,source:options.provider||source,profile:options.profile||profile,resolve}))});
  const vector=id=>({version:8,sources:{},layers:[{id,type:'background'}]});
  await editor.begin(true);await tick();assert.equal(requests[0].source,'world');
  source='nsw-topo';const selecting=editor.refreshBasemap();await tick();
  requests[1].resolve({version:8,sources:{topo:{type:'raster',tiles:['https://map.test/{z}/{x}/{y}.png'],tileSize:256}},layers:[{id:'topo',source:'topo',type:'raster'}]});
  await selecting;requests[0].resolve(vector('old-world'));await tick();
  assert.ok(style.layers.some(layer=>layer.id==='study-base-topo'));assert.ok(!style.layers.some(layer=>layer.id==='study-base-old-world'));
  editor.freeze();source='canada';void editor.refreshBasemap();await tick();
  const closing=editor.end();await tick();assert.equal(requests[3].source,'canada');
  requests[3].resolve(vector('canada'));await closing;
  requests[2].resolve(vector('obsolete-preparation'));await tick();
  assert.ok(style.layers.some(layer=>layer.id==='study-base-canada'));
  assert.ok(style.layers.some(layer=>layer.id==='attempts'),'cancelling keeps the previous study geometry on the new source');
  assert.ok(!style.layers.some(layer=>layer.id==='study-draft-line'||layer.id==='study-base-obsolete-preparation'));
  assert.deepEqual(errors,[]);
});

test('study availability describes built-in Canadian terrain independently of the Australian fetcher',async()=>{
  const {studyFetchHelp}=await import('../tools/route-review/studies.mjs');
  const canada=studyFetchHelp({fetchingConfigured:true,supportedFetchProviders:['canada-mrdem-30']});
  assert.match(canada,/BC and Alberta \(30 m terrain\)/);assert.doesNotMatch(canada,/one province|QLD|NSW/);
  assert.match(studyFetchHelp({supportedFetchProviders:['qld','nsw','canada-mrdem-30']}),/QLD, NSW, BC/);
});

test('study size estimates use the planned dataset and only compatible retained regional spacing',async()=>{
  const {estimatedStudySpacing}=await import('../tools/route-review/studies.mjs');
  assert.equal(estimatedStudySpacing('canada-mrdem-30',11.722327,'mapterhorn'),30);
  assert.equal(estimatedStudySpacing('canada-mrdem-30'),30);
  assert.equal(estimatedStudySpacing('qld',1,'qld'),1);
  assert.equal(estimatedStudySpacing('nsw',5,'nsw'),5);
  assert.equal(estimatedStudySpacing('nsw',5,'nsw-5m'),5);
  assert.equal(estimatedStudySpacing('qld',5,'nsw'),null);
  assert.equal(estimatedStudySpacing('qld',11.722327,'mapterhorn'),null);
  assert.equal(estimatedStudySpacing('qld',1),null);
  assert.equal(estimatedStudySpacing('qld'),null);
  assert.equal(estimatedStudySpacing('mapterhorn',30,'canada-mrdem-30'),null);
  assert.equal(estimatedStudySpacing('mapterhorn',11.722327,'mapterhorn'),null);
  assert.equal(estimatedStudySpacing(undefined,1,'qld'),null);
});


test('the explicit Cancel action is distinguished from closing a draft to select another study',async()=>{
  await deletionEditor(async({editor,$,ended})=>{
    await editor.open();await $('close-study').onclick();
    assert.deepEqual(ended.at(-1),{preparing:false,restore:true,cancelled:true});
    await editor.open();await editor.close({restore:false});
    assert.deepEqual(ended.at(-1),{preparing:false,restore:false});
  });
});


test('a retained-map draft adds and cleans up editing geometry without rebuilding loaded sources or camera',async()=>{
  const {createStudyMap,PICK_CURSOR}=await import('../tools/route-review/study-map.mjs');
  const savedDocument=global.document,markers=[],canvas={style:{}},listeners=new Map(),restored=[];
  global.document={createElement:()=>({setAttribute(){},addEventListener(){}})};
  class Marker {constructor(){markers.push(this);}setLngLat(point){this.point=point;return this;}addTo(){return this;}on(){return this;}remove(){this.removed=true;}}
  try {
    const originalBase={type:'vector',tiles:['/base/{z}/{x}/{y}.pbf']},originalSatellite={type:'raster',tiles:['/sat/{z}/{x}/{y}.png']};
    const style={version:8,sources:{'study-base-world':originalBase,satellite:originalSatellite},layers:[{id:'study-base-land',source:'study-base-world',type:'fill'},{id:'satellite',source:'satellite',type:'raster'}]};
    const sources=new Map(Object.entries(style.sources)),camera={lng:-123,lat:50},map={
      on(event,callback){listeners.set(event,callback);},getStyle:()=>assert.fail('Retaining the map must not serialize its sources'),
      getCenter:()=>camera,getZoom:()=>14,getBearing:()=>21,getPitch:()=>26,getCanvas:()=>canvas,
      getSource:id=>sources.get(id),getLayer:id=>style.layers.find(layer=>layer.id===id),
      addSource(id,value){style.sources[id]=value;sources.set(id,{setData(){}});},addLayer(layer){style.layers.push(layer);},
      setStyle(){assert.fail('Opening an empty draft must not rebuild the map');},jumpTo(camera){restored.push(camera);},
    };
    const editor=createStudyMap({map,Marker,onError:message=>assert.fail(message),getSource:()=> 'auto',loadBasemap:()=>assert.fail('No redundant basemap fetch on mode switch')});
    await editor.begin(true,{preserveMap:true});
    listeners.get('moveend')();
    editor.update([[152,-28],[152.01,-28.01]],{picking:true,bounds:[151.99,-28.02,152.02,-27.99],boundsEditing:true});
    assert.equal(markers.length,10,'two route markers and eight bounds handles');assert.equal(canvas.style.cursor,PICK_CURSOR);
    await editor.end({restore:false});assert.ok(markers.every(marker=>marker.removed));assert.equal(canvas.style.cursor,'');
    await editor.begin(true,{preserveMap:true});
    assert.equal(sources.get('study-base-world'),originalBase);assert.equal(sources.get('satellite'),originalSatellite);
    assert.equal(style.layers.filter(layer=>layer.id==='study-draft-line').length,1);
    assert.equal(map.getCenter(),camera);assert.ok(sources.has('study-draft'));assert.deepEqual(restored,[]);
    await editor.end({restore:true});
    assert.deepEqual(restored,[{center:camera,zoom:14,bearing:21,pitch:26}]);
  }finally{if(savedDocument===undefined)delete global.document;else global.document=savedDocument;}
});

test('declining the named permanent deletion sends no request and leaves the draft open',async()=>{
  const prompts=[];
  await deletionEditor(async({editor,requests,deleted})=>{
    await editor.open();
    const before=requests.length;
    assert.deepEqual(await editor.deleteCase('case-a','East ridge'),{cancelled:true});
    assert.equal(requests.length,before);
    assert.deepEqual(deleted,[]);
    assert.equal(editor.active,true);
    assert.match(prompts[0],/Permanently delete “East ridge”/);
    assert.match(prompts[0],/cannot be undone/);
  },{confirmDelete:message=>{prompts.push(message);return false;}});
});

test('portable recording keeps singleton segments, GPX anchors, exact coordinates and elevation',async()=>{
  const {emptyReview}=await core,{createPortableStudy,portableStudyRequest}=await import('../tools/route-review/portable-study.mjs');
  const recording={points:[[152,-28,10],[152.01,-28.01,11],[152.02,-28.02,12]],gaps:[{afterIndex:0}]};
  const c={kind:'recording',id:'recorded',title:'A split recording',bounds:[151,-29,153,-27],fullPointCount:3,
    suggestedSegments:[{id:'record',name:'Walk',start:0,end:2}]};
  const review=emptyReview({datasetId:'source',cases:[c]}),entry=review.cases.recorded;
  entry.segments[0].waypoints.push({id:'stop',name:'Creek',point:recording.points[1].slice(0,2),positionMode:'gpx',gpxAnchor:{afterIndex:1,fraction:0}});
  const backup=createPortableStudy(c,recording,entry,review.routing);
  const imported=portableStudyRequest(JSON.parse(JSON.stringify(backup)));
  assert.equal(imported.portableReview.fullPointCount,3);
  assert.match(imported.gpx,/<trkseg><trkpt lat="-28" lon="152"><ele>10<\/ele><\/trkpt><\/trkseg><trkseg>/);
  assert.deepEqual(imported.portableReview.entry.segments[0].waypoints[0].gpxAnchor,{afterIndex:1,fraction:0});
  assert.throws(()=>portableStudyRequest(review),/not a supported/);
});
