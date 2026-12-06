import { confirmAction } from './action-dialog.mjs';
import { showAccountAdmin } from './account-admin.mjs';
import { attachAccountRoutingProfiles } from './account-routing-profiles.mjs';
import { showStudyStorage } from './account-study-storage.mjs';
import * as projectModule from './account-projects.mjs';
import { accountMessage,PROJECT_CHANGED,announceRoutingProfilesChanged } from './account-nav.mjs';
import { createGuestProjectsClient } from './guest-projects.mjs';
const embedded=window.parent!==window;
if(!embedded){
  // The internal frame URL is not a second Account UI.
  location.replace('/?account=1'+location.hash);
  await new Promise(()=>{});
}
let guestClient=null;
const notifyParent=(type,details)=>{if(embedded)window.parent.postMessage(accountMessage(type,details),location.origin);};
const profileLibrary=attachAccountRoutingProfiles({onChanged:()=>{notifyParent('routing-profiles');announceRoutingProfilesChanged();}});
if(embedded){
  window.addEventListener(PROJECT_CHANGED,()=>notifyParent('projects'));
  document.body.classList.add('account-embedded');
  const item=(action,id)=>notifyParent('item',{action,id});
  const params=new URLSearchParams(location.search);
  if(params.get('map')==='1'){
    guestClient=createGuestProjectsClient({
      send:request=>notifyParent('guest-request',{request}),
      listen:receive=>window.addEventListener('message',event=>{
        if(event.source===window.parent&&event.origin===location.origin&&event.data?.bridge==='qtopo-account'&&event.data.type==='guest-result')receive(event.data.response);
      }),
    });
    projectModule.setProjectMapActions({
      showWaypoint:id=>item('waypoint',id),
      showRoute:(id,mode)=>item(mode==='study'?'study':'route',id),
      showGuestStudy:id=>item('guest-study',id),
      onChanged:()=>notifyParent('changed'),
      onStudyRenamed:(item,expectedUpdated)=>notifyParent('study-renamed',{item,expectedUpdated}),
      pickWaypoint:()=>notifyParent('map-tool',{action:'add-waypoint'}),
      showPins:params.get('showPins')!=='0',
      setShowPins:checked=>notifyParent('map-tool',{action:'show-waypoints',checked}),
      ...(params.get('saveStudy')==='1'?{saveStudy:()=>notifyParent('map-tool',{action:'save-study'})}:{}),
    });
    for(const name of ['pointerdown','pointermove','keydown','input','wheel'])document.addEventListener(name,event=>{
      if(event.isTrusted&&!document.hidden&&(event.type!=='pointermove'||event.buttons))notifyParent('guest-activity');
    },{capture:true,passive:true});
  }
  // Fragments and downloads stay here; linked maps and routing studies open on the main screen.
  document.addEventListener('click',event=>{
    const link=event.target.closest?.('a[href]');
    if(!link||link.hasAttribute('download')||link.getAttribute('href').startsWith('#'))return;
    const url=new URL(link.href);
    if(url.origin===location.origin&&/^\/(?:routing\/?|account\/?)?$/.test(url.pathname))link.target='_top';
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!event.defaultPrevented&&!event.repeat){
      event.preventDefault();notifyParent('close');
    }
  });
}
const guest=document.querySelector('#guest'),signedIn=document.querySelector('#signed-in'),notice=document.querySelector('#account-notice');
const message=(text,error=false)=>{notice.textContent=text;notice.dataset.error=String(error);};
const passwordPanel=document.querySelector('#change-password');
const passwordForm=passwordPanel.querySelector('form');
const signup=document.querySelector('#signup'),verification=document.querySelector('#verify-registration');
const invitePanel=document.querySelector('#invite'),signInPanel=document.querySelector('#sign-in');
const forgotPanel=document.querySelector('#forgot-password'),resetPanel=document.querySelector('#reset-password');
const fragment=new URLSearchParams(location.hash.slice(1));
const invite=fragment.get('invite'),verify=fragment.get('verify'),reset=fragment.get('reset'),recovery=fragment.get('recovery');
const ownerRecovery=document.querySelector('#owner-recovery-email'),ownerEmailStatus=document.querySelector('#owner-recovery-status');
const ownerRequest=ownerRecovery.querySelector('[data-action="owner-recovery-email"]');
let recoveryReadEpoch=0;
async function refreshOwnerRecovery(admin){
  const turn=++recoveryReadEpoch;
  ownerRecovery.hidden=!admin;
  ownerRequest.hidden=true;
  if(!admin){ownerEmailStatus.textContent='';return;}
  const token=recoveryToken;
  let verificationError='';
  if(token){
    recoveryToken=null;
    ownerRecovery.open=true;
    ownerEmailStatus.textContent='Verifying your recovery email…';
    try{
      // A link only sends the authenticated same-origin POST after the
      // account page has confirmed the administrator session.
      const response=await fetch('/api/account/owner-recovery-verify',{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
      const data=await response.json();
      if(turn!==recoveryReadEpoch)return;
      if(!response.ok)throw new Error(data.error||'Could not verify this recovery email.');
      message('Recovery email verified. You can now reset the administrator password by email.');
    }catch(error){verificationError=error.message||'Could not verify this recovery email.';}
  }
  if(turn!==recoveryReadEpoch)return;
  try{
    const response=await fetch('/api/account/owner-recovery-email',{cache:'no-store'});
    if(!response.ok)throw new Error('Could not load recovery email settings.');
    const data=await response.json();
    if(turn!==recoveryReadEpoch)return;
    ownerEmailStatus.textContent=verificationError||(data.email?'Verified: '+data.email:
      data.enabled?'No verified recovery email yet.':'Email recovery is unavailable until mail is configured.');
    ownerRequest.hidden=!data.enabled;
  }catch(error){if(turn===recoveryReadEpoch)ownerEmailStatus.textContent=verificationError||error.message;}
}
const linkToken=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value)?value:null;
let invitationToken=linkToken(invite),verificationToken=linkToken(verify),resetToken=linkToken(reset),recoveryToken=linkToken(recovery),registrationEnabled=false,passwordResetEnabled=false;
if(fragment.has('invite')||fragment.has('verify')||fragment.has('reset')||fragment.has('recovery'))history.replaceState(null,'',location.pathname+location.search);
if(invite&&!verificationToken&&!resetToken){
  invitePanel.open=true;
  invitePanel.querySelector('[name=token]').value=invite.slice(0,43);
}
const update=(username,admin=false)=>{
  const resetting=!!resetToken,verifying=!resetting&&!!verificationToken,inviting=!resetting&&!verifying&&!!invitationToken;
  const recovering=resetting||verifying||inviting;
  if(recovering){username=null;admin=false;}
  passwordForm.reset();
  passwordPanel.open=false;
  passwordForm.elements.accountUsername.value=username||'';
  signedIn.hidden=!username;guest.hidden=!!username;
  signup.hidden=recovering||!registrationEnabled;
  verification.hidden=!verifying;
  resetPanel.hidden=!resetting;
  forgotPanel.hidden=!passwordResetEnabled;
  signInPanel.hidden=recovering;
  invitePanel.hidden=resetting||verifying;
  showAccountAdmin(!!username && admin === true);
  const recoveryCompletion=refreshOwnerRecovery(!!username&&admin===true);
  void showStudyStorage(username);
  profileLibrary.setUser(username||null);
  projectModule.showProjects(username,{guestClient:recovering?null:guestClient});
  document.querySelector('#signed-in-title').textContent=username?'Signed in as '+username:'';
  return recoveryCompletion;
};
function mailRequestForm(panel){
  const form=panel.querySelector('form'),email=form.elements.email,button=form.querySelector('button'),status=form.querySelector('.signup-status');
  const requests=new Map();
  let sending=false,timer;
  const address=()=>email.value.trim().toLowerCase();
  function update(){
    clearTimeout(timer);
    const now=Date.now();
    for(const [key,request] of requests)if(request.until<=now)requests.delete(key);
    const request=requests.get(address());
    button.disabled=sending||!!request;status.hidden=!request;
    if(!request){status.textContent='';return;}
    const remaining=request.until-now,minutes=Math.ceil(remaining/60000);
    const text=request.message+' You can try again in '+(minutes===1?'one minute or less':minutes+' minutes')+'.';
    if(status.textContent!==text)status.textContent=text;
    timer=setTimeout(update,(remaining-1)%60000+1);
  }
  email.addEventListener('input',update);
  return {sending(value){sending=value;update();},sent(value,data){
    const cooldown=Number(data.resendAfterSeconds)||300;
    requests.set(value.toLowerCase(),{message:data.message,until:Date.now()+cooldown*1000});
    message(address()===value.toLowerCase()?'':data.message);
    update();
  }};
}
const mailForms={'register':mailRequestForm(signup),'forgot-password':mailRequestForm(forgotPanel),'owner-recovery-email':mailRequestForm(ownerRecovery)};
for(const form of document.querySelectorAll('[data-action]')){
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const button=form.querySelector('button'),action=form.dataset.action,body=Object.fromEntries(new FormData(form));
    if(button.disabled)return;
    const mail=mailForms[action];
    if(mail){
      const kind=action==='register'?'verification':action==='owner-recovery-email'?'recovery email verification':'password reset';
      if(!await confirmAction({title:'Send '+kind+' link?',message:'QTopo will email a link to '+body.email.trim()+'.',action:'Send email'})||button.disabled||!form.isConnected)return;
      mail.sending(true);
      body.confirm=true;
    }
    button.disabled=true;
    if(body.username)body.username=body.username.trim();
    if(body.email)body.email=body.email.trim();
    if(body.token)body.token=body.token.trim();
    try{
      if(action==='password'){
        if(body.newPassword!==body.confirmPassword)throw new Error('New passwords do not match.');
        delete body.confirmPassword;
        delete body.accountUsername;
      }
      if(action==='verify-registration'||action==='reset-password'){
        if(body.password!==body.confirmPassword)throw new Error('Passwords do not match.');
        delete body.confirmPassword;
        body.token=action==='reset-password'?resetToken:verificationToken;
      }
      const res=await fetch('/api/account/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error||'Could not complete the request.');
      if(mail){
        mail.sent(body.email,data);
      }
      else {
        form.reset();
        if(action==='verify-registration')verificationToken=null;
        if(action==='invite')invitationToken=null;
        if(action==='reset-password'){resetToken=null;verificationToken=null;}
        const completesRecovery=data.admin===true&&!!recoveryToken;
        const recoveryCompletion=update(data.username,data.admin);
        if(completesRecovery)await recoveryCompletion;
        if(action!=='password')notifyParent('session');
        if(!completesRecovery)message(action==='password'?'Password changed. Other devices were signed out.':action==='verify-registration'?'Email verified. Your account is ready.':
          action==='reset-password'?'Password reset. You can sign in to that account with the new password.':'Signed in.');
      }
    }catch(err){message(err.message||'Could not connect to QTopo.',true);}
    finally{
      if(action==='owner-recovery-email')ownerRequest.elements.currentPassword.value='';
      if(mail)mail.sending(false);else button.disabled=false;
    }
  });
}
document.querySelector('#sign-out').addEventListener('click',async event=>{
  const button=event.currentTarget;button.disabled=true;
  try{
    const res=await fetch('/api/account/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    if(!res.ok)throw new Error('Sign-out failed. Try again.');
    update(null);message('Signed out.');notifyParent('session');
  }catch(err){message(err.message,true);}finally{button.disabled=false;}
});
try{
  const res=await fetch('/api/account/session',{cache:'no-store'}),data=await res.json();
  if(!res.ok||!data.enabled)message('Accounts are not enabled on this QTopo server.',true);
  else {
    registrationEnabled=data.registrationEnabled===true;
    passwordResetEnabled=data.passwordResetEnabled===true;
    const invalid=fragment.has('recovery')&&!recoveryToken?'recovery':fragment.has('reset')&&!resetToken?'reset':fragment.has('verify')&&!verificationToken?'verification':'';
    message(invalid?'This '+invalid+' link is invalid. Request a new link from Account.':
      recoveryToken&&data.admin!==true?'Sign in as the administrator to verify this recovery email.':'',!!invalid);
    update(data.username,data.admin);
  }
}catch{message('Account service unavailable.',true);}
