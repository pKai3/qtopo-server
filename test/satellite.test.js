const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadConfig } = require('../lib/config');
const { createCache } = require('../lib/cache');
const { createSatelliteTiles, satelliteCatalog, capabilityLayers, mercatorBounds, imagerySelection, acquisitionMetadata, environmentPixelCounts, ENVIRONMENT_EVALSCRIPT, ENVIRONMENT_RECIPE } = require('../lib/satellite');
// The lightweight JS job installs without native build scripts. The Docker
// release job requires these image-codec checks to run instead of skipping.
function nativeTest(name, run) {
  test(name, async t=>{
    try { require('canvas'); }
    catch(error) {
      if(process.env.QTOPO_RUN_NATIVE_TESTS==='1')throw error;
      t.skip('Native canvas is unavailable');return;
    }
    await run(t);
  });
}
const INSTANCE = '12345678-1234-1234-1234-123456789abc';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/YYbL4QAAAAASUVORK5CYII=', 'base64');
const JPEG = Buffer.from([255,216,255,224,0,0,255,217]);
const CAPABILITIES = '<WMS_Capabilities><Capability><Layer><Title>Root title</Title><Layer><Name>TRUE-COLOR</Name><Title>True colour</Title></Layer><Layer><Name>NDVI</Name><Title>Vegetation &amp; health</Title></Layer></Layer></Capability></WMS_Capabilities>';

test('numeric satellite evalscript computes NDWI and NDVI from reflectance and masks uncertain scenes',()=>{
  const {evaluatePixel,setup}=require('node:vm').runInNewContext(`${ENVIRONMENT_EVALSCRIPT};({evaluatePixel,setup})`);
  assert.equal(setup().output.sampleType,'UINT8');assert.deepEqual(Array.from(setup().input),['B03','B04','B08','SCL','dataMask']);
  const scene={B03:.3,B04:.1,B08:.5,SCL:4,dataMask:1},value=Array.from(evaluatePixel(scene));
  assert.deepEqual(value,[96,213,4,255]);
  for(const SCL of [0,1,7])assert.equal(evaluatePixel({...scene,SCL})[3],0);
  for(const SCL of [2,3,8,9,10])assert.deepEqual(Array.from(evaluatePixel({...scene,SCL})),[0,0,SCL,255]);
  assert.deepEqual(Array.from(evaluatePixel({...scene,SCL:11})),[0,0,11,255]);
  for(const SCL of [4,5,6])assert.equal(evaluatePixel({...scene,SCL})[3],255);
  assert.equal(evaluatePixel({...scene,dataMask:0})[3],0);
  assert.equal(evaluatePixel({...scene,B03:0,B08:0})[3],0);
  assert.equal(evaluatePixel({...scene,B04:0,B08:0})[3],0);
  const pixels=new Uint8Array(256*256*4);pixels.set(value);
  assert.deepEqual(environmentPixelCounts(pixels),{validPixels:1,snowPixels:0,observedPixels:1,totalPixels:65536});
  pixels.set([0,0,9,255]);assert.equal(environmentPixelCounts(pixels).validPixels,0);
  pixels[0]=96;assert.throws(()=>environmentPixelCounts(pixels),/L2A/);
  pixels[2]=4;pixels[3]=128;assert.throws(()=>environmentPixelCounts(pixels),/incompatible/);
});

test('numeric satellite tiles pin a safe spectral recipe, mask coverage and exact temporal identity',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-environment-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const seen=[],pixels=new Uint8Array(256*256*4);pixels.set([96,213,4,255]);let fail=false;
  const cache=createCache({fetchImpl:async url=>{seen.push(url);return new Response(fail?'Service error':PNG,{status:fail?400:200});}});t.after(()=>cache.close());
  const config={...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE,COPERNICUS_LAYERS:'["TRUE_COLOR","NDVI"]'}),resourceDir:root};
  const satellite=createSatelliteTiles(config,cache,{now:()=>new Date('2026-12-03T00:30:00Z'),readPixels:async()=>pixels});
  const descriptor=(await satellite.catalog())[1].routingEnvironment,url=new URL(descriptor.tiles[0],'http://local.test');
  assert.equal(descriptor.available,true);assert.equal(descriptor.layer,'TRUE_COLOR');assert.equal(descriptor.recipe,ENVIRONMENT_RECIPE);
  const query={...Object.fromEntries(url.searchParams),from:'2024-07-01',to:'2024-08-31',cloudCover:'20',EVALSCRIPT:'unsafe',LAYERS:'other',layer:'TRUE_COLOR'};
  const tile={z:13,x:1221,y:2697},result=await satellite.readEnvironment(tile,undefined,query),params=new URL(seen[0]).searchParams;
  assert.equal(params.get('LAYERS'),'TRUE_COLOR');assert.equal(params.get('EVALSCRIPT'),Buffer.from(ENVIRONMENT_EVALSCRIPT).toString('base64'));
  assert.equal(params.get('TIME'),'2024-07-01/2024-08-31');assert.equal(params.get('MAXCC'),'20');
  assert.equal(params.get('UPSAMPLING'),'NEAREST');assert.equal(params.get('DOWNSAMPLING'),'NEAREST');assert.equal(params.get('SHOWLOGO'),'false');
  assert.equal(result.provenance.validPixels,1);assert.equal(result.provenance.totalPixels,65536);assert.equal(result.provenance.collection,'sentinel-2-l2a');
  assert.equal(JSON.stringify(result.provenance).includes(INSTANCE),false);assert.match(result.provenance.sha256,/^[a-f0-9]{64}$/);
  await satellite.readEnvironment(tile,undefined,query);assert.equal(seen.length,1);
  const changed=await satellite.readEnvironment(tile,undefined,{...query,cloudCover:'50'});assert.notEqual(changed.path,result.path);
  await assert.rejects(satellite.readEnvironment({z:11,x:1,y:1},undefined,query),/zoom 12 or 13/);
  await assert.rejects(satellite.readEnvironment(tile,undefined,{...query,v:'old'}),/configuration changed/);
  await assert.rejects(satellite.readEnvironment(tile,undefined,{...query,layer:'NDVI'}),/layer changed/);
  pixels[3]=0;assert.equal((await satellite.readEnvironment(tile,undefined,query)).provenance.validPixels,0,'transparent is a valid unknown-data tile, not a failed request');
  fail=true;await assert.rejects(satellite.readEnvironment({...tile,x:1222},undefined,query),error=>/Sentinel-2 L2A with SCL/.test(error.message)&&!error.message.includes(INSTANCE));
});

test('Copernicus configuration is opt-in, validates setup and keeps instance IDs out of the public catalog',()=>{
  const defaults=loadConfig({});
  assert.equal(satelliteCatalog(defaults)[1].available,false);
  assert.equal(defaults.copernicus.maxCloudCover,5);
  assert.equal(satelliteCatalog({})[1].defaults.cloudCover,5,'catalog fallback agrees with the installation default');
  for(const value of ['0','20'])assert.equal(loadConfig({COPERNICUS_MAX_CLOUD:value}).copernicus.maxCloudCover,Number(value),'explicit installation limits are preserved');
  const config=loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE,COPERNICUS_TIME:'2026-06-01/2026-08-31',COPERNICUS_LAYERS:'["TRUE-COLOR",{"id":"NDVI","label":"Vegetation"}]'});
  const catalog=satelliteCatalog(config,'http://localhost');
  assert.equal(catalog[0].maxzoom,17);assert.equal(catalog[1].defaultLayer,'TRUE-COLOR');
  assert.deepEqual(catalog[1].defaults,{from:'2026-06-01',to:'2026-08-31',cloudCover:5});
  assert.equal(JSON.stringify(catalog).includes(INSTANCE),false);
  assert.equal(satelliteCatalog(loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE}), '', [{id:'AGRICULTURE',label:'Agriculture'},{id:'TRUE_COLOR',label:'Natural colour'}])[1].defaultLayer,'TRUE_COLOR','the standard Simple L2A spelling still defaults to natural colour');
  for(const [key,value] of [['COPERNICUS_INSTANCE_ID','https://bad.invalid'],['COPERNICUS_LAYER','TRUE-COLOR,NDVI'],['COPERNICUS_TIME','2026-02-30/2026-03-10'],['COPERNICUS_TIME','2026-09-01/2026-01-01'],['COPERNICUS_MAX_CLOUD','101'],['COPERNICUS_LAYERS','["NDVI","NDVI"]'],['COPERNICUS_LAYERS','{}']])assert.throws(()=>loadConfig({[key]:value}),new RegExp(key));
});

test('capabilities discovery reads layer names and titles without treating XML content as commands',()=>{
  assert.deepEqual(capabilityLayers(Buffer.from(CAPABILITIES)),[{id:'TRUE-COLOR',label:'True colour'},{id:'NDVI',label:'Vegetation & health'}]);
  assert.throws(()=>capabilityLayers(Buffer.from('<ServiceException>bad instance</ServiceException>')),/no usable/);
  const xml='<x:Layer xmlns:x="urn:example"><x:Title>Root</x:Title><x:Layer><x:Name>SWIR</x:Name><x:Title>Infrared &#38; rock</x:Title></x:Layer></x:Layer>';
  assert.deepEqual(capabilityLayers(Buffer.from(xml)),[{id:'SWIR',label:'Infrared & rock'}]);
});

