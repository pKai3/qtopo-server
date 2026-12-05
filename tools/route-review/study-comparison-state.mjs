import {pruneStraightLegs,reviewId,sectionEndpoints} from './core.mjs';
import {addRoute,insertRouteStop,migrateLegacyRouteSet,moveRoutePoint,removeRouteStop,reorderRouteStop,resolveRoute,routesUsingPoint,validateRouteSet} from './multi-route.mjs';

const copy=value=>structuredClone(value);
const equalPoint=(a,b)=>!!a&&!!b&&a[0]===b[0]&&a[1]===b[1];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const bareId=id=>typeof id==='string'?id.replace(/^section:/,''):null;
const legacyId=r=>r.sourceSectionId??r.id;
const routeForSection=(s,id)=>s.routes.find(r=>r.kind==='computed'&&legacyId(r)===id);
const routeForDrawing=(s,id)=>s.routes.find(r=>r.kind==='drawn'&&legacyId(r)===id);
const waypointMeta=w=>({
  ...(w.positionMode?{positionMode:w.positionMode}:{}),
  ...(w.gpxAnchor?{gpxAnchor:copy(w.gpxAnchor)}:{}),
  ...(w.autoSummit?{autoSummit:copy(w.autoSummit)}:{}),
});
const toWaypoint=w=>({id:w.id,name:w.name,point:[...w.point],...waypointMeta(w)});

function synchronizeSelected(set,section,caseConfig,recording,{confirmShared,validate,onInvalid,entry}){
  const compatible=routeForSection(set,section.id);
  if(!compatible)return set;
  const routeId=compatible.id,prior=resolveRoute(set,routeId);
  const actual=sectionEndpoints(caseConfig,section,recording);
  const stops=section.waypoints||[];
  const priorStops=new Map(prior.stops.map(w=>[w.id,w]));
  const stopIds=new Set(stops.map(w=>w.id));
  // Remove stale references and apply local membership/order before resolving
  // shared coordinates. Waypoint IDs, not adjacent row numbers, carry overrides.
  for(const w of prior.stops)if(!stopIds.has(w.id))set=removeRouteStop(set,routeId,w.id);
  for(const [index,w] of stops.entries()){
    if(!priorStops.has(w.id))set=insertRouteStop(set,routeId,{mode:'new',point:w.point},{index,id:w.id,name:w.name??''});
    else if(set.routes.find(r=>r.id===routeId).stops[index]?.id!==w.id)set=reorderRouteStop(set,routeId,w.id,index);
  }

  const proposals=new Map(),denied=new Set();
  function propose(ref,point){
    if(!ref||equalPoint(ref.point,point))return;
    let proposal=proposals.get(ref.pointId);
    if(!proposal){proposal={ref,point,conflict:false};proposals.set(ref.pointId,proposal);}
    else if(!equalPoint(proposal.point,point))proposal.conflict=true;
  }
  propose(prior.start,actual.start);propose(prior.end,actual.end);
  for(const w of stops)propose(priorStops.get(w.id),w.point);

  // Deliberately compare proposed coordinates against the pre-edit snapshot:
  // a second route-local reference to the same point is not a second edit.
  for(const [pointId,{ref,point,conflict}] of proposals){
    if(conflict){denied.add(pointId);continue;}
    const affectedRouteIds=routesUsingPoint(set,pointId);
    if(affectedRouteIds.length>1){
      const affectedRouteNames=affectedRouteIds.map(id=>set.routes.find(r=>r.id===id).name);
      if(confirmShared?.({routeId,refId:ref.id,point:[...point],oldPoint:[...ref.point],affectedRouteIds,affectedRouteNames})!==true){
        denied.add(pointId);continue;
      }
    }
    try{
      const result=moveRoutePoint(set,routeId,ref.id,point,{validate:route=>{
        const source=entry.segments.find(s=>s.id===legacyId(route));
        return validate?.(route,source);
      }});
      set=result.model;
    }catch(error){
      denied.add(pointId);
      onInvalid?.(error);
    }
  }
  const result=set.routes.find(r=>r.id===routeId),nowStops=new Map(stops.map(w=>[w.id,w]));
  for(const ref of result.stops){
    const local=nowStops.get(ref.id);
    if(!local)continue;
    ref.name=local.name??'';
    const point=set.points.find(p=>p.id===ref.pointId).point;
    // A sibling reference can have moved automatically. Its old snap/readout
    // must not overwrite the canonical free placement.
    if(!denied.has(ref.pointId)&&equalPoint(local.point,point)){
      delete ref.positionMode;delete ref.gpxAnchor;delete ref.autoSummit;
      Object.assign(ref,waypointMeta(local));
    }
  }
  const overrides=pruneStraightLegs(section).straightLegs||[];
  if(!same(result.straightLegs,overrides)){result.revision++;result.straightLegs=copy(overrides);}
  return set;
}

