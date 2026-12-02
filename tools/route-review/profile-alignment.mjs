import {distance,recordingDistances} from './core.mjs';
import {resolveGpxAnchor,waypointIsSnapped} from './waypoints.mjs';

const MATCH_METRES=0.01;
const DISTANCE_EPSILON=1e-6;
const coordinate=p=>Array.isArray(p)&&p.length>=2&&Number.isFinite(p[0])&&Number.isFinite(p[1]);

// Add exact anchor samples without changing the original profile or filling a
// missing-data interval. A break at an anchor remains after its finite sample,
// so hovering immediately beyond that anchor cannot interpolate across a gap.
export function profileWithAnchors(stats,anchors=[]) {
  if(!stats)return stats;
  const profile=stats.profile.map(p=>({...p,travelDistance:p.travelDistance??p.distance}));
  const ordered=anchors.filter(a=>Number.isFinite(a.distance)&&a.distance>=-DISTANCE_EPSILON&&a.distance<=stats.length+DISTANCE_EPSILON&&coordinate(a.coordinate)).sort((a,b)=>a.distance-b.distance);
  for(const a of ordered) {
    const d=Math.max(0,Math.min(stats.length,a.distance));
    let lo=0,hi=profile.length;
    while(lo<hi){const mid=(lo+hi)>>1;if(profile[mid].distance<d-DISTANCE_EPSILON)lo=mid+1;else hi=mid;}
    let end=lo;
    while(end<profile.length&&profile[end].distance<=d+DISTANCE_EPSILON)end++;
    const breaks=profile.slice(lo,end).filter(p=>!Number.isFinite(p.elevation)).map(p=>({...p,distance:d}));
    const point={distance:d,travelDistance:d,elevation:Number.isFinite(a.elevation)?a.elevation:null,coordinate:a.coordinate.slice(0,2),anchor:true,
      ...(a.number!==undefined?{anchorNumber:a.number}:{})};
    profile.splice(lo,end-lo,point,...breaks);
  }
  return {...stats,actualLength:stats.actualLength??stats.length,profile};
}

function warpDistance(value,anchors,key) {
  if(value<=anchors[0][key])return anchors[0].position;
  if(value>=anchors.at(-1)[key])return anchors.at(-1).position;
  let lo=0,hi=anchors.length-1;
  while(lo+1<hi){const mid=(lo+hi)>>1;if(anchors[mid][key]<=value)lo=mid;else hi=mid;}
  const a=anchors[lo],b=anchors[hi];
  return a.position+(value-a[key])/(b[key]-a[key])*(b.position-a.position);
}

function warpedStats(stats,anchors,key) {
  return {...stats,length:1,profile:stats.profile.map(p=>({...p,distance:warpDistance(p.distance,anchors,key),travelDistance:p.travelDistance??p.distance}))};
}