test('layer refresh bypasses only capabilities cache, coalesces clicks and retains usable layers while pending or failed',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-refresh-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let count=0,body=CAPABILITIES,gate,release,status=200,clock=new Date('2026-12-03T00:00:00Z');
  const cache=createCache({fetchImpl:async()=>{count++;if(gate)await gate;return new Response(body,{status});}});t.after(()=>cache.close());
  const config={...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE}),resourceDir:root};
  const source=createSatelliteTiles(config,cache,{catalogTimeoutMs:1000,now:()=>clock});
  assert.equal((await source.catalog())[1].layers.length,2);assert.equal(count,1);
  body=CAPABILITIES.replace('</Layer></Capability>','<Layer><Name>NDWI</Name><Title>Water index</Title></Layer></Layer></Capability>');
  assert.equal((await source.catalog())[1].layers.length,2,'ordinary requests use the fresh cache');
  gate=new Promise(resolve=>{release=resolve;});
  const pending=(await source.catalog('',{refresh:true}))[1];
  assert.equal(pending.pending,true);assert.equal(pending.available,true);assert.equal(pending.layers.length,2);
  const second=source.catalog('',{refresh:true});release();
  assert.equal((await second)[1].layers.length,3);assert.equal(count,2,'concurrent refreshes share one upstream request');
  assert.equal((await source.catalog('',{refresh:true}))[1].layers.length,3);assert.equal(count,2,'repeat clicks within five seconds are throttled');
  clock=new Date('2026-12-03T00:00:06Z');status=503;
  const failed=(await source.catalog('',{refresh:true}))[1];
  assert.equal(failed.refreshFailed,true);assert.equal(failed.available,true);assert.equal(failed.layers.length,3);assert.equal(count,3);
  assert.equal(JSON.stringify(failed).includes(INSTANCE),false);
});

test('ordinary layer discovery refreshes after one minute and explicit allowlists stay authoritative',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-refresh-age-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const seen=[];const cache=createCache({fetchImpl:async()=>new Response(CAPABILITIES)});t.after(()=>cache.close());
  const wrapped={get:options=>{seen.push(options);return cache.get(options);}};
  const config={...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE}),resourceDir:root},source=createSatelliteTiles(config,wrapped);
  await source.catalog();assert.equal(seen[0].ttl,60000);
  const old=new Date(Date.now()-61000);await fs.utimes(seen[0].file,old,old);
  await source.catalog();assert.equal(cache.stats.misses,2);
  const explicit=createSatelliteTiles({...config,copernicus:{...config.copernicus,layers:[{id:'NDVI',label:'Vegetation'}]}},wrapped);
  const catalog=await explicit.catalog('',{refresh:true});assert.deepEqual(catalog[1].layers,[{id:'NDVI',label:'Vegetation'}]);assert.equal(seen.length,2);
});

test('satellite transport discovers layers, bounds requests, isolates recipes and refuses upstream errors',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-satellite-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const seen=[],logs=[];let status=200,body;
  const cache=createCache({logger:{log:(...args)=>logs.push(args.join(' '))},fetchImpl:async url=>{
    seen.push(url);if(url.includes('GetCapabilities'))return new Response(CAPABILITIES);
    return new Response(body??(url.includes('copernicus')?PNG:JPEG),{status});
  }});t.after(()=>cache.close());
  let clock=new Date('2026-12-03T00:00:01Z');
  const config={...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE}),resourceDir:root},source=createSatelliteTiles(config,cache,{now:()=>clock});
  let catalog=await source.catalog('http://localhost');assert.deepEqual(catalog[1].layers.map(layer=>layer.id),['TRUE-COLOR','NDVI']);
  assert.equal(catalog[1].available,true);await source.catalog();assert.equal(seen.length,1);
  const tile={z:12,x:2020,y:1360},query={layer:'NDVI',from:'2026-06-01',to:'2026-06-30',cloudCover:'15'};
  const result=await source.readTile('copernicus',tile,undefined,query);assert.deepEqual(await fs.readFile(result.path),PNG);
  await source.readTile('copernicus',tile,undefined,query);assert.equal(seen.length,2);
  let url=new URL(seen[1]);assert.equal(url.origin,'https://sh.dataspace.copernicus.eu');assert.equal(url.searchParams.get('TIME'),'2026-06-01/2026-06-30');
  assert.equal(url.searchParams.get('LAYERS'),'NDVI');assert.equal(url.searchParams.get('MAXCC'),'15');assert.equal(url.searchParams.get('CRS'),'EPSG:3857');
  assert.deepEqual(url.searchParams.get('BBOX').split(',').map(Number),mercatorBounds(tile));
  const another=await source.readTile('copernicus',tile,undefined,{...query,cloudCover:'30'});assert.notEqual(another.path,result.path);
  const latest=await source.readTile('copernicus',tile);url=new URL(seen.at(-1));
  assert.equal(url.searchParams.get('TIME'),'2015-01-01/2026-12-03');
  assert.equal(url.searchParams.get('MAXCC'),'5');assert.equal(url.searchParams.get('PRIORITY'),'mostRecent','automatic selection retains newest eligible imagery rather than choosing the least cloudy scene across all time');
  clock=new Date('2026-12-04T00:00:01Z');const nextDay=await source.readTile('copernicus',tile);assert.notEqual(nextDay.path,latest.path);assert.equal(new URL(seen.at(-1)).searchParams.get('TIME'),'2015-01-01/2026-12-04');
  for(const query of [{layer:'SECRET'},{layer:['NDVI','TRUE-COLOR']},{from:'2026-01-01'},{from:'2026-02-30',to:'2026-03-01'},{from:'2026-12-01',to:'2026-01-01'},{cloudCover:'Infinity'},{cloudCover:['20','30']}])await assert.rejects(source.readTile('copernicus',tile,undefined,query),error=>error.status===400);
  await assert.rejects(source.readTile('copernicus',{...tile,z:17}),/coordinates/);
  const world=await source.readTile('world-imagery',tile);assert.equal(world.contentType,'image/jpeg');assert.equal(seen.at(-1),`https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/12/1360/2020`);
  await source.readTile('world-imagery',{...tile,z:17});
  const requests=seen.length;
  await assert.rejects(source.readTile('world-imagery',{...tile,z:18}),/coordinates/);
  assert.equal(seen.length,requests,'unsupported zooms never reach upstream');
  assert.equal(logs.join('\n').includes(INSTANCE),false,'instance authentication must not be logged');
  const errorTile={...tile,x:2021};status=401;await assert.rejects(source.readTile('copernicus',errorTile),/401/);
  status=200;body=Buffer.from('<ServiceException>wrong layer</ServiceException>');await assert.rejects(source.readTile('copernicus',errorTile),/PNG or JPEG/);
  body=PNG;assert.equal((await source.readTile('copernicus',errorTile)).empty,false,'error documents are not cached');
  const unconfigured=createSatelliteTiles({...config,copernicus:{instanceId:''}},cache);await assert.rejects(unconfigured.readTile('copernicus',tile),error=>error.status===503);
});

test('automatic selection searches the full archive through today while explicit historical dates are preserved',()=>{
  const settings={layer:'TRUE_COLOR',time:'2024-07-01/2024-08-31',maxCloudCover:20},now=new Date('2026-12-03T01:00:00+10:00');
  assert.deepEqual(imagerySelection(settings,{from:'',to:''},now),{layer:'TRUE_COLOR',from:'2015-01-01',to:'2026-12-02',cloudCover:20});
  assert.equal(imagerySelection(settings,{},now).from,'2024-07-01','omitted query dates use the server default');
  assert.deepEqual(imagerySelection(settings,{from:'2023-01-01',to:'2023-01-31',cloudCover:0},now),{layer:'TRUE_COLOR',from:'2023-01-01',to:'2023-01-31',cloudCover:0});
});

test('acquisition metadata distinguishes absent imagery, unknown dates and valid scene dates without publishing upstream paths',()=>{
  const feature=properties=>({type:'FeatureCollection',features:[{properties}]}),parse=value=>acquisitionMetadata(Buffer.from(JSON.stringify(value)));
  assert.deepEqual(parse({type:'FeatureCollection',features:[]}),{status:'no-data',dates:[],acquiredAt:[]});
  assert.equal(parse(feature({date:'2024-08-28',out4:'0'})).status,'no-data');
  assert.equal(parse(feature({date:'2024-02-30',out1:'0.5'})).status,'unavailable');
  assert.equal(parse(feature({out1:'0.5'})).status,'unavailable');
  assert.equal(parse({type:'FeatureCollection',features:[{}]}).status,'unavailable');
  const parsed=parse(feature({date:'2024-08-28',time:'19:40:20.981',path:'private/path',out4:'1'}));
  assert.deepEqual(parsed,{status:'ready',dates:['2024-08-28'],acquiredAt:['2024-08-28T19:40:20.981Z']});
  assert.throws(()=>parse({error:'no metadata'}),/Invalid Copernicus acquisition/);
});

