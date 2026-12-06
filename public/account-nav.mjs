const bridge='qtopo-account',resumeKey='qtopo-reopen-account';
export const accountMessage=(type,details={})=>({bridge,type,...details});
export function accountFrameMessage(event,origin,source){
  if(event.origin!==origin||event.source!==source||event.data?.bridge!==bridge)return null;
  const data=event.data;
  if(['close','session','changed','projects','guest-activity','routing-profiles'].includes(data.type))return {type:data.type};
  if(data.type==='map-tool'){
    if(['add-waypoint','save-study'].includes(data.action))return {type:data.type,action:data.action};
    if(data.action==='show-waypoints'&&typeof data.checked==='boolean')return {type:data.type,action:data.action,checked:data.checked};
    return null;
  }
  if(data.type==='guest-request'&&data.request&&typeof data.request==='object')return {type:data.type,request:data.request};
  if(data.type==='item'&&['waypoint','route','study','guest-study'].includes(data.action)&&typeof data.id==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(data.id))
    return {type:'item',action:data.action,id:data.id};
  if(data.type==='study-renamed'){
    const {item,expectedUpdated}=data;
    if(typeof item?.id==='string'&&/^[a-f0-9-]{36}$/.test(item.id)&&typeof item.caseId==='string'&&/^[a-z0-9-]{1,100}$/.test(item.caseId)&&
      typeof item.name==='string'&&item.name.length>0&&item.name.length<=160&&Number.isSafeInteger(expectedUpdated)&&
      Number.isSafeInteger(item.updated)&&item.updated>=expectedUpdated)
      return {type:data.type,item:{id:item.id,caseId:item.caseId,name:item.name,updated:item.updated,...(item.hasGpx===true?{hasGpx:true}:{})},expectedUpdated};
  }
  return null;
}

export function accountDialogEntry(href){
  if(!href)return null;
  const url=new URL(href);
  if(url.searchParams.get('account')!=='1')return null;
  const hash=new URLSearchParams(url.hash.slice(1));
  let fragment=url.hash==='#account-projects'?url.hash:'';
  for(const key of ['recovery','reset','verify','invite']){
    const token=hash.get(key);
    if(token&&/^[A-Za-z0-9_-]{43}$/.test(token)){fragment='#'+key+'='+token;break;}
  }
  return {fragment};
}

// Capture a mailed fragment before map startup rewrites the camera URL.
let pendingAccountEntry=accountDialogEntry(globalThis.location?.href);

export function attachAccountNavigation({beforeOpen=()=>{},afterClose=()=>{},onSession=()=>{},onChanged=()=>{},onItem,onGuestRequest,onGuestActivity=()=>{},onStudyRenamed=()=>{},mapTools=()=>({}),onMapTool=()=>{}}={}){
  const trigger=document.querySelector('[data-account-trigger]'),dialog=document.getElementById('account-dialog');
  if(!trigger||!dialog)return null;
  const iframe=dialog.querySelector('iframe');
  let direct=pendingAccountEntry??accountDialogEntry(globalThis.location?.href);
  pendingAccountEntry=null;
  function open(){
    if(dialog.open||trigger.hidden)return;
    beforeOpen();
    dialog.showModal();
    refreshFrame();
  }
  function refreshFrame(){
    if(!dialog.open)return;
    const query=new URLSearchParams();
    if(onItem){
      const tools=mapTools();
      query.set('map','1');
      if(tools.showPins===false)query.set('showPins','0');
      if(tools.canSaveStudy===true)query.set('saveStudy','1');
    }
    const fragment=direct?.fragment||'';
    if(direct){
      direct=null;
      const clean=new URL(location.href);
      clean.searchParams.delete('account');
      clean.hash='';
      history.replaceState(history.state,'',clean.pathname+clean.search);
    }
    iframe.src='/account/embed'+(query.size?'?'+query:'')+fragment;
  }
  trigger.addEventListener('click',open);
  dialog.addEventListener('close',()=>{
    // A hidden iframe must not keep privileged account polling active.
    iframe.removeAttribute('src');
    afterClose();
  });
  window.addEventListener('message',event=>{
    if(!dialog.open)return;
    const message=accountFrameMessage(event,location.origin,iframe.contentWindow);
    if(message?.type==='close')dialog.close();
    else if(message?.type==='session')onSession();
    else if(message?.type==='changed')onChanged();
    else if(message?.type==='projects')notifyProjectNavigation();
    else if(message?.type==='routing-profiles')notifyRoutingProfilesChanged();
    else if(message?.type==='study-renamed')onStudyRenamed(message.item,message.expectedUpdated);
    else if(message?.type==='item')void onItem?.(message.action,message.id);
    else if(message?.type==='map-tool')onMapTool(message.action,message.checked);
    else if(message?.type==='guest-activity')onGuestActivity();
    else if(message?.type==='guest-request'&&onGuestRequest){
      const response=onGuestRequest(message.request);
      if(response)iframe.contentWindow.postMessage(accountMessage('guest-result',{response}),location.origin);
    }
  });
  const show=enabled=>{
    trigger.hidden=!enabled;
    if(!enabled)return;
    if(direct){open();return;}
    try{if(sessionStorage.getItem(resumeKey)==='1'){sessionStorage.removeItem(resumeKey);open();}}catch{}
  };
  return {open,show,refreshFrame,reopenAfterReload(){try{sessionStorage.setItem(resumeKey,'1');}catch{}}};
}

