const defaultQld = require('../styles/readable.json').styles.qld;
const defaultNsw = require('../styles/readable.json').styles.nsw;
const world = require('../styles/world.style.json');
const { expression: { createPropertyExpression }, latest } = require('@maplibre/maplibre-gl-style-spec');

const HARMONY_PROFILES = new Set(['readable', 'default-vector-hillshade', 'default-computed-hillshade',
  'hillshade', 'nsw-2m', 'mobile', 'mobile-2x', 'mobile-3x']);
const OVERVIEW_SOURCE = 'qtopo-qld-overview';
const roadSources = {
  nsw: new Set(['AggregatedWay', 'RoadAgg_Main', 'RoadAgg_M', 'RoadAgg_M Local Roads L13', 'RoadSegment Tunnel', 'RoadSegment Bridge']),
  vic: new Set(['TR_ROAD', 'TR_ROAD_Tunnels', 'VMLITE_TR_ROAD_Mid', 'VMLITE_TR_ROAD_State', 'Local Roads', 'Private Road']),
};

function roadClass(name) {
  if (/Motorway|Highway|PrimaryRoad|Freeway/.test(name)) return 'highway';
  if (/Secondary|SubArterial|Arterial/.test(name)) return 'secondary';
  if (/Connector|Distributor|Collector|DedicatedBus/.test(name)) return 'connector';
  if (/Local|Minor Road/.test(name)) return 'local';
  if (/Restricted|Private Road/.test(name)) return 'restricted';
  if (/Track/.test(name) && !/Non vehicular/.test(name)) return 'track';
  return null;
}
function symbol(layer) {
  const f=layer.filter;
  return f?.[0]==='=='&&f[1]==='_symbol'&&Number.isInteger(f[2])?f[2]:null;
}
function targetClass(layer, provider) {
  if(layer.type!=='line'||!roadSources[provider]?.has(layer['source-layer']))return null;
  if(provider==='vic') {
    if(layer['source-layer']==='VMLITE_TR_ROAD_State')return 'highway';
    if(layer['source-layer']==='VMLITE_TR_ROAD_Mid')return ['highway','highway','secondary','secondary','connector'][symbol(layer)]||null;
    if(layer['source-layer']==='Private Road')return 'restricted';
  }
  return roadClass(layer.id);
}
function stops(value) {
  if(typeof value==='number')return [[0,value],[24,value]];
  if(Array.isArray(value)&&value[0]==='interpolate'&&value[1]?.[0]==='linear'&&value[2]?.[0]==='zoom') {
    const result=[];for(let i=3;i<value.length;i+=2){if(typeof value[i+1]!=='number')return null;result.push([value[i],value[i+1]]);}return result;
  }
  return null;
}
function at(points,z) {
  for(let i=1;i<points.length;i++)if(z<=points[i][0]){
    const [a,x]=points[i-1],[b,y]=points[i];return x+(y-x)*Math.max(0,(z-a)/(b-a));
  }
  return points.at(-1)[1];
}
function expression(points) {return ['interpolate',['linear'],['zoom'],...points.flat()];}
function combine(a,b,calculate) {
  const aa=stops(a),bb=stops(b);return expression([...new Set([...aa,...bb].map(v=>v[0]))].sort((x,y)=>x-y).map(z=>[z,calculate(at(aa,z),at(bb,z))]));
}
function portableColor(value = '#000000') {
  const parsed = createPropertyExpression(value, 'line-color', latest.paint_line['line-color']);
  // QLD feature fields do not describe NSW/Victoria features. Only transfer
  // colours that are constant or depend on the common map zoom.
  return parsed.result === 'success' && ['constant', 'camera'].includes(parsed.value.kind) ? value : null;
}
function compatibleCasing(fill, casing) {
  if (!fill || !casing) return false;
  const inner = stops(fill['line-width']), outer = stops(casing['line-width']);
  return [...inner, ...outer].every(([z]) => at(outer, z) >= at(inner, z));
}
function referenceRoad(reference, category, casing=false) {
  const pick=(style,source)=>style.layers.find(layer=>layer.type==='line'&&layer['source-layer']===source
    &&roadClass(layer.id)===category&&layer.id.endsWith('/casing')===casing&&!/Tunnel|Bridge/.test(layer.id));
  const low=pick(reference,'Roads (Medium Detail)')||pick(defaultQld,'Roads (Medium Detail)');
  const high=pick(reference,'Roads (High Detail)')||pick(defaultQld,'Roads (High Detail)');
  if(!low||!high)return null;
  const a=stops(low.paint?.['line-width']),b=stops(high.paint?.['line-width']);
  const color=portableColor(low.paint?.['line-color']);
  if(!a||!b||color===null)return null;
  const curve=[...a.filter(([z])=>z<13),[13,at(b,13)],...b.filter(([z])=>z>13)];
  if(curve.length<2)return null;
  return {...structuredClone(low.paint), 'line-color':structuredClone(color),
    'line-width':expression(curve)};
}
function roadHarmony(layers,provider,reference) {
  layers=layers.filter(l=>!l.metadata?.['qtopo:road-casing']);
  const references=new Map(),extra=new Map();
  for(const layer of layers) {
    const category=targetClass(layer,provider);if(!category)continue;
    if(!references.has(category))references.set(category,{fill:referenceRoad(reference,category),casing:referenceRoad(reference,category,true)});
    const {fill,casing}=references.get(category),uncased=category==='track'||category==='restricted';
    // Live profiles can use valid width expressions this numeric curve merger
    // cannot represent. Leave that class intact rather than resize half a road
    // or produce negative edge widths from an inverted fill/casing pair.
    if(!fill||(!uncased&&!compatibleCasing(fill,casing)))continue;
    const p=layer.paint||{},part=layer.id.split('/').at(-1);
    const offset=p['line-offset']===undefined?null:stops(p['line-offset']);
    if(p['line-offset']!==undefined&&(!offset||new Set(offset.map(([,value])=>Math.sign(value))).size>1))continue;
    const middleNumeric=provider==='vic'&&layer['source-layer']==='VMLITE_TR_ROAD_Mid'&&/^\d$/.test(layer.id.split('VMLITE_TR_ROAD_Mid/')[1]);
    const single=middleNumeric||!/^\d$/.test(part)||['Local Roads','Private Road'].includes(layer['source-layer']);
    const isCasing=!single&&part!=='0'&&casing;
    const selected=isCasing?casing:fill;
    layer.paint={...p,'line-color':selected['line-color'],'line-width':structuredClone(selected['line-width'])};
    if(/DedicatedBus/.test(layer.id))layer.paint['line-color']=p['line-color'];
    if(uncased) {
      if(fill['line-dasharray'])layer.paint['line-dasharray']=structuredClone(fill['line-dasharray']);
      delete layer.paint['line-offset'];
    } else if(offset) {
      const sign=Math.sign(offset[0][1]);
      if(sign) {
        layer.paint['line-offset']=combine(fill['line-width'],casing['line-width'],(inner,outer)=>sign*(inner+outer)/4);
        layer.paint['line-width']=combine(fill['line-width'],casing['line-width'],(inner,outer)=>(outer-inner)/2);
      }
    } else if(isCasing&&part==='2'&&/Bridge/.test(layer['source-layer'])) {
      // Retain a bridge's outer edge/deck distinction at the new road width.
      layer.paint['line-width']=combine(fill['line-width'],casing['line-width'],(inner,outer)=>2*outer-inner);
    }
    if(/Tunnel/.test(layer['source-layer']))layer.paint['line-opacity']=0.7;
    if(provider==='vic'&&single&&casing&&Math.max(7,layer.minzoom??0)<(layer.maxzoom??24)) {
      extra.set(layer.id,{...structuredClone(layer),id:`${layer.id}/qtopo-casing`,minzoom:Math.max(7,layer.minzoom??0),
        metadata:{...layer.metadata,'qtopo:road-casing':true},paint:{...layer.paint,'line-color':casing['line-color'],'line-width':structuredClone(casing['line-width'])}});
    }
  }
  return layers.flatMap(l=>extra.has(l.id)?[extra.get(l.id),l]:[l]);
}
function paintFor(reference,id) {return structuredClone((reference.layers.find(l=>l.id===id)||defaultQld.layers.find(l=>l.id===id))?.paint||{});}
function vicPalette(style,reference) {
  for(const layer of style.layers) {
    const source=layer['source-layer'],s=symbol(layer),p=layer.paint||{};let role;
    if(layer.type==='fill') {
      if(source==='FR_FRAMEWORK_AREA_POLYGON - Sea:1')role=s===2?'seas':'mainland';
      else if(source==='FR_FRAMEWORK_AREA_POLYGON - Sea:2')role='seas';
      else if(source==='PLMGEN')role=[0,3].includes(s)?'state-forest':[4,5].includes(s)?'national-park':null;
      else if(source==='plmgen'||source==='FOI_POLYGON_Parks')role='national-park';
      else if(['Urban Area','VMLITE_BUILT_UP_AREA'].includes(source))role='urban-area';
      else if(source==='foi_polygon:3')role='sports-fields';
      else if(/^(?:HY_WATER_AREA_POLYGON|VMLITE_HY_WATER_AREA|Waterbody - Pondage|Hydro$)/.test(source||'')&&p['fill-color'])role='lake-small';
      else if(source==='Coastal and Land Features'&&s===0&&p['fill-color'])role='sand';
      if(role) {
        const ref=paintFor(reference,role);layer.paint={...p,'fill-color':ref['fill-color'],'fill-opacity':ref['fill-opacity']??1};
        if(p['fill-outline-color']&&role==='lake-small')layer.paint['fill-outline-color']=paintFor(reference,'shoreline')['line-color'];
      }
    } else if(layer.type==='line'&&/^(?:HY_WATER|VMLITE_HY_WATER|Waterbody - Pondage)/.test(source||'')) {
      layer.paint={...p,'line-color':paintFor(reference,'watercourses-small')['line-color']};
    }
  }
}

