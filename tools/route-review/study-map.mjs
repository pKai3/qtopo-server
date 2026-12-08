import {coverageBeforeLayer,DEM_COVERAGE_FILL,STUDY_EXTERIOR_LAYER} from './dem-coverage-browser.mjs';
import { draftLabel } from './study-draft.mjs';
import {waypointFeatures} from './waypoints.mjs';
import {ENDPOINT_COLOR} from './route-display.mjs';
import { studyBoundsFeature, studyExteriorFeature, studyBoundsHandles, resizeStudyBounds, outsideBoundsClip, validStudyBounds } from './study-bounds.mjs';

const empty=()=>({type:'FeatureCollection',features:[]});
export function studyEndpointFeatures(points=[]) {
  return {type:'FeatureCollection',features:points.slice(0,2).map((point,i)=>({type:'Feature',
    geometry:{type:'Point',coordinates:point.slice(0,2)},
    properties:{label:i?'B':'A',boundary:i?'end':'start',color:ENDPOINT_COLOR}}))};
}
export function withStudyContourExclusion(url,bounds) {
  const query=new URLSearchParams(url.split('?')[1]||'');
  if(query.getAll('excludeContours').some(value=>value.split(',').map(Number).join(',')===bounds.join(',')))return url;
  return `${url}${url.includes('?')?'&':'?'}excludeContours=${bounds.join(',')}`;
}
export function downloadChunkLayers(source='study-downloads',prefix='study-download',{outlineOnly=false}={}) {
  const color=['match',['get','state'],'ready','#318958','downloading','#168eaf','covered','#318958','partial','#b78b32','unavailable','#a15437','error','#ba573b','#87928b'];
  const outlineColor=outlineOnly?['match',['get','state'],'ready','#167a6c','downloading','#168eaf',
    'partial','#b37000','unavailable','#a15437','error','#ba573b','#343d49']:color;
  return [...(outlineOnly?[]:[{id:prefix+'-fill',type:'fill',source,paint:{'fill-color':color,'fill-opacity':.14}}]),
    {id:prefix+'-outline',type:'line',source,paint:{'line-color':outlineColor,'line-width':outlineOnly?1.6:1,'line-opacity':outlineOnly?.92:.7}}];
}
export function studyMapProvider([lng,lat]) {
  // Regional hint for choosing separate routing evidence, not display ownership.
  if(lng>=-141&&lng<=-52&&lat>=41&&lat<=84)return 'canada';
  if(lng>=138&&lng<=155&&lat>=-29.2&&lat<=-9)return 'qld';
  if(lng>=140.9&&lng<=154&&lat>=-37.6&&lat<=-28.15)return 'nsw';
  return null;
}
export function studyBasemapProvider(source='auto') { return source; }
// The same full map survives draft, preparation and ready-study transitions.
// Keep base IDs stable so an in-progress map can be reused without a blank flash.
export function composeReviewStyle(base,review={version:8,sources:{},layers:[]},{contourBounds}={}) {
  const prefix='study-base-',sources={},baseLayers=[];
  if(base) {
    for(const [id,source] of Object.entries(base.sources||{}))sources[prefix+id]=structuredClone(source);
    for(const original of base.layers||[]) {
      const layer=structuredClone(original);layer.id=prefix+layer.id;
      if(['line','symbol'].includes(layer.type)&&/contour/i.test(layer['source-layer']||layer.id))layer.metadata={...layer.metadata,'qtopo:study-contour':true,'qtopo:base-visibility':layer.layout?.visibility||'visible'};
      if(layer.source)layer.source=prefix+layer.source;
      baseLayers.push(layer);
      if(layer.metadata?.['qtopo:study-contour']&&contourBounds) {
        const source=sources[layer.source];
        if(source?.type==='vector'&&source.tiles?.every(url=>/\/(vector|contours\/nsw)\//.test(url))) {
          const id=layer.source+'-outside-contours';
          sources[id]||={...structuredClone(source),tiles:source.tiles.map(url=>withStudyContourExclusion(url,contourBounds))};
          layer.metadata['qtopo:has-outside-contours']=true;
          const outside=structuredClone(layer);outside.id+='-outside-study';outside.source=id;
          outside.metadata['qtopo:outside-contour']=true;
          outside.layout={...outside.layout,visibility:'none'};baseLayers.push(outside);
        }
      }
    }
  } else {
    for(const [id,source] of Object.entries(review.sources||{}))if(id.startsWith(prefix))sources[id]=structuredClone(source);
    baseLayers.push(...(review.layers||[]).filter(l=>l.id.startsWith(prefix)).map(l=>structuredClone(l)));
  }
  const local=(review.layers||[]).filter(l=>!l.id.startsWith(prefix)&&!l.id.startsWith('qld-context-')&&(!baseLayers.length||l.type!=='background')).map(l=>structuredClone(l));
  for(const layer of local)if(layer.source&&review.sources?.[layer.source])sources[layer.source]=structuredClone(review.sources[layer.source]);
  const terrainIds=new Set(['relief','water-fill','water-shore','contours','contour-labels']);
  const terrain=local.filter(l=>terrainIds.has(l.id)),overlays=local.filter(l=>!terrainIds.has(l.id));
  if(baseLayers.length)for(const layer of terrain)if(layer.id==='relief')layer.paint={...layer.paint,'raster-opacity':.25};
  // Shading and local contours go under roads, trails and place labels.
  const combined=base?.metadata?.['qtopo:combined']||baseLayers.some(l=>l.id.endsWith('auto-background'));
  let insert=baseLayers.findIndex(l=>l.type==='symbol'||l.type==='raster'&&l.id===prefix+'topographic-labels'||!combined&&(l.type==='line'||l.type==='circle'));
  if(insert<0)insert=baseLayers.length;
  const layers=[...baseLayers.slice(0,insert),...terrain,...baseLayers.slice(insert),...overlays];
  if(!layers.some(l=>l.type==='background'))layers.unshift({id:'study-background',type:'background',paint:{'background-color':'#e5e9dc'}});
  return {version:8,sources,layers,...(base?.glyphs||review.glyphs?{glyphs:base?.glyphs||review.glyphs}:{}),...(base?.sprite||review.sprite?{sprite:base?.sprite||review.sprite}:{})};
}
// Replace contours only inside the prepared crop. Boundary-crossing lines are
// clipped by the tile proxy, so their outside portions and labels remain visible.
export function syncStudyContours(map, localVisible) {
  // Read live layers without cloning the map's sources or study geometry.
  const ids=map.getLayersOrder?.();
  const layers=(ids?ids.filter(id=>id.startsWith('study-base-')).map(id=>map.getLayer(id)):map.getStyle()?.layers||[]).filter(Boolean);
  const outsideIds=new Set(layers.filter(l=>l.metadata?.['qtopo:outside-contour']).map(l=>l.id));
  for(const layer of layers)if(layer.metadata?.['qtopo:study-contour']) {
    // MapLibre retains an existing layer's metadata during a style diff. The
    // loading basemap predates the clipped copy, so test the actual paired
    // layer instead of the old has-outside-contours metadata flag.
    const m=layer.metadata,visible=m['qtopo:outside-contour']?localVisible:!localVisible||!outsideIds.has(layer.id+'-outside-study');
    const visibility=visible?m['qtopo:base-visibility']:'none';
    if(map.getLayoutProperty?.(layer.id,'visibility')!==visibility)map.setLayoutProperty(layer.id,'visibility',visibility);
  }
}
export function composeDraftStyle(base,review={version:8,sources:{},layers:[]}) {
  const keep=new Set(['relief','water-fill','water-shore','contours','contour-labels','waypoints','waypoint-labels','ends','end-labels']);
  const result=composeReviewStyle(base,{...review,layers:(review.layers||[]).filter(l=>keep.has(l.id)||l.id.startsWith('study-base-'))});
  result.sources['study-downloads']={type:'geojson',data:empty()};
  result.layers.push(...downloadChunkLayers());
  result.sources['study-bounds']={type:'geojson',data:empty()};
  result.layers.push({id:'study-bounds-halo',type:'line',source:'study-bounds',paint:{'line-color':'white','line-width':5,'line-opacity':.9}},
    {id:'study-bounds-outline',type:'line',source:'study-bounds',paint:{'line-color':'#007f84','line-width':2,'line-dasharray':[4,2]}});
  result.sources['study-draft']={type:'geojson',data:empty()};
  result.layers.push({id:'study-draft-halo',type:'line',source:'study-draft',paint:{'line-color':'white','line-width':5}},
    {id:'study-draft-line',type:'line',source:'study-draft',paint:{'line-color':'#007f84','line-width':2.5,'line-dasharray':[2,2]}});
  return result;
}
// White halo plus a dark inner cross stays visible over both contours and shade.
const cursorSvg='<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36"><g fill="none" stroke-linecap="round"><path d="M18 2v10m0 12v10M2 18h10m12 0h10" stroke="white" stroke-width="5"/><path d="M18 2v10m0 12v10M2 18h10m12 0h10" stroke="#102d24" stroke-width="2"/><circle cx="18" cy="18" r="2" stroke="white" stroke-width="3"/><circle cx="18" cy="18" r="1" stroke="#102d24" stroke-width="2"/></g></svg>';
export const PICK_CURSOR=`url("data:image/svg+xml,${encodeURIComponent(cursorSvg)}") 18 18, crosshair`;

export function createStudyMap({map,Marker,onMove,onBoundsChange=()=>{},onError,providerFor=studyMapProvider,getProfile=()=>'readable',getSource=()=>'auto',loadBasemap}) {
  let active=false,integrated=false,preserveMap=false,original,camera,provider,revision=0,selectionRevision=0,controller,points=[],markers=[],options={},chunks=[],coverageAboveMask=false;
  const styles=new Map();let drawnDraftSource,drawnDraftParts;
  const boundMarkers=new Map();let exterior,draggingBounds=null,outside={};
  const exteriorId=STUDY_EXTERIOR_LAYER;let exteriorSource,exteriorBounds,outlineSource,outlineBounds;
  function drawTerrainExterior(bounds) {
    if(!bounds&&!map.getLayer?.(exteriorId))return;
    let source=map.getSource(exteriorId);
    if(bounds&&!source) {
      // getStyle is absent until the style can accept sources. isStyleLoaded
      // also waits for every tile, which would leave the mask missing on a pan.
      if(!map.getStyle?.())return;
      map.addSource(exteriorId,{type:'geojson',data:studyExteriorFeature(bounds),maxzoom:16,tolerance:0});
      source=map.getSource(exteriorId);exteriorSource=source;exteriorBounds=bounds.join(',');
    }
    if(bounds&&source) {
      const key=bounds.join(',');
      if(source!==exteriorSource||key!==exteriorBounds) {
        source.setData(studyExteriorFeature(bounds));exteriorSource=source;exteriorBounds=key;
      }
      const before=coverageAboveMask?(map.getLayer(DEM_COVERAGE_FILL)?DEM_COVERAGE_FILL:coverageBeforeLayer(map)):undefined;
      if(!map.getLayer(exteriorId))map.addLayer({id:exteriorId,type:'fill',source:exteriorId,
        paint:{'fill-color':'#e0e3de','fill-opacity':.8,'fill-antialias':false}},before);
      else if(before){
        const layers=map.getLayersOrder?.()||[];
        if(layers.indexOf(exteriorId)>layers.indexOf(before))map.moveLayer(exteriorId,before);
      }
    }
    if(map.getLayer(exteriorId)) {
      const visibility=bounds?'visible':'none';
      if(map.getLayoutProperty(exteriorId,'visibility')!==visibility)map.setLayoutProperty(exteriorId,'visibility',visibility);
    }
  }
  function drawExterior() {
    if(!exterior&&map.getContainer){
      exterior=document.createElement('div');exterior.className='study-bounds-exterior';exterior.setAttribute('aria-hidden','true');
      exterior.hidden=true;
      exterior.classList.toggle('dim-fallback',!globalThis.CSS?.supports?.('backdrop-filter','grayscale(1)'));
      map.getContainer().append(exterior);
    }
    if(!exterior)return;
    const container=map.getContainer(),selection=active?options:outside;
    const hasArea=!active||options.areaOnly||points.length>1;
    const bounds=hasArea&&selection.greyOutside&&validStudyBounds(selection.bounds)?selection.bounds:null;
    const terrain=!!map.getTerrain?.();
    // A DOM grayscale filter affects the entire canvas, including colored
    // coverage. Use the terrain-draped wash instead when the coverage is on.
    const canvasWash=terrain||coverageAboveMask;
    drawTerrainExterior(canvasWash?bounds:null);
    const clip=bounds&&!canvasWash?outsideBoundsClip(bounds,p=>map.project(p),container.clientWidth,container.clientHeight):null;
    const next=clip||'';
    if(exterior.style.clipPath!==next)exterior.style.clipPath=next;
    if(exterior.hidden!==!clip)exterior.hidden=!clip;
  }
  function clearBounds() {for(const marker of boundMarkers.values())marker.remove();boundMarkers.clear();drawExterior();draggingBounds=null;}
  function drawBounds() {
    map.getSource('study-bounds')?.setData(studyBoundsFeature(options.bounds));
    if(!options.bounds||!options.boundsEditing){for(const marker of boundMarkers.values())marker.remove();boundMarkers.clear();drawExterior();return;}
    const names={nw:'Northwest',n:'North',ne:'Northeast',e:'East',se:'Southeast',s:'South',sw:'Southwest',w:'West'};
    for(const {id,point}of studyBoundsHandles(options.bounds)) {
      if(!boundMarkers.has(id)) {
        const element=document.createElement('button');element.type='button';element.className=`study-bounds-handle handle-${id}`;
        element.setAttribute('aria-label',`${names[id]} terrain boundary. Drag or use arrow keys.`);element.title=`${names[id]} terrain boundary`;
        element.addEventListener('click',event=>event.stopPropagation());
        const marker=new Marker({element,draggable:true}).setLngLat(point).addTo(map);
        const move=(point,preview)=>{
          try{options={...options,bounds:resizeStudyBounds(options.bounds,id,point,options.requiredPoints||points)};drawBounds();onBoundsChange(options.bounds,{preview});}
          catch(error){onError(error.message);}
        };
        marker.on('dragstart',()=>{draggingBounds=id;});
        marker.on('drag',()=>{const p=marker.getLngLat();move([p.lng,p.lat],true);});
        marker.on('dragend',()=>{draggingBounds=null;const p=marker.getLngLat();move([p.lng,p.lat],false);});
        element.addEventListener('keydown',event=>{
          const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];if(!direction)return;
          event.preventDefault();event.stopPropagation();const p=map.project(marker.getLngLat()),step=event.shiftKey?50:10;
          const next=map.unproject([p.x+direction[0]*step,p.y+direction[1]*step]);move([next.lng,next.lat],false);
        });
        boundMarkers.set(id,marker);
      }
      // Repositioning the actively dragged marker interferes with MapLibre's
      // pointer origin. The border and the other seven handles can still track.
      if(id!==draggingBounds)boundMarkers.get(id).setLngLat(point);
    }
    drawExterior();
  }
  // A move event precedes the corresponding canvas frame. Update after that
  // frame is drawn so the filter cannot jump ahead of the map during a zoom.
  map.on('render',drawExterior);
  map.on('style.load',drawExterior);
  function draw() {
    if(!active)return;
    map.getSource('study-downloads')?.setData(downloadChunks(chunks));
    if(options.areaWaypoints)map.getSource('waypoints')?.setData(waypointFeatures(options.areaWaypoints));
    if(options.areaEndpoints)map.getSource('ends')?.setData(studyEndpointFeatures([options.areaEndpoints.start,options.areaEndpoints.end]));
    const source=map.getSource('study-draft'),drawParts=options.parts;
    if(!drawParts||source!==drawnDraftSource||drawParts!==drawnDraftParts) {
      source?.setData({type:'FeatureCollection',features:points.length>1?[{type:'Feature',properties:{},geometry:drawParts?{type:'MultiLineString',coordinates:drawParts.filter(p=>p.length>1)}:{type:'LineString',coordinates:points}}]:[]});
      drawnDraftSource=source;drawnDraftParts=drawParts;
    }
    drawBounds();
    for(const marker of markers)marker.remove();markers=[];
    points.forEach((point,index)=>{
      if(options.areaOnly)return;
      if(options.recording&&index!==0&&index!==points.length-1)return;
      const element=document.createElement('div'),label=draftLabel(index,points.length);
      element.className=`study-draft-marker${label==='A'||label==='B'?' endpoint-marker':''}`;element.textContent=label;element.setAttribute('aria-label',`Route point ${label}${options.picking?'; drag to move':''}`);
      element.addEventListener('click',event=>event.stopPropagation());
      const marker=new Marker({element,draggable:!!options.picking}).setLngLat(point).addTo(map);
      marker.on('dragend',()=>{const p=marker.getLngLat();onMove(index,[p.lng,p.lat]);});markers.push(marker);
    });
    map.getCanvas().style.cursor=options.picking?PICK_CURSOR:'';
  }
  async function basemap(force=false) {
    if(!active)return;
    const center=map.getCenter(),selection=++selectionRevision;
    let current;
    try{
      const next=integrated?getSource():null;
      if(!active||selection!==selectionRevision||(!force&&next===provider))return;
      provider=next;current=++revision;controller?.abort();controller=new AbortController();
      const profile=getProfile(),key=`${profile}/${next}`;let base=styles.get(key);
      if(next&&!base){
        if(loadBasemap)base=await loadBasemap([center.lng,center.lat],{profile,provider:next});
        else {
          const response=await fetch(`/styles/${profile}/${next}.json`,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
          if(!response.ok)throw new Error('Could not load the QTopo map for this area.');
          base=await response.json();
        }
        styles.set(key,base);
      }
      if(!active||current!==revision)return;
      const loaded=new Promise(resolve=>map.once('style.load',resolve));
      map.setStyle(preserveMap?composeReviewStyle(base,map.getStyle()):composeDraftStyle(base,original),{diff:true});await loaded;
      if(active&&current===revision)draw();
    }catch(error){if(active&&(current===undefined?selection===selectionRevision:current===revision)&&error.name!=='AbortError'){provider=undefined;onError(error.message);}}
  }
  map.on('moveend',()=>{if(active)void basemap();});
  return {
    setOutside(bounds,greyOutside){
      outside={bounds,greyOutside};
      const outline=map.getSource?.('boundary'),key=bounds?.join(',');
      if(outline&&(outline!==outlineSource||key!==outlineBounds)){
        outline.setData(studyBoundsFeature(bounds));outlineSource=outline;outlineBounds=key;
      }
      drawExterior();
    },
    refreshBasemap:()=>basemap(true),
    async begin(useQtopo,{preserveMap:retain=false,replacing=false}={}) {
      preserveMap=retain;integrated=useQtopo;
      // A retained map is never restored from a style snapshot. Serializing
      // every source (including loaded study GeoJSON) is disproportionately
      // expensive just to open an empty draft.
      if(!replacing){
        original=preserveMap?null:map.getStyle();
        camera={center:map.getCenter(),zoom:map.getZoom(),bearing:map.getBearing?.(),pitch:map.getPitch?.()};
      }
      const starting=++revision;
      active=true;points=[];chunks=[];options={};provider=undefined;
      drawExterior();
      if(preserveMap) {
        const draft=composeDraftStyle(null);
        const install=()=>{
          for(const [id,source]of Object.entries(draft.sources))if(!map.getSource(id))map.addSource(id,source);
          for(const layer of draft.layers)if(layer.source&&!map.getLayer(layer.id))map.addLayer(layer);
        };
        // The already displayed Automatic style includes Canada. Don't
        // trigger a redundant provider/style rebuild on the first draft pan.
        provider=getSource();
        try{install();}
        catch(error){
          if(!/style is not done loading/i.test(error.message))throw error;
          await new Promise(resolve=>map.once('style.load',resolve));
          if(!active||starting!==revision)return;
          install();
        }
        draw();return;
      }
      const loaded=new Promise(resolve=>map.once('style.load',resolve));map.setStyle(composeDraftStyle(null,original),{diff:true});await loaded;
      if(active&&starting===revision){draw();void basemap(true);}
    },
    update(value,opts){if(!opts.parts||opts.parts!==options.parts)points=value.map(p=>[...p]);options=opts;draw();if(opts.fit&&(opts.bounds||points.length>1)){const box=opts.bounds||points.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[180,90,-180,-90]);map.fitBounds([[box[0],box[1]],[box[2],box[3]]],{padding:60,maxZoom:15,duration:600});}},
    setCoverageAboveMask(value){if(coverageAboveMask!==value){coverageAboveMask=value;drawExterior();}},
    progress(job){if(Array.isArray(job?.chunks)){chunks=job.chunks;map.getSource('study-downloads')?.setData(downloadChunks(chunks));}},
    freeze(){options={...options,picking:false,boundsEditing:false};draw();},
    async end({restore=true,isCurrent=()=>true}={}) {
      coverageAboveMask=false;
      active=false;revision++;selectionRevision++;controller?.abort();for(const marker of markers)marker.remove();markers=[];clearBounds();map.getCanvas().style.cursor='';
      if(!restore)return;
      if(preserveMap){if(camera&&isCurrent())map.jumpTo(camera);return;}
      if(!original)return;
      const ending=revision,restoreCamera=camera;
      if(integrated&&loadBasemap) {
        let choice,base;
        do {
          choice=`${getProfile()}/${getSource()}`;
          try{base=await loadBasemap([restoreCamera.center.lng,restoreCamera.center.lat]);}
          catch(error){if(ending!==revision||active||!isCurrent())return;onError(error.message);break;}
          if(ending!==revision||active||!isCurrent())return;
        }while(choice!==`${getProfile()}/${getSource()}`);
        original=composeReviewStyle(base,original,{contourBounds:outside.bounds});
      }
      const loaded=new Promise(resolve=>map.once('style.load',resolve));map.setStyle(original,{diff:true});await loaded;
      if(ending===revision&&!active&&isCurrent())map.jumpTo(restoreCamera);
    },
  };
}

export function downloadChunks(chunks=[]) {
  return {type:'FeatureCollection',features:chunks.map(({id,bounds:[w,s,e,n],state})=>({type:'Feature',id,properties:{state},
    geometry:{type:'Polygon',coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]}}))};
}
