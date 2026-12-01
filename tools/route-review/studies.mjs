import { reviewPath } from './urls.mjs';

export function parseStudyCoordinate(text) {
  const values=String(text).trim().replaceAll('−','-').split(/[\s,]+/).filter(Boolean).map(Number);
  if(values.length!==2||!values.every(Number.isFinite)||Math.abs(values[0])>=85.051129||Math.abs(values[1])>180)
    throw new Error('Use latitude, longitude in decimal degrees, for example −28.28, 152.69');
  return [values[1],values[0]];
}

// The editor talks only to a study-job API. Acquisition/provider details remain
// behind it; the same editor runs inside QTopo and in the development harness.
export function createStudyEditor({onReady,getCentre,onCoverageJobs=async()=>{},onCoverageReady=async()=>{}}) {
  const $=id=>document.getElementById(id),dialog=$('study-dialog');
  let timer,busy=false,pending=null,enabled=false,refreshing=null,refreshAgain=false;
  async function api(url,body) {
    const response=await fetch(reviewPath(url),body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    if(!response.ok)throw new Error(result.message||result.error||`Study request failed (${response.status})`);
    return result;
  }
  const setError=message=>{$('study-error').textContent=message;$('study-error').hidden=!message;};
  function mode() {
    const recording=$('study-kind').value==='recording';
    $('study-gpx-fields').hidden=!recording;$('study-endpoint-fields').hidden=recording;
    $('study-gpx').required=recording;
    for(const id of ['study-start','study-end'])$(id).required=!recording;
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
          else {await onReady(job.caseId||job.id);dialog.close();}
        }
        else {await api(`/api/studies/${job.id}/retry`,{});if(job.mode!=='coverage')pending=job.id;await refresh();}
      }catch(error){setError(error.message);}finally{button.disabled=false;}};
      item.append(button);
    }
    return item;
  }
  async function refreshNow() {
    clearTimeout(timer);
    try {
      const result=await api('/api/studies');enabled=result.enabled;
      $('study-job-error').textContent='';
      $('new-study').disabled=!enabled;
      if(!enabled)return;
      const jobs=result.jobs||[],active=jobs.filter(j=>j.state==='queued'||j.state==='running');
      $('study-job-list').replaceChildren(...jobs.slice().reverse().map(show));
      $('study-jobs').hidden=!jobs.length;
      $('study-job-count').textContent=active.length?` · ${active.length} preparing`:'';
      $('study-fetch-help').textContent=result.fetchingConfigured
        ?'Terrain is downloaded automatically when needed. The connected fetcher supports QLD and NSW; existing prepared terrain can also be reused.'
        :'Downloaded terrain can be reused. The shared fetcher is not connected to this viewer yet.';
      try{await onCoverageJobs(jobs);}catch(error){$('study-job-error').textContent=error.message;}
      const ready=pending&&jobs.find(j=>j.id===pending&&j.state==='ready'&&j.mode!=='coverage');
      if(ready){pending=null;await onReady(ready.caseId||ready.id);dialog.close();}
      timer=setTimeout(refresh,active.length?1000:10000);
    }catch(error){$('study-job-error').textContent=error.message;$('study-jobs').hidden=false;timer=setTimeout(refresh,10000);}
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
  $('new-study').onclick=()=>{setError('');dialog.showModal();mode();};
  $('close-study').onclick=()=>dialog.close();
  $('study-kind').onchange=mode;
  $('study-gpx').onchange=()=>{
    const file=$('study-gpx').files[0];
    if(file&&!$('study-title').value)$('study-title').value=file.name.replace(/\.gpx$/i,'').replaceAll('_',' ');
  };
  for(const which of ['start','end'])$(`study-${which}-centre`).onclick=()=>{
    const centre=getCentre();$(`study-${which}`).value=`${centre.lat.toFixed(6)}, ${centre.lng.toFixed(6)}`;
  };
  $('study-form').onsubmit=async event=>{
    event.preventDefault();if(busy||!enabled)return;busy=true;setError('');$('create-study').disabled=true;
    try {
      const body={title:$('study-title').value.trim(),marginMetres:Number($('study-margin').value)};
      if($('study-kind').value==='recording') {
        const file=$('study-gpx').files[0];if(!file)throw new Error('Choose a GPX file');
        if(file.size>24*1024**2)throw new Error('GPX files can be up to 24 MiB');
        body.gpx=await file.text();
      } else body.endpoints={start:parseStudyCoordinate($('study-start').value),end:parseStudyCoordinate($('study-end').value)};
      const created=await api('/api/studies',body);pending=created.id||created.job?.id;
      dialog.close();$('study-jobs').open=true;await refresh();
    }catch(error){setError(error.message);}finally{busy=false;$('create-study').disabled=false;}
  };
  return {start:refresh,prepareCoverage:body=>coverageRequest('/api/studies/coverage',body),retryCoverage:id=>coverageRequest(`/api/studies/${id}/retry`,{})};
}
