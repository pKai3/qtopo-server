import {validateRouteSet} from './multi-route.mjs';
import { routingSettings } from './routing-config.mjs';
import { validateRoutingProfiles, mergeRoutingProfiles } from './routing-profiles.mjs';

const EARTH = 6371008.8;
const MERCATOR = 6378137;
const radians = value => value * Math.PI / 180;
export const MAX_POINTS = 2000;
export const MAX_ROUTE_METRES = 500000;
export const isEndpointCase = c => c.kind === 'endpoints';
export const sourceResolution = c => c.source.resolutionKind==='tile-grid'?`Mapterhorn DEM (${Number(c.source.nativeSpacingMetres.toFixed(1))} m grid)`:`${c.source.nativeSpacingMetres} m DEM`;
export const contourIntervals = c => [1, 5, 10].map(n => n * (c.contourIntervalMetres ?? 1));
export function visibleContourInterval(c, zoom, requested='auto') {
  const levels=c.contourLevels??[{minZoom:12,intervalMetres:50},{minZoom:14,intervalMetres:10},{minZoom:15,intervalMetres:1}];
  const available=levels.filter(level=>zoom>=level.minZoom).sort((a,b)=>a.minZoom-b.minZoom).at(-1);
  const interval=requested==='auto'?(c.contourIntervalMetres??1):requested;
  return zoom<(c.contourMinZoom??12)||!available?null:Math.max(available.intervalMetres,interval);
}

export function sectionEndpoints(c, section, recording) {
  if (section.endpoints || isEndpointCase(c)) {
    const anchors=section.endpoints||c.endpoints;
    return { start: [...anchors.start], end: [...anchors.end] };
  }
  return { start: recording.points[section.start].slice(0, 2), end: recording.points[section.end].slice(0, 2) };
}

// Default labels follow visit order; entering a custom name opts out until it
// is cleared or changed back to "Stop N". Existing reviews need no new flag.
export function waypointName(waypoint, index) {
  const name=waypoint.name??'';
  return !name.trim()||/^Stop\s+\d+$/i.test(name.trim())?`Stop ${index+1}`:name;
}
export function normalizeWaypointNames(section) {
  let changed=false;
  const waypoints=(section.waypoints||[]).map((waypoint,index)=>{
    const name=waypointName(waypoint,index);
    if(name===waypoint.name)return waypoint;
    changed=true;return {...waypoint,name};
  });
  return changed?{...section,waypoints}:section;
}

// Overrides belong to the identities of two adjacent anchors, never a numeric
// leg position that could silently change meaning after a waypoint edit.
export function sectionLegs(section) {
  const anchors = [{id:'start',name:'A'}, ...(section.waypoints || []).map((w,i)=>({id:`waypoint:${w.id}`,name:`${i+1} · ${waypointName(w,i)}`})), {id:'end',name:'B'}];
  return anchors.slice(1).map((to,index)=>({index,from:anchors[index].id,to:to.id,
    fromLabel:anchors[index].name,toLabel:to.name,
    straight:(section.straightLegs || []).some(leg=>leg.from===anchors[index].id && leg.to===to.id)}));
}
export function straightLegModes(section) { return sectionLegs(section).map(leg=>leg.straight); }
export function pruneStraightLegs(section) {
  const copy = {...section};
  const kept = sectionLegs(section).filter(leg=>leg.straight).map(({from,to})=>({from,to}));
  if(kept.length)copy.straightLegs=kept;else delete copy.straightLegs;
  return copy;
}
export function setStraightLeg(section, from, to, enabled) {
  if(typeof enabled!=='boolean' || !sectionLegs(section).some(leg=>leg.from===from&&leg.to===to)) throw new Error('Choose two adjacent stops for a straight-line override');
  const copy=pruneStraightLegs(section);
  copy.straightLegs=(copy.straightLegs || []).filter(leg=>leg.from!==from||leg.to!==to);
  if(enabled)copy.straightLegs.push({from,to});
  return pruneStraightLegs(copy);
}

