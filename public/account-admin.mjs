import { currentPreparationActive, preparationBadge, readStudyPreparations, retryStudyPreparation, studyPreparationFailure } from './account-study-preparation.mjs';
import { askText, confirmAction } from './action-dialog.mjs';
import { refreshActiveStudyStorage } from './account-study-storage.mjs';
import { MAX_PROJECT_IMPORT_BYTES } from './project-import.mjs';
const panel = document.querySelector('#admin');
const badge = document.querySelector('#admin-role-badge');
const notice = document.querySelector('#admin-notice');
const inviteBox = document.querySelector('#new-invite');
const inviteLink = document.querySelector('#invite-link');
const manualForm = document.querySelector('#manual-invite');
const emailForm = document.querySelector('#email-invite');
const emailUnavailable = document.querySelector('#email-invite-unavailable');
const lists = ['email-invites','requests','invites','users','demo-storage','user-studies','library','library-demos','library-log'];
const libraryTools=document.querySelector('#admin-library-tools');
const libraryUser=document.querySelector('#admin-library-user');
const libraryEdit=document.querySelector('#admin-library-edit');
const trackEdit=document.querySelector('#admin-library-track');
const preview=document.querySelector('#admin-track-preview');
const outline=document.querySelector('#admin-track-outline');
const previewTitle=document.querySelector('#admin-track-preview-title');
const purgeButton=document.querySelector('#admin-purge-cache');
const purgeStatus=document.querySelector('#admin-purge-cache-status');
const browsingUsage=document.querySelector('#admin-browsing-cache-usage');
let purgePoll;

let original=null, originalTrack=null, studyPoll=null;
let generation = 0, active = false, busy = false, users = [], invites = [];

