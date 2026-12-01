import { distance, indexAtDistance, recordingDistances, routeStats } from './core.mjs';

// These are conservative recorded summit visits, not a catalogue of named peaks.
// Elevations come only from the DEM; GPX heights and interpolated recording gaps
// cannot create a stop. A required stop stays on an actual original GPX point.
export function findRecordedSummits(recording, sample, {includeRidgeCrossings=false,mappedPeaks=[]}={}) {
  const {points} = recording, distances = recordingDistances(points), candidates = [];
  const breaks = new Set((recording.gaps || []).map(g => g.afterIndex));
  const valid = z => Number.isFinite(z);
  function examine(start, end) {
    if(end <= start) return;
    const profile = routeStats(points.slice(start,end+1), sample, 5).profile;
    // Missing coverage splits the profile just like a recording gap.
    let first = 0;
    while(first < profile.length) {
      while(first < profile.length && !valid(profile[first].elevation)) first++;
      let last = first;
      while(last + 1 < profile.length && valid(profile[last+1].elevation)) last++;
      if(last-first >= 4) {
        const heights = profile.slice(first,last+1).map((p,i,run) => {
          const neighbourhood = run.slice(Math.max(0,i-2),i+3).map(v=>v.elevation).sort((a,b)=>a-b);
          return neighbourhood[Math.floor(neighbourhood.length/2)];
        });
        for(let i=0;i<heights.length;i++) {
          const height=heights[i];
          if((i>0 && height<=heights[i-1]) || (i+1<heights.length && height<heights[i+1])) continue;
          let plateauEnd=i;
          while(plateauEnd+1<heights.length&&heights[plateauEnd+1]===height)plateauEnd++;
          let left=height,right=height;
          for(let j=i-1;j>=0 && heights[j]<=height && i-j<=400;j--) left=Math.min(left,heights[j]);
          for(let j=i+1;j<heights.length && heights[j]<=height && j-i<=400;j++) right=Math.min(right,heights[j]);
          // At a gap/coverage boundary, only one side is known. The independent
          // terrain check below still has to confirm a peak around the visit.
          const drop=height-(i===0?right:plateauEnd===heights.length-1?left:Math.max(left,right));
          if(drop<25) continue;
          const along=distances[start]+profile[first+i].distance;
          let index=indexAtDistance(distances,along),elevation=-Infinity;
          const lo=Math.max(start,indexAtDistance(distances,along-15));
          const hi=Math.min(end,indexAtDistance(distances,along+15));
          for(let j=lo;j<=hi;j++) {
            const z=sample(points[j]);
            if(valid(z)&&z>elevation){index=j;elevation=z;}
          }
          const point=points[index].slice(0,2);
          let lower=0,confirmed=true;
          const rings=[];
          for(const radius of [30,60]) {
            const ring=[];rings.push(ring);
            for(let bearing=0;bearing<16;bearing++) {
            const angle=bearing*Math.PI/8;
            const location=[point[0]+radius*Math.cos(angle)/(111195.08*Math.cos(point[1]*Math.PI/180)),point[1]+radius*Math.sin(angle)/111195.08];
            const z=sample(location);
            ring.push(z);
            if(!valid(z)||z>elevation+4) confirmed=false;
            if(radius===60&&valid(z)&&z<=elevation-5) lower++;
            }
          }
          if(confirmed&&lower>=12)candidates.push({recordingIndex:index,point,elevation,prominenceMetres:drop});
          else if(includeRidgeCrossings&&drop>=75&&rings.every(r=>r.every(valid))) {
            // A substantial profile high can be a ridge crossing below a summit.
            // Require opposing downhill flanks at both scales, and label it as
            // a crossing rather than inventing a mountain-top visit.
            const crest=Array.from({length:8},(_,i)=>i).some(i=>
              rings[0][i]<=elevation-2&&rings[0][i+8]<=elevation-2&&rings[1][i]<=elevation-5&&rings[1][i+8]<=elevation-5);
            if(crest)candidates.push({recordingIndex:index,point,elevation,prominenceMetres:drop,kind:'ridge'});
          }
        }
      }
      first=last+1;
    }
  }
  let start=0;
  for(let i=0;i<points.length;i++) if(breaks.has(i)||i===points.length-1){examine(start,i);start=i+1;}
  // A visited, mapped summit can be rounded away by a coarse DEM. Require an
  // actual recording point within 40 m and consistent sampled terrain heights.
  for(const peak of mappedPeaks.slice(0,2000)) {
    if(!peak||typeof peak.name!=='string'||!peak.name||peak.name.length>140||!Array.isArray(peak.point)||peak.point.length!==2||!peak.point.every(Number.isFinite))continue;
    const elevation=sample(peak.point);
    if(!valid(elevation))continue;
    let index=-1,closest=40;
    for(let i=0;i<points.length;i++) {
      const d=distance(points[i],peak.point);
      if(d<closest){index=i;closest=d;}
    }
    if(index<0)continue;
    const recordedElevation=sample(points[index]);
    if(!valid(recordedElevation)||Math.abs(recordedElevation-elevation)>15)continue;
    candidates.push({recordingIndex:index,point:points[index].slice(0,2),elevation:recordedElevation,name:peak.name});
  }
  const kept=[];
  for(const candidate of candidates.sort((a,b)=>Number(!!b.name)-Number(!!a.name)||b.elevation-a.elevation)) {
    if(kept.some(p=>p.recordingIndex===candidate.recordingIndex || (Math.abs(distances[p.recordingIndex]-distances[candidate.recordingIndex])<300 && distance(p.point,candidate.point)<100))) continue;
    kept.push(candidate);
  }
  return kept.sort((a,b)=>a.recordingIndex-b.recordingIndex);
}

