const {gunzipSync}=require('node:zlib');
const {normalizeVectorValues}=require('./vector-values');
const {planTrailTiles,planMappedLineTiles,routingVectorZoom}=require('./routing-trails');
const {httpError}=require('./utils');
const CANADA_WATER_ZOOM=12;
function streamZoom(provider){return provider.id==='canada'?CANADA_WATER_ZOOM:routingVectorZoom(provider);}
function planStreamTiles(bounds,provider,nativeZoom,{signal}={}){
  if(provider.id!=='canada')return planMappedLineTiles(bounds,provider,nativeZoom,{signal,minimumVicZoom:12});
  return planTrailTiles(bounds,provider,async(p,t)=>{
    const z=await nativeZoom(p,t);
    if(z!==CANADA_WATER_ZOOM)throw httpError('Canadian 1:50,000 stream coverage is unavailable at zoom 12 for part of this study',422);
    return z;
  },{signal,zoom:CANADA_WATER_ZOOM});
}
// Detailed hydrographic centre lines, not land-use boundaries, shorelines,
// drainage labels, polygon edges or generalized small-scale river duplicates.
function streamLayer(provider,name,properties={}) {
  if(provider==='world')return require('./routing-world').streamLayer(name,properties);
  if(provider==='vic')return name==='HY_WATERCOURSE (large)'||name==='HY_WATERCOURSE (no labels)';
  return provider==='qld'?name==='Watercourse (Large Scale)'
    :provider==='canada'?name==='Watercourse/50K/(12-24)'
    :provider==='nsw'&&name==='HydroLine'&&properties._symbol===0;
}
async function decodeStreams(bytes,provider,{z,x,y}) {
  if(bytes[0]===0x1f&&bytes[1]===0x8b)bytes=gunzipSync(bytes,{maxOutputLength:32*1024*1024});
  if(provider==='qld')bytes=normalizeVectorValues(bytes);
  const [{VectorTile},{PbfReader}]=await Promise.all([import('@mapbox/vector-tile'),import('pbf')]);
  const tile=new VectorTile(new PbfReader(bytes)),features=[];
  for(const [name,layer]of Object.entries(tile.layers)) {
    if(provider==='nsw'?name!=='HydroLine':provider!=='world'&&!streamLayer(provider,name))continue;
    for(let i=0;i<layer.length;i++) {
      const feature=layer.feature(i);
      if(feature.type!==2||!streamLayer(provider,name,feature.properties))continue;
      features.push({type:'Feature',properties:{kind:'stream',sourceLayer:name},geometry:feature.toGeoJSON(x,y,z).geometry});
    }
  }
  return {type:'FeatureCollection',features};
}
module.exports={CANADA_WATER_ZOOM,streamZoom,planStreamTiles,streamLayer,decodeStreams};
