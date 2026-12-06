const {test}=require('node:test');
const assert=require('node:assert/strict');
const boundsModule=import('../tools/route-review/study-bounds.mjs');
const route=[[152,-28],[152.01,-28.01],[152.02,-28.005]];

test('automatic area includes the route margin and custom resizing changes only the chosen sides',async()=>{
  const {automaticStudyBounds,resizeStudyBounds,validateStudyBounds,studyBoundsHandles}=await boundsModule;
  const before=structuredClone(route),auto=automaticStudyBounds(route,500);
  assert.ok(auto[0]<152&&auto[1]<-28.01&&auto[2]>152.02&&auto[3]>-28);
  const west=resizeStudyBounds(auto,'w',[151.95,-27.5],route);
  assert.deepEqual(west,[151.95,auto[1],auto[2],auto[3]]);
  const corner=resizeStudyBounds(west,'ne',[152.1,-27.9],route);
  assert.deepEqual(corner,[west[0],west[1],152.1,-27.9]);
  assert.deepEqual(validateStudyBounds(corner,route),corner);
  assert.deepEqual(route,before,'dragging an area never mutates the route');
  assert.equal(studyBoundsHandles(corner).length,8);
  assert.equal(automaticStudyBounds([],500),null);
  assert.ok(automaticStudyBounds([route[0]],500),'the proposed area is visible from the first point');
});

test('handles cannot cross the required route envelope or invert the rectangle',async()=>{
  const {automaticStudyBounds,resizeStudyBounds,validateStudyBounds,validStudyBounds}=await boundsModule;
  let bounds=automaticStudyBounds(route,100);
  for(const handle of ['nw','n','ne','e','se','s','sw','w']) {
    const p=[handle.includes('w')?170:-170,handle.includes('s')?80:-80];
    bounds=resizeStudyBounds(bounds,handle,p,route);
    assert.equal(validStudyBounds(bounds),true);assert.doesNotThrow(()=>validateStudyBounds(bounds,route));
  }
  assert.throws(()=>validateStudyBounds([152,-28.02,152.03,-27.9],route),/every route point/,'strict interior excludes anchors on an edge');
  assert.throws(()=>validateStudyBounds([153,-29,152,-28]),/west < east/);
  assert.throws(()=>validateStudyBounds([-181,-29,152,-28]),/coordinate limits/);
});

test('moving a route point expands a custom area without discarding its other boundaries',async()=>{
  const {includeRouteInBounds,automaticStudyBounds}=await boundsModule;
  const custom=[151.9,-28.1,152.1,-27.9],extended=[...route,[152.2,-28]];
  const updated=includeRouteInBounds(custom,extended);
  assert.equal(updated[0],custom[0]);assert.equal(updated[1],custom[1]);assert.equal(updated[3],custom[3]);assert.ok(updated[2]>152.2);
  assert.deepEqual(custom,[151.9,-28.1,152.1,-27.9]);
  assert.notDeepEqual(automaticStudyBounds(route,500),custom,'Reset can derive the route footprint independently');
});

test('size feedback scales with native resolution and the exterior mask leaves the exact projected box clear',async()=>{
  const {studyBoundsSize,outsideBoundsClip}=await boundsModule;
  const box=[0,0,0.01,0.01],fine=studyBoundsSize(box,1),coarse=studyBoundsSize(box,5);
  assert.ok(fine.width>1111&&fine.width<1113);assert.ok(fine.area>1.2e6&&fine.area<1.3e6);
  assert.ok(fine.rawBytes/coarse.rawBytes>24&&fine.rawBytes/coarse.rawBytes<26);
  const clip=outsideBoundsClip([1,2,3,4],([x,y])=>({x:x*10,y:y*10}),200,100);
  assert.match(clip,/polygon\(evenodd,0px 0px,200px 0px,200px 100px,0px 100px/);
  assert.match(clip,/10\.0px 40\.0px,30\.0px 40\.0px,30\.0px 20\.0px,10\.0px 20\.0px,10\.0px 40\.0px/);
  assert.equal(outsideBoundsClip(null,()=>{},200,100),null);
});

const clipPoints=clip=>[...clip.matchAll(/(-?[\d.]+)px (-?[\d.]+)px/g)].map(match=>[Number(match[1]),Number(match[2])]);
function pointInPolygon([x,y],ring) {
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const [ax,ay]=ring[i],[bx,by]=ring[j];
    if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)inside=!inside;
  }
  return inside;
}
const masked=(clip,point)=>clip==='inset(0)'||!!clip&&pointInPolygon(point,clipPoints(clip));

test('the terrain mask shades geographic exteriors and leaves the entire study clear',async()=>{
  const {studyExteriorFeature}=await boundsModule;
  const bounds=[-123.3,50.1,-123.1,50.3];
  const [world,hole]=studyExteriorFeature(bounds).features[0].geometry.coordinates;
  for(const point of [[-123.2,50.2],[-123.299,50.299],[-123.101,50.101]]) {
    assert.ok(pointInPolygon(point,world));assert.ok(pointInPolygon(point,hole),'interior remains a hole independent of camera and terrain height');
  }
  for(const point of [[-123.31,50.2],[-123.09,50.2],[-123.2,50.09],[-123.2,50.31],[153,-28]]) {
    assert.ok(pointInPolygon(point,world));assert.equal(pointInPolygon(point,hole),false);
  }
  assert.equal(studyExteriorFeature(null).features.length,0);
});