test('acquisition dates use the displayed recipe and verify a single-date rendering against the cached image',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-satellite-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const different=Buffer.concat([PNG,Buffer.from([1])]),seen=[];
  const scene=date=>JSON.stringify({type:'FeatureCollection',features:[{properties:{date,time:'19:40:20.981',out4:'1'}}]});
  let metadata=scene('2024-08-28'),verification=PNG,pixelMode='mismatch';
  const cache=createCache({fetchImpl:async url=>{seen.push(url);const params=new URL(url).searchParams;
    return new Response(params.get('REQUEST')==='GetFeatureInfo'?metadata:params.get('TIME').startsWith('2024-08-')?verification:PNG);
  }});t.after(()=>cache.close());
  const clock=new Date('2026-12-03T00:29:00Z');
  const source=createSatelliteTiles({...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE,COPERNICUS_LAYERS:'["TRUE-COLOR"]'}),resourceDir:root},cache,{
    now:()=>clock,readPixel:async bytes=>pixelMode==='transparent'?[0,0,0,0]:[pixelMode==='match'||bytes.equals(PNG)?10:20,20,30,255],
  });
  const tile={z:13,x:1221,y:2697},query={layer:'TRUE-COLOR',from:'2024-07-01',to:'2024-08-31',cloudCover:'20',asOf:'2026-12-03T00:00:00.000Z',i:'128',j:'128'};
  assert.equal((await source.readAcquisition(tile,undefined,query)).reason,'image-not-cached');assert.equal(seen.length,0);
  const image=await source.readTile('copernicus',tile,undefined,query);
  const result=await source.readAcquisition(tile,undefined,query);
  assert.equal(result.status,'ready');assert.deepEqual(result.dates,['2024-08-28']);assert.equal(result.scope,'pixel');assert.deepEqual(result.pixel,{i:128,j:128});
  assert.equal(JSON.stringify(result).includes(INSTANCE),false);assert.equal(seen.length,3);
  const map=new URL(seen[0]).searchParams,info=new URL(seen[1]).searchParams,verified=new URL(seen[2]).searchParams;
  for(const key of ['LAYERS','BBOX','WIDTH','HEIGHT','MAXCC','PRIORITY','TIME'])assert.equal(info.get(key),map.get(key));
  assert.equal(info.get('I'),'128');assert.equal(info.get('J'),'128');assert.equal(info.get('QUERY_LAYERS'),'TRUE-COLOR');
  assert.equal(verified.get('TIME'),'2024-08-28/2024-08-28');
  await source.readAcquisition(tile,undefined,query);assert.equal(seen.length,3,'metadata and verification images are cached');
  metadata=scene('2024-08-27');verification=different;
  assert.equal((await source.readAcquisition(tile,undefined,{...query,j:'129'})).reason,'pixel-mismatch');
  pixelMode='match';assert.equal((await source.readAcquisition(tile,undefined,{...query,j:'129'})).status,'ready','mixed-date tiles can verify the queried pixel without whole-image equality');
  metadata=JSON.stringify({type:'FeatureCollection',features:[]});pixelMode='transparent';
  assert.equal((await source.readAcquisition(tile,undefined,{...query,j:'130'})).status,'no-data');
  pixelMode='match';assert.equal((await source.readAcquisition(tile,undefined,{...query,j:'130'})).status,'unavailable','an empty service response cannot hide a still-visible cached pixel');
  metadata=scene('2024-08-28');await fs.writeFile(image.path,different);
  const before=seen.filter(url=>url.includes('GetFeatureInfo')).length;
  assert.equal((await source.readAcquisition(tile,undefined,query)).status,'ready');
  assert.equal(seen.filter(url=>url.includes('GetFeatureInfo')).length,before+1,'changing cached pixels invalidates the metadata identity');
  for(const invalid of [{i:'256'},{j:'-1'},{i:['1','2']},{i:'1.5'},{asOf:'2026-12-03'},{asOf:'2027-01-01T00:00:00.000Z'},{asOf:'2026-02-30T00:00:00.000Z'}])await assert.rejects(source.readAcquisition(tile,undefined,{...query,...invalid}),error=>error.status===400);
});

test('catalog cutoffs are stable within an hour and pin Latest image and metadata time ranges',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-satellite-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const config={...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE,COPERNICUS_LAYERS:'["TRUE-COLOR"]'}),resourceDir:root};
  const a=satelliteCatalog(config,'',undefined,new Date('2026-12-02T23:01:00Z'))[1],b=satelliteCatalog(config,'',undefined,new Date('2026-12-02T23:59:00Z'))[1];
  assert.equal(a.tiles[0],b.tiles[0]);assert.equal(a.acquisitionUrl.replace('.json?', '.png?'),a.tiles[0]);
  let requested;const cache=createCache({fetchImpl:async url=>{requested=new URL(url);return new Response(PNG);}});t.after(()=>cache.close());
  const source=createSatelliteTiles(config,cache,{now:()=>new Date('2026-12-03T00:29:00Z')});
  const asOf=new URL(a.tiles[0],'http://localhost').searchParams.get('asOf');
  await source.readTile('copernicus',{z:13,x:1221,y:2697},undefined,{from:'',to:'',asOf});
  assert.equal(requested.searchParams.get('TIME'),'2015-01-01/2026-12-02T23:00:00.000Z','rollover cannot change the dates of an installed rendering recipe');
});

test('Copernicus requests unbranded tiles with fresh browser and server cache identities while retaining attribution',async()=>{
  const config={...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE,COPERNICUS_LAYERS:'["TRUE-COLOR"]'}),resourceDir:'/private/cache'};
  const requests=[],source=createSatelliteTiles(config,{get:async request=>{requests.push(request);return {path:request.file};}});
  const tile={z:12,x:2020,y:1360},query={from:'2024-07-01',to:'2024-08-31'};
  const result=await source.readTile('copernicus',tile,undefined,query),url=new URL(requests[0].url);
  assert.equal(url.searchParams.get('SHOWLOGO'),'false');
  url.searchParams.delete('SHOWLOGO');
  const brandedRecipe=crypto.createHash('sha256').update(url.href).digest('hex').slice(0,24);
  assert.notEqual(result.path,path.join(config.resourceDir,'v2','satellite','copernicus',brandedRecipe,'12','2020','1360.image'),'previously cached branded tiles are not reused');
  const catalog=satelliteCatalog(config),brandedRevision=crypto.createHash('sha256').update(JSON.stringify(config.copernicus)).digest('hex').slice(0,16);
  assert.notEqual(new URL(catalog[1].tiles[0],'http://localhost').searchParams.get('v'),brandedRevision,'browser tile requests receive a new revision');
  assert.match(catalog[1].attribution,/Copernicus Sentinel data/);
  assert.match(catalog[1].attribution,/Copernicus Data Space Ecosystem/);
});

test('a configured layer allowlist works without capabilities and failed discovery stays unavailable',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-satellite-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let requests=0;
  const cache=createCache({fetchImpl:async()=>{requests++;return new Response(null,{status:403});}});t.after(()=>cache.close());
  const config={...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE,COPERNICUS_LAYERS:'[{"id":"NDVI","label":"Vegetation"}]'}),resourceDir:root};
  const catalog=await createSatelliteTiles(config,cache).catalog();assert.equal(catalog[1].defaultLayer,'NDVI');assert.equal(requests,0);
  const failed=await createSatelliteTiles({...config,copernicus:{...config.copernicus,layers:[]}},cache).catalog();assert.equal(failed[1].available,false);assert.deepEqual(failed[1].tiles,[]);
});

test('slow capabilities do not block the map catalog and populate it once ready',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-satellite-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let release,requests=0;const gate=new Promise(resolve=>{release=resolve;});
  const cache=createCache({fetchImpl:async()=>{requests++;await gate;return new Response(CAPABILITIES);}});t.after(()=>cache.close());
  const source=createSatelliteTiles({...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE}),resourceDir:root},cache,{catalogTimeoutMs:10});
  const pending=await source.catalog();assert.equal(pending[0].available,true);assert.equal(pending[1].available,false);assert.equal(pending[1].pending,true);
  release();let ready;
  for(let i=0;i<100;i++){ready=await source.catalog();if(ready[1].available&&!ready[1].pending)break;await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(ready[1].available,true);assert.equal(ready[1].pending,undefined);assert.equal(requests,1);assert.equal(ready[1].layers.length,2);
});

test('centre date metadata and pixel verification bypass queued viewport tiles without waiting for the whole map',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-satellite-date-priority-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const seen=[],release=[];let blocked=false;
  const cache=createCache({concurrency:1,fetchImpl:async url=>{
    const params=new URL(url).searchParams,request=params.get('REQUEST'),time=params.get('TIME');
    const kind=request==='GetFeatureInfo'?'metadata':time==='2024-08-28/2024-08-28'?'verification':'image';
    seen.push(kind);if(blocked)await new Promise(resolve=>release.push(resolve));
    return new Response(kind==='metadata'?JSON.stringify({type:'FeatureCollection',features:[{properties:{date:'2024-08-28',time:'19:40:20.981',out4:'1'}}]}):PNG);
  }});t.after(()=>{for(const resolve of release)resolve();cache.close();});
  const satellite=createSatelliteTiles({...loadConfig({COPERNICUS_INSTANCE_ID:INSTANCE,COPERNICUS_LAYERS:'["TRUE-COLOR"]'}),resourceDir:root},cache,{now:()=>new Date('2026-12-03T00:29:00Z')});
  const tile={z:13,x:1221,y:2697},query={layer:'TRUE-COLOR',from:'2024-07-01',to:'2024-08-31',cloudCover:'20',asOf:'2026-12-03T00:00:00.000Z',i:'128',j:'128'};
  await satellite.readTile('copernicus',tile,undefined,query);seen.length=0;blocked=true;
  const until=async predicate=>{for(let i=0;i<200&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,2));assert.ok(predicate());};
  const viewport=Array.from({length:6},(_,i)=>satellite.readTile('copernicus',{...tile,x:tile.x+i+1},undefined,query));
  await until(()=>cache.stats.downloads.queued===5);
  let date;const lookup=satellite.readAcquisition(tile,undefined,query).then(value=>{date=value;return value;});
  await until(()=>cache.stats.downloads.queued===6);
  release.shift()();await until(()=>seen.length===2);
  assert.equal(seen[1],'metadata','date lookup gets the first free slot before queued viewport imagery');
  release.shift()();
  await until(()=>seen.length===3);
  // The queue may start one waiting image while the metadata result is decoded.
  if(seen[2]==='image'){await until(()=>cache.stats.downloads.queued===5);release.shift()();await until(()=>seen.length===4);}
  assert.equal(seen.at(-1),'verification');release.shift()();await lookup;
  assert.equal(date.status,'ready');assert.deepEqual(date.dates,['2024-08-28']);
  assert.ok(seen.filter(kind=>kind==='image').length<6,'the verified centre date is ready before unrelated tiles finish');
  blocked=false;for(const resolve of release.splice(0))resolve();await Promise.all(viewport);
  assert.equal(cache.stats.peakDownloads,1);
});

