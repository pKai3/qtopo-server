const endpoint='/routing/api/studies';
const pending=new Map();
const accountHeader=username=>username?{'X-QTopo-Account':username}:{};

export function latestPreparationByStudy(jobs){
  const latest=new Map(),time=job=>Date.parse(job.mode==='coverage'?job.createdAt:(job.updatedAt||job.createdAt))||0;
  for(const job of jobs||[]){
    const id=job?.caseId||job?.id;
    if(typeof id!=='string'||!id)continue;
    const prior=latest.get(id);
    if(!prior||time(job)>=time(prior))latest.set(id,job);
  }
  return latest;
}

// The routing endpoint authorizes jobs by private owner or administrator.
// Never enumerate from this result in Account; attach status only to rows
// independently authorized by the corresponding Account endpoint.
export function readStudyPreparations(username){
  if(pending.has(username))return pending.get(username);
  const result=fetch(endpoint,{cache:'no-store',headers:accountHeader(username)})
    .then(response=>response.ok?response.json():null).then(data=>latestPreparationByStudy(data?.jobs))
    .catch(()=>new Map()).finally(()=>pending.delete(username));
  pending.set(username,result);
  return result;
}
export function currentPreparationActive(job){
  return ['queued','running'].includes(job?.state)||Object.values(job?.display||{}).some(layer=>['queued','running'].includes(layer?.state));
}
export function studyPreparationFailure(job,study={}){
  if(study.state==='released')return null;
  const displayFailed=Object.values(job?.display||{}).some(layer=>layer?.state==='error');
  if((job?.state??study.state)!=='error'&&!displayFailed)return null;
  const label=job?.state!=='error'&&displayFailed?'Map display preparation failed'
    :job?.refreshSources?'Basemap refresh failed':job?.mode==='coverage'?'Terrain expansion failed':'Terrain preparation failed';
  const detail=job?.state!=='error'&&displayFailed?'The routing grid is available. Retry preparation to rebuild the map display.'
    :String(job?.message||study.message||'');
  const message=/basemap area exceeds \d+ coverage cells/i.test(detail)
    ?'Terrain area is too large for basemap feature checks. Use a smaller terrain box.'
    :detail.replace('Canadian basemap water validation failed','Basemap feature validation failed');
  return {label,message,jobId:job?.id};
}
export function preparationBadge(failure,doc=document){
  const badge=doc.createElement('small');
  badge.className='study-preparation-failed';
  badge.textContent=failure.label;
  if(failure.message)badge.title=failure.message;
  return badge;
}
export async function retryStudyPreparation(jobId,username){
  const result=await fetch(endpoint+'/'+encodeURIComponent(jobId)+'/retry',{
    method:'POST',headers:{'Content-Type':'application/json',...accountHeader(username)},body:'{}',
  });
  const data=await result.json();
  if(!result.ok)throw new Error(data.error||data.message||'Could not retry terrain preparation.');
  return data;
}
