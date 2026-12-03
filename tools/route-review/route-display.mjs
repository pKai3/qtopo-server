import {recordingDistances} from './core.mjs';
export const ROUTE_COLORS=Object.freeze({trail:'#216fbb',heatmap:'#df8a1d',bushbash:'#7550b3','anchor-escape':'#c76516'});
export const OVERRIDE_COLOR='#a34268';
export const PENDING_ROUTE_COLOR='#7550b3';
export const ENDPOINT_COLOR='#c26a31';
export const GPX_SECTION_COLOR='#c3356a';
export function routeProfileRanges(result) {
  const distances=recordingDistances(result.points);
  return (result.travelSegments||[{startPointIndex:0,endPointIndex:result.points.length-1,mode:'bushbash'}])
    .map(s=>({...s,startDistance:distances[s.startPointIndex],endDistance:distances[s.endPointIndex]}));
}
export function routeDisplayFeatures(result,properties={}) {
  if(result?.status!=='ok')return [];
  const segments=result.travelSegments||[{startPointIndex:0,endPointIndex:result.points.length-1,mode:'bushbash'}];
  return segments.filter(s=>s.mode!=='override'&&s.endPointIndex>s.startPointIndex).map(s=>({
    type:'Feature',properties:{...properties,travelMode:s.mode},
    geometry:{type:'LineString',coordinates:result.points.slice(s.startPointIndex,s.endPointIndex+1)},
  }));
}

// Completed legs retain their exact native-verified paths and travel modes.
// Search prefixes and pending joins are display-only, never completed routes.
export function routeAttemptFeatures(result,anchors,properties={},includeCompleted=true) {
  const completed=[],overrides=[],pending=[],provisional=[];
  const append=(leg,legIndex)=>{
    if(!includeCompleted)return;
    const props={...properties,...(legIndex===undefined?{}:{legIndex})};
    completed.push(...routeDisplayFeatures(leg,props));
    for(const override of leg.overrides||[])overrides.push({type:'Feature',properties:{...props,travelMode:'override'},
      geometry:{type:'LineString',coordinates:leg.points.slice(override.startPointIndex,override.endPointIndex+1)}});
  };
  if(result?.status==='ok')append(result);
  else if(result&&Array.isArray(anchors))for(let i=0;i<anchors.length-1;i++) {
    const leg=result.completedLegs?.[i];
    if(leg?.status==='ok')append(leg,i);
    else {
      const preview=result.status==='running'?result.provisionalLegs?.[i]:null;
      const points=preview?.points,props={...properties,legIndex:i};
      // The queue checks the worker's anchor and coordinates before publication.
      const live=Array.isArray(points)&&points.length>=2;
      if(live)provisional.push({type:'Feature',properties:{...props,provisional:true},geometry:{type:'LineString',coordinates:points}});
      const from=live?points.at(-1):anchors[i],to=anchors[i+1];
      if(!from.every((value,index)=>value===to[index]))pending.push({type:'Feature',properties:{...props,pending:true},geometry:{type:'LineString',coordinates:[from,to]}});
    }
  }
  return {completed,overrides,pending,provisional};
}
