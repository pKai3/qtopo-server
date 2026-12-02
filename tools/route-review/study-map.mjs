import { draftLabel } from './study-draft.mjs';

const empty=()=>({type:'FeatureCollection',features:[]});
export function downloadChunkLayers() {
  const color=['match',['get','state'],'ready','#318958','downloading','#168eaf','unavailable','#b78b32','error','#ba573b','#87928b'];
  return [{id:'study-download-fill',type:'fill',source:'study-downloads',paint:{'fill-color':color,'fill-opacity':.14}},
    {id:'study-download-outline',type:'line',source:'study-downloads',paint:{'line-color':color,'line-width':1,'line-opacity':.7}}];
}
export function studyMapProvider([lng,lat]) {
  if(lng>=138&&lng<=155&&lat>=-29.2&&lat<=-9)return 'qld';
  if(lng>=140.9&&lng<=154&&lat>=-37.6&&lat<=-28.15)return 'nsw';
  return null;
}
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
          sources[id]||={...structuredClone(source),tiles:source.tiles.map(url=>url+(url.includes('?')?'&':'?')+'excludeContours='+contourBounds.join(','))};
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
  let insert=baseLayers.findIndex(l=>l.type==='line'||l.type==='symbol'||l.type==='circle');
  if(insert<0)insert=baseLayers.length;
  const layers=[...baseLayers.slice(0,insert),...terrain,...baseLayers.slice(insert),...overlays];
  if(!layers.some(l=>l.type==='background'))layers.unshift({id:'study-background',type:'background',paint:{'background-color':'#e5e9dc'}});
  return {version:8,sources,layers,...(base?.glyphs||review.glyphs?{glyphs:base?.glyphs||review.glyphs}:{}),...(base?.sprite||review.sprite?{sprite:base?.sprite||review.sprite}:{})};
}
// Replace contours only inside the prepared crop. Boundary-crossing lines are
// clipped by the tile proxy, so their outside portions and labels remain visible.
export function syncStudyContours(map, localVisible) {
  const layers=map.getStyle().layers;
  const outsideIds=new Set(layers.filter(l=>l.metadata?.['qtopo:outside-contour']).map(l=>l.id));
  for(const layer of layers)if(layer.metadata?.['qtopo:study-contour']) {
    // MapLibre retains an existing layer's metadata during a style diff. The
    // loading basemap predates the clipped copy, so test the actual paired
    // layer instead of the old has-outside-contours metadata flag.
    const m=layer.metadata,visible=m['qtopo:outside-contour']?localVisible:!localVisible||!outsideIds.has(layer.id+'-outside-study');
    map.setLayoutProperty(layer.id,'visibility',visible?m['qtopo:base-visibility']:'none');
  }
}
export function composeDraftStyle(base,review={version:8,sources:{},layers:[]}) {
  const keep=new Set(['relief','water-fill','water-shore','contours','contour-labels']);
  const result=composeReviewStyle(base,{...review,layers:(review.layers||[]).filter(l=>keep.has(l.id)||l.id.startsWith('study-base-'))});
  result.sources['study-downloads']={type:'geojson',data:empty()};
  result.layers.push(...downloadChunkLayers());
  result.sources['study-draft']={type:'geojson',data:empty()};
  result.layers.push({id:'study-draft-halo',type:'line',source:'study-draft',paint:{'line-color':'white','line-width':5}},
    {id:'study-draft-line',type:'line',source:'study-draft',paint:{'line-color':'#007f84','line-width':2.5,'line-dasharray':[2,2]}});
  return result;
}
// White halo plus a dark inner cross stays visible over both contours and shade.
const cursorSvg='<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36"><g fill="none" stroke-linecap="round"><path d="M18 2v10m0 12v10M2 18h10m12 0h10" stroke="white" stroke-width="5"/><path d="M18 2v10m0 12v10M2 18h10m12 0h10" stroke="#102d24" stroke-width="2"/><circle cx="18" cy="18" r="2" stroke="white" stroke-width="3"/><circle cx="18" cy="18" r="1" stroke="#102d24" stroke-width="2"/></g></svg>';
export const PICK_CURSOR=`url("data:image/svg+xml,${encodeURIComponent(cursorSvg)}") 18 18, crosshair`;

