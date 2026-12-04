import {heatmapSampler} from './heatmap.mjs';

const R=6378137,EARTH=6371008.8,WORLD=2*Math.PI*R,RADIANS=Math.PI/180;
const project=p=>[R*p[0]*RADIANS,R*Math.asinh(Math.tan(p[1]*RADIANS))];
const valid=p=>Array.isArray(p)&&p.length>=2&&p.slice(0,2).every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.05112878;
export const heatmapRoadExclusionBytes=pixels=>pixels+Math.ceil(pixels/8);

/** Mask road-adjacent heat before any width/ridge processing.
 * The caller keeps the original array for display and other workers. Allocation
 * is lazy: one byte/pixel private heat copy plus one bit/pixel exclusion mask,
 * only if a road corridor touches this heat footprint. Excluded cells remain
 * marked even when already cold, so processing cannot refill the road gap.
 */
export function excludeHeatmapRoads(heat,roads,{bufferMetres=30}={}) {
  if(!Number.isFinite(bufferMetres)||bufferMetres<0||bufferMetres>100)throw new Error('Strava road buffer must be between 0 and 100 metres');
  if(!roads||roads.type!=='FeatureCollection'||!Array.isArray(roads.features))throw new Error('Mapped road data has not loaded. Retry or turn off Strava road exclusion.');
  heatmapSampler(heat);
  if(!heat)return {heat,roadSegments:0,excludedPixels:0};
  const {z,minX,minY,columns,rows,tileSize}=heat,width=columns*tileSize,height=rows*tileSize;
  const pixel=WORLD/(2**z*tileSize),x0=minX*tileSize*pixel-WORLD/2,y0=WORLD/2-minY*tileSize*pixel;
  const minScale=EARTH/R/Math.cosh(Math.max(Math.abs(y0),Math.abs(y0-height*pixel))/R);
  // Include every cell intersecting the requested buffer, using a conservative
  // half-diagonal bound. This adds at most one native pixel diagonal of boundary slack.
  const halfDiagonal=pixel/Math.SQRT2,radius=bufferMetres/minScale+halfDiagonal;
  let data=null,excludedPixels=null,excludedCount=0,roadSegments=0,vertices=0;
  function mark(x,y) {
    if(!data){data=heat.data.slice();excludedPixels=new Uint8Array(Math.ceil(data.length/8));}
    const index=y*width+x,slot=index>>>3,bit=1<<(index&7);
    if(excludedPixels[slot]&bit)return;
    excludedPixels[slot]|=bit;data[index]=0;excludedCount++;
  }
  function segment(a,b) {
    roadSegments++;
    const vx=b[0]-a[0],vy=b[1]-a[1],squared=vx*vx+vy*vy;
    if(Math.max(a[0],b[0])+radius<x0||Math.min(a[0],b[0])-radius>x0+width*pixel)return;
    const first=Math.max(0,Math.ceil((y0-Math.max(a[1],b[1])-radius)/pixel-.5));
    const last=Math.min(height-1,Math.floor((y0-Math.min(a[1],b[1])+radius)/pixel-.5));
    for(let y=first;y<=last;y++) {
      const cy=y0-(y+.5)*pixel,scale=EARTH/R/Math.cosh(cy/R);
      const localRadius=bufferMetres/scale+halfDiagonal;
      // Restrict each row to the segment portion near that row. A long diagonal
      // road therefore visits its narrow corridor, never its full rectangle.
      const lower=vy?Math.max(0,Math.min((cy-localRadius-a[1])/vy,(cy+localRadius-a[1])/vy)):0;
      const upper=vy?Math.min(1,Math.max((cy-localRadius-a[1])/vy,(cy+localRadius-a[1])/vy)):1;
      if(lower>upper||(!vy&&Math.abs(cy-a[1])>localRadius))continue;
      const left=Math.max(0,Math.ceil((Math.min(a[0]+lower*vx,a[0]+upper*vx)-localRadius-x0)/pixel-.5));
      const right=Math.min(width-1,Math.floor((Math.max(a[0]+lower*vx,a[0]+upper*vx)+localRadius-x0)/pixel-.5));
      for(let x=left;x<=right;x++) {
        const cx=x0+(x+.5)*pixel,t=squared?Math.max(0,Math.min(1,((cx-a[0])*vx+(cy-a[1])*vy)/squared)):0;
        if(Math.hypot(cx-a[0]-t*vx,cy-a[1]-t*vy)<=localRadius+1e-9)mark(x,y);
      }
    }
  }
  for(const feature of roads.features) {
    if(feature?.properties?.kind!=='road')continue;
    const geometry=feature.geometry,lines=geometry?.type==='LineString'?[geometry.coordinates]:geometry?.type==='MultiLineString'?geometry.coordinates:null;
    if(!Array.isArray(lines))throw new Error('Mapped road geometry must be a line');
    for(const line of lines) {
      if(!Array.isArray(line)||line.length<2||line.some(p=>!valid(p)))throw new Error('Invalid mapped road coordinates');
      vertices+=line.length;if(vertices>500000)throw new Error('Mapped roads exceed the vertex limit');
      let previous=project(line[0]);
      for(let i=1;i<line.length;i++){const next=project(line[i]);segment(previous,next);previous=next;}
    }
  }
  return {heat:data?{...heat,data,excludedPixels}:heat,roadSegments,excludedPixels:excludedCount};
}
