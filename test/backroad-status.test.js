const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../lib/config');
const { createReviewServer } = require('../scripts/route-review-server');

test('Backroad Status defaults off and pages do not need cross-origin tile access', async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'qtopo-backroad-test-'));
  t.after(()=>fs.rmSync(dataDir,{force:true,recursive:true}));
  assert.equal(loadConfig({DATA_DIR:dataDir}).backroadStatusEnabled,false);
  assert.equal(loadConfig({DATA_DIR:dataDir,BACKROAD_STATUS_ENABLED:'1'}).backroadStatusEnabled,true);
  for(const embedded of [true,false]){
    const server=createReviewServer({dataDir,embedded,initializeEmpty:true});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    try{
      const response=await fetch('http://127.0.0.1:'+server.address().port+'/backroad-status.mjs',{headers:{Connection:'close'},signal:AbortSignal.timeout(3000)});
      assert.equal(response.status,200);
      const policy=response.headers.get('content-security-policy');
      assert.equal(policy.includes('https://tiles.backroadstatus.com'),false);
      assert.doesNotMatch(policy,/ https:\/\/backroadstatus\.com[; ]/);
      await response.text();
    }finally{await new Promise(resolve=>server.close(resolve));}
  }
});

test('vector layers separate known data from unknown and validate against MapLibre',async()=>{
  const {BACKROAD_SOURCE,backroadStyle}=await import('../public/backroad-status.mjs');
  const {validateStyleMin,createExpression}=await import('@maplibre/maplibre-gl-style-spec');
  const {source,layers}=backroadStyle();
  assert.equal(source.tiles[0],'/overlays/backroad-status/{z}/{x}/{y}.mvt');
  assert.deepEqual(validateStyleMin({version:8,sources:{[BACKROAD_SOURCE]:source},layers}).map(e=>e.message),[]);
  const [roads,unknown,points]=layers;
  const evaluate=(expr,properties)=>{
    const result=createExpression(expr,'layers[0].filter');
    assert.equal(result.result,'success');
    return result.value.evaluate({zoom:13},{properties});
  };
  for(const condition of ['NOMINAL','DEGRADED','SOMEWHAT_DEGRADED','HEAVILY_DEGRADED','IMPASSABLE']){
    assert.equal(evaluate(roads.filter,{condition}),true);
    assert.equal(evaluate(unknown.filter,{condition}),false);
  }
  for(const condition of ['UNKNOWN','FUTURE_ENUM',undefined]){
    assert.equal(evaluate(roads.filter,{condition}),false);
    assert.equal(evaluate(unknown.filter,{condition}),true);
  }
  assert.deepEqual(unknown.paint['line-dasharray'],[2,2]);
  for(const name of ['BRIDGE_IN','FOOT_BRIDGE','LOCKED_GATE','MANAGED_OPEN_GATE','IMPASSE'])assert.equal(evaluate(points.filter,{name}),true);
  assert.equal(evaluate(points.filter,{name:'HYDROPOWER_STATION'}),false);
});

test('the same Canada-wide bounds gate browser and server tile requests',async()=>{
  const {BACKROAD_BOUNDS,backroadTileIntersects,backroadStyle}=await import('../public/backroad-status.mjs');
  const tile=(lon,lat)=>{
    const z=12,n=2**z;
    return {z,x:Math.floor((lon+180)/360*n),y:Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*n/2)};
  };
  assert.deepEqual(backroadStyle().source.bounds,BACKROAD_BOUNDS);
  for(const [lon,lat] of [[-123.1,49.7],[-113.49,53.55],[-135.06,60.72],[-79.4,43.65],[-52.7,47.56],[-62.35,82.5]])
    assert.equal(backroadTileIntersects(tile(lon,lat)),true);
  for(const [lon,lat] of [[153,-27.4],[-157.85,21.3],[-74,40.7],[-20,50]])
    assert.equal(backroadTileIntersects(tile(lon,lat)),false);
});

test('feature symbols use the original Service Road Atlas atlas and retain the popup layer ID',async()=>{
  const {BACKROAD_SOURCE,backroadStyle,backroadSymbolLayer}=await import('../public/backroad-status.mjs');
  const {validateStyleMin,createExpression}=await import('@maplibre/maplibre-gl-style-spec');
  const index=JSON.parse(fs.readFileSync(path.join(__dirname,'../public/backroadstatus-sprites@2x.json')));
  const png=fs.readFileSync(path.join(__dirname,'../public/backroadstatus-sprites@2x.png'));
  const {source,layers}=backroadStyle();
  const points=backroadSymbolLayer(layers[2],Object.keys(index));
  assert.equal(points.id,layers[2].id);
  assert.deepEqual(validateStyleMin({version:8,sources:{[BACKROAD_SOURCE]:source},layers:[...layers.slice(0,2),points]}).map(e=>e.message),[]);
  assert.deepEqual(points.layout['icon-image'],['concat','qtopo-backroad-',['get','name']]);
  const filter=createExpression(points.filter,'layers[0].filter').value;
  for(const name of ['LOCKED_GATE','MANAGED_OPEN_GATE','BRIDGE_IN','IMPASSE','WARNING']){
    assert.ok(index[name]);assert.equal(filter.evaluate({zoom:13},{properties:{name}}),true);
  }
  assert.equal(filter.evaluate({zoom:13},{properties:{name:'UNKNOWN_ICON'}}),false);
  assert.equal(png.toString('ascii',1,4),'PNG');
});

