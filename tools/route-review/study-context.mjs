import {isEndpointCase, recordingParts, sectionEndpoints} from './core.mjs';
import {composeReviewStyle} from './study-map.mjs';

const empty=()=>({type:'FeatureCollection',features:[]});
const line=(coordinates,color)=>({type:'Feature',properties:{color},geometry:{type:'LineString',coordinates}});

// These are context lines, never routing inputs. Keep a small preview so a
// recorded study can show its shape on reload before its GPX and DEM arrive.
export function studyContext(c,entry,recording) {
  const endpoint=isEndpointCase(c),section=entry.segments?.[0],markers=[],features=[];
  if(recording)for(const part of recordingParts(recording.points,recording.gaps||[])) {
    const step=Math.max(1,Math.ceil(recording.points.length/1500));
    const points=part.filter((_,i)=>i===0||i===part.length-1||i%step===0).map(p=>p.slice(0,2));
    if(points.length>1)features.push(line(points,'#77857d'));
  }
  const stops=section?.waypoints||[];
  let ends;
  if(endpoint&&section)ends=sectionEndpoints(c,section,null);
  else if(recording?.points.length)ends=c.userStudy&&section?sectionEndpoints(c,section,recording):{start:recording.points[0],end:recording.points.at(-1)};
  if(ends)markers.push({label:'A',point:ends.start.slice(0,2)});
  stops.forEach((w,i)=>markers.push({label:String(i+1),point:w.point.slice(0,2)}));
  if(ends)markers.push({label:'B',point:ends.end.slice(0,2)});
  if(endpoint&&markers.length>1)features.push(line(markers.map(m=>m.point),'#7550b3'));
  return {markers,lines:{type:'FeatureCollection',features}};
}

export function studyContextKey(c,entry) {
  return JSON.stringify([c.files?.['full-route.json']?.sha256,c.endpoints,entry.segments?.map(s=>[s.start,s.end,s.endpoints,s.waypoints?.map(w=>w.point)])]);
}

export function composeContextStyle(base,current,geometry) {
  // Keep the current full basemap while the next area's style loads. Remove
  // the previous study's local contours, DEM image and clipped contour copies.
  const layers=(current?.layers||[]).filter(l=>l.id.startsWith('study-base-')&&!l.metadata?.['qtopo:outside-contour']).map(l=>{
    const copy=structuredClone(l);
    if(copy.metadata?.['qtopo:study-contour'])copy.layout={...copy.layout,visibility:copy.metadata['qtopo:base-visibility']};
    return copy;
  });
  const style=composeReviewStyle(base,{...current,layers});
  style.sources['study-context']={type:'geojson',data:geometry?.lines||empty()};
  style.layers.push({id:'study-context-halo',type:'line',source:'study-context',paint:{'line-color':'white','line-width':5}},
    {id:'study-context-line',type:'line',source:'study-context',paint:{'line-color':['get','color'],'line-width':2.5,'line-dasharray':[3,2]}});
  return style;
}

export function createStudyContext({map,makeMarker,readPreview=()=>null,savePreview=()=>{},onGeometry=()=>{}}) {
  let active=null,markers=[];
  function clear(){active=null;for(const marker of markers)marker.remove();markers=[];}
  function start(c,entry,recording) {
    clear();
    const key=studyContextKey(c,entry),saved=readPreview(c.id);
    const token={geometry:!recording&&!isEndpointCase(c)&&saved?.key===key?saved.geometry:studyContext(c,entry,recording)};
    active=token;
    const draw=()=>{
      if(active!==token)return;
      map.getSource('study-context')?.setData(token.geometry.lines);
      for(const marker of markers)marker.remove();
      markers=token.geometry.markers.map(makeMarker);
      onGeometry(token.geometry);
    };
    map.setStyle(composeContextStyle(null,map.getStyle(),token.geometry));draw();
    return {
      basemap(base){if(active===token&&base)map.setStyle(composeContextStyle(base,map.getStyle(),token.geometry));},
      recording(value){
        if(active!==token)return;
        token.geometry=studyContext(c,entry,value);draw();
        if(value)savePreview(c.id,{key,geometry:token.geometry});
      },
      end(){if(active===token)clear();},
    };
  }
  return {start,clear};
}

// A diffed MapLibre style may emit styledata without a fresh style.load.
// Wait for the new route layers, not for background tile downloads to finish.
export function setStudyStyle(map,style,signal) {
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{map.off('styledata',check);map.off('style.load',check);signal?.removeEventListener('abort',cancel);};
    const cancel=()=>{cleanup();reject(new DOMException('Study changed','AbortError'));};
    const check=()=>{if(map.getLayer('waypoint-labels')){cleanup();resolve();}};
    if(signal?.aborted)return cancel();
    map.on('styledata',check);map.on('style.load',check);signal?.addEventListener('abort',cancel,{once:true});
    try{map.setStyle(style);check();}catch(error){cleanup();reject(error);}
  });
}
