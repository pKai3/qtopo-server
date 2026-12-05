const {test}=require('node:test');
const assert=require('node:assert/strict');
const RECIPE='s2l2a-indices-v4',ASOF='2026-12-03T00:00:00.000Z';
const source={available:true,routingEnvironment:{available:true,recipe:RECIPE,layer:'TRUE_COLOR',tileSize:256,minzoom:12,maxzoom:13,maxTiles:64,
  tiles:[`/satellite/copernicus-environment/{z}/{x}/{y}.png?v=0123456789abcdef&asOf=${encodeURIComponent(ASOF)}`]}};
const bounds=[-126.327,52.221,-126.322,52.224];
function rgba(scl=4,valid=true){const p=new Uint8Array(256*256*4);for(let i=0;i<p.length;i+=4)p.set(scl===11?[0,0,11,valid?255:0]:[96,213,scl,valid?255:0],i);return p;}
function transport({pixels=rgba(),modify=()=>{},status=200}={}) {
  const urls=[];
  return {urls,pixels,decodePixels:async()=>pixels,fetchImpl:async url=>{
    urls.push(url);const query=new URL(url,'http://local.test').searchParams;
    let validPixels=0,snowPixels=0;for(let i=3;i<pixels.length;i+=4)if(pixels[i]===255){if(pixels[i-1]===11)snowPixels++;else if([4,5,6].includes(pixels[i-1]))validPixels++;}
    const metadata={recipe:RECIPE,layer:'TRUE_COLOR',from:query.get('from'),to:query.get('to'),cloudCover:Number(query.get('cloudCover')),asOf:ASOF,totalPixels:65536,validPixels,snowPixels,observedPixels:validPixels+snowPixels,sha256:'a'.repeat(64)};
    modify(metadata);return new Response(new Uint8Array([1]),{status,headers:{'X-QTopo-Environment':JSON.stringify(metadata)}});
  }};
}
test('satellite routing identity includes spectral recipe, source configuration, dates and clouds but no display colours',async()=>{
  const {routingEnvironmentIdentity}=await import('../public/satellite-environment.mjs');
  const latest=routingEnvironmentIdentity({},source),explicit=routingEnvironmentIdentity({from:'2015-01-01',to:'2026-12-03',cloudCover:5},source);
  assert.equal(latest,explicit);assert.equal(routingEnvironmentIdentity({displayLayer:'NDWI',opacity:.4},source),latest);
  assert.notEqual(routingEnvironmentIdentity({cloudCover:50},source),latest);
  assert.notEqual(routingEnvironmentIdentity({from:'2024-07-01',to:'2024-08-31'},source),latest);
  assert.throws(()=>routingEnvironmentIdentity({},null),/configured Sentinel-2 L2A/);
  assert.throws(()=>routingEnvironmentIdentity({from:'2024-01-01'},source),/both/);
  assert.throws(()=>routingEnvironmentIdentity({from:'2024-02-30',to:'2024-03-01'},source),/valid/);
  assert.throws(()=>routingEnvironmentIdentity({cloudCover:101},source),/cloud/);
});
test('automatic numeric routing requests the full archive with the same cloud limit and cutoff as imagery',async()=>{
  const {fetchRoutingEnvironment}=await import('../public/satellite-environment.mjs'),network=transport();
  const value=await fetchRoutingEnvironment(bounds,{source,...network});
  const query=new URL(network.urls[0],'http://local.test').searchParams;
  assert.equal(query.get('from'),'2015-01-01');assert.equal(query.get('to'),'2026-12-03');assert.equal(query.get('cloudCover'),'5');
  assert.equal(query.get('asOf'),ASOF);assert.equal(value.provenance.from,'2015-01-01');assert.equal(value.provenance.cloudCover,5);assert.equal(value.provenance.mosaic,'mostRecent');
});
test('satellite routing tile plan fits complete areas within a fixed budget without silently dropping tiles',async()=>{
  const {routingEnvironmentTiles}=await import('../public/satellite-environment.mjs');
  const small=routingEnvironmentTiles(bounds);assert.equal(small.z,13);assert.equal(small.tiles.length,1);
  const larger=routingEnvironmentTiles([150,-29,150.4,-28.6]);assert.equal(larger.z,12);assert.ok(larger.tiles.length<=64);
  assert.throws(()=>routingEnvironmentTiles([140,-38,155,-20]),/64 tiles/);
  for(const invalid of [[181,0,182,1],[170,0,-170,1],[0,89,1,90],[0,1,0,2],[0,NaN,1,2]])assert.throws(()=>routingEnvironmentTiles(invalid),/bounds|Mercator/);
});
test('numeric routing fetch returns bounded raw RGBA, study-only coverage and matching provenance',async()=>{
  const {fetchRoutingEnvironment}=await import('../public/satellite-environment.mjs'),network=transport(),progress=[];
  const value=await fetchRoutingEnvironment(bounds,{source,from:'2024-07-01',to:'2024-08-31',cloudCover:15,...network,onProgress:(...args)=>progress.push(args)});
  assert.equal(value.tiles.length,1);assert.equal(value.tiles[0].pixels,network.pixels);assert.equal(value.tiles[0].width,256);
  assert.equal(value.provenance.validPixels,value.provenance.totalPixels);assert.ok(value.provenance.totalPixels<65536,'coverage excludes pixels outside the study');
  assert.equal(value.provenance.validFraction,1);assert.equal(value.provenance.bandSpacingMeters,10);assert.equal(value.provenance.classificationSpacingMeters,20);
  assert.ok(value.provenance.sampleSpacingMeters>10&&value.provenance.sampleSpacingMeters<20);
  assert.equal(value.provenance.from,'2024-07-01');assert.equal(value.provenance.to,'2024-08-31');assert.equal(value.provenance.cloudCover,15);
  const url=new URL(network.urls[0],'http://local.test');assert.equal(url.searchParams.get('layer'),'TRUE_COLOR');assert.equal(url.searchParams.has('EVALSCRIPT'),false);
  assert.deepEqual(progress,[[1,1]]);assert.equal(value.provenance.tileHashes[0].sha256,'a'.repeat(64));
});
test('all-cloud, wrong spectral output, stale recipes and failed enabled inputs cannot silently become no-penalty routing',async()=>{
  const {fetchRoutingEnvironment}=await import('../public/satellite-environment.mjs');
  await assert.rejects(fetchRoutingEnvironment(bounds,{source,...transport({pixels:rgba(9,false)})}),/No clear.*broader/);
  await assert.rejects(fetchRoutingEnvironment(bounds,{source,...transport({pixels:rgba(9,true)})}),/display colours/);
  await assert.rejects(fetchRoutingEnvironment(bounds,{source,...transport({modify:m=>m.from='2020-01-01'})}),/identity/);
  await assert.rejects(fetchRoutingEnvironment(bounds,{source,...transport({modify:m=>{m.validPixels=1;m.observedPixels=1;}})}),/data mask/);
  await assert.rejects(fetchRoutingEnvironment(bounds,{source,...transport({status:503})}),/not configured/);
  await assert.rejects(fetchRoutingEnvironment(bounds,{source,...transport({status:409})}),/changed/);
  const controller=new AbortController();controller.abort();const network=transport();
  await assert.rejects(fetchRoutingEnvironment(bounds,{source,...network,signal:controller.signal}),{name:'AbortError'});assert.equal(network.urls.length,0);
});
test('snow and ice retain classification without being counted as valid water or vegetation indices',async()=>{
  const {fetchRoutingEnvironment}=await import('../public/satellite-environment.mjs');
  const value=await fetchRoutingEnvironment(bounds,{source,...transport({pixels:rgba(11,true)})});
  assert.equal(value.provenance.validPixels,0);assert.equal(value.provenance.validFraction,0);
  assert.equal(value.provenance.snowPixels,value.provenance.totalPixels);assert.equal(value.provenance.snowFraction,1);assert.equal(value.provenance.observedFraction,1);
  assert.equal(value.tiles[0].pixels[2],11);assert.equal(value.tiles[0].pixels[3],255);
});

test('opaque cloud and shadow markers survive PNG decoding without inflating observed coverage',async()=>{
  const {fetchRoutingEnvironment,routingEnvironmentTiles}=await import('../public/satellite-environment.mjs');
  const plan=routingEnvironmentTiles(bounds),tile=plan.tiles[0],scale=2**tile.z*256;
  const [w,n]=plan.projectedBounds,x=Math.floor(w*scale-tile.x*256),y=Math.floor(n*scale-tile.y*256);
  const pixels=rgba();
  pixels.set([0,0,3,255],(y*256+x)*4);
  pixels.set([0,0,9,255],(y*256+x+1)*4);
  pixels.set([0,0,2,255],(y*256+x+2)*4);
  const data=await fetchRoutingEnvironment(bounds,{source,...transport({pixels})});
  assert.equal(data.provenance.totalPixels-data.provenance.observedPixels,3);
  assert.equal(data.tiles[0].pixels[(y*256+x)*4+2],3);
  assert.equal(data.tiles[0].pixels[(y*256+x+2)*4+2],2);
});