function nearestRecordingIndex(point,points,start,end) {
  let best=start,error=Infinity;
  for(let i=start;i<=end;i++) {
    const d=distance(point,points[i]);
    if(d<error){best=i;error=d;}
  }
  return best;
}

export function removeRequiredWaypoint(section,id,candidates,points,distances=recordingDistances(points)) {
  const waypoint=section.waypoints.find(w=>w.id===id);
  if(!waypoint)return section;
  const ignored=new Set(section.ignoredSummits||[]);
  if(waypoint.autoSummit)ignored.add(waypoint.autoSummit.recordingIndex);
  const index=nearestRecordingIndex(waypoint.point,points,section.start,section.end);
  for(const peak of candidates) if(peak.recordingIndex>section.start&&peak.recordingIndex<section.end&&distance(peak.point,waypoint.point)<40&&Math.abs(distances[peak.recordingIndex]-distances[index])<300)ignored.add(peak.recordingIndex);
  return {...section,waypoints:section.waypoints.filter(w=>w.id!==id),...(ignored.size||section.ignoredSummits?{ignoredSummits:[...ignored]}:{})};
}

export function applySummitWaypoints(section, candidates, points, distances=recordingDistances(points)) {
  // A user's moved or reordered auto stop is an explicit choice. Only untouched
  // automatic stops are pruned when the selected recording range changes.
  const waypoints=section.waypoints.filter(w=>!w.autoSummit || w.autoSummit.edited || w.positionMode==='free' || (w.autoSummit.recordingIndex>section.start && w.autoSummit.recordingIndex<section.end));
  const ignored=new Set(section.ignoredSummits||[]);
  const nearestIndex=point=>nearestRecordingIndex(point,points,section.start,section.end);
  for(const peak of candidates) {
    const index=peak.recordingIndex;
    if(index<=section.start||index>=section.end||ignored.has(index)||waypoints.length>=20) continue;
    if(distance(peak.point,points[section.start])<40||distance(peak.point,points[section.end])<40) continue;
    if(waypoints.some(w=>w.autoSummit?.recordingIndex===index || (distance(w.point,peak.point)<40 && Math.abs(distances[nearestIndex(w.point)]-distances[index])<300))) continue;
    const waypoint={id:`auto-summit-${index}`,name:`${peak.name||(peak.kind==='ridge'?'Ridge crossing':'Summit')} · ${Math.round(peak.elevation)} m`,point:[...peak.point],autoSummit:{recordingIndex:index,edited:false,...(peak.kind?{kind:peak.kind}:{})}};
    // Preserve all existing manual ordering; insert new peaks according to their
    // position along the recording, rather than appending after the last stop.
    const insert=waypoints.findIndex(w=>(w.autoSummit&&!w.autoSummit.edited?w.autoSummit.recordingIndex:nearestIndex(w.point))>index);
    waypoints.splice(insert<0?waypoints.length:insert,0,waypoint);
  }
  return {...section,waypoints};
}
