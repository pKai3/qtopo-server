const {gunzipSync}=require('node:zlib');
const polygon=require('polygon-clipping');
const {fields,varint}=require('./vector-values');
const {tileBounds}=require('../scripts/canada-water-tiles');
const {planTrailTiles}=require('./routing-trails');
const {httpError}=require('./utils');

const RECIPE='mapped-routing-polygons-v1',MAX_FEATURES=10_000,MAX_VERTICES=500_000,MAX_ZOOM=14;
const VIC_WATER=['HY_WATER_AREA_POLYGON (large)','HY_WATER_AREA_POLYGON small'];

function mappedPolygonSource(provider,kind='water') {
  if(kind!=='water'&&kind!=='glaciers')return null;
  if(provider==='vic'&&kind==='water')return {
    layers:VIC_WATER,minZoom:11,select:(_name,properties)=>properties._symbol===0,
  };
  if(provider==='world'){
    const world=require('./routing-world');
    return kind==='water'?{layers:world.waterLayers,minZoom:MAX_ZOOM,select:world.waterLayer}
      :{layers:world.glacierLayers,minZoom:MAX_ZOOM,select:world.glacierLayer};
  }
  return null;
}
function mappedPolygonBounds(value) {
  const bounds=typeof value==='string'&&value.length<=160&&value.split(',').every(v=>v.trim()!=='')?value.split(',').map(Number):value;
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||bounds[0]>=bounds[2]||bounds[1]>=bounds[3]||bounds[0]<-180||bounds[2]>180||bounds[1]<=-85.05112878||bounds[3]>=85.05112878)throw httpError('Invalid mapped polygon bounds',400);
  return bounds;
}
async function planMappedPolygonTiles(bounds,provider,nativeZoom,{kind='water',signal}={}){
  const source=mappedPolygonSource(provider.id,kind);
  if(!source)throw httpError('Mapped polygon source is unavailable',404);
  bounds=mappedPolygonBounds(bounds);
  const plan=await planTrailTiles(bounds,provider,async(p,t)=>{
    const z=await nativeZoom(p,t);
    if(z===null||z<source.minZoom||z>MAX_ZOOM)throw httpError('Mapped polygon coverage is incomplete for this study',422);
    return z;
  },{signal,zoom:MAX_ZOOM});
  if(!plan.tiles.length)throw httpError('Mapped polygon coverage is unavailable',422);
  return {...plan,recipe:RECIPE,provider:provider.id,kind,bounds,sourceLayers:source.layers};
}
function boundGeometry(data,layers){
  let count=0,vertices=0;
  for(const field of fields(data))if(field.key===26){
    const layer=fields(field.body),name=layer.find(item=>item.key===10)?.body.toString('utf8');
    if(!layers.includes(name))continue;
    for(const item of layer)if(item.key===18){
      if(++count>MAX_FEATURES)throw httpError('Mapped polygons exceed the feature limit',413);
      const geometry=fields(item.body).find(f=>f.key===34)?.body;
      if(!geometry)throw Error('Mapped polygon has no geometry');
      const cursor={pos:0};
      while(cursor.pos<geometry.length){
        const command=varint(geometry,cursor),id=command%8,n=Math.floor(command/8);
        if(!Number.isSafeInteger(command)||!n||![1,2,7].includes(id)||id===7&&n!==1)throw Error('Invalid mapped polygon command');
        if((vertices+=n)>MAX_VERTICES)throw httpError('Mapped polygons exceed the vertex limit',413);
        if(id===7)continue;
        if(n>(geometry.length-cursor.pos)/2)throw Error('Truncated mapped polygon geometry');
        for(let i=0;i<n*2;i++)if(varint(geometry,cursor)>0xffffffff)throw Error('Invalid mapped polygon coordinate');
      }
    }
  }
}
async function decodeMappedPolygons(bytes,provider,tile,bounds,kind='water'){
  const source=mappedPolygonSource(provider,kind);
  if(!source)throw httpError('Mapped polygon source is unavailable',404);
  bounds=mappedPolygonBounds(bounds);
  if(bytes.length>16*1024**2)throw httpError('Mapped polygon tile exceeds the byte limit',413);
  const data=bytes[0]===31&&bytes[1]===139?gunzipSync(bytes,{maxOutputLength:32*1024**2}):bytes;
  boundGeometry(data,source.layers);
  const [{VectorTile},{PbfReader}]=await Promise.all([import('@mapbox/vector-tile'),import('pbf')]);
  const decoded=new VectorTile(new PbfReader(data)),features=[];
  if(!Object.keys(decoded.layers).length)throw httpError('Mapped polygon source tile is unavailable',422);
  const native=tileBounds(tile),[w,s,e,n]=[
    Math.max(bounds[0],native[0]),Math.max(bounds[1],native[1]),
    Math.min(bounds[2],native[2]),Math.min(bounds[3],native[3]),
  ];
  if(w>=e||s>=n)return {type:'FeatureCollection',features};
  // Integer local clipping avoids float sweep errors and removes the tile buffer
  // from each feature; the same water is not included twice at tile boundaries.
  const scale=1e6,dx=(native[2]-native[0])/scale,dy=(native[3]-native[1])/scale;
  const project=([x,y])=>[Math.round((x-native[0])/dx),Math.round((y-native[1])/dy)];
  const restore=([x,y])=>[Math.min(e,Math.max(w,native[0]+x*dx)),Math.min(n,Math.max(s,native[1]+y*dy))];
  const clip=[[[w,s],[e,s],[e,n],[w,n],[w,s]].map(project)];
  let vertices=0;
  for(const name of source.layers){
    const layer=decoded.layers[name];
    if(!layer)continue;
    if(!Number.isSafeInteger(layer.extent)||layer.extent<1||layer.extent>2**30)throw Error('Invalid mapped polygon extent');
    for(let i=0;i<layer.length;i++){
      const feature=layer.feature(i);
      if(feature.type!==3||!source.select(name,feature.properties))continue;
      const g=feature.toGeoJSON(tile.x,tile.y,tile.z).geometry;
      const parts=g.type==='Polygon'?[g.coordinates]:g.coordinates;
      const clipped=polygon.intersection(parts.map(part=>part.map(ring=>ring.map(project))),clip);
      if(!clipped.length)continue;
      for(const part of clipped)for(const ring of part)if((vertices+=ring.length)>MAX_VERTICES)throw httpError('Mapped polygons exceed the vertex limit',413);
      features.push({type:'Feature',properties:{kind,sourceLayer:name},
        geometry:{type:'MultiPolygon',coordinates:clipped.map(part=>part.map(ring=>ring.map(restore)))}});
    }
  }
  return {type:'FeatureCollection',features};
}
module.exports={RECIPE,MAX_ZOOM,mappedPolygonBounds,mappedPolygonSource,planMappedPolygonTiles,decodeMappedPolygons};
