const {gunzipSync}=require('node:zlib');
const {normalizeVectorValues}=require('./vector-values');
const {httpError}=require('./utils');
const TRAIL_ZOOM=16,MAX_NATIVE_TILES=1024,MAX_CANDIDATE_TILES=16384;
const VIC_TRAIL_LAYERS=['TR_ROAD','TR_ROAD_Tunnels','Bridges'];
const supportsMappedLines=id=>['qld','nsw','canada','vic','world'].includes(id);
const strictMappedLines=id=>id==='vic'||id==='world';
const routingVectorZoom=provider=>provider.id==='qld'?14:TRAIL_ZOOM;

// Resolve the same detailed tiles as the old z16 requests, then download each
// native ancestor once. A sparse ArcGIS cache may serve many z16 cells from one
// unchanged native tile; lowering the requested zoom would lose finer areas.
async function planTrailTiles(bounds,provider,nativeZoom,{signal,zoom=routingVectorZoom(provider)}={}) {
  if(!Number.isInteger(zoom)||zoom<1||zoom>routingVectorZoom(provider))throw httpError('Invalid routing plan zoom',400);
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite))throw httpError('Invalid trail bounds',400);
  const [w,s,e,n]=bounds,limit=85.05112878;
  if(w< -180||e>180||s<=-limit||n>=limit||w>=e||s>=n)throw httpError('Invalid trail bounds',400);
  const count=2**zoom;
  const xy=([lon,lat])=>[Math.max(0,Math.min(count-1,Math.floor((lon+180)/360*count))),Math.max(0,Math.min(count-1,Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*count)))];
  const [x0,y1]=xy([w,s]),[x1,y0]=xy([e,n]),candidates=(x1-x0+1)*(y1-y0+1);
  if(candidates>(provider.tileMap?MAX_CANDIDATE_TILES:MAX_NATIVE_TILES))throw httpError('Trail coverage is too large for one study.',413);
  const tiles=new Map();
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++) {
    signal?.throwIfAborted();
    const z=provider.tileMap?await nativeZoom(provider,{z:zoom,x,y}):zoom;
    signal?.throwIfAborted();
    if(z===null)continue;
    if(!Number.isInteger(z)||z<0||z>zoom)throw httpError('Invalid native trail tile');
    const scale=2**(zoom-z),tile={z,x:Math.floor(x/scale),y:Math.floor(y/scale)};
    tiles.set(`${z}/${tile.x}/${tile.y}`,tile);
    if(tiles.size>MAX_NATIVE_TILES)throw httpError('Trail coverage is too large for one study.',413);
  }
  return {zoom,candidates,tiles:[...tiles.values()]};
}

// These are the exact walking-path classes displayed by the shipped styles.
// Sports tracks, motor tracks and other roads are not inferred to be trails.
function trailLayer(provider,name,properties) {
  if(provider==='world')return require('./routing-world').trailLayer(name,properties);
  if(provider==='vic')return VIC_TRAIL_LAYERS.includes(name)&&properties._symbol===8;
  return provider==='qld'?['Paths','QPWS Trails'].includes(name)
    :provider==='canada'?['Trail/Long/(13-24)','Trail/Short/(14-24)','Trail/Bridge/(14-24)'].includes(name)
    :provider==='nsw'&&['RoadAgg_M','RoadSegment Tunnel','RoadSegment Bridge'].includes(name)&&properties._symbol===8;
}
function roadLayer(provider,name,properties) {
  if(provider==='world')return require('./routing-world').roadLayer(name,properties);
  if(provider==='vic')return name==='Local Roads'?[0,1].includes(properties._symbol)
    :VIC_TRAIL_LAYERS.includes(name)&&Number.isInteger(properties._symbol)&&properties._symbol>=0&&properties._symbol<=7;
  return provider==='qld'?['Roads (High Detail)','Road Bridge/Overpass'].includes(name)
    :provider==='canada'?['Road/Large/(10-15)','Road/Tunnel/(12-15)','Road/Large/(15-24)','Road/Tunnel/Large/(15-24)'].includes(name)
    :provider==='nsw'&&['RoadAgg_M','RoadSegment Tunnel','RoadSegment Bridge'].includes(name)
      &&Number.isInteger(properties._symbol)&&properties._symbol>=0&&properties._symbol<=10&&properties._symbol!==8;
}
async function decodeTrails(bytes,provider,{z,x,y},{includeRoads=false}={}) {
  if(bytes[0]===0x1f&&bytes[1]===0x8b)bytes=gunzipSync(bytes,{maxOutputLength:32*1024*1024});
  if(provider==='qld')bytes=normalizeVectorValues(bytes);
  const [{VectorTile},{PbfReader}]=await Promise.all([import('@mapbox/vector-tile'),import('pbf')]);
  const tile=new VectorTile(new PbfReader(bytes)),features=[];
  for(const [name,layer]of Object.entries(tile.layers)) {
    if(['qld','canada'].includes(provider)&&!trailLayer(provider,name,{})&&!(includeRoads&&roadLayer(provider,name,{})))continue;
    if(provider==='vic'&&!VIC_TRAIL_LAYERS.includes(name)&&!(includeRoads&&name==='Local Roads'))continue;
    if(provider==='nsw'&&!['RoadAgg_M','RoadSegment Tunnel','RoadSegment Bridge'].includes(name))continue;
    for(let i=0;i<layer.length;i++) {
      const f=layer.feature(i);
      const trail=trailLayer(provider,name,f.properties),road=includeRoads&&roadLayer(provider,name,f.properties);
      if(f.type!==2||(!trail&&!road))continue;
      const geo=f.toGeoJSON(x,y,z);
      features.push({type:'Feature',properties:{sourceLayer:name,...(road?{kind:'road'}:{})},geometry:geo.geometry});
    }
  }
  return {type:'FeatureCollection',features};
}
function planMappedLineTiles(bounds,provider,nativeZoom,{signal,minimumVicZoom=13,zoom=routingVectorZoom(provider)}={}) {
  return planTrailTiles(bounds,provider,async(p,t)=>{
    const z=await nativeZoom(p,t);
    if(p.id==='vic'&&(z===null||z<minimumVicZoom))throw httpError('Detailed Vicmap line coverage is unavailable for part of this study',422);
    return z;
  },{signal,zoom});
}
module.exports={decodeTrails,trailLayer,roadLayer,planTrailTiles,planMappedLineTiles,routingVectorZoom,supportsMappedLines,strictMappedLines};
