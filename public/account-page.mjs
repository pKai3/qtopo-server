import { showAccountAdmin } from './account-admin.mjs';
const guest=document.querySelector('#guest'),signedIn=document.querySelector('#signed-in'),notice=document.querySelector('#account-notice');
const message=(text,error=false)=>{notice.textContent=text;notice.dataset.error=String(error);};
const passwordPanel=document.querySelector('#change-password');
const passwordForm=passwordPanel.querySelector('form');
let studyListEpoch=0;
async function showStudies(username){
  const list=document.querySelector('#account-saved-studies'),epoch=++studyListEpoch;
  list.replaceChildren();
  if(!username)return;
  const item=text=>{const li=document.createElement('li');li.textContent=text;return li;};
  list.append(item('Loading saved studies…'));
  try{
    const res=await fetch('/api/account/studies',{cache:'no-store'});
    if(!res.ok)throw new Error('Could not load saved studies.');
    const data=await res.json();
    if(epoch!==studyListEpoch)return;
    list.replaceChildren(...(data.items.length?data.items.map(s=>{
      const li=item(''),link=document.createElement('a');link.href='/routing/?savedStudy='+encodeURIComponent(s.id);link.textContent=s.name;
      li.append(link);return li;
    }):[item('No saved studies yet.')]));
  }catch(e){if(epoch===studyListEpoch)list.replaceChildren(item(e.message));}
}
const update=(username,admin=false)=>{
  passwordForm.reset();
  passwordPanel.open=false;
  passwordForm.elements.accountUsername.value=username||'';
  signedIn.hidden=!username;guest.hidden=!!username;
  showAccountAdmin(!!username && admin === true);
  void showStudies(username);
  document.querySelector('#signed-in-title').textContent=username?'Signed in as '+username:'';
};
const invite=new URLSearchParams(location.hash.slice(1)).get('invite');
if(invite){
  document.querySelector('#invite').open=true;document.querySelector('[name=token]').value=invite.slice(0,43);
  history.replaceState(null,'',location.pathname+location.search);
}
for(const form of document.querySelectorAll('[data-action]')){
  form.addEventListener('submit',async event=>{
    event.preventDefault();const button=form.querySelector('button');button.disabled=true;
    const action=form.dataset.action,body=Object.fromEntries(new FormData(form));
    if(body.username)body.username=body.username.trim();
    if(body.email)body.email=body.email.trim();
    if(body.token)body.token=body.token.trim();
    try{
      if(action==='password'){
        if(body.newPassword!==body.confirmPassword)throw new Error('New passwords do not match.');
        delete body.confirmPassword;
        delete body.accountUsername;
      }
      const res=await fetch('/api/account/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error||'Could not complete the request.');
      form.reset();
      if(action==='request')message(data.message);
      else {update(data.username,data.admin);message(action==='password'?'Password changed. Other devices were signed out.':'Signed in.');}
    }catch(err){message(err.message||'Could not connect to QTopo.',true);}
    finally{button.disabled=false;}
  });
}
document.querySelector('#sign-out').addEventListener('click',async event=>{
  const button=event.currentTarget;button.disabled=true;
  try{
    const res=await fetch('/api/account/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    if(!res.ok)throw new Error('Sign-out failed. Try again.');
    update(null);message('Signed out.');
  }catch(err){message(err.message,true);}finally{button.disabled=false;}
});
try{
  const res=await fetch('/api/account/session',{cache:'no-store'}),data=await res.json();
  if(!res.ok||!data.enabled)message('Accounts are not enabled on this QTopo server.',true);
  else {update(data.username,data.admin);message('');}
}catch{message('Account service unavailable.',true);}
