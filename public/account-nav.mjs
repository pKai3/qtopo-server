const bridge='qtopo-account',resumeKey='qtopo-reopen-account';
export const accountMessage=(type,details={})=>({bridge,type,...details});
export function accountFrameMessage(event,origin,source){
  if(event.origin!==origin||event.source!==source||event.data?.bridge!==bridge)return null;
  const data=event.data;
  if(['close','session','changed'].includes(data.type))return {type:data.type};
  if(data.type==='item'&&['waypoint','stop','route','study'].includes(data.action)&&typeof data.id==='string'&&/^[a-f0-9-]{36}$/i.test(data.id))
    return {type:'item',action:data.action,id:data.id};
  return null;
}

export function attachAccountNavigation({beforeOpen=()=>{},afterClose=()=>{},onSession=()=>{},onChanged=()=>{},onItem,canAddStop=()=>false}={}){
  const trigger=document.querySelector('[data-account-trigger]'),dialog=document.getElementById('account-dialog');
  if(!trigger||!dialog)return null;
  const iframe=dialog.querySelector('iframe');
  function open(){
    if(dialog.open||trigger.hidden)return;
    beforeOpen();
    dialog.showModal();
    iframe.src='/account/embed'+(onItem?'?map=1'+(canAddStop()?'&addStop=1':''):'');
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
  });
  const show=enabled=>{
    trigger.hidden=!enabled;
    if(enabled)try{if(sessionStorage.getItem(resumeKey)==='1'){sessionStorage.removeItem(resumeKey);open();}}catch{}
  };
  return {open,show,reopenAfterReload(){try{sessionStorage.setItem(resumeKey,'1');}catch{}}};
}

if(globalThis.document?.querySelector('[data-account-trigger="standalone"]')){
  const nav=attachAccountNavigation();
  fetch('/api/account/session',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(data=>nav?.show(data?.enabled===true)).catch(()=>{});
}