test('3D exterior follows the terrain renderer through camera, bounds, style and mode changes',async t=>{
  const {createStudyMap}=await import('../tools/route-review/study-map.mjs');
  const original=global.document,children=[],events={};let terrain=true,style={},updates=0,projects=0;
  global.document={createElement:()=>({style:{},classList:{toggle(){}},setAttribute(){}})};
  t.after(()=>{global.document=original;});
  const sources=new Map(),layers=new Map(),id='study-terrain-exterior';
  const map={on:(name,fn)=>events[name]=fn,getContainer:()=>({clientWidth:800,clientHeight:600,append:el=>children.push(el)}),
    getStyle:()=>style,getTerrain:()=>terrain?{source:'dem'}:null,isStyleLoaded:()=>false,
    project:([x,y])=>{projects++;return {x:x*10,y:y*10};},getSource:key=>sources.get(key),getLayer:key=>layers.get(key),
    addSource(key,value){sources.set(key,{...value,setData(data){this.data=data;updates++;}});},
    addLayer(layer){layers.set(layer.id,structuredClone(layer));},
    getLayoutProperty:(key,name)=>layers.get(key)?.layout?.[name],
    setLayoutProperty(key,name,value){const layer=layers.get(key);layer.layout={...layer.layout,[name]:value};}};
  const controller=createStudyMap({map}),bounds=[1,2,3,4];controller.setOutside(bounds,true);
  assert.equal(layers.get(id).type,'fill');assert.equal(layers.get(id).layout.visibility,'visible');
  assert.equal(children[0].hidden,true,'screen-space filter must not cover elevated terrain');assert.equal(projects,0);
  events.render();events.render();assert.equal(updates,0,'camera movement does not rebuild geographic geometry');
  controller.setOutside([1,2,3,5],true);assert.equal(updates,1);assert.ok(sources.get(id).data.features[0].geometry.coordinates[1].some(p=>p[1]===5));
  terrain=false;events.render();assert.equal(layers.get(id).layout.visibility,'none');assert.equal(children[0].hidden,false);
  terrain=true;events.render();assert.equal(layers.get(id).layout.visibility,'visible');assert.equal(children[0].hidden,true);
  controller.setOutside(bounds,false);assert.equal(layers.get(id).layout.visibility,'none');assert.equal(children[0].hidden,true);
  controller.setOutside(bounds,true);sources.clear();layers.clear();style=undefined;events.render();assert.equal(sources.size,0);
  style={};events['style.load']();assert.equal(layers.get(id).layout.visibility,'visible','replacement style reinstates the terrain mask while tiles load');
  controller.setOutside(null,true);assert.equal(layers.get(id).layout.visibility,'none');assert.equal(children[0].hidden,true);
});

