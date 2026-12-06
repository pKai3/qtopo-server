import {confirmAction} from './action-dialog.mjs';
const endpoint='/api/account/library',sourceId='qtopo-saved-private';
const $=id=>document.getElementById(id);
const make=(tag,text)=>{const node=document.createElement(tag);if(text)node.textContent=text;return node;};
const normalizeLon=lon=>((lon+180)%360+360)%360-180;
const shownPoint=p=>p[1].toFixed(6)+', '+p[0].toFixed(6);
const itemButton=(text,fn)=>{const b=make('button',text);b.type='button';b.addEventListener('click',fn);return b;};
async function json(path='',body,base=endpoint,account=null){
  const res=await fetch(base+path,body?{method:'POST',headers:{'Content-Type':'application/json',...(account?{'X-QTopo-Account':account}:{})},body:JSON.stringify(body)}:{cache:'no-store'});
  const data=await res.json();
  if(!res.ok)throw Object.assign(new Error(data.error||'Saved places could not load.'),{status:res.status});
  return data;
}
export function savedTrack(gpx){
  const xml=new DOMParser().parseFromString(gpx,'application/xml');
  if(xml.documentElement.localName!=='gpx'||xml.querySelector('parsererror'))throw new Error('This route could not be read.');
  const segments=[...xml.getElementsByTagNameNS('*','trkseg'),...xml.getElementsByTagNameNS('*','rte')].map(segment=>
    [...segment.getElementsByTagNameNS('*',segment.localName==='rte'?'rtept':'trkpt')].map(pt=>{
      const lat=pt.getAttribute('lat'),lon=pt.getAttribute('lon');
      return [lon?.trim()?Number(lon):NaN,lat?.trim()?Number(lat):NaN];
    })).filter(points=>points.length>=2);
  if(!segments.length||segments.some(points=>points.some(p=>!p.every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>=85.051129)))
    throw new Error('This route has invalid or missing coordinates.');
  const stops=[...xml.getElementsByTagNameNS('*','wpt')].filter(w=>
    [...w.children].some(el=>el.localName==='type'&&el.textContent==='QTopo route stop')).map((w,i)=>{
      const point=[w.getAttribute('lon'),w.getAttribute('lat')].map(v=>v==null||v.trim()===''?NaN:Number(v));
      const name=[...w.children].find(el=>el.localName==='name')?.textContent||'Stop '+(i+1);
      return {point,name:name.slice(0,120),number:i+1};
    }).filter(w=>w.point.every(Number.isFinite)&&Math.abs(w.point[0])<=180&&Math.abs(w.point[1])<85.051129);
  return {segments,stops};
}
export function handleWaypointEscape(event, { isOpen, isPicking, close, cancel }) {
  if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || (!isOpen && !isPicking)) return false;
  event.preventDefault();
  event.stopPropagation();
  if (isOpen) close();
  else cancel();
  return true;
}
export function waypointPopupContent({point,account,existing,parseCoordinate,onSave,onDelete,onSignIn,writeClipboard=text=>navigator.clipboard.writeText(text)}){
  const form=make('form');form.className='standalone-waypoint-popup';
  const coordinates=itemButton(shownPoint(point),async()=>{
    try{await writeClipboard(shownPoint(point));feedback.textContent='Coordinates copied.';}
    catch{feedback.textContent='Could not copy coordinates.';}
  });
  coordinates.className='text-button waypoint-popup-coordinates';coordinates.setAttribute('aria-label','Copy coordinates: '+shownPoint(point));
  const feedback=make('small');feedback.setAttribute('role','status');
  form.append(make('strong',existing?'Edit waypoint':'New waypoint'),coordinates);
  if(!account){
    const signIn=make('a','Sign in to save');signIn.href='/account/';
    if(onSignIn)signIn.addEventListener('click',event=>{event.preventDefault();onSignIn();});
    form.append(signIn,feedback);return {form};
  }
  const name=make('input');name.required=true;name.maxLength=120;name.placeholder='Waypoint name';name.setAttribute('aria-label','Waypoint name');
  name.value=existing?.name||'';
  const save=make('button','Save');save.type='submit';save.className='primary';
  const fields=make('div');fields.className='waypoint-popup-fields';fields.append(name,save);
  let coordinate,remove;
  if(existing){
    coordinate=make('input');coordinate.value=shownPoint(point);coordinate.required=true;
    coordinate.setAttribute('aria-label','Waypoint latitude, longitude');coordinate.placeholder='Latitude, longitude';
    const label=make('label','Latitude, longitude');label.className='waypoint-popup-position';label.append(coordinate);form.append(label);
    remove=itemButton('Delete',()=>submit(onDelete));remove.className='text-button danger';fields.append(remove);
  }
  async function submit(action){
    if(save.disabled)return;
    const inputs=[name,save,coordinate,remove].filter(Boolean);
    for(const input of inputs)input.disabled=true;
    try{await action();}
    catch(error){feedback.textContent=error.message||'Could not update the waypoint.';}
    finally{for(const input of inputs)input.disabled=false;}
  }
  form.append(fields,feedback);
  form.onsubmit=async event=>{
    event.preventDefault();
    const title=name.value.trim();if(!title||save.disabled)return;
    await submit(()=>onSave(title,coordinate&&coordinate.value!==shownPoint(point)?parseCoordinate(coordinate.value):point));
  };
  return {form,name};
}

