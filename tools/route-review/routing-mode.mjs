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
  const heatmapView=settings.heatmapSource==='global-v20'?(overlays.heatmapView==='processed'?'processed':'original'):heatmapProcessingForSource(settings.heatmapSource,settings.heatmapProcessing??'processed');
  return {...overlays,heatmap:settings.useHeatmap===true,heatmapSource:settings.heatmapSource,heatmapRevision:settings.heatmapRevision,heatmapActivity:settings.heatmapActivity,heatmapView};
}
export function visibleRoutingHeatmap(overlays,routing,mode) {
  if(mode==='map'||routing?.useHeatmap!==true)return overlays;
  const desired=routingOverlaySettings(overlays,routing);
  // The active route may not rely on invisible evidence, including a
  // previously saved opacity of zero.
  desired.heatmapOpacity=overlays.heatmapOpacity===0 ? .05 : overlays.heatmapOpacity;
  return desired;
}
export function routingTrailRequest(settings={}) {
  const roadExclusion=settings.useHeatmap===true&&settings.heatmapExcludeRoads===true;
  const includeRoads=settings.includeRoads===true||roadExclusion;
  return {enabled:settings.useTrails!==false||roadExclusion,includeRoads,roadExclusion,
    key:`trails:${includeRoads}${roadExclusion?':heatmap-roads':''}`};
}
export function routingEvidenceRequests(settings,includeSatellite) {
  return [['vegetation',settings.useVegetation,'Mapped vegetation'],
    ['trails',routingTrailRequest(settings).enabled,settings.heatmapExcludeRoads?'Mapped trails and roads':'Mapped trails'],
    ['streams',settings.useStreamCrossings,'Mapped streams'],
    ['intermittentWater',settings.useIntermittentWater,'Wetlands & tidal areas'],
    ['heatmap',settings.useHeatmap,'Strava heatmap'],['copernicus',includeSatellite,'Copernicus routing data']]
    .filter(([,enabled])=>enabled);
}
const backroadInputs=new WeakMap();
export function withBackroadRoads(mapped,backroads) {
  if(!backroads?.features?.length)return mapped;
  if(!mapped?.features?.length)return backroads;
  let byExtra=backroadInputs.get(mapped);
  if(!byExtra)backroadInputs.set(mapped,byExtra=new WeakMap());
  if(!byExtra.has(backroads)){
    const seen=new Set(mapped.features.map(f=>JSON.stringify(f.geometry)));
    byExtra.set(backroads,{type:'FeatureCollection',features:[...mapped.features,...backroads.features.filter(f=>!seen.has(JSON.stringify(f.geometry)))]});
  }
  return byExtra.get(backroads);
}

// Road evidence is also needed by the heat filter when trail routing is off.
export function routingPreferenceData(data,settings={}) {
  return {intermittentWater:settings.useIntermittentWater!==false?data.intermittentWater:null,streams:settings.useStreamCrossings===true?data.streams:null,trails:routingTrailRequest(settings).enabled?withBackroadRoads(data.trails,settings.useTrails!==false?data.backroadRoads:null):null,heatmap:settings.useHeatmap===true?data.heatmap:null,
    vegetation:settings.useVegetation===true?data.vegetation:null,
    glaciers:settings.useGlaciers===true||settings.useCopernicusWater===true?data.glaciers:null,
    copernicus:settings.useCopernicusWater===true||settings.useCopernicusVegetation===true||settings.useCopernicusSnow===true?data.copernicus:null};
}
