const { test } = require('node:test');
const assert = require('node:assert/strict');

function fixture() {
  const listeners = new Map();
  return {
    element: { textContent: '' }, features: [], zoom: 11, center: { lat: -33.72, lng: 150.31 }, ground: { lat: -33.73, lng: 150.32 },
    getCenter() { return this.center; }, getZoom() { return this.zoom; },
    unproject(point) { this.projectedPoint = { ...point }; return this.ground; },
    queryRenderedFeatures(point) { assert.ok(Array.isArray(point), 'MapLibre requires an [x, y] query, not an options object'); this.queriedPoint = [...point]; return this.features; },
    on(event, fn) { listeners.set(event, fn); }, off(event) { listeners.delete(event); },
    fire(event, data) { listeners.get(event)?.(data); },
  };
}

test('coordinate readout updates at the map centre during button or touch camera movement before a pointer arrives', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture();
  attachMapCoordinates({ map, element: map.element });
  assert.equal(map.element.textContent, '-33.72000, 150.31000 · zoom 11.0');
  map.zoom = 12.5; map.center = { lat: -34, lng: 151 };
  map.fire('move');
  assert.equal(map.element.textContent, '-34.00000, 151.00000 · zoom 12.5');
  assert.equal(map.projectedPoint, undefined);
});

test('hover identifies distinct physical layers beneath contour lines and labels', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture();
  map.features = [
    { layer: { id: 'routing-evidence-vegetation', type: 'raster' } },
    { layer: { id: 'study-base-world:Contours/Contour_11_main/0', type: 'line' } },
    { layer: { id: 'height-label', type: 'symbol', 'source-layer': 'Contour (Large Scale)/label' } },
    { layer: { id: 'study-base-Landform/(10-24)/Moraine/1', type: 'fill' } },
    { layer: { id: 'Land', type: 'fill' } },
  ];
  attachMapCoordinates({ map, element: map.element });
  assert.equal(map.queriedPoint, undefined, 'no feature is guessed before hovering');
  map.fire('mousemove', { point: { x: 120, y: 80 } });
  assert.equal(map.element.textContent, '-33.73000, 150.32000 · zoom 11.0 · Landform / Moraine');
  assert.deepEqual(map.queriedPoint, [120, 80]);
  map.features.unshift({ layer: { id: 'canada:Hydro Features/Stream/(12-24)/0', type: 'line' } });
  map.fire('mousemove', { point: { x: 122, y: 80 } });
  assert.ok(map.element.textContent.endsWith(' · Stream · Landform / Moraine'), 'streams and the landform underneath remain eligible');
});

test('protected area fills, outlines and labels do not mask the underlying landform or water', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture();map.zoom = 14;
  const park = 'study-base-canada:Park/Recreation/Conservation Area/(12-24)';
  map.features = [
    { layer: {id:`${park}/2`,type:'line'} },
    { layer: {id:`${park}/0`,type:'fill',paint:{'fill-color':'rgba(0,0,0,0)'}} },
    { layer: {id:`${park}/label/Label Large EN`,type:'symbol'},properties:{_name:'Example Estuary'} },
    { layer: {id:'study-base-canada:Landform/(10-24)/Tidal flat/1',type:'fill'} },
    { layer: {id:'study-base-canada:Landform/(10-24)/Tidal flat/0',type:'line'} },
    { layer: {id:'study-base-canada:Hydro Features/Waterbody/(12-24)/Lake/0',type:'fill'} },
    { layer: {id:'study-base-canada:Vegetation/Wood/0',type:'fill'} },
    { layer: {id:'Background/Waterbody/Oceans/(1-7)/1',type:'fill'} },
  ];
  let routingReadout;
  attachMapCoordinates({map,render:(_position,layer)=>{routingReadout=layer;}});
  map.fire('mousemove',{point:{x:120,y:80}});
  assert.equal(routingReadout,'Conservation Area · Landform / Tidal flat · Waterbody');
});

