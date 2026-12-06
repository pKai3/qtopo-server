const test=require('node:test');
const assert=require('node:assert/strict');

test('30 m smoothing averages true elevations across tile edges and byte carries',async()=>{
  const {smoothTerrarium,smoothingRadius}=await import('../public/map-terrain.mjs');
  const z=14,y=8192,size=12,r=smoothingRadius(z,y);
  assert.equal(r,3);
  assert.equal(smoothingRadius(10,512),0);
  assert.ok(smoothingRadius(z,1000)>r);
  const decoded=(data,x,y)=>{const i=(y*size+x)*4;return data[i]*256+data[i+1]+data[i+2]/256-32768;};
  const left=smoothTerrarium({z,y,size,read:x=>x<size?255:257});
  const right=smoothTerrarium({z,y,size,read:x=>x<0?255:257});
  assert.equal(decoded(left,4,5),255);
  assert.ok(Math.abs(decoded(left,11,5)-(255+6/7))<1/256);
  assert.ok(Math.abs(decoded(right,0,5)-(255+8/7))<1/256);
  assert.equal(decoded(right,7,5),257);
  const plane=smoothTerrarium({z,y,size,read:(x,y)=>x*2-y*3-15});
  assert.equal(decoded(plane,0,0),-15,'constant slopes keep their gradient at the tile edge');
});

test('smoothed hillshade stays available internally but legacy links use the raw source',async()=>{
  const {withRasterHillshade}=await import('../public/map-overlays.mjs');
  const {MAPTERHORN_DEM}=await import('../public/map-terrain.mjs');
  const {overlaysFromParams,overlaysToParams}=await import('../public/heatmap-options.mjs');
  const layers=[{id:'topographic-map',type:'raster'}];
  const style=withRasterHillshade({sources:{terrain:MAPTERHORN_DEM},layers},{hillshade:'mapterhorn-smooth',hillshadeOpacity:.6});
  assert.equal(style.sources.terrain,MAPTERHORN_DEM);
  assert.match(style.sources['mapterhorn-smooth-hillshade'].tiles[0],/^qtopo-mapterhorn-smooth:\/\//);
  assert.equal(style.layers.at(-1).type,'hillshade');
  const params=new URLSearchParams('hillshade=mapterhorn-smooth&shadeOpacity=42');
  assert.equal(overlaysFromParams(params).hillshade,'mapterhorn');
  assert.equal(overlaysFromParams(params).hillshadeOpacity,.42);
  overlaysToParams(params,{hillshade:'mapterhorn-smooth'});
  assert.equal(params.get('hillshade'),'mapterhorn');
});
