'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {createApp}=require('../server');
const {loadConfig}=require('../lib/config');
const {createCache}=require('../lib/cache');
const {atomicWrite}=require('../lib/utils');
const {mapterhornRasterStyle}=require('../lib/mapterhorn-export');
const {metatileLayout}=require('../lib/metatile');
const {mapterhornHillshadeCopyURL,glo30HillshadeCopyURL}=require('../public/preview.mjs');

const terrarium=async()=>Buffer.from(await fs.readFile(path.join(__dirname,'fixtures/mapterhorn-export-terrarium.webp.b64'),'utf8'),'base64');
async function setup(t,deps){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-mapterhorn-export-'));
  const config=loadConfig({DATA_DIR:root,PORT:'0',CLEANUP_INTERVAL_MINUTES:'0',CACHE_MAX_GIB:'0',CACHE_MIN_FREE_GIB:'0',DEFAULT_PROFILE:'readable',
    PREFETCH_RADIUS:'1',NSW_CONTOURS_ENABLED:'0',RELIEF_AUTO_ENABLED:'0',TILE_PX:'256'});
  const app=await createApp(config,deps);
  const listener=await new Promise(resolve=>{const s=app.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const url='http://127.0.0.1:'+listener.address().port;
  app.app.locals.internalOrigin=url;
  t.after(async()=>{app.close();listener.closeAllConnections();await new Promise(resolve=>listener.close(resolve));await fs.rm(root,{recursive:true,force:true});});
  return {url,root,config};
}
const tile=(lng,lat,z)=>[z,Math.floor((lng+180)/360*2**z),Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z)];

test('copy template renders valid shared Mapterhorn DEM style with regional ownership preserved and a bounded independent opacity cache',async t=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/YYbL4QAAAAASUVORK5CYII=','base64'),webp=await terrarium(),jobs=[],terrainResponses=[],upstream=[];
  const cache=createCache({fetchImpl:async url=>{
    upstream.push(url);
    if(url.startsWith('https://tiles.mapterhorn.com/'))return new Response(webp);
    throw Error('No other tile source expected: '+url);
  }});
  const {url}=await setup(t,{nativeZoom:async(_p,{z})=>z,cache,renderer:{stats:{},close(){},async render(job){
    jobs.push(job);
    const src=job.style.sources['qtopo-mapterhorn-export'];
    if(src){
      const dem=src.tiles[0].replace('{z}',job.z).replace('{x}',job.x).replace('{y}',job.y);
      const res=await fetch(dem);
      assert.equal(res.status,200);assert.equal(res.headers.get('content-type'),'image/webp');
      terrainResponses.push(Buffer.from(await res.arrayBuffer()));
    }
    await Promise.all(job.outputs.map(({outPath})=>atomicWrite(outPath,png)));
  }}});
  const catalog=await fetch(url+'/api/providers').then(r=>r.json()),profile=catalog.profiles.find(p=>p.id==='default');
  const expands=(template,coords)=>template.replace('{z}',coords[0]).replace('{x}',coords[1]).replace('{y}',coords[2]);
  const coords=tile(-122.9,49.05,8),auto={id:'auto',type:'vector'};
  const prefix=opacity=>expands(mapterhornHillshadeCopyURL(profile,auto,opacity),coords);
  const invoke=async(path)=>{const response=await fetch(path);assert.equal(response.status,200,response.ok?'':await response.text());return response;};
  const response=await invoke(prefix(.63));
  assert.equal(response.headers.get('x-qtopo-hillshade'),'mapterhorn; opacity=63');
  assert.match(response.headers.get('link'),/mapterhorn\.com\/attribution/);
  assert.equal(response.headers.get('content-type'),'image/png');
  assert.equal(response.headers.get('access-control-allow-origin'),'*');
  assert.match(response.headers.get('access-control-expose-headers'),/X-QTopo-Hillshade/);
  assert.deepEqual(terrainResponses,[webp]);
  const {layers,sources}=jobs[0].style;
  assert.ok(jobs[0].outputs.some(t=>t.x===coords[1]&&t.y===coords[2]));
  assert.equal(Object.values(sources).filter(s=>s.type==='raster-dem').length,1);
  assert.ok(Object.keys(sources).some(id=>id.startsWith('world:')));
  assert.ok(Object.keys(sources).some(id=>id.startsWith('canada:')));
  assert.ok(Object.values(sources).some(src=>src.tiles?.some(url=>url.includes('mask=')&&url.includes('regionDetail=8'))));
  assert.ok(!layers.some(l=>l.id==='qtopo-default-global-hillshade'));
  const idx=layers.findIndex(l=>l.type==='hillshade');
  assert.ok(idx>=0&&idx<layers.findIndex(l=>l.type==='symbol'));
  assert.deepEqual(layers[idx].paint,{
    'hillshade-illumination-anchor':'map','hillshade-exaggeration':.5,'hillshade-shadow-color':'rgba(0,0,0,0.36)',
    'hillshade-highlight-color':'rgba(255,255,255,0.36)','hillshade-accent-color':'rgba(0,0,0,0.36)'});
  assert.deepEqual(validateStyleMin(jobs[0].style),[]);
  await invoke(prefix(.63));
  assert.equal(jobs.length,1,'same opacity and provider use the cached output');
  await invoke(prefix(.79));
  assert.equal(jobs.length,2);
  assert.notEqual(jobs[1].outPath,jobs[0].outPath,'different opacity has a distinct rendered revision');
  assert.equal(upstream.length,1,'opacity variants share the existing raw Mapterhorn cache');
  await invoke(prefix(0));
  assert.ok(!jobs[2].style.layers.some(l=>l.type==='hillshade'));
  await invoke(expands(mapterhornHillshadeCopyURL(profile,{id:'canada',type:'vector'},.7),coords));
  assert.equal(jobs[3].style.layers.find(l=>l.type==='hillshade').paint['hillshade-shadow-color'],'rgba(0,0,0,0.4)');
  await invoke(url+'/default/'+coords.join('/')+'.png');
  assert.ok(jobs[4].style.layers.some(l=>l.id==='qtopo-default-global-hillshade'),'existing raster preset is unchanged');
  const good=prefix(.63);
  assert.equal((await fetch(good,{method:'OPTIONS',headers:{Origin:'https://other.test'}})).status,204);
  for(const failed of [good.replace('/63/','/101/'),good.replace('/63/','/063/'),good.replace('/63/','/63.5/'),good+'?shade=custom',
    good.replace('/default/','/default/tas-topo/'),good.replace('/default/','/hillshade/')])assert.equal((await fetch(failed)).status,400,failed);
  assert.equal(mapterhornHillshadeCopyURL(profile,{id:'tas-topo',type:'raster'},.7),undefined);
  assert.equal(mapterhornHillshadeCopyURL(profile,auto,Infinity),undefined);
});
test('native raster actually shades pixels from a synthetic cached Mapterhorn Terrarium WebP', {skip:!process.env.QTOPO_RUN_NATIVE_TESTS}, async t=>{
  const webp=await terrarium();
  const {createRenderer}=require('../lib/render');
  // Fixture brings its own tile; exercises lossless WebP through the existing
  // HTTP gateway without relying on a network tile or the Mac preview cache.
  const cache=createCache({fetchImpl:async url=>url.startsWith('https://tiles.mapterhorn.com/')?new Response(webp):new Response(null,{status:404})});
  const {url,root,config}=await setup(t,{cache,renderer:{stats:{},close(){}}});
  const renderer=createRenderer({...config,renderMemoryGuard:false});t.after(()=>renderer.close());
  const rgba=new Map();
  const {loadImage,createCanvas}=require('canvas');
  const base={version:8,sources:{},layers:[{id:'backdrop',type:'background',paint:{'background-color':'#888888'}}]};
  // The synthetic DEM changes 28 m per sample. At z6 a sample spans
  // about a kilometre, where shading can fall below the pixel comparator.
  // At z12 the same fixture gives clear slopes across the tile interiors.
  const [z,x,y]=tile(-122.9,49.05,12);
  const layout=metatileLayout({z,x,y},config);
  assert.equal(layout.mode,'static','exercise the buffered mode used by the export endpoint');
  for(const opacity of [0,25,70]){
    const file=path.join(root,'native-'+opacity+'.png'),style=mapterhornRasterStyle(base,opacity);
    for(const source of Object.values(style.sources))source.tiles=source.tiles.map(tile=>url+tile);
    await renderer.render({kind:'vector',z,x,y,layout,origin:url,size:256,styleKey:'synthetic-'+opacity,outPath:file,style});
    const ctx=createCanvas(256,256).getContext('2d');
    ctx.drawImage(await loadImage(file),0,0);
    rgba.set(opacity,ctx.getImageData(0,0,256,256).data);
  }
  function contrast(from,to){
    let changed=0,any=0,maxDelta=0,total=0;
    // Exclude padding so seam effects alone cannot pass the test.
    for(let r=8;r<248;r++)for(let c=8;c<248;c++){
      const i=(r*256+c)*4;
      const delta=Math.max(...[0,1,2].map(k=>Math.abs(rgba.get(from)[i+k]-rgba.get(to)[i+k])));
      if(delta)any++;
      if(delta>=4)changed++;
      maxDelta=Math.max(delta,maxDelta);total+=delta;
    }
    return {changed,any,maxDelta,total};
  }
  const medium=contrast(0,25),strong=contrast(0,70);
  assert.ok(strong.changed>256,`Hillshade at z${z} did not affect enough interior pixels: ${JSON.stringify(strong)}`);
  assert.ok(medium.total>0&&strong.total>medium.total,`Hillshade opacity did not scale: ${JSON.stringify({medium,strong})}`);
});


