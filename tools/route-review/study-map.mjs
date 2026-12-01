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
// Put the normal QTopo map below available study terrain, excluding old route
// geometry. Preserve source-layer names while avoiding local layer/source IDs.
export function composeDraftStyle(base,review={version:8,sources:{},layers:[]}) {
  const sources={},layers=[];
  for(const [id,source]of Object.entries(base?.sources||{}))sources[`study-base-${id}`]=structuredClone(source);
  for(const original of base?.layers||[]) {
    const layer=structuredClone(original);layer.id=`study-base-${layer.id}`;
    if(layer.source)layer.source=`study-base-${layer.source}`;
    layers.push(layer);
  }
  if(!layers.some(l=>l.type==='background'))layers.unshift({id:'study-background',type:'background',paint:{'background-color':'#e5e9dc'}});
  const keep=new Set(['relief','water-fill','water-shore','contours','contour-labels']);
  for(const original of review.layers||[])if(keep.has(original.id)||original.id.startsWith('qld-context-')) {
    const layer=structuredClone(original);
    if(layer.source&&review.sources[layer.source])sources[layer.source]=structuredClone(review.sources[layer.source]);
    layers.push(layer);
  }
  sources['study-downloads']={type:'geojson',data:empty()};
  layers.push(...downloadChunkLayers());
  sources['study-draft']={type:'geojson',data:empty()};
  layers.push({id:'study-draft-halo',type:'line',source:'study-draft',paint:{'line-color':'white','line-width':5}},
    {id:'study-draft-line',type:'line',source:'study-draft',paint:{'line-color':'#007f84','line-width':2.5,'line-dasharray':[2,2]}});
  return {version:8,sources,layers,...(base?.glyphs||review.glyphs?{glyphs:base?.glyphs||review.glyphs}:{}),...(base?.sprite?{sprite:base.sprite}:{})};
}

export function createStudyMap({map,Marker,onMove,onError,providerFor=studyMapProvider}) {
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
    map.getCanvas().style.cursor=options.picking?'crosshair':'';
  }
  async function basemap(force=false) {
    if(!active)return;
    const center=map.getCenter(),selection=++selectionRevision;
    let current;
    try{
      const next=integrated?await providerFor([center.lng,center.lat]):null;
      if(!active||selection!==selectionRevision||(!force&&next===provider))return;
      provider=next;current=++revision;controller?.abort();controller=new AbortController();
      let base=styles.get(next);
      if(next&&!base){
        const response=await fetch(`/styles/readable/${next}.json`,{signal:controller.signal});
        if(!response.ok)throw new Error('Could not load the QTopo map for this area.');
        base=await response.json();styles.set(next,base);
      }
      if(!active||current!==revision)return;
      const loaded=new Promise(resolve=>map.once('style.load',resolve));
      map.setStyle(composeDraftStyle(base,original),{diff:false});await loaded;
      if(active&&current===revision)draw();
    }catch(error){if(active&&(current===undefined?selection===selectionRevision:current===revision)&&error.name!=='AbortError'){provider=undefined;onError(error.message);}}
  }
  map.on('moveend',()=>{if(active)void basemap();});
  return {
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