export function attachSavedPlaces({map,Popup,onNotice,parseCoordinate,saveStudyNow,initialUsername,canPick,canSaveStudy,openMap,onStudyRenamed,onOpenProject,attachAccountNavigation,createGuestProjectsStore,openGuestStudy,clearGuestStudies,expireGuestStudies}){
  const dialog=$('account-dialog'),status=$('saved-status');
  let identity=initialUsername||null,items=[],demos=[],picking=false,pickedAt=0,route=null,sequence=0,libraryRequest=0,busy=false,accountEnabled=false,sessionKnown=false,showPins=true;
  const store=createGuestProjectsStore({validateTrack:savedTrack,onResetStudies:clearGuestStudies,onExpire:()=>{
    if(!guest())return;
    items=[];if(route?.mode==='guest')hideRoute();else paint();closeWaypointPopup();picking=false;render();expireGuestStudies?.();
    nav?.refreshFrame();
    onNotice('Temporary project cleared after six hours inactive. Start a new one from Account → Projects.',false,true);
  }});
  const guest=()=>sessionKnown&&accountEnabled&&!identity;
  const useGuest=()=>guest()&&!store.expireIfNeeded();
  function syncGuest(){
    items=store.items();
    if(route?.mode==='guest'&&!items.some(item=>item.id===route.id))hideRoute();
    paint();render();
  }
  function guestRequest(action,body){
    if(!useGuest())throw new Error('Temporary project is unavailable. Sign in or refresh this tab.');
    const data=store.request(action,body);
    syncGuest();return data;
  }
  const nav=attachAccountNavigation({beforeOpen(){
    closeWaypointPopup();status.textContent='';refreshLibrary();
  },afterClose(){if(identity)refreshLibrary();},onStudyRenamed,
  mapTools:()=>({showPins,canSaveStudy:canSaveStudy()&&(!!identity||useGuest())}),
  onMapTool:(action,checked)=>{
    if(!identity&&!useGuest())return;
    if(action==='show-waypoints'){showPins=checked;paint();return;}
    if(action==='add-waypoint'){
      if(!canPick()){status.textContent='Finish the current map edit first.';return;}
      picking=true;dialog.close();onNotice('Click the map to place a waypoint. Escape cancels.');return;
    }
    try{
      if(!canSaveStudy()||!saveStudyNow())throw new Error('Open a prepared study in Routing first.');
      dialog.close();
    }catch(error){status.textContent=error.message;}
  },
  onGuestActivity:()=>{if(guest()&&!document.hidden)store.activity();},
  onGuestRequest(request){
    if(!guest())return null;
    const response=store.respond(request);
    if(response){
      syncGuest();
      if(request.action==='rename-study'&&response.result?.item)
        onStudyRenamed?.(response.result.item,request.body.expectedUpdated);
    }
    return response;
  },
  onChanged:refreshLibrary,onSession:()=>void checkSession({reopen:true}),
  onItem:(action,id)=>act(async valid=>{
    if(action==='guest-study'){
      const {item}=guestRequest('get',{id});
      if(item?.kind!=='study')throw new Error('This temporary study is unavailable.');
      await openGuestStudy(item.caseId);if(valid())dialog.close();return;
    }
    if(!identity&&!useGuest())throw new Error('Sign in to view your saved items.');
    if(action==='route'||action==='study'){
      await openMap();if(!valid())return;
      await openRouteLink(action==='study'?'study':identity?'saved':'guest',id,null,valid);
      if(valid())dialog.close();return;
    }
    const {item}=identity?await json('/'+encodeURIComponent(id)):guestRequest('get',{id});if(!valid())return;
    if(item?.kind!=='waypoint'||!item.point)throw new Error('This waypoint is unavailable.');
    await openMap();if(!valid())return;
    items=[item,...items.filter(previous=>previous.id!==item.id)];
    showPins=true;paint();zoom([item.point]);
    dialog.close();
  })});
  let waypointPopup,waypointTimer;
  function paint(){
    if(!map.getStyle()?.layers)return;
    const features=showPins?items.filter(x=>x.kind==='waypoint').map(x=>({type:'Feature',geometry:{type:'Point',coordinates:x.point},properties:{name:x.name,savedWaypointId:x.id}})):[];
    if(route)for(const coordinates of route.segments)features.push({type:'Feature',geometry:{type:'LineString',coordinates},properties:{}});
    for(const stop of route?.stops||[])features.push({type:'Feature',geometry:{type:'Point',coordinates:stop.point},properties:{routeStop:true,name:stop.number+'. '+stop.name}});
    const data={type:'FeatureCollection',features};
    const source=map.getSource(sourceId);
    if(source)source.setData(data);
    else if(features.length){
      map.addSource(sourceId,{type:'geojson',data});
      map.addLayer({id:sourceId+'-route',source:sourceId,type:'line',filter:['==',['geometry-type'],'LineString'],paint:{'line-color':'#aa3879','line-width':4,'line-dasharray':[2,1]}});
      map.addLayer({id:sourceId+'-pins',source:sourceId,type:'circle',filter:['==',['geometry-type'],'Point'],paint:{'circle-color':['case',['has','routeStop'],'#2c5998','#922f73'],'circle-radius':6,'circle-stroke-color':'white','circle-stroke-width':2}});
      map.addLayer({id:sourceId+'-labels',source:sourceId,type:'symbol',filter:['==',['geometry-type'],'Point'],layout:{'text-field':['get','name'],'text-offset':[0,1],'text-anchor':'top','text-size':12,'text-font':['Open Sans Regular','Arial Unicode MS Regular']},paint:{'text-color':'#681548','text-halo-color':'#fff','text-halo-width':2}});
    }
  }
  function zoom(points){
    if(points.length===1)map.easeTo({center:points[0],zoom:Math.max(13,map.getZoom())});
    else {
      const bounds=[[Infinity,Infinity],[-Infinity,-Infinity]], ref=points[0][0];
      for(const [lon,lat] of points){
        const x=ref+normalizeLon(lon-ref);
        bounds[0][0]=Math.min(bounds[0][0],x);bounds[0][1]=Math.min(bounds[0][1],lat);
        bounds[1][0]=Math.max(bounds[1][0],x);bounds[1][1]=Math.max(bounds[1][1],lat);
      }
      map.fitBounds(bounds,{padding:60,maxZoom:16});
    }
  }
  async function openRouteLink(mode,id,owner,valid=()=>true){
    if(!/^[0-9a-f-]{36}$/i.test(id||''))throw new Error('This route link is invalid.');
    const segment='/'+encodeURIComponent(id), adminOwner=owner?'/'+encodeURIComponent(owner):'';
    const record=mode==='demo'?await json(segment,undefined,'/api/account/demos')
      :mode==='member'&&owner?await json(adminOwner+segment,undefined,'/api/account/admin/library')
      :mode==='saved'?await json(segment)
      :mode==='guest'?guestRequest('get',{id})
      :mode==='study'?await json(adminOwner+segment,undefined,owner?'/api/account/admin/study-route':'/api/account/study-route')
      :null;
    if(!valid())return;
    if(!record?.item?.gpx)throw new Error('This route has no saved GPX yet.');
    route={id,mode,...savedTrack(record.item.gpx)};
    paint();$('saved-clear-route').hidden=false;
    zoom(route.segments.flat());
    onNotice('Showing '+record.item.name,false,4000);
    if(identity&&!owner&&(mode==='saved'||mode==='study')){
      const opened=route,account=identity,current=()=>valid()&&route===opened&&identity===account;
      try{await onOpenProject?.({kind:mode==='study'?'study':'route',id},{account,current});}
      catch(error){if(current())onNotice(error.message,true,true);}
    }
  }
  function hideRoute(){route=null;paint();$('saved-clear-route').hidden=true;}
  async function act(fn){
    if(busy)return;
    busy=true;const current=sequence;
    try{await fn(()=>current===sequence);}
    catch(e){if(current===sequence)status.textContent=e.message;}
    finally{busy=false;}
  }
  function render(){
    $('published-demo-section').hidden=!demos.length;
    $('published-demos').replaceChildren(...demos.map(x=>{
      const li=make('li'),caption=make('strong',x.name),actions=make('div');
      actions.append(itemButton('Show',()=>act(async valid=>{
        await openRouteLink('demo',x.id,null,valid);
        if(valid())dialog.close();
      })),itemButton('GPX',()=>act(async valid=>{
        const {item}=await json('/'+x.id,undefined,'/api/account/demos');if(!valid())return;
        const href=URL.createObjectURL(new Blob([item.gpx],{type:'application/gpx+xml'}));
        const link=make('a');link.href=href;link.download=item.name.replace(/[^\p{L}\p{N}_. -]/gu,'_')+'.gpx';link.click();
        setTimeout(()=>URL.revokeObjectURL(href),1000);
      })));
      li.append(caption,actions);return li;
    }));
  }
  function refreshLibrary(){
    const current=sequence;
    void refresh(()=>current===sequence).catch(error=>{if(current===sequence&&dialog.open)status.textContent=error.message;});
  }
  async function refresh(valid=()=>true){
    const current=++libraryRequest;
    const [mine,published]=await Promise.all([identity?json():{items:store.items()},json('',undefined,'/api/account/demos').catch(()=>({items:[]}))]);
    if(!valid()||current!==libraryRequest)return;
    items=mine.items;demos=published.items;
    if(route?.mode==='saved'&&!items.some(item=>item.id===route.id))hideRoute();
    paint();render();
  }
  function closeWaypointPopup(){clearTimeout(waypointTimer);waypointPopup?.remove();waypointPopup=null;}
  async function checkSession({reopen=false}={}){
    store.expireIfNeeded();
    const current=++sequence,valid=()=>current===sequence;
    try{
      const response=await fetch('/api/account/session',{cache:'no-store'}),data=await response.json();
      if(!valid())return;
      if(!response.ok)throw new Error('Account service unavailable.');
      accountEnabled=data.enabled===true;sessionKnown=true;
      const next=data.username||null;
      if(next!==identity){
        closeWaypointPopup();picking=false;items=[];hideRoute();identity=next;render();
      }
      if(next!==(initialUsername||null)){
        if(accountEnabled&&reopen)nav?.reopenAfterReload();
        location.reload();return;
      }
      nav?.show(accountEnabled);
      await refresh(valid);
    }catch{
      if(valid()){sessionKnown=false;identity=null;picking=false;items=[];hideRoute();render();}
    }
  }
  $('saved-clear-route').onclick=hideRoute;
  const visibility=()=>{if(!document.hidden)void checkSession();};
  const activity=event=>{if(event.isTrusted&&guest()&&!document.hidden&&(event.type!=='pointermove'||event.buttons))store.activity();};
  const activityEvents=['pointerdown','pointermove','keydown','input','wheel'];
  const restore=event=>{if(event.persisted)void checkSession();};
  window.addEventListener('focus',checkSession);
  window.addEventListener('pageshow',restore);
  document.addEventListener('visibilitychange',visibility);
  for(const name of activityEvents)document.addEventListener(name,activity,{capture:true,passive:true});
  // Own Escape before the map drawer's bubbling listener sees it.
  const onWaypointKeydown=e=>{
    // A native modal (such as the routing layer guide) sits above the map.
    if(document.querySelector('dialog[open]'))return;
    handleWaypointEscape(e,{
      isOpen:waypointPopup?.isOpen()===true,isPicking:picking,
      close:closeWaypointPopup,cancel:()=>{picking=false;onNotice('');},
    });
  };
  document.addEventListener('keydown',onWaypointKeydown,true);
  map.on('remove',()=>{
    store.dispose();window.removeEventListener('focus',checkSession);window.removeEventListener('pageshow',restore);document.removeEventListener('visibilitychange',visibility);
    document.removeEventListener('keydown',onWaypointKeydown,true);
    for(const name of activityEvents)document.removeEventListener(name,activity,true);
  });
  map.on('style.load',paint);
  map.on('movestart',()=>clearTimeout(waypointTimer));
  map.on('dblclick',()=>clearTimeout(waypointTimer));
  void checkSession();
  function openWaypoint(location,existing=null){
    closeWaypointPopup();
    const point=[normalizeLon(location.lng),location.lat],account=identity,temporary=useGuest();
    const {form,name}=waypointPopupContent({point,account:account||temporary,existing,parseCoordinate,...(accountEnabled?{onSignIn:()=>nav?.open()}:{}),async onSave(title,nextPoint){
      if(account!==identity||(!account&&!temporary))throw new Error('Sign in to save this waypoint.');
      const value={kind:'waypoint',id:existing?.id,name:title,point:nextPoint,notes:existing?.notes};
      const {item}=temporary?guestRequest('save',{...value,expectedUpdated:existing?.updated}):await json('/save',value,endpoint,account);
      if(account!==identity)return;
      items=[item,...items.filter(previous=>previous.id!==item.id)];
      showPins=true;paint();render();if(waypointPopup===popup)closeWaypointPopup();
      onNotice('Waypoint saved: '+item.name);
    },async onDelete(){
      if(!existing||account!==identity||(!account&&!temporary))throw new Error('Sign in to delete this waypoint.');
      if(!await confirmAction({title:'Delete waypoint?',message:'“'+existing.name+'” will be removed from your saved places.',action:'Delete waypoint',danger:true})||account!==identity)return;
      if(temporary)guestRequest('remove',{id:existing.id,confirm:true,expectedUpdated:existing.updated});
      else await json('/remove',{id:existing.id},endpoint,account);
      if(account!==identity)return;
      items=items.filter(item=>item.id!==existing.id);paint();render();if(waypointPopup===popup)closeWaypointPopup();
      onNotice('Waypoint deleted.');
    }});
    const popup=new Popup({className:'standalone-waypoint-anchor',closeOnClick:false,maxWidth:'min(280px, 78vw)',focusAfterOpen:false});
    waypointPopup=popup.setLngLat(location).setDOMContent(form).addTo(map);
    name?.focus({preventScroll:true});
  }
  function plainClick(e){
    const a=e.originalEvent;
    return !e.defaultPrevented&&canPick()&&!(a?.detail>1||(a?.button??0)!==0||a?.altKey||a?.metaKey||a?.ctrlKey||a?.shiftKey);
  }
  return {openRouteLink,canSaveGuest:useGuest,
    saveGuestItem:body=>guestRequest('save',body),
    updateGuestStudy:(id,name,bytes)=>{if(useGuest())return store.updateStudy(id,name,bytes);return false;},
    justPicked:()=>performance.now()-pickedAt<600,editAt:e=>{
    if((!identity&&!useGuest())||!plainClick(e))return false;
    const layers=[sourceId+'-pins',sourceId+'-labels'].filter(id=>map.getLayer(id));
    if(!layers.length)return false;
    const hits=map.queryRenderedFeatures(e.point,{layers});
    const item=hits.map(f=>f.properties?.savedWaypointId).filter(Boolean).map(id=>items.find(entry=>entry.id===id&&entry.kind==='waypoint')).find(Boolean);
    if(!item)return false;
    openWaypoint({lng:item.point[0]+360*Math.round((e.lngLat.lng-item.point[0])/360),lat:item.point[1]},item);return true;
  },openAt:e=>{
    if(!plainClick(e))return false;
    // Leave the event unconsumed so the map's click-to-copy handler also runs.
    clearTimeout(waypointTimer);waypointTimer=setTimeout(()=>openWaypoint(e.lngLat),230);return true;
  },pick:e=>{
    if(!picking||(!identity&&!useGuest()))return false;
    e.preventDefault();picking=false;pickedAt=performance.now();onNotice('');
    openWaypoint(e.lngLat);return true;
  }};
}
