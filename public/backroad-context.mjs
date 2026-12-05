const BC=[-139.2,48.1,-113.7,60.1];
export const BACKROAD_CONTEXT={
  closures:{label:'Vehicle closure zones',description:'Wildlife Act and Land Act zones. Check the linked rules and exceptions.',sourceLayer:'zones',bounds:BC,minzoom:9,maxzoom:17,attribution:'Service Road Atlas'},
  cutblocks:{label:'Logging cutblocks',sourceLayer:'cutblocks',bounds:[-135.051,48.389,-114.081,60.001],minzoom:12,maxzoom:14,attribution:'Service Road Atlas · Province of British Columbia'},
  fire:{label:'BC wildfires and restrictions',description:'BC Wildfire Service. Check official bulletins for current restrictions.',bounds:BC,minzoom:10,attribution:'BC Wildfire Service'},
};
const idFor=key=>'qtopo-backroad-context-'+key;
const colors={
  closures:['match',['get','status'],'ACTIVE','#be253d','INACTIVE','#707880','#a37a2d'],
  cutblocks:['match',['get','LIFE_CYCLE_STATUS_CODE'],'PENDING','#bb8b35','ACTIVE','#3d8a66','#607565'],
};
const legalNote='Map only. Check the source for current dates, exceptions and official restrictions.';
const text=value=>typeof value==='string'&&value.trim()&&!['undefined','null'].includes(value.trim().toLowerCase())?value.trim():'';

export function backroadContextStyle(key){
  const entry=BACKROAD_CONTEXT[key],id=idFor(key),color=colors[key];
  if(!entry)return null;
  if(key==='fire'){
    const features=kind=>['==',['get','kind'],kind];
    return {source:{type:'geojson',data:{type:'FeatureCollection',features:[]},attribution:entry.attribution},layers:[
      {id:id+'-perimeter',type:'fill',source:id,filter:features('fire-perimeter'),paint:{'fill-color':'#f07029','fill-opacity':.27,'fill-outline-color':'#b84818'}},
      {id:id+'-restriction',type:'fill',source:id,filter:features('fire-restriction'),paint:{'fill-color':'#bd2946','fill-opacity':.27,'fill-outline-color':'#a71233'}},
      {id:id+'-point',type:'circle',source:id,filter:features('fire-point'),paint:{'circle-radius':6,'circle-color':'#ee6d24','circle-stroke-width':1.5,'circle-stroke-color':'#fff'}},
    ]};
  }
  const base={source:id,'source-layer':entry.sourceLayer,minzoom:entry.minzoom};
  const filter=key==='closures'?['in',['get','reason'],['literal',['WILDLIFE_ACT','LAND_ACT']]]:null;
  return {source:{type:'vector',tiles:['/overlays/backroad-status/'+key+'/{z}/{x}/{y}.mvt'],bounds:[...entry.bounds],minzoom:entry.minzoom,maxzoom:entry.maxzoom,attribution:entry.attribution},
    layers:[
      {...base,id:id+'-fill',type:'fill',...(filter?{filter}:{}),paint:{'fill-color':color,'fill-opacity':key==='closures'?.24:.22}},
      {...base,id:id+'-line',type:'line',...(filter?{filter}:{}),paint:{'line-color':color,'line-width':1.5,...(key==='cutblocks'?{'line-dasharray':[4,2]}:{})}},
    ]};
}
export function backroadContextDetails(key,p={}){
  if(key==='closures'){
    const id=String(p.id??''),url=/^[a-z0-9_-]{1,100}$/i.test(id)?'https://backroadstatus.com/zone/'+id:'https://backroadstatus.com/faq';
    const reason={WILDLIFE_ACT:'Wildlife Act',LAND_ACT:'Land Act'}[p.reason]||'Vehicle closure zone';
    const condition={ACTIVE:'Active',INACTIVE:'Inactive'}[p.status]||text(p.status)||'Not reported';
    return {title:text(p.name)||reason,lines:[reason,'Reported status: '+condition,'Period: '+(text(p.closurePeriod)||'Not reported'),legalNote],url};
  }
  if(key==='fire'){
    let url='https://www2.gov.bc.ca/gov/content/safety/wildfire-status';
    try{
      const candidate=new URL(text(p.url)),host=candidate.hostname;
      if(candidate.protocol==='https:'&&!candidate.username&&!candidate.password&&!candidate.port&&
        (host==='gov.bc.ca'||host.endsWith('.gov.bc.ca')||host==='wildfiresituation.nrs.gov.bc.ca'))url=candidate.href;
    }catch{}
    return {title:text(p.name)||'BC wildfire',lines:[
      p.kind==='fire-restriction'?'Wildfire area restriction':'BC Wildfire Service',
      text(p.status)&&'Reported status: '+p.status,
      Number.isFinite(p.sizeHa)&&'Area: '+p.sizeHa+' ha',legalNote,
    ],url};
  }
  return {title:text(p.MAP_LABEL)||text(p.CUT_BLOCK_ID)||'Logging cutblock',lines:[
    text(p.CUT_BLOCK_DESCRIPTION),text(p.LIFE_CYCLE_STATUS_CODE)&&'Logging phase: '+p.LIFE_CYCLE_STATUS_CODE,
    text(p.PLANNED_HARVEST_DATE)&&'Planned harvest: '+p.PLANNED_HARVEST_DATE,
    text(p.DISTURBANCE_START_DATE)&&'Disturbance start: '+p.DISTURBANCE_START_DATE,
  ],url:'https://backroadstatus.com/faq'};
}
function visible(map,entry){
  const b=map.getBounds(),[w,s,e,n]=entry.bounds;
  return map.getZoom()>=entry.minzoom&&b.getWest()<=e&&b.getEast()>=w&&b.getSouth()<=n&&b.getNorth()>=s;
}

