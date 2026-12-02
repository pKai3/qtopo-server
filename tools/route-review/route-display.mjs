import {recordingDistances} from './core.mjs';
export const ROUTE_COLORS=Object.freeze({trail:'#216fbb',heatmap:'#df8a1d',bushbash:'#7550b3'});
export const OVERRIDE_COLOR='#a34268';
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
