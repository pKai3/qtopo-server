import {distance} from './core.mjs';
const R=6378137,rad=Math.PI/180;
const MAX_TRAIL_GRAPH_NODES=250_000;
const project=p=>[R*p[0]*rad,R*Math.asinh(Math.tan(p[1]*rad))];
const unproject=p=>[p[0]/R/rad,Math.atan(Math.sinh(p[1]/R))/rad];

export function trailTiles([w,s,e,n],z=16) {
  const xy=([lon,lat])=>[(lon+180)/360*2**z,(1-Math.asinh(Math.tan(lat*rad))/Math.PI)/2*2**z];
  const [x0,y1]=xy([w,s]),[x1,y0]=xy([e,n]);
  if((Math.floor(x1)-Math.floor(x0)+1)*(Math.floor(y1)-Math.floor(y0)+1)>1024)throw new Error('Trail coverage is too large for one study.');
  const tiles=[];for(let y=Math.floor(y0);y<=Math.floor(y1);y++)for(let x=Math.floor(x0);x<=Math.floor(x1);x++)tiles.push({z,x,y});
  return tiles;
}
// Cover the entire loaded heat raster, including roads just outside it whose
// maximum 100 m buffer intersects a pixel. Width edits can reuse this input.
export function heatmapRoadBounds(bounds,z=15) {
  const tiles=trailTiles(bounds,z),n=2**z;
  const lon=x=>x/n*360-180,lat=y=>Math.atan(Math.sinh(Math.PI*(1-2*y/n)))/rad;
  const w=lon(Math.min(...tiles.map(t=>t.x))),e=lon(Math.max(...tiles.map(t=>t.x))+1);
  const s=lat(Math.max(...tiles.map(t=>t.y))+1),north=lat(Math.min(...tiles.map(t=>t.y)));
  const dLat=100/6371008.8/rad,dLon=dLat/Math.cos(Math.max(Math.abs(s),Math.abs(north))*rad);
  return [Math.max(-180,w-dLon),Math.max(-85.05112877,s-dLat),Math.min(180,e+dLon),Math.min(85.05112877,north+dLat)];
}
export async function fetchTrails(bounds,provider,{signal,onProgress=()=>{},includeRoads=false,roadExclusion=false,fetchImpl=fetch}={}) {
  if(!['qld','nsw','canada','vic','world'].includes(provider))throw new Error('Unknown mapped trail source');
  const timeout=()=>signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000);
  const planResponse=await fetchImpl(`/api/routing/trails/${provider}/plan?bounds=${encodeURIComponent(bounds.join(','))}${provider==='qld'?'&sourceZoom=14':''}`,{signal:timeout()});
  const loadError=roadExclusion?'Mapped roads could not load. Retry, or turn off Strava road exclusion.':'Mapped trails could not load. Retry, or turn off trail routing.';
  if(!planResponse.ok)throw new Error(planResponse.status===413?'Trail coverage is too large for one study.':loadError);
  const plan=await planResponse.json(),tiles=plan.tiles;
  if(!Array.isArray(tiles)||tiles.length>1024||tiles.some(t=>!t||!Number.isInteger(t.z)||t.z<0||t.z>16||(provider==='qld'&&t.z!==14)||!Number.isInteger(t.x)||!Number.isInteger(t.y)||t.x<0||t.y<0||t.x>=2**t.z||t.y>=2**t.z))throw new Error('Invalid trail tile plan');
  const features=[],seen=new Set();let next=0,done=0;
  await Promise.all(Array.from({length:Math.min(8,tiles.length)},async()=>{
    while(next<tiles.length) {
      const {z,x,y}=tiles[next++];signal?.throwIfAborted();
      const r=await fetchImpl(`/api/routing/trails/${provider}/${z}/${x}/${y}.json${includeRoads?'?roads=1':''}`,{signal:timeout()});
      if(!r.ok)throw new Error(loadError);
      const data=await r.json();if(data.type!=='FeatureCollection'||!Array.isArray(data.features))throw new Error('Invalid trail data');
      for(const f of data.features){const key=JSON.stringify([f.properties?.kind==='road',f.geometry]);if(!seen.has(key)){seen.add(key);features.push(f);}}
      onProgress(++done,tiles.length);
    }
  }));
  return {type:'FeatureCollection',features};
}