test('hover remains concise while retaining a protected area below several other features', async () => {
  const { hoveredLayerName } = await import('../public/map-coordinates.mjs');
  const map=fixture();
  map.features=['Stream','Trail','Wood','Conservation Area'].map(id=>({layer:{id,type:'fill'}}));
  assert.equal(hoveredLayerName(map,{x:0,y:0}),'Conservation Area · Stream · Trail');
});

test('Canadian waterbody labels retain permanence and waste classes across both native symbol schemes',async()=>{
  const {hoveredLayerName}=await import('../public/map-coordinates.mjs'),map=fixture();
  const cases=[
    ['Hydro Features/Waterbody/50k/(12-24)/Permanent',{},'Waterbody / permanent'],
    ['Hydro Features/Waterbody/50k/(12-24)/Intermittent/2',{},'Waterbody / intermittent'],
    ['Hydro Features/Waterbody/50k/(12-24)/Liquid Waste',{},'Waterbody / liquid waste'],
    ['Hydro Features/Waterbody/Medium/(5-7)',{},'Waterbody'],
    ...[[0,'intermittent'],[1,'permanent'],[2,'liquid waste']].map(([symbol,kind])=>['Hydro Features/Waterbody/50k/(12-24)',{'source-layer':'Waterbody/50k/(12-24)',symbol},`Waterbody / ${kind}`]),
    ...[[0,'permanent'],[1,'intermittent']].map(([symbol,kind])=>['Hydro Features/Waterbody On Island Inside Waterbody/(7-9)',{'source-layer':'Waterbody On Island Inside Waterbody/(7-9)',symbol},`Waterbody / ${kind}`]),
  ];
  for(const [id,source,expected]of cases) {
    map.features=[{layer:{id:`study-base-canada:${id}`,type:'fill','source-layer':source['source-layer']},properties:{_symbol:source.symbol}}];
    assert.equal(hoveredLayerName(map,{x:0,y:0}),expected,id);
  }
});

test('every published Canadian hydro layer drops the category prefix in the readout',async()=>{
  const {hoveredLayerName}=await import('../public/map-coordinates.mjs'),map=fixture();
  const style=require('../styles/canada.style.json');
  const layers=style.layers.filter(layer=>layer.id.startsWith('Hydro Features/'));
  assert.ok(layers.length>20);
  for(const layer of layers) {
    map.zoom=layer.minzoom??5;map.features=[{layer}];
    assert.doesNotMatch(hoveredLayerName(map,{x:0,y:0}),/Hydro Features/,layer.id);
  }
});

test('place-label clutter cannot hide the physical targets or expose a covered ocean backdrop', async () => {
  const { hoveredLayerName } = await import('../public/map-coordinates.mjs');
  const map=fixture();
  map.features=[
    ...['Town','Summit','Locality'].map(id=>({layer:{id,type:'symbol'}})),
    {layer:{id:'Park/Recreation/Conservation Area/(10-12)/0',type:'fill'}},
    {layer:{id:'Land Features/Wooded Area/(9-24)',type:'fill'}},
    {layer:{id:'Landform/(10-24)/Tidal flat/0',type:'fill'}},
    {layer:{id:'Administrative Features/Geopolitical Region/Large/(7-10)/Canada',type:'fill'}},
    {layer:{id:'Background/Waterbody/Oceans/(1-7)/1',type:'fill'}},
  ];
  assert.equal(hoveredLayerName(map,{x:0,y:0}),'Conservation Area · Wooded Area · Landform / Tidal flat');
});

test('hover excludes editing helpers and hidden retained-parent layers at the current zoom', async () => {
  const { hoveredLayerName } = await import('../public/map-coordinates.mjs');
  const map=fixture();
  map.features=[
    ...['recorded','anchor-escapes','study-draft-line','study-bounds-outline','study-download-fill','shared-map-regions-labels','waypoint-labels'].map(id=>({layer:{id,type:'line'}})),
    {layer:{id:'Renamed helper',type:'fill',source:'routing-evidence-water'}},
    {layer:{id:'Snow and Ice/Glaciers_Large/(6-9)/0',type:'fill',maxzoom:9}},
    {layer:{id:'Future detail',type:'fill',minzoom:12}},
    {layer:{id:'Hidden lake',type:'fill',layout:{visibility:'none'}}},
    {layer:{id:'Visible lake',type:'fill',minzoom:11,maxzoom:12}},
    {layer:{id:'Administrative Features/Geopolitical Region/Large/(7-10)/Canada',type:'fill',maxzoom:10}},
    {layer:{id:'Background/Waterbody/Oceans/(1-7)/1',type:'fill'}},
  ];
  assert.equal(hoveredLayerName(map,{x:0,y:0}),'Visible lake');
});

