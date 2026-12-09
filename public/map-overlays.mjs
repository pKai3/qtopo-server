import {reliefTileURL,refreshReliefTiles} from './relief-refresh.mjs';
import {heatmapURL,overlaySettings,satelliteTileURLs,LIGHT_HILLSHADE_TILE} from './heatmap-options.mjs';
import {isRasterLabelLayer} from './raster-preview.mjs';
import {MAPTERHORN_DEM,GLO30_HILLSHADE_SOURCE,mapterhornHillshadePaint,SMOOTH_MAPTERHORN_PROTOCOL,SMOOTH_MAPTERHORN_ZOOM} from './map-terrain.mjs';
import {createSatelliteAcquisition} from './satellite-acquisition.mjs';
import {createFallbackLabels,FALLBACK_LABEL_LAYER} from './satellite-fallback-labels.mjs';
import vectorHillshade from './vector-hillshade.json' with {type:'json'};
const HILLSHADE_LAYERS=new Set(['qtopo-relief','world-hillshade','glo30-hillshade','global-vector-hillshade','mapterhorn-hillshade','mapterhorn-smooth-hillshade']);
function hillshadeAnchor(style,preferred) {
  const combined=style.metadata?.['qtopo:combined']||style.layers.some(layer=>layer.id.endsWith('auto-background'));
  return style.layers.find(layer=>!HILLSHADE_LAYERS.has(layer.id)&&(
    layer.id===preferred||layer.type==='symbol'||isRasterLabelLayer(layer)
    ||(!combined&&!['background','fill','raster','hillshade'].includes(layer.type))))?.id;
}
export const isBasemap=profile=>!profile?.rasterReady&&!profile?.overlay&&!profile?.id?.startsWith('hillshade');
export const hillshadeProfile=mode=>mode==='compute'?'hillshade-overlay':null;
export const LIGHT_HILLSHADE={type:'raster',tiles:[LIGHT_HILLSHADE_TILE],tileSize:256,maxzoom:15,
  attribution:'Hillshade: Esri, Vantor, Airbus DS, USGS, NGA, NASA, CGIAR, N Robinson, NCEAS, NLS, OS, NMA, Geodatastyrelsen, Rijkswaterstaat, GSA, Geoland, FEMA, Intermap and the GIS user community'};
const QUICK_HILLSHADE_IDS={glo30:'glo30-hillshade',light:'world-hillshade',mapterhorn:'mapterhorn-hillshade','mapterhorn-smooth':'mapterhorn-smooth-hillshade'};
function imageryHillshade(mode,opacity) {
  const id=QUICK_HILLSHADE_IDS[mode];
  if(id==='glo30-hillshade')return {source:structuredClone(GLO30_HILLSHADE_SOURCE),
    layer:{id,type:'raster',source:id,minzoom:GLO30_HILLSHADE_SOURCE.minzoom,paint:{'raster-opacity':opacity,'raster-fade-duration':0}}};
  if(id==='world-hillshade')return {source:structuredClone(LIGHT_HILLSHADE),layer:{id,type:'raster',source:id,
    paint:{'raster-opacity':opacity,'raster-fade-duration':0}}};
  if(id==='mapterhorn-smooth-hillshade')return {source:{...structuredClone(MAPTERHORN_DEM),
    maxzoom:SMOOTH_MAPTERHORN_ZOOM,tiles:[SMOOTH_MAPTERHORN_PROTOCOL+'://{z}/{x}/{y}.webp']},
    layer:{id,type:'hillshade',source:id,paint:mapterhornHillshadePaint(opacity)}};
  if(id==='mapterhorn-hillshade')return {source:structuredClone(MAPTERHORN_DEM),
    layer:{id,type:'hillshade',source:id,paint:mapterhornHillshadePaint(opacity)}};
}

