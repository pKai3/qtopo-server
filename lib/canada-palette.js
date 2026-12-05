const PREVIOUS_CANADA_LAND='#D5D7D4';
const CANADA_PALETTE=Object.freeze({land:'#EBE8DF',overview:'#F4F3EC',woodland:'#B6D7A8',glacier:'#ECF5F8'});
const canadaGroundColor=()=>['interpolate',['linear'],['zoom'],7,CANADA_PALETTE.overview,9,CANADA_PALETTE.land];

// Migrate only the exact layer/source/color triples shipped by QTopo. Installed
// styles are user-editable: preserve changed colors, expressions, patterns,
// boundaries, labels, zoom ranges, and unrelated layers with similar names.
const LEGACY_FILLS=new Map([
  ['World/Glaciers/World/(5-12)/2',['Glaciers/World/(5-12)','rgba(250,250,250,0.2)','glacier']],
  ['Administrative Features/Geopolitical Region/Canada/(0-2)',['Geopolitical Region/Canada/(0-2)','#E0E0E0','land']],
  ['Administrative Features/Geopolitical Region/Small/(2-3)/Canada',['Geopolitical Region/Small/(2-3)','#FAFAF5','land']],
  ['Administrative Features/Geopolitical Region/Small/(2-3)/International',['Geopolitical Region/Small/(2-3)','#F1F1F1','land']],
  ['Administrative Features/Geopolitical Region/Medium/(5-7)/Canada',['Geopolitical Region/Medium/(5-7)','#FAFAF5','land']],
  ['Administrative Features/Geopolitical Region/Medium/(5-7)/International',['Geopolitical Region/Medium/(5-7)','#F1F1F1','land']],
  ['Administrative Features/Geopolitical Region/Large/(7-10)/International',['Geopolitical Region/Large/(7-10)','#F1F1F1','land']],
  ['Administrative Features/Geopolitical Region/Large/(7-10)/Canada',['Geopolitical Region/Large/(7-10)','#FAFAF5','land']],
  ['Administrative Features/Geopolitical Region/250K/(10-12)/Canada',['Geopolitical Region/250K/(10-12)/Canada','#FAFAF5','land']],
  ['Administrative Features/Geopolitical Boundary/(12-24)/Canada',['Geopolitical Boundary/(12-24)/Canada','#FAFAF5','land']],
  ['Administrative Features/Geopolitical Region/International/(9-24)',['Geopolitical Region/International/(9-24)','#F1F1F1','land']],
  ['Administrative Features/Geopolitical Region/(4-24)/USA/1',['Geopolitical Region/(4-24)/USA','#F1F1F1','land']],
  ['Land Features/Wooded Area/USA/(9-24)',['Land Features/Wooded Area/USA/(9-24)','#E4F1E1','woodland']],
  ['Land Features/Wooded Area/(9-24)',['Land Features/Wooded Area/(9-24)','#E4F1E1','woodland']],
  ['Land Features/Wooded Area/(11-24)',['Land Features/Wooded Area/(11-24)','#E4F1E1','woodland']],
  ['International Island/(11-24)/International',['International Island/(11-24)','#F5F5F5','land']],
  ['Land Features/Island/(4-7)/Canada',['Island/(4-7)','#FAFAF5','land']],
  ['Land Features/Island/(4-7)/United States of America',['Island/(4-7)','#F5F5F5','land']],
  ['Land Features/Island/(7-9)',['Island/(7-9)','#FAFAFA','land']],
  ['Land Features/Island/(7-10)',['Island/(7-10)','#FAFAFA','land']],
  ['Land Features/Woods/Island/(9-11)',['Woods/Island/(9-11)','#E4F1E1','woodland']],
  ['Snow and Ice/Glaciers_Large/(6-9)/2',['Glaciers_Large/(6-9)','#FAFAF5','glacier']],
  ['Snow and Ice/Glaciers/(9-24)/2',['Glaciers/(9-24)','#FAFAF5','glacier']],
]);
// Use World Topo's stock ocean/lake ramp and its separate watercourse
// colour. Canada's source has no depth classes, so its ocean matches the
// shallow marine base, not the extra World bathymetry bands.
const worldLayers=require('../styles/world.style.json').layers;
const worldPaint=(id,key)=>worldLayers.find(layer=>layer.id===id).paint[key];
const cameraColor=value=>value.stops?['interpolate',['linear'],['zoom'],...value.stops.flat()]:value;
const CANADA_OCEAN='Background/Waterbody/Oceans/(1-7)/1';
const stockOceanColor=cameraColor(worldPaint('Marine area/bathymetry depth 1','fill-color'));
const stockWaterLayers=new Map(require('../styles/canada.style.json').layers.flatMap(layer=>{
  if(layer.source!=='esri')return [];
  const family=layer['source-layer']||'',fill=layer.type==='fill',line=layer.type==='line';
  if(fill&&layer.paint?.['fill-color']==='#BFE9FF'&&/^(?:(?:Background\/)?Waterbody\b|Rapids\/Reef\/Rocks\/Polygon)/.test(family)){
    const color=layer.id===CANADA_OCEAN?stockOceanColor:cameraColor(worldPaint('Water area large scale/Lake or river','fill-color'));
    return [[layer.id,{family,key:'fill-color',color}]];
  }
  if(line&&layer.paint?.['line-color']==='#BFE9FF'&&/^Watercourse\//.test(family)){
    return [[layer.id,{family,key:'line-color',color:['step',['zoom'],worldPaint('Water line medium scale','line-color'),7,worldPaint('Water line large scale','line-color')]}]];
  }
  if(line&&layer.paint?.['line-color']==='#BFE9FF'&&/^Waterbody On Island Inside Waterbody\//.test(family)){
    return [[layer.id,{family,key:'line-color',color:cameraColor(worldPaint('Water area large scale/Lake or river','fill-color'))}]];
  }
  return [];
}));
function applyWorldWaterPalette(layer){
  const stock=stockWaterLayers.get(layer.id);
  if(stock&&layer.source==='esri'&&layer['source-layer']===stock.family
      &&layer.type===stock.key.split('-')[0]&&layer.paint?.[stock.key]==='#BFE9FF'
      &&!layer.paint?.['fill-pattern']&&!layer.paint?.['line-pattern']) {
    layer.paint={...layer.paint,[stock.key]:structuredClone(stock.color)};
  }
}
const woodlandZoom=id=>Number(/^Land Features\/Wooded Area\/(?:USA\/)?\((9|11)-24\)$/.exec(id)?.[1]);
const woodlandFade=(start,first=0)=>['interpolate',['linear'],['zoom'],start,first,start+1,1];
function canadaWoodlandRasterStyle(style) {
  for(const layer of style.layers||[]) {
    const start=woodlandZoom(layer.id);
    if(start&&JSON.stringify(layer.paint?.['fill-opacity'])===JSON.stringify(woodlandFade(start))) {
      layer.paint={...layer.paint,'fill-opacity':woodlandFade(start,.33)};
    }
  }
  return style;
}
function normalizeCanadaPalette(style) {
  for(const layer of style.layers||[]) {
    applyWorldWaterPalette(layer);
    const legacy=LEGACY_FILLS.get(layer.id);
    const fill=layer.paint?.['fill-color'];
    if(layer.type==='fill'&&legacy&&layer['source-layer']===legacy[0]
      &&(fill===legacy[1]||(legacy[2]==='land'&&fill===PREVIOUS_CANADA_LAND))) {
      layer.paint={...layer.paint,'fill-color':CANADA_PALETTE[legacy[2]]};
    } else if(layer.id==='qtopo-canada-background'&&layer.type==='background'&&['#F1F1F1',PREVIOUS_CANADA_LAND].includes(layer.paint?.['background-color'])) {
      layer.paint={...layer.paint,'background-color':CANADA_PALETTE.land};
    }
    // Fade the thematic woodland layer, not the island land masks: those
    // must stay opaque so water never shows through a wooded island.
    const woodZoom=woodlandZoom(layer.id);
    if(woodZoom&&legacy?.[2]==='woodland'&&layer.source==='esri'&&layer.type==='fill'
      &&layer['source-layer']===legacy[0]&&layer.minzoom===woodZoom
      &&layer.paint?.['fill-color']===CANADA_PALETTE.woodland
      &&layer.paint['fill-opacity']===undefined&&!layer.paint['fill-pattern']) {
      layer.paint={...layer.paint,'fill-opacity':woodlandFade(woodZoom)};
    }
    if(legacy?.[2]==='land'&&layer.source==='esri'&&layer.type==='fill'&&layer['source-layer']===legacy[0]
      &&(layer.minzoom??0)<9&&layer.paint?.['fill-color']===CANADA_PALETTE.land) {
      layer.paint={...layer.paint,'fill-color':canadaGroundColor()};
    } else if(layer.id==='qtopo-canada-background'&&layer.type==='background'&&layer.paint?.['background-color']===CANADA_PALETTE.land) {
      layer.paint={...layer.paint,'background-color':canadaGroundColor()};
    }
  }
  return style;
}

