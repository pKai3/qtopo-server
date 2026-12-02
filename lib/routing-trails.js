const {gunzipSync}=require('node:zlib');
const {normalizeVectorValues}=require('./vector-values');

// These are the exact walking-path classes displayed by the shipped styles.
// Sports tracks, motor tracks and other roads are not inferred to be trails.
function trailLayer(provider,name,properties) {
  return provider==='qld'?['Paths','QPWS Trails'].includes(name)
    :provider==='canada'?['Trail/Long/(13-24)','Trail/Short/(14-24)','Trail/Bridge/(14-24)'].includes(name)
    :provider==='nsw'&&['RoadAgg_M','RoadSegment Tunnel','RoadSegment Bridge'].includes(name)&&properties._symbol===8;
}
async function decodeTrails(bytes,provider,{z,x,y}) {
  if(bytes[0]===0x1f&&bytes[1]===0x8b)bytes=gunzipSync(bytes,{maxOutputLength:32*1024*1024});
  if(provider==='qld')bytes=normalizeVectorValues(bytes);
  const [{VectorTile},{PbfReader}]=await Promise.all([import('@mapbox/vector-tile'),import('pbf')]);
  const tile=new VectorTile(new PbfReader(bytes)),features=[];
  for(const [name,layer]of Object.entries(tile.layers)) {
    if(['qld','canada'].includes(provider)&&!trailLayer(provider,name,{}))continue;
    if(provider==='nsw'&&!['RoadAgg_M','RoadSegment Tunnel','RoadSegment Bridge'].includes(name))continue;
    for(let i=0;i<layer.length;i++) {
      const f=layer.feature(i);
      if(f.type!==2||!trailLayer(provider,name,f.properties))continue;
      const geo=f.toGeoJSON(x,y,z);
      features.push({type:'Feature',properties:{sourceLayer:name},geometry:geo.geometry});
    }
  }
  return {type:'FeatureCollection',features};
}
module.exports={decodeTrails,trailLayer};