test('GLO-30 copy exports use the chosen opacity and Copernicus raster, not Mapterhorn',async t=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/YYbL4QAAAAASUVORK5CYII=','base64');
  const jobs=[],tiles=[];
  const {url}=await setup(t,{nativeZoom:async(_p,{z})=>z,glo30HillshadeRender:async input=>{tiles.push(input);return png;},
    renderer:{stats:{},close(){},async render(job){
      jobs.push(job);
      await Promise.all(job.outputs.map(({outPath})=>atomicWrite(outPath,png)));
    }}});
  const profile=(await fetch(url+'/api/providers').then(r=>r.json())).profiles.find(p=>p.id==='default');
  const link=glo30HillshadeCopyURL(profile,{id:'canada',type:'vector'},.6);
  assert.match(link,/export\/glo30\/v1\/60\/default\/canada/);
  const [z,x,y]=tile(-120.24,49,12);
  const expanded=link.replace('{z}',z).replace('{x}',x).replace('{y}',y);
  const response=await fetch(expanded);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('x-qtopo-hillshade'),'glo30; opacity=60');
  assert.equal(response.headers.get('access-control-allow-origin'),'*');
  assert.match(response.headers.get('link'),/copernicus-dem/);
  const style=jobs[0].style;
  assert.deepEqual(validateStyleMin(style),[]);
  assert.equal(style.sources['qtopo-glo30-export'].type,'raster');
  assert.equal(style.layers.find(layer=>layer.id==='qtopo-glo30-export').paint['raster-opacity'],.6);
  assert.ok(!style.sources['qtopo-mapterhorn-export']);
  const overlay=style.sources['qtopo-glo30-export'].tiles[0].replace('{z}',z).replace('{x}',x).replace('{y}',y);
  for(let i=0;i<2;i++)assert.equal((await fetch(overlay)).status,200);
  assert.equal(tiles.length,1,'preview and export can reuse the same source tile');
  assert.equal(glo30HillshadeCopyURL(profile,{id:'nsw-topo',type:'raster'},.6),undefined);
});
