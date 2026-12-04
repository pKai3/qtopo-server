import {HEATMAP_TRACE_THRESHOLD} from './heatmap.mjs';
import {MAX_HEAT_STATES} from './heat-state-index.mjs';

export const HEAT_FOLLOWING=Object.freeze({quantumMetres:4,commitmentMetres:24,gapMetres:8,coreHalfWidthMetres:4,gapAlignmentDegrees:30,stateCount:49,profileStride:6,maxExtraStates:MAX_HEAT_STATES,gradualExit:false,refundExit:false});
export const HEAT_GRADUAL_FOLLOWING=Object.freeze({...HEAT_FOLLOWING,gapMetres:50,partialGapMetres:8,gapAlignmentDegrees:null,stateCount:null,committedState:64,gradualExit:true});
const S=Math.SQRT1_2,TANGENTS=[[0,1],[1,0],[S,S],[-S,S]],ALIGNED=Math.cos(Math.PI/6);
const PROGRESS=6,GAPS=2,STRIDE=6,PARTIAL_BASE=8,COMMITTED=64,EPSILON=1e-9;
export const heatFollowingDistance=state=>state>=COMMITTED?state-COMMITTED:state>=PARTIAL_BASE?state%PARTIAL_BASE:0;

// Commitment uses fixed 4 m spatial boundaries, independent of edge splitting.
// The sixth profile field preserves exact ground distance for the opt-in ramp.
// Legacy transitions ignore it and retain their original aligned-gap behavior.
export function createHeatmapFollowing(samples,{originX,originY,groundScale,gradualExit=false,refundExit=false}) {
  const pixel=samples.pixelGrid,quantum=HEAT_FOLLOWING.quantumMetres/groundScale;
  if(!pixel||!(pixel.size>0)||!(quantum>0)||![originX,originY].every(Number.isFinite))throw new Error('Invalid heat-following grid');
  const bins=(p,axis)=>Math.floor(((p[0]-originX)*axis[0]+(p[1]-originY)*axis[1])/quantum+1e-9);
  function profile(a,b) {
    const vx=b[0]-a[0],vy=b[1]-a[1],length=Math.hypot(vx,vy);
    if(!length)return new Float64Array([0]);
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
        const hot=samples.isTrace?.(px,py)??samples.travel(px,py)>=HEATMAP_TRACE_THRESHOLD,axis=hot?samples.direction(px,py):-1;
        const nearCore=axis>=0&&(samples.offset?.(px,py)??0)*groundScale<=HEAT_FOLLOWING.coreHalfWidthMetres;
        const code=hot?(nearCore?axis+1:5):0;
        const from=[a[0]+vx*t,a[1]+vy*t],to=[a[0]+vx*end,a[1]+vy*end];
        const counts=TANGENTS.map(axis=>Math.min(PROGRESS,Math.abs(bins(to,axis)-bins(from,axis))));
        const metres=(end-t)*length*groundScale,last=runs.length-STRIDE;
        if(last>=1&&runs[last]===code){for(let i=0;i<4;i++)runs[last+1+i]=Math.min(PROGRESS,runs[last+1+i]+counts[i]);runs[last+5]+=metres;}
        else runs.push(code,...counts,metres);
      }
      t=end;
      if(tx<=end+1e-14){boundaryX+=sx;tx=sx?(boundaryX-x)/dx:Infinity;}
      if(ty<=end+1e-14){boundaryY+=sy;ty=sy?(boundaryY-y)/dy:Infinity;}
    }
    return Float64Array.from(runs);
  }
  function legacyAdvance(state,profile,reverse=false,result={}) {
    let progress=0,gap=0,axis=0,departures=0;
    if(state){const n=state-1;gap=n%GAPS;progress=Math.floor(n/GAPS)%PROGRESS+1;axis=Math.floor(n/(GAPS*PROGRESS));}
    const mask=profile[0]&15,heading=profile[0]>>>4;
    for(let i=reverse?profile.length-STRIDE:1;reverse?i>=1:i<profile.length;i+=reverse?-STRIDE:STRIDE) {
      const code=profile[i];
      if(code) {
        gap=0;
        if(code<5){axis=code-1;progress=Math.min(PROGRESS,progress+profile[i+1+axis]);}
      }else if(progress) {
        if(progress===PROGRESS&&!(mask&(1<<axis))){departures++;progress=0;gap=0;}
        else {
          gap+=profile[i+1+(progress===PROGRESS?axis:heading)];
          if(gap>=GAPS){if(progress===PROGRESS)departures++;progress=0;gap=0;}
        }
      }
    }
    result.state=progress?1+(axis*PROGRESS+progress-1)*GAPS+gap:0;
    result.charge=departures;result.departures=departures;return result;
  }
  function gradualAdvance(state,profile,reverse=false,result={}) {
    let progress=0,gap=0,charge=0,departures=0;
    if(state>=COMMITTED){progress=PROGRESS;gap=state-COMMITTED;}
    else if(state){progress=Math.floor(state/PARTIAL_BASE);gap=state-progress*PARTIAL_BASE;}
    for(let i=reverse?profile.length-STRIDE:1;reverse?i>=1:i<profile.length;i+=reverse?-STRIDE:STRIDE) {
      const code=profile[i];
      if(code) {
        gap=0;
        if(code<5)progress=Math.min(PROGRESS,progress+profile[i+code]);
      }else if(progress) {
        const metres=profile[i+5];
        if(progress===PROGRESS) {
          if(!refundExit)charge+=Math.max(0,Math.min(metres,50-gap))/50;
          gap+=metres;
          if(gap>=50-EPSILON){if(refundExit)charge++;departures++;progress=0;gap=0;}
        }else {
          // Exact cold distance also resets partial commitment. Spatial-bin
          // counts alone let tiny zigzags retain partial progress indefinitely,
          // breaking both intended rearming and the search dominance relation.
          gap+=metres;
          if(gap>=8-EPSILON){progress=0;gap=0;}
        }
      }
    }
    result.state=progress===PROGRESS?COMMITTED+gap:progress?progress*PARTIAL_BASE+gap:0;
    result.charge=charge;result.departures=departures;return result;
  }
  // Retained charges favour a larger pending distance: less remains unpaid.
  // Refundable charges favour a smaller distance: the fee is deferred until
  // saturation, or settled proportionally at a leg endpoint. All edge charges
  // stay nonnegative. Exact partial resets are needed for zero to dominate.
  const historyDominates=gradualExit
    ?(a,b)=>a===0||a===b||(a>=COMMITTED&&b>=COMMITTED&&(refundExit?a<=b:a>=b))
    :(a,b)=>a===0||a===b;
  const terminalCharge=gradualExit&&refundExit?state=>state>=COMMITTED?(state-COMMITTED)/50:0:()=>0;
  return {profile,advance:gradualExit?gradualAdvance:legacyAdvance,historyDominates,terminalCharge,profileStride:STRIDE,
    metadata:gradualExit?Object.freeze({...HEAT_GRADUAL_FOLLOWING,refundExit:!!refundExit}):HEAT_FOLLOWING};
}
