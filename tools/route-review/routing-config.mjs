export const WEIGHT_FIELDS = Object.freeze([
  {key:'trailCost',label:'Trail cost multiplier',min:0.05,max:1,step:0.05,value:0.2,help:'0.2 charges 20% of normal distance, climb and descent on mapped trails. Off-track terrain penalties do not apply to the trail tread.'},
  {key:'leaveTrail',label:'Leaving a trail',min:0,max:2000,step:25,value:100,help:'One-off cost each time the route leaves a mapped trail. 100 equals 100 m of flat off-track travel at the default distance weight. Set 0 to disable.'},
  {key:'heatmapCost',label:'Strong heat cost multiplier',min:0.05,max:1,step:0.05,value:0.35,help:'Cost at full trace strength. Heat intensity and width both contribute; weaker traces get a smaller discount.'},
  {key:'leaveHeatmap',label:'Leaving a Strava trace',min:0,max:2000,step:25,value:100,help:'Charged after following near a trace centre for roughly 24 m, then leaving it. Simple crossings are free; short gaps along the trace are tolerated. Required stops reset this history. Set 0 to disable. Applies in Strava and Both modes.'},
  {key:'heatmapCenter',label:'Strava centre preference',min:0,max:30,step:1,value:6,help:'Higher favours the centre of each heat trace over its wide halo, including around bends. Applies in Strava and Both modes.'},
  {key:'distance',label:'Distance',min:0.1,max:5,step:0.1,value:1,help:'Higher favours shorter routes.'},
  {key:'ascent',label:'Ascent',min:0,max:40,step:1,value:14,help:'Cost per metre climbed; higher avoids extra climbing.'},
  {key:'descent',label:'Descent',min:0,max:20,step:0.5,value:3,help:'Cost per metre descended.'},
  {key:'crossSlope',label:'Sidehilling',min:0,max:40,step:1,value:12,help:'Higher avoids travel across a slope.'},
  {key:'spur',label:'Spur preference',min:0,max:30,step:1,value:8,help:'Higher favours locally raised crests over their flanks.'},
  {key:'gully',label:'Gully avoidance',min:0,max:30,step:1,value:8,help:'Higher avoids local depressions between banks.'},
  {key:'steepGrade',label:'Steep grades',min:0,max:50,step:1,value:16,help:'Extra penalty beyond 35% uphill or downhill grade.'},
  {key:'glaciers',label:'Glacier travel',min:0,max:10,step:0.25,value:1,help:'Extra cost per metre inside mapped glacier outlines. 1 adds the cost of one metre of flat travel; glacier travel remains possible.'},
  {key:'copernicusWater',label:'Potential water',min:0,max:200,step:1,value:100,help:'Extra cost per metre of satellite water indication outside mapped glaciers. 100 strongly favours detours while remaining a soft cost. Recognized snow/ice is separate; mapped water remains a barrier. Cloud and missing imagery add half the enabled satellite weights, capped together at 2 per metre.'},
  {key:'copernicusVegetation',label:'Vegetation',min:0,max:10,step:0.25,value:1,help:'Extra cost per metre of satellite vegetation indication, not verified passability. Recognized snow/ice is separate. Cloud and missing imagery add half the enabled satellite weights, capped together at 2 per metre.'},
]);
export const DEFAULT_WEIGHTS = Object.freeze(Object.fromEntries(WEIGHT_FIELDS.map(f=>[f.key,f.value])));
export const SLOPE_LIMIT = Object.freeze({min:1,max:89,step:1,value:45});
export function routingSettings(value) {
  if(value===undefined)return {weights:{...DEFAULT_WEIGHTS},smoothing:true,maxSlopeDegrees:SLOPE_LIMIT.value,maxRouteSlopeDegrees:30,useTrails:true,useHeatmap:false,useWater:true,useGlaciers:false,useCopernicusWater:false,useCopernicusVegetation:false,heatmapActivity:'all',heatmapSource:'global',heatmapRevision:''};
  if(!value||typeof value!=='object'||Array.isArray(value)||!value.weights||typeof value.weights!=='object'
    ||Array.isArray(value.weights)||typeof value.smoothing!=='boolean')throw new Error('Invalid routing settings');
  if(Object.keys(value.weights).some(k=>!WEIGHT_FIELDS.some(f=>f.key===k)))throw new Error('Unknown routing weight');
  const weights={};
  for(const field of WEIGHT_FIELDS) {
    const n=value.weights[field.key]??(['trailCost','heatmapCost','leaveTrail','leaveHeatmap','heatmapCenter','glaciers','copernicusWater','copernicusVegetation'].includes(field.key)?field.value:undefined);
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
  for(const key of ['useTrails','useHeatmap','useWater','useGlaciers','useCopernicusWater','useCopernicusVegetation'])if(value[key]!==undefined&&typeof value[key]!=='boolean')throw new Error('Invalid routing consideration setting');
  const heatmapActivity=value.heatmapActivity??'all';if(!isHeatmapActivity(heatmapActivity))throw new Error('Unknown heatmap routing activity');
  const heatmapSource=value.heatmapSource??'global',heatmapRevision=value.heatmapRevision??'';
  if(!isHeatmapSource(heatmapSource)||!isHeatmapRevision(heatmapRevision))throw new Error('Invalid heatmap routing source or revision');
  return {weights,smoothing:value.smoothing,maxSlopeDegrees,maxRouteSlopeDegrees,useTrails:value.useTrails??true,useHeatmap:value.useHeatmap??false,useWater:value.useWater??true,useGlaciers:value.useGlaciers??false,useCopernicusWater:value.useCopernicusWater??false,useCopernicusVegetation:value.useCopernicusVegetation??false,heatmapActivity,heatmapSource,heatmapRevision};
}
import {isHeatmapActivity,isHeatmapSource,isHeatmapRevision} from './heatmap-options.mjs';