test('z15–18 interiors remove the exterior filter and high-zoom edge clips stay inside the viewport',async()=>{
  const {outsideBoundsClip}=await boundsModule;
  const bounds=[152.5,-28.5,153,-28],width=1300,height=800;
  const mercator=lat=>(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2;
  for(let zoom=15;zoom<=18;zoom++) {
    const world=512*2**zoom;
    const project=center=>([lon,lat])=>({x:width/2+(lon-center[0])*world/360,y:height/2+(mercator(lat)-mercator(center[1]))*world});
    assert.equal(outsideBoundsClip(bounds,project([152.75,-28.25]),width,height),null,`z${zoom}: wholly covered viewport needs no filter`);
    const edgeProject=project([bounds[0]+(width/2-200)*360/world,-28.25]);
    const clip=outsideBoundsClip(bounds,edgeProject,width,height);
    assert.ok(clip?.startsWith('polygon(evenodd,'));
    assert.ok(clipPoints(clip).every(([x,y])=>x>=0&&x<=width&&y>=0&&y<=height),'CSS never receives enormous projected corners');
    assert.equal(masked(clip,[100,400]),true);assert.equal(masked(clip,[700,400]),false);
    assert.equal(outsideBoundsClip(bounds,project([151,-28.25]),width,height),'inset(0)',`z${zoom}: entirely outside can be fully grey`);
  }
});

test('viewport clipping preserves rotated study edges and behaves with extremely distant corners',async()=>{
  const {outsideBoundsClip}=await boundsModule,bounds=[0,0,1,1],width=200,height=100;
  const projections=[
    ([x,y])=>({x:50+(x+y)*100,y:50+(x-y)*100}),
    ([x,y])=>({x:75+x*1e9,y:50+(y-.5)*1e9}),
    ([x,y])=>({x:75+(x-y)*1e8,y:50+(x+y)*1e8}),
  ];
  for(const project of projections) {
    const clip=outsideBoundsClip(bounds,project,width,height);
    assert.ok(clip?.startsWith('polygon(evenodd,'));
    assert.ok(clipPoints(clip).every(([x,y])=>x>=0&&x<=width&&y>=0&&y<=height));
    const projected=[[0,1],[1,1],[1,0],[0,0]].map(p=>{const q=project(p);return [q.x,q.y];});
    for(let x=7;x<width;x+=13)for(let y=3;y<height;y+=11) {
      assert.equal(masked(clip,[x,y]),!pointInPolygon([x,y],projected),`correct mask at ${x},${y}`);
    }
  }
  assert.equal(outsideBoundsClip(bounds,([x,y])=>({x:x*200,y:y*100}),width,height),null,'exact viewport coverage also removes the mask');
  assert.equal(outsideBoundsClip(bounds,([x,y])=>({x:200+x*100,y:y*100}),width,height),'inset(0)','edge-only contact has no visible interior');
  for(const [w,h]of [[0,100],[200,0],[Infinity,100],[200,NaN]])assert.equal(outsideBoundsClip(bounds,p=>({x:p[0],y:p[1]}),w,h),null);
  assert.equal(outsideBoundsClip(bounds,()=>({x:NaN,y:0}),width,height),null,'invalid projection cannot cover the viewport with a stale mask');
});

test('existing-area drafts preserve all selected ranges, waypoints and recording gaps',async()=>{
  const {studyAreaDraft}=await import('../tools/route-review/study-draft.mjs');
  const c={id:'hike',title:'Hike',bounds:[151,-29,154,-27],requestedBounds:[151.8,-28.2,152.5,-27.8],source:{nativeSpacingMetres:2}};
  const recording={points:[[152,-28],[152.1,-28],[152.2,-28],[152.3,-28],[152.4,-28]],gaps:[{afterIndex:1}]};
  const sections=[{id:'a',start:0,end:2,notes:'Keep this',waypoints:[{id:'w',point:[152.15,-28.01]}]},{id:'b',start:3,end:4,waypoints:[]}];
  const before=JSON.stringify({c,recording,sections}),draft=studyAreaDraft(c,sections,recording);
  assert.equal(JSON.stringify({c,recording,sections}),before);
  assert.deepEqual(draft.request.segments,[{start:0,end:2,waypoints:[[152.15,-28.01]]},{start:3,end:4,waypoints:[]}]);
  assert.equal(draft.parts.some(p=>p.some(point=>point[0]===152.1)&&p.some(point=>point[0]===152.2)),false,'the preview never joins a GPX gap');
  assert.ok(draft.requiredPoints.some(p=>p[0]===152.15));assert.deepEqual(draft.bounds,c.requestedBounds);
});

async function withEditor(run,{providers=['qld','nsw','canada-mrdem-30','mapterhorn']}={}) {
  const {createStudyEditor}=await import('../tools/route-review/studies.mjs');
  const saved={document:global.document,fetch:global.fetch,setTimeout:global.setTimeout,clearTimeout:global.clearTimeout};
  const elements=new Map(),requests=[],previews=[],ended=[],preparations=[];let responseJob;
  const element=()=>({dataset:{},children:[],value:'',checked:false,files:[],append(...c){this.children.push(...c);},replaceChildren(...c){this.children=c;},setAttribute(){},focus(){},reset(){}});
  const $=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
  const timers=new Map();let timerId=0;
  global.document={getElementById:$,createElement:element};
  global.setTimeout=(fn,delay)=>{timers.set(++timerId,{fn,delay});return timerId;};
  global.clearTimeout=id=>timers.delete(id);
  async function finishPreflight(){
    for(const [id,{fn,delay}]of [...timers])if(delay===250){timers.delete(id);await fn();}
  }
  global.fetch=async(url,options)=>{
    const body=options?.body&&JSON.parse(options.body);requests.push({url,body});
    if(String(url).includes('provider=qld-routing'))return {ok:true,json:async()=>({
      candidateCount:1,footprints:[[[[138,-30],[155,-30],[155,-9],[138,-9],[138,-30]]]],
    })};
    return {ok:true,json:async()=>body?{id:'job-new',state:'queued',mode:String(url).endsWith('/coverage')?'coverage':undefined,caseId:'hike',requestedFingerprint:'current'}:{enabled:true,supportedFetchProviders:providers,jobs:responseJob?[responseJob]:[]}};
  };
  const editor=createStudyEditor({onReady:async()=>{},onPreparation:job=>preparations.push(job),onDraftEnd:async opts=>ended.push(opts),onDraftChange:(points,options)=>previews.push({points:structuredClone(points),options:structuredClone(options)})});
  try{await editor.start();await run({editor,$,requests,previews,ended,preparations,finishPreflight,setJob:job=>{responseJob=job;}});}
  finally{for(const [k,v]of Object.entries(saved)){if(v===undefined)delete global[k];else global[k]=v;}}
}

test('new study bounds are previewed and resized locally before explicit creation',async()=>{
  await withEditor(async({editor,finishPreflight,$,requests,previews})=>{
    await editor.open();editor.pick(route[0]);editor.pick(route.at(-1));
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    assert.ok(previews.at(-1).options.bounds);assert.equal(requests.filter(r=>r.body).length,0);
    const custom=[151.9,-28.1,152.2,-27.9];editor.changeBounds(custom,{preview:true});
    assert.equal($('study-bounds-mode').value,'custom');assert.equal(requests.filter(r=>r.body).length,0);
    editor.changeBounds(custom);assert.deepEqual(previews.at(-1).options.bounds,custom);
    $('study-title').value='New route';await finishPreflight();await $('study-form').onsubmit({preventDefault(){}});
    const posted=requests.find(r=>r.body).body;
    assert.deepEqual(posted.bounds,custom);assert.deepEqual(posted.endpoints,{start:route[0],end:route.at(-1)});
  });
});

test('planned elevation and official dataset links update in an existing area without new network requests',async()=>{
  const {studyAreaDraft}=await import('../tools/route-review/study-draft.mjs');
  const c={id:'hike',title:'Ape Lake',kind:'endpoints',bounds:[-126.34,52.09,-126.17,52.23],
    endpoints:{start:[-126.33,52.1],end:[-126.18,52.22]},source:{id:'canada-mrdem-30'}};
  await withEditor(async({editor,$,requests})=>{
    await editor.openArea(studyAreaDraft(c,[{id:'route',waypoints:[]}],null));
    assert.match($('study-dem-plan').textContent,/Planned: NRCan MRDEM30/);
    let links=$('study-dem-links').children.flatMap(row=>row.children).filter(element=>element.href);
    assert.deepEqual(links.map(link=>link.textContent),['NRCan MRDEM30','Mapterhorn','Coverage','Source attribution']);
    assert.ok(links.every(link=>link.target==='_blank'&&link.rel==='noopener noreferrer'));
    const count=requests.length;
    editor.changeBounds([-140,52.09,-126.17,52.23],{preview:true});
    assert.match($('study-dem-plan').textContent,/Planned: Mapterhorn/);
    editor.changeBounds(c.bounds,{preview:true});assert.match($('study-dem-plan').textContent,/NRCan MRDEM30/);
    $('study-dem-source').value='mapterhorn';$('study-dem-source').onchange();
    assert.match($('study-dem-plan').textContent,/Planned: Mapterhorn/);
    assert.equal(requests.length,count,'dataset hints are local and never start discovery or downloads');
  });
});

test('elevation choices wait for route bounds and show only regional sources for the complete area',async()=>{
  await withEditor(async({editor,$,requests})=>{
    await editor.open();const count=requests.length;
    assert.equal($('study-dem-source').disabled,true);assert.equal($('study-dem-links').hidden,true);
    assert.match($('study-dem-source').children[0].textContent,/Set route bounds first/);
    editor.pick([152,-28]);assert.equal($('study-dem-source').disabled,true,'A alone is not a route');
    editor.pick([152.1,-27.9]);assert.equal($('study-dem-source').disabled,false);
    assert.deepEqual($('study-dem-source').children.map(option=>option.value),['','mapterhorn','auto']);
    assert.equal($('study-dem-source').value,'mapterhorn','new studies default to Mapterhorn');
    const names=()=>$('study-dem-links').children.slice(1).map(row=>row.children[0].textContent);
    assert.deepEqual(names(),['Queensland elevation surveys','Mapterhorn']);
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    assert.match($('study-dem-plan').textContent,/Queensland/);
    editor.changeBounds([137,-28.1,152.2,-27.8],{preview:true});
    assert.deepEqual(names(),['Mapterhorn']);assert.match($('study-dem-plan').textContent,/Planned: Mapterhorn/);
    $('undo-study-point').onclick();
    assert.equal($('study-dem-source').disabled,true);assert.equal($('study-dem-source').value,'');
    assert.equal($('study-dem-links').hidden,true);
    assert.equal(requests.length,count,'bounds and choices update without discovery or download requests');
  });
});

test('changing existing Mapterhorn terrain to Canadian Automatic estimates the new 30 m dataset',async()=>{
  const {studyAreaDraft}=await import('../tools/route-review/study-draft.mjs');
  const c={id:'hike',title:'Ape Lake',kind:'endpoints',bounds:[-126.34,52.09,-126.17,52.23],
    endpoints:{start:[-126.33,52.1],end:[-126.18,52.22]},demSource:'mapterhorn',source:{id:'mapterhorn',nativeSpacingMetres:11.722327}};
  await withEditor(async({editor,$,requests})=>{
    await editor.openArea(studyAreaDraft(c,[{id:'route',waypoints:[]}],null));
    assert.match($('study-footprint').textContent,/spacing and download size will be checked/);
    assert.equal($('study-dem-grid').hidden,false);
    assert.match($('study-dem-grid').textContent,/Already downloaded Mapterhorn grid: 11\.72 m spacing/);
    assert.match($('study-dem-grid').textContent,/Underlying source resolution is still unconfirmed/);
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    assert.match($('study-dem-plan').textContent,/NRCan MRDEM30/);
    assert.match($('study-footprint').textContent,/MiB of uncompressed elevation at 30 m spacing/);
    assert.doesNotMatch($('study-footprint').textContent,/11\.722327/);
    assert.match($('study-dem-grid').textContent,/Already downloaded Mapterhorn grid/,'the existing grid is not claimed as the newly planned source');
    $('study-dem-source').value='mapterhorn';$('study-dem-source').onchange();
    assert.match($('study-footprint').textContent,/spacing and download size will be checked/);
    assert.equal(requests.filter(request=>request.body).length,0,'estimating never applies a source change');
  });
});

test('Automatic retains a known Queensland spacing only for its matching regional dataset',async()=>{
  const {studyAreaDraft}=await import('../tools/route-review/study-draft.mjs');
  const c={id:'hike',title:'Barney',kind:'endpoints',bounds:[151.99,-28.02,152.03,-27.99],
    endpoints:{start:route[0],end:route.at(-1)},source:{id:'qld',nativeSpacingMetres:1}};
  await withEditor(async({editor,$})=>{
    await editor.openArea(studyAreaDraft(c,[{id:'route',waypoints:[]}],null));
    assert.match($('study-footprint').textContent,/at 1 m spacing/);
    assert.equal($('study-dem-grid').hidden,true,'regional survey spacing is not labelled as a Mapterhorn tile grid');
    $('study-dem-source').value='mapterhorn';$('study-dem-source').onchange();
    assert.match($('study-footprint').textContent,/spacing and download size will be checked/);
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    assert.match($('study-footprint').textContent,/at 1 m spacing/);
    editor.changeBounds([137,-28.02,152.03,-27.99],{preview:true});
    assert.match($('study-dem-plan').textContent,/Mapterhorn/);
    assert.match($('study-footprint').textContent,/spacing and download size will be checked/);
  });
});

test('entering start and end coordinates commits points, previews their area and enables creation',async()=>{
  await withEditor(async({editor,finishPreflight,$,requests,previews})=>{
    await editor.open();
    const start=$('study-start'),end=$('study-end');
    start.value='-28.282362, 152.732902';start.onchange({target:start});
    assert.deepEqual(previews.at(-1).points,[[152.732902,-28.282362]]);
    assert.ok(previews.at(-1).options.bounds,'one committed point already has a proposed terrain area');
    assert.equal($('create-study').disabled,true,'an end is required');
    end.value='-28.236865, 152.652391';end.onchange({target:end});
    assert.equal($('study-dem-source').value,'mapterhorn');
    const expected=[[152.732902,-28.282362],[152.652391,-28.236865]];
    assert.deepEqual(previews.at(-1).points,expected);assert.equal($('study-error').hidden,true);
    assert.equal($('create-study').disabled,false);assert.doesNotMatch($('study-pick-help').textContent,/start A/);
    assert.equal(requests.filter(request=>request.body).length,0,'typing previews locally without starting a download');
    await finishPreflight();await $('study-form').onsubmit({preventDefault(){}});
    assert.deepEqual(requests.find(request=>request.body).body.endpoints,{start:expected[0],end:expected[1]});
  });
});

test('invalid coordinate commits keep the existing points and cannot create an incomplete study',async()=>{
  await withEditor(async({editor,$,previews})=>{
    await editor.open();
    const end=$('study-end');end.value='-28.236865, 152.652391';end.onchange({target:end});
    assert.match($('study-error').textContent,/start A first/);assert.equal($('create-study').disabled,true);
    const start=$('study-start');start.value='-28.282362, 152.732902';start.onchange({target:start});
    const before=structuredClone(previews.at(-1));
    start.value='-28.282362, not longitude';start.onchange({target:start});
    assert.match($('study-error').textContent,/decimal degrees/);assert.equal($('create-study').disabled,true);
    assert.deepEqual(previews.at(-1),before,'invalid text cannot alter the selected route or bounds');
  });
});

test('existing area expansion submits coverage without moving points, and reset uses the original route',async()=>{
  const {studyAreaDraft}=await import('../tools/route-review/study-draft.mjs');
  const c={id:'hike',title:'Existing',kind:'endpoints',bounds:[151.99,-28.02,152.03,-27.99],endpoints:{start:route[0],end:route.at(-1)}};
  const sections=[{id:'original',name:'Keep',notes:'Keep notes',waypoints:[{id:'same-id',point:route[1]}]}],before=JSON.stringify(sections);
  await withEditor(async({editor,finishPreflight,$,requests,previews})=>{
    await editor.openArea(studyAreaDraft(c,sections,null));editor.pick([154,-29]);
    const expanded=[151.95,-28.1,152.1,-27.9];editor.changeBounds(expanded);
    assert.deepEqual(previews.at(-1).points,route);assert.equal(JSON.stringify(sections),before);
    $('study-reset-bounds').onclick();assert.equal($('study-bounds-mode').value,'auto');assert.notDeepEqual(previews.at(-1).options.bounds,expanded);
    editor.changeBounds(expanded);await finishPreflight();await $('study-form').onsubmit({preventDefault(){}});
    const posted=requests.find(r=>r.body);
    assert.ok(posted.url.endsWith('/api/studies/coverage'));assert.deepEqual(posted.body.bounds,expanded);
    assert.deepEqual(posted.body.segments[0],{endpoints:c.endpoints,waypoints:[route[1]]});assert.equal(JSON.stringify(sections),before);
  });
});

test('area editing previews a waypoint beyond the old box, rolls back the draft on cancel, and applies once terrain is ready',async()=>{
  const {editableStudyArea}=await import('../tools/route-review/study-draft.mjs');
  const c={id:'hike',title:'Existing',kind:'endpoints',bounds:[151.99,-28.02,152.03,-27.99],endpoints:{start:route[0],end:route.at(-1)}};
  const sections=[{id:'current',waypoints:[{id:'stop',name:'Crossing',point:route[1]}]},
    {id:'untouched',waypoints:[{id:'other-stop',point:route[1]}]}];
  const before=JSON.stringify(sections),applied=[];
  const draft=()=>editableStudyArea(c,sections,null,'current',(section,edits)=>applied.push({section,edits}));
  await withEditor(async({editor,finishPreflight,$,requests,previews,setJob})=>{
    await editor.openArea(draft());
    editor.moveAreaWaypoint('stop',[152.04,-28]);
    assert.ok(previews.at(-1).options.bounds[2]>152.04,'live proposed east edge follows the waypoint');
    assert.deepEqual(previews.at(-1).options.areaWaypoints[0].point,[152.04,-28]);
    assert.deepEqual(previews.at(-1).options.bounds.slice(0,2),c.bounds.slice(0,2),'unrelated edges stay in place');
    editor.moveAreaWaypoint('stop',route[1]);
    assert.deepEqual(previews.at(-1).options.bounds,c.bounds,'moving back removes the temporary enlargement');
    editor.moveAreaWaypoint('stop',[152.04,-28]);await editor.close({cancelled:true});
    assert.equal(requests.filter(r=>r.body).length,0);assert.deepEqual(applied,[]);assert.equal(JSON.stringify(sections),before);
    await editor.openArea(draft());editor.moveAreaWaypoint('stop',[152.04,-28]);
    await finishPreflight();await $('study-form').onsubmit({preventDefault(){}});
    const posted=requests.find(r=>r.body).body;
    assert.ok(posted.bounds[2]>152.04);
    assert.deepEqual(posted.segments.map(s=>s.waypoints),[[[152.04,-28]],[route[1]]]);
    assert.equal(JSON.stringify(sections),before);assert.deepEqual(applied,[],'not committed while terrain is queued');
    setJob({id:'job-new',caseId:c.id,mode:'coverage',state:'ready',requestFingerprint:'current'});
    await editor.start();
    assert.equal(applied.length,1);
    assert.equal(applied[0].section,'current');
    assert.deepEqual(applied[0].edits.get('stop'),{id:'stop',name:'Crossing',point:[152.04,-28],positionMode:'free'});
  });
});

test('editing a snapped waypoint keeps its GPX branch and does not rebuild the recorded line as it moves',async()=>{
  const {editableStudyArea}=await import('../tools/route-review/study-draft.mjs');
  const c={id:'c',title:'Trail',bounds:[150,-30,154,-26]};
  const recording={points:[[152,-28],[152.1,-28],[152.3,-28],[152.4,-28]],gaps:[{afterIndex:1}]};
  const sections=[{id:'one',start:0,end:3,waypoints:[{id:'w',point:[152.05,-28],positionMode:'gpx',gpxAnchor:{afterIndex:0,fraction:.5}}]}];
  const draft=editableStudyArea(c,sections,recording,'one',()=>{});
  const next=draft.moveWaypoint('w',[152.36,-28.01]);
  assert.equal(next.parts,draft.parts);assert.equal(next.points,draft.points);
  assert.deepEqual(next.waypoints[0].point,[152.36,-28]);
  assert.equal(next.waypoints[0].gpxAnchor.afterIndex,2);
  assert.equal(sections[0].waypoints[0].gpxAnchor.afterIndex,0);
});

for(const [current,next,source]of [['auto','mapterhorn','regional'],['mapterhorn','auto','mapterhorn'],[undefined,'auto','mapterhorn']])
test(`existing study switches ${current||'legacy Mapterhorn'} to ${next} without changing its routes or area`,async()=>{
  const {studyAreaDraft}=await import('../tools/route-review/study-draft.mjs');
  const c={id:'hike',title:'Existing',kind:'endpoints',bounds:[151.99,-28.02,152.03,-27.99],
    endpoints:{start:route[0],end:route.at(-1)},source:{id:source},...(current?{demSource:current}:{})};
  const sections=[{id:'original',name:'Keep',notes:'Keep notes',waypoints:[{id:'same-id',point:route[1]}]}],before=JSON.stringify({c,sections});
  await withEditor(async({editor,finishPreflight,$,requests,setJob,preparations})=>{
    await editor.openArea(studyAreaDraft(c,sections,null));
    assert.equal($('study-dem-source').value,current||'mapterhorn');
    $('study-dem-source').value=next;$('study-dem-source').onchange();
    await finishPreflight();await $('study-form').onsubmit({preventDefault(){}});
    const posted=requests.find(r=>r.body);
    assert.ok(posted.url.endsWith('/api/studies/coverage'));
    assert.equal(posted.body.caseId,'hike');assert.equal(posted.body.demSource,next);
    assert.deepEqual(posted.body.bounds,c.bounds);
    assert.deepEqual(posted.body.segments,[{endpoints:c.endpoints,waypoints:[route[1]]}]);
    assert.equal(JSON.stringify({c,sections}),before);
    const chunks=[{id:0,bounds:[...c.bounds],state:'downloading'}];
    setJob({id:'job-new',caseId:'hike',mode:'coverage',state:'running',phase:'download',chunks});
    await editor.start();assert.deepEqual(preparations.at(-1).chunks,chunks,'source replacement forwards the active download footprint to the map');
  });
});

test('a failed recording can change only its area and retain the original GPX without another file upload',async()=>{
  await withEditor(async({editor,finishPreflight,$,requests,previews})=>{
    await editor.open({kind:'recording',title:'Saved GPX',recording:{points:route,gaps:[]},marginMetres:500},'failed-gpx');
    assert.equal($('study-gpx').required,false);assert.equal($('study-recording-kept').hidden,false);
    editor.changeBounds([151.9,-28.1,152.1,-27.9]);await finishPreflight();await $('study-form').onsubmit({preventDefault(){}});
    const posted=requests.find(r=>r.body);
    assert.ok(posted.url.endsWith('/failed-gpx/revise'));assert.deepEqual(posted.body,{bounds:[151.9,-28.1,152.1,-27.9],marginMetres:500,demSource:'auto'});
    assert.deepEqual(previews.at(-1).points,route);assert.equal(posted.body.gpx,undefined);
  });
});

test('invalid manual bounds cannot submit the old box silently',async()=>{
  await withEditor(async({editor,$,requests})=>{
    await editor.open();editor.pick(route[0]);editor.pick(route.at(-1));
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    editor.changeBounds([152.005,-28.02,152.03,-27.9]);
    assert.equal($('create-study').disabled,true);await $('study-form').onsubmit({preventDefault(){}});
    assert.equal(requests.filter(r=>r.body).length,0);
    $('study-reset-bounds').onclick();assert.equal($('study-dem-source').disabled,false);assert.equal($('study-dem-source').value,'auto');
    $('study-dem-source').value='mapterhorn';$('study-dem-source').onchange();assert.equal($('create-study').disabled,false);
  });
});

test('normal routing updates the exterior with the painted map frame and avoids redundant filter changes',async t=>{
  const {createStudyMap}=await import('../tools/route-review/study-map.mjs');
  const original=global.document,children=[],events={};let offset=0,writes=0,clipPath='';
  global.document={createElement:()=>({style:{get clipPath(){return clipPath;},set clipPath(value){clipPath=value;writes++;}},classList:{toggle(){}},setAttribute(){}})};
  t.after(()=>{global.document=original;});
  const container={clientWidth:800,clientHeight:600,append:el=>children.push(el)};
  const map={on:(event,fn)=>events[event]=fn,getContainer:()=>container,project:([x,y])=>({x:x*10+offset,y:y*10})};
  const controller=createStudyMap({map});controller.setOutside([1,2,3,4],true);
  assert.equal(children.length,1);assert.equal(children[0].hidden,false);const initial=children[0].style.clipPath;
  offset=25;events.move?.();assert.equal(children[0].style.clipPath,initial,'a camera event cannot move the mask ahead of the canvas');
  events.render();assert.notEqual(children[0].style.clipPath,initial);assert.equal(children.length,1);
  const unchanged=writes;events.render();events.render();assert.equal(writes,unchanged,'tile-only frames do not reapply the same backdrop clip');
  controller.setOutside([-100,-80,100,80],true);assert.equal(children[0].hidden,true,'entirely covered viewport has no backdrop filter');assert.equal(clipPath,'');
  controller.setOutside([100,2,120,4],true);assert.equal(children[0].hidden,false);assert.equal(clipPath,'inset(0)','leaving terrain restores a bounded full-viewport mask');
  controller.setOutside([1,2,3,4],false);assert.equal(children[0].hidden,true);
  controller.setOutside(null,true);assert.equal(children[0].hidden,true,'no stale mask when a study is deselected');
});

test('new study clears the old shading immediately and waits for A and B, while cancellation restores it',async t=>{
  const {createStudyMap}=await import('../tools/route-review/study-map.mjs');
  const original=global.document,children=[],events={};let loaded;
  global.document={createElement:()=>({style:{},classList:{toggle(){}},setAttribute(){},addEventListener(){}})};
  t.after(()=>{global.document=original;});
  const container={clientWidth:800,clientHeight:600,append:el=>children.push(el)};
  const style={version:8,sources:{},layers:[]},canvas={style:{}};
  const map={on:(event,fn)=>events[event]=fn,once:(_event,fn)=>{loaded=fn;},setStyle(){},getStyle:()=>style,
    getContainer:()=>container,project:([x,y])=>({x:x*10,y:y*10}),getCenter:()=>({lng:10,lat:20}),getZoom:()=>10,
    getCanvas:()=>canvas,getSource:()=>null,jumpTo(){}};
  class Marker {setLngLat(){return this;}addTo(){return this;}on(){return this;}remove(){}}
  const controller=createStudyMap({map,Marker,onError:error=>assert.fail(error)});
  controller.setOutside([1,2,3,4],true);const exterior=children[0],oldClip=exterior.style.clipPath;
  assert.equal(exterior.hidden,false);
  const starting=controller.begin(false);
  assert.equal(exterior.hidden,true,'clear the old mask before waiting for style loading');
  loaded();await starting;
  const options={greyOutside:true,bounds:[10,20,30,40]};
  controller.update([[11,21]],options);events.render();assert.equal(exterior.hidden,true,'one point must not grey the rest of the map');
  controller.setOutside([1,2,3,4],true);assert.equal(exterior.hidden,true,'ordinary display updates cannot reinstate the old mask');
  controller.update([[11,21],[29,39]],options);assert.equal(exterior.hidden,false);assert.notEqual(exterior.style.clipPath,oldClip);
  controller.update([[11,21]],options);assert.equal(exterior.hidden,true,'undoing B removes the mask again');
  controller.update([],{...options,areaOnly:true});assert.equal(exterior.hidden,false,'editing an existing terrain area needs no new anchors');
  const closing=controller.end();assert.equal(exterior.hidden,false);assert.equal(exterior.style.clipPath,oldClip);loaded();await closing;
});


test('an elevation selection clears when resizing leaves its configured regional coverage',async()=>{
  await withEditor(async({editor,$,finishPreflight,requests})=>{
    await editor.open();editor.pick([152,-28]);editor.pick([152.1,-27.9]);
    $('study-dem-source').value='auto';$('study-dem-source').onchange();
    assert.equal($('create-study').disabled,true,'Automatic checks regional coverage first');
    await $('study-form').onsubmit({preventDefault(){}});
    assert.equal(requests.filter(request=>request.body).length,0,'pending preflight cannot be bypassed');
    await finishPreflight();assert.equal($('create-study').disabled,false);
    editor.changeBounds([137,-28.1,152.2,-27.8]);
    assert.equal($('study-dem-source').value,'');assert.equal($('study-dem-source').disabled,true);
    assert.equal($('create-study').disabled,true);assert.match($('study-dem-plan').textContent,/No downloadable/);
    $('study-reset-bounds').onclick();assert.equal($('study-dem-source').disabled,false);
    assert.equal($('study-dem-source').value,'auto','the only available source is selected when the bounds are valid again');
    assert.equal($('create-study').disabled,true,'the restored area requires a fresh coverage check');
  },{providers:['qld']});
});

test('an imported GPX enables elevation choices from its route bounds without clicking A and B',async()=>{
  const savedParser=global.DOMParser;
  const points=[[-126.33,52.1],[-126.32,52.11]];
  global.DOMParser=class {parseFromString(){return {documentElement:{localName:'gpx'},querySelector:()=>null,getElementsByTagNameNS:()=>[{getElementsByTagNameNS:()=>points.map(([lon,lat])=>({getAttribute:key=>key==='lon'?String(lon):String(lat)}))}]};}};
  try{await withEditor(async({editor,$})=>{
    await editor.open();$('study-kind-recording').onclick();assert.equal($('study-dem-source').disabled,true);
    $('study-gpx').files=[{name:'Track.gpx',size:20,text:async()=>'<gpx></gpx>'}];await $('study-gpx').onchange();
    assert.equal($('study-dem-source').disabled,false);
    assert.deepEqual($('study-dem-links').children.slice(1).map(row=>row.children[0].textContent),['NRCan MRDEM30','Mapterhorn']);
    $('study-dem-source').value='auto';$('study-dem-source').onchange();assert.equal($('create-study').disabled,false);
  });}finally{if(savedParser===undefined)delete global.DOMParser;else global.DOMParser=savedParser;}
});


test('dragging an endpoint previews the new box with its original edge clearance until Apply',async()=>{
  const {editableStudyArea}=await import('../tools/route-review/study-draft.mjs');
  const c={id:'hike',title:'Existing',kind:'endpoints',bounds:[151.9,-28.2,152.2,-27.8],
    requestedBounds:[151.99,-28.02,152.03,-27.99],endpoints:{start:[152,-28],end:[152.02,-28]}};
  const s={id:'route',waypoints:[]},saved=[];
  const draft=()=>editableStudyArea(c,[s],null,'route',(...values)=>saved.push(values));
  await withEditor(async({editor,finishPreflight,$,requests,previews,setJob})=>{
    await editor.openArea(draft());assert.deepEqual(previews.at(-1).options.bounds,c.requestedBounds);
    editor.moveAreaEndpoint('end',[152.06,-28]);
    const preview=previews.at(-1).options;
    assert.deepEqual(preview.areaEndpoints.end,[152.06,-28]);
    assert.ok(Math.abs(preview.bounds[2]-152.07)<1e-10,'keeps 0.01 degrees to the east');
    assert.deepEqual([preview.bounds[0],preview.bounds[1],preview.bounds[3]],[151.99,-28.02,-27.99]);
    editor.moveAreaEndpoint('end',c.endpoints.end);assert.deepEqual(previews.at(-1).options.bounds,c.requestedBounds);
    editor.moveAreaEndpoint('end',[152.06,-28]);await editor.close({cancelled:true});
    assert.equal(requests.filter(r=>r.body).length,0);assert.deepEqual(saved,[]);
    await editor.openArea(draft());editor.moveAreaEndpoint('end',[152.06,-28]);
    await finishPreflight();await $('study-form').onsubmit({preventDefault(){}});
    assert.deepEqual(requests.find(r=>r.body).body.segments[0].endpoints.end,[152.06,-28]);assert.deepEqual(saved,[]);
    setJob({id:'job-new',caseId:c.id,mode:'coverage',state:'ready',requestFingerprint:'current'});
    await editor.start();assert.deepEqual(saved[0][2].end,[152.06,-28]);
  });
});

test('normal outline follows a changed requested area without replacing the map style',async()=>{
  const {displayedStudyBounds}=await boundsModule;
  const {createStudyMap}=await import('../tools/route-review/study-map.mjs');
  const writes=[],source={setData:data=>writes.push(data)},map={on(){},getSource:id=>id==='boundary'?source:null};
  const view=createStudyMap({map});
  const study={bounds:[151,-29,154,-27],requestedBounds:[152,-28.5,153,-27.5]};
  view.setOutside(displayedStudyBounds(study),false);
  view.setOutside(displayedStudyBounds(study),true);
  view.setOutside(displayedStudyBounds({...study,requestedBounds:[152,-28.5,153.5,-27.5]}),true);
  assert.deepEqual(writes.map(w=>w.features[0].geometry.coordinates[0][2]),[[153,-27.5],[153.5,-27.5]]);
});


test('the styled study dialog accepts only its affirmative action and resets on reopen',async()=>{
  const {confirmStudyAction}=await import('../tools/route-review/studies.mjs');
  class Dialog extends EventTarget {
    fields=new Map();open=false;returnValue='';danger=false;
    querySelector(id){if(!this.fields.has(id))this.fields.set(id,{});return this.fields.get(id);}
    showModal(){this.open=true;}
    toggleAttribute(name,value){assert.equal(name,'data-danger');this.danger=value;}
    dismiss(result=this.returnValue){this.open=false;this.returnValue=result;this.dispatchEvent(new Event('close'));}
  }
  const dialog=new Dialog(),request={title:'Expand the terrain area?',message:'Download missing terrain.',action:'Expand & move'};
  let pending=confirmStudyAction(dialog,request);
  assert.equal(dialog.open,true);
  assert.equal(dialog.querySelector('#study-confirmation-title').textContent,request.title);
  assert.equal(dialog.querySelector('#study-confirmation-accept').textContent,request.action);
  assert.equal(await confirmStudyAction(dialog,request),false,'a second action cannot replace an open confirmation');
  dialog.dismiss('accept');assert.equal(await pending,true);
  pending=confirmStudyAction(dialog,{...request,danger:true});
  assert.equal(dialog.danger,true);dialog.dismiss();assert.equal(await pending,false,'Escape cannot reuse a prior acceptance');
  pending=confirmStudyAction(dialog,request);
  dialog.dismiss('cancel');assert.equal(await pending,false);
});