export function distance(a, b) {
  const dlat = radians(b[1] - a[1]), dlon = radians(b[0] - a[0]);
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(radians(a[1])) * Math.cos(radians(b[1])) * Math.sin(dlon / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function elevationSampler(grid, buffer) {
  const { width, height, transform: [x0, dx, rx, y0, ry, dy], nodata } = grid;
  if (grid.crs !== 'EPSG:3857' || grid.encoding !== 'float32-le' || rx !== 0 || ry !== 0 || dx <= 0 || dy >= 0
      || !grid.transform.every(Number.isFinite) || !Number.isFinite(nodata)
      || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
      || buffer.byteLength !== width * height * 4) throw new Error('Invalid elevation grid');
  const view = new DataView(buffer);
  return ([lng, lat]) => {
    if (!Number.isFinite(lng) || Math.abs(lng) > 180 || !Number.isFinite(lat) || Math.abs(lat) >= 85.051129) return null;
    let col = (MERCATOR * radians(lng) - x0) / dx;
    let row = (MERCATOR * Math.asinh(Math.tan(radians(lat))) - y0) / dy;
    if (col < -1e-7 || row < -1e-7 || col > width + 1e-7 || row > height + 1e-7) return null;
    col = Math.max(0, Math.min(width - 1, col - 0.5));
    row = Math.max(0, Math.min(height - 1, row - 0.5));
    const left = Math.floor(col), top = Math.floor(row), right = Math.min(width - 1, left + 1), bottom = Math.min(height - 1, top + 1);
    const fx = col - left, fy = row - top;
    let value = 0;
    for (const [x, y, weight] of [[left, top, (1-fx)*(1-fy)], [right, top, fx*(1-fy)], [left, bottom, (1-fx)*fy], [right, bottom, fx*fy]]) {
      if (weight <= 1e-12) continue;
      const z = view.getFloat32((y * width + x) * 4, true);
      if (!Number.isFinite(z) || z === nodata) return null;
      value += z * weight;
    }
    return value;
  };
}

// Fixed distance spacing avoids accumulating ascent at the GPX's recording rate.
// These are DEM estimates, not corrected walking effort or route recommendations.
export function routeStats(points, sample, spacing = 5) {
  if (!Number.isFinite(spacing) || spacing < 1) throw new Error('Invalid profile spacing');
  if (!points.length) return { length: 0, ascent: 0, descent: 0, complete: true, profile: [] };
  let length = 0, next = spacing;
  const profile = [{ distance: 0, elevation: sample(points[0]), coordinate: points[0] }];
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i], segment = distance(a, b);
    if (length + segment > MAX_ROUTE_METRES) throw new Error('Review routes are limited to 500 km');
    while (segment > 0 && next < length + segment) {
      const fraction = (next - length) / segment;
      const coordinate = [a[0] + fraction*(b[0]-a[0]), a[1] + fraction*(b[1]-a[1])];
      profile.push({ distance: next, elevation: sample(coordinate), coordinate });
      next += spacing;
    }
    length += segment;
  }
  if (length > 0) profile.push({ distance: length, elevation: sample(points.at(-1)), coordinate: points.at(-1) });
  let ascent = 0, descent = 0;
  const complete = profile.every(p => p.elevation !== null);
  for (let i = 1; i < profile.length; i++) {
    if (profile[i].elevation === null || profile[i-1].elevation === null) continue;
    const delta = profile[i].elevation - profile[i-1].elevation;
    ascent += Math.max(0, delta); descent += Math.max(0, -delta);
  }
  return { length, ascent: complete ? ascent : null, descent: complete ? descent : null, complete, profile };
}