test('Regional requests imagery by tile location and falls back to World on missing coverage',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-regional-satellite-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const seen=[];let qldMissing=false;
  const cache=createCache({fetchImpl:async url=>{
    seen.push(url);
    return qldMissing&&url.includes('LatestStateProgram_AllUsers')?new Response(null,{status:404}):new Response(JPEG);
  }});t.after(()=>cache.close());
  const tile=(lng,lat,z=13)=>{const n=2**z;return {z,x:Math.floor((lng+180)/360*n),y:Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*n/2)};};
  const qld=tile(153.02,-27.47),nsw=tile(150.3,-33.7),elsewhere=tile(-123.1,49.25);
  const config={...loadConfig({}),resourceDir:root};
  const defaultSource=createSatelliteTiles(config,cache);
  const selected=(await defaultSource.catalog()).find(s=>s.id==='best-regional');
  assert.equal(selected.maxzoom,20);
  assert.match(selected.attribution,/State of Queensland/);
  await defaultSource.readTile('best-regional',qld);
  assert.equal(seen.length,1);assert.match(seen[0],/LatestStateProgram_AllUsers/);
  await defaultSource.readTile('best-regional',nsw);assert.match(seen.at(-1),/World_Imagery/);
  const enabled=createSatelliteTiles({...config,nswRegionalImagery:true},cache);
  await enabled.readTile('best-regional',nsw);assert.match(seen.at(-1),/NSWWebImagery/);
  await enabled.readTile('best-regional',elsewhere);assert.match(seen.at(-1),/World_Imagery/);
  qldMissing=true;
  await enabled.readTile('best-regional',tile(152.75,-27.63));
  assert.match(seen.at(-2),/LatestStateProgram_AllUsers/);
  assert.match(seen.at(-1),/World_Imagery/);
  await assert.rejects(enabled.readTile('best-regional',tile(152,-27,21)),/coordinates/);
});

nativeTest('Vicmap Aerial is opt-in, requests WMTS PNG tiles and preserves the World fallback',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-vic-satellite-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {createCanvas,loadImage}=require('canvas'),canvas=createCanvas(256,256),ctx=canvas.getContext('2d');
  ctx.fillStyle='#e02020';ctx.fillRect(0,0,256,256);const opaque=canvas.toBuffer('image/png');
  ctx.clearRect(0,0,128,256);const partial=canvas.toBuffer('image/png');
  ctx.fillStyle='#1040e0';ctx.fillRect(0,0,256,256);const world=canvas.toBuffer('image/jpeg');
  const seen=[];let imagery=opaque;
  const cache=createCache({fetchImpl:async url=>{
    const request=new URL(url);seen.push(request);
    return new Response(request.hostname==='base.maps.vic.gov.au'?imagery:world);
  }});t.after(()=>cache.close());
  const n=2**16,melbourne={z:16,x:Math.floor((144.9631+180)/360*n),y:Math.floor((1-Math.asinh(Math.tan(-37.8136*Math.PI/180))/Math.PI)*n/2)};
  const make=env=>createSatelliteTiles({...loadConfig(env),resourceDir:root},cache);
  const off=make({});assert.doesNotMatch((await off.catalog()).find(s=>s.id==='best-regional').attribution,/Vicmap/);
  await off.readTile('best-regional',melbourne);assert.match(seen.pop().pathname,/World_Imagery/);
  const on=make({VIC_REGIONAL_IMAGERY_ENABLED:'1'});
  const source=(await on.catalog()).find(s=>s.id==='best-regional');
  assert.match(source.attribution,/Vicmap Aerial/);assert.match(source.description,/Victoria/);
  const result=await on.readTile('best-regional',melbourne);
  assert.deepEqual(result.bytes,opaque);assert.equal(seen.length,1);
  assert.deepEqual(await on.readFallbackLabel(melbourne),{anchor:null});
  const {hostname,searchParams}=seen.pop();assert.equal(hostname,'base.maps.vic.gov.au');
  for(const [k,v] of Object.entries({LAYER:'AERIAL_WM_256',TILEMATRIXSET:'EPSG:3857:256',TILEMATRIX:melbourne.z,TILECOL:melbourne.x,TILEROW:melbourne.y,FORMAT:'image/png'}))
    assert.equal(searchParams.get(k),String(v));
  imagery=partial;
  const composed=await on.readTile('best-regional',{...melbourne,x:melbourne.x+1});
  assert.equal(composed.contentType,'image/png');assert.match(seen.at(-1).pathname,/World_Imagery/);
  ctx.drawImage(await loadImage(composed.data),0,0);
  assert.ok(ctx.getImageData(32,100,1,1).data[2]>200);
  assert.ok(ctx.getImageData(200,100,1,1).data[0]>200);
  seen.length=0;
  const regional=await on.readTile('best-regional',{...melbourne,x:melbourne.x+2},undefined,{worldFallback:'0'});
  assert.ok(seen.length&&seen.every(url=>url.hostname==='base.maps.vic.gov.au'));
  ctx.clearRect(0,0,256,256);ctx.drawImage(await loadImage(regional.data),0,0);
  assert.equal(ctx.getImageData(32,100,1,1).data[3],0);
  assert.ok(ctx.getImageData(200,100,1,1).data[0]>200);
});

nativeTest('BC imagery indexes all aerial mosaics, preserving the fallback outside coverage',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-bc-satellite-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {createCanvas,loadImage}=require('canvas'),canvas=createCanvas(256,256),ctx=canvas.getContext('2d');
  ctx.fillStyle='#e02020';ctx.fillRect(128,0,128,256);const partial=canvas.toBuffer('image/png');
  ctx.fillStyle='#1040e0';ctx.fillRect(0,0,256,256);const world=canvas.toBuffer('image/jpeg');
  const seen=[];
  const cache=createCache({fetchImpl:async url=>{
    const request=new URL(url);seen.push(request);
    return new Response(request.hostname==='openmaps.gov.bc.ca'?partial:world);
  }});t.after(()=>cache.close());
  const tile=(lng,lat,z=16)=>{const n=2**z;return {z,x:Math.floor((lng+180)/360*n),y:Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*n/2)};};
  const squamish=tile(-123.163,49.6881),whistler=tile(-122.9574,50.1163);
  const make=env=>createSatelliteTiles({...loadConfig(env),resourceDir:root},cache);
  const off=make({});await off.readTile('best-regional',squamish);
  assert.match(seen.pop().pathname,/World_Imagery/);
  const on=make({BC_REGIONAL_IMAGERY_ENABLED:'1'});
  assert.match((await on.catalog()).find(s=>s.id==='best-regional').attribution,/GeoBC/);
  const result=await on.readTile('best-regional',squamish);
  const [bc]=seen.splice(0);assert.equal(bc.hostname,'openmaps.gov.bc.ca');
  assert.equal(bc.searchParams.get('CRS'),'EPSG:3857');
  assert.equal(bc.searchParams.get('TRANSPARENT'),'TRUE');
  assert.equal(bc.searchParams.get('BBOX'),mercatorBounds(squamish).join(','));
  assert.match(bc.searchParams.get('LAYERS'),/sea_2sky.*squamish_xc200mm/);
  assert.doesNotMatch(bc.searchParams.get('LAYERS'),/whistler/);
  ctx.drawImage(await loadImage(result.data),0,0);
  assert.ok(ctx.getImageData(32,100,1,1).data[2]>200);
  assert.ok(ctx.getImageData(200,100,1,1).data[0]>200);
  await on.readTile('best-regional',whistler);
  assert.match(seen.find(u=>u.hostname==='openmaps.gov.bc.ca').searchParams.get('LAYERS'),/whistler_xc100mm/);
  seen.length=0;
  await on.readTile('best-regional',tile(-135.05,60.72));
  await on.readTile('best-regional',tile(-123.163,49.6881,11));
  assert.equal(seen.length,2);assert.ok(seen.every(u=>u.pathname.includes('World_Imagery')));
  seen.length=0;
  await on.readTile('best-regional',tile(-119.4956,49.8879));
  const okanagan=seen.find(u=>u.hostname==='openmaps.gov.bc.ca').searchParams.get('LAYERS');
  assert.match(okanagan,/okanagan_lake_xc200mm/);
  assert.doesNotMatch(okanagan,/paintedrelief|hillshade|map_scans|_l5_/);
});

