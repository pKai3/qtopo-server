'use strict';
const {MAPTERHORN_DEM,mapterhornHillshadePaint}=require('../public/map-terrain.mjs');
const {httpError}=require('./utils');
const {hash}=require('./providers');
const {usesRelief}=require('./profiles');

const ID='qtopo-mapterhorn-export';
const RECIPE=1, ATTRIBUTION='https://mapterhorn.com/attribution';
function mapterhornExportProfile(profile){
  return !!profile&&!profile.copyOnly&&!usesRelief(profile.id)&&profile.id!=='default-vector-hillshade';
}
function mapterhornOpacity(value){
  if(typeof value!=='string'||!/^(?:[0-9]|[1-9][0-9]|100)$/.test(value))throw httpError('Mapterhorn hillshade opacity must be a whole percent from 0 to 100',400);
  return Number(value);
}
const mapterhornRasterRevision=(revision,opacity)=>hash(JSON.stringify([revision,ID,RECIPE,opacity]));

function mapterhornRasterStyle(style,opacity,combined=false){
  const result=structuredClone(style);
  // The regular raster renderer disabled the profile's built-in shading.
  // Also replace any actual native hillshade present in an imported style,
  // without disturbing regional masks or ordinary raster imagery.
  const shadeSources=new Set(result.layers.filter(layer=>layer.type==='hillshade').map(layer=>layer.source));
  result.layers=result.layers.filter(layer=>layer.type!=='hillshade');
  for(const source of shadeSources)if(!result.layers.some(layer=>layer.source===source))delete result.sources[source];
  if(!opacity)return result;
  let id=ID;
  while(Object.hasOwn(result.sources,id)||result.layers.some(layer=>layer.id===id))id+='-map';
  result.sources[id]=structuredClone(MAPTERHORN_DEM);
  const index=result.layers.findIndex(layer=>layer.type==='symbol'||(!combined&&!['background','fill','raster'].includes(layer.type)));
  result.layers.splice(index<0?result.layers.length:index,0,{id,type:'hillshade',source:id,paint:mapterhornHillshadePaint(opacity/100)});
  return result;
}
module.exports={mapterhornExportProfile,mapterhornOpacity,mapterhornRasterRevision,mapterhornRasterStyle,MAPTERHORN_EXPORT_ATTRIBUTION:ATTRIBUTION};
