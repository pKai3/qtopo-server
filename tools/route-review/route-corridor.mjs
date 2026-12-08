import {distance,elevationSampler} from './core.mjs';
export const CORRIDOR_WIDTH=150;
// The draft is a display-only Mercator stroke; the server computes the exact
// metric buffer for the planned tiles. The stroke uses the route's midpoint scale.
export function corridorPreview(points,widthMetres){
  if(points.length<2)return null;
  const lat=points[Math.floor(points.length/2)][1]*Math.PI/180;
  return {type:'Feature',geometry:{type:'LineString',coordinates:points.map(p=>p.slice(0,2))},
    properties:{kind:'draft-offset',widthAtZoomZero:2*widthMetres*512/(2*Math.PI*6378137*Math.cos(lat))}};
}
const R=6378137,rad=Math.PI/180;
const xy=([x,y])=>[R*x*rad,R*Math.asinh(Math.tan(y*rad))];
const ll=(x,y)=>[x/R/rad,Math.atan(Math.sinh(y/R))/rad];
const mix=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
const TILE_BUCKET=512;
export function corridorBounds(points,widthMetres) {
  const b=[Infinity,Infinity,-Infinity,-Infinity];
  for(const [x,y]of points){b[0]=Math.min(b[0],x);b[1]=Math.min(b[1],y);b[2]=Math.max(b[2],x);b[3]=Math.max(b[3],y);}
  const dy=widthMetres/111195,dx=dy/Math.cos(Math.max(Math.abs(b[1]),Math.abs(b[3]))*rad);
  return [b[0]-dx,b[1]-dy,b[2]+dx,b[3]+dy];
}
export function mayReuseCanadaTerrain(coverage,spacing) {
  return Number.isFinite(spacing)&&spacing<=2.01&&coverage?.coverageZoom>=10&&coverage.sources?.some(
    source=>source.id==='cahrdem2'&&source.resolutionMetres===2&&source.percent>=99.9999);
}
export function createCorridorTerrain() {
  const buckets=new Map(),wide=[],spacing=new Set(),sources=new Set();
  const order=(a,b)=>a.spacing-b.spacing||a.key.localeCompare(b.key);
  const key=(x,y)=>Math.floor(x/TILE_BUCKET)+':'+Math.floor(y/TILE_BUCKET);
  return {
    get spacing(){return [...spacing].sort((a,b)=>a-b);},get sources(){return [...sources].sort();},
    async add(tile){
      const grid={crs:'EPSG:3857',...tile.grid};
      let buffer=tile.buffer;
      if(!buffer){
        const bytes=Uint8Array.from(atob(tile.data),c=>c.charCodeAt(0));
        buffer=tile.compression==='gzip'?await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer():bytes.buffer;
      }
      const [left,dx,,top,,dy]=grid.transform,right=left+grid.width*dx,bottom=top+grid.height*dy;
      const item={sample:elevationSampler(grid,buffer),spacing:tile.source.spacingMetres,key:[tile.source.id,left,top].join(':')};
      spacing.add(item.spacing);sources.add(tile.source.id);
      const xmin=Math.floor(left/TILE_BUCKET),xmax=Math.floor(right/TILE_BUCKET),
        ymin=Math.floor(bottom/TILE_BUCKET),ymax=Math.floor(top/TILE_BUCKET);
      if((xmax-xmin+1)*(ymax-ymin+1)>16){wide.push(item);wide.sort(order);return;}
      for(let y=ymin;y<=ymax;y++)for(let x=xmin;x<=xmax;x++){
        const k=x+':'+y,items=buckets.get(k)||[];items.push(item);items.sort(order);buckets.set(k,items);
      }
    },
    sample(point){
      const [x,y]=xy(point),near=buckets.get(key(x,y))||[];
      for(const tile of wide.length?[...near,...wide].sort(order):near){
        const z=tile.sample(point);if(z!==null)return z;
      }
      return null;
    },
  };
}
export async function corridorTerrain(response) {
  const terrain=createCorridorTerrain();
  for(const tile of response.tiles||[])await terrain.add(tile);
  return terrain;
}
export function checkCorridor(points,terrain,settings,overrides=[]) {
  const sample=terrain.sample,step=Math.min(2,...terrain.spacing),routeLimit=Math.tan((settings.maxRouteSlopeDegrees??90)*rad),
    groundLimit=Math.tan((settings.maxSlopeDegrees??90)*rad);
  const runs=[],metres={checked:0,flagged:0,missing:0,override:0};
  const byEdge=new Array(points.length-1);
  function record(kind,i,a,b,d){
    metres[kind]+=d;
    if(kind==='checked')return;
    const previous=runs.at(-1);
    if(previous?.kind===kind&&previous.lastEdge>=i-1&&previous.points.at(-1).every((v,j)=>v===a[j])){
      previous.points.push(b);previous.lastEdge=i;
    } else runs.push({kind,firstEdge:i,lastEdge:i,points:[a,b]});
  }
  for(let i=0;i+1<points.length;i++){
    const a=points[i],b=points[i+1],d=distance(a,b);
    if(d<=1e-7)continue;
    const pieces=Math.ceil(d/step),unit=d/pieces;
    const override=overrides.some(o=>i>=o.startPointIndex&&i<o.endPointIndex);
    let pa=a,za=override?null:sample(a);
    for(let j=1;j<=pieces;j++){
      const pb=j===pieces?b:mix(a,b,j/pieces),zb=override?null:sample(pb);
      let kind='checked';
      if(override)kind='override';
      else if(za===null||zb===null)kind='missing';
      else {
        const [x,y]=xy(mix(pa,pb,.5)),s=step/Math.cos(pb[1]*rad);
        const near=[sample(ll(x-s,y)),sample(ll(x+s,y)),sample(ll(x,y-s)),sample(ll(x,y+s))];
        const tooSteep=Math.abs(zb-za)/unit>routeLimit;
        if(tooSteep||(!near.includes(null)&&Math.hypot(near[1]-near[0],near[3]-near[2])/(2*step)>groundLimit))kind='flagged';
        else if(near.includes(null))kind='missing';
      }
      if(kind==='missing'||kind==='override'||kind==='flagged'&&byEdge[i]!=='missing')byEdge[i]=kind;
      record(kind,i,pa,pb,unit);pa=pb;za=zb;
    }
  }
  return {runs,metres,byEdge,spacing:terrain.spacing,sources:terrain.sources};
}
export function refinementWindows(points,check,anchors=[],padding=200){
  const fixed=new Set([0,points.length-1]);let next=0;
  for(let i=0;i<points.length&&next<anchors.length;i++)if(distance(points[i],anchors[next])<.001){fixed.add(i);next++;}
  if(next<anchors.length)throw new Error('The required stops could not be matched to the preview route.');
  const out=[];
  for(let i=0;i<check.byEdge.length;i++){
    if(check.byEdge[i]!=='flagged')continue;
    let start=i,end=i+1;
    while(end<points.length-1&&!fixed.has(end)&&check.byEdge[end]==='flagged')end++;
    i=end-1;
    for(const side of [-1,1]){
      let remaining=padding,p=side<0?start:end;
      while(remaining>0&&!fixed.has(p)&&p+side>=0&&p+side<points.length){
        const edge=check.byEdge[Math.min(p,p+side)];if(edge==='override'||edge==='missing')break;
        const d=distance(points[p],points[p+side]);if(d>remaining)break;
        remaining-=d;p+=side;
      }
      if(side<0)start=p;else end=p;
    }
    if(check.byEdge.slice(start,end).some(x=>x==='missing'||x==='override'))continue;
    const prev=out.at(-1);
    if(prev&&prev.end>start)prev.end=Math.max(prev.end,end);else out.push({start,end});
  }
  return out;
}
export function refinementGrid(points,terrain,widthMetres) {
  if(!terrain.spacing.length)throw new Error('No high-resolution data is available.');
  const projected=points.map(xy),scale=1/Math.cos(points[0][1]*rad),margin=widthMetres*scale,cell=Math.max(...terrain.spacing)*scale;
  let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
  for(const [x,y]of projected){x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
  x0-=margin;y1+=margin;
  const width=Math.ceil((x1+margin-x0)/cell),height=Math.ceil((y1-y0+margin)/cell);
  if(width*height>2e6)throw new Error('That flagged section is too large to refine in one pass.');
  const nodata=-32768,square=margin*margin,values=new Float32Array(width*height),buckets=new Map();
  for(let i=1;i<projected.length;i++){
    const [ax,ay]=projected[i-1],[bx,by]=projected[i];
    for(let y=Math.floor((Math.min(ay,by)-margin)/margin);y<=Math.floor((Math.max(ay,by)+margin)/margin);y++)
      for(let x=Math.floor((Math.min(ax,bx)-margin)/margin);x<=Math.floor((Math.max(ax,bx)+margin)/margin);x++){
        const k=x+':'+y,list=buckets.get(k)||[];list.push([ax,ay,bx-ax,by-ay]);buckets.set(k,list);
      }
  }
  for(let row=0;row<height;row++)for(let col=0;col<width;col++){
    const x=x0+(col+.5)*cell,y=y1-(row+.5)*cell,list=buckets.get(Math.floor(x/margin)+':'+Math.floor(y/margin));
    const inside=list?.some(([ax,ay,dx,dy])=>{const sx=x-ax,sy=y-ay,t=Math.max(0,Math.min(1,(sx*dx+sy*dy)/(dx*dx+dy*dy||1)));return (sx-dx*t)**2+(sy-dy*t)**2<=square;});
    values[row*width+col]=inside?(terrain.sample(ll(x,y))??nodata):nodata;
  }
  return {grid:{width,height,transform:[x0,cell,0,y1,0,-cell],nodata,crs:'EPSG:3857',encoding:'float32-le'},buffer:values.buffer};
}
