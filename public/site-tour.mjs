const cookieName='qtopo_controls_tour_v1';
export function tourOptedOut(cookies='') {
  return cookies.split(';').some(cookie=>cookie.trim()===cookieName+'=hidden');
}

export function attachSiteTour({dialog,button,doc=globalThis.document,secure=globalThis.location?.protocol==='https:'}={}) {
  if(!dialog)return {enter:()=>false,open:()=>false};
  const panels=[...dialog.querySelectorAll('[data-tour-step]')];
  const find=name=>dialog.querySelector('[data-tour-'+name+']');
  const skip=find('skip'),next=find('next'),back=find('back'),dontShow=find('hide'),counter=find('progress');
  const accountLink=new URLSearchParams(globalThis.location?.search).get('account')==='1';
  let shown=false,index=0;
  const optedOut=()=>{try{return tourOptedOut(doc.cookie);}catch{return false;}};
  function remember(){
    try{
      if(dontShow.checked)doc.cookie=cookieName+'=hidden; Path=/; Max-Age=31536000; SameSite=Lax'+(secure?'; Secure':'');
      else if(optedOut())doc.cookie=cookieName+'=; Path=/; Max-Age=0; SameSite=Lax'+(secure?'; Secure':'');
    }catch{}
  }
  function paint(focus=false){
    for(const [i,panel] of panels.entries())panel.hidden=i!==index;
    counter.textContent=`Step ${index+1} of ${panels.length}`;
    back.disabled=index===0;
    next.textContent=index===panels.length-1?'Done':'Next';
    if(focus)panels[index].querySelector('h3')?.focus({preventScroll:true});
  }
  function open(){
    if(!panels.length||dialog.open||[...doc.querySelectorAll('dialog[open]')].some(other=>other!==dialog))return false;
    shown=true;index=0;dontShow.checked=optedOut();paint();
    dialog.showModal();return true;
  }
  function close(){remember();dialog.close();}
  skip.addEventListener('click',close);
  back.addEventListener('click',()=>{if(index>0){index--;paint(true);}});
  next.addEventListener('click',()=>{if(index+1>=panels.length)close();else{index++;paint(true);}});
  dontShow.addEventListener('change',remember);
  const dismiss=event=>{
    if(!dialog.open)return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  dialog.addEventListener('cancel',dismiss);
  dialog.addEventListener('keydown',event=>{if(event.key==='Escape')dismiss(event);});
  button?.addEventListener('click',open);
  return {open,enter:()=>!accountLink&&!shown&&!optedOut()&&open()};
}
