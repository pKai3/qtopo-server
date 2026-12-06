const bridge='qtopo-account',resumeKey='qtopo-reopen-account';
export const accountMessage=(type,details={})=>({bridge,type,...details});
export function accountFrameMessage(event,origin,source){
  if(event.origin!==origin||event.source!==source||event.data?.bridge!==bridge)return null;
  const data=event.data;
  if(['close','session','changed','guest-activity'].includes(data.type))return {type:data.type};
  if(data.type==='map-tool'){
    if(['add-waypoint','save-study'].includes(data.action))return {type:data.type,action:data.action};
    if(data.action==='show-waypoints'&&typeof data.checked==='boolean')return {type:data.type,action:data.action,checked:data.checked};
    return null;
  }
  if(data.type==='guest-request'&&data.request&&typeof data.request==='object')return {type:data.type,request:data.request};
  if(data.type==='item'&&['waypoint','stop','route','study','guest-study'].includes(data.action)&&typeof data.id==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(data.id))
    return {type:'item',action:data.action,id:data.id};
  return null;
}

export function attachAccountNavigation({beforeOpen=()=>{},afterClose=()=>{},onSession=()=>{},onChanged=()=>{},onItem,onGuestRequest,onGuestActivity=()=>{},canAddStop=()=>false,mapTools=()=>({}),onMapTool=()=>{}}={}){
  const trigger=document.querySelector('[data-account-trigger]'),dialog=document.getElementById('account-dialog');
  if(!trigger||!dialog)return null;
  const iframe=dialog.querySelector('iframe');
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
      if(canAddStop())query.set('addStop','1');
      if(tools.showPins===false)query.set('showPins','0');
      if(tools.canSaveStudy===true)query.set('saveStudy','1');
    }
    iframe.src='/account/embed'+(query.size?'?'+query:'');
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
    if(enabled)try{if(sessionStorage.getItem(resumeKey)==='1'){sessionStorage.removeItem(resumeKey);open();}}catch{}
  };
  return {open,show,refreshFrame,reopenAfterReload(){try{sessionStorage.setItem(resumeKey,'1');}catch{}}};
}

if(globalThis.document?.querySelector('[data-account-trigger="standalone"]')){
  const nav=attachAccountNavigation();
  fetch('/api/account/session',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(data=>nav?.show(data?.enabled===true)).catch(()=>{});
}
