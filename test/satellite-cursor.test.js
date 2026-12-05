const test=require('node:test'),assert=require('node:assert/strict');
test('cursor distinguishes actual terrain shadow from unclassified and reports numerical index',async()=>{
 const {satelliteCursorLabel}=await import('../public/satellite-environment.mjs');
 const p=new Uint8Array(256*256*4),sample={i:2,j:1,type:'scl'},start=(256+2)*4;
 p.set([47,47,47,255],start);assert.equal(satelliteCursorLabel(sample,p),'SCL 2: Terrain shadow');
 p.set([128,128,128,255],start);assert.equal(satelliteCursorLabel(sample,p),'SCL 7: Unclassified');
 p.set([100,191,5,255],start);assert.match(satelliteCursorLabel({...sample,type:'NDVI'},p),/^NDVI 0\.50 · SCL 5/);
 p.set([0,0,2,255],start);assert.equal(satelliteCursorLabel({...sample,type:'NDVI'},p),'NDVI: masked (Terrain shadow)');
});
test('moving within one satellite tile reuses its pending fetch and decoded data',async()=>{
 const {createSatelliteCursor}=await import('../public/satellite-environment.mjs');
 let timer,fired=0,loads=0;
 const map={getCenter:()=>({lng:0,lat:0}),coveringTiles:()=>[{canonical:{z:13,x:4096,y:4096}}],
   getStyle:()=>({sources:{'satellite-imagery':{tiles:['/satellite/copernicus/{z}/{x}/{y}.png?layer=SCENE-CLASSIFICATION'],tileSize:256}}}),
   fire:type=>{assert.equal(type,'overlayreadout');fired++;}};
 const ctx={settings:{satellite:'copernicus',copernicusLayer:'SCENE-CLASSIFICATION'},source:{available:true}};
 const cursor=createSatelliteCursor(map,()=>ctx,{schedule:fn=>{timer=fn;},cancel:()=>{},getTile:async url=>{
   assert.match(url,/\/13\/4096\/4096\.png/);loads++;const p=new Uint8Array(256*256*4);p.set([47,47,47,255]);return p;
 }});
 assert.equal(cursor.read({lng:0,lat:0}),'');const first=timer;
 assert.equal(cursor.read({lng:0,lat:0}),'');assert.equal(first,timer);
 await timer();assert.equal(cursor.read({lng:0,lat:0}),'SCL 2: Terrain shadow');
 assert.equal(loads,1);assert.equal(fired,1);
 ctx.settings.satellite='off';assert.equal(cursor.read({lng:0,lat:0}),'');cursor.dispose();
});
test('routing cursor distinguishes zero, unknown, estimates and outside the raster',async()=>{
 const {routingEvidenceCursor}=await import('../tools/route-review/routing-evidence-display.mjs');
 const fixture={grid:{left:0,top:100,step:100},width:2,height:1,
   probe:{vegetation:Uint8Array.of(146,0),water:Uint8Array.of(255,0),snow:Uint8Array.of(255,0)}};
 assert.equal(routingEvidenceCursor(fixture,{lng:0,lat:.0001},['vegetation','water']),
   'Routing veg 45% (estimated) · Routing water: unknown');
 assert.equal(routingEvidenceCursor(fixture,{lng:.001,lat:.0001},['vegetation','snow']),
   'Routing veg 0% · Routing snow/ice: not detected');
 assert.equal(routingEvidenceCursor(fixture,{lng:2,lat:.0001},['vegetation']),'');
});
