import {validateReview,fixedComparisonGpx} from './core.mjs';
import {displayedStudyBounds,includeRouteInBounds,validStudyBounds} from './study-bounds.mjs';
import {MAX_GPX_IMPORT_BYTES,GPX_IMPORT_SIZE_ERROR} from './study-gpx.mjs';

export const PORTABLE_STUDY_TYPE='qtopo-route-study';
export const MAX_PORTABLE_REVIEW_BYTES=5*1024**2;
export const MAX_PORTABLE_STUDY_BYTES=MAX_GPX_IMPORT_BYTES+MAX_PORTABLE_REVIEW_BYTES+32*1024;
const size=value=>new TextEncoder().encode(value).byteLength;

export function validatePortableReview(value,c) {
  if(!value||Object.keys(value).some(k=>!['entry','routing','fullPointCount'].includes(k)))throw new Error('Invalid portable study review.');
  if((c.kind==='endpoints')!==(value.fullPointCount===0)||value.fullPointCount!==(c.fullPointCount??0))throw new Error('The recording does not match the study backup.');
  const id='portable',datasetId='portable',manifest={datasetId,cases:[{...c,id,userStudy:true}]};
  const document=validateReview({version:2,datasetId,cases:{[id]:value.entry},routing:value.routing},manifest);
  if(!value.entry)throw new Error('The backup has no editable study.');
  return {entry:document.cases[id],routing:document.routing,fullPointCount:value.fullPointCount};
}

export function createPortableStudy(c,recording,entry,routing,title=c.title) {
  const endpoint=c.kind==='endpoints',fullPointCount=endpoint?0:recording?.points?.length;
  if(!endpoint&&!(fullPointCount>=2))throw new Error('Wait for the original GPX recording to load.');
  let gpx;
  if(!endpoint){
    // Keep every original point (even singleton GPX segments), optional recorded
    // elevation, and exact break positions so saved section indices still match.
    const gaps=new Set(recording.gaps.map(g=>g.afterIndex)),geometry=[];let part=[];
    recording.points.forEach((p,i)=>{
      part.push(p);
      if(gaps.has(i)||i===fullPointCount-1){geometry.push(part);part=[];}
    });
    if(geometry.some(p=>p.length>1))gpx=fixedComparisonGpx({name:title,geometry});
    else {
      // All-singleton tracks still have valid ordered points and explicit gaps.
      gpx='<gpx><trk>'+geometry.map(([p])=>`<trkseg><trkpt lat="${p[1]}" lon="${p[0]}">${Number.isFinite(p[2])?`<ele>${p[2]}</ele>`:''}</trkpt></trkseg>`).join('')+'</trk></gpx>';
    }
  }
  if(gpx&&size(gpx)>MAX_GPX_IMPORT_BYTES)throw new Error(GPX_IMPORT_SIZE_ERROR);
  let bounds=displayedStudyBounds(c);
  const points=endpoint?[c.endpoints.start,c.endpoints.end]:recording.points;
  const required=[...points,...entry.segments.flatMap(s=>[...Object.values(s.endpoints||{}),...s.waypoints.map(w=>w.point)]),
    ...entry.routes.flatMap(r=>r.points),...(entry.comparison?.routes||[]).flatMap(r=>(r.geometry||[]).flat())];
  bounds=includeRouteInBounds(bounds,required);
  const recipe={title,kind:endpoint?'endpoints':'recording',bounds,marginMetres:c.marginMetres||500,
    demSource:c.demSource||'auto',...(endpoint?{endpoints:c.endpoints}:{gpx})};
  const portableReview=validatePortableReview({entry,routing,fullPointCount},{...c,bounds,fullPointCount});
  const result={type:PORTABLE_STUDY_TYPE,version:1,recipe,portableReview};
  if(size(JSON.stringify(portableReview))>MAX_PORTABLE_REVIEW_BYTES||size(JSON.stringify(result))>MAX_PORTABLE_STUDY_BYTES)throw new Error('This study is too large to export as a portable backup.');
  return result;
}

export function portableStudyRequest(value) {
  const r=value?.recipe;
  if(value?.type!==PORTABLE_STUDY_TYPE||value.version!==1||!r||!['endpoints','recording'].includes(r.kind)||!validStudyBounds(r.bounds))
    throw new Error('This is not a supported QTopo study backup.');
  const {title,bounds,marginMetres,demSource}=r;
  if(typeof title!=='string'||!title.trim()||title.length>160)throw new Error('The study backup has an invalid name.');
  const fullPointCount=value.portableReview?.fullPointCount;
  if(!Number.isInteger(fullPointCount)||fullPointCount<0||fullPointCount>200000||(r.kind==='recording'&&(fullPointCount<2||typeof r.gpx!=='string'||!r.gpx.trim())))
    throw new Error('The study backup has invalid recording data.');
  if(r.kind==='recording'&&size(r.gpx)>MAX_GPX_IMPORT_BYTES)throw new Error(GPX_IMPORT_SIZE_ERROR);
  const portableReview=validatePortableReview(value.portableReview,{kind:r.kind,bounds,fullPointCount,endpoints:r.endpoints});
  return {title,bounds,marginMetres,demSource,...(r.kind==='endpoints'?{endpoints:r.endpoints}:{gpx:r.gpx}),portableReview};
}
