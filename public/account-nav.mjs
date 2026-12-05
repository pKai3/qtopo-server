const nav=document.querySelector('[data-account-link]');
if(nav){
  try{
    const r=await fetch('/api/account/session',{cache:'no-store'});
    if(r.ok){
      const session=await r.json();
      if(session.enabled){nav.hidden=false;nav.textContent=session.username?'Account':'Sign in';}
    }
  }catch{}
}
