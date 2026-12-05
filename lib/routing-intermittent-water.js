const polygon=require('polygon-clipping');
const {decodeTile,tileBounds}=require('../scripts/canada-water-tiles');
const {planTrailTiles}=require('./routing-trails');
const {httpError}=require('./utils');
const RECIPE='mapped-intermittent-water-v1',SOURCE_LAYERS=['Waterbody/50k/(12-24)'];
const TIDAL_SOURCES=Object.freeze({
  canada:{zoom:12,kind:'intermittent-water',layers:SOURCE_LAYERS},
  nsw:{zoom:12,kind:'nsw-intertidal',layers:['DLSArea']},
});
function intermittentWaterBounds(value) {
  const bounds=typeof value==='string'&&value.length<=160&&value.split(',').every(v=>v.trim()!=='')?value.split(',').map(Number):value;
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||bounds[0]>=bounds[2]||bounds[1]>=bounds[3]||bounds[0]<-180||bounds[2]>180||bounds[1]<=-85.051129||bounds[3]>=85.051129)throw httpError('Invalid intermittent-water bounds',400);
  return bounds;
}
async function planIntermittentWaterTiles(bounds,provider,nativeZoom,{signal}={}) {
  const source=TIDAL_SOURCES[provider.id];
  if(!source)throw httpError('Mapped intermittent water is unavailable for this basemap',404);
  bounds=intermittentWaterBounds(bounds);
  const plan=await planTrailTiles(bounds,provider,async(p,t)=>{
    const z=await nativeZoom(p,t);
    if(z!==source.zoom)throw httpError('Mapped intermittent-water coverage is unavailable at zoom 12 for part of this study',422);
    return z;
  },{signal,zoom:source.zoom});
  if(!plan.tiles.length||plan.tiles.length>1024)throw httpError('Intermittent-water coverage is too large; use a smaller terrain area',413);
  return {...plan,recipe:RECIPE,provider:provider.id,bounds,sourceLayers:source.layers};
}
async function decodeIntermittentWater(bytes,tile,bounds,provider='canada') {
  const source=TIDAL_SOURCES[provider];
  if(!source)throw httpError('Mapped intermittent water is unavailable for this basemap',404);
  bounds=intermittentWaterBounds(bounds);
  const native=tileBounds(tile),clipBounds=[Math.max(bounds[0],native[0]),Math.max(bounds[1],native[1]),Math.min(bounds[2],native[2]),Math.min(bounds[3],native[3])];
  const decoded=await decodeTile(bytes,{...tile,id:`${tile.z}/${tile.x}/${tile.y}`,clipBounds},{kind:source.kind,maxVertices:500000});
  const [w,s,e,n]=clipBounds,features=[];if(w>=e||s>=n)return {type:'FeatureCollection',features};
  const clip=[[[w,s],[e,s],[e,n],[w,n],[w,s]]];let vertices=0;
  for(const feature of decoded.features) {
    const parts=polygon.intersection(feature.geometry.coordinates,clip);if(!parts.length)continue;
    for(const part of parts)for(const ring of part){vertices+=ring.length;if(vertices>500000)throw httpError('Intermittent water exceeds the vertex limit',413);}
    features.push({type:'Feature',properties:{kind:'intermittent-water',sourceLayer:source.layers[0]},geometry:{type:'MultiPolygon',coordinates:parts}});
  }
  return {type:'FeatureCollection',features};
}
module.exports={RECIPE,SOURCE_LAYERS,TIDAL_SOURCES,intermittentWaterBounds,planIntermittentWaterTiles,decodeIntermittentWater};
