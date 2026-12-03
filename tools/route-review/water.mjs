// Vector barriers stay independent of DEM resolution. Even a sliver narrower
// than one elevation cell blocks an edge; island holes remain land.
const R = 6378137, BIN = 256, EPS = 1e-6;
const project = p => [R*p[0]*Math.PI/180, R*Math.asinh(Math.tan(p[1]*Math.PI/180))];
const bbox = (a,b) => [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])];
const overlaps = (a,b) => a[0]<=b[2]+EPS&&a[2]+EPS>=b[0]&&a[1]<=b[3]+EPS&&a[3]+EPS>=b[1];
const cross = (a,b,p) => (b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
const expanded=(bounds,r)=>[bounds[0]-r,bounds[1]-r,bounds[2]+r,bounds[3]+r];
function pointSegmentDistance(p,a,b) {
  const dx=b[0]-a[0],dy=b[1]-a[1],squared=dx*dx+dy*dy,t=squared?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/squared)):0;
  const q=[a[0]+t*dx,a[1]+t*dy];
  // Local Mercator length corrected at the closest pair's latitude. Margins
  // are at most 200m; they do not grow in ground metres toward the poles.
  return Math.hypot(p[0]-q[0],p[1]-q[1])/Math.cosh((p[1]+q[1])/(2*R));
}
function onSegment(p,a,b) {
  return overlaps(bbox(a,b),[...p,...p])&&Math.abs(cross(a,b,p))<=EPS*Math.max(1,Math.hypot(b[0]-a[0],b[1]-a[1]));
}
function intersects(a,b,c,d) {
  if(!overlaps(bbox(a,b),bbox(c,d)))return false;
  const abC=cross(a,b,c),abD=cross(a,b,d),cdA=cross(c,d,a),cdB=cross(c,d,b);
  if(onSegment(c,a,b)||onSegment(d,a,b)||onSegment(a,c,d)||onSegment(b,c,d))return true;
  return (abC>0)!==(abD>0)&&(cdA>0)!==(cdB>0);
}

