import {distance,recordingDistances} from './core.mjs';
import {validStudyBounds} from './study-bounds.mjs';

const MATCH_METRES=0.01;
const validPoint=p=>Array.isArray(p)&&p.length>=2&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.051129;
const validRange=(recording,section)=>Array.isArray(recording?.points)&&Number.isInteger(section?.start)&&Number.isInteger(section?.end)
  &&section.start>=0&&section.end>section.start&&section.end<recording.points.length;
const interpolate=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];

export const waypointIsSnapped=waypoint=>waypoint?.positionMode==='gpx';

// Cheapest insertion using only straight-line ground distances. Stable ties
// choose the first leg, so repeated coordinates and loops remain predictable.
export function smartWaypointIndex(point,{start,end},waypoints=[]) {
  const anchors=[start,...waypoints.map(w=>w.point),end];
  if(!validPoint(point)||!anchors.every(validPoint))throw new Error('Choose valid route anchors before inserting a waypoint');
  let best=0,minimum=Infinity;
  for(let i=0;i<anchors.length-1;i++) {
    const added=distance(anchors[i],point)+distance(point,anchors[i+1])-distance(anchors[i],anchors[i+1]);
    if(added<minimum-1e-6){minimum=added;best=i;}
  }
  return best;
}

// This resolves stored provenance; it never finds a different nearby segment.
// Invalid provenance can be converted to Free without moving the chosen point.
export function resolveGpxAnchor(waypoint,recording,section,distances) {
  if(!waypointIsSnapped(waypoint)||!validPoint(waypoint.point)||!validRange(recording,section))return null;
  const {afterIndex,fraction}=waypoint.gpxAnchor||{};
  if(!Number.isInteger(afterIndex)||afterIndex<section.start||afterIndex>=section.end
      ||!Number.isFinite(fraction)||fraction<0||fraction>1
      ||recording.gaps?.some(g=>g.afterIndex===afterIndex))return null;
  const a=recording.points[afterIndex],b=recording.points[afterIndex+1];
  if(!validPoint(a)||!validPoint(b))return null;
  const point=interpolate(a,b,fraction);
  if(distance(point,waypoint.point)>MATCH_METRES)return null;
  const ds=distances||recordingDistances(recording.points);
  return {point,afterIndex,fraction,recordingPosition:afterIndex+fraction,
    distance:ds[afterIndex]-ds[section.start]+fraction*(ds[afterIndex+1]-ds[afterIndex])};
}

function positioned(waypoint,point,mode,gpxAnchor,edited) {
  const next={...waypoint,point:point.slice(0,2),positionMode:mode};
  if(gpxAnchor)next.gpxAnchor={...gpxAnchor};else delete next.gpxAnchor;
  if(waypoint.autoSummit)next.autoSummit={...waypoint.autoSummit,...(edited?{edited:true}:{})};
  return next;
}

export function freeWaypoint(waypoint,point=waypoint.point) {
  if(!validPoint(point))throw new Error('Choose a valid waypoint coordinate');
  return positioned(waypoint,point,'free',null,true);
}

export function snapWaypointToGpx(waypoint,point,recording,section) {
  if(!validPoint(point)||!validRange(recording,section))return null;
  const gaps=new Set((recording.gaps||[]).map(g=>g.afterIndex));
  const eastScale=Math.cos(point[1]*Math.PI/180);
  let best=null;
  for(let i=section.start;i<section.end;i++) {
    if(gaps.has(i))continue;
    const a=recording.points[i],b=recording.points[i+1];
    if(!validPoint(a)||!validPoint(b))continue;
    const x=(b[0]-a[0])*eastScale,y=b[1]-a[1],lengthSquared=x*x+y*y;
    const fraction=lengthSquared?Math.max(0,Math.min(1,((point[0]-a[0])*eastScale*x+(point[1]-a[1])*y)/lengthSquared)):0;
    const snapped=interpolate(a,b,fraction),error=distance(point,snapped);
    // Preserve the current branch when two out-and-back segments coincide.
    const tied=best&&Math.abs(error-best.error)<1e-6;
    if(!best||error<best.error-1e-6||(tied&&i===waypoint.gpxAnchor?.afterIndex))best={point:snapped,afterIndex:i,fraction,error};
  }
  return best?positioned(waypoint,best.point,'gpx',{afterIndex:best.afterIndex,fraction:best.fraction},true):null;
}

// Do not change the stored waypoints until a drop has been accepted.
export function previewWaypointMove(waypoint,point,recording,section) {
  if(!validPoint(point))return null;
  return waypointIsSnapped(waypoint)?snapWaypointToGpx(waypoint,point,recording,section):freeWaypoint(waypoint,point);
}

export function waypointPositionChanged(before,after) {
  return !!after&&(before.point[0]!==after.point[0]||before.point[1]!==after.point[1]
    ||before.gpxAnchor?.afterIndex!==after.gpxAnchor?.afterIndex||before.gpxAnchor?.fraction!==after.gpxAnchor?.fraction);
}

export function acceptWaypointDrop(before,after,bounds,confirmExpansion) {
  if(!waypointPositionChanged(before,after))return false;
  const [x,y]=after.point;
  const outside=validStudyBounds(bounds)&&(x<bounds[0]||x>bounds[2]||y<bounds[1]||y>bounds[3]);
  return !outside||confirmExpansion();
}

export function waypointFeatures(waypoints=[]) {
  return {type:'FeatureCollection',features:waypoints.map((w,i)=>({type:'Feature',
    geometry:{type:'Point',coordinates:w.point},properties:{id:w.id,label:String(i+1)}}))};
}

export function normalizeWaypointModes(section,recording,distances) {
  const ds=validRange(recording,section)?distances||recordingDistances(recording.points):null;
  const gaps=new Set((recording?.gaps||[]).map(g=>g.afterIndex));
  return {...section,waypoints:(section.waypoints||[]).map(w=>{
    if(w.positionMode==='free')return positioned(w,w.point,'free',null,false);
    if(waypointIsSnapped(w)) {
      const resolved=resolveGpxAnchor(w,recording,section,ds);
      return resolved?positioned(w,resolved.point,'gpx',w.gpxAnchor,false):positioned(w,w.point,'free',null,true);
    }
    const index=w.autoSummit?.recordingIndex;
    if(ds&&w.autoSummit?.edited===false&&Number.isInteger(index)&&index>=section.start&&index<=section.end
        &&distance(recording.points[index],w.point)<=MATCH_METRES) {
      // Prefer the following valid segment; a gap-edge summit can also use the
      // previous real segment, with fraction one, without inventing a bridge.
      const afterIndex=index<section.end&&!gaps.has(index)?index:index>section.start&&!gaps.has(index-1)?index-1:null;
      if(afterIndex!==null)return positioned(w,recording.points[index],'gpx',{afterIndex,fraction:afterIndex===index?0:1},false);
    }
    return positioned(w,w.point,'free',null,false);
  })};
}