function harmonizeStateStyle(style,provider,reference=defaultQld) {
  if(!roadSources[provider])return style;
  const copy=structuredClone(style);copy.layers=roadHarmony(copy.layers,provider,reference);
  if(provider==='vic')vicPalette(copy,reference);
  if(provider==='nsw')for(const layer of copy.layers)if(layer.type==='fill'&&layer['source-layer']==='FuzzyExtentWaterArea'&&symbol(layer)===2) {
    layer.paint={...layer.paint,'fill-color':paintFor(reference,'seas')['fill-color']};
  }
  copy.metadata={...copy.metadata,'qtopo:state-harmony':1};
  return copy;
}

// QLD's upstream overview tiles omit parks/vegetation and omit river geometry
// below z6. Reuse only these World environment classes, clipped to Queensland.
// No World roads, settlements, terrain shading or borders are imported.
function qldOverviewContext(style,{nswStyle=defaultNsw,worldStyle=world}={}) {
  const copy=structuredClone(style);if(copy.sources[OVERVIEW_SOURCE])return copy;
  const fills=[],lines=[],waterPaint=nswStyle.layers.find(l=>l.id==='NamedWatercourse')?.paint||defaultNsw.layers.find(l=>l.id==='NamedWatercourse').paint;
  for(const original of worldStyle.layers) {
    const source=original['source-layer'];let role,maxzoom=7;
    if(source==='Vegetation small scale')role=symbol(original)===0?'state-forest':'vegetation';
    else if(source==='Admin0 forest or park'||source==='Admin1 forest or park')role='national-park';
    else if(/^Water area (small|medium) scale$/.test(source||'')){role='lake-small';maxzoom=6;}
    else if(/^Water line (small|medium) scale$/.test(source||'')){role='watercourses-small';maxzoom=6;}
    if(!role||!['fill','line'].includes(original.type))continue;
    const minzoom=role==='national-park'?0:original.minzoom??0,ceiling=Math.min(maxzoom,original.maxzoom??24);if(minzoom>=ceiling)continue;
    const layer={...structuredClone(original),id:`${OVERVIEW_SOURCE}/${original.id}`,source:OVERVIEW_SOURCE,minzoom,maxzoom:ceiling,
      metadata:{...original.metadata,'qtopo:overview-context':true}};
    if(layer.type==='fill') {
      const ref=paintFor(copy,role);layer.paint={'fill-color':ref['fill-color'],'fill-opacity':ref['fill-opacity']??1,'fill-antialias':false};fills.push(layer);
    } else {layer.paint={'line-color':waterPaint['line-color'],'line-width':structuredClone(waterPaint['line-width'])};lines.push(layer);}
  }
  copy.sources[OVERVIEW_SOURCE]={type:'vector',tiles:['/vector/world/{z}/{x}/{y}.pbf?region=qld'],minzoom:0,maxzoom:6,
    bounds:[137.8,-29.2,162.7,-9],attribution:'Overview water and vegetation: Esri and the GIS User Community'};
  let afterGround=0;copy.layers.forEach((l,i)=>{if(l.type==='background'||['Mainland','Island','Seas'].includes(l['source-layer']))afterGround=i+1;});
  copy.layers.splice(afterGround,0,...fills);
  const firstLine=copy.layers.findIndex(l=>l.type==='line');copy.layers.splice(firstLine<0?copy.layers.length:firstLine,0,...lines);
  return copy;
}

module.exports={HARMONY_PROFILES,OVERVIEW_SOURCE,harmonizeStateStyle,qldOverviewContext};
