'use strict';
const express=require('express');
const {createAccounts,userName,userEmail,validPassword,SESSION_MS,REGISTRATION_RESEND_MS,PASSWORD_RESET_RESEND_MS}=require('./accounts');
const {isAddress}=require('./account-mail');
const {createAccountProjectsRouter}=require('./account-projects-http');
const {MAX_IMPORT_FILE_BYTES}=require('./account-study-storage');

function accountOrigin(value) {
  const u=new URL(value);
  const local=['127.0.0.1','localhost','[::1]'].includes(u.hostname);
  if(u.origin!==value||(u.protocol!=='https:'&&!(local&&u.protocol==='http:')))
    throw new Error('Accounts require PUBLIC_URL to be an HTTPS origin or a loopback HTTP origin.');
  return u;
}
function createAccountHttp(config,{mailer=null,logger,studies=()=>null,cachePins=()=>null,browsingCache=()=>null}={}){
  const base=accountOrigin(config.publicUrl),secure=base.protocol==='https:';
  const cookie=secure?'__Host-qtopo_session':'qtopo_local_session';
  const settings={httpOnly:true,sameSite:'lax',secure,path:'/'};
  const rawStudyUsage=username=>studies()?.rawStudyUsage?.(username)??{usedBytes:0,studies:[]};
  const pinsUsage=username=>cachePins()?.usage(username)??{usedBytes:0,studies:[]};
  const accounts=createAccounts(config.dataDir,{minStorageFreeBytes:config.routeStudiesMinFreeBytes,
    externalStorageUsage:username=>({cacheBytes:pinsUsage(username).usedBytes,rawStudyBytes:rawStudyUsage(username).usedBytes})}),router=express.Router();
  // JSON escapes XML quotes/newlines, so cap decoded GPX separately at 25 MB.
  // Bound the number of simultaneously buffering import bodies as well.
  const importBody=express.json({limit:2*MAX_IMPORT_FILE_BYTES+16_384,inflate:false});
  let importReaders=0;
  function readImport(req,res,next){
    if(importReaders>=2)return res.status(429).set('Retry-After','3').json({error:'Import is busy. Try again shortly.'});
    importReaders++;
    importBody(req,res,error=>{
      importReaders--;
      if(error?.type==='entity.too.large')return res.status(413).json({error:'GPX files must be 25 MB or smaller.'});
      next(error);
    });
  }
  const attempts=new Map();
  const registrationEnabled=typeof mailer?.sendVerification==='function';
  const emailInvitesEnabled=typeof mailer?.sendInvitation==='function';
  const passwordResetEnabled=typeof mailer?.sendPasswordReset==='function';
  let pendingHashes=0,pendingVerification=0,pendingPasswordReset=0,sending=false,closed=false;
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
    if(!mailer?.sendRequest||closed||sending)return;
    sending=true;
    try{
      const req=accounts.claimMail();
      if(!req)return;
      try{await mailer.sendRequest(req);if(!closed)accounts.finishMail(req.id);}
      catch{logger?.warn('ACCOUNTS','Signup email not delivered; saved for retry.');}
    }finally{sending=false;}
  }
  const timer=mailer?.sendRequest?setInterval(()=>void notify().catch(()=>{}),30000):null;
  timer?.unref();
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  router.get('/owner-recovery-email',requireOwner,(req,res)=>res.json({email:accounts.ownerEmail(req.accountOwner),
    enabled:passwordResetEnabled&&typeof mailer?.sendOwnerVerification==='function'}));
  router.get('/session',(req,res)=>res.json({enabled:true,...(registrationEnabled?{registrationEnabled}:{}),...(passwordResetEnabled?{passwordResetEnabled}:{}),...identity(accounts.session(value(req)))}));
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
  library.post('/save',readImport,(req,res)=>{
    const result=accounts.library.save(req.libraryUsername,req.body);
    if(result.error)return res.status(result.status).json({error:result.error});
    res.json(result);
  });
  library.post('/remove',express.json({limit:'2kb',inflate:false}),(req,res)=>{
    const {id,expectedUpdated,confirm}=req.body??{};
    if(expectedUpdated!==undefined){
      if(confirm!==true)return res.status(400).json({error:'Confirm which saved item to delete.'});
      const result=accounts.library.removeIfCurrent(req.libraryUsername,id,expectedUpdated);
      return result.error?res.status(result.status).json({error:result.error}):res.json(result);
    }
    if(!accounts.library.remove(req.libraryUsername,id))return res.status(404).json({error:'Saved item not found.'});
    res.json({ok:true});
  });
  router.use('/library',library);
  router.get('/studies',(req,res)=>{
    const {username}=studyIdentity(req);
    if(!username)return res.status(401).json({error:'Sign in to see your saved studies.'});
    res.json({items:accounts.studies.list(username,{includeSource:true})});
  });
  router.get('/studies/:id',(req,res)=>{
    const user=studyIdentity(req);
    if(!user.username)return res.status(401).json({error:'Sign in to open your saved study.'});
    const item=accounts.studies.get(user.username,req.params.id);
    if(!item||!studies()?.accountStudy(item.caseId,user))return res.status(404).json({error:'Saved study not found.'});
    res.json({item});
  });
  function studyRoute(req,res,username){
    const item=accounts.studies.get(username,req.params.id);
    const gpx=item&&accounts.studies.getGpx(username,item.id);
    if(!gpx)return res.status(404).json({error:'No completed route GPX has been saved for this study yet.'});
    res.json({item:{id:item.id,name:item.name,gpx}});
  }
  router.get('/study-route/:id',(req,res)=>{
    const {username}=studyIdentity(req);
    if(!username)return res.status(401).json({error:'Sign in to open your saved route.'});
    studyRoute(req,res,username);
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
  function studyStorageSummary(username){
    const pins=pinsUsage(username),raw=rawStudyUsage(username);
    const {libraryBytes,studyDataBytes}=accounts.studyStorage.savedUsage(username);
    const storage={cacheBytes:pins.usedBytes,rawStudyBytes:raw.usedBytes,libraryBytes,studyDataBytes};
    const usedBytes=Object.values(storage).reduce((sum,size)=>sum+size,0);
    const shelf=new Map(accounts.studies.list(username).map(item=>[item.caseId,item]));
    for(const prepared of studies()?.ownedStudies(username)??[]){
      const existing=shelf.get(prepared.id);
      shelf.set(prepared.id,{...(existing??{caseId:prepared.id,name:prepared.title,updated:Date.parse(prepared.updatedAt)}),state:prepared.state,routingReady:!!prepared.routingReady,message:prepared.message});
    }
    const bytes=new Map();
    for(const {id,bytes:size} of [...pins.studies,...raw.studies,...accounts.studyStorage.savedStudyRows(username)])
      bytes.set(id,(bytes.get(id)??0)+size);
    const items=[...shelf.values()].map(item=>({...item,bytes:bytes.get(item.caseId)??0})).sort((a,b)=>b.updated-a.updated);
    return {items,usedBytes,limitBytes:accounts.studyStorage.limit(username),...storage};
  }
  router.get('/study-storage',(req,res)=>{
    const user=studyIdentity(req);
    if(!user.username)return res.status(401).json({error:'Sign in to see your saved-study storage.'});
    if(req.get('X-QTopo-Account')&&req.get('X-QTopo-Account')!==user.username)return res.status(409).json({error:'The signed-in account changed. Reload to see its studies.'});
    res.json(studyStorageSummary(user.username));
  });
  router.get('/study-storage/:id/route.gpx',(req,res)=>{
    const {username}=studyIdentity(req);
    if(!username)return res.status(401).json({error:'Sign in to download your saved route.'});
    const gpx=accounts.studies.getGpx(username,req.params.id);
    if(!gpx)return res.status(404).json({error:'No completed route has been saved.'});
    res.set('X-Content-Type-Options','nosniff').attachment('qtopo-route.gpx').type('application/gpx+xml').send(gpx);
  });
  async function updateStudyStorage(req,res,username,action){
    const {caseId,confirm}=req.body??{},viewer=studies();
    if(typeof caseId!=='string'||!/^study-[a-f0-9-]{36}$/.test(caseId))return res.status(400).json({error:'Choose a saved study.'});
    if(action!=='rebuild'&&confirm!==true)return res.status(400).json({error:action==='delete'?'Confirm which study to permanently delete.':'Confirm releasing the saved terrain cache.'});
    if(!viewer||viewer.ownerOfStudy(caseId)!==username)return res.status(404).json({error:'Saved study not found.'});
    if(action==='release'&&!accounts.studies.list(username).some(item=>item.caseId===caseId))return res.status(409).json({error:'Save this study in Routing before releasing its terrain.'});
    let timer;
    try{
      if(action==='delete'){
        const removal=await Promise.race([viewer.deleteOwnedStudy(caseId,username),new Promise(resolve=>{timer=setTimeout(()=>resolve({deleted:true,pending:true}),1000);})]);
        if(req.accountOwner&&removal.deleted)accounts.library.recordStudyAdminAction(req.accountOwner,username,caseId,'routing study deleted');
        return res.status(removal.pending?202:200).json(removal);
      }
      const operation=action==='release'?'releaseOwnedStudy':'rebuildOwnedStudy';
      const study=viewer[operation](caseId,username);
      if(req.accountOwner)accounts.library.recordStudyAdminAction(req.accountOwner,username,caseId,action==='release'?'study cache released':'study terrain queued');
      return res.status(action==='release'?200:202).json({study});
    }catch(error){
      return res.status(error.statusCode||500).json({error:error.statusCode?error.message:action==='delete'?'The study could not finish deleting.':'Could not update this study’s cache.'});
    }finally{clearTimeout(timer);}
  }
  router.post(/^\/study-storage\/(release|rebuild|delete)$/,requireStudyWrite,express.json({limit:'2kb',inflate:false}),(req,res)=>
    updateStudyStorage(req,res,req.studyUser.username,req.params[0]));
  router.get('/routing-profiles',(req,res)=>{
    const {username}=studyIdentity(req);
    if(!username)return res.status(401).json({error:'Sign in to see your routing profiles.'});
    const expected=req.get('X-QTopo-Account');
    if(expected&&expected!==username)return res.status(409).json({error:'The signed-in account changed. Reload to see your routing profiles.'});
    res.json(accounts.studies.profiles(username));
  });
  router.post('/routing-profiles',requireStudyWrite,express.json({limit:'512kb',inflate:false}),(req,res)=>{
    const result=accounts.studies.saveProfiles(req.studyUser.username,req.body);
    return result.error?res.status(result.status).json({error:result.error}):res.json(result);
  });
  router.post('/studies/rename',requireStudyWrite,express.json({limit:'2kb',inflate:false}),(req,res)=>{
    const result=accounts.studies.rename(req.studyUser.username,req.body);
    return result.error?res.status(result.status).json({error:result.error}):res.json(result);
  });
  router.post('/studies/save',requireStudyWrite,express.json({limit:'12mb',inflate:false}),(req,res)=>{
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
  router.get('/admin',requireOwner,(_req,res)=>{
    const info={...accounts.overview(),emailInvitesEnabled};
    res.json({...info,users:info.users.map(user=>({...user,studyStorage:accounts.studyStorage.settings(user.username)}))});
  });
  router.get('/admin/demo-storage',requireOwner,(_req,res)=>{
    const demos=studies()?.demoStudies?.()??[];
    const usage=cachePins()?.publicUsage(demos.map(demo=>demo.id))??{usedBytes:0,studies:[]};
    const byId=new Map(usage.studies.map(row=>[row.id,row.bytes]));
    res.json({usedBytes:usage.usedBytes,items:demos.map(demo=>({...demo,bytes:byId.get(demo.id)??0}))});
  });
  router.get('/admin/cache/purge',requireOwner,(_req,res)=>{
    const cache=browsingCache();
    res.json({...(cache?.purgeStatus??{phase:'unavailable'}),usage:cache?.browsingUsage?.()??null});
  });
  router.post('/admin/cache/purge',requireOwner,(req,res,next)=>{
    if(req.get('Origin')!==base.origin)return res.status(403).json({error:'Use the QTopo account page.'});
    if(!req.is('application/json'))return res.status(415).json({error:'Expected JSON.'});
    next();
  },express.json({limit:'256b',inflate:false}),(req,res)=>{
    if(Object.keys(req.body??{}).length!==1||req.body.confirm!=='purge-browsing-cache')
      return res.status(400).json({error:'Confirm purging the browsing tile cache.'});
    const cache=browsingCache();
    if(!cache?.startPurge)return res.status(503).json({error:'Browsing cache purge is unavailable.'});
    try {res.status(202).json({...cache.startPurge(),usage:cache.browsingUsage?.()??null});}
    catch(error){res.status(error.status===409?409:503).json({error:error.status===409?'A browsing cache purge is already running.':'Browsing cache purge is unavailable.'});}
  });
  router.get('/admin/study-route/:username/:id',requireOwner,(req,res)=>{
    const username=userName(req.params.username);
    if(!username)return res.status(400).json({error:'Choose a valid account.'});
    studyRoute(req,res,username);
  });
  router.get('/admin/studies/:username/:id',requireOwner,(req,res)=>{
    const username=userName(req.params.username), viewer=studies();
    const item=username&&accounts.studies.get(username,req.params.id);
    if(!item||!viewer?.accountStudy(item.caseId,{username,admin:false}))return res.status(404).json({error:'Prepared study not found. Open Administration to prepare its terrain.'});
    res.json({item});
  });
  router.get('/admin/study-storage/:username',requireOwner,(req,res)=>{
    const username=userName(req.params.username);
    if(!username)return res.status(400).json({error:'Choose a valid account.'});
    res.json(studyStorageSummary(username));
  });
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
  router.use('/projects',createAccountProjectsRouter({projects:accounts.projects,studyIdentity,origin:base.origin,studyViewer:studies}));
  router.use((req,res,next)=>{
    if(req.method!=='POST')return res.status(405).json({error:'Method not allowed.'});
    if(req.get('Origin')!==base.origin)return res.status(403).json({error:'Use the QTopo account page.'});
    if(!req.is('application/json'))return res.status(415).json({error:'Expected JSON.'});
    next();
  });
  router.post('/admin/library-track',requireOwner,readImport,(req,res)=>{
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
  router.post('/admin/:action',requireOwner,async(req,res)=>{
    const {action}=req.params;
    const {id,username}=req.body||{};
    if(action==='study-release'||action==='study-rebuild'||action==='study-delete'){
      const member=userName(username);
      if(!member)return res.status(400).json({error:'Choose a valid account.'});
      return updateStudyStorage(req,res,member,action.slice('study-'.length));
    }
    if(action==='study-demo-copy'){
      const member=userName(username),name=typeof req.body?.name==='string'?req.body.name.trim():'',viewer=studies();
      if(!member||!name||name.length>160||typeof id!=='string'||!Number.isSafeInteger(req.body?.expectedUpdated)||req.body?.confirmPublic!==true)
        return res.status(400).json({error:'Confirm which saved study to publish and enter a public demo title.'});
      if(!viewer)return res.status(503).json({error:'Study storage is unavailable.'});
      const source=accounts.studies.get(member,id);
      if(!source)return res.status(404).json({error:'Saved study not found.'});
      if(source.updated!==req.body.expectedUpdated)return res.status(409).json({error:'The saved study changed. Refresh before copying.'});
      try{
        const item=viewer.copyStudyToDemo(source.caseId,member,name,source.snapshot);
        accounts.library.recordStudyAdminAction(req.accountOwner,member,id,'public routing study copy '+item.id);
        return res.status(201).json({item});
      }catch(error){return res.status(error.statusCode||500).json({error:error.statusCode?error.message:'Could not publish this study copy.'});}
    }
    if(action==='study-demo-remove'){
      if(typeof id!=='string'||req.body?.confirmRemove!==true)return res.status(400).json({error:'Confirm unpublishing this study demo.'});
      if(!studies())return res.status(503).json({error:'Study storage is unavailable.'});
      try{
        await studies().removeStudyDemo(id);
        accounts.library.recordStudyAdminAction(req.accountOwner,req.accountOwner,id,'public routing study removed');
        return res.json({ok:true});
      }catch(error){return res.status(error.statusCode||500).json({error:error.statusCode?error.message:'Could not finish removing this study demo.'});}
    }
    if(action==='library-delete-route'){
      const member=userName(username);
      if(!member||req.body?.confirm!==true)return res.status(400).json({error:'Confirm which saved GPX snapshot to delete.'});
      const result=accounts.library.removeRouteForAdmin(req.accountOwner,member,id,req.body?.expectedUpdated);
      if(result.error)return res.status(result.status).json({error:result.error});
      return res.json(result);
    }
    if(action==='invite-email'||action==='cancel-email-invite'){
      const email=userEmail(req.body?.email);
      if(!email||!isAddress(email))return res.status(400).json({error:'Enter a valid email address.'});
      if(action==='cancel-email-invite'){
        accounts.cancelEmailInvite(email);
        return res.json({ok:true});
      }
      if(!emailInvitesEnabled)return res.status(503).json({error:'Email invitations are unavailable until mail is configured.'});
      if(pendingVerification>=2)return res.status(429).set('Retry-After','15').json({error:'Email delivery is busy. Try again shortly.'});
      const invite=accounts.beginEmailInvite(email);
      if(invite.error)return res.status(invite.status).json({error:invite.error});
      pendingVerification++;
      try{
        await mailer.sendInvitation(invite);
        return res.status(201).json({email:invite.email,expires:invite.expires});
      }catch{
        if(!closed)accounts.discardEmailInvite(invite.token);
        logger?.warn('ACCOUNTS','An administrator invitation email could not be sent.');
        return res.status(502).json({error:'The invitation could not be sent. Check the mail setup or try again.'});
      }finally{pendingVerification--;}
    }else if(action==='study-cache-limit'){
      const member=userName(username), value=req.body?.limitGiB;
      if(!member||accounts.isOwner(member))return res.status(400).json({error:'Administrators always have unlimited study cache.'});
      const bytes=value===null?null:typeof value==='number'&&Number.isFinite(value)&&value>=0?Math.round(value*1024**3):NaN;
      if(bytes!==null&&!Number.isSafeInteger(bytes))return res.status(400).json({error:'Enter a non-negative cache limit in GiB, or use the default.'});
      if(!accounts.studyStorage.set(member,bytes))return res.status(404).json({error:'Account not found.'});
    }else if(action==='dismiss'){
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
  router.post('/register',limit,(req,res)=>{
    if(!registrationEnabled)return res.status(503).json({error:'Email signup is unavailable on this QTopo server.'});
    const email=userEmail(req.body?.email);
    if(!email||!isAddress(email))return res.status(400).json({error:'Enter a valid email address.'});
    if(req.body?.confirm!==true)return res.status(400).json({error:'Confirm the address before requesting a verification link.'});
    if(pendingVerification>=2)return res.status(429).set('Retry-After','15').json({error:'Email signup is busy. Try again shortly.'});
    const registration=accounts.beginRegistration(email);
    res.status(202).json({message:'Check your inbox for a verification link. If you already requested one, use that email.',resendAfterSeconds:REGISTRATION_RESEND_MS/1000});
    if(!registration)return;
    pendingVerification++;
    void (async()=>{
      try{await mailer.sendVerification(registration);}
      catch{logger?.warn('ACCOUNTS','Account verification email was not delivered.');}
      finally{pendingVerification--;}
    })();
  });
  router.post('/owner-recovery-email',requireOwner,limit,work(async(req,res)=>{
    if(!passwordResetEnabled||typeof mailer?.sendOwnerVerification!=='function')return res.status(503).json({error:'Email recovery is unavailable on this QTopo server.'});
    const {email:requested,currentPassword,confirm}=req.body??{},email=userEmail(requested);
    if(!email||!isAddress(email)||confirm!==true)return res.status(400).json({error:'Confirm the recovery email address before sending.'});
    const pending=await accounts.beginOwnerEmail(value(req),email,currentPassword);
    if(pending.error)return res.status(pending.status).json({error:pending.error});
    try{await mailer.sendOwnerVerification(pending);}
    catch{
      if(!closed)accounts.discardOwnerEmail(pending.token);
      logger?.warn('ACCOUNTS','Administrator recovery verification email was not delivered.');
      return res.status(502).json({error:'Could not send a verification email. Check the mail configuration and try again in five minutes.'});
    }
    res.status(202).json({message:'Check your inbox and open the link while signed in as administrator.',resendAfterSeconds:REGISTRATION_RESEND_MS/1000});
  }));
  router.post('/owner-recovery-verify',requireOwner,limit,(req,res)=>{
    const email=accounts.confirmOwnerEmail(value(req),req.body?.token);
    if(!email)return res.status(400).json({error:'This recovery link is invalid, expired or already used. Request a new link from Account.'});
    res.json({email,...identity(req.accountOwner)});
  });
  router.post('/forgot-password',limit,(req,res)=>{
    if(!passwordResetEnabled)return res.status(503).json({error:'Password reset by email is unavailable on this QTopo server.'});
    const email=userEmail(req.body?.email);
    if(!email||!isAddress(email))return res.status(400).json({error:'Enter a valid email address.'});
    if(req.body?.confirm!==true)return res.status(400).json({error:'Confirm the address before requesting a reset link.'});
    // Reply before looking up the address so existence and relay latency are
    // not reflected in the request. Bound the queued and sending work together.
    res.status(202).json({message:'If this address belongs to an active QTopo account, check your inbox for a password reset link.',resendAfterSeconds:PASSWORD_RESET_RESEND_MS/1000});
    if(pendingPasswordReset>=2)return;
    pendingPasswordReset++;
    setImmediate(async()=>{
      let reset;
      try{
        if(closed)return;
        reset=accounts.beginPasswordReset(email);
        if(reset)await mailer.sendPasswordReset(reset);
      }catch{
        if(reset&&!closed)try{accounts.discardPasswordReset(reset.token);}catch{/* The token still expires after an hour. */}
        logger?.warn('ACCOUNTS','Password reset email was not delivered.');
      }finally{pendingPasswordReset--;}
    });
  });
  router.post('/reset-password',limit,work(async(req,res)=>{
    const {token,password}=req.body??{};
    if(!validPassword(password))return res.status(400).json({error:'Choose a new password of 12–128 characters.'});
    if(!await accounts.completePasswordReset(token,password))
      return res.status(400).json({error:'This reset link is invalid, expired or already used. Request a new link from Account.'});
    const active=accounts.session(value(req));
    if(!active)res.clearCookie(cookie,settings);
    // Sign in with the new password explicitly; preserve an unrelated login on this device.
    res.json({reset:true,...identity(active)});
  }));
  router.post('/verify-registration',limit,work(async(req,res)=>{
    const {token,username,password}=req.body||{};
    if(!userName(username))return res.status(400).json({error:'Username must be 3–32 letters, numbers, dots, dashes or underscores.'});
    if(!validPassword(password))return res.status(400).json({error:'Choose a password of 12–128 characters.'});
    const session=await accounts.verifyRegistration(token,username,password);
    if(!session)return res.status(400).json({error:'This link is invalid, expired or already used. Request a new link from the Account page.'});
    if(session.nameUnavailable)return res.status(409).json({error:'That username is not available. Choose another.'});
    accounts.logout(value(req));
    respond(res,session);
  }));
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
  return {router,studyIdentity,studyFolders:username=>accounts.projects.studyFolders(username),storageLimit:username=>accounts.studyStorage.remainingForCache(username,rawStudyUsage(username).usedBytes),
    admitRawStudyBytes:(username,bytes)=>accounts.studyStorage.admit(username,bytes),removeStudy:caseId=>accounts.studies.removeCase(caseId),close(){closed=true;clearInterval(timer);accounts.close();}};
}
module.exports={createAccountHttp,accountOrigin};