function appendComputed(set,section,caseConfig,recording,settings){
  const migrated=migrateLegacyRouteSet({segments:[section]},caseConfig,recording,settings);
  const route=migrated.routes[0];
  if(set.routes.some(r=>r.id===route.id))route.id=reviewId();
  return {...set,points:[...set.points,...migrated.points],routes:[...set.routes,route]};
}
function syncLegacyDrawings(set,entry,settings,removeMissingLegacy){
  for(const local of entry.routes||[]){
    const previous=routeForDrawing(set,local.id);
    if(!previous){
      const id=set.routes.some(r=>r.id===local.id)?reviewId():local.id;
      set=addRoute(set,{id,kind:'drawn',sourceSectionId:local.id,name:local.name,notes:local.notes,
        geometry:local.points,draft:local.draft,settings});
      continue;
    }
    const geometry=local.points.length?[local.points]:[];
    if(!same(previous.geometry,geometry)){
      previous.geometry=copy(geometry);previous.revision++;delete previous.result;delete previous.status;
    }
    previous.name=local.name;previous.notes=local.notes;previous.draft=local.draft;
  }
  if(removeMissingLegacy){
    const have=new Set((entry.routes||[]).map(r=>r.id));
    set.routes=set.routes.filter(r=>r.kind!=='drawn'||have.has(legacyId(r)));
  }
  return set;
}

export function writeComparisonToLegacy(entry,caseConfig,recording,ids){
  const set=entry.comparison;
  if(!set)return entry;
  const selected=ids?new Set(ids):null;
  for(const section of entry.segments||[]){
    const state=routeForSection(set,section.id);
    if(!state||selected&&!selected.has(state.id))continue;
    const route=resolveRoute(set,state.id);
    if(route.start&&route.end){
      const old=sectionEndpoints(caseConfig,section,recording);
      if(!equalPoint(old.start,route.start.point)||!equalPoint(old.end,route.end.point))
        section.endpoints={start:[...route.start.point],end:[...route.end.point]};
    }
    section.name=route.name;section.notes=route.notes;
    section.waypoints=route.stops.map(toWaypoint);
    if(route.straightLegs.length)section.straightLegs=copy(route.straightLegs);
    else delete section.straightLegs;
  }
  return entry;
}

export function synchronizeComparison(entry,caseConfig,recording,settings,{selectedId,confirmShared,validate,onInvalid,removeMissingLegacy=false}={}){
  if(!entry.comparison)entry.comparison=migrateLegacyRouteSet(entry,caseConfig,recording,settings);
  let set=validateRouteSet(entry.comparison);
  const id=bareId(selectedId),local=(entry.segments||[]).find(s=>s.id===id);
  const sections=new Set((entry.segments||[]).map(s=>s.id));
  if(removeMissingLegacy)set.routes=set.routes.filter(r=>r.kind!=='computed'||sections.has(legacyId(r)));
  for(const section of entry.segments||[]){
    const remembered=routeForSection(set,section.id);
    if(!remembered)set=appendComputed(set,section,caseConfig,recording,settings);
    else{remembered.name=section.name;remembered.notes=section.notes;}
  }
  if(local)set=synchronizeSelected(set,local,caseConfig,recording,{confirmShared,validate,onInvalid,entry});
  set=syncLegacyDrawings(set,entry,settings,removeMissingLegacy);
  entry.comparison=validateRouteSet(set);
  writeComparisonToLegacy(entry,caseConfig,recording);
  return entry.comparison;
}

export function materializeComputedSection(entry,caseConfig,recording,routeId,baseSection){
  const set=entry.comparison,route=resolveRoute(set,routeId);
  if(route.kind!=='computed'||!route.start||!route.end)throw new Error('Choose start and end points for this route');
  const key=legacyId(route),existing=entry.segments.find(s=>s.id===key);
  if(existing){writeComparisonToLegacy(entry,caseConfig,recording,[routeId]);return existing;}
  const endpoint=caseConfig.kind==='endpoints';
  if(!endpoint&&(!recording||!Number.isInteger(baseSection?.start)||!Number.isInteger(baseSection?.end)))
    throw new Error('Choose a recorded section to prepare a comparison route');
  const next={
    id:key,name:route.name,notes:route.notes,
    ...(!endpoint?{start:baseSection.start,end:baseSection.end}:{}),
    ...(baseSection?.ignoredSummits?{ignoredSummits:[...baseSection.ignoredSummits]}:{}),
    endpoints:{start:[...route.start.point],end:[...route.end.point]},
    waypoints:route.stops.map(toWaypoint),
    ...(route.straightLegs.length?{straightLegs:copy(route.straightLegs)}:{}),
  };
  entry.segments.push(next);
  return next;
}
