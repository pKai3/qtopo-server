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
  assert.throws(()=>validateReview(legacy,pack),/study endpoints/);
});

test('new study coordinates use labelled latitude, longitude order and reject invalid input',async()=>{
  const {parseStudyCoordinate}=await import('../tools/route-review/studies.mjs');
  assert.deepEqual(parseStudyCoordinate('-28.28, 152.69'),[152.69,-28.28]);
  assert.deepEqual(parseStudyCoordinate('52.220794 -126.33085'),[-126.33085,52.220794]);
  for(const text of ['', '152.69,-28.28','90,0','0,181','1,2,3','hello'])assert.throws(()=>parseStudyCoordinate(text),/latitude/);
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
  assert.equal(studyMapProvider([152.7,-28.28]),'qld');assert.equal(studyMapProvider([150.2,-33.7]),'nsw');assert.equal(studyMapProvider([-123,50]),null);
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
    profile='mobile';void editor.refreshBasemap();await tick();assert.equal(requests.length,2);
    await editor.end();
    requests[1].resolve({ok:true,json:async()=>({version:8,sources:{},layers:[{id:'late-qld-background',type:'background'}]})});await tick();
    assert.deepEqual(style,original);assert.deepEqual(errors,[]);
  }finally{global.fetch=originalFetch;}
});
