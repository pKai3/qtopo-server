import { reviewPath } from './urls.mjs';
import { editDraft, draftLabel, draftRequest } from './study-draft.mjs';

export function parseStudyCoordinate(text) {
  const values=String(text).trim().replaceAll('−','-').split(/[\s,]+/).filter(Boolean).map(Number);
  if(values.length!==2||!values.every(Number.isFinite)||Math.abs(values[0])>=85.051129||Math.abs(values[1])>180)
    throw new Error('Use latitude, longitude in decimal degrees, for example −28.28, 152.69');
  return [values[1],values[0]];
}

export function createStudyEditor({onReady,onCoverageJobs=async()=>{},onCoverageReady=async()=>{},
  onLibraryChange=async()=>{},onDraftStart=async()=>{},onDraftEnd=async()=>{},onDraftChange=()=>{}}) {
  const $=id=>document.getElementById(id),panel=$('study-editor');
  let timer,busy=false,pending=null,enabled=false,refreshing=null,refreshAgain=false,active=false;
  let points=[],history=[],pickIndex=null,searchResult=null,librarySignature;
  async function api(url,body) {
    const response=await fetch(reviewPath(url),body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    if(!response.ok)throw new Error(result.message||result.error||`Study request failed (${response.status})`);
    return result;
  }
  const setError=message=>{$('study-error').textContent=message;$('study-error').hidden=!message;};
  function jobError(message){$('study-job-error').textContent=message;$('study-jobs').hidden=false;$('study-jobs').open=true;}
  const isRecording=()=>$('study-kind').value==='recording';
  function renderDraft() {
    const recording=isRecording();
    $('study-gpx-fields').hidden=!recording;$('study-endpoint-fields').hidden=recording;
    $('study-gpx').required=recording;
    $('create-study').disabled=busy||!enabled||(!recording&&points.length<2);
    $('undo-study-point').disabled=!history.length;
    $('study-pick-help').textContent=pickIndex!==null?`Click to replace ${draftLabel(pickIndex,points.length)}.`
      :points.length===0?'Click the map for start A.':points.length===1?'Now click an end B.':'Keep clicking to extend B; previous endpoints become required stops. Drag a marker to adjust it.';
    $('study-use-search').hidden=!searchResult;
    $('study-use-search').textContent=pickIndex!==null?'Use search result for this point':'Add search result as next point';
    $('study-start').value=points.length?`${points[0][1].toFixed(6)}, ${points[0][0].toFixed(6)}`:'';
    $('study-end').value=points.length>1?`${points.at(-1)[1].toFixed(6)}, ${points.at(-1)[0].toFixed(6)}`:'';
    $('study-points').replaceChildren(...points.map((point,index)=>{
      const row=document.createElement('li'),pick=document.createElement('button'),remove=document.createElement('button');
      pick.type=remove.type='button';pick.className='study-point';remove.className='text-button danger';
      pick.textContent=`${draftLabel(index,points.length)} · ${point[1].toFixed(5)}, ${point[0].toFixed(5)}`;
      pick.setAttribute('aria-pressed',String(index===pickIndex));pick.setAttribute('aria-label',`Move route point ${draftLabel(index,points.length)} on map`);
      pick.onclick=()=>{pickIndex=index;renderDraft();};remove.textContent='×';remove.setAttribute('aria-label',`Remove route point ${draftLabel(index,points.length)}`);
      remove.onclick=()=>edit({type:'remove',index});row.append(pick,remove);return row;
    }));
    if(active)onDraftChange(recording?[]:points,{picking:!recording,pickIndex});
  }
  function edit(change) {
    if(!active||busy||isRecording())return;
    try{
      const next=editDraft(points,change);history.push(points);if(history.length>30)history.shift();
      points=next;pickIndex=null;setError('');renderDraft();
    }catch(e){setError(e.message);}
  }
  function pick(point) {if(!active)return false;if(!isRecording())edit(pickIndex===null?{type:'append',point}:{type:'move',index:pickIndex,point});return true;}
  async function close() {
    if(!active)return;
    active=false;panel.hidden=true;await onDraftEnd();$('new-study').disabled=!enabled;
  }
  async function removeCase(id) {
    await api('/api/studies/delete',{caseId:id});
    if(pending===id)pending=null;
    librarySignature=undefined;
    await refresh();
    $('deleted-studies').open=true;
  }
  function show(job) {
    const item=document.createElement('div'),title=document.createElement('strong'),status=document.createElement('p');
    item.className='study-job';item.dataset.jobId=job.id;item.dataset.state=job.state;
    title.textContent=`${job.title}${job.mode==='coverage'?' · terrain expansion':''}`;status.textContent=job.message||job.state;status.className='fine';item.append(title,status);
    if(job.state==='running'||job.state==='queued') {
      const bar=document.createElement('progress');bar.setAttribute('aria-label',`${job.title} terrain preparation`);
      if(job.total&&Number.isFinite(job.completed)){bar.max=job.total;bar.value=job.completed;}
      item.append(bar);
      if(job.downloadedBytes){const bytes=document.createElement('small');bytes.textContent=`${(job.downloadedBytes/1024**2).toFixed(1)} MiB downloaded`;item.append(bytes);}
    }
    if(job.state==='ready'||job.state==='error') {
      const button=document.createElement('button');button.className='text-button';button.textContent=job.state==='ready'?(job.mode==='coverage'?'Refresh terrain':'Open study ↗'):'Retry preparation';
      button.onclick=async()=>{button.disabled=true;try{
        if(job.state==='ready'){
          if(job.mode==='coverage')await onCoverageReady(job);
          else {await close();await onReady(job.caseId||job.id);}
        } else {await api(`/api/studies/${job.id}/retry`,{});if(job.mode!=='coverage')pending=job.id;await refresh();}
      }catch(error){jobError(error.message);}finally{button.disabled=false;}};
      item.append(button);
    }
    if(job.mode!=='coverage'){
      const remove=document.createElement('button');remove.className='text-button danger';remove.textContent='Delete study';remove.setAttribute('aria-label',`Delete study ${job.title}`);
      remove.onclick=async()=>{remove.disabled=true;try{await removeCase(job.caseId||job.id);}catch(e){jobError(e.message);remove.disabled=false;}};
      item.append(remove);
    }
    return item;
  }
  function showDeleted(item) {
    const row=document.createElement('div'),name=document.createElement('span'),restore=document.createElement('button');
    row.className='deleted-study';name.textContent=item.title;restore.className='text-button';restore.textContent='Restore';restore.setAttribute('aria-label',`Restore study ${item.title}`);
    restore.onclick=async()=>{restore.disabled=true;try{
      await api('/api/studies/restore',{caseId:item.id});librarySignature=undefined;await refresh();await onLibraryChange({preferredId:item.id});
    }catch(e){jobError(e.message);restore.disabled=false;}};
    row.append(name,restore);return row;
  }
  async function refreshNow() {
    clearTimeout(timer);
    try {
      const result=await api('/api/studies');enabled=result.enabled;
      $('study-job-error').textContent='';$('new-study').disabled=!enabled||active;
      if(!enabled)return;
      const jobs=result.jobs||[],running=jobs.filter(j=>j.state==='queued'||j.state==='running'),deleted=result.deletedStudies||[];
      $('study-job-list').replaceChildren(...jobs.slice().reverse().map(show));$('study-jobs').hidden=!jobs.length;
      $('study-job-count').textContent=running.length?` · ${running.length} preparing`:'';
      $('deleted-studies').hidden=!deleted.length;$('deleted-study-list').replaceChildren(...deleted.map(showDeleted));
      $('study-fetch-help').textContent=result.fetchingConfigured
        ?'Terrain and mapped water download automatically when needed. QLD and NSW are connected; existing prepared terrain can also be reused.'
        :'Downloaded terrain can be reused. The shared fetcher is not connected to this viewer yet.';
      const signature=JSON.stringify(deleted);
      if(signature!==librarySignature){librarySignature=signature;await onLibraryChange();}
      try{await onCoverageJobs(jobs);}catch(error){jobError(error.message);}
      const ready=pending&&jobs.find(j=>j.id===pending&&j.state==='ready'&&j.mode!=='coverage');
      if(ready){pending=null;if(!active)await onReady(ready.caseId||ready.id);}
      timer=setTimeout(refresh,running.length?1000:10000);
    }catch(error){jobError(error.message);timer=setTimeout(refresh,10000);}
  }
  async function refresh() {
    if(refreshing){refreshAgain=true;return refreshing;}
    refreshing=refreshNow();
    try{await refreshing;}finally{refreshing=null;if(refreshAgain){refreshAgain=false;clearTimeout(timer);timer=setTimeout(refresh,0);}}
  }
  async function coverageRequest(url,body) {
    const result=await api(url,body);
    clearTimeout(timer);timer=setTimeout(refresh,0);
    return result;
  }
  async function open() {
    if(active||!enabled)return;
    active=true;points=[];history=[];pickIndex=null;setError('');$('study-form').reset();
    panel.hidden=false;$('new-study').disabled=true;
    try{await onDraftStart();renderDraft();$('study-title').focus();}catch(e){setError(e.message);}
  }
  $('new-study').onclick=open;
  $('close-study').onclick=()=>close();
  $('study-kind').onchange=()=>{pickIndex=null;renderDraft();};
  $('study-gpx').onchange=()=>{const file=$('study-gpx').files[0];if(file&&!$('study-title').value)$('study-title').value=file.name.replace(/\.gpx$/i,'').replaceAll('_',' ');};
  $('undo-study-point').onclick=()=>{if(history.length){points=history.pop();pickIndex=null;setError('');renderDraft();}};
  $('study-append').onclick=()=>{pickIndex=null;renderDraft();};
  $('study-use-search').onclick=()=>{if(searchResult)pick(searchResult.center);};
  for(const which of ['start','end'])$(`study-${which}`).onchange=e=>{
    try{
      const point=parseStudyCoordinate(e.target.value);
      if(which==='end'&&!points.length)throw new Error('Choose start A first.');
      edit(points.length<(which==='start'?1:2)?{type:'append',point}:{type:'move',index:which==='start'?0:points.length-1,point});
    }catch(e){setError(e.message);}
  };
  $('study-form').onsubmit=async event=>{
    event.preventDefault();if(busy||!enabled)return;busy=true;setError('');$('create-study').disabled=true;
    try {
      const body={title:$('study-title').value.trim(),marginMetres:Number($('study-margin').value)};
      if(isRecording()) {
        const file=$('study-gpx').files[0];if(!file)throw new Error('Choose a GPX file');
        if(file.size>24*1024**2)throw new Error('GPX files can be up to 24 MiB');
        body.gpx=await file.text();
      } else Object.assign(body,draftRequest(points));
      const created=await api('/api/studies',body);pending=created.id||created.job?.id;
      await close();$('study-jobs').open=true;await refresh();
    }catch(error){setError(error.message);}finally{busy=false;renderDraft();}
  };
  return {start:refresh,open,get active(){return active;},pick,move:(index,point)=>edit({type:'move',index,point}),close,
    chooseSearch:result=>{searchResult=result;if(active)renderDraft();},deleteCase:removeCase,
    prepareCoverage:body=>coverageRequest('/api/studies/coverage',body),retryCoverage:id=>coverageRequest(`/api/studies/${id}/retry`,{})};
}
