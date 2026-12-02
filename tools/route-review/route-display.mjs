import {recordingDistances} from './core.mjs';
export const ROUTE_COLORS=Object.freeze({trail:'#216fbb',heatmap:'#df8a1d',bushbash:'#7550b3'});
export const OVERRIDE_COLOR='#a34268';
export const PENDING_ROUTE_COLOR='#68757b';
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
// Pending joins are only a visual plan between required stops, never a route.
export function routeAttemptFeatures(result,anchors,properties={}) {
  const completed=[],overrides=[],pending=[];
  const append=(leg,legIndex)=>{
    const props={...properties,...(legIndex===undefined?{}:{legIndex})};
    completed.push(...routeDisplayFeatures(leg,props));
    for(const override of leg.overrides||[])overrides.push({type:'Feature',properties:{...props,travelMode:'override'},
      geometry:{type:'LineString',coordinates:leg.points.slice(override.startPointIndex,override.endPointIndex+1)}});
  };
  if(result?.status==='ok')append(result);
  else if(result&&Array.isArray(anchors))for(let i=0;i<anchors.length-1;i++) {
    const leg=result.completedLegs?.[i];
    if(leg?.status==='ok')append(leg,i);
    else pending.push({type:'Feature',properties:{...properties,legIndex:i,pending:true},geometry:{type:'LineString',coordinates:[anchors[i],anchors[i+1]]}});
  }
  return {completed,overrides,pending};
}