test('BC matte repair keys contiguous near-white gaps but not isolated white details',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'), n=32,rgba=new Uint8ClampedArray(n*n*4);
  const write=(x,y,c)=>rgba.set([...c,255],(y*n+x)*4),get=(x,y)=>Array.from(rgba.slice((y*n+x)*4,(y*n+x)*4+4));
  for(let y=0;y<n;y++)for(let x=0;x<n;x++)write(x,y,x<12?[251+(x%3),253,252]:[78,139,79]);
  for(let y=10;y<14;y++)for(let x=20;x<24;x++)write(x,y,[255,255,255]);
  assert.equal(repairBcMatte(rgba,n),true);
  assert.equal(get(0,0)[3],0);assert.equal(get(11,10)[3],0);
  assert.deepEqual(get(12,10),[78,139,79,255]);
  assert.deepEqual(get(20,10),[255,255,255,255]);
  assert.equal(repairBcMatte(rgba,n,true),true);
  assert.ok(get(12,10)[0]>160);
  assert.ok(get(14,10)[0]>160);
  assert.deepEqual(get(15,10),[78,139,79,255]);
});

test('resampled matte still keys at other zooms and markers label only usable fallback areas',()=>{
  const {repairBcMatte,worldFallbackAnchor}=require('../lib/bc-imagery-matte');
  const mask=new Uint8ClampedArray(256*256*4);
  for(let i=0;i<mask.length;i+=4){
    const x=i/4%256,v=x<170?245+((i/4)%4):120;
    mask.set([v,v,v,255],i);
  }
  assert.equal(repairBcMatte(mask,256,true),true);
  assert.equal(mask[3],0,'large flat light-grey matte is removed');
  assert.equal(mask[(169*4)+3],0);assert.equal(mask[(170*4)+3],255);assert.ok(mask[170*4]>200);
  const [x,y]=worldFallbackAnchor(mask,256);
  for(let yy=y-10;yy<y+10;yy++)for(let xx=x-70;xx<x+70;xx++)assert.equal(mask[(yy*256+xx)*4+3],0);
  assert.deepEqual(worldFallbackAnchor(null,256),[128,128]);
  mask.fill(255);assert.equal(worldFallbackAnchor(mask,256),null);
});

test('BC repair removes black seam crumbs without punching through distant dark features',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=48,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const v=x<14?253:x>=15&&x<=18&&y>=16&&y<=20||x>=25&&x<=28&&y>=16&&y<=20?2:75;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  repairBcMatte(p,n);
  assert.equal(p[(18*n+16)*4+3],0);
  assert.equal(p[(18*n+26)*4+3],255);
});

nativeTest('Regional can label a full World fallback outside BC',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-fallback-label-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {createCanvas}=require('canvas'),c=createCanvas(256,256),ctx=c.getContext('2d');
  ctx.fillStyle='#335577';ctx.fillRect(0,0,256,256);const jpg=c.toBuffer('image/jpeg');
  const cache=createCache({fetchImpl:async url=>{assert.match(url,/World_Imagery/);return new Response(jpg);}});t.after(()=>cache.close());
  const satellite=createSatelliteTiles({...loadConfig({}),resourceDir:root},cache),tile={z:12,x:790,y:1600};
  const plain=await satellite.readTile('best-regional',tile),legacy=await satellite.readTile('best-regional',tile,undefined,{fallbackLabels:'1'});
  assert.equal(plain.contentType,'image/jpeg');
  assert.equal(legacy.contentType,'image/jpeg');
  assert.equal(legacy.path,plain.path);
  assert.deepEqual(await satellite.readFallbackLabel(tile),{anchor:[128,128]});
  const uncovered={...tile,x:tile.x+3};
  const regional=await satellite.readTile('best-regional',uncovered,undefined,{worldFallback:'0'});
  assert.equal(regional.contentType,'image/jpeg');
  assert.deepEqual(await fs.readFile(regional.path),jpg);
});

test('a large but ragged snow field is not mistaken for a tiled BC matte',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=64,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const v=y<47&&(y%4===0||x%5!==0)?253:90;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n,true),false);
  assert.ok(p.every((v,i)=>i%4!==3||v===255));
});

test('flat white padding is separated from connected snow without clearing snow highlights',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  for(const padding of [254,255]){
    const p=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const highlight=((x-30)/90)**2+((y-128)/110)**2<1;
      const snow=(x*7+y*13)%29<3?170:239+(x*3+y*7)%15;
      const v=x>=144?padding:highlight?254+(x+y)%2:snow;
      p.set([v,v,v,255],(y*n+x)*4);
    }
    repairBcMatte(p,n,false,undefined,false);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++)
      assert.equal(p[(y*n+x)*4+3],x>=144?0:255,'only the straight white margin clears');
  }
});

test('large L-shaped BC padding is keyed, but the same shape with textured snow is retained',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  const tile=(textured)=>{
    const rgba=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const i=(y*n+x)*4;
      const pale=y<79||(x>=208&&y<195);
      const v=pale?(textured?240+(x+y)%16:250+(x+y)%5):70;
      rgba.set([v,v,v,255],i);
    }
    return rgba;
  };
  const matte=tile(false),snow=tile(true);
  assert.equal(repairBcMatte(matte,n),true);
  assert.equal(matte[(180*n+230)*4+3],0,'clear the narrow leg of the L');
  assert.equal(matte[(180*n+128)*4+3],255,'retain adjacent imagery');
  assert.equal(repairBcMatte(snow,n),false);
});

nativeTest('BC fallback outline follows same-zoom coverage on both sides of a tile seam',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-bc-seam-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {createCanvas,loadImage}=require('canvas'),canvas=createCanvas(256,256),ctx=canvas.getContext('2d');
  const types={};
  ctx.fillStyle='#405060';ctx.fillRect(0,0,256,256);types.photo=canvas.toBuffer('image/png');
  ctx.clearRect(0,0,256,256);types.empty=canvas.toBuffer('image/png');
  ctx.fillStyle='#102080';ctx.fillRect(0,0,256,256);types.world=canvas.toBuffer('image/jpeg');
  const at=z=>{const n=2**z;return {z,x:Math.floor((-123.163+180)/360*n),y:Math.floor((1-Math.asinh(Math.tan(49.6881*Math.PI/180))/Math.PI)*n/2)};};
  const parent=at(14),child=at(15);
  const empty=new Set([mercatorBounds({...parent,x:parent.x+1}).join(','),mercatorBounds({...child,y:child.y-1}).join(',')]);
  const cache=createCache({fetchImpl:async url=>{
    const request=new URL(url);
    return new Response(request.hostname==='openmaps.gov.bc.ca'
      ?types[empty.has(request.searchParams.get('BBOX'))?'empty':'photo']:types.world);
  }});t.after(()=>cache.close());
  const tiles=createSatelliteTiles({...loadConfig({BC_REGIONAL_IMAGERY_ENABLED:'1'}),resourceDir:root},cache);
  for(const [tile,east,north] of [[parent,true,false],[child,false,true]]){
    const result=await tiles.readTile('best-regional',tile);
    ctx.drawImage(await loadImage(result.data),0,0);
    const red=(x,y)=>ctx.getImageData(x,y,1,1).data[0];
    assert.equal(red(255,128)>200,east);
    assert.equal(red(128,0)>200,north);
    assert.equal(red(128,128),64,'no grid or interior outline');
  }
});

test('flat stepped padding stays detectable in compact zoomed-out tiles',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  const p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const v=x<Math.floor(y/64+1)*34?254:75;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n),true);
  assert.equal(p[(220*n+120)*4+3],0);
  assert.equal(p[(30*n+120)*4+3],255);
});

test('uniform thin tile-edge matte is repaired without keying small bright details',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const v=(x>=231&&y>=65&&y<220)||(x>=100&&x<130&&y>=80&&y<105)?255:72;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n),true);
  assert.equal(p[(110*n+240)*4+3],0);
  assert.equal(p[(90*n+110)*4+3],255);
});

test('small BC padding fragments only extend across a confirmed adjacent gap',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const v=x<(y<100?0:y<118?30:y<136?20:0)?254:75;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  const noGap=new Uint8Array(n).fill(255);
  assert.equal(repairBcMatte(p,n,false,{west:noGap}),false);
  const adjacent=noGap.slice();adjacent.fill(0,100,136);
  assert.equal(repairBcMatte(p,n,false,{west:adjacent}),true);
  assert.equal(p[(115*n+15)*4+3],0);
  assert.equal(p[(115*n+34)*4+3],255);
});

test('angled near-white BC seams clear without erasing textured snow',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  for(const transpose of [false,true]){
    const tile=(snow)=>{
      const p=new Uint8ClampedArray(n*n*4);
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const [u,v]=transpose?[y,x]:[x,y];
        const pale=v<12+Math.floor(u*.87);
        const c=pale?(snow?240+(u+v)%16:251+(u+v)%5):72;
        p.set([c,c,c,255],(y*n+x)*4);
      }
      return p;
    };
    const matte=tile(false),snow=tile(true);
    assert.equal(repairBcMatte(matte,n),true);
    assert.equal(matte[(30*n+64)*4+3]===0,!transpose);
    assert.equal(matte[(64*n+30)*4+3]===0,transpose);
    assert.equal(repairBcMatte(snow,n),false);
  }
});

