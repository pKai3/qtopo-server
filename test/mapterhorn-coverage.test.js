const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createMapterhornCoverage,plannedMapterhornGrid,coverageWindow,parseBounds}=require('../lib/mapterhorn-coverage');
const feature=(id,[w,s,e,n])=>({properties:{source:id},geometry:{type:'Polygon',coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]}});
const catalog=[
  {source:'glo30',name:'Copernicus DEM',resolution:30},
  {source:'qld5',name:'Survey A',producer:'Geoscience Australia',resolution:5},
  {source:'qld1',name:'Survey B',resolution:1},
];
test('coverage intersects and de-duplicates overlapping source footprints and tile buffers',async()=>{
  const bounds=[151.98,-28.01,152.025,-27.98];
  const tiles=coverageWindow(bounds); assert.ok(tiles.length>1&&tiles.length<=16);
  const reads=[];
  const coverage=createMapterhornCoverage({fetchImpl:async url=>{
    reads.push(url);
    return url.endsWith('attribution.json')?new Response(JSON.stringify(catalog)):new Response(new Uint8Array([42]));
  },decode:async()=>[
    feature('glo30',bounds),feature('qld5',[bounds[0],bounds[1],152,bounds[3]]),
    feature('qld1',[151.99,bounds[1],152.01,bounds[3]]),feature('elsewhere',[100,0,110,5]),
  ]});
  const result=await coverage(bounds);
  assert.deepEqual(result.sources.map(r=>[r.id,r.resolutionMetres]),[['qld1',1],['qld5',5],['glo30',30]]);
  assert.ok(Math.abs(result.sources[0].percent-100*0.02/0.045)<1e-6);
  assert.ok(Math.abs(result.sources[1].percent-100*0.02/0.045)<1e-6);
  assert.ok(Math.abs(result.finerPercent-100*0.03/0.045)<1e-6,'union is not the sum');
  assert.equal(result.grid.zoom,15);
  assert.ok(result.grid.spacingMetres>2&&result.grid.spacingMetres<2.2);
  assert.equal(reads.length,tiles.length+1);
  assert.deepEqual(await coverage(bounds.join(',')),result);
  assert.equal(reads.length,tiles.length+1,'subsequent queries reuse the public metadata and tile cache');
});
test('very large and invalid areas cannot trigger unbounded coverage or terrain reads',async()=>{
  assert.ok(coverageWindow([-180,-85,180,85]).length<=16);
  assert.ok(plannedMapterhornGrid([-180,-85,180,85]).zoom<=4);
  for(const invalid of [null,'152,-28,,9',[180,0,-180,1],[0,-86,1,0]])
    assert.throws(()=>parseBounds(invalid),RangeError);
  let tryCount=0;
  const coverage=createMapterhornCoverage({fetchImpl:async url=>{
    if(url.endsWith('attribution.json'))return new Response(JSON.stringify(catalog));
    if(!tryCount++)return new Response(null,{status:503});
    return new Response(null,{status:204});
  }});
  await assert.rejects(coverage([152,-28,152.001,-27.999]),/unavailable/);
  const recovered=await coverage([152,-28,152.001,-27.999]);
  assert.deepEqual(recovered.sources,[]);
});
test('coverage summary distinguishes overlapping source grids and planned downloaded spacing',async()=>{
  const {mapterhornCoverageURL,mapterhornCoverageSummary}=await import('../tools/route-review/study-elevation.mjs');
  const bounds=[152,-28,152.1,-27.9];
  const url=new URL(mapterhornCoverageURL(bounds));
  assert.equal(url.origin,'https://mapterhorn.com');
  assert.deepEqual(url.searchParams.get('bbox').split(',').map(Number),bounds);
  assert.equal(new URL(mapterhornCoverageURL(null)).search,'');
  const shown=mapterhornCoverageSummary({finerPercent:75,grid:{zoom:15,spacingMetres:2.11},sources:[
    {id:'glo30',name:'baseline',resolutionMetres:30,percent:100},
    {id:'qld5',name:'local',producer:'GA',resolutionMetres:5,percent:75},
    {id:'qld1',name:'local',resolutionMetres:null,percent:0.3},
  ]});
  assert.equal(shown.sourceRows.length,2);
  assert.match(shown.sourceRows[0].detail,/5 m source grid.*75%/);
  assert.match(shown.sourceRows[1].detail,/not published.*<1%/);
  assert.equal(shown.fallback,'Copernicus GLO-30 · 25% fallback');
  assert.equal(mapterhornCoverageSummary({finerPercent:0}).fallback,'Copernicus GLO-30');
  assert.match(shown.estimate,/Routing tile grid: about 2[.,]11 m.*zoom 15/);
});