const announce = (text, error = false) => {
  notice.textContent = text;
  notice.dataset.error = String(error);
};
const list = id => document.querySelector('#admin-' + id);
const clearInvite = () => { inviteBox.hidden = true; inviteLink.value = ''; };
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};
async function request(action = '', body) {
  const resp = await fetch('/api/account/admin' + (action ? '/' + action : ''), body ? {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  } : {cache:'no-store'});
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || 'Could not update accounts.');
  return data;
}
function row(primary, description, actions, href, preparationFailure) {
  const item = element('li', '', 'account-row');
  const label = element('div', '', 'account-person');
  const title=element(href?'a':'strong',primary);
  if(href)title.href=href;
  label.append(title,element('small',description));
  if(preparationFailure)label.append(preparationBadge(preparationFailure));
  const controls = element('div', '', 'account-actions');
  for (const [name, fn, style] of actions) {
    const button = element('button', name, style);
    button.type = 'button';
    button.addEventListener('click', fn);
    controls.append(button);
  }
  item.append(label,controls);
  return item;
}
const render = (id, rows, none) => list(id).replaceChildren(...(rows.length ? rows : [element('li', none)]));
const time = t => new Date(t).toLocaleString(undefined, {dateStyle:'medium',timeStyle:'short'});
async function run(fn) {
  if (!active || busy) return;
  const current = generation;
  const valid = () => active && generation === current;
  busy = true;
  panel.setAttribute('aria-busy','true');
  try { await fn(valid); }
  catch (err) { if (valid()) announce(err.message || 'Could not reach QTopo.', true); }
  finally { if (generation === current) { busy = false; panel.removeAttribute('aria-busy'); } }
}
async function askAdmin(title,message,action,danger=false){
  const turn=generation;
  return active&&await confirmAction({title,message,action,danger})&&active&&generation===turn;
}
async function textAdmin(options){
  const turn=generation;
  if(!active)return null;
  const result=await askText(options);
  return active&&generation===turn?result:null;
}
const GiB=1024**3;
const quotaNumber=new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
function storageSize(bytes){
  const [divisor,unit]=bytes>=GiB?[GiB,'GiB']:bytes>=1024**2?[1024**2,'MiB']:bytes>=1024?[1024,'KiB']:[1,'B'];
  return quotaNumber.format(bytes/divisor)+' '+unit;
}
function renderBrowsingUsage(usage){
  if(!usage){browsingUsage.textContent='Browsing cache usage unavailable.';return;}
  const limit=usage.limitBytes===null?'No size limit':storageSize(usage.limitBytes)+' allotment';
  if(usage.usedBytes===null){
    browsingUsage.textContent=(usage.phase==='scanning'?'Measuring cache usage…':'Browsing cache usage unavailable.')+' '+limit+'.';return;
  }
  const total=usage.limitBytes===null?`${storageSize(usage.usedBytes)} used · No size limit`:`${storageSize(usage.usedBytes)} used of ${storageSize(usage.limitBytes)}`;
  const note=usage.phase==='scanning'?' · Updating…':usage.phase==='unavailable'?' · Last measured; update unavailable':'';
  browsingUsage.textContent=total+' · '+storageSize(usage.purgeableBytes)+' eligible for purge at last check · '+storageSize(usage.protectedBytes)+' study-protected (outside allotment)'+note;
}
function renderCachePurge(data,valid) {
  if(!valid())return;
  clearTimeout(purgePoll);
  renderBrowsingUsage(data.usage);
  const pending=data.phase==='queued'||data.phase==='running';
  purgeButton.disabled=pending||data.phase==='unavailable'||(data.usage?.phase==='scanning'&&data.usage.usedBytes===null);
  const report=`${quotaNumber.format(data.removed||0)} files removed (${storageSize(data.bytes||0)})`;
  purgeStatus.textContent=data.phase==='queued'?'Cache purge queued. Active tiles and study files are protected.'
    :data.phase==='running'?'Purging browsing tiles… '+report+'.'
    :data.phase==='done'?report+'.'
    :data.phase==='error'||data.phase==='stopped'?'Purge did not finish. '+report+'.'
    :data.phase==='unavailable'?'Browsing cache purge is unavailable.':'';
  if(pending||data.usage?.phase==='scanning')purgePoll=setTimeout(()=>void refreshCachePurge(valid),2000);
}
async function refreshCachePurge(valid) {
  try{renderCachePurge(await request('cache/purge'),valid);}
  catch{
    if(!valid())return;
    purgeButton.disabled=true;
    renderBrowsingUsage(null);
    purgeStatus.textContent='Could not check the cache purge. Use Refresh to try again.';
  }
}
purgeButton.addEventListener('click',()=>run(async valid=>{
  if(!await askAdmin('Purge unused tiles?','Demo and saved-study caches, active files and account data stay. Removed map tiles may need to download again.','Purge tiles',true))return;
  purgeButton.disabled=true;
  try{renderCachePurge(await request('cache/purge',{confirm:'purge-browsing-cache'}),valid);}
  catch(error){
    if(valid())await refreshCachePurge(valid);
    throw error;
  }
}));
async function refreshDemoStorage(valid){
  const summary=document.querySelector('#admin-demo-storage-summary');
  try{
    const [data,jobs]=await Promise.all([request('demo-storage'),readStudyPreparations()]);
    if(!valid())return;
    summary.textContent=storageSize(data.usedBytes)+' protected cache across demos. Shared files count once in this total.';
    render('demo-storage',data.items.map(demo=>row(demo.title,storageSize(demo.bytes)+' protected cache · '+storageSize(demo.preparedBytes)+' current prepared data',demo.publishedCopy?[['Unpublish',()=>removeStudyDemo(demo),'danger']]:[],'/routing/?openCase='+encodeURIComponent(demo.id),studyPreparationFailure(jobs.get(demo.id)))),'No prepared demo routes.');
  }catch{
    if(!valid())return;
    summary.textContent='Could not load demo route storage.';
    list('demo-storage').replaceChildren();
  }
}

