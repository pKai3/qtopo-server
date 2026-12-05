'use strict';
const express=require('express');
const {createAccounts,userName,userEmail,validPassword,SESSION_MS}=require('./accounts');

function accountOrigin(value) {
  const u=new URL(value);
  const local=['127.0.0.1','localhost','[::1]'].includes(u.hostname);
  if(u.origin!==value||(u.protocol!=='https:'&&!(local&&u.protocol==='http:')))
    throw new Error('Accounts require PUBLIC_URL to be an HTTPS origin or a loopback HTTP origin.');
  return u;
}
function createAccountHttp(config,{mailer=null,logger,studies=()=>null}={}){
  const base=accountOrigin(config.publicUrl),secure=base.protocol==='https:';
  const cookie=secure?'__Host-qtopo_session':'qtopo_local_session';
  const settings={httpOnly:true,sameSite:'lax',secure,path:'/'};
  const accounts=createAccounts(config.dataDir),router=express.Router();
  const attempts=new Map();
  let pendingHashes=0,sending=false,closed=false;
  const value=req=>{
    const header=req.get('Cookie')||'';
    if(header.length>8192)return '';
    return header.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1)||'';
  };
  const identity=username=>accounts.isOwner(username)?{username,admin:true}:{username};
  const studyIdentity=req=>identity(accounts.session(value(req)));
  const respond=(res,session)=>{res.cookie(cookie,session.token,{...settings,maxAge:SESSION_MS});res.json(identity(session.username));};
  function requireOwner(req,res,next){
    const username=accounts.session(value(req));
    if(!username)return res.status(401).json({error:'Sign in to manage accounts.'});
    if(!accounts.isOwner(username))return res.status(403).json({error:'Only the owner can manage accounts.'});
    req.accountOwner=username;
    next();
  }
  function limit(req,res,next){
    const time=Date.now(),ip=req.ip;
    for(const [key,item] of attempts)if(item.until<=time)attempts.delete(key);
    let item=attempts.get(ip);
    if(!item&&attempts.size<2048){item={n:0,until:time+10*60000};attempts.set(ip,item);}
    if(!item||++item.n>12)return res.status(429).set('Retry-After','600').json({error:'Too many attempts. Try again later.'});
    next();
  }
  function work(fn){
    return async(req,res)=>{
      if(pendingHashes>=2)return res.status(429).set('Retry-After','5').json({error:'Sign-in is busy. Try again shortly.'});
      pendingHashes++;
      try{await fn(req,res);}finally{pendingHashes--;}
    };
  }
  async function notify(){
    if(!mailer||closed||sending)return;
    sending=true;
    try{
      const req=accounts.claimMail();
      if(!req)return;
      try{await mailer.sendRequest(req);if(!closed)accounts.finishMail(req.id);}
      catch{logger?.warn('ACCOUNTS','Signup email not delivered; saved for retry.');}
    }finally{sending=false;}
  }
  const timer=mailer?setInterval(()=>void notify().catch(()=>{}),30000):null;
  timer?.unref();
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  router.get('/session',(req,res)=>res.json({enabled:true,...identity(accounts.session(value(req)))}));
  const library=express.Router();
  library.use((req,res,next)=>{
    const username=accounts.session(value(req));
    if(!username)return res.status(401).json({error:'Sign in to see your saved places.'});
    const expected=req.get('X-QTopo-Account');
    if(expected&&expected!==username)return res.status(409).json({error:'The signed-in account changed. Reload before saving.'});
    req.libraryUsername=username;
    next();
  });
  library.get('/',(req,res)=>res.json({items:accounts.library.list(req.libraryUsername)}));
  library.get('/:id',(req,res)=>{
    const item=accounts.library.get(req.libraryUsername,req.params.id);
    if(!item)return res.status(404).json({error:'Saved item not found.'});
    res.json({item});
  });
  library.use((req,res,next)=>{
    if(req.method!=='POST')return res.status(405).json({error:'Method not allowed.'});
    if(req.get('Origin')!==base.origin)return res.status(403).json({error:'Use the QTopo map.'});
    if(!req.is('application/json'))return res.status(415).json({error:'Expected JSON.'});
    next();
  });
  library.post('/save',express.json({limit:'3mb',inflate:false}),(req,res)=>{
    const result=accounts.library.save(req.libraryUsername,req.body);
    if(result.error)return res.status(result.status).json({error:result.error});
    res.json(result);
  });
  library.post('/remove',express.json({limit:'2kb',inflate:false}),(req,res)=>{
    if(!accounts.library.remove(req.libraryUsername,req.body?.id))return res.status(404).json({error:'Saved item not found.'});
    res.json({ok:true});
  });
  router.use('/library',library);
  router.get('/studies',(req,res)=>{
    const {username}=studyIdentity(req);
    if(!username)return res.status(401).json({error:'Sign in to see your saved studies.'});
    res.json({items:accounts.studies.list(username)});
  });
  router.get('/studies/:id',(req,res)=>{
    const user=studyIdentity(req);
    if(!user.username)return res.status(401).json({error:'Sign in to open your saved study.'});
    const item=accounts.studies.get(user.username,req.params.id);
    if(!item||!studies()?.accountStudy(item.caseId,user))return res.status(404).json({error:'Saved study not found.'});
    res.json({item});
  });
  function requireStudyWrite(req,res,next){
    if(req.get('Origin')!==base.origin)return res.status(403).json({error:'Use the QTopo map.'});
    if(!req.is('application/json'))return res.status(415).json({error:'Expected JSON.'});
    const user=studyIdentity(req);
    if(!user.username)return res.status(401).json({error:'Sign in to save the study.'});
    const expected=req.get('X-QTopo-Account');
    if(expected&&expected!==user.username)return res.status(409).json({error:'The signed-in account changed. Reload before saving.'});
    req.studyUser=user;next();
  }
  router.get('/routing-profiles',(req,res)=>{
    const {username}=studyIdentity(req);
    if(!username)return res.status(401).json({error:'Sign in to see your routing profiles.'});
    res.json(accounts.studies.profiles(username));
  });
  router.post('/routing-profiles',requireStudyWrite,express.json({limit:'512kb',inflate:false}),(req,res)=>{
    const result=accounts.studies.saveProfiles(req.studyUser.username,req.body);
    return result.error?res.status(result.status).json({error:result.error}):res.json(result);
  });
  router.post('/studies/save',requireStudyWrite,express.json({limit:'9mb',inflate:false}),(req,res)=>{
    const viewer=studies(),user=req.studyUser;
    if(!viewer)return res.status(503).json({error:'Study storage is unavailable.'});
    try{
      const result=accounts.studies.save(user.username,req.body,(id,copy)=>viewer.accountStudy(id,user,{copy}));
      if(result.error)return res.status(result.status).json({error:result.error});
      return res.json(result);
    }catch(error){return res.status(error.statusCode||500).json({error:error.statusCode?error.message:'The study could not be saved.'});}
  });
  router.get('/demos',(_req,res)=>res.json({items:accounts.library.listDemos()}));
  router.get('/demos/:id',(req,res)=>{
    const item=accounts.library.getDemo(req.params.id);
    if(!item)return res.status(404).json({error:'Demo route not found.'});
    res.json({item});
  });
  router.get('/admin',requireOwner,(_req,res)=>res.json(accounts.overview()));
  router.get('/admin/library-log',requireOwner,(_req,res)=>res.json({items:accounts.library.adminHistory()}));
  router.get('/admin/library/:username',requireOwner,(req,res)=>{
    const username=userName(req.params.username);
    if(!username)return res.status(400).json({error:'Invalid account.'});
    res.json({items:accounts.library.list(username)});
  });
  router.get('/admin/library/:username/:id',requireOwner,(req,res)=>{
    const username=userName(req.params.username);
    const item=username&&accounts.library.get(username,req.params.id);
    if(!item)return res.status(404).json({error:'Saved item not found.'});
    res.json({item});
  });
  router.use((req,res,next)=>{
    if(req.method!=='POST')return res.status(405).json({error:'Method not allowed.'});
    if(req.get('Origin')!==base.origin)return res.status(403).json({error:'Use the QTopo account page.'});
    if(!req.is('application/json'))return res.status(415).json({error:'Expected JSON.'});
    next();
  });
  router.post('/admin/library-track',requireOwner,express.json({limit:'3mb',inflate:false}),(req,res)=>{
    const username=userName(req.body?.username);
    if(!username||typeof req.body?.gpx!=='string')return res.status(400).json({error:'Choose a saved route and a GPX file.'});
    const original=accounts.library.get(username,req.body?.id);
    if(!original||original.kind!=='route')return res.status(404).json({error:'Saved route not found.'});
    const result=accounts.library.save(username,{id:original.id,kind:original.kind,name:original.name,notes:original.notes,
      expectedUpdated:req.body.expectedUpdated,confirmOriginal:req.body.confirmOriginal,confirmGeometry:req.body.confirmGeometry,gpx:req.body.gpx},
    {actor:req.accountOwner,geometry:true});
    if(result.error)return res.status(result.status).json({error:result.error});
    res.json(result);
  });
  router.use(express.json({limit:'2kb',inflate:false}));
  router.post('/admin/:action',requireOwner,(req,res)=>{
    const {action}=req.params;
    const {id,username}=req.body||{};
    if(action==='dismiss'){
      if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid request ID.'});
      accounts.dismiss(id);
    }else if(action==='library-edit'||action==='library-copy'||action==='demo-copy'){
      const member=userName(username);
      if(!member)return res.status(400).json({error:'Invalid account.'});
      if(typeof id!=='string')return res.status(400).json({error:'Choose an existing saved item.'});
      const result=action==='library-edit'?accounts.library.save(member,req.body,{actor:req.accountOwner})
        :action==='library-copy'?accounts.library.duplicateForOwner(req.accountOwner,member,req.body)
          :accounts.library.copyToDemo(req.accountOwner,member,req.body);
      if(result.error)return res.status(result.status).json({error:result.error});
      return res.json(result);
    }else if(action==='demo-remove'){
      if(req.body?.confirmRemove!==true)return res.status(400).json({error:'Confirm unpublishing the demo.'});
      if(!accounts.library.removeDemo(req.accountOwner,id))return res.status(404).json({error:'Demo route not found.'});
    }else if(action==='invite'||action==='revoke'||action==='cancel'){
      const member=userName(username);
      if(!member||accounts.isOwner(member))return res.status(400).json({error:'Choose a valid member username, not the owner.'});
      if(action==='invite')return res.json({inviteUrl:base.origin+'/account/#invite='+accounts.invite(member)});
      if(action==='revoke')accounts.revoke(member);
      if(action==='cancel')accounts.cancelInvite(member);
    }else return res.status(404).json({error:'Unknown account action.'});
    res.json({ok:true});
  });
  router.post('/request',limit,(req,res)=>{
    const {username,email}=req.body||{};
    if(!userName(username)||!userEmail(email))return res.status(400).json({error:'Enter a valid username and email address.'});
    if(!accounts.request(username,email))return res.status(503).json({error:'Signup requests are temporarily full.'});
    res.status(202).json({message:'Request received. An invitation is needed to create an account.'});
    void notify().catch(()=>{});
  });
  router.post('/invite',limit,work(async(req,res)=>{
    const {token,password}=req.body||{};
    if(!validPassword(password))return res.status(400).json({error:'Choose a password of 12–128 characters.'});
    const session=await accounts.accept(token,password);
    if(!session)return res.status(400).json({error:'This invite is invalid or expired.'});
    respond(res,session);
  }));
  router.post('/login',limit,work(async(req,res)=>{
    const {username,password}=req.body||{};
    const session=await accounts.login(username,password);
    if(!session)return res.status(401).json({error:'Username or password is incorrect.'});
    respond(res,session);
  }));
  router.post('/password',limit,work(async(req,res)=>{
    const sessionToken=value(req);
    if(!accounts.session(sessionToken))return res.status(401).json({error:'Sign in again to change your password.'});
    const {currentPassword,newPassword}=req.body||{};
    if(!validPassword(newPassword))return res.status(400).json({error:'Choose a new password of 12–128 characters.'});
    if(currentPassword===newPassword)return res.status(400).json({error:'Choose a different new password.'});
    const session=await accounts.changePassword(sessionToken,currentPassword,newPassword);
    if(!session)return res.status(403).json({error:'Current password is incorrect, or your session expired.'});
    respond(res,session);
  }));
  router.post('/logout',(req,res)=>{accounts.logout(value(req));res.clearCookie(cookie,settings).json({username:null});});
  router.use((err,_req,res,_next)=>{
    const status=err.status>=400&&err.status<500?err.status:500;
    res.status(status).json({error:status===500?'Account request could not complete.':'Invalid account request.'});
  });
  return {router,studyIdentity,removeStudy:caseId=>accounts.studies.removeCase(caseId),close(){closed=true;clearInterval(timer);accounts.close();}};
}
module.exports={createAccountHttp,accountOrigin};
