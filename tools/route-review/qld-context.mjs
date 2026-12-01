export const QLD_CONTEXT_SOURCE='qld-context';
export const VEGETATION_CATEGORIES=Object.freeze([
  {name:'Vegetation',color:'#95b47e'},
  {name:'Rainforest',color:'#4c9266'},
  {name:'Forest Plantation',color:'#a2a35c'},
  {name:'Mangrove',color:'#3d8b83'},
]);
const vegetation=new Map(VEGETATION_CATEGORIES.map(c=>[c.name,c.color]));
const water=new Set(['Seas','Canal Area','Pondage Areas','Lake (Large Scale)','Lake (Small Scale)',
  'Watercourse Areas','Watercourse (Large Scale)','Watercourse (Small Scale)',
  'Land Subject To Inundation','Swamp','Saline Coastal Flat','Waterfalls']);

export function qldContextApplies(c) {
  return [c?.source?.url,c?.water?.url].some(value=>{
    try{return new URL(value).hostname.endsWith('.qld.gov.au');}catch{return false;}
  });
}

// Select the existing QTopo style's water and vegetation layers. Tile requests
// go straight to QTopo's normal provider/cache/value-normalization endpoint.
// There is no second tile fetcher, tile store or decoding implementation.
export function qldContextStyle(style,origin) {
  if(style?.version!==8||!Array.isArray(style.layers)||!style.sources)throw new Error('QTopo style is unavailable');
  const layers=[];
  for(const original of style.layers) {
    const sourceLayer=original['source-layer'],category=sourceLayer?.replace(/\/label$/,'');
    const group=vegetation.has(category)?'vegetation':water.has(category)?'water':null;
    if(!group||!['fill','line','symbol','circle'].includes(original.type)||style.sources[original.source]?.type!=='vector')continue;
    const layer=structuredClone(original);
    layer.id=`qld-context-${layers.length}`;layer.source=QLD_CONTEXT_SOURCE;
    layer.metadata={'qtopo:group':group,'qtopo:category':category};
    layer.layout={...layer.layout};layer.paint={...layer.paint};
    // The terrain viewer already has local glyphs and needs no sprite bundle.
    for(const key of Object.keys(layer.layout))if(key.startsWith('icon-'))delete layer.layout[key];
    for(const key of Object.keys(layer.paint))if(key.startsWith('icon-')||key.endsWith('-pattern'))delete layer.paint[key];
    if(layer.type==='symbol') {
      if(!layer.layout['text-field'])continue;
      layer.layout['text-font']=['Open Sans Regular,Arial Unicode MS Regular'];
      layer.layout['text-size']=11;
      layer.paint['text-halo-color']='#f7f8ee';layer.paint['text-halo-width']=1.4;
    }
    if(group==='vegetation'&&layer.type==='fill') {
      layer.paint['fill-color']=vegetation.get(category);
      layer.paint['fill-opacity']=category==='Vegetation'?0.22:0.3;
    }
    layers.push(layer);
  }
  if(!layers.some(l=>l.metadata['qtopo:group']==='water')||!layers.some(l=>l.metadata['qtopo:group']==='vegetation'))
    throw new Error('QTopo style has no Queensland water or vegetation layers');
  return {source:{type:'vector',tiles:[`${origin}/vector/qld/{z}/{x}/{y}.pbf?values=2`],
    minzoom:2,maxzoom:18,bounds:[137.8,-29.2,162.7,-9],attribution:'© State of Queensland'},
    layers:[...layers.filter(l=>l.metadata['qtopo:group']==='vegetation'),...layers.filter(l=>l.metadata['qtopo:group']==='water')]};
}

export function applyQldContext(map,context,visibility) {
  if(!map.getSource(QLD_CONTEXT_SOURCE))map.addSource(QLD_CONTEXT_SOURCE,context.source);
  for(const layer of context.layers) {
    if(!map.getLayer(layer.id))map.addLayer({...layer,layout:{...layer.layout,visibility:visibility[layer.metadata['qtopo:group']]?'visible':'none'}},layer.type==='symbol'?'boundary':'water-fill');
    map.setLayoutProperty(layer.id,'visibility',visibility[layer.metadata['qtopo:group']]?'visible':'none');
  }
}