async function editStudyLimit(user){
  const storage=user.studyStorage;
  if(!storage)return;
  const value=await textAdmin({title:'Saved storage limit',message:'Set the limit for '+user.username+'. Enter 0 for no saved storage, or leave blank for the 5 GiB default.',
    fieldLabel:'Limit (GiB)',inputMode:'decimal',action:'Save limit',value:storage.overrideBytes===null?'':String(storage.overrideBytes/GiB)});
  if(value===null)return;
  const limitGiB=value.trim()===''?null:Number(value);
  if(limitGiB!==null&&(!Number.isFinite(limitGiB)||limitGiB<0||!Number.isSafeInteger(Math.round(limitGiB*GiB))))return announce('Enter a non-negative limit in GiB.',true);
  change('study-cache-limit',{username:user.username,limitGiB},'Saved storage limit updated.');
}
async function refresh(valid) {
  const data = await request();
  if (!valid()) return;
  users = data.users;
  invites = data.invites;
  emailForm.hidden = !data.emailInvitesEnabled;
  emailUnavailable.hidden = !!data.emailInvitesEnabled;
  render('email-invites', (data.emailInvites||[]).map(i => row(i.email, 'Email invite · expires ' + time(i.expires), [
    ['Cancel invite', () => change('cancel-email-invite', {email:i.email}, 'Email invite cancelled.'), 'secondary']
  ])), 'No outstanding email invites.');
  const selected=libraryUser.value;
  libraryUser.replaceChildren(element('option','Choose an account'));
  libraryUser.firstElementChild.value='';
  for(const account of users){
    const option=element('option',account.username+(account.admin?' (owner)':account.disabled?' (disabled)':''));
    option.value=account.username;
    libraryUser.append(option);
  }
  if(users.some(user=>user.username===selected))libraryUser.value=selected;
  if(libraryTools.open)await refreshLibrary(valid);
  if(!valid())return;
  render('requests', data.requests.map(r => row(r.username, r.email + ' · ' + time(r.created), [
    [invites.some(i => i.username === r.username) ? 'Replace invite' : 'Create invite', () => issue(r.username)],
    ['Dismiss request', () => change('dismiss', {id:r.id}, 'Request dismissed.'), 'secondary']
  ])), 'No pending signup requests.');
  render('invites', invites.map(i => row(i.username, 'Expires ' + time(i.expires), [
    ['Cancel invite', () => change('cancel', {username:i.username}, 'Invite cancelled.'), 'secondary']
  ])), 'No outstanding invites.');
  render('users', users.map(u => row(u.username, u.admin ? 'Administrator · Unlimited saved storage' : (u.disabled?'Disabled':'Active')+(u.studyStorage?' · '+quotaNumber.format(u.studyStorage.limitBytes/GiB)+' GiB saved storage':''),
    u.admin ? [] : [
      ['Set storage limit',()=>editStudyLimit(u),'secondary'],
      [u.disabled ? 'Reinvite' : 'Reset password', () => issue(u.username), 'secondary'],
      ...(!u.disabled ? [['Disable', async () => {
        if (await askAdmin('Disable account?','This will disable '+u.username+' and sign them out.','Disable account',true))
          change('revoke', {username:u.username}, 'Account disabled.');
      }, 'danger']] : [])
    ]
  )), 'No accounts yet.');
  await Promise.all([refreshDemoStorage(valid),refreshCachePurge(valid)]);
}
const routePath=(username,id='')=>'library/'+encodeURIComponent(username)+(id?'/'+encodeURIComponent(id):'');
const locationLabel=p=>p?p[1].toFixed(5)+', '+p[0].toFixed(5):'';
const describe=item=>[item.kind==='route'?'Route':'Waypoint',locationLabel(item.point),item.notes].filter(Boolean).join(' · ');
const idPayload=(username,item)=>({username,id:item.id,expectedUpdated:item.updated});
function hideEditor(form){form.reset();form.hidden=true;if(form===libraryEdit)original=null;else originalTrack=null;}
function showEditor(username,item,track=false){
  hideEditor(libraryEdit);hideEditor(trackEdit);
  if(track){
    originalTrack={username,item};
    trackEdit.hidden=false;
    document.querySelector('#admin-library-track-title').textContent='Replace track in '+username+'’s original: '+item.name;
    trackEdit.elements.track.focus();
    return;
  }
  original={username,item};
  libraryEdit.hidden=false;
  document.querySelector('#admin-library-edit-title').textContent='Edit '+username+'’s original: '+item.name;
  libraryEdit.elements.name.value=item.name;
  libraryEdit.elements.notes.value=item.notes||'';
  libraryEdit.elements.coordinate.value=item.point?[item.point[1],item.point[0]].join(', '):'';
  libraryEdit.elements.coordinate.required=item.kind==='waypoint';
  document.querySelector('#admin-library-coordinate').hidden=item.kind!=='waypoint';
  libraryEdit.elements.name.focus();
}
async function copyItem(username,item,toDemo){
  const title=await textAdmin({title:toDemo?'Publish public demo?':'Copy to my projects?',
    message:toDemo?'Anyone can view the track coordinates. Notes, names in the file and account metadata are omitted. The original stays unchanged.':'The original stays unchanged.',
    fieldLabel:toDemo?'Public title (no private details)':'Private copy name',value:toDemo?'Demo route':item.name+' (copy)',action:toDemo?'Publish demo':'Save copy',
    validate:value=>value.trim()?'':'Enter a title.'});
  if(!title?.trim())return;
  run(async valid=>{
    await request(toDemo?'demo-copy':'library-copy',{...idPayload(username,item),name:title.trim(),...(toDemo?{confirmPublic:true}:{})});
    if(!valid())return;
    announce(toDemo?'Public demo copy created. Original unchanged.':'Copied to your own Saved library. Original unchanged.');
    await refreshLibrary(valid);
  });
}
function clearPreview(){preview.hidden=true;outline.replaceChildren();previewTitle.textContent='';}
function previewTrack(username,item){
  run(async valid=>{
    const data=await request(routePath(username,item.id));
    if(!valid())return;
    const xml=new DOMParser().parseFromString(data.item.gpx,'application/xml');
    const segments=[...xml.getElementsByTagNameNS('*','trkseg')].map(segment=>
      [...segment.children].filter(p=>p.localName==='trkpt').map(p=>{
        const x=p.getAttribute('lon'),y=p.getAttribute('lat');
        return [x?.trim()?Number(x):NaN,y?.trim()?Number(y):NaN];
      }));
    if(!segments.some(segment=>segment.length>=2)||segments.some(segment=>segment.some(p=>!p.every(Number.isFinite))))
      throw new Error('This GPX does not contain a readable track.');
    const first=segments.find(segment=>segment.length)[0];
    const easting=Math.max(.086,Math.cos(first[1]*Math.PI/180));
    const xy=p=>{const dx=((p[0]-first[0]+540)%360)-180;return [dx*easting,first[1]-p[1]];};
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    for(const segment of segments)for(const point of segment){
      const [x,y]=xy(point);minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);
    }
    const scale=Math.min(600/Math.max(maxX-minX,1e-10),220/Math.max(maxY-minY,1e-10));
    const midpoint=[(minX+maxX)/2,(minY+maxY)/2];
    outline.replaceChildren(...segments.filter(segment=>segment.length>=2).map(segment=>{
      const line=document.createElementNS('http://www.w3.org/2000/svg','polyline');
      line.setAttribute('points',segment.map(point=>{const [x,y]=xy(point);return (320+(x-midpoint[0])*scale).toFixed(2)+','+(130+(y-midpoint[1])*scale).toFixed(2);}).join(' '));
      return line;
    }));
    previewTitle.textContent=username+' · '+data.item.name;
    preview.hidden=false;
    preview.scrollIntoView({block:'nearest'});
  });
}
document.querySelector('#admin-track-preview-close').addEventListener('click',clearPreview);
function downloadTrack(username,item){
  run(async valid=>{
    const data=await request(routePath(username,item.id));
    if(!valid())return;
    const href=URL.createObjectURL(new Blob([data.item.gpx],{type:'application/gpx+xml'}));
    const link=element('a');
    link.href=href;
    link.download=data.item.name.replace(/[^a-z0-9 ._-]/gi,'_')+'.gpx';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(href),1000);
  });
}
async function removeDemo(item){
  if(!await askAdmin('Unpublish demo?','“'+item.name+'” will no longer be public. Its source route stays unchanged.','Unpublish',true))return;
  run(async valid=>{
    await request('demo-remove',{id:item.id,confirmRemove:true});
    if(!valid())return;
    announce('Demo copy removed. Original unchanged.');
    await refreshLibrary(valid);
  });
}
async function changeStudy(username,study,action){
  const details=action==='delete'
    ?'Permanently delete “'+study.name+'” from '+username+'’s account, including its waypoints, saved GPX and terrain? This cannot be undone.'
    :action==='release'
      ?'Release the terrain and cache for “'+study.name+'” in '+username+'’s account? Their waypoints and saved GPX will stay.'
      :'Prepare terrain for “'+study.name+'” using '+username+'’s study allowance?';
  const button=action==='delete'?'Delete study':action==='release'?'Release cache':'Prepare terrain';
  if(!await askAdmin(button+'?',details,button,action==='delete'))return;
  run(async valid=>{
    const result=await request('study-'+action,{username,caseId:study.caseId,confirm:true});
    if(!valid())return;
    announce(action==='delete'?(result.pending?'Study removed; file cleanup is still running.':'Study deleted.')
      :action==='release'?'Terrain cache released.':'Terrain preparation queued.');
    await refreshLibrary(valid);
    if(valid())await refreshActiveStudyStorage(username);
  });
}
async function deleteRouteSnapshot(username,item){
  if(!await askAdmin('Delete GPX snapshot?','“'+item.name+'” will be permanently deleted from '+username+'’s account. Any routing study or published demo copy stays.','Delete snapshot',true))return;
  change('library-delete-route',{username,id:item.id,expectedUpdated:item.updated,confirm:true},'GPX snapshot deleted.');
}
async function copyStudyDemo(username,study){
  const name=await textAdmin({title:'Publish public study?',
    message:'Anyone can open this independent copy and see its terrain area, routes, drawings, waypoints, coordinates and routing settings. Original names, notes and GPX metadata are omitted. The original study stays unchanged.',
    fieldLabel:'Public title (no private details)',value:'Demo study',action:'Publish study',validate:value=>value.trim()?'':'Enter a title.'});
  if(!name?.trim())return;
  run(async valid=>{
    await request('study-demo-copy',{username,id:study.id,name:name.trim(),expectedUpdated:study.updated,confirmPublic:true});
    if(!valid())return;
    await Promise.all([refreshDemoStorage(valid),refreshLibrary(valid)]);
    if(valid())announce('Public routing study published. The original stays unchanged.');
  });
}
async function removeStudyDemo(demo){
  if(!await askAdmin('Unpublish study?','Only the public copy “'+demo.title+'” will be removed. Existing private copies and the original stay unchanged.','Unpublish',true))return;
  run(async valid=>{
    await request('study-demo-remove',{id:demo.id,confirmRemove:true});
    if(!valid())return;
    await Promise.all([refreshDemoStorage(valid),refreshLibrary(valid)]);
    if(valid())announce('Public study unpublished. The original stays unchanged.');
  });
}
function adminStudyLink(username,study){
  const owner=encodeURIComponent(username);
  const id=encodeURIComponent(study.id||'');
  if(study.id&&(study.routingReady||study.state===undefined))return '/routing/?savedStudy='+id+'&studyOwner='+owner;
  if(study.id&&study.hasGpx)return '/?viewRoute=study&route='+id+'&owner='+owner;
  if(study.routingReady)return '/routing/?openCase='+encodeURIComponent(study.caseId);
  return null;
}
function renderAdminStudies(username,storage,jobs){
  clearTimeout(studyPoll);
  document.querySelector('#admin-user-study-summary').textContent=username
    ?storageSize(storage.usedBytes)+' saved storage · '+(storage.limitBytes===null?'Unlimited':storageSize(storage.limitBytes)+' allowance'):'';
  render('user-studies',storage.items.map(study=>{
    const job=jobs.get(study.caseId),failure=studyPreparationFailure(job,study);
    const running=currentPreparationActive(job)||['queued','running'].includes(study.state);
    return row(study.name,storageSize(study.bytes)+' saved storage'+
      (study.state==='released'?' · terrain released':running?' · preparing terrain':''),[
        ...(failure?.jobId?[['Retry preparation',()=>run(async valid=>{
          if(libraryUser.value!==username)return;
          await retryStudyPreparation(failure.jobId);
          if(valid()&&libraryUser.value===username){announce('Terrain preparation queued.');await refreshLibrary(valid);}
        }),'secondary']]:[]),
        ...((study.state==='released'||(study.state==='error'&&!study.routingReady&&!failure?.jobId))?[['Prepare terrain',()=>changeStudy(username,study,'rebuild')]]:
          study.id&&(study.routingReady||study.state===undefined)&&!running?[['Release cache',()=>changeStudy(username,study,'release'),'secondary']]:[]),
        ...(study.id&&study.routingReady?[['Copy study to demos',()=>copyStudyDemo(username,study)]]:[]),
        ['Delete study',()=>changeStudy(username,study,'delete'),'danger'],
      ],adminStudyLink(username,study),failure);
    }),username?'No routing studies.':'Choose an account to see its routing studies.');
  if(username&&storage.items.some(s=>['queued','running'].includes(s.state)||currentPreparationActive(jobs.get(s.caseId)))){
    const current=generation;
    studyPoll=setTimeout(async()=>{
      const stillSelected=()=>active&&generation===current&&libraryTools.open&&libraryUser.value===username;
      if(!stillSelected())return;
      try{
        const [next,preparations]=await Promise.all([request('study-storage/'+encodeURIComponent(username)),readStudyPreparations()]);
        if(stillSelected())renderAdminStudies(username,next,preparations);
      }catch{
        if(stillSelected())document.querySelector('#admin-user-study-summary').textContent='Could not refresh terrain status. Use Refresh to try again.';
      }
    },4000);
  }
}
async function refreshLibrary(valid){
  const username=libraryUser.value;
  const [library,log,publicResponse,storage,jobs]=await Promise.all([
    username?request(routePath(username)):Promise.resolve({items:[]}),
    request('library-log'),
    fetch('/api/account/demos',{cache:'no-store'}),
    username?request('study-storage/'+encodeURIComponent(username)):Promise.resolve({items:[]}),
    username?readStudyPreparations():new Map()
  ]);
  const demos=publicResponse.ok?await publicResponse.json():{items:[]};
  if(!valid()||libraryUser.value!==username)return;
  renderAdminStudies(username,storage,jobs);
  render('library',library.items.map(item=>row(item.name,describe(item),[
    ['Edit original',()=>showEditor(username,item),'secondary'],
    ...(item.kind==='route'?[
      ['View track',()=>previewTrack(username,item),'secondary'],
      ['Download original GPX',()=>downloadTrack(username,item),'secondary'],
      ['Replace original track',()=>showEditor(username,item,true),'secondary'],
      ['Copy to demos',()=>copyItem(username,item,true)],
      ['Delete GPX snapshot',()=>deleteRouteSnapshot(username,item),'danger'],
    ]:[['Show on map',()=>{
      const p=item.point;
      if(p)window.top.location.assign('/?view='+[p[0],p[1],15,0,0].join(','));
    },'secondary']]),
    ['Copy to my projects',()=>copyItem(username,item,false),'secondary'],
  ],item.kind==='route'?'/?viewRoute=member&route='+encodeURIComponent(item.id)+'&owner='+encodeURIComponent(username):null)),username?'No standalone waypoints or GPX snapshots. Routing studies are listed separately.':'Choose an account to inspect its routes and waypoints.');
  render('library-demos',demos.items.map(item=>row(item.name,'Public demo copy · '+time(item.updated),[['Unpublish',()=>removeDemo(item),'danger']],'/?viewRoute=demo&route='+encodeURIComponent(item.id))), 'No newly published demo copies.');
  render('library-log',log.items.map(entry=>row(entry.action,entry.actor+' → '+entry.username+' · '+time(entry.updated),[])),'No administrator changes recorded.');
}
libraryTools.addEventListener('toggle',()=>{if(libraryTools.open)run(refreshLibrary);else clearTimeout(studyPoll);});
libraryUser.addEventListener('change',()=>{
  hideEditor(libraryEdit);hideEditor(trackEdit);clearPreview();
  if(busy){libraryUser.value=libraryUser.dataset.confirmed||'';return;}
  libraryUser.dataset.confirmed=libraryUser.value;
  run(refreshLibrary);
});
document.querySelector('#admin-library-cancel').addEventListener('click',()=>hideEditor(libraryEdit));
document.querySelector('#admin-library-track-cancel').addEventListener('click',()=>hideEditor(trackEdit));
libraryEdit.addEventListener('submit',async event=>{
  event.preventDefault();
  if(!original)return;
  const {username,item}=original;
  const values=new FormData(libraryEdit);
  const payload={...idPayload(username,item),kind:item.kind,name:values.get('name'),notes:values.get('notes'),confirmOriginal:true};
  if(item.kind==='waypoint'){
    const raw=String(values.get('coordinate')).trim().replaceAll('−','-').split(/[\s,]+/);
    if(raw.length!==2||!raw.every(v=>v&&Number.isFinite(Number(v)))){announce('Enter latitude, longitude in decimal degrees.',true);return;}
    payload.point=raw.map(Number).reverse();
  }
  if(!await askAdmin('Save original '+item.kind+'?','This updates '+username+'’s original '+item.kind+'.','Save original')||original?.item!==item)return;
  run(async valid=>{
    await request('library-edit',payload);
    if(!valid())return;
    hideEditor(libraryEdit);
    announce('Original saved for '+username+'.');
    await refreshLibrary(valid);
  });
});
trackEdit.addEventListener('submit',async event=>{
  event.preventDefault();
  if(!originalTrack)return;
  const {username,item}=originalTrack,file=trackEdit.elements.track.files[0];
  if(!file||file.size>MAX_PROJECT_IMPORT_BYTES){announce('Choose a GPX file up to 25 MB.',true);return;}
  if(!await askAdmin('Replace original track?','This changes the track geometry in '+username+'’s saved route. Its name and notes stay unchanged.','Replace track',true)||originalTrack?.item!==item)return;
  run(async valid=>{
    const gpx=await file.text();
    const parsed=new DOMParser().parseFromString(gpx,'application/xml');
    if(parsed.documentElement.localName!=='gpx'||parsed.querySelector('parsererror')||parsed.doctype)throw new Error('Choose a valid GPX track file.');
    if(!valid())return;
    await request('library-track',{...idPayload(username,item),gpx,confirmOriginal:true,confirmGeometry:true});
    if(!valid())return;
    hideEditor(trackEdit);
    announce('Original track replaced for '+username+'.');
    await refreshLibrary(valid);
  });
});
async function issue(username) {
  const normalized = username.trim().toLowerCase();
  if (users.some(u=>u.username===normalized && !u.disabled) &&
      !await askAdmin('Create password reset link?','Share this invitation only with '+normalized+'.','Create reset link')) return;
  if (invites.some(i=>i.username===normalized) &&
      !await askAdmin('Replace outstanding invite?','The previous link for '+normalized+' will stop working.','Replace invite',true)) return;
  run(async valid => {
    const data = await request('invite',{username:normalized});
    if (!valid()) return;
    inviteLink.value = data.inviteUrl;
    inviteBox.hidden = false;
    inviteLink.focus();
    inviteLink.select();
    announce('Invite created for ' + normalized + '.');
    await refresh(valid);
  });
}
function change(action, body, done) {
  run(async valid => {
    await request(action, body);
    if (!valid()) return;
    clearInvite();
    announce(done);
    await refresh(valid);
  });
}
emailForm.addEventListener('submit',event=>{
  event.preventDefault();
  const email = new FormData(emailForm).get('email');
  run(async valid=>{
    const button = emailForm.querySelector('button');
    button.disabled = true;
    try{
      const data = await request('invite-email',{email});
      if(!valid())return;
      emailForm.reset();
      announce('Invitation sent to '+data.email+'.');
      try{await refresh(valid);}
      catch{if(valid())announce('Invitation sent to '+data.email+'. Refresh to update the list.');}
    }finally{
      if(valid())button.disabled = false;
    }
  });
});
manualForm.addEventListener('submit',event=>{
  event.preventDefault();
  issue(new FormData(manualForm).get('username'));
});
document.querySelector('#admin-refresh').addEventListener('click',()=>run(async valid=>{
  await refresh(valid);
  if (valid()) announce('');
}));
document.querySelector('#copy-invite').addEventListener('click',async()=>{
  try { await navigator.clipboard.writeText(inviteLink.value); announce('Invite link copied.'); }
  catch { inviteLink.focus(); inviteLink.select(); announce('Link selected. Copy it to share.'); }
});
inviteLink.addEventListener('focus',()=>inviteLink.select());
export function showAccountAdmin(isOwner) {
  clearTimeout(studyPoll);clearTimeout(purgePoll);
  generation++;
  active = isOwner;
  busy = false;
  panel.removeAttribute('aria-busy');
  panel.hidden = badge.hidden = !isOwner;
  clearInvite();
  announce('');
  manualForm.reset();
  document.querySelector('#manual-invite-tools').open=false;
  emailForm.reset();
  emailForm.hidden=emailUnavailable.hidden=true;
  emailForm.querySelector('button').disabled=false;
  hideEditor(libraryEdit);hideEditor(trackEdit);clearPreview();
  libraryTools.open=false;
  libraryUser.value='';libraryUser.dataset.confirmed='';
  users = [];
  invites = [];
  purgeButton.disabled=true;purgeStatus.textContent='';browsingUsage.textContent='Checking cache usage…';
  document.querySelector('#admin-demo-storage-summary').textContent='';
  document.querySelector('#admin-user-study-summary').textContent='';
  for (const id of lists) list(id).replaceChildren();
  if (isOwner) run(refresh);
}
