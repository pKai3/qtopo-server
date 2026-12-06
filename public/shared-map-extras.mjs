import {attachReliefUpdates} from './relief-status.mjs';
import {attachContourStatus} from './contour-status.mjs';

const GROUPS={Contours:/contour/i,Roads:/road|busway/i,Trails:/trail|path|aggregatedway/i,
  Reserves:/national.park|state.forest|nature.refuge|conservation|NPWSReserve/i,
  Places:/mountain|placepoint|populated.place|spotheight/i};
const REGION='shared-map-regions',TIERS=['requested','neighbours','zoom'];

// Additional Map controls for the existing routing map. This controller never
// constructs a map or owns its camera, basemap selection, or routing sources.
export function createSharedMapExtras({map,container,showOnMapContent,getView=()=>({mode:'vector'}),onProfiles=()=>{},
  document:doc=container.ownerDocument,storage=globalThis.localStorage,fetchImpl=globalThis.fetch,
  setTimer=globalThis.setTimeout,clearTimer=globalThis.clearTimeout,
  watchRelief=attachReliefUpdates,watchContours=attachContourStatus,
  copy=async value=>{try{await globalThis.navigator.clipboard.writeText(value);}catch{globalThis.prompt?.('Copy map URL:',value);}}}={}) {
  let enabled=false,disposed=false,timer,controller,epoch=0,relief,contours,profileSignature='';
  const previous=new Map(),visibility=Object.fromEntries(Object.keys(GROUPS).map(name=>[name,true]));
  const node=(tag,className='',text='')=>{const el=doc.createElement(tag);el.className=className;el.textContent=text;return el;};
  container.classList.add('shared-map-extras');container.hidden=true;
  const advanced=node('details','shared-map-advanced'),summary=node('summary','','Show on map'),groups=node('fieldset','shared-map-groups');
  groups.setAttribute('aria-label','Basemap layers');advanced.append(summary,groups);
  for(const name of Object.keys(GROUPS)) {
    const label=node('label'),input=node('input');input.type='checkbox';input.checked=true;
    input.onchange=()=>{visibility[name]=input.checked;syncLayers();};label.append(input,name);groups.append(label);
  }
  const regionsLabel=node('label','shared-map-regions'),regions=node('input');regions.type='checkbox';regions.onchange=syncLayers;regionsLabel.append(regions,'Legacy regions of interest');advanced.append(regionsLabel);
  const live=node('button','text-button','Copy live hillshade URL'),copyStatus=node('p','fine');live.type='button';copyStatus.setAttribute('role','status');
  live.onclick=async()=>{const url=getView().liveURL;if(url){await copy(url);if(!disposed)copyStatus.textContent='Live hillshade URL copied.';}};advanced.append(live,copyStatus);
  if(showOnMapContent)advanced.append(showOnMapContent);
  const activity=node('details','shared-map-activity'),activitySummary=node('summary','','Server activity');
  try{activity.open=storage?.getItem('qtopo-map-activity-open')==='1';}catch{activity.open=false;}
  activity.append(activitySummary);const rows={};
  for(const name of ['rendering','waiting']) {
    const row=node('div','shared-map-activity-row'),label=node('span','',name==='rendering'?'Rendering':'Waiting'),bar=node('div','shared-map-queue'),total=node('strong','','—');
    bar.setAttribute('role','img');bar.setAttribute('aria-label',`${label.textContent}: waiting for activity`);
    for(const tier of TIERS)bar.append(node('span',tier));row.append(label,bar,total);activity.append(row);rows[name]={bar,total};
  }
  const legend=node('ul','shared-map-queue-legend');legend.setAttribute('aria-label','Queue colours');
  for(const [tier,label]of [['requested','Requested'],['neighbours','Nearby'],['zoom','Zoom']]){const item=node('li'),key=node('i',tier);key.setAttribute('aria-hidden','true');item.append(key,label);legend.append(item);}
  const reliefStatus=node('div','fine shared-map-relief');
  const message=node('p','fine','Connecting…');message.setAttribute('role','status');activity.append(legend,message,reliefStatus);
  const activityHeader=node('div','map-status-access'),statusLink=node('a','map-status-link','↗');
  statusLink.href='/status';statusLink.target='_blank';statusLink.rel='noopener';
  statusLink.title='Open server status';statusLink.setAttribute('aria-label','Open server status (new tab)');
  activityHeader.append(activity,statusLink);container.append(advanced,activityHeader);

  function restoreLayers() {
    for(const [id,saved]of previous)if(map.getLayer(id)&&map.getSource(saved.sourceId)===saved.source) {
      if(map.getLayoutProperty(id,'visibility')!==saved.visibility)map.setLayoutProperty(id,'visibility',saved.visibility);
    }
    previous.clear();
  }
  function syncLayers() {
    if(disposed)return;
    const style=map.getStyle();if(!style)return;
    const raster=getView().mode==='raster';groups.disabled=raster;
    if(!enabled||raster)restoreLayers();
    else for(const layer of style.layers||[]) {
      // Only native basemap vector classes: never touch proposed paths,
      // routing evidence, local DEM contours, study masks, or independent overlays.
      if(!layer['source-layer']||style.sources?.[layer.source]?.type!=='vector'||layer.source==='contours'||
        layer.id.startsWith('routing-evidence-')||layer.source.startsWith('qtopo-backroad-'))continue;
      const group=Object.keys(GROUPS).find(name=>GROUPS[name].test(`${layer.id} ${layer['source-layer']}`));
      if(!group)continue;
      if(!previous.has(layer.id))previous.set(layer.id,{sourceId:layer.source,source:map.getSource(layer.source),visibility:map.getLayoutProperty(layer.id,'visibility')??'visible'});
      const wanted=visibility[group]?previous.get(layer.id).visibility:'none';
      if((map.getLayoutProperty(layer.id,'visibility')??'visible')!==wanted)map.setLayoutProperty(layer.id,'visibility',wanted);
    }
    if(enabled&&regions.checked&&!map.getSource(REGION)) {
      map.addSource(REGION,{type:'geojson',data:'/regions.geojson'});
      map.addLayer({id:REGION,type:'line',source:REGION,paint:{'line-color':'#aa4938','line-width':2}});
      map.addLayer({id:REGION+'-labels',type:'symbol',source:REGION,layout:{'text-field':['get','name'],'text-size':12,'text-font':getView().provider==='nsw'?['Public Sans Regular']:['Open Sans Regular','Arial Unicode MS Regular']},paint:{'text-color':'#aa4938','text-halo-color':'#ffffff','text-halo-width':1}});
    }
    for(const id of [REGION,REGION+'-labels'])if(map.getLayer(id)) {
      const wanted=enabled&&regions.checked?'visible':'none';if((map.getLayoutProperty(id,'visibility')??'visible')!==wanted)map.setLayoutProperty(id,'visibility',wanted);
    }
    live.hidden=!enabled||!getView().liveURL;
  }
  const count=value=>Number.isFinite(value)?Math.max(0,value):0;
  const activityVisible=()=>enabled&&!disposed&&!doc.hidden&&activity.open;
  function draw(name,counts,capacity) {
    const {bar,total}=rows[name],values=TIERS.map(tier=>count(counts[tier])),sum=values.reduce((a,b)=>a+b,0),scale=Math.max(1,capacity,sum);
    for(const [i,part]of [...bar.children].entries())part.style.width=`${100*values[i]/scale}%`;
    const title=`${name==='rendering'?'Rendering':'Waiting'}: ${values[0]} requested, ${values[1]} nearby prefetch, ${values[2]} zoom prefetch. Capacity ${capacity}.`;
    bar.setAttribute('aria-label',title);bar.title=title;total.textContent=name==='rendering'?`${sum.toLocaleString()} / ${capacity.toLocaleString()}`:sum.toLocaleString();
  }
  function stopActivity(){epoch++;clearTimer(timer);timer=undefined;controller?.abort();controller=null;}
  async function refreshActivity() {
    clearTimer(timer);timer=undefined;if(!activityVisible()||controller)return;
    const generation=epoch,request=new AbortController();controller=request;let delay=1000;
    const timeout=setTimer(()=>request.abort(),10000);
    try {
      const response=await fetchImpl('/readyz',{cache:'no-store',signal:request.signal});
      if(!response.ok&&response.status!==503)throw new Error('Activity unavailable');
      const {renderer:r,prefetch:p,settings:s}=await response.json();
      if(!r?.activeByPriority||!r.queuedByPriority||!p||!s)throw new Error('Activity unavailable');
      if(generation!==epoch||!activityVisible()||request.signal.aborted)return;
      draw('rendering',r.activeByPriority,count(r.concurrency));draw('waiting',{requested:r.queuedByPriority.requested,neighbours:count(r.queuedByPriority.neighbours)+count(p.queuedNeighbours),zoom:count(r.queuedByPriority.zoom)+count(p.queuedZoom)},count(s.renderQueueLimit)+(p.enabled?count(s.prefetchQueueLimit):0));message.hidden=true;
    } catch {
      if(generation===epoch&&activityVisible()){for(const row of Object.values(rows)){row.total.textContent='—';for(const part of row.bar.children)part.style.width='0%';}message.textContent='Activity unavailable. Retrying…';message.hidden=false;delay=2000;}
    } finally {
      clearTimer(timeout);if(controller===request)controller=null;
      if(generation===epoch&&activityVisible())timer=setTimer(refreshActivity,delay);
    }
  }
  function syncActivity(){if(activityVisible())void refreshActivity();else stopActivity();}
  const published=profiles=>{const signature=JSON.stringify(profiles);if(enabled&&!disposed&&signature!==profileSignature){profileSignature=signature;onProfiles(profiles);}};
  function syncWatchers() {
    if(!enabled||disposed){stopWatchers();return;}
    if(!relief)relief=watchRelief({onProfiles:published,element:reliefStatus,getView,document:doc,fetchImpl,setTimer,clearTimer});
    const provider=getView().provider;
    if(provider==='nsw'||provider==='auto') {
      if(!contours)contours=watchContours({onProfiles:published,document:doc,fetchImpl,setTimer,clearTimer});
    }else{contours?.destroy();contours=null;}
  }
  function stopWatchers(){relief?.destroy();contours?.destroy();relief=contours=null;}
  activity.ontoggle=()=>{try{storage?.setItem('qtopo-map-activity-open',activity.open?'1':'0');}catch{}syncActivity();};
  const restyle=()=>{previous.clear();syncLayers();syncWatchers();};
  map.on('style.load',restyle);map.on('moveend',syncWatchers);doc.addEventListener('visibilitychange',syncActivity);
  function dispose(){if(disposed)return;enabled=false;restoreLayers();disposed=true;stopActivity();stopWatchers();map.off('style.load',restyle);map.off('moveend',syncWatchers);map.off('remove',dispose);doc.removeEventListener('visibilitychange',syncActivity);
    for(const id of [REGION+'-labels',REGION])if(map.getLayer(id))map.removeLayer(id);if(map.getSource(REGION))map.removeSource(REGION);container.replaceChildren();container.hidden=true;}
  map.on('remove',dispose);
  return {setEnabled(value){if(disposed)return;enabled=!!value;container.hidden=!enabled&&!showOnMapContent;
    groups.hidden=regionsLabel.hidden=copyStatus.hidden=activityHeader.hidden=!enabled;
    live.hidden=!enabled||!getView().liveURL;
    syncLayers();syncWatchers();syncActivity();},sync(){syncLayers();syncWatchers();},dispose};
}
