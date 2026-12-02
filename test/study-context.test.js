const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const modulePromise=import('../tools/route-review/study-context.mjs');

class MapStub extends EventEmitter {
  constructor(){super();this.style={version:8,sources:{},layers:[]};}
  getStyle(){return this.style;}
  setStyle(style){this.style=style;this.emit('styledata');}
  getLayer(id){return this.style.layers.find(l=>l.id===id);}
  getSource(id){const source=this.style.sources[id];return source?{setData:value=>{source.data=value;}}:undefined;}
}
const c={id:'one',kind:'endpoints',userStudy:true,endpoints:{start:[152,-28],end:[152.1,-28.1]}};
const entry={segments:[{endpoints:{start:[152.01,-28.01],end:[152.11,-28.11]},waypoints:[{point:[152.05,-28.05]}]}]};

test('study context shows edited endpoints and stops without any DEM or GPX',async()=>{
  const {studyContext}=await modulePromise;
  const context=studyContext(c,entry);
  assert.deepEqual(context.markers.map(m=>m.label),['A','1','B']);
  assert.deepEqual(context.markers.map(m=>m.point),[entry.segments[0].endpoints.start,[152.05,-28.05],entry.segments[0].endpoints.end]);
  assert.equal(context.lines.features.length,1);
});

test('switching studies displays anchors immediately and ignores late map and recording completions',async()=>{
  const {createStudyContext}=await modulePromise,map=new MapStub(),visible=new Set(),published=[];
  const view=createStudyContext({map,makeMarker:marker=>{visible.add(marker);return {remove:()=>visible.delete(marker)};},onGeometry:value=>published.push(value)});
  const first=view.start(c,entry);
  assert.equal(visible.size,3);
  assert.deepEqual(published[0].markers.map(m=>m.label),['A','1','B'],'the profile receives anchors before terrain loads');
  const second=view.start({...c,id:'two',endpoints:{start:[153,-27],end:[153.1,-27.1]}},{segments:[{waypoints:[]}]});
  assert.deepEqual([...visible].map(m=>m.point),[[153,-27],[153.1,-27.1]]);
  const current=map.getStyle();
  first.basemap({version:8,sources:{},layers:[{id:'stale-map',type:'background'}]});
  first.recording({points:[[0,0],[1,1]],gaps:[]});first.end();
  assert.equal(map.getStyle(),current);assert.equal(visible.size,2);
  assert.equal(published.length,2,'late recording callbacks cannot replace the current profile guides');
  second.end();assert.equal(visible.size,0);
});

test('a recorded study restores lightweight context on reload without bridging GPX gaps',async()=>{
  const {createStudyContext,studyContext}=await modulePromise,map=new MapStub(),previews=new Map();
  const recording={points:[[152,-28],[152.01,-28.01],[152.05,-28.05],[152.06,-28.06]],gaps:[{afterIndex:1}]};
  const recorded={id:'gpx',kind:'recording',files:{'full-route.json':{sha256:'recording-hash'}}},review={segments:[]};
  assert.equal(studyContext(recorded,review,recording).lines.features.length,2);
  const shown=[],view=createStudyContext({map,makeMarker:m=>{shown.push(m);return {remove(){}};},readPreview:id=>previews.get(id),savePreview:(id,p)=>previews.set(id,p)});
  const first=view.start(recorded,review);assert.equal(shown.length,0);
  first.recording(recording);assert.equal(shown.length,2);first.end();shown.length=0;
  view.start(recorded,review);assert.deepEqual(shown.map(m=>m.label),['A','B']);
  assert.equal(map.style.sources['study-context'].data.features.length,2);
});

test('loading context keeps the full basemap and drops previous terrain and clipped contour copies',async()=>{
  const {composeContextStyle}=await modulePromise;
  const current={version:8,sources:{base:{type:'vector'},relief:{type:'image'}},layers:[
    {id:'study-base-contours',type:'line',source:'base',layout:{visibility:'none'},metadata:{'qtopo:study-contour':true,'qtopo:base-visibility':'visible'}},
    {id:'study-base-contours-outside-study',type:'line',source:'base',metadata:{'qtopo:outside-contour':true}},
    {id:'relief',type:'raster',source:'relief'},
  ]};
  const style=composeContextStyle(null,current);
  assert.equal(style.layers.find(l=>l.id==='study-base-contours').layout.visibility,'visible');
  assert.equal(style.layers.some(l=>l.id==='relief'||l.id.endsWith('outside-study')),false);
  assert.equal(style.sources.relief,undefined);
});

test('ready study transition works with diffed styledata, and abort cleans up listeners',async()=>{
  const {setStudyStyle}=await modulePromise,map=new MapStub();
  await setStudyStyle(map,{version:8,sources:{},layers:[{id:'waypoint-labels',type:'symbol'}]});
  assert.equal(map.listenerCount('styledata'),0);
  const controller=new AbortController(),pending=setStudyStyle(map,{version:8,sources:{},layers:[]},controller.signal);
  controller.abort();await assert.rejects(pending,{name:'AbortError'});
  assert.equal(map.listenerCount('styledata'),0);assert.equal(map.listenerCount('style.load'),0);
});
