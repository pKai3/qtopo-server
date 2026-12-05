#!/usr/bin/env node
// Pure bounded planning/decoding. Python owns network accounting and GEOS
// clipping/union; this utility never downloads or infers water from imagery.
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {gunzipSync}=require('node:zlib');
const {createProviders,tileURL}=require('../lib/providers');
const {resolveIndex}=require('../lib/tile-index');
const {fields,varint,normalizeVectorValues}=require('../lib/vector-values');
const SOURCE=createProviders({styleDir:path.join(__dirname,'../styles'),stylePath:'unused',defaultProvider:'qld'}).canada;
const PROVIDER='canada-cbmt-water',ZOOM=12;
const RECIPES=new Map([
  [12,{water:'cbmt-inland-z12-v1',glaciers:'cbmt-glaciers-z12-v1',exactNative:true}],
  [16,{water:'cbmt-inland-z16-v1',glaciers:'cbmt-glaciers-z16-v1'}],
]);
const RECIPE=RECIPES.get(ZOOM).water;
// Detailed inland-water classes first appear at z12, so new coverage requires
// native z12 rather than overzooming a coarser tile. Retained z16 proofs keep
// their original sparse-parent semantics.
const MAX_REQUESTED=16384,MAX_TILES=1024,MAX_BYTES=16*1024**2,MAX_INFLATED=32*1024**2,MAX_FEATURES=10000,MAX_VERTICES=2000000;
const MAX_TOTAL_BYTES=128*1024**2;
const SOURCE_LAYERS=['Waterbody/50k/(12-24)','Waterbody Hole Fill/(9-24)','Waterbody/USA/(4-24)'];
const GLACIER_LAYERS=['Glaciers/(9-24)'];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const tileId=t=>`${t.z}/${t.x}/${t.y}`;
function checkedBounds(bounds) {
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||bounds[0]>=bounds[2]||bounds[1]>=bounds[3]
      ||bounds[0]<-139||bounds[2]>-110||bounds[1]<48||bounds[3]>60)throw new Error('Use finite western Canadian water bounds');
  return bounds;
}
function tileBounds({z,x,y}) {
  const n=2**z,latitude=v=>Math.atan(Math.sinh(Math.PI*(1-2*v/n)))*180/Math.PI;
  return [x/n*360-180,latitude(y+1),(x+1)/n*360-180,latitude(y)];
}
const intersection=(a,b)=>[Math.max(a[0],b[0]),Math.max(a[1],b[1]),Math.min(a[2],b[2]),Math.min(a[3],b[3])];
function requestedTiles(bounds,zoom) {
  checkedBounds(bounds);const n=2**zoom,x=lon=>(lon+180)/360*n,y=lat=>(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n;
  const left=Math.floor(x(bounds[0])),right=Math.ceil(x(bounds[2]))-1,top=Math.floor(y(bounds[3])),bottom=Math.ceil(y(bounds[1]))-1;
  if((right-left+1)*(bottom-top+1)>MAX_REQUESTED)throw new Error(`Canadian basemap area exceeds ${MAX_REQUESTED} coverage cells; use a smaller terrain box`);
  const tiles=[];for(let row=top;row<=bottom;row++)for(let col=left;col<=right;col++)tiles.push({z:zoom,x:col,y:row});
  return tiles;
}
function descriptor(tile,bounds) {
  return {...tile,id:tileId(tile),file:`tile-${tile.z}-${tile.x}-${tile.y}.pbf`,url:tileURL(SOURCE,tile.z,tile.x,tile.y),
    bounds:tileBounds(tile),clipBounds:intersection(tileBounds(tile),bounds)};
}
function planTiles(bounds,index,indexSha256,zoom=ZOOM) {
  const recipe=RECIPES.get(zoom);
  if(!recipe)throw new Error('Unknown Canadian water tile recipe');
  const tiles=new Map(),requested=requestedTiles(bounds,zoom).map(tile=>{
    const z=resolveIndex(index,tile);
    if(z===null||(recipe.exactNative&&z!==zoom))throw new Error(`Canadian basemap tile ${tileId(tile)} is unavailable at its required resolution; missing coverage is not empty water`);
    const scale=2**(tile.z-z),native={z,x:Math.floor(tile.x/scale),y:Math.floor(tile.y/scale)},id=tileId(native);
    if(!tiles.has(id))tiles.set(id,descriptor(native,bounds));
    if(tiles.size>MAX_TILES)throw new Error(`Canadian basemap area exceeds ${MAX_TILES} source tiles; use a smaller terrain box`);
    return {...tile,native:id};
  });
  return {version:1,provider:PROVIDER,recipe:recipe.water,bounds:[...bounds],requestedZoom:zoom,indexUrl:SOURCE.tileMap,indexSha256,
    requestedTiles:requested,tiles:[...tiles.values()].sort((a,b)=>a.z-b.z||a.y-b.y||a.x-b.x),sourceLayers:[...SOURCE_LAYERS]};
}
function checkedPlan(plan) {
  const zoom=plan?.requestedZoom,recipe=RECIPES.get(zoom);
  if(!recipe||plan?.version!==1||plan.provider!==PROVIDER||plan.recipe!==recipe.water||plan.indexUrl!==SOURCE.tileMap
      ||!Array.isArray(plan.tiles)||!plan.tiles.length||plan.tiles.length>MAX_TILES||!Array.isArray(plan.requestedTiles)
      ||!/^[a-f0-9]{64}$/.test(plan.indexSha256||'')||JSON.stringify(plan.sourceLayers)!==JSON.stringify(SOURCE_LAYERS))throw new Error('Invalid Canadian water tile plan');
  const expected=requestedTiles(plan.bounds,zoom),tiles=new Map();
  for(const tile of plan.tiles) {
    if(![tile.z,tile.x,tile.y].every(Number.isSafeInteger)||tile.z<0||tile.z>zoom||(recipe.exactNative&&tile.z!==zoom)||tile.x<0||tile.y<0||tile.x>=2**tile.z||tile.y>=2**tile.z)
      throw new Error('Invalid native Canadian water tile');
    const exact=descriptor({z:tile.z,x:tile.x,y:tile.y},plan.bounds);
    for(const key of ['id','file','url','bounds','clipBounds'])if(JSON.stringify(tile[key])!==JSON.stringify(exact[key]))throw new Error('Canadian water tile identity changed');
    if(tiles.has(tile.id))throw new Error('Duplicate native Canadian water tile');tiles.set(tile.id,tile);
  }
  if(expected.length!==plan.requestedTiles.length)throw new Error('Incomplete Canadian water tile coverage');
  const used=new Set();
  for(let i=0;i<expected.length;i++) {
    const requested=plan.requestedTiles[i],native=tiles.get(requested?.native),e=expected[i];
    if(!native||requested.z!==e.z||requested.x!==e.x||requested.y!==e.y
      ||Math.floor(e.x/2**(zoom-native.z))!==native.x||Math.floor(e.y/2**(zoom-native.z))!==native.y)throw new Error('Incomplete Canadian water tile coverage');
    used.add(native.id);
  }
  if(used.size!==tiles.size)throw new Error('Unrequested Canadian water tile');
  return plan;
}
function checkedCoverage(proof,bounds) {
  if(proof?.complete!==true)throw new Error('Incomplete Canadian water tile proof');
  const plan=checkedPlan(proof.plan);checkedBounds(bounds);
  if(plan.bounds[0]>bounds[0]||plan.bounds[1]>bounds[1]||plan.bounds[2]<bounds[2]||plan.bounds[3]<bounds[3])throw new Error('Canadian water proof does not cover the terrain');
  const whole=(n,limit)=>Number.isSafeInteger(n)&&n>=0&&n<=limit;
  if(!whole(proof.index?.bytes,MAX_BYTES)||!proof.index.bytes||proof.index.sha256!==plan.indexSha256
      ||!Array.isArray(proof.tiles)||proof.tiles.length!==plan.tiles.length)throw new Error('Invalid Canadian water index or tile proof');
  const expected=new Set(plan.tiles.map(t=>t.id));let bytes=proof.index.bytes,features=0,vertices=0;
  for(const tile of proof.tiles) {
    if(!expected.delete(tile?.id)||tile.complete!==true||!whole(tile.bytes,MAX_BYTES)||!tile.bytes||!/^[a-f0-9]{64}$/.test(tile.sha256||'')
        ||!whole(tile.featureCount,MAX_FEATURES)||!whole(tile.vertexCount,MAX_VERTICES)
        ||(tile.featureCount===0?tile.vertexCount!==0:tile.vertexCount<tile.featureCount*4)
        ||!tile.sourceExtents||typeof tile.sourceExtents!=='object'||Array.isArray(tile.sourceExtents)
        ||Object.entries(tile.sourceExtents).some(([name,n])=>!SOURCE_LAYERS.includes(name)||!whole(n,2**30)||!n))throw new Error('Invalid Canadian water tile provenance');
    bytes+=tile.bytes;features+=tile.featureCount;vertices+=tile.vertexCount;
  }
  if(expected.size||bytes>MAX_TOTAL_BYTES||features>MAX_FEATURES||vertices>MAX_VERTICES)throw new Error('Canadian water proof exceeds complete bounded coverage');
  return proof;
}
function selectedWater(name,properties) {
  if(name==='Waterbody Hole Fill/(9-24)'||name==='Waterbody/USA/(4-24)')return true;
  if(name!==SOURCE_LAYERS[0])return false;
  if(![0,1,2].includes(properties._symbol))throw new Error('Unknown Canadian water polygon classification');
  return properties._symbol===1||properties._symbol===2;
}
function boundGeometry(data,maxFeatures,maxVertices,sourceLayers=SOURCE_LAYERS) {
  // Count encoded vertices before Mapbox allocates Point/GeoJSON arrays.
  // A small compressed body or a huge command count is not a memory bound.
  let vertices=0,features=0;
  for(const tileField of fields(data)) {
    if(tileField.key!==26)continue;
    const layer=fields(tileField.body),name=layer.find(f=>f.key===10)?.body.toString('utf8');
    if(!sourceLayers.includes(name))continue;
    for(const item of layer)if(item.key===18) {
      if(++features>maxFeatures)throw new Error('Canadian water exceeds the local feature limit');
      const geometry=fields(item.body).find(f=>f.key===34)?.body;
      if(!geometry)throw new Error('Canadian water polygon has no geometry');
      const cursor={pos:0};
      while(cursor.pos<geometry.length) {
        const command=varint(geometry,cursor),id=command%8,count=Math.floor(command/8);
        if(!Number.isSafeInteger(command)||!count||![1,2,7].includes(id))throw new Error('Invalid Canadian water geometry command');
        vertices+=count;if(vertices>maxVertices)throw new Error('Canadian water exceeds the local vertex limit');
        if(id===7){if(count!==1)throw new Error('Invalid Canadian water ring closure');continue;}
        if(count>(geometry.length-cursor.pos)/2)throw new Error('Truncated Canadian water polygon');
        for(let i=0;i<count*2;i++)if(varint(geometry,cursor)>0xffffffff)throw new Error('Invalid Canadian water coordinate');
      }
    }
  }
}
const {wetlandLayers,wetlandKind}=require('../lib/routing-world');
async function decodeTile(bytes,tile,{maxFeatures=MAX_FEATURES,maxVertices=MAX_VERTICES,kind='water'}={}) {
  if(!['water','glaciers','intermittent-water','nsw-intertidal','qld-mangrove','canada-wetland','vic-wetland','world-wetland'].includes(kind))throw new Error('Unknown Canadian polygon type');
  const sourceLayers=kind==='qld-mangrove'?['Mangrove','Swamp']:kind==='nsw-intertidal'?['DLSArea']
    :kind==='canada-wetland'?[SOURCE_LAYERS[0],'Saturated Soil/(9-24)']
    :kind==='world-wetland'?wetlandLayers
    :kind==='vic-wetland'?['HY_WATER_AREA_POLYGON (large)','HY_WATER_AREA_POLYGON small']:kind==='glaciers'?GLACIER_LAYERS:kind==='intermittent-water'?[SOURCE_LAYERS[0]]:SOURCE_LAYERS;
  if(bytes.length>MAX_BYTES)throw new Error('Canadian water tile exceeds 16 MiB');
  let data=bytes[0]===31&&bytes[1]===139?gunzipSync(bytes,{maxOutputLength:MAX_INFLATED}):bytes;
  if(kind==='qld-mangrove')data=normalizeVectorValues(data);
  boundGeometry(data,maxFeatures,maxVertices,sourceLayers);
  const [{VectorTile},{PbfReader}]=await Promise.all([import('@mapbox/vector-tile'),import('pbf')]);
  const decoded=new VectorTile(new PbfReader(data)),features=[],sourceExtents={};let vertexCount=0;
  // Zero-byte/empty messages cannot establish an existing published tile.
  if(!Object.keys(decoded.layers).length)throw new Error('Canadian basemap tile has no decodable layers');
  for(const [name,layer]of Object.entries(decoded.layers)) {
    if(!sourceLayers.includes(name))continue;
    if(!Number.isSafeInteger(layer.extent)||layer.extent<1||layer.extent>2**30)throw new Error('Invalid Canadian water coordinate extent');
    sourceExtents[name]=layer.extent;
    for(let i=0;i<layer.length;i++) {
      const feature=layer.feature(i);
      const symbol=feature.properties._symbol;
      if(kind==='nsw-intertidal'&&![0,2,7,8].includes(symbol))continue;
      if(kind==='vic-wetland'&&symbol!==1)continue;
      if(kind==='world-wetland'&&!wetlandKind(name,feature.properties))continue;
      if(kind==='canada-wetland'&&name==='Saturated Soil/(9-24)'&&![0,1,3].includes(symbol))continue;
      if(feature.type!==3)throw new Error('Mapped water layer contains non-polygon geometry');
      if(kind==='water'&&!selectedWater(name,feature.properties))continue;
      if(kind==='intermittent-water'||kind==='canada-wetland'&&name===SOURCE_LAYERS[0]) {
        selectedWater(name,feature.properties); // Reject unknown classifications.
        if(feature.properties._symbol!==0)continue;
      }
      const geometry=feature.toGeoJSON(tile.x,tile.y,tile.z).geometry;
      const polygons=geometry.type==='Polygon'?[geometry.coordinates]:geometry.type==='MultiPolygon'?geometry.coordinates:null;
      if(!polygons?.length)throw new Error('Canadian water polygon is empty');
      for(const rings of polygons)for(const ring of rings) {
        if(ring.length<4||ring.some(p=>p.length!==2||!p.every(Number.isFinite))||JSON.stringify(ring[0])!==JSON.stringify(ring.at(-1)))throw new Error('Invalid Canadian water polygon ring');
        vertexCount+=ring.length;if(vertexCount>maxVertices)throw new Error('Canadian water exceeds the local vertex limit');
      }
      features.push({type:'Feature',id:`${tile.id}:${name}:${i}`,properties:{tileId:tile.id,sourceLayer:name,sourceFeatureIndex:i,
        sourceExtent:layer.extent,clipBounds:tile.clipBounds,
        ...(['qld-mangrove','nsw-intertidal','canada-wetland','vic-wetland','world-wetland'].includes(kind)?{
          wetland:kind==='vic-wetland'||kind==='world-wetland'&&wetlandKind(name,feature.properties)==='wetland'||name==='Swamp'||name==='Saturated Soil/(9-24)'||kind==='nsw-intertidal'&&[7,8].includes(symbol)
        }: {})},geometry});
      if(features.length>maxFeatures)throw new Error('Canadian water exceeds the local feature limit');
    }
  }
  return {features,proof:{id:tile.id,bytes:bytes.length,sha256:sha(bytes),featureCount:features.length,vertexCount,sourceExtents}};
}
async function readBounded(file,limit=MAX_BYTES) {
  const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit)throw new Error('Invalid or oversized Canadian water input');
  return fs.readFile(file);
}
async function decodePlan(plan,directory,{kind='water'}={}) {
  checkedPlan(plan);const features=[],tiles=[];let vertexCount=0;
  for(const tile of plan.tiles) {
    const result=await decodeTile(await readBounded(path.join(directory,tile.file)),tile,{kind,maxFeatures:MAX_FEATURES-features.length,maxVertices:MAX_VERTICES-vertexCount});
    features.push(...result.features);tiles.push(result.proof);vertexCount+=result.proof.vertexCount;
    if(features.length>MAX_FEATURES||vertexCount>MAX_VERTICES)throw new Error('Canadian water exceeds the bounded collection size');
  }
  return {collection:{type:'FeatureCollection',features},proof:{recipe:RECIPES.get(plan.requestedZoom)[kind==='glaciers'?'glaciers':'water'],tiles,featureCount:features.length,vertexCount}};
}
async function main(args) {
  const [mode,...options]=args,values={};
  for(let i=0;i<options.length;i+=2){if(!options[i]?.startsWith('--')||!options[i+1]||Object.hasOwn(values,options[i]))throw new Error('Invalid Canadian water arguments');values[options[i]]=options[i+1];}
  if(mode==='plan') {
    if(Object.keys(values).sort().join(',')!=='--bounds,--index')throw new Error('Use plan --bounds JSON --index FILE');
    const bytes=await readBounded(values['--index']);return planTiles(JSON.parse(values['--bounds']),JSON.parse(bytes).index,sha(bytes));
  }
  if(mode==='check') {
    if(Object.keys(values).join(',')==='--plan')return checkedPlan(JSON.parse(await readBounded(values['--plan'])));
    if(Object.keys(values).sort().join(',')!=='--bounds,--proof')throw new Error('Use check --proof FILE --bounds JSON');
    return checkedCoverage(JSON.parse(await readBounded(values['--proof'])),JSON.parse(values['--bounds']));
  }
  if(mode==='decode'||mode==='glaciers') {
    if(Object.keys(values).sort().join(',')!=='--output,--plan,--tiles-dir')throw new Error('Use decode --plan FILE --tiles-dir DIRECTORY --output FILE');
    const result=await decodePlan(JSON.parse(await readBounded(values['--plan'])),values['--tiles-dir'],{kind:mode==='glaciers'?'glaciers':'water'});
    const temporary=values['--output']+`.${process.pid}.tmp`;
    try{await fs.writeFile(temporary,JSON.stringify(result.collection));await fs.rename(temporary,values['--output']);}finally{await fs.rm(temporary,{force:true});}
    return result.proof;
  }
  throw new Error('Unknown Canadian water command');
}
module.exports={RECIPE,PROVIDER,SOURCE_LAYERS,GLACIER_LAYERS,SOURCE,ZOOM,MAX_TILES,MAX_REQUESTED,planTiles,checkedPlan,checkedCoverage,decodeTile,decodePlan,tileBounds,selectedWater};
if(require.main===module)main(process.argv.slice(2)).then(result=>process.stdout.write(JSON.stringify(result)+'\n')).catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