const LAND_ZOOM_WINDOWS=new Map([
  ['Administrative Features/Geopolitical Region/Canada/(0-2)',['Geopolitical Region/Canada/(0-2)',0,2]],
  ['Administrative Features/Geopolitical Region/Small/(2-3)/Canada',['Geopolitical Region/Small/(2-3)',2,5]],
  ['Administrative Features/Geopolitical Region/Small/(2-3)/International',['Geopolitical Region/Small/(2-3)',2,5]],
  ['Administrative Features/Geopolitical Region/Medium/(5-7)/Canada',['Geopolitical Region/Medium/(5-7)',5,7]],
  ['Administrative Features/Geopolitical Region/Medium/(5-7)/International',['Geopolitical Region/Medium/(5-7)',5,7]],
  ['Administrative Features/Geopolitical Region/Large/(7-10)/Canada',['Geopolitical Region/Large/(7-10)',7,10]],
  ['Administrative Features/Geopolitical Region/Large/(7-10)/International',['Geopolitical Region/Large/(7-10)',7,10]],
  ['Administrative Features/Geopolitical Region/250K/(10-12)/Canada',['Geopolitical Region/250K/(10-12)/Canada',10,12]],
]);

// z7 tiles can be picked before the camera reaches z7. Overlap the native
// lake and island fills with the matching land so the coastline stays intact.
const Z7_WATER_FILLS=new Map([
  ['Hydro Features/Waterbody/Large/Sparse/(7-10)',['Waterbody/Large/Sparse/(7-10)',10]],
  ['Land Features/Island/(7-9)',['Island/(7-9)',9]],
  ['Land Features/Island/(7-10)',['Island/(7-10)',10]],
  ...['Permanent','Intermittent/2','Intermittent/1'].map(type=>['Hydro Features/Waterbody On Island Inside Waterbody/(7-9)/'+type,['Waterbody On Island Inside Waterbody/(7-9)',9]]),
]);

