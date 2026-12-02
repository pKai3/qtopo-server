import { reviewPath } from './urls.mjs';
import { editDraft, draftLabel, draftRequest } from './study-draft.mjs';

export function parseStudyCoordinate(text) {
  const values=String(text).trim().replaceAll('−','-').split(/[\s,]+/).filter(Boolean).map(Number);
  if(values.length!==2||!values.every(Number.isFinite)||Math.abs(values[0])>=85.051129||Math.abs(values[1])>180)
    throw new Error('Use latitude, longitude in decimal degrees, for example −28.28, 152.69');
  return [values[1],values[0]];
}

export function studyProgress(job) {
  const measurable=Number.isFinite(job.completed)&&job.total>0&&['download','water'].includes(job.phase);
  const percent=measurable&&job.state!=='error'?Math.min(100,Math.floor(100*job.completed/job.total)):null;
  const label=job.state==='error'?job.message||'Preparation failed':job.phase==='download'?'Downloading terrain':job.phase==='water'?'Downloading water':job.message||job.state;
  const detail=[measurable?`${job.completed}/${job.total} ${job.phase==='water'?'layers checked':'chunks checked'}`:null,
    job.activeDownloads?`${job.activeDownloads}${job.downloadWorkers?`/${job.downloadWorkers}`:''} active`:null,job.downloadedBytes?`${(job.downloadedBytes/1024**2).toFixed(1)} MiB transferred`:null,
    job.reused?`${job.reused} reused`:null,job.missingChunks?`${job.missingChunks} without DEM coverage`:null,job.retries?`${job.retries} retries`:null].filter(Boolean).join(' · ');
  return {percent,label:percent===null?label:`${label} · ${percent}%`,detail};
}