test('coarse, regular WMS stair steps are detected despite noisy matte values',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  for(const step of [12,32]){
    const patch=(isMatte)=>{
      const p=new Uint8ClampedArray(n*n*4);
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const k=(y*n+x)*4;
        const zigzag=isMatte?Math.floor(y/step)*step:Math.round(34*Math.sin(y/28));
        const v=x<45+zigzag?[246,251,253,255,251][(x+y)%5]:73;
        p.set([v,v,v,255],k);
      }
      return p;
    };
    const matte=patch(true),snow=patch(false);
    assert.equal(repairBcMatte(matte,n),true);
    assert.equal(matte[(90*n+50)*4+3],0);
    assert.equal(matte[(90*n+220)*4+3],255);
    assert.equal(repairBcMatte(snow,n),false);
  }
});

test('opaque almost-black BC padding clears, but dark water and shadows stay',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  const image=(full=false)=>{
    const p=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const v=full||x>=210?(x+y)%3:(x-90)**2+(y-120)**2<43**2?2:8+(x+y)%7;
      p.set([v,v,v,255],(y*n+x)*4);
    }
    return p;
  };
  const split=image(),full=image(true);
  assert.equal(repairBcMatte(split,n),true);
  assert.equal(split[(100*n+250)*4+3],0);
  assert.equal(split[(120*n+90)*4+3],255);
  assert.equal(split[(120*n+170)*4+3],255);
  assert.equal(repairBcMatte(full,n),true);
  assert.equal(full[(120*n+90)*4+3],0);
});

nativeTest('NSW overzooms its nearest available parent instead of asking for World',async t=>{
  const {createCanvas,loadImage}=require('canvas');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-nsw-aerial-parent-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const image=createCanvas(256,256),ctx=image.getContext('2d');
  for(const [x,y,colour] of [[0,0,'red'],[128,0,'lime'],[0,128,'blue'],[128,128,'white']]){
    ctx.fillStyle=colour;ctx.fillRect(x,y,128,128);
  }
  const jpeg=image.toBuffer('image/jpeg'),seen=[];let regionalAvailable=true;
  const cache=createCache({fetchImpl:async url=>{
    const match=/NSWWebImagery\/MapServer\/tile\/(\d+)\/(\d+)\/(\d+)/.exec(url);
    seen.push(match?match.slice(1).map(Number):['world']);
    return match&&(!regionalAvailable||Number(match[1])>18)?new Response(null,{status:404}):new Response(jpeg);
  }});
  t.after(()=>cache.close());
  const satellite=createSatelliteTiles({...loadConfig({NSW_REGIONAL_IMAGERY_ENABLED:'1'}),resourceDir:root},cache);
  const child={z:20,x:962101,y:628391};
  const result=await satellite.readTile('best-regional',child);
  assert.deepEqual(seen,[[20,628391,962101],[19,314195,481050],[18,157097,240525]]);
  assert.equal(result.contentType,'image/png');
  ctx.drawImage(await loadImage(result.data),0,0);
  const [r,g,b]=ctx.getImageData(128,128,1,1).data;
  assert.ok(b>240&&r<15&&g<15,'uses the bottom-left part of the ancestor, not the whole tile');
  assert.deepEqual(await satellite.readFallbackLabel(child),{anchor:null});
  assert.ok(seen.every(([z])=>z!=='world'));
  seen.length=0;regionalAvailable=false;
  const missing={...child,x:child.x+64};
  assert.deepEqual(await satellite.readFallbackLabel(missing),{anchor:[128,128]});
  assert.deepEqual(seen.map(([z])=>z),[20,19,18,17,16,'world']);
});

test('a straight flat black film margin clears even without red scan marks',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  const image=(withMarks,texture=false)=>{
    const p=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const cutoff=138+Math.floor(4*Math.sin(x/20));
      const v=y>=cutoff?3+(x+y)%(texture?11:4):90;
      const marked=withMarks&&y>=cutoff-2&&y<cutoff+3&&x%61<5;
      p.set(marked?[112,7,8,255]:[v,v,v,255],(y*n+x)*4);
    }
    return p;
  };
  const film=image(true),plain=image(false),water=image(false,true);
  assert.equal(repairBcMatte(film,n),true);
  assert.equal(film[(200*n+64)*4+3],0);
  assert.equal(film[(138*n+1)*4+3],0);
  assert.equal(film[(100*n+64)*4+3],255);
  assert.equal(repairBcMatte(plain,n),true);
  assert.equal(repairBcMatte(water,n),false);
});

test('near-black clipped scan fields fall back without erasing dark textured imagery',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  const image=(texture)=>{
    const p=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const included=!(x>=64&&x<96&&y>=64&&y<96)&&!(x>=128&&x<160&&y>=128&&y<160)&&!(x>=180&&x<212&&y>=180&&y<212);
      const v=included?(texture?2+(x+y)%13:3+((x+y)%17===0?2:(x+y)%37===0?3:0)):75;
      p.set([v,v,v,255],(y*n+x)*4);
    }
    return p;
  };
  const scan=image(false), water=image(true);
  assert.equal(repairBcMatte(scan,n),true);
  assert.equal(scan[(150*n+100)*4+3],0);
  assert.equal(scan[(70*n+70)*4+3],255);
  assert.equal(repairBcMatte(water,n),false);
});

test('thin black scan seams clear even with a resampled gap to the matte',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  const p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const strip=y>=236&&y<242&&x<170;
    const adjacent=x>=179&&x<187&&y>=234&&y<244;
    const isolated=x>=112&&x<126&&y>=110&&y<136;
    const v=strip||adjacent||isolated?3:65;
    p.set([v,v,v,y>=246?0:255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n),true);
  assert.equal(p[(237*n+50)*4+3],0);
  assert.equal(p[(239*n+181)*4+3],0);
  assert.equal(p[(125*n+116)*4+3],255);
  assert.equal(p[(245*n+116)*4+3],255);
});

test('BC outline follows broad edges without painting tiny holes or changing coverage',()=>{
  const {outlineBcFallback}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++)
    p.set([50,60,70,x<96||x===164&&y===164?0:255],(y*n+x)*4);
  const original=p.slice();
  assert.equal(outlineBcFallback(p,n),true);
  assert.ok(p[(100*n+97)*4]>180);
  assert.equal(p[(164*n+165)*4],50);
  assert.ok(p.every((v,i)=>i%4!==3||v===original[i]));
});

nativeTest('BC imagery remains untrimmed and skips neighbour and World lookup with fallback off',async t=>{
  const {createCanvas}=require('canvas'),c=createCanvas(256,256),ctx=c.getContext('2d');
  ctx.fillStyle='#fefefe';ctx.fillRect(0,0,256,256);
  ctx.fillStyle='#577766';ctx.fillRect(0,0,128,256);
  const png=c.toBuffer('image/png'),fetched=[];
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-bc-untrimmed-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const cache=createCache({fetchImpl:async url=>{fetched.push(url);return new Response(png);}});
  t.after(()=>cache.close());
  const satellite=createSatelliteTiles({...loadConfig({BC_REGIONAL_IMAGERY_ENABLED:'1'}),resourceDir:root},cache);
  const z=14,n=2**z,lon=-123.163,lat=49.6881;
  const tile={z,x:Math.floor((lon+180)/360*n),y:Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*n/2)};
  const result=await satellite.readTile('best-regional',tile,undefined,{worldFallback:'0'});
  assert.deepEqual(result.bytes,png);
  assert.equal(fetched.length,1);
  assert.match(fetched[0],/openmaps.gov.bc.ca/);
});

nativeTest('Regional still uses World Imagery when no regional tile is available and fallback is off',async t=>{
  const {createCanvas}=require('canvas');
  const world=createCanvas(256,256).toBuffer('image/jpeg');
  const fetched=[];
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-bc-missing-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const cache=createCache({fetchImpl:async url=>{
    fetched.push(url);
    return url.includes('openmaps.gov.bc.ca')?new Response(null,{status:404}):new Response(world);
  }});
  t.after(()=>cache.close());
  const satellite=createSatelliteTiles({...loadConfig({BC_REGIONAL_IMAGERY_ENABLED:'1'}),resourceDir:root},cache);
  t.after(()=>satellite.close());
  const location=z=>{
    const n=2**z,lon=-123.163,lat=49.6881;
    return {z,x:Math.floor((lon+180)/360*n),y:Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)*n/2)};
  };
  for(const z of [11,14]){
    const tile=location(z),start=fetched.length;
    const result=await satellite.readTile('best-regional',tile,undefined,{worldFallback:'0'});
    assert.equal(result.contentType,'image/jpeg');
    assert.deepEqual(await fs.readFile(result.path),world);
    assert.match(fetched.at(-1),/World_Imagery/);
    assert.equal(fetched.length-start,z===11?1:2);
    if(z===14)assert.match(fetched[start],/openmaps.gov.bc.ca/);
  }
});

test('long white cutlines can be slightly ragged without keeping the entire strip',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,rgba=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const limit=28+Math.floor(y/57)+(y%9===0?2:0);
    const v=x<limit?250+(x+y)%5:74;
    rgba.set([v,v,v,255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(rgba,n),true);
  assert.equal(rgba[(128*n+12)*4+3],0);
  assert.equal(rgba[(128*n+80)*4+3],255);
});