test('generic land and full-tile ocean backdrops are only fallbacks to meaningful targets', async () => {
  const { hoveredLayerName } = await import('../public/map-coordinates.mjs');
  const map=fixture();
  map.features=[
    {layer:{id:'Administrative Features/Geopolitical Region/Large/(7-10)/Canada',type:'fill'}},
    {layer:{id:'Background/Waterbody/Oceans/(1-7)/1',type:'fill'}},
  ];
  assert.equal(hoveredLayerName(map,{x:0,y:0}),'Administrative Features / Geopolitical Region / Large / Canada');
  map.features.unshift({layer:{id:'Landform/(10-24)/Moraine/0',type:'fill'}});
  assert.equal(hoveredLayerName(map,{x:0,y:0}),'Landform / Moraine');
  map.features=map.features.slice(2);
  assert.equal(hoveredLayerName(map,{x:0,y:0}),'Background / Waterbody / Oceans');
});

test('stationary hover refreshes on camera and tile changes and clears when leaving or over no feature', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture(), stop = attachMapCoordinates({ map, element: map.element });
  map.features = [{ layer: { id: 'world:Special area of interest/Rock or gravel', type: 'fill' } }];
  map.fire('mousemove', { point: { x: 120, y: 80 } });
  assert.ok(map.element.textContent.endsWith(' · Special area of interest / Rock or gravel'));
  map.features = [{ layer: { id: 'Snow and Ice/Glaciers/(9-24)/2', type: 'fill' } }];
  map.fire('move');
  assert.ok(map.element.textContent.endsWith(' · Snow and Ice / Glaciers'));
  map.features = [{ layer: { id: 'labels', source: 'nsw-2m-contours', type: 'symbol' } }];
  map.fire('idle');
  assert.ok(map.element.textContent.endsWith(' · zoom 11.0'));
  map.features = [];
  map.fire('idle');
  assert.ok(map.element.textContent.endsWith(' · zoom 11.0'));
  map.features = [{ layer: { id: 'Lake', type: 'fill' } }];
  map.fire('idle');
  assert.ok(map.element.textContent.endsWith(' · Lake'));
  map.fire('mouseout');
  assert.equal(map.element.textContent, '-33.72000, 150.31000 · zoom 11.0');
  stop(); map.features = []; map.fire('idle'); map.fire('mousemove', { point: { x: 10, y: 10 } });
  assert.equal(map.element.textContent, '-33.72000, 150.31000 · zoom 11.0');
});

test('a changing style or raster-only map leaves the layer blank, including in a custom routing readout', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture();
  let shown;
  attachMapCoordinates({ map, render: (position, layer) => { shown = { position, layer }; } });
  map.queryRenderedFeatures = () => { throw new Error('Style is not done loading'); };
  map.fire('mousemove', { point: { x: 120, y: 80 } });
  assert.deepEqual(shown, { position: map.ground, layer: '' });
});

test('terrain exterior shading does not obscure the physical hover description',async()=>{
  const {hoveredLayerName}=await import('../public/map-coordinates.mjs'),map=fixture();
  map.features=[{layer:{id:'study-terrain-exterior',source:'study-terrain-exterior',type:'fill'}},{layer:{id:'Land Features/Wooded Area',type:'fill'}}];
  assert.equal(hoveredLayerName(map,{x:0,y:0}),'Wooded Area');
});

