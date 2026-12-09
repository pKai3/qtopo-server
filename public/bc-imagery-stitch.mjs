// Simplify the coverage boundary once, in the common native-pixel window.
// A separable majority removes short teeth without rounding survey corners.
// Polygon simplification then replaces pixel stairs with supported segments.
export function simplifyBcCoverage(alpha, edge, {radius=16,tolerance=1}={}) {
  if(edge<128)return alpha.slice();
  const size=edge*edge,source=Uint8Array.from(alpha,v=>v===0?1:0);
  const mask=filterCoverage(source,edge,radius,radius+1);
  const stride=edge+1,edges=new Uint8Array(stride*stride),steps=[1,stride,-1,-stride];
  for(let y=0;y<edge;y++)for(let x=0;x<edge;x++){
    const i=y*edge+x;if(!mask[i])continue;const v=y*stride+x;
    if(y===0||!mask[i-edge])edges[v]|=1;
    if(x===edge-1||!mask[i+1])edges[v+1]|=2;
    if(y===edge-1||!mask[i+edge])edges[v+stride+1]|=4;
    if(x===0||!mask[i-1])edges[v+stride]|=8;
  }
  const rings=[];
  for(let start=0;start<edges.length;start++)while(edges[start]){
    let at=start,dir=0;while(!(edges[at]&(1<<dir)))dir++;
    const points=[];
    do{
      points.push([at%stride,Math.floor(at/stride)]);edges[at]&=~(1<<dir);at+=steps[dir];
      if(at===start)break;
      const next=[(dir+1)%4,dir,(dir+3)%4,(dir+2)%4].find(d=>edges[at]&(1<<d));
      if(next===undefined)throw new Error('Open BC coverage contour');dir=next;
    }while(true);
    if(points.length>=4)rings.push(simplifyRing(points,tolerance));
  }
  // Even/odd scan conversion handles holes as well as outer rings. Both
  // the cut and outline will use these exact pixels; no separate line fit.
  const rows=Array.from({length:edge},()=>[]);
  for(const ring of rings)for(let i=0;i<ring.length;i++){
    const a=ring[i],b=ring[(i+1)%ring.length];if(a[1]===b[1])continue;
    const low=Math.min(a[1],b[1]),high=Math.max(a[1],b[1]);
    for(let y=Math.max(0,Math.ceil(low-.5));y<Math.min(edge,Math.ceil(high-.5));y++)
      rows[y].push(a[0]+(y+.5-a[1])*(b[0]-a[0])/(b[1]-a[1]));
  }
  const result=new Uint8Array(size);result.fill(255);
  for(let y=0;y<edge;y++){
    const xs=rows[y].sort((a,b)=>a-b);
    for(let j=0;j+1<xs.length;j+=2){
      const from=Math.max(0,Math.ceil(xs[j]-.5)),to=Math.min(edge,Math.ceil(xs[j+1]-.5));
      result.fill(0,y*edge+from,y*edge+to);
    }
  }
  // Favor the photo side: never restore detected padding. Closing fills
  // tiny photo fragments instead of outlining each one. The proposal and
  // closing can only remove photo within four native pixels of a gap.
  const band=filterCoverage(source,edge,4,1);
  const closed=filterCoverage(band,edge,4,9);
  for(let i=0;i<size;i++)result[i]=closed[i]||(!result[i]&&band[i])?0:255;
  return result;
}
function simplifyLine(points,tolerance){
  const keep=new Uint8Array(points.length),stack=[[0,points.length-1]],limit=tolerance*tolerance;keep[0]=keep[points.length-1]=1;
  while(stack.length){
    const [a,b]=stack.pop(),[x,y]=points[a],dx=points[b][0]-x,dy=points[b][1]-y,den=dx*dx+dy*dy;
    let far=-1,best=limit;
    for(let i=a+1;i<b;i++){
      const px=points[i][0]-x,py=points[i][1]-y,t=den?Math.max(0,Math.min(1,(px*dx+py*dy)/den)):0;
      const d=(px-t*dx)**2+(py-t*dy)**2;if(d>best){best=d;far=i;}
    }
    if(far>=0){keep[far]=1;stack.push([a,far],[far,b]);}
  }
  return points.filter((_,i)=>keep[i]);
}
function simplifyRing(points,tolerance){
  let opposite=1,distance=0;
  for(let i=1;i<points.length;i++){
    const d=(points[i][0]-points[0][0])**2+(points[i][1]-points[0][1])**2;
    if(d>distance){distance=d;opposite=i;}
  }
  const a=simplifyLine(points.slice(0,opposite+1),tolerance),b=simplifyLine([...points.slice(opposite),points[0]],tolerance);
  const result=[...a.slice(0,-1),...b.slice(0,-1)];
  if(result.length<3)return points;
  // Effective triangle area rejects a short out-and-back excursion while
  // keeping a corner supported by long legs on either side.
  while(result.length>4){
    let least=512,remove=-1;
    for(let i=0;i<result.length;i++){
      const a=result[(i+result.length-1)%result.length],b=result[i],c=result[(i+1)%result.length];
      const area=Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))/2;
      if(area<least){least=area;remove=i;}
    }
    if(remove<0)break;
    result.splice(remove,1);
  }
  return crossesItself(result)?points:result;
}

function crossesItself(ring){
  const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  for(let i=0;i<ring.length;i++)for(let j=i+2;j<ring.length;j++){
    if(i===0&&j===ring.length-1)continue;
    const a=ring[i],b=ring[(i+1)%ring.length],c=ring[j],d=ring[(j+1)%ring.length];
    if(cross(a,b,c)*cross(a,b,d)<0&&cross(c,d,a)*cross(c,d,b)<0)return true;
  }
  return false;
}

function filterCoverage(mask,edge,radius,minimum){
  for(const vertical of [false,true]){
    const next=new Uint8Array(mask.length);
    for(let line=0;line<edge;line++){
      const at=i=>vertical?Math.max(0,Math.min(edge-1,i))*edge+line:line*edge+Math.max(0,Math.min(edge-1,i));
      let count=0;for(let i=-radius;i<=radius;i++)count+=mask[at(i)];
      for(let i=0;i<edge;i++){
        next[at(i)]=count>=minimum?1:0;
        count+=mask[at(i+radius+1)]-mask[at(i-radius)];
      }
    }
    mask=next;
  }
  return mask;
}
