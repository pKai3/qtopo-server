const TILE='/overlays/hillshade/light-v3/{z}/{x}/{y}.png';
const ATTRIBUTION='Hillshade: Esri, Vantor, Airbus DS, USGS, NGA, NASA, CGIAR and the GIS user community';
const vectorStyle=require('../public/vector-hillshade.json');
const VECTOR_PRESET_OPACITY=0.7;
const VECTOR_STYLE_OPACITY_SCALE=0.4;
function defaultHillshade(style,profile,provider) {
  if(provider.type!=='vector'||!['readable','default-vector-hillshade'].includes(profile.id)||!profile.rasterLayers||profile.noHillshade)return style;
  const copy=structuredClone(style),id='qtopo-default-global-hillshade';
  let layer;
  if(profile.id==='default-vector-hillshade') {
    // Reuse the exact browser/standalone vector recipe and apply the preset's
    // 70% strength once. Native draws these polygons in this map render; it
    // never starts a nested raster render for the hillshade overlay.
    const original=vectorStyle.layers[0];
    copy.sources[id]=structuredClone(vectorStyle.sources[original.source]);
    layer={...structuredClone(original),id,source:id,paint:{...structuredClone(original.paint),
      'fill-opacity':['*',VECTOR_PRESET_OPACITY,structuredClone(original.paint['fill-opacity'])]}};
  } else {
    copy.sources[id]={type:'raster',tiles:[TILE],tileSize:256,maxzoom:15,attribution:ATTRIBUTION};
    layer={id,type:'raster',source:id,paint:{'raster-opacity':0.7,'raster-fade-duration':0}};
  }
  const index=copy.layers.findIndex(l=>!['background','fill','raster'].includes(l.type));
  copy.layers.splice(index<0?copy.layers.length:index,0,layer);
  return copy;
}
module.exports={defaultHillshade,ATTRIBUTION,VECTOR_PRESET_OPACITY,VECTOR_STYLE_OPACITY_SCALE};