test('a stationary pointer is reprojected when the map zooms, pans or resizes', async () => {
  const { attachMapCoordinates } = await import('../public/map-coordinates.mjs');
  const map = fixture(), stop = attachMapCoordinates({ map, element: map.element });
  const point = { x: 100, y: 200 };
  map.fire('mousemove', { point });
  assert.equal(map.element.textContent, '-33.73000, 150.32000 · zoom 11.0');
  point.x = 0;
  map.zoom = 18; map.ground = { lat: -33.725, lng: 150.315 };
  map.fire('move');
  assert.deepEqual(map.projectedPoint, { x: 100, y: 200 });
  assert.equal(map.element.textContent, '-33.72500, 150.31500 · zoom 18.0');
  map.ground = { lat: -33.726, lng: 150.316 };
  map.fire('resize');
  assert.equal(map.element.textContent, '-33.72600, 150.31600 · zoom 18.0');
  stop(); map.zoom = 10; map.fire('move');
  assert.equal(map.element.textContent, '-33.72600, 150.31600 · zoom 18.0');
});

test('normal map clicks copy latitude and longitude without consuming editing or modified clicks',async()=>{
  const {attachMapCoordinates}=await import('../public/map-coordinates.mjs');
  const map=fixture(),copied=[],messages=[];let editing=false;
  const stop=attachMapCoordinates({map,element:map.element,copy:async p=>{copied.push(p);return '-33.720000, 150.310000';},onCopy:m=>messages.push(m),canCopy:()=>!editing});
  const event={lngLat:map.center,originalEvent:{button:0}};
  map.fire('click',event);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(copied,[map.center]);assert.deepEqual(messages,['Copied -33.720000, 150.310000']);
  for(const ignored of [{...event,defaultPrevented:true},{...event,originalEvent:{button:2}},{...event,originalEvent:{shiftKey:true}}])map.fire('click',ignored);
  editing=true;map.fire('click',event);assert.equal(copied.length,1);
  stop();editing=false;map.fire('click',event);assert.equal(copied.length,1);
});

test('copy normalizes wrapped longitude and supports plain HTTP without Clipboard API',async()=>{
  const {copyMapCoordinates}=await import('../public/map-coordinates.mjs');
  let copied;await copyMapCoordinates({lat:-28.25,lng:513},{clipboard:{writeText:async value=>{copied=value;}}});assert.equal(copied,'-28.250000, 153.000000');
  let removed=false,restored=false,selected=false;
  const field={style:{},select(){selected=true;},remove(){removed=true;}},document={activeElement:{focus(){restored=true;}},createElement:()=>field,body:{append(){}},execCommand(command){assert.equal(command,'copy');return true;}};
  assert.equal(await copyMapCoordinates({lat:-28.25,lng:153},{clipboard:undefined,document}),'-28.250000, 153.000000');
  assert.equal(field.value,'-28.250000, 153.000000');assert.ok(selected&&removed&&restored);
  document.execCommand=()=>false;removed=false;await assert.rejects(copyMapCoordinates({lat:0,lng:0},{clipboard:{writeText:async()=>{throw new Error('denied');}},document}),/Could not copy/);assert.equal(removed,true);
});

function feedbackFixture() {
  const map=fixture(),timers=new Map();let serial=0;
  const document={createElement(){return {style:{},attributes:{},setAttribute(key,value){this.attributes[key]=value;},remove(){if(this.parent){this.parent.children=this.parent.children.filter(child=>child!==this);this.parent=null;}}};}};
  const container={ownerDocument:document,children:[],append(node){node.remove();node.parent=this;this.children.push(node);}};
  map.element.ownerDocument=document;map.element.children=[];
  map.element.replaceChildren=(...children)=>{map.element.children=children;};
  map.element.querySelector=selector=>map.element.children.find(child=>child.className===selector.slice(1));
  Object.defineProperty(map.element,'textContent',{get:()=>map.element.children.map(child=>child.textContent).join('')});
  const classes=new Set();map.element.classList={add:name=>classes.add(name),remove:name=>classes.delete(name),contains:name=>classes.has(name)};
  map.getContainer=()=>container;
  return {map,container,timers,schedule:(fn,delay)=>{timers.set(++serial,{fn,delay});return serial;},cancel:id=>timers.delete(id),
    expire(){for(const [id,{fn}]of [...timers]){timers.delete(id);fn();}}};
}

