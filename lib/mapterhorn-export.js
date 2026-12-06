'use strict';
const {MAPTERHORN_DEM,GLO30_HILLSHADE_SOURCE,mapterhornHillshadePaint}=require('../public/map-terrain.mjs');
const {httpError}=require('./utils');
const {hash}=require('./providers');
const {usesRelief}=require('./profiles');

const ID='qtopo-mapterhorn-export';
const RECIPE=1, ATTRIBUTION='https://mapterhorn.com/attribution';
function mapterhornExportProfile(profile){
  return !!profile&&!profile.copyOnly&&!usesRelief(profile.id)&&profile.id!=='default-vector-hillshade';
}
function mapterhornOpacity(value,mode='Mapterhorn'){
  if(typeof value!=='string'||!/^(?:[0-9]|[1-9][0-9]|100)$/.test(value))throw httpError(mode+' hillshade opacity must be a whole percent from 0 to 100',400);
  return Number(value);
}
const mapterhornRasterRevision=(revision,opacity,mode='mapterhorn')=>hash(JSON.stringify([revision,mode==='glo30'?'qtopo-glo30-export':ID,RECIPE,opacity]));

function mapterhornRasterStyle(style,opacity,combined=false,mode='mapterhorn'){
  const result=structuredClone(style);
  // The regular raster renderer disabled the profile's built-in shading.
  // Also replace any actual native hillshade present in an imported style,
  // without disturbing regional masks or ordinary raster imagery.
  const shadeSources=new Set(result.layers.filter(layer=>layer.type==='hillshade').map(layer=>layer.source));
  result.layers=result.layers.filter(layer=>layer.type!=='hillshade');
  for(const source of shadeSources)if(!result.layers.some(layer=>layer.source===source))delete result.sources[source];
  if(!opacity)return result;
  const glo30=mode==='glo30';
  let id=glo30?'qtopo-glo30-export':ID;
  while(Object.hasOwn(result.sources,id)||result.layers.some(layer=>layer.id===id))id+='-map';
  result.sources[id]=structuredClone(glo30?GLO30_HILLSHADE_SOURCE:MAPTERHORN_DEM);
  const index=result.layers.findIndex(layer=>layer.type==='symbol'||(!combined&&!['background','fill','raster'].includes(layer.type)));
  const shade=glo30?{id,type:'raster',source:id,minzoom:GLO30_HILLSHADE_SOURCE.minzoom,paint:{'raster-opacity':opacity/100,'raster-fade-duration':0}}:
    {id,type:'hillshade',source:id,paint:mapterhornHillshadePaint(opacity/100)};
  result.layers.splice(index<0?result.layers.length:index,0,shade);
  return result;
}
module.exports={mapterhornExportProfile,mapterhornOpacity,mapterhornRasterRevision,mapterhornRasterStyle,MAPTERHORN_EXPORT_ATTRIBUTION:ATTRIBUTION};
