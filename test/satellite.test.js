const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadConfig } = require('../lib/config');
const { createCache } = require('../lib/cache');
const { createSatelliteTiles, satelliteCatalog, capabilityLayers, mercatorBounds, imagerySelection, acquisitionMetadata, environmentPixelCounts, ENVIRONMENT_EVALSCRIPT, ENVIRONMENT_RECIPE } = require('../lib/satellite');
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
