import { showAccountAdmin } from './account-admin.mjs';
import { showStudyStorage } from './account-study-storage.mjs';
import { showProjects } from './account-projects.mjs';
const guest=document.querySelector('#guest'),signedIn=document.querySelector('#signed-in'),notice=document.querySelector('#account-notice');
const message=(text,error=false)=>{notice.textContent=text;notice.dataset.error=String(error);};
const passwordPanel=document.querySelector('#change-password');
const passwordForm=passwordPanel.querySelector('form');
const signup=document.querySelector('#signup'),verification=document.querySelector('#verify-registration');
const invitePanel=document.querySelector('#invite'),signInPanel=document.querySelector('#sign-in');
const fragment=new URLSearchParams(location.hash.slice(1));
const invite=fragment.get('invite'),verify=fragment.get('verify');
let verificationToken=verify&&/^[A-Za-z0-9_-]{43}$/.test(verify)?verify:null,registrationEnabled=false;
if(fragment.has('invite')||fragment.has('verify'))history.replaceState(null,'',location.pathname+location.search);
if(invite&&!verificationToken){
  invitePanel.open=true;
  invitePanel.querySelector('[name=token]').value=invite.slice(0,43);
}
const update=(username,admin=false)=>{
  const verifying=!!verificationToken;
  if(verifying){username=null;admin=false;}
  passwordForm.reset();
  passwordPanel.open=false;
  passwordForm.elements.accountUsername.value=username||'';
  signedIn.hidden=!username;guest.hidden=!!username;
  signup.hidden=verifying||!registrationEnabled;
  verification.hidden=!verifying;
  signInPanel.hidden=invitePanel.hidden=verifying;
  showAccountAdmin(!!username && admin === true);
  void showStudyStorage(username);
  showProjects(username);
  document.querySelector('#signed-in-title').textContent=username?'Signed in as '+username:'';
};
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
      if(action==='verify-registration'){
        if(body.password!==body.confirmPassword)throw new Error('Passwords do not match.');
        delete body.confirmPassword;
        body.token=verificationToken;
      }
      const res=await fetch('/api/account/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error||'Could not complete the request.');
      form.reset();
      if(action==='register')message(data.message);
      else {
        if(action==='verify-registration')verificationToken=null;
        update(data.username,data.admin);
        message(action==='password'?'Password changed. Other devices were signed out.':action==='verify-registration'?'Email verified. Your account is ready.':'Signed in.');
      }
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
  else {
    registrationEnabled=data.registrationEnabled===true;
    update(data.username,data.admin);
    message(fragment.has('verify')&&!verificationToken?'This verification link is invalid. Request a new link below.':'',fragment.has('verify')&&!verificationToken);
  }
}catch{message('Account service unavailable.',true);}
