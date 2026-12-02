const TILE='/overlays/hillshade/light-v2/{z}/{x}/{y}.png';
const ATTRIBUTION='Hillshade: Esri, Vantor, Airbus DS, USGS, NGA, NASA, CGIAR and the GIS user community';
function defaultHillshade(style,profile,provider) {
  if(provider.type!=='vector'||profile.id!=='readable'||!profile.rasterLayers||profile.noHillshade)return style;
  const copy=structuredClone(style),id='qtopo-default-global-hillshade';
  copy.sources[id]={type:'raster',tiles:[TILE],tileSize:256,maxzoom:15,attribution:ATTRIBUTION};
  const layer={id,type:'raster',source:id,paint:{'raster-opacity':0.7,'raster-fade-duration':0}};
  const index=copy.layers.findIndex(l=>!['background','fill','raster'].includes(l.type));
  copy.layers.splice(index<0?copy.layers.length:index,0,layer);
  return copy;
}
module.exports={defaultHillshade,ATTRIBUTION};