export function emptyReview(manifest) {
  return { version: 2, datasetId: manifest.datasetId, routing:routingSettings(), routingProfiles:[], cases: Object.fromEntries(manifest.cases.map(c => [c.id, {
    recordedNotes: '', routes: [], segments: (isEndpointCase(c) ? [{id:'endpoint-route',name:'Start to end'}] : c.suggestedSegments || [])
      .map(s => ({...s, notes: '', waypoints: isEndpointCase(c)?(c.initialWaypoints||[]).map((point,i)=>({id:`initial-stop-${i+1}`,name:`Stop ${i+1}`,point:[...point],positionMode:'free'})):[]})),
  }])) };
}

export function validateReview(value, manifest) {
  if (!value || ![1,2].includes(value.version) || (value.datasetId !== manifest.datasetId && !manifest.compatibleDatasetIds?.includes(value.datasetId)) || !value.cases || typeof value.cases !== 'object') {
    throw new Error('This review belongs to a different terrain pack or uses an unsupported format');
  }
  const output = emptyReview(manifest);
  output.routing=routingSettings(value.routing);
  output.routingProfiles=validateRoutingProfiles(value.routingProfiles);
  const text = (s, max) => typeof s === 'string' && s.length <= max;
  const deletedIds=new Set(manifest.deletedCaseIds||[]);
  // Permanent deletion records allow old browser reviews and exports to omit
  // only the removed studies. Unrecognised IDs remain an import error.
  if (Object.keys(value.cases).some(id => !deletedIds.has(id)&&!manifest.cases.some(c => c.id === id))) throw new Error('Unknown case in review');
  const priorIds = manifest.previousCaseIds?.[value.datasetId];
  for (const c of manifest.cases) {
    const entry = value.cases[c.id];
    // Only a proven addition to a compatible older pack may be initialised.
    // Missing data for an old case (or this exact pack) remains an error.
    if (entry === undefined && (c.userStudy===true || (value.datasetId !== manifest.datasetId && Array.isArray(priorIds) && !priorIds.includes(c.id)))) continue;
    if (!entry || !text(entry.recordedNotes, 10000) || !Array.isArray(entry.routes) || entry.routes.length > 50) throw new Error('Invalid case notes or route count');
    const endpoint = isEndpointCase(c);
    const ids = new Set();
    let segments = value.version === 1 ? output.cases[c.id].segments : entry.segments;
    if (!Array.isArray(segments) || segments.length > 50 || (endpoint && !segments.length)) throw new Error('Invalid selected sections');
    const prior=manifest.previousSuggestions?.[value.datasetId]?.[c.id];
    if(!endpoint && value.datasetId!==manifest.datasetId && prior && JSON.stringify(prior)!==JSON.stringify(c.suggestedSegments)) {
      const untouched=s=>prior.some(p=>s.id===p.id && s.name===p.name && s.start===p.start && s.end===p.end && !s.notes && !(s.waypoints?.length) && !(s.ignoredSummits?.length) && !(s.straightLegs?.length) && !s.endpoints);
      // Only refresh the complete old default set. If a user removed or edited
      // one of several suggestions, adding the whole new set would revive it.
      if(prior.length && prior.every(p=>segments.some(s=>s.id===p.id&&untouched(s)))) {
        segments=segments.filter(s=>!untouched(s));
        for(const suggestion of c.suggestedSegments||[]) if(!segments.some(s=>s.id===suggestion.id || (s.start===suggestion.start&&s.end===suggestion.end))) segments.push({...suggestion,notes:'',waypoints:[]});
        if(segments.length>50) throw new Error('Invalid selected sections');
      }
    }
    const segmentIds = new Set();
    output.cases[c.id] = { recordedNotes: entry.recordedNotes,...(c.portableImport&&entry.portableImported===true?{portableImported:true}:{}), segments: segments.map(s => {
      if (!s || !text(s.id,100) || !s.id || segmentIds.has(s.id) || !text(s.name,160) || !text(s.notes,10000)
        || (endpoint ? s.start !== undefined || s.end !== undefined
          : !Number.isInteger(s.start) || !Number.isInteger(s.end) || s.start < 0 || s.start >= s.end || s.end >= c.fullPointCount)) throw new Error('Invalid selected section range');
      segmentIds.add(s.id);
      const waypointIds = new Set(), waypoints = s.waypoints ?? [];
      if (!Array.isArray(waypoints) || waypoints.length > 20) throw new Error('A section can have up to 20 required waypoints');
      if (endpoint && s.ignoredSummits?.length) throw new Error('Endpoint cases have no recording-derived summit stops');
      if(s.ignoredSummits!==undefined && (!Array.isArray(s.ignoredSummits)||s.ignoredSummits.length>2000||new Set(s.ignoredSummits).size!==s.ignoredSummits.length||s.ignoredSummits.some(i=>!Number.isInteger(i)||i<0||i>=c.fullPointCount))) throw new Error('Invalid ignored summit stops');
      const selected={id:s.id,name:s.name,notes:s.notes,...(!endpoint?{start:s.start,end:s.end}:{}),...(s.ignoredSummits!==undefined?{ignoredSummits:[...s.ignoredSummits]}:{}),waypoints:waypoints.map(w => {
        if (!w || !text(w.id,100) || !w.id || waypointIds.has(w.id) || !text(w.name,160)
          || !Array.isArray(w.point) || w.point.length !== 2 || !w.point.every(Number.isFinite)
          || Math.abs(w.point[0]) > 180 || Math.abs(w.point[1]) >= 85.051129) throw new Error('Invalid required waypoint');
        waypointIds.add(w.id);
        if(w.autoSummit!==undefined && (endpoint || !w.autoSummit || !Number.isInteger(w.autoSummit.recordingIndex) || w.autoSummit.recordingIndex<0 || w.autoSummit.recordingIndex>=c.fullPointCount || typeof w.autoSummit.edited!=='boolean'||(w.autoSummit.kind!==undefined&&!['summit','ridge'].includes(w.autoSummit.kind)))) throw new Error('Invalid automatic summit/ridge stop');
        if(w.positionMode!==undefined&&!['free','gpx'].includes(w.positionMode))throw new Error('Invalid waypoint position mode');
        if(w.positionMode==='gpx'&&(endpoint||!w.gpxAnchor||Object.keys(w.gpxAnchor).some(k=>!['afterIndex','fraction'].includes(k))
            ||!Number.isInteger(w.gpxAnchor.afterIndex)||w.gpxAnchor.afterIndex<0||w.gpxAnchor.afterIndex>=c.fullPointCount-1
            ||!Number.isFinite(w.gpxAnchor.fraction)||w.gpxAnchor.fraction<0||w.gpxAnchor.fraction>1))throw new Error('Invalid snapped GPX waypoint anchor');
        if(w.gpxAnchor!==undefined&&w.positionMode!=='gpx')throw new Error('GPX anchor requires snapped waypoint mode');
        return {id:w.id,name:w.name,point:[...w.point],...(w.autoSummit!==undefined?{autoSummit:{recordingIndex:w.autoSummit.recordingIndex,edited:w.autoSummit.edited,...(w.autoSummit.kind?{kind:w.autoSummit.kind}:{})}}:{}),
          ...(w.positionMode!==undefined?{positionMode:w.positionMode}:{}),...(w.positionMode==='gpx'?{gpxAnchor:{afterIndex:w.gpxAnchor.afterIndex,fraction:w.gpxAnchor.fraction}}:{})};
      })};
      if(s.endpoints!==undefined) {
        if(!s.endpoints||Object.keys(s.endpoints).length!==2
          ||!['start','end'].every(key=>{const p=s.endpoints[key];return Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<85.051129;})
          ||distance(s.endpoints.start,s.endpoints.end)<0.01)throw new Error('Invalid study endpoints');
        selected.endpoints={start:[...s.endpoints.start],end:[...s.endpoints.end]};
      }
      if(s.straightLegs!==undefined) {
        const references=new Set(['start','end',...selected.waypoints.map(w=>`waypoint:${w.id}`)]),pairs=new Set();
        if(!Array.isArray(s.straightLegs)||s.straightLegs.length>21)throw new Error('A section can have up to 21 straight-line overrides');
        for(const leg of s.straightLegs) {
          if(!leg||Object.keys(leg).some(key=>!['from','to'].includes(key))||!references.has(leg.from)||!references.has(leg.to)||leg.from===leg.to||leg.from==='end'||leg.to==='start')throw new Error('Invalid straight-line override anchors');
          const key=JSON.stringify([leg.from,leg.to]);
          if(pairs.has(key))throw new Error('Duplicate straight-line override');
          pairs.add(key);
        }
        selected.straightLegs=s.straightLegs.map(({from,to})=>({from,to}));
      }
      return normalizeWaypointNames(pruneStraightLegs(selected));
    }), routes: entry.routes.map(r => {
      if (!r || !text(r.id, 100) || !r.id || ids.has(r.id) || !text(r.name, 160) || !text(r.notes, 10000)
        || typeof r.draft !== 'boolean' || !Array.isArray(r.points) || r.points.length > MAX_POINTS || (!r.draft && r.points.length < 2)) throw new Error('Invalid alternative route');
      ids.add(r.id);
      const [west, south, east, north] = c.bounds;
      const points = r.points.map(p => {
        if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || p[0] < west || p[0] > east || p[1] < south || p[1] > north) throw new Error('Route point is outside the available terrain');
        return [...p];
      });
      let length = 0;
      for (let i = 1; i < points.length; i++) length += distance(points[i-1], points[i]);
      if (length > MAX_ROUTE_METRES) throw new Error('Review routes are limited to 500 km');
      return { id: r.id, name: r.name, notes: r.notes, draft: r.draft, points };
    }) };
    if(entry.comparison!==undefined)output.cases[c.id].comparison=validateRouteSet(entry.comparison);
  }
  return output;
}

