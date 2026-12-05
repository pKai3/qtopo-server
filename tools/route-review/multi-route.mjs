import {distance, reviewId, sectionEndpoints} from './core.mjs';
import {routingSettings} from './routing-config.mjs';

const MAX_ROUTES=100, MAX_STOPS=20, MAX_GEOMETRY_POINTS=50000;
const KINDS=new Set(['computed','drawn','imported']);
const clone=value=>structuredClone(value);
const idOk=id=>typeof id==='string'&&id.length>0&&id.length<=100;
const text=(value,max)=>typeof value==='string'&&value.length<=max;
const pointOk=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.051129;
const samePoint=(a,b)=>a[0]===b[0]&&a[1]===b[1];
const pointOf=p=>{if(!pointOk(p))throw new Error('Invalid route coordinate');return [...p];};
const refValues=r=>[r.start,...r.stops,r.end].filter(Boolean);
const routeFor=(s,id)=>{const r=s.routes.find(r=>r.id===id);if(!r)throw new Error('Unknown route');return r;};
const pointFor=(s,id)=>{const p=s.points.find(p=>p.id===id);if(!p)throw new Error('Unknown shared route point');return p;};
function refFor(r,id){
  if(id==='start'||id==='end'){if(!r[id])throw new Error('Route endpoint not set');return r[id];}
  const ref=r.stops.find(p=>p.id===id);if(!ref)throw new Error('Unknown route waypoint');return ref;
}
function endpointCheck(s,r){
  if(r.start&&r.end&&distance(pointFor(s,r.start.pointId).point,pointFor(s,r.end.pointId).point)<.01)
    throw new Error('Route start and end must be distinct');
}
function removeUnused(s){
  const used=new Set(s.routes.flatMap(r=>refValues(r).map(p=>p.pointId)));
  s.points=s.points.filter(p=>used.has(p.id));
}
function pruneOverrides(r){
  const anchors=['start',...r.stops.map(w=>'waypoint:'+w.id),'end'];
  const valid=new Set(anchors.slice(1).map((to,i)=>JSON.stringify([anchors[i],to])));
  r.straightLegs=r.straightLegs.filter(leg=>valid.has(JSON.stringify([leg.from,leg.to])));
}
function invalidate(route) {
  route.revision++;
  delete route.result;
  delete route.status;
}
function markMoved(ref) {
  if(ref.positionMode==='gpx'){ref.positionMode='free';delete ref.gpxAnchor;}
  if(ref.autoSummit) ref.autoSummit={...ref.autoSummit,edited:true};
}
function routePoint(s,placement){
  const {mode,point,routeId,refId,pointId}=Array.isArray(placement)?{mode:'new',point:placement}:placement||{};
  if(mode==='new'){
    const id=reviewId();s.points.push({id,point:pointOf(point)});return id;
  }
  if(mode!=='link'&&mode!=='copy')throw new Error('Choose Link, Copy, or New');
  const source=pointFor(s,pointId??refFor(routeFor(s,routeId),refId).pointId);
  if(mode==='link')return source.id;
  const id=reviewId();s.points.push({id,point:[...source.point]});return id;
}
function makeReference(s,placement,id,name){
  name??=(['link','copy'].includes(placement?.mode)&&placement?.routeId&&placement?.refId?
    refFor(routeFor(s,placement.routeId),placement.refId).name:'');
  if(!idOk(id)||!text(name,160))throw new Error('Invalid route waypoint label');
  return {id,pointId:routePoint(s,placement),name};
}
function validateReference({id,pointId,name='',positionMode,gpxAnchor,autoSummit},ids,points){
  if(!idOk(id)||ids.has(id)||!points.has(pointId)||!text(name,160))throw new Error('Invalid or duplicate waypoint reference');
  ids.add(id);
  if(positionMode!==undefined&&!['free','gpx'].includes(positionMode))throw new Error('Invalid waypoint placement mode');
  if(positionMode==='gpx'&&(!gpxAnchor||!Number.isInteger(gpxAnchor.afterIndex)||gpxAnchor.afterIndex<0||
    !Number.isFinite(gpxAnchor.fraction)||gpxAnchor.fraction<0||gpxAnchor.fraction>1))throw new Error('Invalid GPX waypoint anchor');
  if(gpxAnchor!==undefined&&positionMode!=='gpx')throw new Error('GPX anchor requires snapped waypoint mode');
  if(autoSummit!==undefined&&(!autoSummit||!Number.isInteger(autoSummit.recordingIndex)||autoSummit.recordingIndex<0||
    typeof autoSummit.edited!=='boolean'||(autoSummit.kind!==undefined&&!['summit','ridge'].includes(autoSummit.kind))))
    throw new Error('Invalid automatic route stop');
  return {id,pointId,name,...(positionMode?{positionMode}:{}),...(gpxAnchor?{gpxAnchor:{afterIndex:gpxAnchor.afterIndex,fraction:gpxAnchor.fraction}}:{}),
    ...(autoSummit?{autoSummit:{recordingIndex:autoSummit.recordingIndex,edited:autoSummit.edited,...(autoSummit.kind?{kind:autoSummit.kind}:{})}}:{})};
}
function geometryOf(geometry){
  if(geometry==null)return null;
  if(!Array.isArray(geometry))throw new Error('Invalid route geometry');
  // Accept legacy single-part geometry and keep GPX segment gaps explicit.
  const segments=typeof geometry[0]?.[0]==='number'?[geometry]:geometry;
  let points=0;
  if(segments.length>MAX_GEOMETRY_POINTS)throw new Error('Route geometry has too many segments');
  return segments.map(segment=>{
    if(!Array.isArray(segment)||!segment.length||(points+=segment.length)>MAX_GEOMETRY_POINTS)throw new Error('Invalid route geometry segment');
    return segment.map(p=>{
      if(!Array.isArray(p)||![2,3].includes(p.length)||!pointOk(p.slice(0,2))||(p.length===3&&!Number.isFinite(p[2])))
        throw new Error('Invalid route geometry coordinate');
      return [...p];
    });
  });
}
function routeData(input){
  const {id,name,kind,settings,notes='',visible=true,revision=0,geometry=null,sourceSectionId,straightLegs=[],draft=false}=input;
  if(!idOk(id)||!text(name,160)||!KINDS.has(kind)||!text(notes,10000)||typeof visible!=='boolean'||
    !Number.isSafeInteger(revision)||revision<0||revision===Number.MAX_SAFE_INTEGER||typeof draft!=='boolean'||
    (sourceSectionId!==undefined&&!idOk(sourceSectionId))||!Array.isArray(straightLegs)||straightLegs.length>MAX_STOPS+1||
    straightLegs.some(leg=>!text(leg?.from,110)||!text(leg?.to,110)))throw new Error('Invalid route alternative');
  if(kind==='computed'&&geometry!==null)throw new Error('Computed route geometry belongs to the result');
  const segments=geometryOf(geometry);
  if(kind==='imported'&&!segments?.some(segment=>segment.length>=2))throw new Error('An imported route needs at least one track segment');
  if(kind==='drawn'&&!draft&&!segments?.some(segment=>segment.length>=2))throw new Error('A drawn route needs at least two points');
  return {id,name,kind,settings:routingSettings(settings),notes,visible,revision,geometry:segments,draft,
    straightLegs:straightLegs.map(({from,to})=>({from,to})),...(sourceSectionId!==undefined?{sourceSectionId}:{})};
}

