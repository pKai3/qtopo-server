import {attachBackroadContext} from './backroad-context.mjs';
export const BACKROAD_SOURCE='qtopo-backroad-status';
export const BACKROAD_BOUNDS=[-141.1,41.6,-52.5,83.2]; // Canada-wide envelope, not a jurisdiction boundary or data availability map.
export const BACKROAD_MIN_ZOOM=8;
const SOURCE_HOME='https://backroadstatus.com/';
export const BACKROAD_TILE_URL='/overlays/backroad-status/{z}/{x}/{y}.mvt';
export const BACKROAD_MAX_ZOOM=14;
export function backroadTileIntersects({z,x,y},bounds=BACKROAD_BOUNDS){
  const n=2**z, longitude=i=>360*i/n-180;
  const latitude=i=>Math.atan(Math.sinh(Math.PI*(1-2*i/n)))*180/Math.PI;
  const [west,south,east,north]=bounds;
  return longitude(x)<east&&longitude(x+1)>west&&latitude(y)>south&&latitude(y+1)<north;
}
const CAVEAT='Reports may be a day old. Unknown or unmarked does not mean passable.';
const SPRITE_BASE='/backroadstatus-sprites@2x', ICON_PREFIX='qtopo-backroad-';
const LEGEND_SPRITES={Bridge:'BRIDGE_IN',Gate:'LOCKED_GATE',Impasse:'IMPASSE'};
let spriteAtlas;
function loadSpriteAtlas(doc){
  if(!spriteAtlas)spriteAtlas=Promise.all([
    fetch(SPRITE_BASE+'.json').then(response=>{
      if(!response.ok)throw new Error('Cannot load Backroad icon index');
      return response.json();
    }),
    new Promise((resolve,reject)=>{
      const image=doc.createElement('img');
      image.onload=()=>resolve(image);image.onerror=reject;image.src=SPRITE_BASE+'.png';
    }),
  ]).then(([index,image])=>{
    const canvas=doc.createElement('canvas');
    canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(image,0,0);
    const icons=Object.entries(index).map(([name,info])=>[name,{...info,data:ctx.getImageData(info.x,info.y,info.width,info.height)}]);
    return {icons:new Map(icons),width:canvas.width,height:canvas.height};
  }).catch(error=>{spriteAtlas=null;throw error;});
  return spriteAtlas;
}
export function backroadSymbolLayer(layer,names){
  return {id:layer.id,type:'symbol',source:layer.source,'source-layer':layer['source-layer'],minzoom:layer.minzoom,
    filter:['in',['get','name'],['literal',names]],layout:{
      'icon-image':['concat',ICON_PREFIX,['get','name']],
    }};
}
const ROAD='qtopo-backroad-road',UNKNOWN='qtopo-backroad-unknown',POINT='qtopo-backroad-point';
const COLORS={
  NOMINAL:['Nominal','#148361'],
  DEGRADED:['Degraded','#c47c08'],
  HEAVILY_DEGRADED:['Heavily degraded','#d24e17'],
  IMPASSABLE:['Impassable','#bc2354'],
  UNKNOWN:['Unknown','#637080'],
};
const FEATURE_COLORS={bridge:['Bridge','#1974a8'],gate:['Gate','#8a4bab'],impasse:['Impasse','#bc2354']};
// The tile and bulletin docs use different names for the same reported grade.
const CONDITION=['match',['get','condition'],'SOMEWHAT_DEGRADED','DEGRADED',['to-string',['get','condition']]];
const KNOWN=['in',CONDITION,['literal',Object.keys(COLORS).filter(key=>key!=='UNKNOWN')]];
const BRIDGES=['BRIDGE_IN','BRIDGE_OUT','BRIDGE_UNKNOWN','FOOT_BRIDGE'];
const GATES=['OPEN_GATE','LOCKED_GATE','POTENTIAL_GATE','MANAGED_OPEN_GATE','MANAGED_LOCKED_GATE'];
const POINT_TYPE=['match',['get','name'],BRIDGES,'bridge',GATES,'gate','IMPASSE','impasse','other'];
const COLORS_EXPR=['match',CONDITION,...Object.entries(COLORS).filter(([key])=>key!=='UNKNOWN').flatMap(([key,[,color]])=>[key,color]),COLORS.UNKNOWN[1]];

