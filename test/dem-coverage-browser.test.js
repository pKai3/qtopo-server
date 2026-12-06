const assert=require('node:assert/strict');
const test=require('node:test');

test('DEM coverage viewport clips local feeds and splits dateline views',async()=>{
  const {coverageViewportWindows,coverageLegendRows,uncoveredCoverageWindows,mapterhornViewportDetail,coverageDetail}=await import('../tools/route-review/dem-coverage-browser.mjs');
  const global={id:'mapterhorn',bounds:[-180,-85,180,85]};
  assert.deepEqual(coverageViewportWindows([170,-40,190,-30],global),[[170,-40,180,-30],[-180,-40,-170,-30]]);
  assert.deepEqual(coverageViewportWindows([-186,-91,-175,-80],global),[[174,-85.051128,180,-80],[-180,-85.051128,-175,-80]]);
  const qld={id:'qld',bounds:[130,-32,164,-8]};
  assert.deepEqual(coverageViewportWindows([120,-35,150,-20],qld),[[130,-32,150,-20]]);
  assert.deepEqual(coverageViewportWindows([-137,48,-123,59],qld),[]);
  assert.deepEqual(coverageViewportWindows([151,-28,152,-27],qld,1.5),[[150.75,-28.25,152.25,-26.75]]);
  assert.deepEqual(coverageViewportWindows([130,-32,131,-31],qld,1.5),[[130,-32,131.25,-30.75]]);
  assert.deepEqual(coverageViewportWindows([178,-40,180,-38],global,1.5),[[177.5,-40.5,180,-37.5],[-180,-40.5,-179.5,-37.5]]);
  assert.deepEqual(uncoveredCoverageWindows([[0,0,2,1]],[[0,0,1,1],[1,0,2,1]]),[]);
  assert.deepEqual(uncoveredCoverageWindows([[0,0,3,1]],[[0,0,1,1],[2,0,3,1]]),[[1,0,2,1]]);
  const {coverageWindow}=require('../lib/mapterhorn-coverage');
  for(const bounds of [[-180,-85,180,85],[-152,40,-110,63],[-132,52,-121,57],[-128,54,-127,55]]){
    assert.equal(mapterhornViewportDetail([bounds]),coverageWindow(bounds)[0].z);
  }
  for(const provider of ['qld','nsw','canada-hrdem']){
    assert.equal(coverageDetail(provider,[[0,0,1,1]],true),'overview');
    assert.notEqual(coverageDetail(provider,[[0,0,1,1]],false),coverageDetail(provider,[[0,0,.1,.1]],false));
  }
  assert.equal(coverageDetail('canada-mrdem-30',[[0,0,1,1]],false),
    coverageDetail('canada-mrdem-30',[[0,0,.1,.1]],false),'the published catalogue has no finer detail');
  const fine={id:'hrdem',resolutionMetres:2},base={id:'glo30',resolutionMetres:30};
  assert.deepEqual(coverageLegendRows([{sources:[base,fine]},{sources:[fine]}]),[fine,base]);
});