// Start tiles with the raster style, ahead of its separate rendered labels.
// Otherwise the imagery request queue can already be full of PNG renders.
export function withRasterHillshade(style,value) {
  const shade=imageryHillshade(value.hillshade,value.hillshadeOpacity);
  if(!shade||!style?.layers?.some(layer=>layer.type==='raster'&&
    ['topographic-map','study-base-topographic-map'].includes(layer.id))||style.sources[shade.layer.id])return style;
  const sources={};
  for(const [id,source]of Object.entries(style.sources)) {
    if(id==='topo-labels'||id==='study-base-topo-labels')sources[shade.layer.id]=shade.source;
    sources[id]=source;
  }
  sources[shade.layer.id]=shade.source;
  const before=hillshadeAnchor(style);
  const layers=[...style.layers];
  layers.splice(before?layers.findIndex(layer=>layer.id===before):layers.length,0,shade.layer);
  return {...style,sources,layers};
}
// Capabilities discovery can finish after the first catalog response. Only
// those installations poll; ordinary/unconfigured maps make no extra requests.
export function watchSatelliteSources(sources,{onSources=()=>{},fetchCatalog=async()=>{
  const response=await fetch('/api/providers',{signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('Could not refresh satellite imagery sources');return response.json();
},schedule=setTimeout,cancel=clearTimeout,interval=2000}={}) {
  let timer,stopped=false,failures=0;
  const pending=()=>sources?.some(source=>source.pending);
  async function refresh() {
    try {
      const catalog=await fetchCatalog();if(stopped)return;
      sources=catalog.satelliteSources||[];failures=0;onSources(sources);
    }catch {
      if(stopped)return;failures++;
      if(failures===3){sources=sources.map(source=>source.pending?{...source,pending:false,refreshFailed:true,setupHint:'Copernicus layers could not load. Refresh the layer list or reload the page to retry.'}:source);onSources(sources);}
    }
    if(!stopped&&pending()&&failures<3)timer=schedule(refresh,interval);
  }
  if(pending())timer=schedule(refresh,interval);
  return {stop(){stopped=true;if(timer!==undefined)cancel(timer);}};
}
export function createHeatmapRecovery(map,{onStatus=()=>{},schedule=setTimeout,cancel=clearTimeout,delays=[1000,3000]}={}) {
  const id='strava-heatmap',failed=new Set();
  let source=null,tiles='',timer,generation=0,retries=0,warning=false,disposed=false;
  const tileKey=event=>event.tile?.tileID?.key??event.coord?.key??'source';
  const current=event=>!disposed&&source&&map.getSource(id)===source&&event.sourceId===id
    &&(!event.source?.tiles||JSON.stringify(event.source.tiles)===tiles);
  function stop(){generation++;if(timer!==undefined)cancel(timer);timer=undefined;}
  function emit(message=''){warning=!!message;onStatus(message);}
  function error(event) {
    if(!current(event))return;
    failed.add(tileKey(event));
    const status=event.error?.status,permanent=status>=400&&status<500&&![408,429].includes(status);
    if(permanent){stop();retries=delays.length;emit('Strava overlay could not load. Check the selected heatmap source.');return;}
    if(retries>=delays.length||!map.refreshTiles){emit('Strava overlay could not load. Switch it off and on to retry.');return;}
    emit('Strava overlay interrupted. Retrying…');
    if(timer!==undefined)return;
    const request=generation;
    timer=schedule(()=>{
      timer=undefined;if(request!==generation||!source||map.getSource(id)!==source)return;
      retries++;failed.clear();
      try{map.refreshTiles(id);}catch{error({sourceId:id,error:{}});}
    },delays[retries]);
  }
  function loaded(event) {
    if(!current(event)||event.sourceDataType!=='content'||event.tile?.state==='errored')return;
    failed.delete(tileKey(event));failed.delete('source');
    if(warning&&!failed.size&&event.isSourceLoaded){stop();retries=0;emit();}
  }
  const style=()=>{if(source&&map.getSource(id)!==source)api.update(null);};
  const api={
    update(next) {
      if(next===source)return;stop();source=next;tiles=JSON.stringify(next?.serialize?.().tiles||next?.tiles||[]);
      retries=0;failed.clear();if(warning)emit();
    },
    dispose(){disposed=true;stop();map.off?.('error',error);map.off?.('sourcedata',loaded);map.off?.('styledata',style);map.off?.('remove',api.dispose);},
  };
  map.on?.('error',error);map.on?.('sourcedata',loaded);map.on?.('styledata',style);map.on?.('remove',api.dispose);
  return api;
}
// Keep the live style and its sources intact. Hiding their presentation also
// works in 3D, where draped imagery cannot reliably overdraw labels or lines.
function createImageryIsolation(map,satelliteId) {
  const saved=new Map();
  let active=false,pending=false;
  const container=map.getContainer?.();
  function sync() {
    if(!active||!map.getLayer(satelliteId)||!map.setLayoutProperty)return;
    const ids=map.getLayersOrder?.()||map.getStyle()?.layers.map(layer=>layer.id)||[];
    for(const [id,layer]of saved)if(map.getLayer(id)!==layer)saved.delete(id);
    for(const id of ids) {
      const layer=map.getLayer(id);
      if(!layer||id===satelliteId||id===FALLBACK_LABEL_LAYER||layer.type==='background'||map.getLayoutProperty(id,'visibility')==='none')continue;
      saved.set(id,layer);
      map.setLayoutProperty(id,'visibility','none');
    }
  }
  const handleStyle=()=>{if(!active||pending)return;pending=true;queueMicrotask(()=>{pending=false;sync();});};
  map.on?.('styledata',handleStyle);
  map.on?.('remove',()=>{active=false;saved.clear();map.off?.('styledata',handleStyle);container?.classList.remove('satellite-imagery-only');});
  return enabled=>{
    active=enabled;
    container?.classList.toggle('satellite-imagery-only',enabled);
    if(enabled)sync();
    else {
      for(const [id,layer]of saved)if(map.getLayer(id)===layer&&map.getLayoutProperty(id,'visibility')==='none')map.setLayoutProperty(id,'visibility','visible');
      saved.clear();
    }
  };
}
export function createMapOverlays(map,{onSatelliteAcquisition,onHeatmapStatus,browserRegional}={}) {
  let active=null,provider=null,revision=0,dataset=null,profiles=[],heatmapSources=[],satelliteSources=[],satelliteOrder=null,satelliteStackKey='',settings=overlaySettings(),dirty=false;
  const requested=new Map(),isolateImagery=createImageryIsolation(map,'satellite-imagery');
  const acquisition=onSatelliteAcquisition?createSatelliteAcquisition(map,{onChange:onSatelliteAcquisition}):null;
  const heatmapRecovery=createHeatmapRecovery(map,{onStatus:onHeatmapStatus});
  const fallbackLabels=createFallbackLabels(map);
  function remove(id){if(id==='qtopo-relief')requested.clear();if(id==='strava-heatmap')heatmapRecovery.update(null);if(map.getLayer(id))map.removeLayer(id);if(map.getSource(id))map.removeSource(id);}
  function updateSatellite() {
    const id='satellite-imagery',style=map.getStyle(),selected=satelliteSources.find(source=>source.id===settings.satellite),tiles=satelliteTileURLs(selected,settings);
    const rasterTiles=browserRegional&&selected?.id==='best-regional'&&settings.worldFallback&&settings.regionalCompute&&selected.browserProcessing?browserRegional(tiles):tiles;
    // A replacement style has its own layer order. Never restore the preceding
    // study's order into a new basemap.
    if(!map.getLayer(id)){satelliteOrder=null;satelliteStackKey='';}
    if(!tiles.length) {
      remove(FALLBACK_LABEL_LAYER);fallbackLabels.update('',false);
      isolateImagery(false);
      remove(id);
      const known=new Set(satelliteOrder||[]);
      let before=satelliteOrder?map.getStyle().layers.find(layer=>!known.has(layer.id))?.id:undefined;
      for(const layerId of (satelliteOrder||[]).toReversed())if(map.getLayer(layerId)){map.moveLayer?.(layerId,before);before=layerId;}
      satelliteOrder=null;satelliteStackKey='';return;
    }
    const source={type:'raster',tiles:rasterTiles,tileSize:selected.tileSize||256,
      minzoom:selected.minzoom??0,maxzoom:selected.id==='world-imagery'?Math.min(selected.maxzoom??17,17):selected.maxzoom??18,attribution:selected.attribution||selected.label};
    const previous=style.sources[id];
    satelliteOrder||=style.layers.filter(layer=>layer.id!==id&&layer.id!==FALLBACK_LABEL_LAYER).map(layer=>layer.id);
    if(previous&&JSON.stringify(previous)!==JSON.stringify(source))remove(id);
    if(!map.getSource(id)) {
      map.addSource(id,source);
      map.addLayer({id,type:'raster',source:id,paint:{'raster-opacity':settings.satelliteOpacity,'raster-fade-duration':0}});
    }
    const pure=settings.satelliteView==='imagery';
    map.setPaintProperty(id,'raster-opacity',pure?1:settings.satelliteOpacity);
    isolateImagery(pure);
    const labelUrl=selected.id==='best-regional'?selected.fallbackLabelUrl:'';
    const showLabels=!!labelUrl&&settings.worldFallback&&settings.fallbackLabels;
    if(!labelUrl)remove(FALLBACK_LABEL_LAYER);
    else if(showLabels&&!map.getLayer(FALLBACK_LABEL_LAYER)){
      map.addSource(FALLBACK_LABEL_LAYER,{type:'geojson',data:{type:'FeatureCollection',features:[]}});
      const font=style.layers.find(layer=>layer.type==='symbol'&&Array.isArray(layer.layout?.['text-font'])&&
        layer.layout['text-font'].every(item=>typeof item==='string'))?.layout['text-font'];
      map.addLayer({id:FALLBACK_LABEL_LAYER,type:'symbol',source:FALLBACK_LABEL_LAYER,
        layout:{'text-field':['get','caption'],'text-size':11,'text-font':font||['Open Sans Regular','Arial Unicode MS Regular'],
          'text-padding':8,'text-ignore-placement':true},
        paint:{'text-color':'#ffda91','text-halo-color':'#10181c','text-halo-width':1.5}});
    }
    if(map.getLayer(FALLBACK_LABEL_LAYER)&&map.getLayoutProperty?.(FALLBACK_LABEL_LAYER,'visibility')!==(showLabels?'visible':'none'))
      map.setLayoutProperty?.(FALLBACK_LABEL_LAYER,'visibility',showLabels?'visible':'none');
    fallbackLabels.update(labelUrl,showLabels);
    // Regional styles interleave land fills and lines. Place imagery over all
    // land/shading, then lift the foreground in its original relative order.
    // This keeps contours, roads, labels, study markers and routes legible.
    const currentLayers=map.getStyle().layers,stackKey=currentLayers.filter(layer=>!['strava-heatmap','strava-processed',FALLBACK_LABEL_LAYER].includes(layer.id)).map(layer=>layer.id).join('\n');
    if(stackKey===satelliteStackKey)return;
    const foreground=currentLayers.filter(layer=>['line','symbol','circle','fill-extrusion'].includes(layer.type)
      ||layer.id.startsWith('routing-evidence-')||['water-fill','water-shore'].includes(layer.id)
      ||layer.id==='strava-processed'||isRasterLabelLayer(layer)||layer.type==='fill'&&layer.source!=='water'&&map.getSource(layer.source)?.type==='geojson');
    map.moveLayer?.(id);
    for(const layer of foreground)map.moveLayer?.(layer.id);
    satelliteStackKey=map.getStyle().layers.filter(layer=>!['strava-heatmap','strava-processed',FALLBACK_LABEL_LAYER].includes(layer.id)).map(layer=>layer.id).join('\n');
  }
  return {
    transform:url=>{
      const next=reliefTileURL(url,{...active?.relief,...active?.computed},globalThis.location?.origin||'http://localhost');
      const match=/\/overlays\/hillshade\/compute-v1\/[^/]+\/(\d+)\/(\d+)\/(\d+)\.png/.exec(next);
      if(match){const [z,x,y]=match.slice(1).map(Number),key=`${z}/${x}/${y}`;requested.delete(key);requested.set(key,{z,x,y});if(requested.size>512)requested.delete(requested.keys().next().value);}
      return next;
    },
    profile:()=>active,
    provider:()=>provider,
    moved(){if(dirty&&map.getSource('qtopo-relief')){map.refreshTiles('qtopo-relief');dirty=false;}},
    async update(value={}) {
      settings={...settings,...value,...overlaySettings({...settings,...value})};profiles=value.profiles||profiles;
      if(!settings.heatmap)heatmapRecovery.update(null);
      heatmapSources=value.heatmapSources||heatmapSources;
      satelliteSources=value.satelliteSources||satelliteSources;
      const id=hillshadeProfile(settings.hillshade),next=profiles.find(p=>p.id===id),selected=settings.provider==='nsw-topo'?'nsw':settings.provider;
      const nextDataset=next?.computed?.[selected]||next?.relief?.[selected],request=++revision;
      // A full style replacement has no public style until its JSON is
      // installed. Camera events and background polls can arrive in that gap;
      // retain their preferences for the caller's next style.load update.
      const style=map.getStyle();if(!style)return;
      const before=hillshadeAnchor(style,settings.beforeId);
      if(!id||!nextDataset){remove('qtopo-relief');active=null;dataset=null;provider=null;dirty=false;}
      else if(!map.getSource('qtopo-relief')||active?.id!==id||provider!==selected) {
        remove('qtopo-relief');active=next;dataset=nextDataset;provider=selected;dirty=false;
        map.addSource('qtopo-relief',{type:'raster',tiles:[nextDataset.tiles],tileSize:256,bounds:nextDataset.bounds,minzoom:nextDataset.minzoom,maxzoom:nextDataset.maxzoom,attribution:nextDataset.attribution});
        map.addLayer({id:'qtopo-relief',type:'raster',source:'qtopo-relief',paint:{'raster-opacity':settings.hillshadeOpacity,'raster-fade-duration':0}},before);
      } else {
        const previous=dataset;active=next;
        if(previous?.revision!==nextDataset.revision){dirty=true;await refreshReliefTiles({map,provider:selected,before:previous,after:nextDataset,requested:[...requested.values()],isCurrent:()=>request===revision});}
        // Keep the last applied snapshot until refresh completes. If a newer
        // poll overtakes this one, its change range must include these tiles.
        if(request===revision)dataset=nextDataset;
      }
      if(request!==revision||!map.getStyle())return;
      if(map.getLayer('qtopo-relief'))map.setPaintProperty('qtopo-relief','raster-opacity',settings.hillshadeOpacity);
      for(const [mode,id] of Object.entries(QUICK_HILLSHADE_IDS)) {
        if(settings.hillshade!==mode){remove(id);continue;}
        const {source,layer}=imageryHillshade(mode,settings.hillshadeOpacity);
        if(!map.getSource(id)){map.addSource(id,source);map.addLayer(layer,before);}
        else for(const [key,value]of Object.entries(layer.paint))map.setPaintProperty(id,key,value);
      }
      const vectorId='global-vector-hillshade';
      if(settings.hillshade!=='global-vector')remove(vectorId);
      else {
        if(!map.getSource(vectorId)) {
          map.addSource(vectorId,structuredClone(vectorHillshade.sources[vectorId]));
          map.addLayer(structuredClone(vectorHillshade.layers[0]),before);
        }
        map.setPaintProperty(vectorId,'fill-opacity',['*',settings.hillshadeOpacity,structuredClone(vectorHillshade.layers[0].paint['fill-opacity'])]);
      }
      updateSatellite();
      // A style change or satellite restore can insert labels after shading
      // was installed. Repair only inversions; don't restack on every pan.
      const currentStyle=map.getStyle(),anchor=hillshadeAnchor(currentStyle,settings.beforeId);
      if(anchor){
        const layers=currentStyle.layers;
        for(const layer of layers.slice(layers.findIndex(l=>l.id===anchor)+1))
          if(HILLSHADE_LAYERS.has(layer.id))map.moveLayer?.(layer.id,anchor);
      }
      acquisition?.update(settings.satellite==='copernicus'?map.getStyle()?.sources['satellite-imagery']:null);
      const heatURL=heatmapURL(settings.heatmapActivity,settings.heatmapColor,settings.heatmapSource,settings.heatmapRevision);
      const heatSource=heatmapSources.find(source=>source.id===settings.heatmapSource);
      const layers=map.getStyle()?.layers||[];
      const heatBefore=layers.find(l=>l.type==='symbol'||l.id===settings.heatmapBeforeId||isRasterLabelLayer(l))?.id;
      if(!settings.heatmap)remove('strava-heatmap');
      else if(map.getSource('strava-heatmap')&&map.getStyle().sources['strava-heatmap']?.tiles?.[0]!==heatURL)remove('strava-heatmap');
      if(settings.heatmap&&!map.getSource('strava-heatmap')) {
        map.addSource('strava-heatmap',{type:'raster',tiles:[heatURL],tileSize:heatSource?.tileSize||512,maxzoom:heatSource?.maxzoom??15,attribution:heatSource?.attribution||(settings.heatmapSource==='global'?'Strava Global Heatmap':'Strava personal heatmap')});
        map.addLayer({id:'strava-heatmap',type:'raster',source:'strava-heatmap',paint:{'raster-opacity':settings.heatmapOpacity,'raster-fade-duration':0}},heatBefore);
      }
      if(map.getLayer('strava-heatmap')){map.setPaintProperty('strava-heatmap','raster-opacity',settings.heatmapOpacity);map.moveLayer?.('strava-heatmap',heatBefore);}
      heatmapRecovery.update(settings.heatmap?map.getSource('strava-heatmap'):null);
    },
  };
}