test('the routing server exposes a read-only bounds lookup with actionable provider errors',async t=>{
  const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
  const {once}=require('node:events'),{createReviewServer}=require('../scripts/route-review-server');
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-coverage-test-'));
  let offline=false;
  const server=createReviewServer({dataDir,initializeEmpty:true,coverageFetch:async url=>{
    if(url.endsWith('attribution.json'))return new Response(JSON.stringify(catalog));
    return new Response(null,{status:offline?503:204});
  }});
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await fs.rm(dataDir,{recursive:true,force:true});});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/terrain/mapterhorn-coverage';
  const ready=await fetch(base+'?bounds=152,-28,152.001,-27.999');
  assert.equal(ready.status,200);assert.equal((await ready.json()).finerPercent,0);
  assert.equal((await fetch(base)).status,400);
  assert.equal((await fetch(base,{method:'POST'})).status,405);
  offline=true;
  const unavailable=await fetch(base+'?bounds=150,-24,150.001,-23.999');
  assert.equal(unavailable.status,502);assert.match((await unavailable.json()).error,/Open the coverage map or retry/);
});

test('the picker previews the chosen area, discards stale view results, and keeps Prepare usable on provider failure',async()=>{
  const {createStudyEditor}=await import('../tools/route-review/studies.mjs');
  const saved={document:global.document,fetch:global.fetch,setTimeout:global.setTimeout,clearTimeout:global.clearTimeout};
  const elements=new Map(),timers=new Map(),lookups=[],previewLayers=[];let timer=0;
  function element(){return {
    dataset:{},children:[],value:'',checked:false,files:[],append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=children;},setAttribute(){},focus(){},reset(){},
  };}
  const $=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
  global.document={getElementById:$,createElement:element,createTextNode:textContent=>({textContent})};
  global.setTimeout=(callback,delay)=>{const id=++timer;timers.set(id,{callback,delay});return id;};
  global.clearTimeout=id=>timers.delete(id);
  global.fetch=async(url,options)=>{
    if(url.includes('/mapterhorn-coverage?'))return new Promise(resolve=>lookups.push({url,signal:options.signal,resolve}));
    return {ok:true,json:async()=>({enabled:true,supportedFetchProviders:['mapterhorn'],jobs:[]})};
  };
  async function lookup() {
    const entry=[...timers.entries()].find(([,job])=>job.delay===250);
    assert.ok(entry,'coverage lookup is debounced');
    timers.delete(entry[0]);
    return {completion:entry[1].callback(),...lookups.at(-1)};
  }
  try {
    $('study-mapterhorn-preview').hidden=true;
    const editor=createStudyEditor({onReady(){},onTerrainCoverage:provider=>previewLayers.push(provider)});
    await editor.start();await editor.open();
    assert.equal(previewLayers.at(-1),null,'coverage starts off');
    $('study-coverage-visible').checked=true;$('study-coverage-visible').onchange();
    assert.equal(previewLayers.at(-1),'mapterhorn','coverage can be enabled before placing A or B');
    assert.equal($('study-mapterhorn-preview').hidden,true,'no area summary without route bounds');
    $('study-coverage-visible').checked=false;$('study-coverage-visible').onchange();
    editor.pick([152,-28]);editor.pick([152.01,-27.99]);
    assert.equal($('study-dem-source').value,'mapterhorn');
    assert.equal($('study-mapterhorn-preview').hidden,true,'placing B leaves optional coverage off');
    assert.equal(previewLayers.at(-1),null,'placing B does not enable the map overlay');
    $('study-coverage-visible').checked=true;$('study-coverage-visible').onchange();
    assert.equal($('study-mapterhorn-preview').hidden,false,'enabling coverage starts the area summary');
    assert.equal(previewLayers.at(-1),'mapterhorn','the map receives only a provider, not route-box polygons');
    const first=await lookup();
    assert.equal(new URL(first.url,'https://localhost').searchParams.has('map'),false,'the area summary does not request map geometry');
    const bounds=[151.99,-28.01,152.02,-27.98];editor.changeBounds(bounds,{preview:true});
    const second=await lookup();
    assert.equal(first.signal.aborted,true);
    assert.deepEqual(new URL($('study-mapterhorn-coverage-link').href).searchParams.get('bbox').split(',').map(Number),bounds);
    first.resolve({ok:true,json:async()=>({sources:[],finerPercent:100})});await first.completion;
    assert.match($('study-mapterhorn-coverage-status').textContent,/Checking/);
    second.resolve({ok:false});await second.completion;
    assert.equal($('create-study').disabled,false);
    assert.equal($('study-mapterhorn-coverage-retry').hidden,false);
    $('study-mapterhorn-coverage-retry').onclick();
    const third=await lookup();third.resolve({ok:true,json:async()=>({sources:[],finerPercent:0,grid:{zoom:14,spacingMetres:4.2}})});
    await third.completion;
    assert.equal($('study-mapterhorn-coverage-status').textContent,'Copernicus GLO-30');
    assert.match($('study-mapterhorn-coverage-grid').textContent,/4[.,]2 m.*Vertical accuracy/);
    assert.equal($('study-mapterhorn-coverage-retry').hidden,true);
  } finally {
    for(const [key,value] of Object.entries(saved))if(value===undefined)delete global[key];else global[key]=value;
  }
});
