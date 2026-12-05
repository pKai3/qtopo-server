const R=6378137,RAD=Math.PI/180;
const project=p=>[R*p[0]*RAD,R*Math.asinh(Math.tan(p[1]*RAD))];
const validPoint=p=>Array.isArray(p)&&p.length>=2&&p.slice(0,2).every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.05112878;

export async function fetchStreams(bounds,provider,{signal,onProgress=()=>{},fetchImpl=fetch}={}) {
  if(!['qld','nsw','canada','vic','world'].includes(provider))throw new Error('Mapped stream crossings are unavailable for this basemap.');
  const timeout=()=>signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000);
  const response=await fetchImpl(`/api/routing/streams/${provider}/plan?bounds=${encodeURIComponent(bounds.join(','))}${provider==='canada'?'&sourceZoom=12':provider==='qld'?'&sourceZoom=14':''}`,{signal:timeout()});
  if(!response.ok)throw new Error(response.status===413?'Stream coverage is too large for one study.':'Mapped streams could not load. Retry, or turn off stream crossings.');
  const {tiles}=await response.json();
  if(!Array.isArray(tiles)||tiles.length>1024||tiles.some(t=>!t||!Number.isInteger(t.z)||t.z<0||t.z>16||(provider==='canada'&&t.z!==12)||(provider==='qld'&&t.z!==14)||!Number.isInteger(t.x)||!Number.isInteger(t.y)||t.x<0||t.y<0||t.x>=2**t.z||t.y>=2**t.z))throw new Error('Invalid stream tile plan');
  const features=[],seen=new Set();let next=0,done=0,vertices=0,segments=0;
  await Promise.all(Array.from({length:Math.min(8,tiles.length)},async()=>{
    while(next<tiles.length) {
      const {z,x,y}=tiles[next++];signal?.throwIfAborted();
      const response=await fetchImpl(`/api/routing/streams/${provider}/${z}/${x}/${y}.json`,{signal:timeout()});
      if(!response.ok)throw new Error('Mapped streams could not load. Retry, or turn off stream crossings.');
      const data=await response.json();if(data.type!=='FeatureCollection'||!Array.isArray(data.features))throw new Error('Invalid mapped streams');
      for(const feature of data.features){
        const size=streamGeometrySize(feature.geometry),key=JSON.stringify(feature.geometry);
        if(!seen.has(key)){
          vertices+=size.vertices;segments+=size.segments;
          if(vertices>500000||segments>1000000)throw new Error('Mapped streams exceed the routing geometry limit. Use a smaller study.');
          seen.add(key);features.push(feature);
        }
      }
      onProgress(++done,tiles.length);
    }
  }));
  return {type:'FeatureCollection',features};
}

function streamGeometrySize(geometry) {
  const lines=geometry?.type==='LineString'?[geometry.coordinates]:geometry?.type==='MultiLineString'?geometry.coordinates:null;
  if(!Array.isArray(lines))throw new Error('Stream geometry must be a line');
  let vertices=0,segments=0;
  for(const line of lines) {
    if(!Array.isArray(line)||line.length<2||line.some(p=>!validPoint(p)))throw new Error('Invalid stream coordinates');
    vertices+=line.length;
    if(vertices>500000)throw new Error('Mapped streams exceed the vertex limit');
    for(let i=1;i<line.length;i++) {
      const a=project(line[i-1]),b=project(line[i]),parts=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/256);
      if(parts>100000)throw new Error('Oversized mapped stream segment');segments+=parts;
      if(segments>1000000)throw new Error('Mapped streams exceed the segment limit');
    }
  }
  return {vertices,segments};
}

// Include input geometry and the private spatial index in worker admission.
// Validation remains the index constructor's responsibility.
export function streamInputBytes(collection) {
  let vertices=0,segments=0;
  for(const feature of collection?.features||[]) {
    const geometry=feature.geometry,lines=geometry?.type==='LineString'?[geometry.coordinates]:geometry?.type==='MultiLineString'?geometry.coordinates:[];
    for(const line of lines||[]) {
      vertices+=line.length;
      for(let i=1;i<line.length;i++)if(validPoint(line[i-1])&&validPoint(line[i])) {
        const a=project(line[i-1]),b=project(line[i]);segments+=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/256);
      }
    }
  }
  return Math.min(vertices,500000)*128+Math.min(segments,1000000)*320;
}