const profileChannel='qtopo-routing-profiles-changed';
function notifyRoutingProfilesChanged(target=globalThis.window){
  target?.dispatchEvent?.(new Event(profileChannel));
}
export function announceRoutingProfilesChanged(){
  if(typeof BroadcastChannel==='undefined')return;
  try{
    const channel=new BroadcastChannel(profileChannel);
    channel.postMessage('refresh');channel.close();
  }catch{/* Other open tabs can refresh on focus. */}
}
export function listenRoutingProfilesChanged(refresh,target=globalThis.window){
  target?.addEventListener(profileChannel,refresh);
  target?.addEventListener('focus',refresh);
  target?.addEventListener('pageshow',event=>{if(event.persisted)refresh();});
  if(typeof BroadcastChannel!=='undefined')try{
    const channel=new BroadcastChannel(profileChannel);
    channel.addEventListener('message',event=>{if(event.data==='refresh')refresh();});
    target?.addEventListener('pagehide',event=>{if(!event.persisted)channel.close();});
  }catch{}
}

export const PROJECT_CHANGED='qtopo-project-changed';
export function notifyProjectNavigation(target=globalThis.window){
  target?.dispatchEvent?.(new Event(PROJECT_CHANGED));
}
const projectChannel='qtopo-project-toolbar';
export function announceProjectNavigation(target=globalThis.window){
  notifyProjectNavigation(target);
  if(typeof BroadcastChannel==='undefined'||!target)return;
  try{
    const channel=new BroadcastChannel(projectChannel);
    channel.postMessage('refresh');channel.close();
  }catch{/* Focus/restore refresh remains available. */}
}

let pendingProjectActivation=Promise.resolve();
export function activateProjectForOpenedItem(item,{account,current=()=>true,request=fetch,onActivated=announceProjectNavigation}={}){
  if(!account)return Promise.resolve(false);
  // Serialize rapid route opens so a slow older request can't win the race.
  const next=pendingProjectActivation.catch(()=>{}).then(async()=>{
    if(!current())return false;
    const response=await request('/api/account/projects/activate-item',{method:'POST',
      headers:{'Content-Type':'application/json','X-QTopo-Account':account},body:JSON.stringify(item)});
    if(!response.ok)throw new Error('The route opened, but its project could not be selected.');
    if(!current())return false;
    const {activeId}=await response.json();
    if(!activeId||!current())return false;
    if(globalThis.document?.querySelector('[data-project-selector]')?.value!==activeId)onActivated();
    return true;
  });
  pendingProjectActivation=next;
  return next;
}

