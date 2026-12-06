import { showAccountAdmin } from './account-admin.mjs';
import { attachAccountRoutingProfiles } from './account-routing-profiles.mjs';
import { showStudyStorage } from './account-study-storage.mjs';
import * as projectModule from './account-projects.mjs';
import { accountMessage,notifyProjectNavigation,PROJECT_CHANGED,announceRoutingProfilesChanged } from './account-nav.mjs';
import { createGuestProjectsClient } from './guest-projects.mjs';
const embedded=location.pathname.replace(/\/$/,'')==='/account/embed'&&window.parent!==window;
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
  profileLibrary.setUser(username||null);
  projectModule.showProjects(username,{guestClient:verifying?null:guestClient});
  document.querySelector('#signed-in-title').textContent=username?'Signed in as '+username:'';
  if(!embedded)notifyProjectNavigation();
};
const signupForm=signup.querySelector('form');
const signupEmail=signupForm.elements.email;
const signupButton=signupForm.querySelector('button');
const signupStatus=signupForm.querySelector('.signup-status');
const signupRequests=new Map();
let signupSending=false,signupTimer;
const signupAddress=()=>signupEmail.value.trim().toLowerCase();
function updateSignupCooldown(){
  clearTimeout(signupTimer);
  const now=Date.now();
  for(const [address,request] of signupRequests)if(request.until<=now)signupRequests.delete(address);
  const request=signupRequests.get(signupAddress());
  signupButton.disabled=signupSending||!!request;
  signupStatus.hidden=!request;
  if(!request){signupStatus.textContent='';return;}
  const remaining=request.until-now;
  const minutes=Math.ceil(remaining/60000);
  const text=request.message+' You can try again in '+(minutes===1?'one minute or less':minutes+' minutes')+'.';
  if(signupStatus.textContent!==text)signupStatus.textContent=text;
  signupTimer=setTimeout(updateSignupCooldown,(remaining-1)%60000+1);
}
signupEmail.addEventListener('input',updateSignupCooldown);
for(const form of document.querySelectorAll('[data-action]')){
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const button=form.querySelector('button'),action=form.dataset.action,body=Object.fromEntries(new FormData(form));
    if(button.disabled)return;
    if(action==='register'){
      if(!window.confirm('Send a QTopo verification link to '+body.email.trim()+'?'))return;
      signupSending=true;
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
      if(action==='verify-registration'){
        if(body.password!==body.confirmPassword)throw new Error('Passwords do not match.');
        delete body.confirmPassword;
        body.token=verificationToken;
      }
      const res=await fetch('/api/account/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error||'Could not complete the request.');
      if(action==='register'){
        const cooldown=Number(data.resendAfterSeconds)||300;
        signupRequests.set(body.email.toLowerCase(),{message:data.message,until:Date.now()+cooldown*1000});
        message(signupAddress()===body.email.toLowerCase()?'':data.message);
      }else {
        form.reset();
        if(action==='verify-registration')verificationToken=null;
        update(data.username,data.admin);
        if(action!=='password')notifyParent('session');
        message(action==='password'?'Password changed. Other devices were signed out.':action==='verify-registration'?'Email verified. Your account is ready.':'Signed in.');
      }
    }catch(err){message(err.message||'Could not connect to QTopo.',true);}
    finally{if(action==='register'){signupSending=false;updateSignupCooldown();}else button.disabled=false;}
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
    update(data.username,data.admin);
    message(fragment.has('verify')&&!verificationToken?'This verification link is invalid. Request a new link below.':'',fragment.has('verify')&&!verificationToken);
  }
}catch{message('Account service unavailable.',true);}