export function createStudyEditor({onReady,onCoverageJobs=async()=>{},onCoverageReady=async()=>{},
  onPreparation=()=>{},onLibraryChange=async()=>{},onDraftStart=async()=>{},onDraftEnd=async()=>{},onDraftChange=()=>{}}) {
  const $=id=>document.getElementById(id),panel=$('study-editor');
  let timer,busy=false,pending=null,enabled=false,refreshing=null,refreshAgain=false,active=false,preparing=false,editingId=null;
  let points=[],gpxPoints=[],gpxParts=[],history=[],pickIndex=null,searchResult=null,librarySignature,gpxRevision=0;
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
    const preview=recording?gpxPoints:points,margin=Number($('study-margin').value);
    if(preview.length>1){const b=preview.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[180,90,-180,-90]);
      const width=(b[2]-b[0])*111195*Math.cos((b[1]+b[3])/2*Math.PI/180)+2*margin,height=(b[3]-b[1])*111195+2*margin;
      $('study-footprint').textContent=`Terrain footprint: ${(width/1000).toFixed(1)} × ${(height/1000).toFixed(1)} km · approximately ${(width*height/1e6).toFixed(1)} km² including the margin.`;
    }else $('study-footprint').textContent='';
    $('create-study').disabled=busy||!enabled||(recording?gpxPoints.length<2:points.length<2);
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
    if(active)onDraftChange(recording?gpxPoints:points,{picking:!recording,pickIndex,recording,parts:recording?gpxParts:null});
  }
  function edit(change) {
    if(!active||busy||isRecording())return;
    try{
      const next=editDraft(points,change);history.push(points);if(history.length>30)history.shift();
      points=next;pickIndex=null;setError('');renderDraft();
    }catch(e){setError(e.message);}
  }
  function pick(point) {if(!active)return false;if(!isRecording())edit(pickIndex===null?{type:'append',point}:{type:'move',index:pickIndex,point});return true;}
  async function close({job}={}) {
    if(!active&&!preparing)return;
    active=false;gpxRevision++;panel.hidden=true;preparing=!!job;
    await onDraftEnd({preparing});
    if(job)onPreparation(job);else onPreparation(null);$('new-study').disabled=!enabled;
  }
  async function removeCase(id) {
    await api('/api/studies/delete',{caseId:id});
    if(pending===id){pending=null;await close();}
    librarySignature=undefined;
    await refresh();
    $('deleted-studies').open=true;
  }
  function show(job) {
    const item=document.createElement('div'),title=document.createElement('strong'),status=document.createElement('p');
    item.className='study-job';item.dataset.jobId=job.id;item.dataset.state=job.state;
    const progress=studyProgress(job);
    title.textContent=`${job.title}${job.mode==='coverage'?' · terrain expansion':''}`;status.textContent=progress.label;status.className='fine';item.append(title,status);
    if(job.state==='running'||job.state==='queued') {
      const bar=document.createElement('progress');bar.setAttribute('aria-label',`${job.title} terrain preparation`);
      if(progress.percent!==null){bar.max=100;bar.value=progress.percent;}
      item.append(bar);
      if(progress.detail){const detail=document.createElement('small');detail.textContent=progress.detail;item.append(detail);}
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
      if(job.state==='error'&&job.kind==='endpoints') {
        const edit=document.createElement('button');edit.className='text-button';edit.textContent='Edit points / margin';
        edit.onclick=async()=>{edit.disabled=true;try{
          if(active)throw new Error('Close the current draft before editing this study.');
          await open(await api(`/api/studies/${job.id}/draft`),job.id);
        }catch(e){jobError(e.message);}finally{edit.disabled=false;}};item.append(edit);
      }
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
      if(preparing)onPreparation(jobs.find(j=>j.id===pending)||null);
      const ready=pending&&jobs.find(j=>j.id===pending&&j.state==='ready'&&j.mode!=='coverage');
      if(ready){pending=null;if(!active){preparing=false;onPreparation(null);await onDraftEnd({restore:false});await onReady(ready.caseId||ready.id);}}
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
  async function open(request=null,id=null) {
    if(active||!enabled)return;
    if(preparing){preparing=false;onPreparation(null);await onDraftEnd({restore:false});}
    active=true;gpxRevision++;points=[];gpxPoints=[];gpxParts=[];history=[];pickIndex=null;editingId=id;setError('');$('study-form').reset();
    if(request) {
      $('study-kind').value='endpoints';$('study-title').value=request.title;$('study-margin').value=request.marginMetres;
      points=[request.endpoints.start,...request.waypoints,request.endpoints.end].map(p=>[...p]);
    }
    $('create-study').textContent=editingId?'Save and retry':'Create study';
    $('study-kind').disabled=!!editingId;
    panel.hidden=false;$('new-study').disabled=true;
    try{await onDraftStart();renderDraft();if(request)onDraftChange(points,{picking:true,fit:true});$('study-title').focus();}catch(e){setError(e.message);}
  }
  $('new-study').onclick=()=>open();
  $('close-study').onclick=()=>close();
  $('study-margin').onchange=renderDraft;
  $('study-kind').onchange=()=>{pickIndex=null;renderDraft();};
  $('study-gpx').onchange=async()=>{
    const file=$('study-gpx').files[0],revision=++gpxRevision;gpxParts=[];gpxPoints=[];
    renderDraft();
    if(file&&!$('study-title').value)$('study-title').value=file.name.replace(/\.gpx$/i,'').replaceAll('_',' ');
    try{
      if(file){
        if(file.size>24*1024**2)throw new Error('GPX files can be up to 24 MiB');
        const text=await file.text();if(revision!==gpxRevision||!active)return;
        const xml=new DOMParser().parseFromString(text,'application/xml');
        if(xml.querySelector('parsererror')||xml.documentElement.localName!=='gpx'||/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error('Invalid GPX file');
        let groups=[...xml.getElementsByTagNameNS('*','trkseg')],tag='trkpt';
        if(!groups.length){groups=[...xml.getElementsByTagNameNS('*','rte')];tag='rtept';}
        gpxParts=groups.map(group=>[...group.getElementsByTagNameNS('*',tag)].map(node=>[Number(node.getAttribute('lon')??NaN),Number(node.getAttribute('lat')??NaN)]));
        gpxPoints=gpxParts.flat();
        if(gpxPoints.length<2||gpxPoints.length>200000||gpxPoints.some(p=>!p.every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>=85.051129))throw new Error('GPX needs valid track or route coordinates');
        setError('');if(isRecording())onDraftChange(gpxPoints,{picking:false,recording:true,parts:gpxParts,fit:true});
      }
    }catch(e){gpxPoints=[];gpxParts=[];setError(e.message);}
    renderDraft();
  };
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
      const created=await api(editingId?`/api/studies/${editingId}/revise`:'/api/studies',body);pending=created.id||created.job?.id;
      await close({job:created.job||created});$('study-jobs').open=true;await refresh();
    }catch(error){setError(error.message);}finally{busy=false;renderDraft();}
  };
  return {start:refresh,open,get active(){return active;},get previewing(){return active||preparing;},pick,move:(index,point)=>edit({type:'move',index,point}),close,
    chooseSearch:result=>{searchResult=result;if(active)renderDraft();},deleteCase:removeCase,
    prepareCoverage:body=>coverageRequest('/api/studies/coverage',body),retryCoverage:id=>coverageRequest(`/api/studies/${id}/retry`,{})};
}