test('coverage browser follows the map and shares its cache with the terrain editor',async()=>{
  const {attachDEMCoverageBrowser}=await import('../tools/route-review/dem-coverage-browser.mjs');
  const node=()=>({
    children:[],value:'',style:{setProperty(){}},classList:{toggle(){}},hidden:true,
    events:{},addEventListener(key,fn){this.events[key]=fn;},removeEventListener(key){delete this.events[key];},
    append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;},setAttribute(){},
  });
  const doc={createElement:node,createTextNode:text=>text},container={...node(),ownerDocument:doc},
    providerSelect=node(),status=node(),legend=node(),sourceLink=node(),retry=node();
  const draftView={container:node(),status:node(),retry:node()};
  let viewport=[151,-28,152,-27],source,suspended=false,redraws=0,hold=null,draftProvider=null;
  const events={},layers=[],calls=[];
  const map={
    on(name,fn){events[name]=fn;},off(name){delete events[name];},getSource:()=>source,
    getStyle:()=>({version:8}),getLayersOrder:()=>['places'],getLayer:()=>({type:'symbol'}),
    getBounds:()=>({getWest:()=>viewport[0],getSouth:()=>viewport[1],getEast:()=>viewport[2],getNorth:()=>viewport[3]}),
    addSource(id,value){source={data:value.data,setData(data){redraws++;this.data=data;}};},
    addLayer(layer,before){layers.push([layer.id,before]);},
  };
  const feature={type:'Feature',geometry:{type:'MultiPolygon',coordinates:[]},properties:{spacing:30}};
  const mounted=attachDEMCoverageBrowser(map,{container,providerSelect,status,legend,sourceLink,retry,
    isSuspended:()=>suspended,draftView,draftProvider:()=>draftProvider,fetchImpl:async url=>{
      calls.push(url);
      if(hold)await hold;
      return new Response(JSON.stringify({map:{features:[feature]},sources:[{id:'glo30',name:'Long label',resolutionMetres:30}]}));
    }});
  const settled=()=>new Promise(resolve=>setTimeout(resolve,240));
  events.moveend();assert.equal(calls.length,0);
  providerSelect.value='mapterhorn';providerSelect.events.change();await settled();
  assert.match(calls[0],/\/api\/terrain\/mapterhorn-coverage\?.*map=1/);
  assert.deepEqual(source.data.features,[feature]);assert.equal(legend.children[0].children[1],'Copernicus GLO-30');
  assert.deepEqual(layers,[['dem-coverage-browser-fill','places'],['dem-coverage-browser-outline','places']]);
  assert.equal(new URL(calls[0],'http://localhost').searchParams.get('bounds'),'150.5,-28.5,152.5,-26.5');
  const beforePan=redraws;
  viewport=[151.2,-28,152.2,-27];events.moveend();await settled();
  assert.equal(redraws,beforePan,'do not ask MapLibre to redraw identical cached polygons');
  assert.equal(calls.length,1,'a small pan stays inside the preloaded margin');
  draftProvider='mapterhorn';suspended=true;mounted.sync();
  assert.equal(status.hidden,true);assert.equal(draftView.status.hidden,false);
  assert.equal(calls.length,1,'switching to the draft shares the visible map coverage cache');
  viewport=[152,-28,153,-27];events.moveend();await settled();assert.equal(calls.length,2);
  assert.match(draftView.status.textContent,/Published source footprints/);
  draftProvider='';mounted.sync();
  assert.equal(source.data.features.length,0,'the draft checkbox independently turns off coverage');
  draftProvider=null;mounted.sync();
  assert.equal(source.data.features.length,0,'preparation hides both controls and polygons');
  assert.equal(providerSelect.value,'mapterhorn','the normal map selection is retained');
  assert.equal(new URL(calls[1],'http://localhost').searchParams.get('bounds'),'152.5,-28.5,153.5,-26.5');
  suspended=true;mounted.sync();assert.equal(source.data.features.length,0);assert.equal(status.hidden,true);
  suspended=false;mounted.sync();
  assert.equal(source.data.features.length,2,'cached polygons from both strips draw synchronously after leaving terrain edit');
  await settled();assert.equal(calls.length,2,'reopening a cached viewport does not fetch');
  viewport=[152.1,-27.9,152.9,-27.1];events.moveend();await settled();
  assert.equal(calls.length,2,'a window entirely inside a cached view needs no request');
  viewport=[151,-28,152,-27];events.moveend();
  assert.ok(source.data.features.length,'returning to a previous viewport draws immediately');
  source=null;events['style.load']();assert.ok(source.data.features.length);
  const countBeforeZoom=calls.length;
  viewport=[-153,40,-103,64];events.moveend();await settled();
  assert.equal(calls.length,countBeforeZoom+1,'load a generalized Mapterhorn view');
  viewport=[-128,54,-127,55];events.moveend();
  assert.ok(source.data.features.length,'show the cached overview while loading more detail');
  await settled();
  assert.equal(calls.length,countBeforeZoom+2,'a covering low-detail cache entry cannot suppress a finer request');
  assert.match(decodeURIComponent(calls.at(-1)),/bounds=-128.5,53.5,-126.5,55.5/);
  viewport=[-153,40,-103,64];events.moveend();await settled();
  viewport=[-128,54,-127,55];events.moveend();await settled();
  assert.equal(calls.length,countBeforeZoom+2,'both detail levels remain reusable');
  for(const provider of ['qld','nsw','canada-hrdem']){
    viewport=provider==='canada-hrdem'?[-139,46,-115,53]:[145,-34,154,-26];providerSelect.value=provider;providerSelect.events.change();await settled();
    const lookup=()=>new URL(calls.at(-1),'http://localhost').searchParams;
    assert.equal(lookup().get('provider'),provider);
    assert.equal(lookup().get('overview'),'1');
    const count=calls.length;
    viewport=provider==='canada-hrdem'?[-137,46,-113,53]:[146,-34,155,-26];events.moveend();await settled();
    assert.equal(calls.length,count,'panning reuses statewide overview');
    viewport=provider==='qld'?[151,-28,152,-27]:provider==='nsw'?[151,-34,152,-33]:[-125,49,-124,50];events.moveend();await settled();
    assert.equal(lookup().get('overview'),null,'zooming in requests detailed footprints');
    const detailedViewport=viewport, detailCount=calls.length;
    const [w,s]=viewport;viewport=[w+.45,s+.45,w+.55,s+.55];events.moveend();await settled();
    assert.equal(calls.length,detailCount+1,`${provider} refreshes generalized detailed polygons at a closer zoom`);
    viewport=detailedViewport;events.moveend();await settled();
    assert.equal(calls.length,detailCount+1,'the wider detailed view is still cached');
  }
  providerSelect.value='';providerSelect.events.change();assert.deepEqual(source.data.features,[]);
  const count=calls.length;
  providerSelect.value='canada-hrdem';providerSelect.events.change();
  assert.deepEqual(source.data.features,[feature],'switching the provider back on draws its own cached polygons immediately');
  await settled();assert.equal(calls.length,count);
  let release;hold=new Promise(resolve=>{release=resolve;});
  viewport=[-122,49,-121,50];events.move();await settled();
  assert.equal(calls.length,count+1,'requests start while the map is moving, without moveend');
  for(const x of [-121,-120,-119]){
    viewport=[x,49,x+1,50];events.move();
  }
  await settled();assert.equal(calls.length,count+1,'movement queues no extra request while a batch is in flight');
  hold=null;release();await settled();
  assert.equal(calls.length,count+2,'only the newest viewport is requested after completion');
  assert.match(decodeURIComponent(calls.at(-1)),/bounds=-119.5,48.5,-117.5,50.5/);
  events.remove();assert.deepEqual(events,{});
});