// CBMT parent tiles carry a full-tile ocean underneath their land polygons.
// MapLibre builds parent buckets at the tile zoom but paints them at the current
// camera zoom. Hiding the parent's land at its original maxzoom exposes that
// ocean over inland ground while the detailed child loads. Keep these native
// land masks usable when overzoomed; the replacement tile supplies its own
// detail, and finer land layers still paint above coarser ones. Do not widen
// glacier, water or label ranges, or replace a user's customized zoom limits.
function retainCanadaLandFallbacks(style) {
  for(const layer of style.layers||[]) {
    // Around z12 the tilted map can already use detailed tiles while the
    // fractional camera zoom still excludes the detailed land fill. Overlap
    // the gate with the preceding range; only tiles carrying this polygon draw it.
    const detailed='Geopolitical Boundary/(12-24)/Canada';
    const nativeLand=layer.id==='Administrative Features/'+detailed&&layer['source-layer']===detailed;
    const nativeWater=layer['source-layer']==='Waterbody/50k/(12-24)'
      &&/^Hydro Features\/Waterbody\/50k\/\(12-24\)\/(Permanent|Liquid Waste|Intermittent\/[12])$/.test(layer.id);
    // Activate the matching detailed inland water together with the land,
    // otherwise the land mask would temporarily cover real lakes.
    if((nativeLand||nativeWater)&&layer.type==='fill'&&layer.source==='esri'
      &&layer.minzoom===12&&layer.maxzoom===undefined)layer.minzoom=11;
    const z7Water=Z7_WATER_FILLS.get(layer.id);
    if(z7Water&&layer.type==='fill'&&layer.source==='esri'&&layer['source-layer']===z7Water[0]&&layer.minzoom===7&&layer.maxzoom===z7Water[1])layer.minzoom=6;
    const native=LAND_ZOOM_WINDOWS.get(layer.id);
    if(native&&layer.type==='fill'&&layer.source==='esri'&&layer['source-layer']===native[0]
      &&(layer.minzoom??0)===native[1]&&layer.maxzoom===native[2]){
      if(native[1]===7)layer.minzoom=6;
      delete layer.maxzoom;
    }
  }
  return style;
}

// Native coarse lake polygons cover their islands; subsequent island fills
// cut the land back out. Our hillshade insertion precedes the first stroke,
// which originally appeared before those island fills and was erased by them.
// Preserve every fill's relative order, but place the earlier native strokes
// and labels after the last island/water mask. All browser and PNG hillshade
// modes then use the same insertion point, above islands and below contours.
function orderCanadaIslandRelief(style) {
  const end=style.layers.findLastIndex(layer=>layer.source==='esri'&&layer.type==='fill'
    &&/^Waterbody On Island Inside Waterbody\//.test(layer['source-layer']||''));
  if(end<0)return style;
  const before=style.layers.slice(0,end+1),detail=before.filter(layer=>layer.source==='esri'
    &&['line','symbol'].includes(layer.type));
  if(!detail.length)return style;
  const moved=new Set(detail);
  style.layers=[...before.filter(layer=>!moved.has(layer)),...detail,...style.layers.slice(end+1)];
  return style;
}
function isStockCanadaWaterFill(layer) {
  const stock=stockWaterLayers.get(layer.id.slice('canada:'.length));
  return stock?.key==='fill-color'&&layer['source-layer']===stock.family
    &&!layer.paint?.['fill-pattern']&&JSON.stringify(layer.paint?.['fill-color'])===JSON.stringify(stock.color);
}
module.exports={canadaWoodlandRasterStyle,isStockCanadaWaterFill,CANADA_PALETTE,canadaGroundColor,normalizeCanadaPalette,retainCanadaLandFallbacks,orderCanadaIslandRelief};