export function emptyRouteSet(){return {version:1,points:[],routes:[]};}
export function validateRouteSet(value){
  if(value?.version!==1||!Array.isArray(value.points)||value.points.length>MAX_ROUTES*(MAX_STOPS+2)||
    !Array.isArray(value.routes)||value.routes.length>MAX_ROUTES)throw new Error('Invalid route alternatives');
  const out=emptyRouteSet(),points=new Set(),routes=new Set();
  for(const p of value.points){
    if(!idOk(p?.id)||points.has(p.id))throw new Error('Invalid or duplicate route point');
    points.add(p.id);out.points.push({id:p.id,point:pointOf(p.point)});
  }
  for(const r of value.routes){
    if(!r||routes.has(r.id)||!Array.isArray(r.stops)||r.stops.length>MAX_STOPS)throw new Error('Invalid or duplicate route');
    const route=routeData(r);routes.add(route.id);
    const refs=new Set();
    route.start=r.start==null?null:validateReference(r.start,refs,points);
    route.end=r.end==null?null:validateReference(r.end,refs,points);
    route.stops=r.stops.map(stop=>{
      if(!stop||['start','end'].includes(stop.id))throw new Error('Invalid route waypoint ID');
      return validateReference(stop,refs,points);
    });
    if((route.start&&route.start.id!=='start')||(route.end&&route.end.id!=='end'))throw new Error('Invalid route endpoint reference');
    endpointCheck(out,route);pruneOverrides(route);out.routes.push(route);
  }
  removeUnused(out);return out;
}
export function addRoute(set,input={}){
  if(set.routes.length>=MAX_ROUTES)throw new Error('This study has reached its route limit');
  const out=clone(set);
  const r=routeData({...input,id:input.id??reviewId(),name:input.name??'Untitled route',kind:input.kind??'computed'});
  if(out.routes.some(x=>x.id===r.id))throw new Error('Duplicate route ID');
  if(input.stops!=null&&(!Array.isArray(input.stops)||input.stops.length>MAX_STOPS))throw new Error('A route can have up to 20 required waypoints');
  r.start=input.start!=null?makeReference(out,input.start,'start','A'):null;
  r.end=input.end!=null?makeReference(out,input.end,'end','B'):null;
  r.stops=(input.stops||[]).map(spec=>makeReference(out,spec,spec.id??reviewId(),spec.name));
  if(r.stops.some(w=>['start','end'].includes(w.id))||new Set(r.stops.map(w=>w.id)).size!==r.stops.length)
    throw new Error('Invalid or duplicate route waypoint ID');
  endpointCheck(out,r);pruneOverrides(r);out.routes.push(r);return out;
}
export function resolveRoute(set,routeId){
  const r=routeFor(set,routeId),resolve=ref=>ref?{...clone(ref),point:[...pointFor(set,ref.pointId).point]}:null;
  return {...clone(r),start:resolve(r.start),end:resolve(r.end),stops:r.stops.map(resolve)};
}
export function routesUsingPoint(set,pointId){return set.routes.filter(r=>refValues(r).some(ref=>ref.pointId===pointId)).map(r=>r.id);}
export function setRoutePoint(set,routeId,refId,spec){
  const out=clone(set),r=routeFor(out,routeId);
  if((refId==='start'||refId==='end')&&!r[refId])r[refId]=makeReference(out,spec,refId,refId==='start'?'A':'B');
  else{
    const ref=refFor(r,refId),id=routePoint(out,spec);
    if(id===ref.pointId)return out;
    const moved=!samePoint(pointFor(out,id).point,pointFor(out,ref.pointId).point);
    ref.pointId=id;
    if(moved)markMoved(ref);
    if(!moved){removeUnused(out);return out;}
  }
  endpointCheck(out,r);invalidate(r);removeUnused(out);return out;
}
function smartIndex(out,route,point){
  if(!route.start||!route.end)return route.stops.length;
  const anchors=[route.start,...route.stops,route.end].map(ref=>pointFor(out,ref.pointId).point);
  let idx=0,best=Infinity;
  for(let i=0;i<anchors.length-1;i++){
    const cost=distance(anchors[i],point)+distance(point,anchors[i+1])-distance(anchors[i],anchors[i+1]);
    if(cost<best-1e-6){idx=i;best=cost;}
  }
  return idx;
}
export function insertRouteStop(set,routeId,spec,{index,name,id=reviewId()}={}){
  const out=clone(set),r=routeFor(out,routeId);
  if(r.stops.length>=MAX_STOPS)throw new Error('A route can have up to 20 required waypoints');
  if(['start','end'].includes(id)||r.stops.some(s=>s.id===id))throw new Error('Duplicate route waypoint ID');
  const ref=makeReference(out,spec,id,name);
  const i=index??smartIndex(out,r,pointFor(out,ref.pointId).point);
  if(!Number.isInteger(i)||i<0||i>r.stops.length)throw new Error('Invalid waypoint position');
  r.stops.splice(i,0,ref);pruneOverrides(r);invalidate(r);return out;
}
export function breakRoutePointLink(set,routeId,refId){
  const ref=refFor(routeFor(set,routeId),refId);
  if(set.routes.reduce((count,r)=>count+refValues(r).filter(p=>p.pointId===ref.pointId).length,0)<=1)return clone(set);
  return setRoutePoint(set,routeId,refId,{mode:'copy',pointId:ref.pointId});
}
export function removeRouteStop(set,routeId,refId){
  const out=clone(set),r=routeFor(out,routeId),index=r.stops.findIndex(s=>s.id===refId);
  if(index<0)throw new Error('Unknown route waypoint');
  r.stops.splice(index,1);pruneOverrides(r);invalidate(r);removeUnused(out);return out;
}
export function reorderRouteStop(set,routeId,refId,index){
  const out=clone(set),r=routeFor(out,routeId),old=r.stops.findIndex(s=>s.id===refId);
  if(old<0||!Number.isInteger(index)||index<0||index>=r.stops.length)throw new Error('Invalid waypoint reorder');
  if(old===index)return out;
  r.stops.splice(index,0,...r.stops.splice(old,1));pruneOverrides(r);invalidate(r);return out;
}
export function moveRoutePoint(set,routeId,refId,point,{validate}={}){
  const out=clone(set),ref=refFor(routeFor(out,routeId),refId),shared=pointFor(out,ref.pointId),next=pointOf(point);
  if(samePoint(shared.point,next))return {model:out,affectedRouteIds:[]};
  shared.point=next;
  const affectedRouteIds=routesUsingPoint(out,shared.id);
  for(const id of affectedRouteIds){
    const r=routeFor(out,id);
    endpointCheck(out,r);
    for(const affected of refValues(r).filter(p=>p.pointId===shared.id))markMoved(affected);
    if(validate?.(resolveRoute(out,id))===false)throw new Error('Invalid linked route edit');
    invalidate(r);
  }
  return {model:out,affectedRouteIds};
}
export function migrateLegacyRouteSet(entry,caseConfig,recording,settings){
  let set=emptyRouteSet();
  for(const s of entry?.segments||[]){
    const {start,end}=sectionEndpoints(caseConfig,s,recording);
    set=addRoute(set,{id:s.id,name:s.name,kind:'computed',sourceSectionId:s.id,notes:s.notes,settings,
      start,end,stops:(s.waypoints||[]).map(w=>({mode:'new',point:w.point,id:w.id,name:w.name})),straightLegs:s.straightLegs});
    const r=set.routes.at(-1);
    for(let i=0;i<r.stops.length;i++){
      const {positionMode,gpxAnchor,autoSummit}=s.waypoints[i];
      if(positionMode)r.stops[i].positionMode=positionMode;
      if(gpxAnchor)r.stops[i].gpxAnchor=clone(gpxAnchor);
      if(autoSummit)r.stops[i].autoSummit=clone(autoSummit);
    }
  }
  for(const r of entry?.routes||[]){
    const id=set.routes.some(route=>route.id===r.id)?reviewId():r.id;
    set=addRoute(set,{id,name:r.name,notes:r.notes,kind:'drawn',geometry:r.points,draft:r.draft,settings});
  }
  return validateRouteSet(set);
}