export function mergeReviews(current, imported, manifest, newId) {
  const merged = validateReview(current, manifest);
  const incoming = validateReview(imported, manifest);
  // Imported geometry is evaluated using the incoming review's explicit model.
  // Legacy reviews without settings preserve the current model selection.
  if(imported.routing!==undefined)merged.routing=incoming.routing;
  merged.routingProfiles=mergeRoutingProfiles(merged.routingProfiles,incoming.routingProfiles,newId);
  for (const c of manifest.cases) {
    // An older import contains no decisions about a newly added case. Do not
    // merge its initialised blank section into the user's current work.
    if (imported.cases[c.id] === undefined) continue;
    const a = merged.cases[c.id], b = incoming.cases[c.id];
    const separator = '\n\n— Imported notes —\n\n';
    if (b.recordedNotes && !a.recordedNotes.split(separator).includes(b.recordedNotes)) a.recordedNotes = [a.recordedNotes, b.recordedNotes].filter(Boolean).join(separator);
    const routesMapped=new Map(),sectionsMapped=new Map();
    for (const route of b.routes) {
      const importedName = `${route.name.slice(0, 149)} (imported)`;
      const same=a.routes.find(r=>r.notes===route.notes&&r.draft===route.draft&&(r.name===route.name||r.name===importedName)&&JSON.stringify(r.points)===JSON.stringify(route.points));
      if(same){routesMapped.set(route.id,same.id);continue;}
      const existing = a.routes.find(r => r.id === route.id);
      const placed=existing?{...route,id:newId(),name:importedName}:route;
      a.routes.push(placed);routesMapped.set(route.id,placed.id);
    }
    for (const section of b.segments) {
      const same=a.segments.find(s=>s.start===section.start&&s.end===section.end&&JSON.stringify(s.endpoints)===JSON.stringify(section.endpoints)&&s.notes===section.notes&&JSON.stringify(s.waypoints)===JSON.stringify(section.waypoints)&&JSON.stringify(s.ignoredSummits||[])===JSON.stringify(section.ignoredSummits||[])&&JSON.stringify(s.straightLegs||[])===JSON.stringify(section.straightLegs||[])&&(s.name===section.name||s.name===`${section.name.slice(0,149)} (imported)`));
      if(same){sectionsMapped.set(section.id,same.id);continue;}
      const placed=a.segments.some(s=>s.id===section.id)?{...section,id:newId(),name:`${section.name.slice(0,149)} (imported)`}:section;
      a.segments.push(placed);sectionsMapped.set(section.id,placed.id);
    }
    if(b.comparison){
      const current=a.comparison||{version:1,points:[],routes:[]};
      const pointIds=new Map(),used=new Set(current.points.map(p=>p.id));
      const routesUsed=new Set(current.routes.map(r=>r.id));
      const points=b.comparison.points.map(p=>{
        let id=p.id;
        if(used.has(id))id=newId();used.add(id);pointIds.set(p.id,id);
        return {...p,id};
      });
      const reference=ref=>ref?{...ref,pointId:pointIds.get(ref.pointId)}:null;
      const incomingRoutes=b.comparison.routes.flatMap(route=>{
        const source=route.sourceSectionId??route.id;
        const mapped=route.kind==='computed'?sectionsMapped.get(source):route.kind==='drawn'?routesMapped.get(source):null;
        if(route.kind!=='imported'&&!mapped)return [];
        if(mapped&&current.routes.some(r=>r.kind===route.kind&&(r.sourceSectionId??r.id)===mapped))return [];
        if(route.kind==='imported'&&current.routes.some(r=>r.kind==='imported'&&r.name===route.name&&r.notes===route.notes&&JSON.stringify(r.geometry)===JSON.stringify(route.geometry)))return [];
        let id=mapped||route.id;
        if(routesUsed.has(id))id=newId();routesUsed.add(id);
        return [{...route,id,...(mapped?{sourceSectionId:mapped}:{}),start:reference(route.start),end:reference(route.end),stops:route.stops.map(reference)}];
      });
      a.comparison=validateRouteSet({version:1,points:[...current.points,...points],routes:[...current.routes,...incomingRoutes]});
    }
  }
  return validateReview(merged, manifest);
}

