import {MAX_PROJECT_IMPORT_BYTES} from './project-import.mjs';

export const GUEST_CACHE_BYTES=1024**3;
export const GUEST_TERRAIN_CACHE_BYTES=256*1024**2;
// The processed routing overlay owns a separate cache of up to 32 MiB.
const GUEST_PROCESSED_DISPLAY_BYTES=32*1024**2;
const folderId='guest-default';
const idOk=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const visibleText=(value,maximum)=>{
  const text=typeof value==='string'?value.trim():'';
  return text.length<=maximum&&!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)?text:null;
};
const validPoint=point=>Array.isArray(point)&&point.length===2&&point.every(Number.isFinite)&&Math.abs(point[0])<=180&&Math.abs(point[1])<85.051129;
const actions=new Set(['list','save','get','remove','reset','start','rename-study']);
const inactivityMs=6*60*60*1000;
const MAX_GUEST_ITEMS=500;
const encoder=new TextEncoder();

export function createGuestProjectsStore({
  validateTrack=()=>true,onResetStudies=()=>{},onExpire=()=>{},
  maxBytes=GUEST_CACHE_BYTES-GUEST_TERRAIN_CACHE_BYTES-GUEST_PROCESSED_DISPLAY_BYTES,now=Date.now,schedule=setTimeout,cancel=clearTimeout,
}={}){
  // A store belongs to one live document, never a cookie, browser database,
  // network endpoint, or a session ID. A fresh document always starts empty.
  let revision=0,expiresAt=now()+inactivityMs,expired=false,timer;
  const records=new Map(),studyIds=new Map();
  const totalBytes=()=>[...records.values()].reduce((sum,item)=>sum+item.bytes,0);
  function ensureBudget(bytes,existing){
    if(totalBytes()-(existing?.bytes||0)+bytes>maxBytes)throw new Error('This tab’s temporary project is full. Export or delete something first.');
  }
  const publicItem=({gpx:_gpx,bytes:_bytes,...item})=>structuredClone(item);
  const visibleItems=()=>[...records.values()].map(publicItem).sort((a,b)=>a.name.localeCompare(b.name));
  function arm(){
    cancel(timer);
    timer=schedule(()=>{
      if(!expireIfNeeded())arm();
    },Math.max(1,expiresAt-now()));
    timer?.unref?.();
  }
  function expireIfNeeded(){
    if(!expired&&now()>=expiresAt){
      expired=true;cancel(timer);records.clear();studyIds.clear();revision++;
      onExpire();
    }
    return expired;
  }
  function activity(){
    if(expireIfNeeded())return false;
    expiresAt=now()+inactivityMs;
    return true;
  }
  arm();
  function request(action,body={}){
    if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('Invalid temporary project request.');
    expireIfNeeded();
    if(action==='start'){
      if(!expired)return {ok:true};
      onResetStudies();
      expired=false;expiresAt=now()+inactivityMs;arm();
      return {ok:true};
    }
    if(action==='list')return {expired,expiresAt,usedBytes:totalBytes(),limitBytes:GUEST_CACHE_BYTES,activeId:folderId,defaultId:folderId,projects:[{
      id:folderId,name:'Default',isDefault:true,removalToken:String(revision),
    }],items:visibleItems()};
    if(expired)throw new Error('This temporary project expired. Start a new one from Projects.');
    if(action==='reset'){
      if(body.id!==folderId||body.confirm!==true||body.token!==String(revision))
        throw new Error('This folder changed. Review its current contents before clearing it.');
      if(studyIds.size)onResetStudies();
      records.clear();studyIds.clear();revision++;return {ok:true,reset:true};
    }
    const {id,kind}=body,existing=idOk(id)?records.get(id):null;
    if(action==='get'){
      if(!existing)throw new Error('Temporary saved item not found.');
      const {bytes:_bytes,...item}=existing;return {item:structuredClone(item)};
    }
    if(action==='rename-study'){
      if(existing?.kind!=='study')throw new Error('Temporary study not found.');
      if(body.expectedUpdated!==existing.updated)throw new Error('The study changed. Reopen it before saving.');
      const name=visibleText(body.name,160);
      if(!name)throw new Error('Enter a study name up to 160 characters.');
      const bytes=existing.bytes+2*(name.length-existing.name.length);
      ensureBudget(bytes,existing);
      const item={...existing,name,bytes,updated:++revision};
      records.set(id,item);
      return {item:publicItem(item)};
    }
    if(action==='remove'){
      if(!existing)throw new Error('Temporary saved item not found.');
      if(existing.kind==='study')throw new Error('Clear Default to discard its temporary studies.');
      if(body.confirm!==true||body.expectedUpdated!==existing.updated)throw new Error('Confirm the current item before deleting.');
      records.delete(id);revision++;return {ok:true};
    }
    if(action!=='save')throw new Error('Unknown temporary project action.');
    const notes=visibleText(body.notes??'',1000),name=visibleText(body.name,120);
    if(!name||notes===null||!['route','waypoint'].includes(kind))throw new Error('Enter a name and valid details.');
    if(id!==undefined&&(!existing||existing.kind!==kind))throw new Error('Temporary saved item not found.');
    if(existing&&body.expectedUpdated!==existing.updated)throw new Error('The item changed. Reopen it before saving.');
    if(!existing&&records.size>=MAX_GUEST_ITEMS)throw new Error('You can keep up to '+MAX_GUEST_ITEMS+' temporary items in this tab.');
    let data,bytes=0;
    if(kind==='waypoint'){
      if(!validPoint(body.point))throw new Error('Choose a valid waypoint coordinate.');
      data={point:[...body.point]};
    }else{
      const gpx=body.gpx??existing?.gpx;
      if(typeof gpx!=='string'||!gpx||gpx.length>MAX_PROJECT_IMPORT_BYTES||/<!\s*(?:DOCTYPE|ENTITY)/i.test(gpx))
        throw new Error('Choose a valid GPX track no larger than 25 MB.');
      bytes=encoder.encode(gpx).byteLength;
      if(bytes>MAX_PROJECT_IMPORT_BYTES)throw new Error('Choose a valid GPX track no larger than 25 MB.');
      if(gpx!==existing?.gpx)validateTrack(gpx);
      bytes*=2; // JavaScript can store two bytes per UTF-16 code unit.
      data={gpx};
    }
    bytes+=2*(name.length+notes.length)+256;
    ensureBudget(bytes,existing);
    const item={id:existing?.id||crypto.randomUUID(),projectId:folderId,kind,name,notes,updated:++revision,bytes,...data};
    records.set(item.id,item);
    return {item:publicItem(item)};
  }
  return {request,items(){expireIfNeeded();return visibleItems();},activity,expireIfNeeded,dispose(){cancel(timer);},updateStudy(caseId,title,bytes){
    if(expireIfNeeded())throw new Error('This temporary project expired. Start a new one from Projects.');
    const name=visibleText(title,160);
    if(!name||typeof caseId!=='string'||!/^[a-z0-9-]{1,100}$/.test(caseId)||!Number.isSafeInteger(bytes)||bytes<0)
      throw new Error('Invalid temporary route study.');
    const existing=records.get(studyIds.get(caseId));
    bytes+=256+2*name.length;
    ensureBudget(bytes,existing);
    const item={id:existing?.id||crypto.randomUUID(),projectId:folderId,kind:'study',caseId,name,updated:++revision,bytes};
    records.set(item.id,item);studyIds.set(caseId,item.id);
    return {item:publicItem(item)};
  },respond(message){
    if(!idOk(message?.id)||!actions.has(message.action))return null;
    try{return {id:message.id,result:request(message.action,message.body)};}
    catch(error){return {id:message.id,error:error.message};}
  }};
}

export function createGuestProjectsClient({send,listen,timeoutMs=5000}){
  const pending=new Map();
  listen(message=>{
    const context=pending.get(message?.id);
    if(!context)return;
    pending.delete(message.id);clearTimeout(context.timer);
    if(typeof message.error==='string')context.reject(new Error(message.error));
    else context.resolve(message.result);
  });
  return {request(action,body={}){
    if(!actions.has(action))return Promise.reject(new Error('Unknown temporary project action.'));
    const id=crypto.randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        pending.delete(id);reject(new Error('Could not reach the temporary project in this tab.'));
      },timeoutMs);
      pending.set(id,{resolve,reject,timer});
      try{send({id,action,body});}
      catch(error){pending.delete(id);clearTimeout(timer);reject(error);}
    });
  }};
}