test('BC matte workers process separate tiles concurrently with identical output',async t=>{
  const {createBcMattePool}=require('../lib/bc-imagery-matte-pool');
  const {repairBcMatte,outlineBcFallback}=require('../lib/bc-imagery-matte');
  const pool=createBcMattePool({workers:2});
  t.after(()=>pool.close());
  const n=256, tiles=[80,135,200].map(cut=>{
    const pixels=new Uint8ClampedArray(n*n*4);
    for(let k=0;k<n*n;k++)pixels.set(k%n<cut?[3,3,3,255]:[85,90,95,255],k*4);
    return pixels;
  });
  const neighbors={west:new Uint8Array(n)};
  const results=await Promise.all(tiles.map(async tile=>{
    const reference=tile.slice();
    const changed=repairBcMatte(reference,n,false,neighbors);
    const outlined=outlineBcFallback(reference,n,neighbors);
    const actual=await pool.run(tile,n,{neighbors,withOutline:true});
    assert.deepEqual(tile,reference);
    assert.equal(actual.changed,changed);
    assert.equal(actual.outlined,outlined);
    return actual;
  }));
  assert.ok(results.every(r=>r.changed&&r.outlined));
  assert.equal(pool.stats.peakActive,2);
  assert.equal(pool.stats.workers,2);
});

test('large crushed-black areas entering one tile edge fall back even along a curved shore',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  const make=textured=>{
    const data=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const inside=x>22+Math.round((y-205)**2/420)&&x<234-Math.round((y-230)**2/500)&&y>92+Math.round(12*Math.sin(x/21));
      const v=inside?(textured?(x+y)%14:((x+y)%15===0?6:(x+y)%6)):68;
      data.set([v,v,v,255],(y*n+x)*4);
    }
    return data;
  };
  const clipped=make(false),raw=make(true),previous=raw.slice();
  assert.equal(repairBcMatte(clipped,n),true);
  assert.equal(clipped[(200*n+100)*4+3],0);
  assert.equal(clipped[(20*n+100)*4+3],255);
  repairBcMatte(raw,n);
  assert.deepEqual(raw,previous);
});

test('the BC outline fits the average of a long fuzzy scan edge without changing its mask',()=>{
  const {outlineBcFallback}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++)
    p.set([60,70,80,x<85+Math.round(y*.18)+Math.round(2.9*Math.sin(y/4))?0:255],(y*n+x)*4);
  const alpha=p.slice();
  assert.equal(outlineBcFallback(p,n),true);
  let outer=0;
  for(let y=12;y<244;y++){
    const actual=85+Math.round(y*.18);
    for(let x=actual+5;x<actual+9;x++)if(p[(y*n+x)*4]>160)outer++;
  }
  assert.ok(outer<40,'the display stroke does not trace the outer fringe');
  assert.ok(p.every((v,i)=>i%4!==3||v===alpha[i]));
});

test('a long BC cutline ignores isolated spikes and paints continuously over the fringe',()=>{
  const {outlineBcFallback}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4),stroke=p.slice();
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const spike=x%41>=11&&x%41<=17?12:0;
    p.set([60,70,80,y<121-spike?255:0],(y*n+x)*4);
  }
  const raw=p.slice();
  assert.equal(outlineBcFallback(p,n,{},stroke),true);
  assert.deepEqual(p,raw);
  assert.ok(Array.from({length:n},(_,i)=>stroke[(120*n+i)*4+3]).filter(Boolean).length>=n*.95);
  assert.ok(stroke[(110*n+12)*4+3]===0,'does not stroke a fuzzy spike');
});

test('a confident straight cutline prevents the matte detector from eating into a photo',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const jut=x%51>=14&&x%51<=24?12:0;
    const notch=x>=60&&x<=66?8:0;
    const v=y>=121-jut+notch?254:65;
    p.set([v,v,v,x===20&&y===111?0:255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n),true);
  assert.equal(p[(111*n+19)*4+3],255,'preserves originally opaque pixels beyond the fitted edge');
  assert.equal(p[(111*n+20)*4+3],0,'does not fill a provider NoData pixel');
  assert.equal(p[(119*n+19)*4+3],255,'the fitted edge limits the crop');
  assert.equal(p[(124*n+63)*4+3],0,'the same fitted edge removes an outward matte notch');
  assert.equal(p[(130*n+19)*4+3],0,'still removes the main matte');
});

test('a tiny detected dark patch cannot start a cut far from the source boundary',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const strip=y>=236&&y<242&&x<170;
    const adjacent=x>=179&&x<187&&y>=234&&y<244;
    const lone=x>=100&&x<107&&y>=110&&y<113;
    const v=strip||adjacent||lone?3:65;
    p.set([v,v,v,y>=246||x===35&&y===42?0:255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n),true);
  assert.equal(p[(42*n+35)*4+3],0);
  assert.equal(p[(111*n+103)*4+3],255);
  assert.equal(p[(239*n+181)*4+3],0);
  assert.equal(p[(250*n+52)*4+3],0);
});

test('a mostly vertical scan boundary does not bend around one dark patch',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const limit=y>=54&&y<105?110:94;
    const v=x<limit?3:77;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n),true);
  assert.equal(p[(70*n+105)*4+3],255);
  assert.equal(p[(70*n+90)*4+3],0);
  assert.equal(p[(140*n+105)*4+3],255);
});

test('fitting cannot invent a photo region in an almost entirely blank two-tone scan tile',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const cutoff=65+Math.floor(x/21);
    const v=y===cutoff?48:y<cutoff?3:254;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n),true);
  assert.ok(p.every((v,i)=>i%4!==3||v===0));
});

test('a black scan strip can continue a cut without being large enough to start one',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  const image=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const v=x<82&&y>=226?5+(x+y)%3:85;
    image.set([v,v,v,255],(y*n+x)*4);
  }
  const independent=image.slice(),joined=image.slice(),south=new Uint8Array(n).fill(255);
  south.fill(0,0,82);
  repairBcMatte(independent,n);
  repairBcMatte(joined,n,false,{south});
  assert.equal(independent[(240*n+40)*4+3],255);
  assert.equal(joined[(240*n+40)*4+3],0);
  assert.equal(joined[(210*n+40)*4+3],255);
});

test('a black scan strip and an adjoining white border are one gap',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const cut=54-Math.floor(y/40),finish=61+Math.floor(y/100);
    const isPhoto=x>=finish;
    const v=x<cut?253:isPhoto?55+(x+y)%30:x===cut+1?11:4+(x+y)%5;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n),true);
  assert.equal(p[(105*n+53)*4+3],0);
  assert.equal(p[(105*n+59)*4+3],0);
  assert.equal(p[(105*n+67)*4+3],255);
});

test('a nearly flat shallow-sloping black scan strip does not need ninety-five percent RGB 9',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  for(const straight of [true,false]){
    const p=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const edge=straight?225+Math.floor(x/52):224+Math.round(8*Math.sin(x/7));
      const v=y>=edge?((x+y)%13===0?11:(x+y)%2===0?5:9):65+(x*11+y*3)%80;
      p.set([v,v,v,255],(y*n+x)*4);
    }
    repairBcMatte(p,n);
    assert.equal(p[(246*n+175)*4+3],straight?0:255);
    assert.equal(p[(209*n+175)*4+3],255);
  }
});

test('a very thin black scan strip with a long edge can clear without registration marks',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const v=y>=245+Math.floor(x/80)?(x+y)%7===0?7:5:74+(x+y)%15;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  assert.equal(repairBcMatte(p,n),true);
  assert.equal(p[(253*n+175)*4+3],0);
  assert.equal(p[(238*n+175)*4+3],255);
});

test('the resampled join between confirmed black and white matte cannot become a second photo edge',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  for(const colored of [false,true]){
    const p=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const seam=137+Math.floor(x/14);
      const v=y<96?55+(x*7+y*3)%80:y<seam?4:y===seam?140:253;
      const rgb=colored&&y===seam?[140,80,40]:[v,v,v];
      p.set([...rgb,255],(y*n+x)*4);
    }
    repairBcMatte(p,n);
    assert.equal(p[(90*n+120)*4+3],255);
    assert.equal(p[(110*n+120)*4+3],0);
    assert.equal(p[((137+Math.floor(120/14))*n+120)*4+3],colored?255:0);
  }
});

test('a resampled white corner continues neighboring padding but cannot start a cut on its own',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256,p=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const v=x>=234+(Math.floor(y/13)%2)&&y<66?249+(x+y)%2:68+(x*5+y*3)%41;
    p.set([v,v,v,255],(y*n+x)*4);
  }
  const standalone=p.slice(),east=new Uint8Array(n).fill(255);
  east.fill(0,0,66);
  repairBcMatte(standalone,n);
  repairBcMatte(p,n,false,{east});
  assert.equal(standalone[(30*n+245)*4+3],255);
  assert.equal(p[(30*n+245)*4+3],0);
  assert.equal(p[(30*n+230)*4+3],255);
  assert.equal(p[(72*n+245)*4+3],255);
});

test('a large pale scan margin can have a straight trend without long pixel-perfect runs',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  for(const textured of [false,true]){
    const p=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const cut=126+Math.floor(x/64)+x%2;
      const v=y<cut?(textured?(x+y)%2?241:255:249+(x+y)%2):67+(x*3+y*7)%55;
      p.set([v,v,v,255],(y*n+x)*4);
    }
    repairBcMatte(p,n);
    assert.equal(p[(100*n+120)*4+3],textured?255:0);
    assert.equal(p[(145*n+120)*4+3],255);
  }
});