export function recordingDistances(points) {
  const result=[0];
  for(let i=1;i<points.length;i++) result.push(result[i-1]+distance(points[i-1],points[i]));
  return result;
}

export function restoreGeometryKeepingNotes(previous, current) {
  const restored=structuredClone(previous);
  restored.recordedNotes=current.recordedNotes;
  for(const route of restored.routes) {
    const now=current.routes.find(r=>r.id===route.id);
    if(now){route.notes=now.notes;route.name=now.name;}
  }
  for(const section of restored.segments) {
    const now=current.segments.find(s=>s.id===section.id);
    if(!now)continue;
    section.notes=now.notes;section.name=now.name;
    for(const [index,waypoint] of section.waypoints.entries()) {
      const named=now.waypoints.find(w=>w.id===waypoint.id);
      if(named){
        if(waypoint.autoSummit && waypointName(named,index)!==waypointName(waypoint,index))waypoint.autoSummit.edited=true;
        waypoint.name=named.name;
      }
    }
  }
  restored.segments=restored.segments.map(normalizeWaypointNames);
  return restored;
}

export function indexAtDistance(distances, metres) {
  let lo=0,hi=distances.length-1;
  while(lo<hi){const mid=Math.floor((lo+hi)/2);if(distances[mid]<metres)lo=mid+1;else hi=mid;}
  return lo>0 && Math.abs(distances[lo-1]-metres)<Math.abs(distances[lo]-metres)?lo-1:lo;
}

