import {reliefTileURL,refreshReliefTiles} from './relief-refresh.mjs';
import {heatmapURL,overlaySettings,LIGHT_HILLSHADE_TILE} from './heatmap-options.mjs';
import {RASTER_LABEL_LAYER} from './raster-preview.mjs';
import {MAPTERHORN_DEM} from './map-terrain.mjs';
import vectorHillshade from './vector-hillshade.json' with {type:'json'};
export const isBasemap=profile=>!profile?.rasterReady&&!profile?.overlay&&!profile?.id?.startsWith('hillshade');
export const hillshadeProfile=mode=>mode==='compute'?'hillshade-overlay':null;
export const LIGHT_HILLSHADE={type:'raster',tiles:[LIGHT_HILLSHADE_TILE],tileSize:256,maxzoom:15,
  attribution:'Hillshade: Esri, Vantor, Airbus DS, USGS, NGA, NASA, CGIAR, N Robinson, NCEAS, NLS, OS, NMA, Geodatastyrelsen, Rijkswaterstaat, GSA, Geoland, FEMA, Intermap and the GIS user community'};
export function createMapOverlays(map) {
  let active=null,provider=null,revision=0,dataset=null,profiles=[],heatmapSources=[],settings=overlaySettings(),dirty=false;
  const requested=new Map();
  function remove(id){if(id==='qtopo-relief')requested.clear();if(map.getLayer(id))map.removeLayer(id);if(map.getSource(id))map.removeSource(id);}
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
      heatmapSources=value.heatmapSources||heatmapSources;
      const id=hillshadeProfile(settings.hillshade),next=profiles.find(p=>p.id===id),selected=settings.provider==='nsw-topo'?'nsw':settings.provider;
      const nextDataset=next?.computed?.[selected]||next?.relief?.[selected],request=++revision;
      // A full style replacement has no public style until its JSON is
      // installed. Camera events and background polls can arrive in that gap;
      // retain their preferences for the caller's next style.load update.
      const style=map.getStyle();if(!style)return;
      const rasterLabels=map.getLayer(RASTER_LABEL_LAYER)?.id;
      const combined=style.metadata?.['qtopo:combined']||style.layers.some(l=>l.id.endsWith('auto-background'));
      const before=settings.beforeId||rasterLabels||style?.layers.find(l=>combined?l.type==='symbol':!['background','fill','raster'].includes(l.type))?.id;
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
      if(settings.hillshade!=='light')remove('world-hillshade');
      else {
        if(!map.getSource('world-hillshade')){map.addSource('world-hillshade',structuredClone(LIGHT_HILLSHADE));map.addLayer({id:'world-hillshade',type:'raster',source:'world-hillshade',paint:{'raster-opacity':settings.hillshadeOpacity,'raster-fade-duration':0}},before);}
        map.setPaintProperty('world-hillshade','raster-opacity',settings.hillshadeOpacity);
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
      const terrainShade='mapterhorn-hillshade';
      if(settings.hillshade!=='mapterhorn')remove(terrainShade);
      else {
        if(!map.getSource(terrainShade)) {
          // Keep the hillshade's cached shaded tiles separate from 3D terrain.
          // Above the DEM maxzoom MapLibre scales those tiles, adding no detail.
          map.addSource(terrainShade,structuredClone(MAPTERHORN_DEM));
          map.addLayer({id:terrainShade,type:'hillshade',source:terrainShade,
            paint:{'hillshade-illumination-anchor':'map','hillshade-exaggeration':0.5}},before);
        }
        // Match the Raster control: Mapterhorn's former 40% is now 70%.
        const alpha=Number((settings.hillshadeOpacity*(0.4/0.7)).toFixed(6));
        map.setPaintProperty(terrainShade,'hillshade-shadow-color',`rgba(0,0,0,${alpha})`);
        map.setPaintProperty(terrainShade,'hillshade-highlight-color',`rgba(255,255,255,${alpha})`);
        map.setPaintProperty(terrainShade,'hillshade-accent-color',`rgba(0,0,0,${alpha})`);
      }
      const heatURL=heatmapURL(settings.heatmapActivity,settings.heatmapColor,settings.heatmapSource,settings.heatmapRevision);
      const heatSource=heatmapSources.find(source=>source.id===settings.heatmapSource);
      const layers=map.getStyle()?.layers||[];
      const heatBefore=layers.find(l=>l.type==='symbol'||l.id===settings.heatmapBeforeId||l.id===rasterLabels)?.id;
      if(!settings.heatmap)remove('strava-heatmap');
      else if(map.getSource('strava-heatmap')&&map.getStyle().sources['strava-heatmap']?.tiles?.[0]!==heatURL)remove('strava-heatmap');
      if(settings.heatmap&&!map.getSource('strava-heatmap')) {
        map.addSource('strava-heatmap',{type:'raster',tiles:[heatURL],tileSize:heatSource?.tileSize||512,maxzoom:heatSource?.maxzoom??15,attribution:heatSource?.attribution||(settings.heatmapSource==='global'?'Strava Global Heatmap':'Strava personal heatmap')});
        map.addLayer({id:'strava-heatmap',type:'raster',source:'strava-heatmap',paint:{'raster-opacity':settings.heatmapOpacity,'raster-fade-duration':0}},heatBefore);
      }
      if(map.getLayer('strava-heatmap')){map.setPaintProperty('strava-heatmap','raster-opacity',settings.heatmapOpacity);map.moveLayer?.('strava-heatmap',heatBefore);}
    },
  };
}
