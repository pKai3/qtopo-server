export const WEIGHT_FIELDS = Object.freeze([
  {key:'water',label:'Mapped water avoidance',min:0,max:100,step:1,value:100,help:'Below 100%: cost = metres inside mapped water or its margin × 100 × p / (100 − p), where p is the slider percentage. Following a mapped trail or an included road bypasses this layer; Strava does not. Otherwise 100% blocks crossings, except marked local exits or explicit straight-line overrides. A mapped line is not proof of a safe crossing.'},
  {key:'intermittentWater',label:'Wetlands & tidal areas avoidance',min:0,max:100,step:1,value:100,help:'Tidal or intermittent water (including mangroves): 100% blocks crossings; below 100%, cost = metres × 100 × p / (100 − p). Swamps and bogs add metres × p / 100 and never block. The margin applies only to tidal or intermittent water. Mapped trails and included roads bypass both; Strava does not. These are mapped features, not current conditions.'},
  {key:'streamCrossings',label:'Stream crossings',min:0,max:2000,step:25,value:100,help:'Cost = weight × mapped stream crossings. Crossing remains possible; trails and Strava do not reduce this cost. This uses mapped centre lines, not measured flow or depth. Same-bank touches and following the stream without changing banks do not add a crossing.'},
  {key:'trailCost',label:'Trail cost multiplier',min:0.05,max:1,step:0.05,value:0.2,help:'Cost = multiplier × (distance cost + ascent cost + descent cost) on a mapped trail or included road. Terrain penalties become zero; vegetation keeps the selected retained percentage. Mapped trails and included roads bypass mapped water and tidal areas; satellite water, glacier and snow costs remain.'},
  {key:'leaveTrail',label:'Leaving a trail',min:0,max:2000,step:25,value:100,help:'Cost = weight × number of trail departures. Charged once each time the route leaves a mapped trail or included road. Zero removes this cost.'},
  {key:'heatmapCost',label:'Strong heat cost multiplier',min:0.05,max:1,step:0.05,value:0.35,help:'Terrain cost = normal terrain cost × [1 − (1 − multiplier) × trace strength]. Strength ranges from 0 to 1. Vegetation cost = normal vegetation cost × (1 − strength), so full strength makes it zero. Water and snow costs remain.'},
  {key:'leaveHeatmap',label:'Leaving a Strava trace',min:0,max:2000,step:25,value:100,help:'Cost = weight × committed trace exits. After about 24 m following a trace, leaving charges the full penalty. Enable Gradual exit penalty to spread it proportionally over the first 50 m off trace. Required stops reset the history; simply crossing a trace does not incur it.'},
  {key:'heatmapCenter',label:'Strava centre preference',min:0,max:30,step:1,value:6,help:'Cost = weight × distance × average offset beyond 5 m from trace centre, divided by local trace width. Zero removes this preference; higher weights favour trace centres.'},
  {key:'heatmapDrop',label:'Strength drop penalty',min:0,max:2000,step:25,value:200,help:'Optional cost = weight × strength decreases beyond 10 percentage points per descending run. Flat samples retain the allowance; rises reset it. Applies after the strength curve and area averaging. Rises add no cost. Native-scale sampling preserves collinear subdivision; heading changes alone add no fee.'},
  {key:'distance',label:'Distance',min:0.1,max:5,step:0.1,value:1,help:'Cost = weight × ground distance in metres, then trail or Strava discounts apply. Higher weights favour shorter routes.'},
  {key:'ascent',label:'Ascent',min:0,max:40,step:1,value:14,help:'Cost = weight × cumulative ascent in metres, then trail or Strava discounts apply. Off or zero removes this cost.'},
  {key:'descent',label:'Descent',min:0,max:20,step:0.5,value:3,help:'Cost = weight × cumulative descent in metres, then trail or Strava discounts apply. Off or zero removes this cost.'},
  {key:'crossSlope',label:'Sidehilling',min:0,max:40,step:1,value:12,help:'Cost = weight × distance × average(cross-slope grade² / 0.15). Grade is rise/run across the route. Matches the former linear cost at 15% grade (about 8.5°), with lower cost below and higher cost above. Trails remove this cost; Strava discounts it.'},
  {key:'spur',label:'Spur preference',min:0,max:30,step:1,value:8,help:'Cost = weight × distance × average flank score (0–1). Raised spurs score lower than their sloping flanks; flat ground scores zero. Trails remove this cost; Strava discounts it.'},
  {key:'gully',label:'Gully avoidance',min:0,max:30,step:1,value:8,help:'Cost = weight × distance × average gully strength. Strength = local depth below the banks / sampling radius. Trails remove this cost; Strava discounts it.'},
  {key:'steepGrade',label:'Steep grades',min:0,max:50,step:1,value:16,help:'Cost = weight × sum of [segment metres × max(0, absolute grade − 0.35)²]. Grade is rise/run. Trails remove this cost; Strava discounts it. Slope limits still apply.'},
  {key:'glaciers',label:'Glacier travel',min:0,max:10,step:0.25,value:1,help:'Ice cost = distance × max(mapped weight × mapped ice, satellite weight × satellite ice). Each enabled ice flag is 0 or 1; overlap pays the higher cost once. This slider sets the mapped weight. Crossing remains possible.'},
  {key:'vegetation',label:'Mapped vegetation',min:0,max:10,step:0.25,value:1,help:'Cost = weight × metres inside mapped vegetation × (1 − Strava strength). Strength ranges from 0 to 1. On mapped trails and included roads, multiply by the retained vegetation percentage / 100. Mangroves are handled under Wetlands & tidal areas where mapped. Broad vegetation polygons do not measure bush thickness.'},
  {key:'copernicusWater',label:'Satellite water avoidance',min:0,max:100,step:1,value:100,help:'Below 100%: cost = distance × water signal × 100 × p / (100 − p), where p is the slider percentage and signal ranges from 0 to 1. At 100%: no crossing of detected water or its margin, except marked local anchor exits or explicit straight-line overrides. Current SCL snow/ice is excluded. Mapped glacier outlines do not hide detected water.'},
  {key:'copernicusVegetation',label:'Vegetation',min:0,max:10,step:0.25,value:1,help:'Cost = weight × distance × vegetation signal × (1 − Strava strength). Signal = clamp((NDVI − 0.2) / 0.6, 0, 1). Small cloud or shadow gaps use mean NDVI from clear land in a surrounding area roughly the size of the gap. Stronger estimates have darker green hatching; gaps with a mean at or below 0.2 are left uncoloured. On mapped trails and included roads, multiply by the retained vegetation percentage / 100. This is a vegetation signal, not percentage cover or bush thickness.'},
  {key:'copernicusSnow',label:'Satellite snow / ice',min:0,max:10,step:0.25,value:1,help:'Ice cost = distance × max(mapped weight × mapped ice, satellite weight × satellite ice). Each enabled ice flag is 0 or 1; overlap pays the higher cost once. This slider sets the satellite weight. SCL 11 includes seasonal snow. Crossing remains possible.'},
]);
export const DEFAULT_WEIGHTS = Object.freeze(Object.fromEntries(WEIGHT_FIELDS.map(f=>[f.key,f.value])));
export const SLOPE_LIMIT = Object.freeze({min:1,max:89,step:1,value:45});
export const WATER_BUFFER_METERS = Object.freeze({min:0,max:200,step:5,value:0});
// Shared by the router, memory planner and UI so displayed spacing is exact.
export function routeGridPlan(grid, {latticeSpacingMetres = null, maxLatticeNodes = 2000000} = {}) {
  const requestedGroundMetres = latticeSpacingMetres ?? 4;
  if (!Number.isFinite(requestedGroundMetres) || requestedGroundMetres < 1 || requestedGroundMetres > 200
      || !Number.isInteger(maxLatticeNodes) || maxLatticeNodes < 16 || maxLatticeNodes > 2000000) throw new Error('Invalid router spacing or expansion budget');
  const {width,height,transform:[,dx,,y0,,dy]} = grid;
  const scale = 6371008.8 / 6378137 / Math.cosh((y0 + height * dy / 2) / 6378137);
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 || !(dx > 0 && dy < 0 && scale > 0)) throw new Error('Invalid search grid');
  let sx = Math.max(1,Math.round(requestedGroundMetres/(dx*scale))), sy = Math.max(1,Math.round(requestedGroundMetres/(-dy*scale)));
  const initialStride = [sx,sy], nodes = () => (Math.ceil((width-1)/sx)+1)*(Math.ceil((height-1)/sy)+1);
  while(latticeSpacingMetres==null&&nodes()>maxLatticeNodes){if(width/sx>=height/sy)sx++;else sy++;}
  return {nativeGroundMetres:[dx*scale,-dy*scale],requestedGroundMetres,initialStride,strideCells:[sx,sy],approximateGroundMetres:[sx*dx*scale,-sy*dy*scale],nodes:nodes(),coarsened:sx!==initialStride[0]||sy!==initialStride[1]};
}
export function routingSettings(value) {
  if(value===undefined)return {weights:{...DEFAULT_WEIGHTS},smoothing:true,smoothingStrength:100,latticeSpacingMetres:null,maxSlopeDegrees:SLOPE_LIMIT.value,maxRouteSlopeDegrees:30,useTrails:true,includeRoads:false,trailVegetationPercent:0,useHeatmap:false,useWater:true,useIntermittentWater:true,useStreamCrossings:false,useGlaciers:false,useVegetation:false,useCopernicusWater:false,useCopernicusVegetation:false,useCopernicusSnow:false,waterBufferMeters:0,intermittentWaterBufferMeters:0,satelliteWaterBufferMeters:0,heatmapActivity:'all',heatmapSource:'global',heatmapRevision:'',heatmapProcessing:'processed',heatmapAreaIntegration:false,heatmapIntegrationWidthMetres:10,heatmapGradualExit:false,heatmapExitRefund:false,heatmapStrengthCurve:'linear',heatmapStrengthDrop:false,heatmapExcludeRoads:false,heatmapRoadBufferMetres:30};
  if(!value||typeof value!=='object'||Array.isArray(value)||!value.weights||typeof value.weights!=='object'
    ||Array.isArray(value.weights)||typeof value.smoothing!=='boolean')throw new Error('Invalid routing settings');
  if(Object.keys(value.weights).some(k=>!WEIGHT_FIELDS.some(f=>f.key===k)))throw new Error('Unknown routing weight');
  const weights={};
  for(const field of WEIGHT_FIELDS) {
    const raw=value.weights[field.key]??(['water','intermittentWater','streamCrossings','trailCost','heatmapCost','leaveTrail','leaveHeatmap','heatmapCenter','heatmapDrop','glaciers','vegetation','copernicusWater','copernicusVegetation','copernicusSnow'].includes(field.key)?field.value:undefined);
    const n=field.key==='copernicusWater'&&typeof raw==='number'&&raw>100&&raw<=200?100:raw;
    if(!Number.isFinite(n)||n<field.min||n>field.max)throw new Error(`${field.label} weight must be between ${field.min} and ${field.max}`);
    weights[field.key]=n;
  }
  // Reviews saved before the hard limit was introduced keep their weights,
  // and acquire the same enabled limit as a new review.
  const maxSlopeDegrees=value.maxSlopeDegrees===undefined?SLOPE_LIMIT.value:value.maxSlopeDegrees;
  if(!Number.isFinite(maxSlopeDegrees)||maxSlopeDegrees<SLOPE_LIMIT.min||maxSlopeDegrees>SLOPE_LIMIT.max)
    throw new Error(`Maximum ground slope must be between ${SLOPE_LIMIT.min}° and ${SLOPE_LIMIT.max}°`);
  const maxRouteSlopeDegrees=value.maxRouteSlopeDegrees??30;
  if(!Number.isFinite(maxRouteSlopeDegrees)||maxRouteSlopeDegrees<1||maxRouteSlopeDegrees>89)throw new Error('Maximum route slope must be between 1° and 89°');
  for(const key of ['includeRoads','useTrails','useHeatmap','useWater','useIntermittentWater','useStreamCrossings','useGlaciers','useVegetation','useCopernicusWater','useCopernicusVegetation','useCopernicusSnow','heatmapAreaIntegration','heatmapGradualExit','heatmapExitRefund','heatmapStrengthDrop','heatmapExcludeRoads'])if(value[key]!==undefined&&typeof value[key]!=='boolean')throw new Error('Invalid routing consideration setting');
  const latticeSpacingMetres=value.latticeSpacingMetres??null;
  if(latticeSpacingMetres!==null&&(!Number.isFinite(latticeSpacingMetres)||latticeSpacingMetres<1||latticeSpacingMetres>200))throw new Error('Search grid spacing must be between 1 and 200 metres, or Auto');
  const smoothingStrength=value.smoothingStrength??100;
  if(!Number.isFinite(smoothingStrength)||smoothingStrength<0||smoothingStrength>100)throw new Error('Smoothing strength must be between 0 and 100 percent');
  const trailVegetationPercent=value.trailVegetationPercent??0;
  if(!Number.isFinite(trailVegetationPercent)||trailVegetationPercent<0||trailVegetationPercent>100)throw new Error('Trail vegetation retained must be between 0 and 100 percent');
  const margins={};
  for(const key of ['waterBufferMeters','intermittentWaterBufferMeters','satelliteWaterBufferMeters']) {
    const metres=value[key]===undefined?0:value[key];
    if(!Number.isFinite(metres)||metres<0||metres>WATER_BUFFER_METERS.max)throw new Error('Water margins must be between 0 and 200 metres');
    margins[key]=metres;
  }
  const heatmapActivity=value.heatmapActivity??'all';if(!isHeatmapActivity(heatmapActivity))throw new Error('Unknown heatmap routing activity');
  const heatmapSource=value.heatmapSource??'global',heatmapRevision=value.heatmapRevision??'';
  if(!isHeatmapSource(heatmapSource)||!isHeatmapRevision(heatmapRevision))throw new Error('Invalid heatmap routing source or revision');
  const requestedHeatmapProcessing=value.heatmapProcessing===undefined?'processed':value.heatmapProcessing;
  if(!['original','processed'].includes(requestedHeatmapProcessing))throw new Error('Choose Original or Processed heatmap routing input');
  const heatmapProcessing=heatmapProcessingForSource(heatmapSource,requestedHeatmapProcessing);
  const heatmapRoadBufferMetres=value.heatmapRoadBufferMetres===undefined?30:value.heatmapRoadBufferMetres;
  if(!Number.isFinite(heatmapRoadBufferMetres)||heatmapRoadBufferMetres<0||heatmapRoadBufferMetres>100)throw new Error('Strava road buffer must be between 0 and 100 metres');
  const heatmapStrengthCurve=value.heatmapStrengthCurve===undefined?'linear':value.heatmapStrengthCurve;
  if(!['linear','sqrt','fourth-root'].includes(heatmapStrengthCurve))throw new Error('Choose Linear, Square root or Fourth root heatmap strength');
  const heatmapIntegrationWidthMetres=value.heatmapIntegrationWidthMetres===undefined?10:value.heatmapIntegrationWidthMetres;
  if(!Number.isFinite(heatmapIntegrationWidthMetres)||heatmapIntegrationWidthMetres<1||heatmapIntegrationWidthMetres>30)throw new Error('Heat integration width must be between 1 and 30 metres');
  return {weights,smoothing:value.smoothing,smoothingStrength,latticeSpacingMetres,maxSlopeDegrees,maxRouteSlopeDegrees,useTrails:value.useTrails??true,includeRoads:value.includeRoads??false,trailVegetationPercent,useHeatmap:value.useHeatmap??false,useWater:value.useWater??true,useIntermittentWater:value.useIntermittentWater??true,useStreamCrossings:value.useStreamCrossings??false,useGlaciers:value.useGlaciers??false,useVegetation:value.useVegetation??false,useCopernicusWater:value.useCopernicusWater??false,useCopernicusVegetation:value.useCopernicusVegetation??false,useCopernicusSnow:value.useCopernicusSnow??false,...margins,heatmapActivity,heatmapSource,heatmapRevision,heatmapProcessing,heatmapAreaIntegration:value.heatmapAreaIntegration??false,heatmapIntegrationWidthMetres,heatmapGradualExit:value.heatmapGradualExit??false,heatmapExitRefund:value.heatmapExitRefund??false,heatmapStrengthCurve,heatmapStrengthDrop:value.heatmapStrengthDrop??false,heatmapExcludeRoads:value.heatmapExcludeRoads??false,heatmapRoadBufferMetres};
}
import {isHeatmapActivity,isHeatmapSource,isHeatmapRevision,heatmapProcessingForSource} from './heatmap-options.mjs';

// All water sources share the same percentage curve; 100 is a barrier.
export const waterAvoidanceCost = percent => percent >= 100 ? 0 : 100 * percent / (100 - percent);
