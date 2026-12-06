import {recordingDistances} from './core.mjs';
export const ROUTE_COLORS=Object.freeze({trail:'#4b2b69',heatmap:'#df8a1d',bushbash:'#7550b3','anchor-escape':'#c76516',blocked:'#d21e29'});
export const OVERRIDE_COLOR='#a34268';
export const PENDING_ROUTE_COLOR='#8426d4';
export const ENDPOINT_COLOR='#c26a31';
export const GPX_SECTION_COLOR='#c3356a';
export function routeAnchorLabel(index,waypointCount) {
  if(!Number.isInteger(index)||index<0||index>waypointCount+1)return null;
  return index===0?'Start A':index===waypointCount+1?'End B':`Waypoint ${index}`;
}
export function routeAnchorMessage(item,waypointCount) {
  const label=routeAnchorLabel(item?.anchorIndex,waypointCount);
  return typeof item?.message==='string'?(label?item.message.replace(/Required anchor \d+/,label):item.message):'';
}
export function blockedRouteRanges(result) {
  return result?.blockedSegments?.length?result.blockedSegments:
    (result?.travelSegments||[]).filter(segment=>segment.mode==='blocked');
}
export function blockedRouteWarning(result) {
  const ranges=result?.status==='ok'?blockedRouteRanges(result):(result?.completedLegs||[]).flatMap(blockedRouteRanges);
  if(!ranges.length)return '';
  const names={'ground-slope':'ground slope','route-slope':'route slope',water:'water exclusions'};
  const reasons=[...new Set(ranges.flatMap(range=>range.reasons||[]))].map(reason=>names[reason]).filter(Boolean);
  return `Red sections exceed your routing limits${reasons.length?': '+reasons.join(', '):''}. This fallback does not verify a safe crossing.`;
}
export function routeWarningMessages(result,waypointCount) {
  // Partial results use leg-local indices (0/1); completed results already
  // use the ordered route indices. Never expose those internal numbers.
  const warnings=result?.warnings?.length?result.warnings:
    (result?.completedLegs||[]).flatMap((leg,index)=>(leg?.warnings||[]).map(w=>({...w,anchorIndex:index+w.anchorIndex})));
  return [...new Set([...warnings.filter(w=>w.kind!=='blocked-sections').map(w=>routeAnchorMessage(w,waypointCount)),blockedRouteWarning(result)].filter(Boolean))];
}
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