// Align actual original GPX vertices or explicitly snapped segment positions
// in the same visit order. Free stops are never projected onto a GPX line, and
// no stop can be aligned through a recording gap.
export function alignProfiles({recorded,calculated,recording,section,result,sample,distances,scaleByLength=false}) {
  const waypoints=section?.waypoints||[],sharedNumbers=[],unmatchedNumbers=[],guides=[],anchors=[];
  const fallback=()=>({recorded:rawRecorded,calculated:rawCalculated,rawRecorded,rawCalculated,guides,rawGuides:guides,sharedNumbers,unmatchedNumbers,anchors,aligned:false});
  let rawRecorded=recorded?profileWithAnchors(recorded):recorded,rawCalculated=calculated?profileWithAnchors(calculated):calculated;
  if(!calculated||!Array.isArray(result?.points)||!Array.isArray(result.waypointIndices)||result.waypointIndices.length!==waypoints.length+2
      ||result.waypointIndices.some((index,i,all)=>!Number.isInteger(index)||index<0||index>=result.points.length||(i>0&&index<=all[i-1]))
      ||result.waypointIndices[0]!==0||result.waypointIndices.at(-1)!==result.points.length-1) {
    unmatchedNumbers.push(...waypoints.map((_,i)=>i+1));return fallback();
  }
  const routeDistances=recordingDistances(result.points),calculatedAnchors=[];
  for(let i=0;i<result.waypointIndices.length;i++) {
    const point=result.points[result.waypointIndices[i]],number=i===0?'A':i===waypoints.length+1?'B':i;
    const d=i===0?0:i===waypoints.length+1?calculated.length:routeDistances[result.waypointIndices[i]];
    const elevation=sample(point);
    calculatedAnchors.push({number,distance:d,coordinate:point.slice(0,2),elevation:Number.isFinite(elevation)?elevation:null});
    if(typeof number==='number')guides.push({number,name:waypoints[i-1].name,distance:d,travelDistance:d,shared:false});
  }
  // A live profile already contains exact endpoints of every known leg. Do
  // not insert finite anchors into its unsolved spans: they must stay blank.
  if(!calculated.partial)rawCalculated=profileWithAnchors(calculated,calculatedAnchors);
  const start=section?.start,end=section?.end;
  if(!recorded||!recording?.points||!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>=recording.points.length
      ||recorded.length<=DISTANCE_EPSILON||calculated.length<=DISTANCE_EPSILON
      ||distance(calculatedAnchors[0].coordinate,recording.points[start])>MATCH_METRES
      ||distance(calculatedAnchors.at(-1).coordinate,recording.points[end])>MATCH_METRES) {
    unmatchedNumbers.push(...waypoints.map((_,i)=>i+1));return fallback();
  }
  distances=distances||recordingDistances(recording.points);
  const recordingDistance=i=>distances[i]-distances[start];
  const recordedAnchors=[{...calculatedAnchors[0],distance:0},{...calculatedAnchors.at(-1),distance:recorded.length}];
  anchors.push({number:'A',label:'A',recordedDistance:0,calculatedDistance:0,recordingIndex:start});
  let previousPosition=start,previousCalculatedDistance=0,previousRecordedDistance=0;
  for(let i=0;i<waypoints.length;i++) {
    const w=waypoints[i],anchor=calculatedAnchors[i+1],number=i+1;
    let index=-1,position=-1,rd=null,gpxAnchor=null;
    const eligible=j=>j>previousPosition&&j<end&&recordingDistance(j)>previousRecordedDistance+DISTANCE_EPSILON&&recordingDistance(j)<recorded.length-DISTANCE_EPSILON
      &&distance(recording.points[j],anchor.coordinate)<=MATCH_METRES;
    // An edited stop may retain its provenance index, so recheck its location.
    if(coordinate(w.point)&&distance(w.point,anchor.coordinate)<=MATCH_METRES
        &&anchor.distance>previousCalculatedDistance+DISTANCE_EPSILON&&anchor.distance<calculated.length-DISTANCE_EPSILON) {
      if(waypointIsSnapped(w)) {
        const snapped=resolveGpxAnchor(w,recording,section,distances);
        if(snapped&&distance(snapped.point,anchor.coordinate)<=MATCH_METRES&&snapped.recordingPosition>previousPosition
            &&snapped.distance>previousRecordedDistance+DISTANCE_EPSILON&&snapped.distance<recorded.length-DISTANCE_EPSILON) {
          position=snapped.recordingPosition;rd=snapped.distance;
          gpxAnchor={afterIndex:snapped.afterIndex,fraction:snapped.fraction};
          if(Number.isInteger(position))index=position;
        }
      } else {
        const fast=w.autoSummit?.recordingIndex;
        if(Number.isInteger(fast)&&eligible(fast))index=fast;
        else for(let j=Math.floor(previousPosition)+1;j<end;j++)if(eligible(j)){index=j;break;}
        if(index>=0){position=index;rd=recordingDistance(index);}
      }
    }
    if(position<0){unmatchedNumbers.push(number);continue;}
    previousPosition=position;previousRecordedDistance=rd;previousCalculatedDistance=anchor.distance;
    recordedAnchors.push({...anchor,distance:rd});
    anchors.push({number,label:String(number),recordedDistance:rd,calculatedDistance:anchor.distance,recordingPosition:position,
      ...(index>=0?{recordingIndex:index}:{}),...(gpxAnchor?{gpxAnchor}:{})});
    sharedNumbers.push(number);guides[i].shared=true;
  }
  anchors.push({number:'B',label:'B',recordedDistance:recorded.length,calculatedDistance:calculated.length,recordingIndex:end});
  anchors.forEach((anchor,i)=>{anchor.position=scaleByLength?anchor.calculatedDistance/calculated.length:i/(anchors.length-1);});
  rawRecorded=profileWithAnchors(recorded,recordedAnchors);
  return {recorded:warpedStats(rawRecorded,anchors,'recordedDistance'),calculated:warpedStats(rawCalculated,anchors,'calculatedDistance'),rawRecorded,rawCalculated,
    guides:guides.map(guide=>({...guide,distance:warpDistance(guide.distance,anchors,'calculatedDistance')})),rawGuides:guides,sharedNumbers,unmatchedNumbers,anchors,aligned:true};
}
