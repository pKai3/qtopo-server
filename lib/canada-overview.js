// Overview-only cartography from Esri's World Topographic Canadian Style:
// https://www.arcgis.com/sharing/rest/content/items/6d0ed88458c6429d99331260fb7bf2b0/resources/styles/root.json
// Its source is the same World_Basemap_v2 service already cached by /vector/world.
// These are display polygons, not additional Canadian routing inputs.
const CANADA_OVERVIEW_SOURCE='qtopo-canada-overview';
const CANADA_OVERVIEW_PREFIX='Canada overview/';
const overviewLayers=[
  {id:'Vegetation/High density','source-layer':'Vegetation small scale',filter:['==','_symbol',0],maxzoom:9,
    paint:{'fill-color':'#e4edcf','fill-opacity':['interpolate',['linear'],['zoom'],0,.5,8,.5,9,0]}},
  {id:'Vegetation/Low density','source-layer':'Vegetation small scale',filter:['==','_symbol',1],maxzoom:9,
    paint:{'fill-color':'#e4edcf','fill-opacity':['interpolate',['linear'],['zoom'],0,.75,3,.5,8,.5,9,0]}},
  {id:'Forest or park/National','source-layer':'Admin0 forest or park',minzoom:6,maxzoom:10,
    paint:{'fill-color':'#d1edc4','fill-opacity':['interpolate',['linear'],['zoom'],6,.09,9,.12,10,0]}},
  {id:'Forest or park/Regional','source-layer':'Admin1 forest or park',minzoom:6,maxzoom:10,
    paint:{'fill-color':['interpolate',['linear'],['zoom'],5,'#d4e4b8',8,'#d1edc4'],
      'fill-outline-color':'#adbd85','fill-opacity':['interpolate',['linear'],['zoom'],6,.37,9,.37,10,0]}},
];

function addCanadaOverview(style) {
  // Entirely custom basemaps need not contain the federal land hierarchy.
  const index=style.layers.findLastIndex(layer=>layer.type==='fill'&&layer.source==='esri'
    &&/^Geopolitical (?:Region|Boundary)\//.test(layer['source-layer']||''));
  if(index<0)return style;
  style.sources[CANADA_OVERVIEW_SOURCE]={type:'vector',tiles:['/vector/world/{z}/{x}/{y}.pbf'],
    minzoom:0,maxzoom:9,bounds:[-180,-85.0511287798066,180,85.0511287798066],
    attribution:'Overview land cover: Esri, TomTom, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors, and the GIS User Community'};
  const existing=new Set(style.layers.map(layer=>layer.id));
  const additions=overviewLayers.map(layer=>({type:'fill',source:CANADA_OVERVIEW_SOURCE,...structuredClone(layer),
    id:CANADA_OVERVIEW_PREFIX+layer.id})).filter(layer=>!existing.has(layer.id));
  // Above native land, below native water, ice, wooded areas, roads and labels.
  // Large islands (including Vancouver Island) are in the land hierarchy;
  // the later island-in-water masks remain authoritative for small lake islands.
  style.layers.splice(index+1,0,...additions);
  return style;
}
module.exports={CANADA_OVERVIEW_SOURCE,CANADA_OVERVIEW_PREFIX,addCanadaOverview};