// A separate graph follows the published line itself. Only its edges are
// allowed to bypass slope limits; nearby off-trail lattice edges never are.
export function createTrailGraph(collection,{toVertex,inside,spacing=4}) {
  const nodes=[],edges=[],buckets=new Map(),unique=new Map();let vertices=0,backroadHops=0,backroadLimited=false;
  if(!collection)return {nodes,edges,near:()=>[],onTrail:()=>false};
  if(collection.type!=='FeatureCollection'||!Array.isArray(collection.features))throw new Error('Invalid mapped trails');
  const hasBackroadRoads=collection.features.some(feature=>feature.properties?.source==='backroadstatus');
  // Keep sources separate so Backroad exceptions require actual connected
  // provider geometry, not the looser historical basemap proximity check.
  const verifiedEdges=hasBackroadRoads?new Set():null;
  const backroadEdges=hasBackroadRoads?new Set():null;
  const edgeKey=(a,b)=>Math.min(a,b)*MAX_TRAIL_GRAPH_NODES+Math.max(a,b);
  const cell=32, key=(x,y)=>`${x},${y}`;
  const add=p=>{
    if(!inside(p))return -1;
    // Repeated tile-buffer vertices join without merging nearby parallel paths.
    const idKey=p.map(n=>n.toFixed(8)).join(','),existing=unique.get(idKey);if(existing!==undefined)return existing;
    if(nodes.length>=MAX_TRAIL_GRAPH_NODES)throw new Error('Mapped trail network exceeds 250,000 routing nodes');
    const id=nodes.length,xy=project(p),v={...toVertex(p),projected:xy};nodes.push(v);edges.push(new Set());unique.set(idKey,id);
    const k=key(Math.floor(xy[0]/cell),Math.floor(xy[1]/cell));if(!buckets.has(k))buckets.set(k,[]);buckets.get(k).push(id);return id;
  };
  const ordered=hasBackroadRoads?[...collection.features.filter(f=>f.properties?.source!=='backroadstatus'),
    ...collection.features.filter(f=>f.properties?.source==='backroadstatus')]:collection.features;
  outer: for(const feature of ordered) {
    const backroad=feature.properties?.source==='backroadstatus';
    const g=feature.geometry,lines=g?.type==='LineString'?[g.coordinates]:g?.type==='MultiLineString'?g.coordinates:null;
    if(!lines)throw new Error('Trail geometry must be a line');
    for(const line of lines) {
      vertices+=line.length;if(vertices>500000){if(backroad){backroadLimited=true;break outer;}throw new Error('Mapped trails exceed the vertex limit');}
      if(line.some(p=>!Array.isArray(p)||p.length<2||!p.slice(0,2).every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>=85.05112878))throw new Error('Invalid trail coordinates');
      for(let i=1;i<line.length;i++) {
        const a=line[i-1],b=line[i],length=distance(a,b),parts=Math.max(1,Math.ceil(length/spacing));
        if(backroad&&(parts+1+backroadHops>24000||parts+nodes.length>=MAX_TRAIL_GRAPH_NODES)){backroadLimited=true;break outer;}
        if(backroad)backroadHops+=parts+1;
        if(parts>100000)throw new Error('Oversized mapped trail segment');
        const pa=project(a),pb=project(b);let previous=-1;
        for(let j=0;j<=parts;j++) {
          const p=j===0?a.slice(0,2):j===parts?b.slice(0,2):unproject(pa.map((v,k)=>v+(pb[k]-v)*j/parts));
          const id=add(p);if(previous>=0&&id>=0&&id!==previous){
            edges[previous].add(id);edges[id].add(previous);
            if(backroad)backroadEdges.add(edgeKey(previous,id));
            else verifiedEdges?.add(edgeKey(previous,id));
          }previous=id;
        }
      }
    }
  }
  function near(p,radius=12) {
    const xy=project(p),scale=Math.cos(p[1]*rad),r=radius/scale,candidates=[];
    for(let y=Math.floor((xy[1]-r)/cell);y<=Math.floor((xy[1]+r)/cell);y++)for(let x=Math.floor((xy[0]-r)/cell);x<=Math.floor((xy[0]+r)/cell);x++)for(const id of buckets.get(key(x,y))||[]) {
      const d=Math.hypot(xy[0]-nodes[id].projected[0],xy[1]-nodes[id].projected[1])*scale;if(d<=radius)candidates.push({id,d});
    }
    return candidates.sort((a,b)=>a.d-b.d).slice(0,24);
  }
  function onTrail(p,tolerance=.25,verifiedOnly=false,backroadOnly=false) {
    const xy=project(p),scale=Math.cos(p[1]*rad);
    for(const {id}of near(p,spacing*2))for(const j of edges[id]) {
      if((verifiedOnly&&verifiedEdges&&!verifiedEdges.has(edgeKey(id,j)))||
        (backroadOnly&&!backroadEdges?.has(edgeKey(id,j))))continue;
      const a=nodes[id].projected,b=nodes[j].projected,dx=b[0]-a[0],dy=b[1]-a[1],l=dx*dx+dy*dy;
      const t=l?Math.max(0,Math.min(1,((xy[0]-a[0])*dx+(xy[1]-a[1])*dy)/l)):0;
      if(Math.hypot(xy[0]-a[0]-t*dx,xy[1]-a[1]-t*dy)*scale<=tolerance)return true;
    }
    return false;
  }
  // 1 cm accommodates projection/coordinate rounding, not a road corridor.
  const roadPrecision=.01;
  function backroadCovers(from,to){
    if(!backroadEdges?.size)return false;
    const a=project(from),b=project(to),x=b[0]-a[0],y=b[1]-a[1],length=Math.hypot(x,y);
    if(length<1e-9)return onTrail(from,roadPrecision,false,true);
    const scale=Math.cos(from[1]*rad),tolerance=roadPrecision/scale;
    const along=p=>((p[0]-a[0])*x+(p[1]-a[1])*y)/length;
    const aligned=p=>Math.abs((p[0]-a[0])*y-(p[1]-a[1])*x)<=tolerance*length;
    const next=[],seen=new Set();
    function add(id,alongMetres){
      if(alongMetres>=length-tolerance)return true;
      if(!seen.has(id)){next.push([id,alongMetres]);seen.add(id);}
      return false;
    }
    for(const {id} of near(from,spacing+roadPrecision)){
      const start=nodes[id].projected;
      const startDistance=along(start);
      if(!aligned(start)||startDistance>tolerance)continue;
      for(const j of edges[id]){
        const end=nodes[j].projected;
        if(!backroadEdges.has(edgeKey(id,j))||!aligned(end))continue;
        const endDistance=along(end);
        if(endDistance>=-tolerance&&endDistance>startDistance&&add(j,endDistance))return true;
      }
    }
    // At each boundary, continue only along an adjoining provider edge.
    // Separate collinear lines (even with a sub-metre gap) never join here.
    while(next.length){
      const [id,alongMetres]=next.pop();
      for(const j of edges[id]){
        const end=nodes[j].projected;
        if(!backroadEdges.has(edgeKey(id,j))||!aligned(end))continue;
        const endDistance=along(end);
        if(endDistance>alongMetres&&add(j,endDistance))return true;
      }
    }
    return false;
  }
  return {nodes,edges,near,onTrail,hasBackroadRoads,backroadLimited,backroadCovers,
    onBackroad:p=>onTrail(p,roadPrecision,false,true),
    edgeBackroad:(a,b)=>backroadEdges?.has(edgeKey(a,b))===true,
    edgeVerified:(a,b)=>!verifiedEdges||verifiedEdges.has(edgeKey(a,b))};
}