// Costs intersections, not distance beside/along a stream. A crossing exactly
// at a routing vertex contributes half on each adjoining edge, preventing
// extra charges from terrain/trail sampling. Geometry duplicates and shared
// stream vertices are merged at the intersection. Complete-polyline pricing
// below removes same-bank touches that this local search estimate cannot infer.
export function createStreamCrossings(collection) {
  if(collection==null)throw new Error('Mapped stream data has not loaded. Retry or turn off stream crossings.');
  if(collection.type!=='FeatureCollection'||!Array.isArray(collection.features))throw new Error('Invalid mapped streams');
  const segments=[],buckets=new Map(),unique=new Set(),cell=256;
  const bucket=(x,y)=>`${x},${y}`;let vertices=0;
  for(const feature of collection.features) {
    const geometry=feature.geometry,lines=geometry?.type==='LineString'?[geometry.coordinates]:geometry?.type==='MultiLineString'?geometry.coordinates:null;
    if(!Array.isArray(lines))throw new Error('Stream geometry must be a line');
    for(const line of lines) {
      if(!Array.isArray(line)||line.length<2||line.some(p=>!validPoint(p)))throw new Error('Invalid stream coordinates');
      vertices+=line.length;if(vertices>500000)throw new Error('Mapped streams exceed the vertex limit');
      for(let i=1;i<line.length;i++) {
        const a=project(line[i-1]),b=project(line[i]),length=Math.hypot(b[0]-a[0],b[1]-a[1]);
        if(length<1e-7)continue;
        const key=[a.map(n=>n.toFixed(5)).join(','),b.map(n=>n.toFixed(5)).join(',')].sort().join('|');
        if(unique.has(key))continue;unique.add(key);
        const parts=Math.ceil(length/cell);if(parts>100000)throw new Error('Oversized mapped stream segment');
        for(let j=0;j<parts;j++) {
          if(segments.length>=1000000)throw new Error('Mapped streams exceed the segment limit');
          const from=a.map((v,k)=>v+(b[k]-v)*j/parts),to=a.map((v,k)=>v+(b[k]-v)*(j+1)/parts),id=segments.length;
          segments.push([from,to]);
          for(let y=Math.floor(Math.min(from[1],to[1])/cell);y<=Math.floor(Math.max(from[1],to[1])/cell);y++)for(let x=Math.floor(Math.min(from[0],to[0])/cell);x<=Math.floor(Math.max(from[0],to[0])/cell);x++) {
            const key=bucket(x,y);if(!buckets.has(key))buckets.set(key,[]);buckets.get(key).push(id);
          }
        }
      }
    }
  }
  function nearby(a,b) {
    const candidates=new Set(),epsilon=1e-7;
    const x0=Math.floor((Math.min(a[0],b[0])-epsilon)/cell),x1=Math.floor((Math.max(a[0],b[0])+epsilon)/cell),y0=Math.floor((Math.min(a[1],b[1])-epsilon)/cell),y1=Math.floor((Math.max(a[1],b[1])+epsilon)/cell);
    if((x1-x0+1)*(y1-y0+1)>1000000)throw new Error('Stream crossing segment exceeds the traversal limit');
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)for(const id of buckets.get(bucket(x,y))||[])candidates.add(id);
    return candidates;
  }
  function count(from,to) {
    const a=project(from),b=project(to),rx=b[0]-a[0],ry=b[1]-a[1],length=Math.hypot(rx,ry);
    if(length<1e-7)return 0;
    const candidates=nearby(a,b),hits=[],epsilon=1e-7;
    for(const id of candidates) {
      const [c,d]=segments[id],sx=d[0]-c[0],sy=d[1]-c[1],denominator=rx*sy-ry*sx;
      if(Math.abs(denominator)<1e-10*length*Math.hypot(sx,sy))continue;
      const cx=c[0]-a[0],cy=c[1]-a[1],t=(cx*sy-cy*sx)/denominator,u=(cx*ry-cy*rx)/denominator;
      if(t< -epsilon/length||t>1+epsilon/length||u< -1e-9||u>1+1e-9)continue;
      const side1=(rx*cy-ry*cx)/length,side2=(rx*(d[1]-a[1])-ry*(d[0]-a[0]))/length;
      hits.push({t:Math.max(0,Math.min(1,t)),positive:side1>epsilon||side2>epsilon,negative:side1< -epsilon||side2< -epsilon});
    }
    hits.sort((a,b)=>a.t-b.t);const distinct=[];
    for(const hit of hits) {
      const previous=distinct.at(-1);
      if(previous&&(hit.t-previous.t)*length<1e-5){previous.positive||=hit.positive;previous.negative||=hit.negative;}
      else distinct.push({...hit});
    }
    return distinct.reduce((sum,hit)=>sum+(hit.positive&&hit.negative?(hit.t*length<1e-5||(1-hit.t)*length<1e-5?.5:1):0),0);
  }
  // Final costs use the complete polyline: contacts and stretches following a
  // stream are counted only when the route actually changes banks. The edge
  // counter above remains an edge-local, history-free search approximation.
  function countPolyline(coordinates) {
    const points=[];for(const coordinate of coordinates){const point=project(coordinate);if(!points.length||Math.hypot(point[0]-points.at(-1)[0],point[1]-points.at(-1)[1])>1e-7)points.push(point);}
    if(points.length<2)return 0;
    const distances=[0],events=[],overlaps=[],epsilon=1e-5;
    for(let i=1;i<points.length;i++) {
      const a=points[i-1],b=points[i],rx=b[0]-a[0],ry=b[1]-a[1],length=Math.hypot(rx,ry),start=distances.at(-1);distances.push(start+length);
      for(const id of nearby(a,b)) {
        const [c,d]=segments[id],sx=d[0]-c[0],sy=d[1]-c[1],cx=c[0]-a[0],cy=c[1]-a[1],denominator=rx*sy-ry*sx;
        if(Math.abs(denominator)<1e-10*length*Math.hypot(sx,sy)) {
          if(Math.abs(rx*cy-ry*cx)/length>epsilon)continue;
          const u=(cx*rx+cy*ry)/length,v=((d[0]-a[0])*rx+(d[1]-a[1])*ry)/length;
          const from=Math.max(0,Math.min(u,v)),to=Math.min(length,Math.max(u,v));
          if(to-from>epsilon)overlaps.push([start+from,start+to]);
        } else {
          const t=(cx*sy-cy*sx)/denominator,u=(cx*ry-cy*rx)/denominator;
          if(t>=-epsilon/length&&t<=1+epsilon/length&&u>=-1e-9&&u<=1+1e-9)events.push(start+Math.max(0,Math.min(1,t))*length);
        }
      }
    }
    const total=distances.at(-1),cross=(a,b)=>a[0]*b[1]-a[1]*b[0],minus=(a,b)=>[a[0]-b[0],a[1]-b[1]];
    function pointAt(position) {
      let lo=1,hi=distances.length-1;while(lo<hi){const mid=(lo+hi)>>1;if(distances[mid]<position)lo=mid+1;else hi=mid;}
      const t=(position-distances[lo-1])/(distances[lo]-distances[lo-1]);return points[lo-1].map((v,k)=>v+(points[lo][k]-v)*t);
    }
    const runs=[];overlaps.sort((a,b)=>a[0]-b[0]);
    for(const interval of overlaps){const previous=runs.at(-1);if(previous&&interval[0]<=previous[1]+epsilon)previous[1]=Math.max(previous[1],interval[1]);else runs.push([...interval]);}
    let crossings=0;
    for(const [from,to]of runs) {
      if(from<=epsilon||to>=total-epsilon)continue;
      const step=Math.min(.01,(to-from)/2,from/2,(total-to)/2),a=pointAt(from),b=pointAt(to);
      const before=cross(minus(pointAt(from+step),a),minus(pointAt(from-step),a));
      let after=cross(minus(b,pointAt(to-step)),minus(pointAt(to+step),b));
      // A bank's identity does not reverse when the walker turns around while
      // following the same stream. Transport the entry orientation through
      // bends, flipping the travel-relative exit side at each actual retrace.
      for(let i=1;i<points.length-1;i++)if(distances[i]>from+epsilon&&distances[i]<to-epsilon) {
        const incoming=minus(points[i],points[i-1]),outgoing=minus(points[i+1],points[i]);
        const lengths=Math.hypot(...incoming)*Math.hypot(...outgoing);
        if(incoming[0]*outgoing[0]+incoming[1]*outgoing[1]<0&&Math.abs(cross(incoming,outgoing))<lengths*1e-7)after=-after;
      }
      if(before*after< -1e-20)crossings++;
    }
    events.sort((a,b)=>a-b);let previous=-Infinity;
    for(const position of events) {
      if(position-previous<epsilon)continue;previous=position;
      if(position<=epsilon||position>=total-epsilon||runs.some(([from,to])=>position>=from-epsilon&&position<=to+epsilon))continue;
      const p=pointAt(position),step=Math.min(.01,position/2,(total-position)/2),before=minus(pointAt(position-step),p),after=minus(pointAt(position+step),p);
      const tau=Math.PI*2,start=Math.atan2(before[1],before[0]),arc=(Math.atan2(after[1],after[0])-start+tau)%tau;
      if(arc<1e-7||tau-arc<1e-7)continue;
      let left=false,right=false;
      for(const id of nearby(p,p)) {
        const [a,b]=segments[id],dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy),u=((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(length*length);
        if(u< -epsilon/length||u>1+epsilon/length||Math.abs(dx*(p[1]-a[1])-dy*(p[0]-a[0]))/length>epsilon)continue;
        for(const end of [a,b]) {
          const ray=minus(end,p);if(Math.hypot(...ray)<epsilon)continue;
          const angle=(Math.atan2(ray[1],ray[0])-start+tau)%tau;
          if(angle<1e-7||tau-angle<1e-7||Math.abs(angle-arc)<1e-7)continue;
          if(angle<arc)left=true;else right=true;
        }
      }
      if(left&&right)crossings++;
    }
    return crossings;
  }
  return {count,countPolyline,segmentCount:segments.length};
}

export function repriceStreamCrossings(metrics,points,streams,weight,overrides=[]) {
  if(!streams)return metrics;
  let count=0,run=[];
  for(let i=0;i<points.length;i++) {
    const excluded=i>0&&overrides.some(part=>i>part.startPointIndex&&i<=part.endPointIndex);
    if(excluded){count+=streams.countPolyline(run);run=[];}
    if(!run.length||!excluded)run.push(points[i]);
  }
  count+=streams.countPolyline(run);
  const cost=count*weight;metrics.cost+=cost-(metrics.breakdown.streamCrossings||0);
  metrics.streamCrossings=count;metrics.breakdown.streamCrossings=cost;return metrics;
}