test('click details use the segment and its timestamp, not the nearest differently rated segment',async()=>{
  const {backroadStyle,backroadFeatureDetails,backroadSourceLink}=await import('../public/backroad-status.mjs');
  const [road,,point]=backroadStyle().layers;
  const linked={layer:road,properties:{id:'fictional',name:'Fixture Road',condition:'NOMINAL',conditionDisplayName:'Nominal',lastConditionUpdate:Date.UTC(2026,10,18,19),link:'https://backroadstatus.com/example'}};
  assert.match(backroadFeatureDetails(linked).updated,/2026/);
  const unknown=backroadFeatureDetails({...linked,properties:{...linked.properties,condition:'UNKNOWN',lastConditionUpdate:0}});
  assert.equal(unknown.condition,'Unknown');
  assert.equal(unknown.updated,'Not recorded');
  const gate={layer:point,properties:{name:'LOCKED_GATE',displayName:'Locked gate',description:'Fixture description',pathId:'fictional'}};
  assert.deepEqual(backroadFeatureDetails(gate,linked),{title:'Locked gate',road:'Fixture Road',condition:'',description:'Fixture description',updated:'Not recorded',source:'',url:linked.properties.link});
  assert.equal(backroadFeatureDetails(gate).url,'https://backroadstatus.com/');
  for(const unsafe of ['https://backroadstatus.com.evil.test/','https://user@backroadstatus.com/','https://backroadstatus.com:444/','http://backroadstatus.com/','javascript:alert(1)'])assert.equal(backroadSourceLink(unsafe),'https://backroadstatus.com/');
});

test('overlay opts in, leaves off-area styles alone, survives style changes and removes provider layers',async()=>{
  const {attachBackroadStatus,BACKROAD_SOURCE}=await import('../public/backroad-status.mjs');
  const callbacks={},requests=[],sources=new Map(),layers=new Map();
  const map={
    zoom:12,west:150,east:152,south:-30,north:-28,style:null,
    getBounds(){return {getWest:()=>this.west,getEast:()=>this.east,getSouth:()=>this.south,getNorth:()=>this.north};},
    getZoom(){return this.zoom;},getStyle(){return this.style;},
    getSource:id=>sources.get(id),getLayer:id=>layers.get(id),
    addSource:(id,source)=>{requests.push(source.tiles[0]);sources.set(id,source);},
    addLayer:(layer,before)=>layers.set(layer.id,{layer,before}),removeLayer:id=>layers.delete(id),
    removeSource:id=>{assert.equal(layers.size,0);sources.delete(id);},
    on:(event,callback)=>{callbacks[event]=callback;},off:event=>delete callbacks[event],
  };
  const doc={createElement:tag=>({tag,children:[],checked:false,style:{setProperty(){}},append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;},setAttribute(){}})};
  const writes=[],toggles=[];
  doc.defaultView={localStorage:{getItem:()=>null,setItem:(...args)=>writes.push(args)}};
  const routeToggle={checked:false},routingControl={querySelector:()=>routeToggle};
  const container={...doc.createElement(),ownerDocument:doc};
  const instance=attachBackroadStatus(map,{container,routingControl,onSelectionChange:selected=>toggles.push(selected),beforeLayer:()=>'routes'});
  const [dropdown]=container.children;
  assert.equal(dropdown.tag,'details');
  assert.equal(dropdown.open,undefined,'collapsed by default');
  const [summary,options]=dropdown.children;
  assert.equal(summary.tag,'summary');
  assert.match(summary.textContent,/Canada.*Backroad conditions/);
  const control=options.children[0].children[0],status=options.children[1].children[2];
  assert.equal(container.hidden,true);
  instance.setEnabled(true);
  assert.equal(container.hidden,false);
  assert.equal(control.checked,false);
  routeToggle.checked=true;routeToggle.onchange();
  assert.equal(control.checked,true);assert.equal(instance.selected(),true);assert.equal(routingControl.hidden,false);
  assert.match(status.textContent,/zoom in/i);
  assert.deepEqual(requests,[]);
  Object.assign(map,{west:-125,east:-124,south:49,north:50});
  callbacks.moveend();
  assert.deepEqual(requests,[],'wait for a parsed map style');
  map.style={};callbacks['style.load']();
  assert.equal(requests.length,1);
  assert.equal(layers.size,3);
  assert.ok([...layers.values()].every(item=>item.before==='routes'));
  callbacks.error({sourceId:BACKROAD_SOURCE});
  assert.match(status.textContent,/could not load/i);
  layers.clear();sources.clear();callbacks['style.load']();
  assert.equal(requests.length,2);
  assert.equal(layers.size,3);
  control.checked=false;control.onchange();
  assert.equal(routeToggle.checked,false);assert.equal(instance.selected(),false);
  assert.deepEqual(toggles,[true,false]);assert.deepEqual(writes.map(([,value])=>value),['1','0']);
  assert.equal(sources.size,0);
  assert.equal(layers.size,0);
  instance.setEnabled(false);
  assert.equal(container.hidden,true);
  callbacks.moveend();
  assert.equal(requests.length,2,'a disabled provider never requests another tile');
});
