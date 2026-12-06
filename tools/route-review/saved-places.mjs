const endpoint='/api/account/library',studiesEndpoint='/api/account/studies',sourceId='qtopo-saved-private';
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
export function waypointPopupContent({point,account,existing,parseCoordinate,onSave,onDelete,writeClipboard=text=>navigator.clipboard.writeText(text)}){
  const form=make('form');form.className='standalone-waypoint-popup';
  const coordinates=itemButton(shownPoint(point),async()=>{
    try{await writeClipboard(shownPoint(point));feedback.textContent='Coordinates copied.';}
    catch{feedback.textContent='Could not copy coordinates.';}
  });
  coordinates.className='text-button waypoint-popup-coordinates';coordinates.setAttribute('aria-label','Copy coordinates: '+shownPoint(point));
  const feedback=make('small');feedback.setAttribute('role','status');
  form.append(make('strong',existing?'Edit waypoint':'New waypoint'),coordinates);
  if(!account){
    const signIn=make('a','Sign in to save');signIn.href='/account/';form.append(signIn,feedback);return {form};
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

export function attachSavedPlaces({map,Popup,onNotice,parseCoordinate,saveStudyNow,initialUsername,canPick,canInsert,insert}){
  const trigger=$('saved-places'),dialog=$('saved-dialog'),form=$('saved-edit'),status=$('saved-status'),pins=$('saved-show-pins');
  let identity=initialUsername||null,items=[],studies=[],demos=[],edit=null,picking=false,pickedAt=0,route=null,sequence=0,busy=false;
  let waypointPopup,waypointTimer;
  function paint(){
    if(!map.getStyle()?.layers)return;
    const features=pins.checked?items.filter(x=>x.kind==='waypoint').map(x=>({type:'Feature',geometry:{type:'Point',coordinates:x.point},properties:{name:x.name,savedWaypointId:x.id}})):[];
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
  function clearEdit(){edit=null;form.reset();form.hidden=true;}
  function startEdit(item){
    edit=item;form.hidden=false;form.elements.name.value=item.name||'';form.elements.notes.value=item.notes||'';
    $('saved-edit-title').textContent=item.id?'Update '+item.kind:'Save '+item.kind;
    $('saved-coordinate-label').hidden=item.kind!=='waypoint';
    form.elements.coordinate.required=item.kind==='waypoint';
    form.elements.coordinate.value=item.point?shownPoint(item.point):'';
    form.elements.name.focus();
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
  async function openRouteLink(mode,id,owner){
    if(!/^[0-9a-f-]{36}$/i.test(id||''))throw new Error('This route link is invalid.');
    const segment='/'+encodeURIComponent(id), adminOwner=owner?'/'+encodeURIComponent(owner):'';
    const record=mode==='demo'?await json(segment,undefined,'/api/account/demos')
      :mode==='member'&&owner?await json(adminOwner+segment,undefined,'/api/account/admin/library')
      :mode==='saved'?await json(segment)
      :mode==='study'?await json(adminOwner+segment,undefined,owner?'/api/account/admin/study-route':'/api/account/study-route')
      :null;
    if(!record?.item?.gpx)throw new Error('This route has no saved GPX yet.');
    route={id,...savedTrack(record.item.gpx)};
    paint();$('saved-clear-route').hidden=false;
    zoom(route.segments.flat());
    onNotice('Showing '+record.item.name,false,4000);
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
    $('saved-private-controls').hidden=!identity;
    $('saved-private-lists').hidden=!identity;
    const row=x=>{
      const li=make('li'),caption=make('div'),actions=make('div');
      caption.append(make('strong',x.name));
      if(x.point)caption.append(make('small',shownPoint(x.point)));
      if(x.notes)caption.append(make('small',x.notes));
      actions.append(itemButton('Show',()=>act(async valid=>{
        if(x.point){pins.checked=true;paint();dialog.close();zoom([x.point]);return;}
        const {item}=await json('/'+x.id,undefined,x.demo?'/api/account/demos':endpoint);if(!valid())return;
        route={id:x.id,...savedTrack(item.gpx)};paint();$('saved-clear-route').hidden=false;
        dialog.close();zoom(route.segments.flat());onNotice('Showing saved reference: '+x.name,false,4000);
      })));
      if(x.kind==='route'){
        actions.append(itemButton('GPX',()=>act(async valid=>{
          const {item}=await json('/'+x.id,undefined,x.demo?'/api/account/demos':endpoint);if(!valid())return;
          const href=URL.createObjectURL(new Blob([item.gpx],{type:'application/gpx+xml'}));
          const link=make('a');link.href=href;link.download=item.name.replace(/[^\p{L}\p{N}_. -]/gu,'_')+'.gpx';link.click();
          setTimeout(()=>URL.revokeObjectURL(href),1000);
        })));
      }else if(canInsert())actions.append(itemButton('Add as stop',()=>{
        try{if(!canInsert())throw new Error('Select a route section before adding a saved stop.');insert(x.point,x.name);dialog.close();}
        catch(e){status.textContent=e.message;}
      }));
      if(!x.demo)actions.append(itemButton('Edit',()=>startEdit(x)),itemButton('Delete',()=>{
        if(!window.confirm('Delete "'+x.name+'" from your saved places?'))return;
        void act(async valid=>{await json('/remove',{id:x.id});if(!valid())return;if(route?.id===x.id)hideRoute();clearEdit();await refresh(valid);if(valid())status.textContent='Deleted.';});
      }));
      li.append(caption,actions);return li;
    };
    for(const [kind,id,fallback] of [['route','saved-routes','No older GPX references.'],['waypoint','saved-waypoints','No saved waypoints yet.']]){
      const rows=items.filter(x=>x.kind===kind).map(row);$(id).replaceChildren(...(rows.length?rows:[make('li',fallback)]));
    }
    $('saved-studies').replaceChildren(...(studies.length?studies.map(x=>{
      const li=make('li'),open=make('a','Open study');open.href='/routing/?savedStudy='+encodeURIComponent(x.id);
      li.append(make('strong',x.name),open);return li;
    }):[make('li','No saved studies yet.')]));
    $('published-demo-section').hidden=!demos.length;
    $('published-demos').replaceChildren(...demos.map(x=>row({...x,demo:true})));

  }
  async function refresh(valid=()=>true){
    const [mine,workspaces,published]=await Promise.all([identity?json():{items:[]},identity?json('',undefined,studiesEndpoint):{items:[]},json('',undefined,'/api/account/demos').catch(()=>({items:[]}))]);
    if(!valid())return;
    items=mine.items;studies=workspaces.items;demos=published.items;trigger.hidden=!identity&&!demos.length;
    trigger.textContent=identity?'Saved':'Demos';paint();render();
  }
  function closeWaypointPopup(){clearTimeout(waypointTimer);waypointPopup?.remove();waypointPopup=null;}
  async function checkSession(){
    const current=++sequence;const valid=()=>current===sequence;
    try{
      const response=await fetch('/api/account/session',{cache:'no-store'}),data=await response.json();
      if(!valid())return;
      const next=response.ok?data.username:null;
      if(response.ok&&(next||null)!==(initialUsername||null)){location.reload();return;}
      if(next!==identity){closeWaypointPopup();picking=false;items=[];studies=[];hideRoute();clearEdit();identity=next;if(dialog.open)dialog.close();}
      await refresh(valid);
    }catch{if(valid()){identity=null;picking=false;items=[];studies=[];hideRoute();clearEdit();if(dialog.open)dialog.close();trigger.hidden=!demos.length;trigger.textContent='Demos';render();}}
  }
  trigger.onclick=()=>{
    closeWaypointPopup();dialog.showModal();clearEdit();status.textContent='';
    void act(refresh);
  };
  $('saved-pick').onclick=()=>{
    if(!canPick()){status.textContent='Finish the current map edit first.';return;}
    picking=true;dialog.close();onNotice('Click the map to place a saved waypoint. Escape cancels.');
  };
  $('saved-current-route').onclick=()=>{
    try{
      if(!saveStudyNow())throw new Error('Open a prepared study in Routing first.');
      dialog.close();
    }catch(e){status.textContent=e.message;}
  };
  $('saved-cancel-edit').onclick=clearEdit;
  $('saved-clear-route').onclick=hideRoute;
  pins.onchange=paint;
  form.onsubmit=e=>{
    e.preventDefault();
    if(!edit)return;
    void act(async valid=>{
      const data=new FormData(form),kind=edit.kind;
      const item={id:edit.id,kind,name:data.get('name'),notes:data.get('notes')};
      if(kind==='waypoint')item.point=parseCoordinate(data.get('coordinate'));
      else if(edit.gpx)item.gpx=edit.gpx;
      await json('/save',item);if(!valid())return;clearEdit();await refresh(valid);
      if(valid())status.textContent=kind==='route'?'Route saved privately.':'Waypoint saved privately.';
    });
  };
  window.addEventListener('focus',checkSession);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkSession();});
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
  map.on('remove',()=>document.removeEventListener('keydown',onWaypointKeydown,true));
  map.on('style.load',paint);
  map.on('movestart',()=>clearTimeout(waypointTimer));
  map.on('dblclick',()=>clearTimeout(waypointTimer));
  void checkSession();
  function openWaypoint(location,existing=null){
    closeWaypointPopup();
    const point=[normalizeLon(location.lng),location.lat],account=identity;
    const {form,name}=waypointPopupContent({point,account,existing,parseCoordinate,async onSave(title,nextPoint){
      if(!account||account!==identity)throw new Error('Sign in to save this waypoint.');
      const {item}=await json('/save',{kind:'waypoint',id:existing?.id,name:title,point:nextPoint,notes:existing?.notes},endpoint,account);
      if(account!==identity)return;
      items=[item,...items.filter(previous=>previous.id!==item.id)];
      pins.checked=true;paint();render();if(waypointPopup===popup)closeWaypointPopup();
      onNotice('Waypoint saved: '+item.name);
    },async onDelete(){
      if(!existing||!account||account!==identity)throw new Error('Sign in to delete this waypoint.');
      if(!window.confirm('Delete "'+existing.name+'" from your saved places?'))return;
      await json('/remove',{id:existing.id},endpoint,account);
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
  return {openRouteLink,justPicked:()=>performance.now()-pickedAt<600,editAt:e=>{
    if(!identity||!plainClick(e))return false;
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
    if(!picking||!identity)return false;
    e.preventDefault();picking=false;pickedAt=performance.now();onNotice('');
    openWaypoint(e.lngLat);return true;
  }};
}
