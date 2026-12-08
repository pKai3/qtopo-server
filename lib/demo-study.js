'use strict';
const {createHash}=require('node:crypto');
const {validateReview}=require('../tools/route-review/core.mjs');

const pick=(input,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(input??{},key)).map(key=>[key,input[key]]));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const proof=bytes=>({bytes:Buffer.byteLength(bytes),sha256:digest(bytes)});
const preparedFiles=['elevation.f32','hillshade.png','contours.mbtiles','water.geojson','glaciers.geojson'];

// Account snapshots can contain arbitrary labels and IDs originally chosen by
// the member (including waypoint names from GPX). Publish neither. Replace
// identifiers consistently, keeping shared waypoint and section relationships.
function sanitizeDemoSnapshot(snapshot,c,datasetId){
  const manifest={version:2,datasetId,cases:[c]};
  const validate=(entry,routing)=>validateReview({version:2,datasetId,routing,cases:{[c.id]:entry}},manifest);
  const validated=validate(snapshot.entry,snapshot.routing),entry=validated.cases[c.id];
  const ids=new Map(),mapId=id=>{
    if(!ids.has(id))ids.set(id,'item-'+(ids.size+1));
    return ids.get(id);
  };
  const legs=values=>values.map(({from,to})=>{
    const ref=key=>key.startsWith('waypoint:')?'waypoint:'+mapId(key.slice(9)):key;
    return {from:ref(from),to:ref(to)};
  });
  const ref=(value,name)=>value&&({...value,id:['start','end'].includes(value.id)?value.id:mapId(value.id),pointId:mapId(value.pointId),name});
  const waypoints=values=>values.map((w,i)=>({...w,id:mapId(w.id),name:'Stop '+(i+1)}));
  const clean={
    recordedNotes:'',
    segments:entry.segments.map((s,i)=>({...s,id:mapId(s.id),name:'Route '+(i+1),notes:'',waypoints:waypoints(s.waypoints),
      ...(s.straightLegs?{straightLegs:legs(s.straightLegs)}:{})})),
    routes:entry.routes.map((r,i)=>({...r,id:mapId(r.id),name:'Drawing '+(i+1),notes:''})),
  };
  if(entry.comparison)clean.comparison={
    version:1,points:entry.comparison.points.map(p=>({...p,id:mapId(p.id)})),
    routes:entry.comparison.routes.map((r,i)=>({...r,id:mapId(r.id),
      name:r.kind==='computed'?'Route '+(i+1):r.kind==='imported'?'Imported route '+(i+1):'Drawing '+(i+1),notes:'',
      ...(r.sourceSectionId?{sourceSectionId:mapId(r.sourceSectionId)}:{}),
      start:ref(r.start,'A'),end:ref(r.end,'B'),stops:r.stops.map((w,j)=>ref(w,'Stop '+(j+1))),straightLegs:legs(r.straightLegs)})),
  };
  const requested=snapshot.view?.selected;
  const selected=typeof requested==='string'&&requested.startsWith('section:')?ids.has(requested.slice(8))?'section:'+mapId(requested.slice(8)):undefined
    :requested==='recorded'?'recorded':ids.get(requested);
  const result=validate(clean,validated.routing);
  return {entry:result.cases[c.id],routing:result.routing,view:selected?{selected}:{}};
}
function makeDemoCase(c,id,title){
  const data=pick(c,['kind','bounds','requestedBounds','contourIntervalMetres','contourMinZoom','contourMaxZoom','contourLevels',
    'elevationRange','validFraction','water','waterCoverage','glaciers']);
  const result={...data,id,title,assetRevision:id,userStudy:true,publicDemo:true,files:{}};
  result.grid=pick(c.grid,['width','height','encoding','transform','crs','nodata']);
  // These fields describe the server-selected terrain provider, not the account
  // or its recording. Do not copy input proofs, local source paths or old IDs.
  result.source=pick(c.source,['id','title','nativeSpacingMetres','metadataUrl','copyright','licence','licenceUrl','resolutionNote','resolutionKind',
    'tileZoom','product','nativeCRS','verticalDatum','verticalUnits','sourceVersion','processing']);
  if(!/^https:\/\//i.test(result.source.metadataUrl??''))delete result.source.metadataUrl;
  if(['mapterhorn','nsw-5m','nsw-lidar'].includes(c.demSource))result.demSource=c.demSource;
  if(c.kind==='endpoints'){
    result.endpoints=pick(c.endpoints,['start','end']);
    if(c.initialWaypoints)result.initialWaypoints=c.initialWaypoints;
  }else{
    Object.assign(result,pick(c,['fullPointCount','fullBounds','terrainScope']));
    result.suggestedSegments=c.suggestedSegments.map(({start,end},i)=>({id:'suggestion-'+(i+1),name:'Route '+(i+1),start,end}));
    // Mapped summit coordinates come from public terrain evidence; source
    // route evidence/metadata can identify the member so it isn't carried over.
    if(c.mappedPeaks)result.mappedPeaks=c.mappedPeaks.map((peak,i)=>({...pick(peak,['point','elevation']),name:'Summit '+(i+1)}));
    result.recorded=pick(c.recorded,['startIndex','endIndex','originalDistanceMetres','pointCount']);
  }
  for(const name of preparedFiles)if(c.files?.[name])result.files[name]=pick(c.files[name],['bytes','sha256']);
  return result;
}
function demoRecording(full,title,count){
  const points=full.points,gaps=full.gaps;
  const validPoint=p=>Array.isArray(p)&&[2,3].includes(p.length)&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.051129;
  if(!Array.isArray(points)||points.length!==count||!points.every(validPoint)||!Array.isArray(gaps))throw new Error('Invalid prepared recording');
  let start=0;
  const parts=[],safeGaps=gaps.map(({afterIndex})=>{
    if(!Number.isInteger(afterIndex)||afterIndex<start||afterIndex>=points.length-1)throw new Error('Invalid prepared recording gap');
    parts.push(points.slice(start,afterIndex+1));start=afterIndex+1;
    return {afterIndex,reason:'GPX segment boundary'};
  });
  parts.push(points.slice(start));
  return {'full-route.json':JSON.stringify({points,gaps:safeGaps}),
    'recorded.geojson':JSON.stringify({type:'Feature',properties:{name:title},geometry:{type:'MultiLineString',coordinates:parts.filter(p=>p.length>=2)}})};
}
module.exports={sanitizeDemoSnapshot,makeDemoCase,demoRecording,proof};
