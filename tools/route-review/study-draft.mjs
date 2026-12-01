const validPoint=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.051129;
export function draftLabel(index,length) {return index===0?'A':index===length-1?'B':String(index);}
export function editDraft(points,{type,index,point}) {
  const next=points.map(p=>[...p]);
  if(type!=='remove'&&!validPoint(point))throw new Error('Choose a point within the map coordinate limits.');
  if(type==='append') {
    if(next.length>=22)throw new Error('A route can have up to 20 intermediate stops.');
    next.push([...point]);
  } else {
    if(!Number.isInteger(index)||index<0||index>=next.length)throw new Error('Route point not found.');
    if(type==='move')next[index]=[...point];
    else if(type==='remove')next.splice(index,1);
    else throw new Error('Unknown route edit.');
  }
  if(next.some((p,i)=>i&&Math.hypot(p[0]-next[i-1][0],p[1]-next[i-1][1])<1e-8))throw new Error('Choose different positions for adjoining stops.');
  return next;
}
export function draftRequest(points) {
  if(points.length<2)throw new Error('Click a start and an end on the map.');
  if(points.length>22||!points.every(validPoint))throw new Error('Invalid route points.');
  if(Math.hypot(points[0][0]-points.at(-1)[0],points[0][1]-points.at(-1)[1])<1e-8)throw new Error('Choose different start and end positions.');
  return {endpoints:{start:[...points[0]],end:[...points.at(-1)]},...(points.length>2?{waypoints:points.slice(1,-1).map(p=>[...p])}:{})};
}