export function createWaterBarrier(collection,{bufferMeters=0}={}) {
  if(!Number.isFinite(bufferMeters)||bufferMeters<0||bufferMeters>200)throw new Error('Mapped water margin must be between 0 and 200 metres');
  if(!collection||collection.type!=='FeatureCollection'||!Array.isArray(collection.features)||collection.features.length>10000)
    throw new Error('Invalid mapped water collection');
  const polygons=[],edges=[],bins=new Map();
  let vertices=0,indexEntries=0;
  const coordinate=p=>Array.isArray(p)&&p.length>=2&&p.slice(0,2).every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.051129;
  for(const feature of collection.features) {
    const g=feature?.geometry;
    if(feature?.type!=='Feature'||!['Polygon','MultiPolygon'].includes(g?.type)||!Array.isArray(g.coordinates))throw new Error('Water barriers must be polygons');
    const parts=g.type==='Polygon'?[g.coordinates]:g.coordinates;
    if(!parts.length)throw new Error('Empty water geometry');
    for(const rings of parts) {
      if(!Array.isArray(rings)||!rings.length)throw new Error('Empty water polygon');
      const polygon={bounds:[Infinity,Infinity,-Infinity,-Infinity],rows:new Map()};
      for(const ring of rings) {
        if(!Array.isArray(ring)||ring.length<4||!ring.every(coordinate)||ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])
          throw new Error('Water rings must be finite and closed');
        vertices+=ring.length;
        if(vertices>500000)throw new Error('Mapped water exceeds the local vertex limit');
        const points=ring.map(project);
        for(let i=1;i<points.length;i++) {
          if(Math.abs(ring[i][0]-ring[i-1][0])>180)throw new Error('Split antimeridian water polygons before routing');
          const a=points[i-1],b=points[i];
          if(a[0]===b[0]&&a[1]===b[1])continue;
          const bounds=bbox(a,b),edge={a,b,bounds},id=edges.length;edges.push(edge);
          polygon.bounds=[Math.min(polygon.bounds[0],bounds[0]),Math.min(polygon.bounds[1],bounds[1]),Math.max(polygon.bounds[2],bounds[2]),Math.max(polygon.bounds[3],bounds[3])];
          const x1=Math.floor((bounds[0]-EPS)/BIN),x2=Math.floor((bounds[2]+EPS)/BIN);
          const y1=Math.floor((bounds[1]-EPS)/BIN),y2=Math.floor((bounds[3]+EPS)/BIN);
          indexEntries+=(x2-x1+1)*(y2-y1+1);
          if(indexEntries>2000000)throw new Error('Clip mapped water to the local terrain before routing');
          for(let y=y1;y<=y2;y++) {
            if(!polygon.rows.has(y))polygon.rows.set(y,[]);
            polygon.rows.get(y).push(edge);
            for(let x=x1;x<=x2;x++) {
              const key=`${x},${y}`;
              if(!bins.has(key))bins.set(key,[]);
              bins.get(key).push(id);
            }
          }
        }
      }
      if(!polygon.rows.size)throw new Error('Degenerate water polygon');
      polygons.push(polygon);
    }
  }
  function pointBlockedProjected(p) {
    for(const polygon of polygons) {
      if(!overlaps(polygon.bounds,[...p,...p]))continue;
      let inside=false;
      // Even/odd across outer and inner rings respects island holes regardless
      // of ring winding. The preparer validates polygon topology with GDAL.
      for(const {a,b} of polygon.rows.get(Math.floor(p[1]/BIN))||[]) {
        if(onSegment(p,a,b))return true;
        if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;
      }
      if(inside)return true;
    }
    return false;
  }
  function nearbyEdges(bounds,callback) {
    // Conservative query radius; each candidate is then tested in ground m.
    const radius=bufferMeters*Math.cosh((Math.max(Math.abs(bounds[1]),Math.abs(bounds[3]))+2500)/R),query=expanded(bounds,radius),checked=new Set();
    for(let y=Math.floor((query[1]-EPS)/BIN);y<=Math.floor((query[3]+EPS)/BIN);y++)for(let x=Math.floor((query[0]-EPS)/BIN);x<=Math.floor((query[2]+EPS)/BIN);x++) {
      for(const id of bins.get(`${x},${y}`)||[]) {
        if(checked.has(id))continue;checked.add(id);
        const edge=edges[id];if(overlaps(query,edge.bounds)&&callback(edge))return true;
      }
    }
    return false;
  }
  function sampleProjected(p) {
    const water=pointBlockedProjected(p),margin=!water&&bufferMeters>0&&nearbyEdges([...p,...p],edge=>pointSegmentDistance(p,edge.a,edge.b)<=bufferMeters+EPS);
    return {water,margin,blocked:water||margin};
  }
  function segmentBlocked(a,b) {
    a=project(a);b=project(b);
    if(pointBlockedProjected(a)||pointBlockedProjected(b))return true;
    if(bufferMeters)return nearbyEdges(bbox(a,b),edge=>intersects(a,b,edge.a,edge.b)||Math.min(
      pointSegmentDistance(a,edge.a,edge.b),pointSegmentDistance(b,edge.a,edge.b),pointSegmentDistance(edge.a,a,b),pointSegmentDistance(edge.b,a,b))<=bufferMeters+EPS);
    const bounds=bbox(a,b),checked=new Set();
    for(let y=Math.floor((bounds[1]-EPS)/BIN);y<=Math.floor((bounds[3]+EPS)/BIN);y++) {
      for(let x=Math.floor((bounds[0]-EPS)/BIN);x<=Math.floor((bounds[2]+EPS)/BIN);x++) {
        for(const id of bins.get(`${x},${y}`)||[]) {
          if(checked.has(id))continue;
          checked.add(id);
          const edge=edges[id];
          if(overlaps(bounds,edge.bounds)&&intersects(a,b,edge.a,edge.b))return true;
        }
      }
    }
    return false;
  }
  function blockedIntervals(a,b,{includeBuffer=true}={}) {
    a=project(a);b=project(b);
    const vx=b[0]-a[0],vy=b[1]-a[1],squared=vx*vx+vy*vy;
    if(squared<=EPS*EPS)return (includeBuffer?sampleProjected(a).blocked:pointBlockedProjected(a))?[[0,1]]:[];
    const bounds=bbox(a,b),checked=new Set(),cuts=[0,1];
    const cut=t=>{if(t>0&&t<1)cuts.push(t);};
    for(let y=Math.floor((bounds[1]-EPS)/BIN);y<=Math.floor((bounds[3]+EPS)/BIN);y++)for(let x=Math.floor((bounds[0]-EPS)/BIN);x<=Math.floor((bounds[2]+EPS)/BIN);x++) {
      for(const id of bins.get(`${x},${y}`)||[]) {
        if(checked.has(id))continue;checked.add(id);
        const {a:c,b:d,bounds:edgeBounds}=edges[id];if(!overlaps(bounds,edgeBounds)||!intersects(a,b,c,d))continue;
        const wx=d[0]-c[0],wy=d[1]-c[1],denominator=vx*wy-vy*wx;
        if(Math.abs(denominator)>1e-12)cut(((c[0]-a[0])*wy-(c[1]-a[1])*wx)/denominator);
        else {cut(((c[0]-a[0])*vx+(c[1]-a[1])*vy)/squared);cut(((d[0]-a[0])*vx+(d[1]-a[1])*vy)/squared);}
      }
    }
    cuts.sort((a,b)=>a-b);const intervals=[];
    for(let i=1;i<cuts.length;i++)if(cuts[i]>cuts[i-1]) {
      const t=(cuts[i]+cuts[i-1])/2;if(pointBlockedProjected([a[0]+vx*t,a[1]+vy*t]))intervals.push([cuts[i-1],cuts[i]]);
    }
    if(includeBuffer&&bufferMeters)nearbyEdges(bounds,edge=>{
      const value=t=>pointSegmentDistance([a[0]+vx*t,a[1]+vy*t],edge.a,edge.b)-bufferMeters-EPS;
      const candidates=[0,1,...[edge.a,edge.b].map(p=>Math.max(0,Math.min(1,((p[0]-a[0])*vx+(p[1]-a[1])*vy)/squared)))];
      const wx=edge.b[0]-edge.a[0],wy=edge.b[1]-edge.a[1],den=vx*wy-vy*wx;
      if(Math.abs(den)>1e-12)candidates.push(Math.max(0,Math.min(1,((edge.a[0]-a[0])*wy-(edge.a[1]-a[1])*wx)/den)));
      const middle=candidates.reduce((best,t)=>value(t)<value(best)?t:best,0);
      if(value(middle)>0)return false;
      let start=0,end=1;
      if(value(0)>0){let lo=0,hi=middle;for(let i=0;i<36;i++){const t=(lo+hi)/2;if(value(t)>0)lo=t;else hi=t;}start=hi;}
      if(value(1)>0){let lo=middle,hi=1;for(let i=0;i<36;i++){const t=(lo+hi)/2;if(value(t)>0)hi=t;else lo=t;}end=lo;}
      intervals.push([start,end]);return false;
    });
    intervals.sort((a,b)=>a[0]-b[0]);const merged=[];
    for(const interval of intervals){const previous=merged.at(-1);if(previous&&interval[0]<=previous[1]+1e-10)previous[1]=Math.max(previous[1],interval[1]);else merged.push(interval);}
    return merged;
  }
  const segmentFraction=(a,b)=>Math.min(1,blockedIntervals(a,b,{includeBuffer:false}).reduce((sum,[start,end])=>sum+end-start,0));
  return {pointBlocked:p=>sampleProjected(project(p)).blocked,sampleProjected,segmentBlocked,segmentFraction,blockedIntervals,polygonCount:polygons.length,bufferMeters};
}