export function attachProjectNavigation({doc=globalThis.document,target=globalThis.window,
  request=globalThis.fetch,loc=globalThis.location}={}){
  const select=doc?.querySelector('[data-project-selector]');
  if(!select)return null;
  const wrapper=select.parentElement,status=wrapper.querySelector('[role="status"]');
  const manage='manage-projects',temporary='temporary-default',api='/api/account/projects';
  let generation=0,username=null,projects=[],activeId='',available=false,changing=false,refreshPending=false;
  const option=(value,label)=>Object.assign(doc.createElement('option'),{value,textContent:label});
  const statusText=text=>{if(status.textContent!==text)status.textContent=text;};
  function render(){
    wrapper.hidden=!available;
    const selected=projects.find(project=>project.id===activeId);
    select.replaceChildren(...(selected?projects.map(project=>option(project.id,project.name)):[option('',username?'Projects unavailable':'Projects')]),
      option(manage,'Manage projects…'));
    select.value=selected?activeId:'';
    select.title=selected?(username?'Active project: '+selected.name:'Temporary Default project for this map tab'):'Active project unavailable';
    select.disabled=changing;
  }
  async function json(url,account,body){
    const headers=account?{'X-QTopo-Account':account}:{};
    const response=await request(url,body?{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)}
      :{headers,cache:'no-store'});
    const data=await response.json();
    if(!response.ok)throw Object.assign(new Error(data.error||'Could not load projects.'),{status:response.status});
    return data;
  }
  async function refresh(){
    if(changing){refreshPending=true;return;}
    const turn=++generation,current=()=>turn===generation;
    try{
      const session=await json('/api/account/session');
      if(!current())return;
      available=session.enabled===true;
      const account=session.username||null;
      if(account!==username){username=account;projects=[];activeId='';}
      if(!available){projects=[];activeId='';render();return;}
      if(!account){projects=[{id:temporary,name:'Default'}];activeId=temporary;render();return;}
      const data=await json(api,account);
      if(!current())return;
      projects=Array.isArray(data.projects)?data.projects.filter(p=>p&&typeof p.id==='string'&&p.id!==manage&&p.id!==temporary&&typeof p.name==='string'):[];
      activeId=data.activeId;
      render();
    }catch{
      if(current()){projects=[];activeId='';render();}
    }
  }
  async function selectProject(){
    if(changing)return;
    const id=select.value;
    if(id===manage){
      render();
      const trigger=doc.querySelector('[data-account-trigger]:not([hidden])');
      if(trigger){trigger.click();return;}
      if(loc.pathname.replace(/\/$/,'')==='/account'){
        (doc.getElementById(username?'account-projects':'guest'))?.scrollIntoView({block:'start'});
      }else loc.assign('/account/#account-projects');
      return;
    }
    const project=projects.find(item=>item.id===id),account=username;
    // The signed-out Default is only an indicator. Never write guest state.
    if(!account||!project||id===activeId){render();return;}
    const hadFocus=doc.activeElement===select;
    generation++;changing=true;render();
    try{
      const result=await json(api+'/activate',account,{id});
      if(result.activeId!==id)throw new Error('Could not switch projects.');
      activeId=id;
      statusText('Active project: '+project.name);
      announceProjectNavigation(target);
    }catch(error){
      statusText(error.message||'Could not switch projects.');
      // The old choice remains on transient failures; don't display a private
      // project list after the server rejected the signed-in account.
      if(error.status===401||error.status===409){projects=[];activeId='';refreshPending=true;}
    }finally{
      changing=false;render();
      if(hadFocus&&(!doc.activeElement||doc.activeElement===select||doc.activeElement===doc.body))select.focus({preventScroll:true});
      if(refreshPending){refreshPending=false;void refresh();}
    }
  }
  select.addEventListener('change',()=>void selectProject());
  target.addEventListener(PROJECT_CHANGED,()=>void refresh());
  target.addEventListener('focus',()=>void refresh());
  target.addEventListener('pageshow',event=>{if(event.persisted)void refresh();});
  void refresh();
  return {refresh,selectProject};
}

if(globalThis.document?.querySelector('[data-project-selector]')){
  attachProjectNavigation();
  if(window===window.parent&&typeof BroadcastChannel!=='undefined')try{
    const channel=new BroadcastChannel(projectChannel);
    channel.addEventListener('message',event=>{if(event.data==='refresh')notifyProjectNavigation();});
    window.addEventListener('pagehide',event=>{if(!event.persisted)channel.close();});
  }catch{}
}

if(globalThis.document?.querySelector('[data-account-trigger="standalone"]')){
  const nav=attachAccountNavigation();
  fetch('/api/account/session',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(data=>nav?.show(data?.enabled===true)).catch(()=>{});
}