test('draft coverage stays above the grey wash but below routes and labels',async()=>{
  const {coverageBeforeLayer,DEM_COVERAGE_FILL,STUDY_EXTERIOR_LAYER}=await import('../tools/route-review/dem-coverage-browser.mjs');
  const {createStudyMap}=await import('../tools/route-review/study-map.mjs');
  const previous=global.document;
  const exterior={style:{},classList:{toggle(){}},setAttribute(){}};
  global.document={createElement:()=>exterior};
  try {
    let layers=[{id:'land',type:'fill'},{id:DEM_COVERAGE_FILL,type:'fill'},{id:'track',source:'study-draft',type:'line'},{id:'places',type:'symbol'}];
    const sources=new Map(),settings=new Map();
    const map={
      on(){},getStyle:()=>({layers}),getLayersOrder:()=>layers.map(layer=>layer.id),getLayer:id=>layers.find(layer=>layer.id===id),
      getSource:id=>sources.get(id),addSource(id){sources.set(id,{setData(){}});},
      getLayoutProperty:id=>settings.get(id),setLayoutProperty(id,_,value){settings.set(id,value);},
      addLayer(layer,before){if(before)layers.splice(layers.findIndex(row=>row.id===before),0,layer);else layers.push(layer);},
      moveLayer(id,before){const index=layers.findIndex(row=>row.id===id);const layer=layers.splice(index,1)[0];this.addLayer(layer,before);},
      getCanvas:()=>({style:{}}),getContainer:()=>({append(){},clientWidth:100,clientHeight:100}),
      project:([lon,lat])=>({x:(lon-151)*50,y:(-27-lat)*50}),
    };
    assert.equal(coverageBeforeLayer(map),'track');
    const study=createStudyMap({map,Marker:class{}});
    study.setOutside([151.2,-28.8,152.7,-27.2],true);
    assert.equal(exterior.hidden,false,'without coverage use the true grayscale backdrop');
    study.setCoverageAboveMask(true);
    assert.equal(exterior.hidden,true,'grayscale backdrop would mute coverage');
    assert.equal(settings.get(STUDY_EXTERIOR_LAYER),'visible');
    assert.deepEqual(map.getLayersOrder(),['land',STUDY_EXTERIOR_LAYER,DEM_COVERAGE_FILL,'track','places']);
    study.setCoverageAboveMask(false);
    assert.equal(settings.get(STUDY_EXTERIOR_LAYER),'none');
    assert.equal(exterior.hidden,false);
  } finally {if(previous===undefined)delete global.document;else global.document=previous;}
});
