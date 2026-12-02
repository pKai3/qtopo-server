// Activity and palette names documented at https://tjasz.github.io/heatmap/.
// Keep this shared with the server's fixed-host proxy allowlist.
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
export function heatmapURL(activity='all',color='bluered') {
  if(!isHeatmapActivity(activity)||!isHeatmapColor(color))throw new Error('Unknown Strava activity or colour');
  return `/overlays/strava/${activity}/${color}/{z}/{x}/{y}.png`;
}
export const LIGHT_HILLSHADE_TILE='/overlays/hillshade/light-v3/{z}/{x}/{y}.png';
export function overlayTileURL(kind,value,origin=globalThis.location?.origin||'') {
  const s=overlaySettings(value);
  const tile=kind==='strava'?(s.heatmap?heatmapURL(s.heatmapActivity,s.heatmapColor):null)
    :kind==='hillshade'?({light:LIGHT_HILLSHADE_TILE,'global-vector':'/overlays/hillshade/global-vector-v3/{z}/{x}/{y}.png',compute:'/ready/hillshade-overlay/{z}/{x}/{y}.png'}[s.hillshade]||null):null;
  return tile?origin.replace(/\/$/,'')+tile:null;
}
export const DEFAULT_OVERLAYS=Object.freeze({hillshade:'off',hillshadeOpacity:0.6,heatmap:true,heatmapOpacity:0.7,heatmapActivity:'all',heatmapColor:'orange',heatmapView:'original'});
export function overlaySettings(value={}) {
  const opacity=(key)=>Number.isFinite(value[key])?Math.max(0,Math.min(1,value[key])):DEFAULT_OVERLAYS[key];
  return {hillshade:['light','global-vector','compute'].includes(value.hillshade)?value.hillshade:'off',hillshadeOpacity:opacity('hillshadeOpacity'),
    heatmap:typeof value.heatmap==='boolean'?value.heatmap:DEFAULT_OVERLAYS.heatmap,heatmapOpacity:opacity('heatmapOpacity'),
    heatmapActivity:isHeatmapActivity(value.heatmapActivity)?value.heatmapActivity:'all',heatmapColor:isHeatmapColor(value.heatmapColor)?value.heatmapColor:DEFAULT_OVERLAYS.heatmapColor,
    heatmapView:value.heatmapView==='processed'?'processed':'original'};
}
export function overlaysFromParams(params) {
  return overlaySettings({hillshade:params.get('hillshade'),heatmap:params.has('strava')?params.get('strava')==='1':undefined,
    hillshadeOpacity:params.has('shadeOpacity')?Number(params.get('shadeOpacity'))/100:undefined,
    heatmapOpacity:params.has('stravaOpacity')?Number(params.get('stravaOpacity'))/100:undefined,
    heatmapActivity:params.get('stravaActivity'),heatmapColor:params.get('stravaColor'),heatmapView:params.get('stravaView')});
}
export function overlaysToParams(params,value) {
  const s=overlaySettings(value),values={hillshade:s.hillshade,strava:s.heatmap?'1':'0',
    shadeOpacity:s.hillshadeOpacity===DEFAULT_OVERLAYS.hillshadeOpacity?null:Math.round(s.hillshadeOpacity*100),
    stravaOpacity:s.heatmapOpacity===DEFAULT_OVERLAYS.heatmapOpacity?null:Math.round(s.heatmapOpacity*100),
    stravaActivity:s.heatmapActivity==='all'?null:s.heatmapActivity,stravaColor:s.heatmapColor===DEFAULT_OVERLAYS.heatmapColor?null:s.heatmapColor,
    stravaView:s.heatmapView==='original'?null:s.heatmapView};
  for(const [key,val]of Object.entries(values))if(val===null)params.delete(key);else params.set(key,String(val));
  return params;
}
