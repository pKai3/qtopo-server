import { currentPreparationActive, preparationBadge, readStudyPreparations, retryStudyPreparation, studyPreparationFailure } from './account-study-preparation.mjs';
import { confirmAction } from './action-dialog.mjs';
const list=document.querySelector('#account-saved-studies');
const summary=document.querySelector('#account-storage-summary');
const meter=document.querySelector('#account-storage-meter');
let epoch=0, activeUser=null, pendingTimer;
const number=new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const gib=1024**3;
const size=bytes=>bytes>=gib?number.format(bytes/gib)+' GiB':bytes>=1024**2?number.format(bytes/1024**2)+' MiB':bytes>=1024?number.format(bytes/1024)+' KiB':bytes+' B';
function node(tag,text,className){
  const n=document.createElement(tag);
  if(text)n.textContent=text;
  if(className)n.className=className;
  return n;
}
function button(text,fn,style='secondary'){
  const b=node('button',text,style);b.type='button';b.addEventListener('click',fn);return b;
}
async function operate(event,action,study,user){
  const name=study.name,b=event.currentTarget;
  if(action==='delete'&&!await confirmAction({title:'Delete study?',message:'“'+name+'” and its saved waypoints, route exports and terrain will be permanently removed.',action:'Delete study',danger:true}))return;
  if(action==='release'&&!await confirmAction({title:'Release terrain cache?',message:'Waypoints and saved GPX for “'+name+'” stay. The terrain will need to download again before recalculating.',action:'Release cache'}))return;
  if(activeUser!==user||b.disabled)return;
  b.disabled=true;
  try{
    const r=await fetch('/api/account/study-storage/'+action,{method:'POST',
      headers:{'Content-Type':'application/json','X-QTopo-Account':user},body:JSON.stringify({caseId:study.caseId,confirm:true})});
    const data=await r.json();
    if(!r.ok)throw new Error(data.error||'Could not update saved study.');
    if(activeUser===user)await showStudyStorage(user,{quiet:true});
  }catch(e){
    if(activeUser===user)document.querySelector('#account-notice').textContent=e.message;
  }finally{b.disabled=false;}
}
function row(study,user,job){
  const li=node('li','','account-row');
  const detail=node('div','','account-person');
  const prepared=study.routingReady===true||study.state===undefined;
  const href=study.id&&prepared?'/routing/?savedStudy='+encodeURIComponent(study.id)
    :study.id&&study.hasGpx?'/?viewRoute=study&route='+encodeURIComponent(study.id)
    :study.caseId&&study.routingReady?'/routing/?openCase='+encodeURIComponent(study.caseId):null;
  if(href){const link=node('a',study.name);link.href=href;detail.append(link);}
  else detail.append(node('strong',study.name));
  const failure=studyPreparationFailure(job,study);
  const state=study.state==='released'?'Terrain released':currentPreparationActive(job)||['queued','running'].includes(study.state)?'Preparing terrain':'';
  detail.append(node('small',[size(study.bytes)+' saved storage',state].filter(Boolean).join(' · ')));
  if(failure)detail.append(preparationBadge(failure));
  const controls=node('div','','account-actions');
  if(study.hasGpx){
    const link=node('a','Download GPX');link.href='/api/account/study-storage/'+encodeURIComponent(study.id)+'/route.gpx';controls.append(link);
  }
  if(failure?.jobId)controls.append(button('Retry preparation',async event=>{
    const b=event.currentTarget;if(activeUser!==user||b.disabled)return;
    b.disabled=true;
    try{await retryStudyPreparation(failure.jobId,user);await refreshActiveStudyStorage(user);}
    catch(error){if(activeUser===user)document.querySelector('#account-notice').textContent=error.message;}
    finally{b.disabled=false;}
  }));
  if(study.state==='released'||(study.state==='error'&&!prepared&&!failure?.jobId))controls.append(button('Prepare terrain',e=>operate(e,'rebuild',study,user)));
  else if(prepared&&study.id&&study.state!=='running'&&!currentPreparationActive(job))controls.append(button('Release cache',e=>operate(e,'release',study,user)));
  controls.append(button('Delete',e=>operate(e,'delete',study,user),'danger'));
  li.append(detail,controls);
  return li;
}
export async function showStudyStorage(username,{quiet=false}={}){
  const current=++epoch;
  clearTimeout(pendingTimer);activeUser=username;
  if(!username){list.replaceChildren();summary.textContent='';meter.hidden=true;return;}
  if(!quiet){summary.textContent='Loading storage usage…';list.replaceChildren();}
  try{
    const [r,jobs]=await Promise.all([fetch('/api/account/study-storage',{cache:'no-store',headers:{'X-QTopo-Account':username}}),readStudyPreparations(username)]);
    if(!r.ok)throw new Error('Could not load saved studies and storage usage.');
    const data=await r.json();
    if(current!==epoch)return;
    const limit=data.limitBytes, used=data.usedBytes;
    const files=(data.libraryBytes??0)+(data.studyDataBytes??0)+(data.rawStudyBytes??0);
    const cache=data.cacheBytes??0;
    summary.textContent=limit===null?size(used)+' used · Unlimited':
      size(used)+' used of '+quotaSize(limit)+(used>limit?' · '+size(used-limit)+' over allowance':' · '+size(limit-used)+' available');
    if(files||cache)summary.textContent+=' ('+size(files)+' saved files, '+size(cache)+' protected terrain)';
    meter.hidden=limit===null||limit===0;
    if(!meter.hidden){meter.max=limit;meter.value=Math.min(limit,used);}
    list.replaceChildren(...(data.items.length?data.items.map(s=>row(s,username,jobs.get(s.caseId))):[node('li','No saved studies yet.')]));
    if(data.items.some(s=>['queued','running'].includes(s.state)||currentPreparationActive(jobs.get(s.caseId))))pendingTimer=setTimeout(()=>showStudyStorage(username,{quiet:true}),4000);
  }catch(e){if(current===epoch){summary.textContent=e.message;meter.hidden=true;}}
}
const quotaSize=bytes=>number.format(bytes/gib)+' GiB';
document.querySelector('#account-refresh-studies')?.addEventListener('click',()=>showStudyStorage(activeUser,{quiet:true}));

export async function refreshActiveStudyStorage(username){
  if(activeUser===username)await showStudyStorage(username,{quiet:true});
}