export function createStudyMap({map,Marker,onMove,onError,providerFor=studyMapProvider,getProfile=()=>'readable'}) {
  let active=false,integrated=false,original,camera,provider,revision=0,selectionRevision=0,controller,points=[],markers=[],options={},chunks=[];
  const styles=new Map();
  function draw() {
    if(!active)return;
    map.getSource('study-downloads')?.setData(downloadChunks(chunks));
    map.getSource('study-draft')?.setData({type:'FeatureCollection',features:points.length>1?[{type:'Feature',properties:{},geometry:options.parts?{type:'MultiLineString',coordinates:options.parts.filter(p=>p.length>1)}:{type:'LineString',coordinates:points}}]:[]});
    for(const marker of markers)marker.remove();markers=[];
    points.forEach((point,index)=>{
      if(options.recording&&index!==0&&index!==points.length-1)return;
      const element=document.createElement('div'),label=draftLabel(index,points.length);
      element.className='study-draft-marker';element.textContent=label;element.setAttribute('aria-label',`Route point ${label}${options.picking?'; drag to move':''}`);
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
      const next=integrated?await providerFor([center.lng,center.lat]):null;
      if(!active||selection!==selectionRevision||(!force&&next===provider))return;
      provider=next;current=++revision;controller?.abort();controller=new AbortController();
      const profile=getProfile(),key=`${profile}/${next}`;let base=styles.get(key);
      if(next&&!base){
        const response=await fetch(`/styles/${profile}/${next}.json`,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
        if(!response.ok)throw new Error('Could not load the QTopo map for this area.');
        base=await response.json();styles.set(key,base);
      }
      if(!active||current!==revision)return;
      const loaded=new Promise(resolve=>map.once('style.load',resolve));
      map.setStyle(composeDraftStyle(base,original),{diff:false});await loaded;
      if(active&&current===revision)draw();
    }catch(error){if(active&&(current===undefined?selection===selectionRevision:current===revision)&&error.name!=='AbortError'){provider=undefined;onError(error.message);}}
  }
  map.on('moveend',()=>{if(active)void basemap();});
  return {
    refreshBasemap:()=>basemap(true),
    async begin(useQtopo) {
      integrated=useQtopo;original=map.getStyle();camera={center:map.getCenter(),zoom:map.getZoom()};active=true;points=[];chunks=[];provider=undefined;
      const loaded=new Promise(resolve=>map.once('style.load',resolve));map.setStyle(composeDraftStyle(null,original),{diff:false});await loaded;
      draw();void basemap(true);
    },
    update(value,opts){points=value.map(p=>[...p]);options=opts;draw();if(opts.fit&&points.length>1){const box=points.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[180,90,-180,-90]);map.fitBounds([[box[0],box[1]],[box[2],box[3]]],{padding:60,maxZoom:15});}},
    progress(job){if(Array.isArray(job?.chunks)){chunks=job.chunks;map.getSource('study-downloads')?.setData(downloadChunks(chunks));}},
    freeze(){options={...options,picking:false};draw();},
    async end({restore=true}={}) {
      active=false;revision++;selectionRevision++;controller?.abort();for(const marker of markers)marker.remove();markers=[];map.getCanvas().style.cursor='';
      if(!original||!restore)return;
      const loaded=new Promise(resolve=>map.once('style.load',resolve));map.setStyle(original,{diff:false});await loaded;map.jumpTo(camera);
    },
  };
}

export function downloadChunks(chunks=[]) {
  return {type:'FeatureCollection',features:chunks.map(({id,bounds:[w,s,e,n],state})=>({type:'Feature',id,properties:{state},
    geometry:{type:'Polygon',coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]}}))};
}