export function backroadStyle(tiles=[BACKROAD_TILE_URL]){
  const common={type:'line',source:BACKROAD_SOURCE,'source-layer':'roads',layout:{'line-join':'round','line-cap':'round'}};
  const width=['interpolate',['linear'],['zoom'],BACKROAD_MIN_ZOOM,2,14,4,18,6];
  return {
    source:{type:'vector',tiles,bounds:[...BACKROAD_BOUNDS],minzoom:BACKROAD_MIN_ZOOM,maxzoom:BACKROAD_MAX_ZOOM,attribution:'Service Road Atlas'},
    layers:[
      {...common,id:ROAD,filter:KNOWN,paint:{'line-color':COLORS_EXPR,'line-width':width,'line-opacity':.9}},
      {...common,id:UNKNOWN,filter:['!',KNOWN],paint:{'line-color':COLORS.UNKNOWN[1],'line-width':width,'line-dasharray':[2,2],'line-opacity':.9}},
      {id:POINT,type:'circle',source:BACKROAD_SOURCE,'source-layer':'road-features',minzoom:11,filter:['!=',POINT_TYPE,'other'],paint:{
        'circle-radius':['interpolate',['linear'],['zoom'],11,5,16,8],
        'circle-color':['match',POINT_TYPE,'bridge',FEATURE_COLORS.bridge[1],'gate',FEATURE_COLORS.gate[1],'impasse',FEATURE_COLORS.impasse[1],'#637080'],
        'circle-stroke-width':1.5,'circle-stroke-color':'#fff',
      }},
    ],
  };
}

function text(value){return typeof value==='string'?value.trim():'';}
export function backroadSourceLink(value){
  try{
    const url=new URL(value);
    if(url.protocol==='https:'&&['backroadstatus.com','www.backroadstatus.com'].includes(url.hostname)&&!url.port&&!url.username&&!url.password)return url.href;
  }catch{}
  return SOURCE_HOME;
}

function conditionLabel(properties={}){
  const raw=properties.condition==='SOMEWHAT_DEGRADED'?'DEGRADED':properties.condition;
  const known=Object.hasOwn(COLORS,raw)&&raw!=='UNKNOWN';
  return known?(text(properties.conditionDisplayName)||COLORS[raw][0]):'Unknown';
}
const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
function updateText(value){
  const time=Number(value);
  return time>0&&Number.isFinite(+new Date(time))?dateFormat.format(time):'Not recorded';
}

export function backroadFeatureDetails(feature,linkedRoad){
  const properties=feature.properties||{},point=feature.layer?.id===POINT;
  const road=point?(linkedRoad?.properties||{}):properties;
  // Segment condition belongs to the clicked segment, not another segment
  // of the same path. A point gets only the matched road name and source URL.
  return {
    title:point?(text(properties.displayName)||'Road feature'):(text(road.name)||'Unnamed road'),
    road:point?text(road.name):'',
    condition:point?'':conditionLabel(road),
    description:point?text(properties.description):'',
    updated:updateText(point?properties.lastUpdatedAt:road.lastConditionUpdate),
    source:point?text(properties.source):'',
    url:backroadSourceLink(road.link),
  };
}

function visibleCanada(map){
  const b=map.getBounds(),[west,south,east,north]=BACKROAD_BOUNDS;
  return map.getZoom()>=BACKROAD_MIN_ZOOM&&b.getWest()<=east&&b.getEast()>=west&&b.getSouth()<=north&&b.getNorth()>=south;
}

