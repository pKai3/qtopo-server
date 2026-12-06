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
import { isEndpointCase, sectionEndpoints, recordingParts } from './core.mjs';
import {previewWaypointMove,waypointPositionChanged} from './waypoints.mjs';
import {displayedStudyBounds,routeEnvelope} from './study-bounds.mjs';


// An area edit carries the existing route selections to the coverage API.
// It never turns those selections into new route points or changes their IDs.
export function studyAreaDraft(c,sections,recording) {
  const endpoint=isEndpointCase(c),selected=sections.length?sections:!endpoint&&recording?.points.length>1?[{start:0,end:recording.points.length-1,waypoints:[]}]:[];
  if(!selected.length)throw new Error('Choose a route or recording section before editing its terrain area.');
  const requiredPoints=[],parts=[],segments=[];
  for(const section of selected) {
    const waypoints=(section.waypoints||[]).map(w=>w.point.slice(0,2));
    if(endpoint) {
      const ends=sectionEndpoints(c,section,null),endpoints={start:ends.start.slice(0,2),end:ends.end.slice(0,2)};
      const line=[endpoints.start,...waypoints,endpoints.end];parts.push(line);requiredPoints.push(...line);segments.push({endpoints,waypoints});
    }else {
      if(!recording?.points)throw new Error('Wait for the original recording to load.');
      const lines=recordingParts(recording.points,recording.gaps||[],section.start,section.end).map(part=>part.map(p=>p.slice(0,2)));
      parts.push(...lines);requiredPoints.push(...recording.points.slice(section.start,section.end+1).map(p=>p.slice(0,2)),...waypoints);
      if(section.endpoints)requiredPoints.push(...Object.values(section.endpoints));
      segments.push({start:section.start,end:section.end,waypoints,...(section.endpoints?{endpoints:structuredClone(section.endpoints)}:{})});
    }
  }
  return {caseId:c.id,title:c.title,points:parts.flat(),parts,requiredPoints,bounds:[...displayedStudyBounds(c)],
    demSource:c.demSource||(c.source?.id==='mapterhorn'?'mapterhorn':'auto'),
    sourceId:c.source?.id,nativeSpacingMetres:c.source?.nativeSpacingMetres||null,request:{caseId:c.id,segments,marginMetres:500}};
}


// Keep tentative stops out of the live review, account autosave and routing
// inputs. Only the proposed area and its request see them before preparation.
export function editableStudyArea(c,sections,recording,activeSectionId,apply) {
  const index=sections.findIndex(s=>s.id===activeSectionId),active=sections[index],edited=new Map();
  const base=studyAreaDraft(c,sections,recording);
  if(!active)return base;
  let endpoints=null;
  const savedSegments=base.request.segments;
  const recorded=!isEndpointCase(c);
  // Long GPX recordings can have hundreds of thousands of positions. Keep
  // their linework stable and use the equivalent fixed envelope for live bounds.
  const fixed=recorded?routeEnvelope(studyAreaDraft(c,sections.map(s=>s===active?{...s,waypoints:[],endpoints:undefined}:s),recording).requiredPoints):null;
  const originalEnds=sectionEndpoints(c,active,recording);
  const describe=()=>{
    const waypoints=active.waypoints.map(w=>edited.get(w.id)||w);
    const shownEnds=endpoints||originalEnds;
    const draft=recorded?{...base,requiredPoints:[fixed.slice(0,2),fixed.slice(2,4),...Object.values(shownEnds),...waypoints.map(w=>w.point)],
      request:{...base.request,segments:savedSegments.map((s,i)=>i===index?{...s,...(endpoints?{endpoints}:{}),waypoints:waypoints.map(w=>w.point.slice(0,2))}:s)}}
      :studyAreaDraft(c,sections.map(s=>s===active?{...s,waypoints,...(endpoints?{endpoints}:{})}:s),recording);
    return {...draft,waypoints,endpoints:shownEnds,savedSegments,moveWaypoint,moveEndpoint,applyWaypoints};
  };
  function moveWaypoint(id,point) {
    const original=active?.waypoints.find(w=>w.id===id);
    if(!original)return null;
    const next=previewWaypointMove(original,point,recording,active);
    if(!next)return null;
    if(waypointPositionChanged(original,next))edited.set(id,next);
    else edited.delete(id);
    return describe();
  }
  function moveEndpoint(which,point) {
    if(!['start','end'].includes(which)||!validPoint(point))return null;
    const shown=endpoints||originalEnds,other=shown[which==='start'?'end':'start'];
    if(Math.hypot(point[0]-other[0],point[1]-other[1])<1e-7)return null;
    const next={...shown,[which]:[...point]};
    endpoints=['start','end'].some(k=>next[k][0]!==originalEnds[k][0]||next[k][1]!==originalEnds[k][1])?next:null;
    return describe();
  }
  function applyWaypoints() {if(edited.size||endpoints)apply(activeSectionId,new Map(edited),endpoints);}
  return describe();
}
