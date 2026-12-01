export const WEIGHT_FIELDS = Object.freeze([
  {key:'distance',label:'Distance',min:0.1,max:5,step:0.1,value:1,help:'Higher favours shorter routes.'},
  {key:'ascent',label:'Ascent',min:0,max:40,step:1,value:14,help:'Cost per metre climbed; higher avoids extra climbing.'},
  {key:'descent',label:'Descent',min:0,max:20,step:0.5,value:3,help:'Cost per metre descended.'},
  {key:'crossSlope',label:'Sidehilling',min:0,max:40,step:1,value:12,help:'Higher avoids travel across a slope.'},
  {key:'spur',label:'Spur preference',min:0,max:30,step:1,value:8,help:'Higher favours locally raised crests over their flanks.'},
  {key:'gully',label:'Gully avoidance',min:0,max:30,step:1,value:8,help:'Higher avoids local depressions between banks.'},
  {key:'steepGrade',label:'Steep grades',min:0,max:50,step:1,value:16,help:'Extra penalty beyond 35% uphill or downhill grade.'},
]);
export const DEFAULT_WEIGHTS = Object.freeze(Object.fromEntries(WEIGHT_FIELDS.map(f=>[f.key,f.value])));
export function routingSettings(value) {
  if(value===undefined)return {weights:{...DEFAULT_WEIGHTS},smoothing:true};
  if(!value||typeof value!=='object'||Array.isArray(value)||!value.weights||typeof value.weights!=='object'
    ||Array.isArray(value.weights)||typeof value.smoothing!=='boolean')throw new Error('Invalid routing settings');
  if(Object.keys(value.weights).some(k=>!WEIGHT_FIELDS.some(f=>f.key===k)))throw new Error('Unknown routing weight');
  const weights={};
  for(const field of WEIGHT_FIELDS) {
    const n=value.weights[field.key];
    if(!Number.isFinite(n)||n<field.min||n>field.max)throw new Error(`${field.label} weight must be between ${field.min} and ${field.max}`);
    weights[field.key]=n;
  }
  return {weights,smoothing:value.smoothing};
}