export function fireViewportTiles(b){
  const [west,south,east,north]=BC,z=8,n=2**z;
  const lon=x=>Math.floor((x+180)/360*n);
  const lat=y=>Math.floor((1-Math.asinh(Math.tan(y*Math.PI/180))/Math.PI)/2*n);
  const w=Math.max(west,b.getWest()),s=Math.max(south,b.getSouth()),e=Math.min(east,b.getEast()),nn=Math.min(north,b.getNorth());
  if(w>=e||s>=nn)return [];
  const x1=lon(w),x2=lon(e),y1=lat(nn),y2=lat(s);
  if((x2-x1+1)*(y2-y1+1)>12)return [];
  const tiles=[];
  for(let y=y1;y<=y2;y++)for(let x=x1;x<=x2;x++)tiles.push(z+'/'+x+'/'+y);
  return tiles;
}
export function attachBackroadContext(map,{container,Popup,beforeLayer=()=>undefined}){
  const doc=container.ownerDocument;
  let enabled=false,popup,fireKey='',fireController,fireData;
  function resetFire(){
    fireController?.abort();fireController=null;fireKey='';fireData=null;
  }
  function updateFire(status){
    const tiles=fireViewportTiles(map.getBounds());
    if(!tiles.length){
      resetFire();map.getSource(idFor('fire'))?.setData({type:'FeatureCollection',features:[]});
      status.textContent='Zoom in further for wildfire reports.';return;
    }
    const key=tiles.join('|');
    if(key===fireKey){
      if(fireData&&map.getSource(idFor('fire')))map.getSource(idFor('fire')).setData(fireData);
      return;
    }
    resetFire();fireKey=key;
    const controller=new AbortController();fireController=controller;
    map.getSource(idFor('fire')).setData({type:'FeatureCollection',features:[]});
    status.textContent='Loading wildfire reports…';
    Promise.all(tiles.map(async tile=>{
      const res=await fetch('/overlays/backroad-status/fire/'+tile+'.geojson',{signal:controller.signal});
      if(!res.ok)throw new Error('Wildfire feed unavailable');
      const data=await res.json();
      if(data.type!=='FeatureCollection'||!Array.isArray(data.features))throw new Error('Invalid wildfire feed');
      return data.features;
    })).then(groups=>{
      if(controller.signal.aborted||fireKey!==key)return;
      const deduped=new Map();
      for(const f of groups.flat())deduped.set(f.id??f.properties?.id,f);
      fireData={type:'FeatureCollection',features:[...deduped.values()]};
      map.getSource(idFor('fire'))?.setData(fireData);
      status.textContent=fireData.features.length?'':'No records reported in the loaded area. Check official advisories.';
    }).catch(()=>{
      if(controller.signal.aborted||fireKey!==key)return;
      fireKey='';status.textContent='Wildfire reports could not load. Toggle the layer to retry.';
    });
  }
  function el(tag,value,cls){
    const e=doc.createElement(tag);
    if(value)e.textContent=value;if(cls)e.className=cls;return e;
  }
  const options=el('div',null,'backroad-extras'),controls=new Map();
  for(const [key,entry] of Object.entries(BACKROAD_CONTEXT)){
    const label=el('label',null,'backroad-toggle'),input=el('input'),status=el('p',null,'backroad-context-message');
    input.type='checkbox';label.append(input,el('span',entry.label));
    if(entry.description)label.title=entry.description;
    status.setAttribute('role','status');options.append(label,status);
    controls.set(key,{input,status,style:backroadContextStyle(key)});
    input.onchange=()=>{status.textContent='';sync();};
  }
  container.append(options);
  function close(){popup?.remove();popup=null;}
  function remove(key,style){
    if(key==='fire')resetFire();
    for(const layer of [...style.layers].reverse())if(map.getLayer(layer.id))map.removeLayer(layer.id);
    if(map.getSource(idFor(key)))map.removeSource(idFor(key));
  }
  function sync(){
    options.hidden=!enabled;
    for(const [key,{input,status,style}] of controls){
      if(!enabled||!input.checked){remove(key,style);status.textContent='';continue;}
      const entry=BACKROAD_CONTEXT[key];
      if(!visible(map,entry)){remove(key,style);status.textContent='Zoom in on British Columbia.';continue;}
      if(!map.getStyle())continue;
      if(!map.getSource(idFor(key))){map.addSource(idFor(key),structuredClone(style.source));status.textContent='';}
      for(const layer of style.layers)if(!map.getLayer(layer.id))
        map.addLayer(structuredClone(layer),map.getLayer('qtopo-backroad-road')?'qtopo-backroad-road':beforeLayer());
      if(key==='fire')updateFire(status);
    }
  }
  function click(event){
    if(!enabled||event.defaultPrevented||event.originalEvent?.detail>1)return false;
    const layerKeys=new Map([...controls].flatMap(([key,{style,input}])=>input.checked?style.layers.filter(l=>map.getLayer(l.id)).map(l=>[l.id,key]):[]));
    if(!layerKeys.size)return false;
    const {x,y}=event.point;
    const hits=map.queryRenderedFeatures([[x-3,y-3],[x+3,y+3]],{layers:[...layerKeys.keys()]});
    const hit=hits.find(f=>layerKeys.get(f.layer.id)==='closures')||hits[0];
    if(!hit)return false;
    event.preventDefault();close();
    const data=backroadContextDetails(layerKeys.get(hit.layer.id),hit.properties),content=el('div',null,'backroad-popup');
    content.append(el('strong',data.title));
    for(const line of data.lines.filter(Boolean))content.append(el('p',line));
    const link=el('a','View source ↗');link.href=data.url;link.target='_blank';link.rel='noopener noreferrer';content.append(link);
    popup=new Popup({maxWidth:'min(300px, 75vw)'}).setLngLat(event.lngLat).setDOMContent(content).addTo(map);
    return true;
  }
  const onError=e=>{
    for(const [key,{status,input}] of controls)if(e.sourceId===idFor(key)&&enabled&&input.checked)
      status.textContent='Could not load '+BACKROAD_CONTEXT[key].label.toLowerCase()+'. Try turning this layer off and back on.';
  };
  const onStyle=()=>{close();sync();};
  map.on('style.load',onStyle);map.on('load',onStyle);map.on('moveend',sync);map.on('error',onError);
  map.on('remove',()=>{resetFire();close();map.off('style.load',onStyle);map.off('load',onStyle);map.off('moveend',sync);map.off('error',onError);});
  return {click,dismiss:close,setEnabled(value){if(value===enabled)return;enabled=value;sync();}};
}