export const BACKROAD_SELECTION_KEY='qtopo-backroad-roads-v1';
export function attachBackroadStatus(map,{container,Popup,enabled=false,beforeLayer=()=>undefined,style=backroadStyle(),
  routingControl=null,onSelectionChange=()=>{}}={}){

  const doc=container.ownerDocument,view=doc.defaultView;
  let selected=false,published=false;
  try{selected=view?.localStorage?.getItem(BACKROAD_SELECTION_KEY)==='1';}catch{}
  const routingToggle=routingControl?.querySelector('input');

  function el(tag,content,cls){
    const node=doc.createElement(tag);
    if(content)node.textContent=content;
    if(cls)node.className=cls;
    return node;
  }
  const control=el('input'),label=el('label',null,'backroad-toggle'),details=el('div',null,'backroad-details'),legend=el('ul',null,'backroad-key');
  const status=el('p',null,'backroad-status');
  control.type='checkbox';label.append(control,el('span','Backroad conditions'));
  const iconSwatches=new Map();
  for(const [caption,color] of [...Object.values(COLORS),...Object.values(FEATURE_COLORS)]){
    const item=el('li'),swatch=el('i');
    swatch.setAttribute('aria-hidden','true');swatch.style.setProperty('--swatch',color);
    if(caption==='Unknown')swatch.className='backroad-key-unknown';
    if(LEGEND_SPRITES[caption]){
      swatch.className='backroad-key-point';iconSwatches.set(LEGEND_SPRITES[caption],swatch);
    }
    item.append(swatch,el('span',caption));legend.append(item);
  }
  status.setAttribute('role','status');details.append(legend,el('p',CAVEAT),status);
  const canada=el('details',null,'backroad-country'),options=el('div',null,'backroad-country-options');
  options.append(label,details);
  canada.append(el('summary','Canada · Backroad conditions'),options);
  container.replaceChildren(canada);
  const context=typeof map.addImage==='function'?attachBackroadContext(map,{container:options,Popup,beforeLayer}):null;
  let allowed=enabled===true,popup,failed=false,atlas,loadingIcons=false,disposed=false;
  function loadIcons(){
    if(atlas||loadingIcons||disposed||typeof map.addImage!=='function')return;
    loadingIcons=true;
    loadSpriteAtlas(doc).then(loaded=>{
      if(disposed)return;
      atlas=loaded;
      for(const [name,swatch] of iconSwatches){
        const icon=atlas.icons.get(name);
        if(!icon)continue;
        const r=icon.pixelRatio;
        swatch.className='backroad-key-sprite';
        swatch.style.setProperty('--sprite-size',atlas.width/r+'px '+atlas.height/r+'px');
        swatch.style.setProperty('--sprite-position',-icon.x/r+'px '+-icon.y/r+'px');
        swatch.style.setProperty('--sprite-width',icon.width/r+'px');
        swatch.style.setProperty('--sprite-height',icon.height/r+'px');
      }
      sync();
    }).catch(()=>{/* Keep the circle markers when the sprite is unavailable. */})
      .finally(()=>{loadingIcons=false;});
  }
  const getLayers=()=>style.layers.map(({id})=>id).filter(id=>map.getLayer(id));
  function close(){popup?.remove();popup=null;}
  function remove(){
    close();
    for(const id of getLayers().reverse())map.removeLayer(id);
    if(map.getSource(BACKROAD_SOURCE))map.removeSource(BACKROAD_SOURCE);
  }
  function sync(){
    container.hidden=!allowed;details.hidden=!control.checked;context?.setEnabled(allowed);
    if(routingControl)routingControl.hidden=!allowed;

    if(!allowed||!control.checked){status.textContent='';remove();return;}
    if(!visibleCanada(map)){
      status.textContent='Zoom in on Canada to see backroad conditions.';remove();return;
    }
    // A style switch can invalidate the current layers. style.load will retry.
    if(!map.getStyle())return;
    if(!map.getSource(BACKROAD_SOURCE)){
      failed=false;
      map.addSource(BACKROAD_SOURCE,structuredClone(style.source));
    }
    loadIcons();
    for(const layer of style.layers){
      let active=layer;
      if(layer.id===POINT&&atlas){
        for(const [name,icon] of atlas.icons)if(!map.hasImage(ICON_PREFIX+name))
          map.addImage(ICON_PREFIX+name,icon.data,{pixelRatio:icon.pixelRatio});
        active=backroadSymbolLayer(layer,[...atlas.icons.keys()]);
        if(map.getLayer(POINT)?.type==='circle')map.removeLayer(POINT);
      }
      if(!map.getLayer(layer.id))map.addLayer(structuredClone(active),beforeLayer());
    }
    status.textContent=failed?'Backroad conditions could not load. Re-enable the overlay to retry.':'';
  }
  function click(event){
    if(!allowed||event.defaultPrevented||event.originalEvent?.detail>1)return false;
    const layers=getLayers();
    if(!control.checked||!layers.length)return context?.click(event)||false;
    const {x,y}=event.point,hits=map.queryRenderedFeatures([[x-5,y-5],[x+5,y+5]],{layers});
    const feature=hits.find(hit=>hit.layer.id===POINT)||hits[0];
    if(!feature){close();return context?.click(event)||false;}
    // Use the click for inspection rather than also copying map coordinates.
    event.preventDefault();context?.dismiss();
    const linkedRoad=feature.layer.id===POINT&&feature.properties?.pathId?
      map.querySourceFeatures(BACKROAD_SOURCE,{sourceLayer:'roads',filter:['==',['get','id'],feature.properties.pathId]})[0]:null;
    const data=backroadFeatureDetails(feature,linkedRoad),content=el('div',null,'backroad-popup');
    content.append(el('strong',data.title));
    for(const value of [data.road,data.condition,data.description,'Last updated: '+data.updated,data.source?'Source: '+data.source:'',CAVEAT])if(value)content.append(el('p',value));
    const notices=Number((feature.layer.id===POINT?linkedRoad:feature)?.properties?.noticeCount);
    if(Number.isInteger(notices)&&notices>0)content.append(el('p',notices+' reported road notice'+(notices===1?'':'s')+' · see source'));
    const source=el('a',data.url===SOURCE_HOME?'Open Service Road Atlas ↗':'View road, bulletins and photos ↗');
    source.href=data.url;source.target='_blank';source.rel='noopener noreferrer';content.append(source);
    close();popup=new Popup({maxWidth:'min(290px, 75vw)'}).setLngLat(event.lngLat).setDOMContent(content).addTo(map);
    return true;
  }
  const onStyle=()=>{close();sync();},onMove=()=>sync();
  const onError=e=>{
    if(e.sourceId!==BACKROAD_SOURCE||!allowed||!control.checked)return;
    failed=true;status.textContent='Backroad conditions could not load. Re-enable the overlay to retry.';
  };
  function select(value,{save=false}={}){
    selected=value===true;
    if(save)try{view?.localStorage?.setItem(BACKROAD_SELECTION_KEY,selected?'1':'0');}catch{}
    control.checked=allowed&&selected;
    if(routingToggle)routingToggle.checked=control.checked;
    sync();
    if(published!==control.checked){published=control.checked;onSelectionChange(published);}
  }
  control.onchange=()=>select(control.checked,{save:true});
  if(routingToggle)routingToggle.onchange=()=>select(routingToggle.checked,{save:true});
  const onStorage=event=>{if(event.key===BACKROAD_SELECTION_KEY||event.key===null)select(event.newValue==='1');};
  view?.addEventListener?.('storage',onStorage);
  map.on('style.load',onStyle);map.on('load',onStyle);map.on('moveend',onMove);map.on('error',onError);
  map.on('remove',()=>{disposed=true;control.onchange=null;if(routingToggle)routingToggle.onchange=null;view?.removeEventListener?.('storage',onStorage);close();map.off('style.load',onStyle);map.off('load',onStyle);map.off('moveend',onMove);map.off('error',onError);});
  select(selected);
  return {click,selected:()=>allowed&&selected,setEnabled(value){allowed=value===true;select(selected);}};
}