export function recordingParts(points, gaps, start=0, end=points.length-1) {
  const breaks=new Set(gaps.map(g=>g.afterIndex));
  const parts=[];let part=[];
  for(let i=start;i<=end;i++) {
    part.push(points[i].slice(0,2));
    if(breaks.has(i)&&i<end){if(part.length>=2)parts.push(part);part=[];}
  }
  if(part.length>=2)parts.push(part);
  return parts;
}

export function selectedGpx(entry, recording) {
  if (!recording || !Array.isArray(recording.points) || entry.segments.some(s => !Number.isInteger(s.start) || !Number.isInteger(s.end))) throw new Error('This case has no recorded GPX sections to export');
  if (!entry.segments.length) throw new Error('Select at least one section');
  const waypoints=entry.segments.flatMap(s=>(s.waypoints||[]).map((w,i)=>{
    const mode=['free','gpx'].includes(w.positionMode)?w.positionMode:null;
    const extension=mode?`<extensions><qtopo:positionMode>${mode}</qtopo:positionMode>${mode==='gpx'&&w.gpxAnchor?`<qtopo:gpxAnchor afterIndex="${escapeXml(w.gpxAnchor.afterIndex)}" fraction="${escapeXml(w.gpxAnchor.fraction)}"/>`:''}</extensions>`:'';
    return `<wpt lat="${w.point[1]}" lon="${w.point[0]}"><name>${escapeXml(waypointName(w,i))}</name><desc>${escapeXml(`${s.name}: required stop ${i+1}${mode?' · '+(mode==='gpx'?'Snap to GPX':'Free'):''}`)}</desc>${extension}</wpt>`;
  }));
  const tracks = entry.segments.map(section => {
    const breaks = new Set(recording.gaps.map(g=>g.afterIndex));
    const parts = []; let part=[];
    for(let i=section.start;i<=section.end;i++) {
      const p=recording.points[i];
      part.push(`<trkpt lat="${p[1]}" lon="${p[0]}">${Number.isFinite(p[2])?`<ele>${p[2]}</ele>`:''}</trkpt>`);
      if(breaks.has(i)&&i<section.end){parts.push(part);part=[];}
    }
    if(part.length)parts.push(part);
    return `<trk><name>${escapeXml(section.name)}</name><desc>${escapeXml(section.notes)}</desc>${parts.map(p=>`<trkseg>\n${p.join('\n')}\n</trkseg>`).join('')}</trk>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="QTopo terrain review" xmlns="http://www.topografix.com/GPX/1/1" xmlns:qtopo="urn:qtopo:route-review:1"><metadata><desc>Selected sections of the original GPX; original coordinates and recorded elevations. Recording gaps split track segments. Required stops are separate waypoints.</desc></metadata>${waypoints.join('\n')}${tracks.join('\n')}</gpx>\n`;
}

const escapeXml = text => String(text).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
export function routeGpx(route, sample, description = 'Drawn alternative; elevations sampled from the selected DEM. Not a surveyed walking track.', {overrides=[],anchorEscapes=[],blockedSegments=[],routeStops=[]}={}) {
  if (route.points.length < 2) throw new Error('Add at least two points before exporting');
  if(!Array.isArray(overrides)||overrides.length>101||overrides.some(leg=>!Number.isInteger(leg.startPointIndex)||leg.startPointIndex<0||leg.endPointIndex!==leg.startPointIndex+1||leg.endPointIndex>=route.points.length))throw new Error('Invalid exported straight-line overrides');
  if(!Array.isArray(anchorEscapes)||anchorEscapes.length>102||anchorEscapes.some(item=>!Array.isArray(item.ranges)||item.ranges.length>2||item.ranges.some(r=>!Number.isInteger(r.startPointIndex)||!Number.isInteger(r.endPointIndex)||r.startPointIndex<0||r.endPointIndex<=r.startPointIndex||r.endPointIndex>=route.points.length)))throw new Error('Invalid exported anchor exits');
  if(!Array.isArray(routeStops)||routeStops.length>100||routeStops.some(w=>!Array.isArray(w?.point)||!w.point.slice(0,2).every(Number.isFinite)||w.point.length<2||Math.abs(w.point[0])>180||Math.abs(w.point[1])>=85.051129))throw new Error('Invalid route stops');
  if(!Array.isArray(blockedSegments)||blockedSegments.length>=route.points.length||blockedSegments.some((r,i)=>!Number.isInteger(r?.startPointIndex)||!Number.isInteger(r?.endPointIndex)||r.startPointIndex<0||r.endPointIndex<=r.startPointIndex||r.endPointIndex>=route.points.length||i>0&&r.startPointIndex<blockedSegments[i-1].endPointIndex))throw new Error('Invalid exported sections outside routing limits');
  const blockedNote=blockedSegments.length?' WARNING: fallback route crosses terrain or water excluded by routing limits. The original QTopo map marks these sections in red. GPX applications may not show the markings.':'';
  let block=0;
  const blockedPoint=i=>{
    while(block<blockedSegments.length&&blockedSegments[block].endPointIndex<i)block++;
    return block<blockedSegments.length&&i>=blockedSegments[block].startPointIndex;
  };
  const stopXml=routeStops.map((w,i)=>`<wpt lat="${w.point[1]}" lon="${w.point[0]}"><name>${escapeXml(waypointName(w,i))}</name><desc>Required stop ${i+1} for this route</desc><type>QTopo route stop</type></wpt>`).join('');
  const escapeRanges=anchorEscapes.flatMap(item=>item.ranges);
  const escapeNote=escapeRanges.length?` Automatic anchor exits cross an excluded area to reach valid routing terrain: ${escapeRanges.map(r=>`points ${r.startPointIndex+1}–${r.endPointIndex+1}`).join('; ')}. These marked connectors relax water or ground-slope restrictions locally; they do not establish a safe crossing.`:'';
  const directPoints=new Set(overrides.flatMap(leg=>[leg.startPointIndex,leg.endPointIndex]));
  const overrideNote=overrides.length?` User-directed straight-line overrides, not terrain/water-verified: ${overrides.map(leg=>`points ${leg.startPointIndex+1}–${leg.endPointIndex+1}`).join('; ')}. Missing elevations on these edges are omitted.`:'';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="QTopo terrain review" xmlns="http://www.topografix.com/GPX/1/1"><metadata><desc>${escapeXml(description+overrideNote+escapeNote+blockedNote)}</desc></metadata>${stopXml}<trk><name>${escapeXml(route.name)}</name><desc>${escapeXml(route.notes)}</desc><trkseg>\n${route.points.map((p,i) => {
    const z = sample(p);
    if (z === null&&!directPoints.has(i)) throw new Error('Route leaves the available elevation data');
    return `<trkpt lat="${p[1].toFixed(7)}" lon="${p[0].toFixed(7)}">${z===null?'':`<ele>${z.toFixed(2)}</ele>`}${blockedPoint(i)?'<cmt>Warning: fallback section outside routing limits</cmt>':escapeRanges.some(r=>i>=r.startPointIndex&&i<=r.endPointIndex)?'<cmt>Anchor exit: locally relaxed exclusion</cmt>':''}</trkpt>`;
  }).join('\n')}\n</trkseg></trk></gpx>\n`;
}

// A fixed imported route stays a track with independent segments; it must
// never be joined across a recording gap or labeled calculated geometry.
export function fixedComparisonGpx({name,notes='',geometry}){
  if(!Array.isArray(geometry)||!geometry.some(segment=>segment.length>=2))throw new Error('Choose an imported route with a track segment.');
  const parts=geometry.map(segment=>'<trkseg>'+segment.map(([lon,lat,ele])=>
    `<trkpt lat="${lat}" lon="${lon}">${Number.isFinite(ele)?`<ele>${ele}</ele>`:''}</trkpt>`).join('')+'</trkseg>').join('');
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="QTopo" xmlns="http://www.topografix.com/GPX/1/1"><metadata><desc>Imported comparison geometry; gaps are preserved. This is not a terrain-validated route.</desc></metadata><trk><name>${escapeXml(name)}</name><desc>${escapeXml(notes)}</desc>${parts}</trk></gpx>`;
}
// randomUUID, unlike getRandomValues, is unavailable on plain HTTP LAN hosts.
export function reviewId(crypto = globalThis.crypto) {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
