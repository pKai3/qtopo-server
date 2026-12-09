import {GLO30_HILLSHADE_SOURCE} from './map-terrain.mjs';
// Activity and palette names documented at https://tjasz.github.io/heatmap/.
// Keep activity/palette validation shared with the configured server proxy.
export const HEATMAP_GROUPS = [
  {id:'all',label:'All',sports:[]},
  {id:'run',label:'Foot',sports:[['Run','Run'],['TrailRun','Trail run'],['Walk','Walk'],['Hike','Hike']]},
  {id:'ride',label:'Cycle',sports:[['Ride','Ride'],['MountainBikeRide','Mountain bike'],['GravelRide','Gravel ride'],['EBikeRide','E-bike'],['EMountainBikeRide','E-mountain bike'],['Velomobile','Velomobile']]},
  {id:'water',label:'Water',sports:[['Canoeing','Canoe'],['Kayaking','Kayak'],['Kitesurf','Kitesurf'],['Rowing','Row'],['Sail','Sail'],['StandUpPaddling','Stand-up paddle'],['Surfing','Surf'],['Swim','Swim'],['Windsurf','Windsurf']]},
  {id:'winter',label:'Winter',sports:[['AlpineSki','Alpine ski'],['BackcountrySki','Backcountry ski'],['IceSkate','Ice skate'],['NordicSki','Nordic ski'],['Snowboard','Snowboard'],['Snowshoe','Snowshoe']]},
];
const otherSports=[['Badminton','Badminton'],['Basketball','Basketball'],['Cricket','Cricket'],['Dance','Dance'],['Golf','Golf'],['Handcycle','Handcycle'],['InlineSkate','Inline skate'],['Padel','Padel'],['PhysicalTherapy','Physical therapy'],['Pickleball','Pickleball'],['RockClimbing','Rock climbing'],['RollerSki','Roller ski'],['Skateboard','Skateboard'],['Soccer','Soccer'],['Tennis','Tennis'],['Volleyball','Volleyball'],['Wheelchair','Wheelchair']];
export const HEATMAP_ACTIVITIES=[
  ...HEATMAP_GROUPS.map(g=>({id:g.id,label:g.id==='all'?'All activities':`All ${g.label.toLowerCase()} activities`,group:g.id})),
  ...HEATMAP_GROUPS.flatMap(g=>g.sports.map(([id,label])=>({id:`sport_${id}`,label,group:g.id}))),
  ...otherSports.map(([id,label])=>({id:`sport_${id}`,label,group:'all'})),
];
export const HEATMAP_COLORS=[
  {id:'bluered',label:'Blue–red',swatch:'linear-gradient(90deg,#2145db,#ef3434)'},
  {id:'hot',label:'Hot',swatch:'linear-gradient(90deg,#6d122c,#ef7d14,#fff0a0)'},
  {id:'mobileblue',label:'Blue',swatch:'linear-gradient(90deg,#203fb5,#3ecbff)'},
  {id:'purple',label:'Purple',swatch:'linear-gradient(90deg,#40277c,#d28aff)'},
  {id:'orange',label:'Orange',swatch:'linear-gradient(90deg,#ba4512,#ffbd59)'},
  {id:'gray',label:'Gray',swatch:'linear-gradient(90deg,#444,#ddd)'},
];
export const isHeatmapActivity=id=>HEATMAP_ACTIVITIES.some(a=>a.id===id);
export const isHeatmapColor=id=>HEATMAP_COLORS.some(c=>c.id===id);
export const isHeatmapSource=id=>typeof id==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(id);
export const isHeatmapRevision=value=>value===''||typeof value==='string'&&/^[a-f0-9]{24}$/.test(value);
// The legacy trace processor is calibrated for v19, not v20 grayscale intensity.
export const heatmapProcessingForSource=(source,mode='original')=>source==='global-v20'?'original':mode==='processed'?'processed':'original';
export function heatmapInputKey(value={}) {
  const s=overlaySettings(value);
  return JSON.stringify([s.heatmapSource,s.heatmapRevision,s.heatmapActivity]);
}
export function heatmapURL(activity='all',color='bluered',source='global',revision='') {
  if(!isHeatmapActivity(activity)||!isHeatmapColor(color))throw new Error('Unknown Strava activity or colour');
  if(!isHeatmapSource(source)||!isHeatmapRevision(revision))throw new Error('Invalid Strava source or revision');
  const prefix=source==='global'?'/overlays/strava':`/overlays/strava/sources/${source}`;
  return `${prefix}/${activity}/${color}/{z}/{x}/{y}.png${revision?'?rev='+revision:''}`;
}
export const GLO30_HILLSHADE_TILE=GLO30_HILLSHADE_SOURCE.tiles[0];
export const LIGHT_HILLSHADE_TILE='/overlays/hillshade/light-v3/{z}/{x}/{y}.png';
export const isCopernicusLayer=id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id);
export function isCopernicusDate(value) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T00:00:00Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
}
export function copernicusDateError(from,to) {
  if(!from&&!to)return '';
  if(!from||!to)return 'Choose both dates, or use Clear dates.';
  if(!isCopernicusDate(from)||!isCopernicusDate(to))return 'Enter valid imagery dates.';
  return from>to?'From must be on or before To.':'';
}
export function satelliteSettings(value,source) {
  const settings=overlaySettings(value);if(source?.id!=='copernicus')return settings;
  const defaults=source.defaults||{},inheritDates=settings.copernicusFrom===null&&settings.copernicusTo===null;
  return {...settings,copernicusLayer:settings.copernicusLayer||source.defaultLayer||'',
    copernicusFrom:inheritDates?(isCopernicusDate(defaults.from)?defaults.from:''):settings.copernicusFrom||'',
    copernicusTo:inheritDates?(isCopernicusDate(defaults.to)?defaults.to:''):settings.copernicusTo||'',
    copernicusCloudCover:settings.copernicusCloudCover??(Number.isFinite(defaults.cloudCover)?Math.max(0,Math.min(100,Math.round(defaults.cloudCover))):5)};
}
export function satelliteTileURLs(source,value) {
  if(!source?.available||!source.tiles?.length)return [];
  if(source.id==='best-regional'&&value?.worldFallback===false)
    // Keep untrimmed responses separate from earlier fallback-off cached tiles.
    return source.tiles.map(tile=>tile+(tile.includes('?')?'&':'?')+'worldFallback=0&regionalRecipe=raw1');
  if(source.id!=='copernicus')return [...source.tiles];
  const settings=satelliteSettings(value,source),layer=settings.copernicusLayer;
  if(!isCopernicusLayer(layer)||!source.layers?.some(item=>item.id===layer)||copernicusDateError(settings.copernicusFrom,settings.copernicusTo))return [];
  return source.tiles.map(tile=>{
    const [path,query]=tile.split('?'),params=new URLSearchParams(query||'');
    params.set('layer',layer);params.set('cloudCover',String(settings.copernicusCloudCover));
    // Explicit empty dates also override a configured server date window.
    params.set('from',settings.copernicusFrom);params.set('to',settings.copernicusTo);
    return `${path}?${params}`;
  });
}
export function overlayTileURL(kind,value,origin=globalThis.location?.origin||'') {
  const s=overlaySettings(value);
  const tile=kind==='strava'?(s.heatmap?heatmapURL(s.heatmapActivity,s.heatmapColor,s.heatmapSource,s.heatmapRevision):null)
    :kind==='hillshade'?({light:LIGHT_HILLSHADE_TILE,glo30:GLO30_HILLSHADE_TILE,'global-vector':'/overlays/hillshade/global-vector-v3/{z}/{x}/{y}.png',compute:'/ready/hillshade-overlay/{z}/{x}/{y}.png'}[s.hillshade]||null):null;
  return tile?origin.replace(/\/$/,'')+tile:null;
}
// Null inherits the installation's imagery defaults; empty dates explicitly
// select Latest and must survive saved settings and shared links.
export const DEFAULT_OVERLAYS=Object.freeze({satellite:'off',satelliteView:'map',worldFallback:true,regionalCompute:false,fallbackLabels:false,satelliteOpacity:1,copernicusLayer:'',copernicusFrom:null,copernicusTo:null,copernicusCloudCover:null,hillshade:'off',hillshadeOpacity:0.6,heatmap:false,heatmapOpacity:0.7,heatmapSource:'global',heatmapRevision:'',heatmapActivity:'all',heatmapColor:'orange',heatmapView:'original'});
export function overlaySettings(value={}) {
  // Retired experiment: old links and saved views use standard Mapterhorn.
  const hillshade=value.hillshade==='mapterhorn-smooth'?'mapterhorn':value.hillshade;
  const opacity=(key)=>Number.isFinite(value[key])?Math.max(0,Math.min(1,value[key])):DEFAULT_OVERLAYS[key];
  return {satellite:['world-imagery','best-regional','copernicus'].includes(value.satellite)?value.satellite:'off',satelliteView:value.satelliteView==='imagery'?'imagery':'map',worldFallback:value.worldFallback!==false,regionalCompute:value.regionalCompute===true,fallbackLabels:value.fallbackLabels===true,satelliteOpacity:opacity('satelliteOpacity'),
    copernicusLayer:isCopernicusLayer(value.copernicusLayer)?value.copernicusLayer:'',
    copernicusFrom:value.copernicusFrom==null?null:isCopernicusDate(value.copernicusFrom)?value.copernicusFrom:'',copernicusTo:value.copernicusTo==null?null:isCopernicusDate(value.copernicusTo)?value.copernicusTo:'',
    copernicusCloudCover:Number.isFinite(value.copernicusCloudCover)?Math.max(0,Math.min(100,Math.round(value.copernicusCloudCover))):DEFAULT_OVERLAYS.copernicusCloudCover,
    hillshade:['light','global-vector','compute','mapterhorn','glo30'].includes(hillshade)?hillshade:'off',hillshadeOpacity:opacity('hillshadeOpacity'),
    heatmap:typeof value.heatmap==='boolean'?value.heatmap:DEFAULT_OVERLAYS.heatmap,heatmapOpacity:opacity('heatmapOpacity'),
    heatmapSource:isHeatmapSource(value.heatmapSource)?value.heatmapSource:'global',heatmapRevision:isHeatmapRevision(value.heatmapRevision)?value.heatmapRevision:'',
    heatmapActivity:isHeatmapActivity(value.heatmapActivity)?value.heatmapActivity:'all',heatmapColor:isHeatmapColor(value.heatmapColor)?value.heatmapColor:DEFAULT_OVERLAYS.heatmapColor,
    heatmapView:value.heatmapView==='processed'?'processed':'original'};
}
export function overlaysFromParams(params) {
  return overlaySettings({satellite:params.get('satellite'),satelliteView:params.get('satelliteView'),worldFallback:params.get('worldFallback')!=='0',regionalCompute:params.get('regionalCompute')==='browser',fallbackLabels:(params.get('fallbackLabels')??params.get('fallbackOutline'))==='1',satelliteOpacity:params.has('satelliteOpacity')?Number(params.get('satelliteOpacity'))/100:undefined,
    copernicusLayer:params.get('copernicusLayer'),copernicusFrom:params.get('copernicusFrom'),copernicusTo:params.get('copernicusTo'),
    copernicusCloudCover:params.has('copernicusCloudCover')?Number(params.get('copernicusCloudCover')):undefined,
    hillshade:params.get('hillshade'),heatmap:params.has('strava')?params.get('strava')==='1':undefined,
    hillshadeOpacity:params.has('shadeOpacity')?Number(params.get('shadeOpacity'))/100:undefined,
    heatmapOpacity:params.has('stravaOpacity')?Number(params.get('stravaOpacity'))/100:undefined,
    heatmapSource:params.get('stravaSource'),heatmapRevision:params.get('stravaRevision'),heatmapActivity:params.get('stravaActivity'),heatmapColor:params.get('stravaColor'),heatmapView:params.get('stravaView')});
}
export function overlaysToParams(params,value) {
  const s=overlaySettings(value),values={satellite:s.satellite==='off'?null:s.satellite,satelliteView:s.satelliteView==='imagery'?'imagery':null,worldFallback:s.worldFallback?null:'0',regionalCompute:s.regionalCompute?'browser':null,fallbackLabels:s.fallbackLabels?'1':null,
    copernicusLayer:s.copernicusLayer||null,copernicusFrom:s.copernicusFrom,copernicusTo:s.copernicusTo,
    copernicusCloudCover:s.copernicusCloudCover,
    satelliteOpacity:s.satelliteOpacity===DEFAULT_OVERLAYS.satelliteOpacity?null:Math.round(s.satelliteOpacity*100),hillshade:s.hillshade,strava:s.heatmap?'1':'0',
    shadeOpacity:s.hillshadeOpacity===DEFAULT_OVERLAYS.hillshadeOpacity?null:Math.round(s.hillshadeOpacity*100),
    stravaOpacity:s.heatmapOpacity===DEFAULT_OVERLAYS.heatmapOpacity?null:Math.round(s.heatmapOpacity*100),
    stravaSource:s.heatmapSource==='global'?null:s.heatmapSource,stravaRevision:s.heatmapRevision||null,
    stravaActivity:s.heatmapActivity==='all'?null:s.heatmapActivity,stravaColor:s.heatmapColor===DEFAULT_OVERLAYS.heatmapColor?null:s.heatmapColor,
    stravaView:s.heatmapView==='original'?null:s.heatmapView};
  params.delete('fallbackOutline');
  for(const [key,val]of Object.entries(values))if(val===null)params.delete(key);else params.set(key,String(val));
  return params;
}