test('successful coordinate copying marks only latitude/longitude for one second and shows one small wave without changing map sources',async()=>{
  const {attachMapCoordinates}=await import('../public/map-coordinates.mjs');
  const f=feedbackFixture(),{map,container}=f;
  const stop=attachMapCoordinates({map,element:map.element,copy:async()=>'-33.730000, 150.320000',reducedMotion:()=>false,schedule:f.schedule,cancel:f.cancel});
  const event={lngLat:map.ground,point:{x:123,y:456},originalEvent:{button:0}};
  map.fire('click',event);await new Promise(resolve=>setImmediate(resolve));
  assert.ok(map.element.classList.contains('map-coordinates-copied'));assert.match(map.element.textContent,/^-33\.73000, 150\.32000/);
  assert.equal(map.element.querySelector('.map-coordinate-value').textContent,'-33.73000, 150.32000');
  assert.equal(map.element.querySelector('.map-coordinate-detail').textContent,' · zoom 11.0');assert.equal([...f.timers.values()][0].delay,1000);
  const wave=container.children.find(child=>child.className==='map-copy-wave');assert.ok(wave);assert.deepEqual(wave.style,{left:'123px',top:'456px'});assert.equal(wave.attributes['aria-hidden'],'true');
  assert.equal(container.children.some(child=>child.className==='map-copy-notice'),false,'success uses local visual feedback, not a floating toast');
  assert.match(container.children.find(child=>child.className==='map-copy-status').textContent,/Copied/);
  map.fire('click',event);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(wave.parent,null);assert.equal(container.children.filter(child=>child.className==='map-copy-wave').length,1);assert.equal(f.timers.size,1);
  f.expire();assert.equal(map.element.classList.contains('map-coordinates-copied'),false);assert.equal(container.children.some(child=>child.className==='map-copy-wave'),false);
  stop();assert.equal(container.children.length,0);assert.equal(f.timers.size,0);
});

test('reduced motion keeps the brief bold coordinates without a wave; copy failures show a message without success effects',async()=>{
  const {attachMapCoordinates}=await import('../public/map-coordinates.mjs');
  const f=feedbackFixture(),{map,container}=f;let fail=false;
  const stop=attachMapCoordinates({map,element:map.element,copy:async()=>{if(fail)throw Error('denied');return 'copied coordinates';},reducedMotion:()=>true,schedule:f.schedule,cancel:f.cancel});
  const event={lngLat:map.center,point:{x:20,y:30},originalEvent:{button:0}};
  map.fire('click',event);await new Promise(resolve=>setImmediate(resolve));
  assert.ok(map.element.classList.contains('map-coordinates-copied'));assert.equal(container.children.some(child=>child.className==='map-copy-wave'),false);
  fail=true;map.fire('click',event);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(map.element.classList.contains('map-coordinates-copied'),false);assert.equal(container.children.some(child=>child.className==='map-copy-wave'),false);
  assert.equal(container.children.find(child=>child.className==='map-copy-notice').textContent,'Could not copy coordinates');
  f.expire();assert.equal(container.children.some(child=>child.className==='map-copy-notice'),false);stop();
});

test('coordinate-copy feedback cannot appear after disposal or from an older pending clipboard request',async()=>{
  const {attachMapCoordinates}=await import('../public/map-coordinates.mjs');
  const f=feedbackFixture(),{map,container}=f,complete=[];
  const stop=attachMapCoordinates({map,element:map.element,copy:()=>new Promise(resolve=>complete.push(resolve)),reducedMotion:()=>false,schedule:f.schedule,cancel:f.cancel});
  const event={lngLat:map.center,point:{x:10,y:20},originalEvent:{button:0}};
  map.fire('click',event);map.fire('click',{...event,point:{x:40,y:50}});
  complete[0]('old');await new Promise(resolve=>setImmediate(resolve));assert.equal(container.children.length,0);
  complete[1]('new');await new Promise(resolve=>setImmediate(resolve));assert.equal(container.children.find(child=>child.className==='map-copy-wave').style.left,'40px');
  map.fire('click',event);stop();complete[2]('after disposal');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(container.children.length,0);assert.equal(f.timers.size,0);assert.equal(map.element.classList.contains('map-coordinates-copied'),false);
});
