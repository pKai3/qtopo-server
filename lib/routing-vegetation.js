const {gunzipSync}=require('node:zlib');
const polygon=require('polygon-clipping');
const {normalizeVectorValues,fields,varint}=require('./vector-values');
const {planTrailTiles}=require('./routing-trails');
const {httpError}=require('./utils');
const LAYERS=Object.freeze({
  canada:['Land Features/Wooded Area/USA/(9-24)','Land Features/Wooded Area/(9-24)','Land Features/Wooded Area/(11-24)'],
  qld:['Vegetation','Rainforest','Mangrove','Forest Plantation'],
  nsw:['DLSArea'],
});
// Match the detailed trail coverage limit. Australian tiles do not use the
// sparse Canadian index: a modest study can legitimately need over 240 z16
// tiles. Geometry and browser byte limits still bound the combined payload.
const MAX_TILES=1024,MAX_VERTICES=500000,MAX_FEATURES=10000;
function selectedVegetation(provider,name,properties) {
  return !!LAYERS[provider]?.includes(name)&&(provider!=='nsw'||properties._symbol===2);
}
function vegetationBounds(value) {
  const bounds=typeof value==='string'&&value.length<=160&&value.split(',').every(v=>v.trim()!=='')?value.split(',').map(Number):value;
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||bounds[0]>=bounds[2]||bounds[1]>=bounds[3]||bounds[0]<-180||bounds[2]>180||bounds[1]<=-85.051129||bounds[3]>=85.051129)throw httpError('Invalid vegetation bounds',400);
  return bounds;
}
async function planVegetationTiles(bounds,provider,nativeZoom,{signal}={}) {
  if(!LAYERS[provider.id])throw httpError('Mapped vegetation is unavailable for this basemap',404);
  bounds=vegetationBounds(bounds);
  const plan=await planTrailTiles(bounds,provider,async(p,t)=>{
    const z=await nativeZoom(p,t);if(z===null)throw httpError('Mapped vegetation coverage is incomplete for this study',422);return z;
  },{signal});
  if(!plan.tiles.length||plan.tiles.length>MAX_TILES)throw httpError('Vegetation coverage is too large; use a smaller terrain area',413);
  return {...plan,recipe:'mapped-vegetation-v1',provider:provider.id,bounds,sourceLayers:LAYERS[provider.id]};
}
function boundGeometry(data,names) {
  let vertices=0,count=0;
  for(const tileField of fields(data))if(tileField.key===26) {
    const layer=fields(tileField.body),name=layer.find(f=>f.key===10)?.body.toString('utf8');if(!names.includes(name))continue;
    for(const item of layer)if(item.key===18) {
      if(++count>MAX_FEATURES)throw httpError('Vegetation exceeds the feature limit',413);
      const geometry=fields(item.body).find(f=>f.key===34)?.body;if(!geometry)throw httpError('Invalid vegetation polygon');
      const cursor={pos:0};while(cursor.pos<geometry.length) {
        const command=varint(geometry,cursor),id=command%8,n=Math.floor(command/8);
        if(!Number.isSafeInteger(command)||!n||![1,2,7].includes(id)||id===7&&n!==1)throw httpError('Invalid vegetation geometry');
        if((vertices+=n)>MAX_VERTICES)throw httpError('Vegetation exceeds the vertex limit',413);
        if(id===7)continue;
        if(n>(geometry.length-cursor.pos)/2)throw httpError('Truncated vegetation polygon');
        for(let i=0;i<n*2;i++)if(varint(geometry,cursor)>0xffffffff)throw httpError('Invalid vegetation coordinate');
      }
    }
  }
}
async function decodeVegetation(bytes,provider,{z,x,y},bounds) {
  bounds=vegetationBounds(bounds);if(!LAYERS[provider])throw httpError('Unsupported mapped vegetation source',404);
  if(bytes.length>16*1024**2)throw httpError('Vegetation tile is too large',413);
  if(bytes[0]===31&&bytes[1]===139)bytes=gunzipSync(bytes,{maxOutputLength:32*1024**2});
  if(provider==='qld')bytes=normalizeVectorValues(bytes);
  boundGeometry(bytes,LAYERS[provider]);
  const [{VectorTile},{PbfReader}]=await Promise.all([import('@mapbox/vector-tile'),import('pbf')]);
  const tile=new VectorTile(new PbfReader(bytes)),features=[];
  if(!Object.keys(tile.layers).length)throw httpError('Vegetation tile has no usable coverage',422);
  // Clip to both the study and native tile interior. Published tile buffers
  // must not extend a polygon into a neighbouring tile with different detail.
  const n=2**z,lat=v=>Math.atan(Math.sinh(Math.PI*(1-2*v/n)))*180/Math.PI;
  const w=Math.max(bounds[0],x/n*360-180),e=Math.min(bounds[2],(x+1)/n*360-180),s=Math.max(bounds[1],lat(y+1)),north=Math.min(bounds[3],lat(y));
  if(w>=e||s>=north)return {type:'FeatureCollection',features};
  const clip=[[[w,s],[e,s],[e,north],[w,north],[w,s]]];let vertices=0;
  for(const [name,layer]of Object.entries(tile.layers))if(LAYERS[provider].includes(name))for(let i=0;i<layer.length;i++) {
    const feature=layer.feature(i);if(!selectedVegetation(provider,name,feature.properties))continue;
    if(feature.type!==3)throw httpError('Mapped vegetation must contain polygons');
    const geometry=feature.toGeoJSON(x,y,z).geometry,parts=polygon.intersection(geometry.coordinates,clip);
    if(!parts.length)continue;
    for(const part of parts)for(const ring of part){vertices+=ring.length;if(vertices>MAX_VERTICES)throw httpError('Vegetation exceeds the vertex limit',413);}
    features.push({type:'Feature',properties:{sourceLayer:name},geometry:{type:'MultiPolygon',coordinates:parts}});
  }
  return {type:'FeatureCollection',features};
}
module.exports={LAYERS,MAX_TILES,MAX_VERTICES,MAX_FEATURES,selectedVegetation,vegetationBounds,planVegetationTiles,decodeVegetation};