test('a pale scan strip can join black padding across a thin resampling fringe',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  for(const colored of [false,true]){
    const p=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const seam=245+Math.floor(x/44),v=y<192?55+(x+y)%45:y<seam?4:y===seam?140:x===120&&y===253?243:246+x%10;
      const rgb=colored&&y===seam?[140,80,40]:[v,v,v];
      p.set([...rgb,255],(y*n+x)*4);
    }
    repairBcMatte(p,n);
    assert.equal(p[(183*n+120)*4+3],255);
    assert.equal(p[(220*n+120)*4+3],0);
    assert.equal(p[(247*n+120)*4+3],colored?255:0);
    assert.equal(p[(253*n+120)*4+3],colored?255:0);
  }
});

test('a flat pale scan strip can extend black padding without erasing bright photo detail',()=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),n=256;
  for(const kind of ['flat','textured','detached']){
    const p=new Uint8ClampedArray(n*n*4);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const start=kind==='detached'?62:58,end=start+7;
      const v=x<58?2:x>=start&&x<end?(kind==='textured'?245+10*((x+y)%2):247+(y%2)):65+(x*11+y*3)%80;
      p.set([v,v,v,255],(y*n+x)*4);
    }
    assert.equal(repairBcMatte(p,n),true);
    const alpha=x=>p[(128*n+x)*4+3];
    assert.equal(alpha(57),0,kind);
    assert.equal(alpha(63),kind==='flat'?0:255,kind);
    assert.equal(alpha(70),255,kind);
  }
});

test('BC overlapping metatile fits a survey corner using evidence outside the output tile',async()=>{
  const {repairBcMetatile}=require('../lib/bc-imagery-matte');
  const {createBcMattePool}=require('../lib/bc-imagery-matte-pool');
  const n=256;
  function inputs(centerX){
    return Array.from({length:9},(_,tile)=>{
      const pixels=new Uint8ClampedArray(n*n*4);
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const gx=(centerX+tile%3-1)*n+x,gy=(Math.floor(tile/3)-1)*n+y;
        const blank=gy>=180+(gx>55&&gx<70?-9:0)&&gx<90+(gy>191&&gy<202?8:0);
        const speck=gx>=77&&gx<=81&&gy>=204&&gy<=211;
        const v=blank?(speck?22:2):75+((gx*7+gy*3)&63);
        pixels.set([v,v,v,255],(y*n+x)*4);
      }
      return pixels;
    });
  }
  const direct=repairBcMetatile(inputs(0),n),left=repairBcMetatile(inputs(-1),n);
  const pool=createBcMattePool({workers:1});
  try {assert.deepEqual(await pool.runMetatile(inputs(0),n),direct);}
  finally {await pool.close();}
  const pixel=(tile,x,y,key='pixels')=>tile[key]?.[(y*n+x)*4+3]??0;
  for(const [tile,x] of [[left,255],[direct,0],[direct,76]]){
    assert.equal(pixel(tile,x,179),255,'photo on the north side');
    assert.equal(pixel(tile,x,180),0,'fallback on the south side');
    assert.ok(pixel(tile,x,179,'stroke')>0,'outline follows the cut across the seam');
  }
  // The notch is black padding in the input. Conservative stitching must
  // cover it even when a perfectly straight line would look cleaner.
  assert.equal(pixel(direct,64,174),0,'black notch stays on the fallback side');
  assert.equal(pixel(direct,64,168),255,'photo above the notch remains');
  assert.equal(pixel(direct,79,208),0,'speck stays on the fallback side');
  assert.equal(pixel(direct,105,208),255,'corner keeps the photo side');
});


test('BC workers can classify padding without fitting a replacement boundary',async t=>{
  const {repairBcMatte}=require('../lib/bc-imagery-matte'),{createBcMattePool}=require('../lib/bc-imagery-matte-pool'),n=256;
  const source=new Uint8ClampedArray(n*n*4);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const jut=x%51>=14&&x%51<=24?12:0,notch=x>=60&&x<=66?8:0;
    const v=y>=121-jut+notch?254:65;
    source.set([v,v,v,255],(y*n+x)*4);
  }
  const classified=source.slice(),fitted=source.slice();
  repairBcMatte(classified,n,false,undefined,false);repairBcMatte(fitted,n);
  const k=(111*n+19)*4+3;
  assert.equal(classified[k],0,'classification retains evidence of a padding spike');
  assert.equal(fitted[k],255,'the fitted boundary would replace that evidence');
  const pool=createBcMattePool({workers:1});t.after(()=>pool.close());
  const actual=source.slice();await pool.run(actual,n,{fit:false});
  assert.deepEqual(actual,classified,'the worker returns classification evidence before fitting');
});


nativeTest('confirmed empty BC tiles reach World without fetching a neighbour ring',async t=>{
  const {createCanvas}=require('canvas');
  for(const kind of ['black','transparent']){
    const regional=createCanvas(256,256),ctx=regional.getContext('2d');
    if(kind==='black'){ctx.fillStyle='#030405';ctx.fillRect(0,0,256,256);}
    const png=regional.toBuffer('image/png'),world=createCanvas(256,256).toBuffer('image/jpeg'),fetched=[];
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-bc-empty-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const cache=createCache({fetchImpl:async url=>{fetched.push(url);return new Response(url.includes('openmaps.gov.bc.ca')?png:world);}});t.after(()=>cache.close());
    const satellite=createSatelliteTiles({...loadConfig({BC_REGIONAL_IMAGERY_ENABLED:'1'}),resourceDir:root},cache);t.after(()=>satellite.close());
    const tile={z:14,x:2586,y:5587};
    const result=await satellite.readTile('best-regional',tile);
    assert.equal(result.contentType,'image/jpeg',kind);
    assert.deepEqual(await fs.readFile(result.path),world,kind);
    assert.equal(fetched.filter(url=>url.includes('openmaps.gov.bc.ca')).length,1,'only the centre tile is needed for '+kind);
    assert.deepEqual(await satellite.readFallbackLabel(tile),{anchor:[128,128]});
    assert.equal(fetched.filter(url=>url.includes('openmaps.gov.bc.ca')).length,1,'labels do not fetch neighbours');
    if(kind==='black'){
      const untrimmed=await satellite.readTile('best-regional',tile,undefined,{worldFallback:'0'});
      assert.deepEqual(untrimmed.bytes,png,'fallback off keeps the original black regional tile');
    }
  }
});


nativeTest('an empty BC tile does not hide a small photo sliver in its neighbour',async t=>{
  const {createCanvas,loadImage,ImageData}=require('canvas'),{repairBcMetatile}=require('../lib/bc-imagery-matte');
  const centre={z:14,x:2586,y:5587},half=20037508.342789244,span=2*half/2**centre.z;
  const pixels=tile=>{
    const p=new Uint8ClampedArray(256*256*4);
    for(let y=0;y<256;y++)for(let x=0;x<256;x++){
      const gx=(tile.x-centre.x)*256+x,v=70+((gx*7+y*3)&31);
      p.set(gx>=504?[v,v+20,v-10,255]:[3,4,5,255],(y*256+x)*4);
    }
    return p;
  };
  const png=tile=>{const c=createCanvas(256,256);c.getContext('2d').putImageData(new ImageData(pixels(tile),256,256),0,0);return c.toBuffer('image/png');};
  const backdrop=createCanvas(256,256);backdrop.getContext('2d').fillStyle='#244860';backdrop.getContext('2d').fillRect(0,0,256,256);
  const world=backdrop.toBuffer('image/jpeg'),fetched=[];
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-bc-sliver-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const cache=createCache({fetchImpl:async url=>{
    if(!url.includes('openmaps.gov.bc.ca'))return new Response(world);
    const bounds=new URL(url).searchParams.get('BBOX').split(',').map(Number);
    const tile={z:centre.z,x:Math.round((bounds[0]+half)/span),y:Math.round((half-bounds[3])/span)};
    fetched.push(tile);return new Response(png(tile));
  }});t.after(()=>cache.close());
  const satellite=createSatelliteTiles({...loadConfig({BC_REGIONAL_IMAGERY_ENABLED:'1'}),resourceDir:root},cache);t.after(()=>satellite.close());
  const blank=await satellite.readTile('best-regional',centre);
  assert.deepEqual(await fs.readFile(blank.path),world);assert.equal(fetched.length,1);
  const adjacent={...centre,x:centre.x+1},result=await satellite.readTile('best-regional',adjacent);
  assert.equal(fetched.length,9,'the partial-photo neighbour still reads its full 3×3 window');
  assert.equal(result.contentType,'image/png');
  const expected=repairBcMetatile(Array.from({length:9},(_,i)=>pixels({...adjacent,x:adjacent.x+i%3-1,y:adjacent.y+Math.floor(i/3)-1})));
  const c=createCanvas(256,256),ctx=c.getContext('2d'),layer=createCanvas(256,256),lc=layer.getContext('2d');
  ctx.drawImage(await loadImage(world),0,0);lc.putImageData(new ImageData(expected.pixels,256,256),0,0);ctx.drawImage(layer,0,0);
  if(expected.stroke){lc.putImageData(new ImageData(expected.stroke,256,256),0,0);ctx.drawImage(layer,0,0);}
  const reference=ctx.getImageData(0,0,256,256).data;
  ctx.clearRect(0,0,256,256);ctx.drawImage(await loadImage(result.data),0,0);const actual=ctx.getImageData(0,0,256,256).data;
  assert.deepEqual(actual,reference,'output matches normal stitching, including the join and gold line');
  const k=(128*256+255)*4;assert.deepEqual(actual.slice(k,k+4),pixels(adjacent).slice(k,k+4),'photo inside the eight-pixel sliver remains');
});
