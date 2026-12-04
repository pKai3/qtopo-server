import {routingSettings} from './routing-config.mjs';
import {heatmapProcessingForSource} from './heatmap-options.mjs';

export const ROUTING_MODES=Object.freeze([
  {id:'terrain',label:'Terrain only',useTrails:false,useHeatmap:false},
  {id:'trails',label:'Trails',useTrails:true,useHeatmap:false},
  {id:'strava',label:'Strava',useTrails:false,useHeatmap:true},
  {id:'both',label:'Both',useTrails:true,useHeatmap:true},
]);
export function routingMode(settings) {
  return ROUTING_MODES.find(m=>m.useTrails===(settings.useTrails!==false)&&m.useHeatmap===(settings.useHeatmap===true));
}
export function withRoutingMode(settings,id) {
  const mode=ROUTING_MODES.find(m=>m.id===id);
  if(!mode)throw new Error('Unknown routing mode');
  return routingSettings({...settings,useTrails:mode.useTrails,useHeatmap:mode.useHeatmap});
}
export function routingOverlaySettings(overlays,settings) {
  return {...overlays,heatmap:settings.useHeatmap===true,heatmapSource:settings.heatmapSource,heatmapRevision:settings.heatmapRevision,heatmapActivity:settings.heatmapActivity,heatmapView:heatmapProcessingForSource(settings.heatmapSource,settings.heatmapProcessing??'processed')};
}
// Disabled sources never cross the worker boundary, even if already downloaded.
export function routingPreferenceData(data,settings={}) {
  return {intermittentWater:settings.useIntermittentWater!==false?data.intermittentWater:null,streams:settings.useStreamCrossings===true?data.streams:null,trails:settings.useTrails!==false?data.trails:null,heatmap:settings.useHeatmap===true?data.heatmap:null,
    vegetation:settings.useVegetation===true?data.vegetation:null,
    glaciers:settings.useGlaciers===true||settings.useCopernicusWater===true?data.glaciers:null,
    copernicus:settings.useCopernicusWater===true||settings.useCopernicusVegetation===true||settings.useCopernicusSnow===true?data.copernicus:null};
}
