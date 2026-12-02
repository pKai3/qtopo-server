import {HEATMAP_TRACE_THRESHOLD} from './heatmap.mjs';
import {MAX_HEAT_STATES} from './heat-state-index.mjs';

export const HEAT_FOLLOWING = Object.freeze({quantumMetres:4,commitmentMetres:24,gapMetres:8,coreHalfWidthMetres:4,gapAlignmentDegrees:30,stateCount:49,maxExtraStates:MAX_HEAT_STATES});
const S=Math.SQRT1_2,TANGENTS=[[0,1],[1,0],[S,S],[-S,S]],ALIGNED=Math.cos(Math.PI/6);
const PROGRESS=6,GAPS=2,STATES=HEAT_FOLLOWING.stateCount;

// Progress is counted at fixed spatial boundaries, not rounded per edge. A
// collinear edge split into short connectors therefore crosses exactly the
// same boundaries. The 4 m quantisation is deliberately approximate; its phase
// is fixed to this DEM, independently of route vertices and search history.
export function createHeatmapFollowing(samples,{originX,originY,groundScale}) {
  const pixel=samples.pixelGrid,quantum=HEAT_FOLLOWING.quantumMetres/groundScale;
  if(!pixel||!(pixel.size>0)||!(quantum>0)||![originX,originY].every(Number.isFinite))throw new Error('Invalid heat-following grid');
  const bins=(p,axis)=>Math.floor(((p[0]-originX)*axis[0]+(p[1]-originY)*axis[1])/quantum+1e-9);
  function profile(a,b) {
    const vx=b[0]-a[0],vy=b[1]-a[1],length=Math.hypot(vx,vy);
    if(!length)return new Uint8Array([0]);
    let mask=0,heading=0,bestAlignment=-1;
    for(let i=0;i<4;i++) {
      const alignment=Math.abs((vx*TANGENTS[i][0]+vy*TANGENTS[i][1])/length);
      if(alignment>=ALIGNED-1e-12)mask|=1<<i;
      if(alignment>bestAlignment){bestAlignment=alignment;heading=i;}
    }
    const x=(a[0]-pixel.x)/pixel.size,y=(pixel.y-a[1])/pixel.size,dx=vx/pixel.size,dy=-vy/pixel.size;
    const sx=Math.sign(dx),sy=Math.sign(dy);
    let boundaryX=sx>0?Math.floor(x)+1:Math.ceil(x)-1,boundaryY=sy>0?Math.floor(y)+1:Math.ceil(y)-1;
    let tx=sx?(boundaryX-x)/dx:Infinity,ty=sy?(boundaryY-y)/dy:Infinity,t=0;
    const runs=[mask|(heading<<4)];
    while(t<1) {
      const end=Math.min(1,tx,ty);
      if(end>t+1e-14) {
        const mid=(t+end)/2,px=a[0]+vx*mid,py=a[1]+vy*mid;
        const hot=samples.travel(px,py)>=HEATMAP_TRACE_THRESHOLD,axis=hot?samples.direction(px,py):-1;
        const nearCore=axis>=0&&(samples.offset?.(px,py)??0)*groundScale<=HEAT_FOLLOWING.coreHalfWidthMetres;
        const code=hot?(nearCore?axis+1:5):0;
        const from=[a[0]+vx*t,a[1]+vy*t],to=[a[0]+vx*end,a[1]+vy*end];
        const counts=TANGENTS.map(axis=>Math.min(PROGRESS,Math.abs(bins(to,axis)-bins(from,axis))));
        const last=runs.length-5;
        if(last>=1&&runs[last]===code)for(let i=0;i<4;i++)runs[last+1+i]=Math.min(PROGRESS,runs[last+1+i]+counts[i]);
        else runs.push(code,...counts);
      }
      t=end;
      if(tx<=end+1e-14){boundaryX+=sx;tx=sx?(boundaryX-x)/dx:Infinity;}
      if(ty<=end+1e-14){boundaryY+=sy;ty=sy?(boundaryY-y)/dy:Infinity;}
    }
    return Uint8Array.from(runs);
  }
  // Packed result: state + stateCount * charged departures. The transition is
  // history-dependent, but this small state is sufficient for all future costs.
  function advance(state,profile,reverse=false) {
    let progress=0,gap=0,axis=0,departures=0;
    if(state){const n=state-1;gap=n%GAPS;progress=Math.floor(n/GAPS)%PROGRESS+1;axis=Math.floor(n/(GAPS*PROGRESS));}
    const mask=profile[0]&15,heading=profile[0]>>>4;
    for(let i=reverse?profile.length-5:1;reverse?i>=1:i<profile.length;i+=reverse?-5:5) {
      const code=profile[i];
      if(code) {
        gap=0;
        // Progress within a narrow centre corridor represents following over
        // distance, including harmless diagonal lattice zigzags. A broad
        // crossing cannot arm merely by spending a long time in the halo.
        if(code<5){axis=code-1;progress=Math.min(PROGRESS,progress+profile[i+1+axis]);}
      }else if(progress) {
        if(progress===PROGRESS&&!(mask&(1<<axis))) {departures++;progress=0;gap=0;}
        else {
          gap+=profile[i+1+(progress===PROGRESS?axis:heading)];
          if(gap>=GAPS){if(progress===PROGRESS)departures++;progress=0;gap=0;}
        }
      }
    }
    return (progress?1+(axis*PROGRESS+progress-1)*GAPS+gap:0)+STATES*departures;
  }
  return {profile,advance};
}
