const LAT_LIMIT=85.051128;
const METRES_PER_DEGREE=111195;
const empty=()=>({type:'FeatureCollection',features:[]});
export const BOUNDS_HANDLES=['nw','n','ne','e','se','s','sw','w'];

export function validStudyBounds(bounds) {
  return Array.isArray(bounds)&&bounds.length===4&&bounds.every(Number.isFinite)
    &&bounds[0]>=-180&&bounds[2]<=180&&bounds[1]>-85.051129&&bounds[3]<85.051129&&bounds[0]<bounds[2]&&bounds[1]<bounds[3];
}
// The requested rectangle is the user-facing area. The DEM can retain a
// larger, grid-aligned crop to reuse downloads and service existing routes.
export function displayedStudyBounds(study) {
  return validStudyBounds(study?.requestedBounds)?study.requestedBounds:study?.bounds;
}
export function boundsContainPoint(bounds,[x,y]) {
  return validStudyBounds(bounds)&&x>bounds[0]&&x<bounds[2]&&y>bounds[1]&&y<bounds[3];
}
export function routeEnvelope(points) {
  if(!points.length)return null;
  const bounds=[Infinity,Infinity,-Infinity,-Infinity];
  for(const p of points) {
    if(!Array.isArray(p)||!Number.isFinite(p[0])||!Number.isFinite(p[1])||Math.abs(p[0])>180||Math.abs(p[1])>=85.051129)throw new Error('The route contains an invalid coordinate.');
    bounds[0]=Math.min(bounds[0],p[0]);bounds[1]=Math.min(bounds[1],p[1]);bounds[2]=Math.max(bounds[2],p[0]);bounds[3]=Math.max(bounds[3],p[1]);
  }
  return bounds;
}
function padded(bounds,metres) {
  const dy=metres/METRES_PER_DEGREE,dx=dy/Math.cos((bounds[1]+bounds[3])*Math.PI/360);
  return [Math.max(-180,bounds[0]-dx),Math.max(-LAT_LIMIT,bounds[1]-dy),Math.min(180,bounds[2]+dx),Math.min(LAT_LIMIT,bounds[3]+dy)];
}
export function automaticStudyBounds(points,marginMetres=500) {
  if(!Number.isFinite(marginMetres)||marginMetres<0)throw new Error('Use a valid terrain margin.');
  const envelope=routeEnvelope(points);
  return envelope?padded(envelope,Math.max(1,marginMetres)):null;
}
export function validateStudyBounds(bounds,points=[]) {
  if(!validStudyBounds(bounds))throw new Error('Use west < east and south < north within the map coordinate limits.');
  const envelope=routeEnvelope(points);
  if(envelope&&(bounds[0]>=envelope[0]||bounds[1]>=envelope[1]||bounds[2]<=envelope[2]||bounds[3]<=envelope[3]))
    throw new Error('The terrain area must contain every route point and required stop.');
  return [...bounds];
}
// Adding or moving a route point can expand a custom box, never silently move
// the route to fit it. One metre of clearance keeps anchors strictly inside.
export function includeRouteInBounds(bounds,points) {
  if(!validStudyBounds(bounds))return automaticStudyBounds(points);
  const required=automaticStudyBounds(points,1);
  return required?[Math.min(bounds[0],required[0]),Math.min(bounds[1],required[1]),Math.max(bounds[2],required[2]),Math.max(bounds[3],required[3])]:[...bounds];
}
// Preserve each custom edge's original clearance as the route grows. Keep
// untouched edges fixed and let a drag back inside undo its temporary growth.
export function followStudyPoints(bounds,offsets,points) {
  if(!validStudyBounds(bounds)||!offsets)return includeRouteInBounds(bounds,points);
  const box=automaticStudyBounds(points,1),route=routeEnvelope(points);
  if(!route)return [...bounds];
  return [Math.max(-180,Math.min(bounds[0],box[0],route[0]-offsets[0])),
    Math.max(-LAT_LIMIT,Math.min(bounds[1],box[1],route[1]-offsets[1])),
    Math.min(180,Math.max(bounds[2],box[2],route[2]+offsets[2])),
    Math.min(LAT_LIMIT,Math.max(bounds[3],box[3],route[3]+offsets[3]))];
}
export function studyEdgeOffsets(bounds,points) {
  const r=routeEnvelope(points);
  return r&&validStudyBounds(bounds)?[r[0]-bounds[0],r[1]-bounds[1],bounds[2]-r[2],bounds[3]-r[3]].map(v=>Math.max(0,v)):null;
}
export function resizeStudyBounds(bounds,handle,point,points=[]) {
  if(!validStudyBounds(bounds)||!BOUNDS_HANDLES.includes(handle)||!Array.isArray(point)||point.length<2||!point.slice(0,2).every(Number.isFinite))throw new Error('Invalid terrain area handle.');
  const next=[...bounds],required=automaticStudyBounds(points,1),epsilon=1/METRES_PER_DEGREE;
  if(handle.includes('w'))next[0]=Math.max(-180,Math.min(point[0],required?.[0]??next[2]-epsilon));
  if(handle.includes('e'))next[2]=Math.min(180,Math.max(point[0],required?.[2]??next[0]+epsilon));
  if(handle.includes('s'))next[1]=Math.max(-LAT_LIMIT,Math.min(point[1],required?.[1]??next[3]-epsilon));
  if(handle.includes('n'))next[3]=Math.min(LAT_LIMIT,Math.max(point[1],required?.[3]??next[1]+epsilon));
  return next;
}
export function studyBoundsHandles([w,s,e,n]) {
  const x=(w+e)/2,y=(s+n)/2;
  return [{id:'nw',point:[w,n]},{id:'n',point:[x,n]},{id:'ne',point:[e,n]},{id:'e',point:[e,y]},
    {id:'se',point:[e,s]},{id:'s',point:[x,s]},{id:'sw',point:[w,s]},{id:'w',point:[w,y]}];
}
export function studyBoundsFeature(bounds) {
  if(!validStudyBounds(bounds))return empty();
  const [w,s,e,n]=bounds;
  return {type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]}}]};
}
// A geographic mask is tiled and draped by the same renderer as the map. A
// screen-space quadrilateral cannot follow the elevated edges of a 3D crop.
export function studyExteriorFeature(bounds) {
  if(!validStudyBounds(bounds))return empty();
  const [w,s,e,n]=bounds,limit=85.0511287798066;
  return {type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[
    [[-180,-limit],[180,-limit],[180,limit],[-180,limit],[-180,-limit]],
    [[w,s],[w,n],[e,n],[e,s],[w,s]],
  ]}}]};
}
export function studyBoundsSize(bounds,spacing=1) {
  if(!validStudyBounds(bounds))return null;
  const [w,s,e,n]=bounds,height=(n-s)*METRES_PER_DEGREE,width=(e-w)*METRES_PER_DEGREE*Math.cos((s+n)*Math.PI/360);
  const resolution=Number.isFinite(spacing)&&spacing>0?spacing:1,cells=Math.ceil(width/resolution)*Math.ceil(height/resolution);
  return {width,height,area:width*height,spacing:resolution,cells,rawBytes:cells*4};
}
export function outsideBoundsClip(bounds,project,width,height) {
  if(!validStudyBounds(bounds)||!Number.isFinite(width)||!Number.isFinite(height)||!(width>0&&height>0))return null;
  const [w,s,e,n]=bounds;
  let ring=[[w,n],[e,n],[e,s],[w,s]].map(p=>project(p));
  if(ring.some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)))return null;
  // At close zoom the terrain corners can be tens of thousands of pixels off
  // screen. Intersect the projected polygon with the viewport before handing
  // it to CSS so the backdrop filter's clip stays bounded to the visible map.
  // Polygon clipping also preserves the correct edge if the map is rotated.
  for(const [axis,edge,side]of [['x',0,1],['x',width,-1],['y',0,1],['y',height,-1]]) {
    const clipped=[],other=axis==='x'?'y':'x';
    if(!ring.length)break;
    let previous=ring.at(-1),wasInside=(previous[axis]-edge)*side>=0;
    for(const point of ring) {
      const inside=(point[axis]-edge)*side>=0;
      if(inside!==wasInside) {
        const t=(edge-previous[axis])/(point[axis]-previous[axis]);
        clipped.push({[axis]:edge,[other]:previous[other]+(point[other]-previous[other])*t});
      }
      if(inside)clipped.push(point);
      previous=point;wasInside=inside;
    }
    ring=clipped;
  }
  if(ring.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))return null;
  const area=Math.abs(ring.reduce((sum,p,i)=>{const q=ring[(i+1)%ring.length];return sum+p.x*q.y-q.x*p.y;},0))/2;
  if(area<=1e-6)return 'inset(0)'; // The viewport is wholly outside the study.
  if(width*height-area<=Math.max(1e-6,width*height*1e-12))return null; // Wholly inside: remove the filter entirely.
  const coords=[...ring,ring[0]].map(p=>`${p.x.toFixed(1)}px ${p.y.toFixed(1)}px`).join(',');
  return `polygon(evenodd,0px 0px,${width}px 0px,${width}px ${height}px,0px ${height}px,0px 0px,${coords})`;
}
