import { reviewPath } from './urls.mjs';
import { editDraft, draftLabel, draftRequest } from './study-draft.mjs';
import { recordingParts } from './core.mjs';
import { automaticStudyBounds, includeRouteInBounds, validateStudyBounds, studyBoundsSize, followStudyPoints, studyEdgeOffsets } from './study-bounds.mjs';
import { studyElevationPlan, mapterhornCoverageURL, mapterhornCoverageSummary, studyCoverageLayers, coverageColor, regionalRoutingCoverage, fetchCoverageJSON } from './study-elevation.mjs';
import {MAX_GPX_IMPORT_BYTES,GPX_IMPORT_SIZE_ERROR} from './study-gpx.mjs';

// A direct account-study link is intentional. Last-used or first-study
// fallback is limited to the standalone terrain review.
export function initialRoutingStudy(cases,{mode,newStudy,integrated,savedCaseId,preferredId}={}) {
  if(mode==='map'||newStudy)return null;
  if(savedCaseId)return cases.find(c=>c.id===savedCaseId)||null;
  if(integrated)return null;
  return cases.find(c=>c.id===preferredId)||cases[0]||null;
}

// Group only cases explicitly classified for this session by the server.
export function draftRoutingStudyGroups(cases,{demoCaseIds=[],ownCaseIds=[],releasedStudies=[],projectGroups=[]}={},savedName=()=>undefined) {
  const demo=new Set(demoCaseIds),own=new Set(ownCaseIds),visible=new Set(cases.map(c=>c.id));
  const demos=cases.filter(c=>demo.has(c.id)).map(c=>({id:c.id,title:c.title}));
  const mine=[
    ...cases.filter(c=>own.has(c.id)&&!demo.has(c.id)).map(c=>({id:c.id,title:savedName(c.id)||c.title})),
    ...releasedStudies.filter(c=>!visible.has(c.id)).map(c=>({id:c.id,title:(savedName(c.id)||c.title)+' (prepare terrain)'})),
  ];
  const remaining=new Map(mine.map(study=>[study.id,study]));
  const folders=projectGroups.map(({name,caseIds})=>{
    const studies=caseIds.flatMap(id=>{
      const study=remaining.get(id);remaining.delete(id);return study?[study]:[];
    });
    return {label:'Project: '+name,studies};
  });
  return [{label:'Demo routes',studies:demos},...folders,{label:'My studies',studies:[...remaining.values()]}]
    .filter(group=>group.studies.length);
}

// The timeout also lets background tabs finish when animation frames are
// paused. On screen, two frames allow the loading indicator to paint first.
export function waitForStudyLoadingPaint(frame=globalThis.requestAnimationFrame?.bind(globalThis)) {
  if(typeof frame!=='function')return Promise.resolve();
  return new Promise(resolve=>{
    const timeout=setTimeout(resolve,100);
    frame(()=>frame(()=>{clearTimeout(timeout);resolve();}));
  });
}

export function parseStudyCoordinate(text) {
  const values=String(text).trim().replaceAll('−','-').split(/[\s,]+/).filter(Boolean).map(Number);
  if(values.length!==2||!values.every(Number.isFinite)||Math.abs(values[0])>=85.051129||Math.abs(values[1])>180)
    throw new Error('Use latitude, longitude in decimal degrees, for example −28.28, 152.69');
  return [values[1],values[0]];
}

// Acquisition workers report phases, measurements and diagnostic messages.
// The browser owns presentation so the same preparation has the same label
// regardless of how a provider downloaded or assembled its source data.
const studyStageLabels=new Map([
  ['queued','Waiting for terrain preparation…'],
  ['preparing','Preparing terrain…'],
  ['planning','Checking the study and cached terrain…'],
  ['discovery','Finding elevation data…'],
  ['probe','Checking elevation data…'],
  ['download','Downloading terrain'],
  ['processing','Processing elevation data'],
  ['water','Fetching basemap features'],
  ['water-processing','Checking basemap features…'],
  ['preparation','Preparing the routing grid…'],
  ['display','Routing ready · Preparing map display…'],
  ['ready','Terrain ready'],
  ['cancelled','Terrain preparation cancelled'],
  ['released','Terrain cache released'],
]);
function preparationError(message) {
  if(/basemap area exceeds \d+ coverage cells/i.test(message))return 'Terrain area is too large for basemap feature checks. Use a smaller terrain box.';
  return message.replace('Canadian basemap water validation failed','Basemap feature validation failed');
}
export function studyProgress(job) {
  const measurable=Number.isFinite(job.completed)&&job.total>0&&['download','water','processing'].includes(job.phase);
  const percent=measurable&&job.state!=='error'?Math.min(100,Math.floor(100*job.completed/job.total)):null;
  const localStage=job.phase==='request'||job.phase==='loading';
  const label=job.state==='error'?preparationError(job.message||'Preparation failed')
    :localStage&&job.message?job.message
    :studyStageLabels.get(job.phase)||studyStageLabels.get(job.state)||studyStageLabels.get('preparing');
  const unit=['tiles','layers','chunks','sources'].includes(job.unit)?job.unit:job.phase==='water'?'sources':'chunks';
  const detail=[measurable?`${job.completed}/${job.total} ${unit} ${job.phase==='processing'?'processed':'checked'}`:null,
    job.phase==='processing'&&job.processingWorkers?`${job.processingWorkers} processing workers`:null,
    job.activeDownloads?`${job.activeDownloads}${job.downloadWorkers?`/${job.downloadWorkers}`:''} active`:null,job.downloadedBytes?`${(job.downloadedBytes/1024**2).toFixed(1)} MiB transferred`:null,
    job.reusedBytes?`${(job.reusedBytes/1024**2).toFixed(1)} MiB from cache`:null,
    job.reused?`${job.reused} reused`:null,job.missingChunks?`${job.missingChunks} without DEM coverage`:null,job.retries?`${job.retries} retries`:null].filter(Boolean).join(' · ');
  return {percent,label:percent===null?label:`${label} · ${percent}%`,detail};
}

export function studyNeedsAttention(job) {
  return ['queued','running','error'].includes(job.state)
    ||Object.values(job.display||{}).some(item=>['queued','running','error'].includes(item?.state));
}

export function studyPreparationRows(jobs) {
  // A later ready job also supersedes earlier failed attempts. Determine the
  // latest before filtering by attention; revision history stays on disk.
  const key=job=>JSON.stringify([job.caseId,!!job.refreshSources]);
  const latest=new Map();
  for(const job of jobs)if(job.mode==='coverage'){
    const group=key(job),previous=latest.get(group);
    if(!previous||(job.createdAt||'')>=(previous.createdAt||''))latest.set(group,job);
  }
  return jobs.filter(job=>studyNeedsAttention(job)&&(job.mode!=='coverage'||latest.get(key(job))===job));
}

export function studyFetchHelp({supportedFetchProviders=[],fetchingConfigured}={}) {
  const connected=[];
  if(supportedFetchProviders.includes('qld'))connected.push('QLD');
  if(supportedFetchProviders.includes('nsw'))connected.push('NSW');
  if(supportedFetchProviders.includes('canada-mrdem-30'))connected.push('BC and Alberta (30 m terrain)');
  if(supportedFetchProviders.includes('mapterhorn'))return `Automatic uses ${connected.length?'regional terrain in '+connected.join(', ')+', then ':''}Mapterhorn worldwide. Basemap coverage varies by region.`;
  if(connected.length)return `Terrain and basemap data download automatically in ${connected.join(', ')}. Prepared terrain can also be reused.`;
  return fetchingConfigured?'Terrain and basemap data download automatically where supported. Prepared terrain can also be reused.'
    :'Prepared terrain can be reused. Automatic terrain downloads are not configured.';
}

export function estimatedStudySpacing(plannedSource,knownSpacing,retainedSource) {
  if(plannedSource==='canada-mrdem-30')return 30;
  if(retainedSource==='nsw-5m')retainedSource='nsw';
  if(['qld','nsw'].includes(plannedSource)&&plannedSource===retainedSource&&Number.isFinite(knownSpacing)&&knownSpacing>0)return knownSpacing;
  return null;
}

export function confirmStudyAction(dialog,{title,message,action,danger=false}) {
  if(!dialog||dialog.open)return Promise.resolve(false);
  dialog.querySelector('#study-confirmation-title').textContent=title;
  dialog.querySelector('#study-confirmation-message').textContent=message;
  dialog.querySelector('#study-confirmation-accept').textContent=action;
  dialog.toggleAttribute('data-danger',danger);
  dialog.returnValue='';
  return new Promise(resolve=>{
    const onKey=event=>{if(event.key==='Escape')event.stopPropagation();};
    dialog.addEventListener('keydown',onKey);
    dialog.addEventListener('close',()=>{
      dialog.removeEventListener('keydown',onKey);
      resolve(dialog.returnValue==='accept');
    },{once:true});
    dialog.showModal();
  });
}

export function createStudyEditor({onReady,confirmDelete=()=>false,confirmRefresh=()=>false,onCoverageJobs=async()=>{},onCoverageReady=async()=>{},
  onPreparation=()=>{},onLibraryChange=async()=>{},onDelete=()=>{},onDraftStart=async()=>{},onDraftEnd=async()=>{},onDraftChange=()=>{},onTerrainCoverage=()=>{},onEditArea=async()=>{}}) {
  const $=id=>document.getElementById(id),panel=$('study-editor');
  let timer,busy=false,pending=null,enabled=null,refreshing=null,refreshAgain=false,active=false,preparing=false,editingId=null;
  let points=[],gpxPoints=[],gpxParts=[],history=[],pickIndex=null,searchResult=null,librarySignature,gpxRevision=0;
  let elevationChoice='mapterhorn',elevationOptionsKey='',boundsMode='auto',customBounds=null,areaOffsets=null,areaContext=null,failedRecording=false,nativeSpacing=null,nativeSource=null,pendingArea=null,boundsInputError=false,studyKind='endpoints';
  const deletedIds=new Set(),removing=new Map();let pollRevision=0,selectionRevision=0,latestJobs=[],retryingCleanup=false,supportedFetchProviders=[];
  const preparationTokens=new Map();
  async function api(url,body) {
    const id=/^\/api\/studies\/(study-[a-f0-9-]{36})(?:\/|$)/.exec(url)?.[1];
    const token=preparationTokens.get(id);
    const headers={...(token?{'X-QTopo-Preparation':token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})};
    const response=await fetch(reviewPath(url),{cache:'no-store',headers,...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
    const result=await response.json();
    if(!response.ok)throw new Error(result.message||result.error||`Study request failed (${response.status})`);
    const issued=result?.preparationToken||preparationTokens.get(result?.caseId);
    if(issued&&result.id){preparationTokens.set(result.id,issued);delete result.preparationToken;}
    return result;
  }
  const setError=message=>{$('study-error').textContent=message;$('study-error').hidden=!message;};
  function jobError(message){$('study-job-error').textContent=message;$('study-jobs').hidden=false;$('study-jobs').open=true;}
  const isRecording=()=>studyKind==='recording';
  const previewPoints=()=>areaContext?.points||(isRecording()?gpxPoints:points);
  const requiredPoints=()=>areaContext?.requiredPoints||previewPoints();
  function selectedBounds() {
    if(boundsMode==='custom')return areaContext?followStudyPoints(customBounds,areaOffsets,requiredPoints()):includeRouteInBounds(customBounds,requiredPoints());
    return automaticStudyBounds(requiredPoints(),Number($('study-margin').value)||500);
  }
  function emitDraft({fit=false}={}) {
    if(active)onDraftChange(previewPoints(),{picking:!isRecording()&&!areaContext,areaOnly:!!areaContext,pickIndex,recording:isRecording(),
      parts:areaContext?.parts||(isRecording()?gpxParts:null),areaWaypoints:areaContext?.waypoints,areaEndpoints:areaContext?.endpoints,bounds:selectedBounds(),requiredPoints:requiredPoints(),boundsEditing:!busy,
      greyOutside:$('study-grey-outside').checked,fit});
  }
  function renderBounds() {
    const bounds=selectedBounds(),plan=renderElevationPlan(bounds),spacing=estimatedStudySpacing(plan.id,nativeSpacing,nativeSource),size=studyBoundsSize(bounds,spacing||1);
    $('create-study').disabled=busy||!enabled||boundsInputError||!$('study-dem-source').value||requiredPoints().length<2||preflightBlocked||preflightPending;
    $('study-bounds-mode').value=boundsMode;$('study-bounds-mode').disabled=busy;$('study-margin').disabled=boundsMode==='custom'||busy;
    $('study-reset-bounds').disabled=!bounds||busy;$('study-fit-bounds').disabled=!bounds;
    for(const [i,key]of ['west','south','east','north'].entries()){$(`study-bounds-${key}`).value=bounds?bounds[i].toFixed(6):'';$(`study-bounds-${key}`).disabled=!bounds||busy;}
    $('study-footprint').textContent=size?`${(size.width/1000).toFixed(2)} × ${(size.height/1000).toFixed(2)} km · ${(size.area/1e6).toFixed(2)} km². ${spacing?`Approximately ${(size.rawBytes/1024**2).toFixed(1)} MiB of uncompressed elevation at ${size.spacing} m spacing; download size varies.`:'Terrain spacing and download size will be checked during preparation.'}`:'';
    $('study-area-help').textContent=areaContext?'Drag route points or resize the proposed area, then apply. Point moves are saved after the terrain is ready; route settings and the original recording are kept.'
      :'Drag the sides or corners before downloading. The box keeps every route point and stop inside; custom bounds add no extra margin.';
  }
  let preflightKey='',preflightTimer,preflightAbort,preflightBlocked=false,preflightPending=false;
  function renderRoutingCoverage(bounds,plan) {
    const provider=active&&elevationChoice==='auto'&&['qld','nsw'].includes(plan?.id)?plan.id:null;
    const bbox=bounds?.map(n=>n.toFixed(7)).join(',');
    const route=provider&&bbox?requiredPoints():[];
    const sampleCount=Math.min(64,route.length);
    const anchors=Array.from({length:sampleCount},(_,i)=>route[Math.round(i*(route.length-1)/Math.max(1,sampleCount-1))]);
    const recording=isRecording()||!!areaContext?.parts?.length;
    const key=anchors.length>=2?JSON.stringify([provider,bbox,recording,anchors]):'';
    if(key===preflightKey)return;
    preflightKey=key;preflightBlocked=false;preflightPending=!!key;
    clearTimeout(preflightTimer);preflightAbort?.abort();preflightAbort=null;
    const status=$('study-routing-coverage');status.hidden=!key;status.classList?.toggle('warning',false);
    if(!key)return;
    status.textContent='Checking route points against published DEM coverage…';
    const controller=new AbortController();preflightAbort=controller;
    const lookup=async id=>{
      const response=await fetch(reviewPath('/api/terrain/regional-coverage')+'?'+new URLSearchParams({bounds:bbox,provider:id}),{signal:controller.signal});
      if(!response.ok)throw new Error('Coverage unavailable');
      return response.json();
    };
    preflightTimer=setTimeout(async()=>{
      try{
        let id=provider,singleSurvey=id==='qld';
        let data=await lookup(singleSurvey?'qld-routing':id);
        if(singleSurvey&&data.candidateCount===0&&plan.available.some(dataset=>dataset.id==='nsw')){
          id='nsw';singleSurvey=false;data=await lookup(id);
        }
        if(controller.signal.aborted)return;
        const shapes=singleSurvey?data.footprints:data.map?.features.map(feature=>feature.geometry.coordinates);
        if(!Array.isArray(shapes))throw new Error('Coverage unavailable');
        // An intersecting record can be unplugged from its pixels or touch just
        // the edge of the requested extent. Only a confirmed empty catalogue
        // is a hard stop; a boundary warning never claims pixel-level certainty.
        const result=singleSurvey&&data.candidateCount>0&&!shapes.length?
          {blocked:false,warning:true,message:'No usable Queensland 1 m footprint within the terrain area. Try Mapterhorn.'}:
          regionalRoutingCoverage(shapes,anchors,{recording,singleSurvey});
        preflightBlocked=result.blocked;
        status.classList?.toggle('warning',!!(result.blocked||result.warning));
        status.textContent=result.message;
      }catch{
        if(!controller.signal.aborted)status.textContent='Could not check published coverage. Preparation can still check the DEM.';
      }finally{
        if(!controller.signal.aborted){preflightPending=false;$('create-study').disabled=busy||!enabled||boundsInputError||preflightBlocked||(!isRecording()&&!areaContext&&!coordinateInputsValid());}
      }
    },250);
  }
  let coverageTimer,coverageAbort,coverageKey='',coverageBounds=null,coverageProvider=null,coverageLayerKey='',coverageMap=null,coverageMapLayer=null;
  const coverageVisibility=$('study-coverage-visible'),coveragePicker=$('study-coverage-layer');
  const drawCoverage=()=>onTerrainCoverage(coverageVisibility.checked?coverageMap:null);
  coverageVisibility.onchange=drawCoverage;
  function renderTerrainCoverage(bounds,provider,{retry=false}={}) {
    const box=$('study-mapterhorn-preview'),status=$('study-mapterhorn-coverage-status'),
      list=$('study-mapterhorn-coverage-sources'),grid=$('study-mapterhorn-coverage-grid'),retryButton=$('study-mapterhorn-coverage-retry');
    const bbox=bounds?.map(value=>value.toFixed(6)).join(',')||'';
    const choices=studyCoverageLayers(bounds,provider);
    const options=choices.map(item=>item.id).join(',');
    if(options!==coverageLayerKey){
      coverageLayerKey=options;
      coveragePicker.replaceChildren(...choices.map(({id,label})=>{
        const option=document.createElement('option');option.value=id;option.textContent=label;return option;
      }));
    }
    const changed=provider!==coverageProvider;
    coverageBounds=bounds;coverageProvider=provider;
    const layer=choices.find(v=>!changed&&v.id===coveragePicker.value)||choices.find(v=>v.id===provider)||choices[0];
    if(layer)coveragePicker.value=layer.id;
    const key=layer&&bbox?layer.id+':'+bbox:'';
    if(!retry&&key===coverageKey)return;
    coverageKey=key;
    clearTimeout(coverageTimer);coverageAbort?.abort();coverageAbort=null;
    if(!key||coverageMapLayer!==layer.id){coverageMap=null;coverageMapLayer=null;drawCoverage();}
    box.hidden=!key;retryButton.hidden=true;list.hidden=true;grid.hidden=true;list.replaceChildren();
    if(!key)return;
    const mapterhorn=layer.id==='mapterhorn';
    const link=$('study-mapterhorn-coverage-link');
    link.href=mapterhorn?mapterhornCoverageURL(bounds):layer.url;
    link.textContent=mapterhorn?'Open coverage map ↗':'Open provider coverage ↗';
    status.textContent='Checking '+layer.label+' source footprints…';
    status.title='';
    const controller=new AbortController();coverageAbort=controller;
    coverageTimer=setTimeout(async()=>{
      try {
        const query=new URLSearchParams({bounds:bbox,...(mapterhorn?{map:'1'}:{provider:layer.id})});
        const coverage=await fetchCoverageJSON(reviewPath('/api/terrain/'+(mapterhorn?'mapterhorn-coverage':'regional-coverage'))+'?'+query,{
          signal:controller.signal,onRetry:()=>{status.textContent=coverageMap?'Retrying coverage… Showing the previous area.':'Retrying coverage…';},
        });
        if(controller.signal.aborted)return;
        coverageMap=coverage.map||null;coverageMapLayer=layer.id;drawCoverage();
        if(mapterhorn){
          const {fallback,estimate}=mapterhornCoverageSummary(coverage);
          status.textContent=fallback;
          status.title='Footprints may overlap; they don’t confirm the source of individual pixels.';
          grid.textContent=estimate+' Vertical accuracy is not available from the coverage map.';
        }else{
          const percent=coverage.coveredPercent;
          status.textContent=!percent?'No matching published footprints intersect this area.'
            :coverage.coarseFootprint?'Broad catalogue extent only. Valid elevation pixels are checked at download.'
            :percent>=99.95?'Published survey footprints span the area.':'Published survey footprints cover '+Math.round(percent)+'% of the area.';
          grid.textContent=layer.id==='canada-hrdem'?'Direct HRDEM is an option for Validate. Automatic study preparation still uses MRDEM30 here.':
            layer.id==='qld'?'The map includes published 0.5 m and 1 m surveys. QTopo currently downloads native 1 m for Queensland routing.':
            'Footprints indicate potential source coverage; the download checks which cells contain usable elevations.';
        }
        grid.hidden=false;
        const rows=coverage.sources||[];
        list.hidden=!rows.length;
        list.replaceChildren(...rows.map(row=>{
          const li=document.createElement('li'),swatch=document.createElement('i');
          swatch.className='study-coverage-swatch';swatch.style?.setProperty('--coverage-color',coverageColor(row.resolutionMetres));swatch.setAttribute('aria-hidden','true');
          const label=mapterhorn?document.createElement('a'):document.createElement('span');
          if(mapterhorn){label.href='https://mapterhorn.com/attribution/#'+encodeURIComponent(row.id);label.target='_blank';label.rel='noopener noreferrer';}
          const baseline=mapterhorn&&row.id==='glo30';
          label.textContent=baseline?'Copernicus GLO-30':(row.producer?row.producer+' · ':'')+row.name;
          const resolution=Number.isFinite(row.resolutionMetres)?row.resolutionMetres+' m source grid':'Source spacing not published';
          const amount=row.percent>0&&row.percent<1?'<1%':Math.round(row.percent)+'%';
          li.append(swatch,label);
          if(!baseline)li.append(document.createTextNode(' · '+resolution+' · '+amount+' of area'));
          const accuracy=row.surveys?.filter(survey=>survey.accuracy);
          if(accuracy?.length){
            const detail=document.createElement('details'),summary=document.createElement('summary');
            summary.textContent='Published vertical accuracy';detail.append(summary);
            for(const survey of accuracy){const item=document.createElement('div');item.textContent=survey.name+' · '+survey.accuracy;detail.append(item);}
            li.append(detail);
          }
          return li;
        }));
      }catch{
        if(controller.signal.aborted)return;
        status.textContent=coverageMap?'Coverage refresh failed. Showing the previous area.':'Could not check coverage. Open the coverage map or retry. You can still prepare terrain.';
        retryButton.hidden=false;
      }
    },250);
  }
  coveragePicker.onchange=()=>renderTerrainCoverage(coverageBounds,coverageProvider);
  $('study-mapterhorn-coverage-retry').onclick=()=>renderTerrainCoverage(coverageBounds,coverageProvider,{retry:true});
  function renderElevationPlan(bounds=selectedBounds()) {
    const source=$('study-dem-source');
    let plan=studyElevationPlan(requiredPoints().length>=2?bounds:null,elevationChoice,supportedFetchProviders);
    if(plan.choices.length&&!plan.choices.some(choice=>choice.id===elevationChoice)){
      elevationChoice=plan.choices.find(choice=>choice.id==='mapterhorn')?.id||plan.choices[0].id;
      plan=studyElevationPlan(bounds,elevationChoice,supportedFetchProviders);
    }
    const placeholder=document.createElement('option');placeholder.value='';placeholder.disabled=true;
    placeholder.textContent=plan.hasBounds?(plan.choices.length?'Choose an elevation dataset…':'No dataset available for this area'):'Set route bounds first';
    const optionsKey=JSON.stringify([placeholder.textContent,plan.choices]);
    if(elevationOptionsKey!==optionsKey){elevationOptionsKey=optionsKey;source.replaceChildren(placeholder,...plan.choices.map(choice=>{const option=document.createElement('option');option.value=choice.id;option.textContent=choice.name;return option;}));}
    source.value=plan.choices.length?elevationChoice:'';source.disabled=busy||!plan.choices.length;
    source.title=plan.hasBounds?'Choose elevation for the selected terrain area.':'Set route bounds first by placing A and B or importing a GPX recording.';
    $('study-dem-plan').textContent=plan.message;
    renderTerrainCoverage(bounds,plan.id);
    renderRoutingCoverage(bounds,plan);
    const links=$('study-dem-links');links.replaceChildren();links.hidden=!plan.available.length;
    const heading=document.createElement('div');heading.textContent='Horizontal source resolution · coverage unconfirmed';links.append(heading);
    const anchor=({name,url})=>{const link=document.createElement('a');link.href=url;link.textContent=name;link.target='_blank';link.rel='noopener noreferrer';return link;};
    for(const dataset of plan.available) {
      const row=document.createElement('div'),resolution=document.createElement('span');resolution.textContent=` · ${dataset.resolution}.`;
      row.append(anchor(dataset),resolution);
      for(const detail of dataset.links||[]) {
        const separator=document.createElement('span');separator.textContent=' · ';row.append(separator,anchor(detail.name==='Coverage'?{...detail,url:mapterhornCoverageURL(bounds)}:detail));
      }
      links.append(row);
    }
    const grid=$('study-dem-grid');grid.hidden=nativeSource!=='mapterhorn'||!Number.isFinite(nativeSpacing)||nativeSpacing<=0;
    grid.textContent=grid.hidden?'':`Already downloaded Mapterhorn grid: ${nativeSpacing.toLocaleString(undefined,{maximumFractionDigits:2})} m spacing. Underlying source resolution is still unconfirmed.`;
    return plan;
  }
  function changeBounds(bounds,{preview=false}={}) {
    if(!active||busy)return;
    try{customBounds=validateStudyBounds(bounds,requiredPoints());if(areaContext)areaOffsets=studyEdgeOffsets(customBounds,requiredPoints());boundsMode='custom';boundsInputError=false;setError('');renderBounds();$('create-study').disabled=busy||!enabled||!$('study-dem-source').value||requiredPoints().length<2||preflightBlocked||preflightPending;if(!preview)emitDraft();}
    catch(error){boundsInputError=true;renderElevationPlan(null);$('create-study').disabled=true;setError(error.message);}
  }
  function moveAreaPoint(kind,id,point) {
    if(!active||busy)return;
    const next=areaContext?.[kind]?.(id,point);
    if(!next)return;
    areaContext=next;boundsInputError=false;setError('');renderBounds();emitDraft();
  }
  function coordinateInputsValid() {
    try {
      return ['start','end'].every((which,index)=>{
        const entered=parseStudyCoordinate($(`study-${which}`).value),point=index?points.at(-1):points[0];
        return point&&entered.every((value,i)=>Math.abs(value-point[i])<1e-6);
      });
    }catch{return false;}
  }
  function renderDraft({fit=false,preserveCoordinates=false}={}) {
    const recording=isRecording();
    for(const kind of ['endpoints','recording']) {
      const button=$(`study-kind-${kind}`);button.setAttribute('aria-pressed',String(studyKind===kind));button.disabled=busy||!!editingId||!!areaContext;
    }
    $('study-refresh-source-controls').hidden=!areaContext;
    $('study-refresh-sources').disabled=busy||!enabled;
    $('new-study-import-actions').hidden=!!(areaContext||editingId);$('new-study-import').disabled=busy;
    $('study-geometry-fields').hidden=!!areaContext;$('study-title').disabled=!!areaContext||failedRecording;
    $('study-gpx-fields').hidden=!recording;$('study-endpoint-fields').hidden=recording;
    $('study-gpx').required=recording&&!failedRecording&&!areaContext;$('study-gpx-upload').hidden=failedRecording;
    $('study-recording-kept').hidden=!failedRecording;$('study-recording-kept').textContent=`Original recording retained · ${gpxPoints.length.toLocaleString()} points. Only the terrain area will change.`;
    renderBounds();
    $('create-study').disabled=busy||!enabled||boundsInputError||!$('study-dem-source').value||requiredPoints().length<2||preflightBlocked||preflightPending;
    $('undo-study-point').disabled=!history.length;
    $('study-pick-help').textContent=pickIndex!==null?`Click to replace ${draftLabel(pickIndex,points.length)}.`
      :points.length===0?'Click the map for start A.':points.length===1?'Now click an end B.':'Drag points to adjust; click to extend the route.';
    $('study-append').title='Keep clicking to extend B; previous endpoints become required stops. Drag a marker to adjust it.';
    $('study-use-search').hidden=!searchResult;
    $('study-use-search').textContent=pickIndex!==null?'Use search result for this point':'Add search result as next point';
    if(!preserveCoordinates) {
      $('study-start').value=points.length?`${points[0][1].toFixed(6)}, ${points[0][0].toFixed(6)}`:'';
      $('study-end').value=points.length>1?`${points.at(-1)[1].toFixed(6)}, ${points.at(-1)[0].toFixed(6)}`:'';
    }
    if(!recording&&!areaContext&&!coordinateInputsValid())$('create-study').disabled=true;
    $('study-points').replaceChildren(...points.map((point,index)=>{
      const row=document.createElement('li'),pick=document.createElement('button'),remove=document.createElement('button');
      pick.type=remove.type='button';pick.className='study-point';remove.className='text-button danger';
      pick.textContent=`${draftLabel(index,points.length)} · ${point[1].toFixed(5)}, ${point[0].toFixed(5)}`;
      pick.setAttribute('aria-pressed',String(index===pickIndex));pick.setAttribute('aria-label',`Move route point ${draftLabel(index,points.length)} on map`);
      pick.onclick=()=>{pickIndex=index;renderDraft();};remove.textContent='×';remove.setAttribute('aria-label',`Remove route point ${draftLabel(index,points.length)}`);
      remove.onclick=()=>edit({type:'remove',index});row.append(pick,remove);return row;
    }));
    emitDraft({fit});
  }
  function edit(change,options={}) {
    if(!active||busy||isRecording()||areaContext)return;
    try{
      const next=editDraft(points,change);history.push(points);if(history.length>30)history.shift();
      points=next;pickIndex=null;boundsInputError=false;setError('');renderDraft(options);return true;
    }catch(e){setError(e.message);return false;}
  }
  function pick(point) {if(!active)return false;if(!isRecording()&&!areaContext)edit(pickIndex===null?{type:'append',point}:{type:'move',index:pickIndex,point});return true;}
  async function close({job,restore=true,cancelled=false,keepPreparation=false}={}) {
    const selection=++selectionRevision;
    if(!active&&!preparing){if(!keepPreparation)onPreparation(null);return;}
    active=false;gpxRevision++;panel.hidden=true;preparing=!!job;
    renderTerrainCoverage(null,null);
    renderRoutingCoverage(null,null);
    if(!job){pending=null;pendingArea=null;}
    if(job){
      $('study-job-list').replaceChildren();
      $('study-job-count').textContent='';
      $('study-jobs').hidden=true;
    }
    const ending=onDraftEnd({preparing,restore,...(cancelled?{cancelled:true}:{})});
    if(job)onPreparation(job);else if(!keepPreparation)onPreparation(null);
    await ending;
    if(selection!==selectionRevision)return;
    $('new-study').disabled=enabled===false;
  }
  async function forgetCase(id) {
    if(deletedIds.has(id))return;
    deletedIds.add(id);
    const pendingDeleted=pending===id||pendingArea?.request.caseId===id||latestJobs.some(job=>job.id===pending&&(job.caseId||job.id)===id);
    const editingDeleted=editingId===id||areaContext?.request.caseId===id;
    if(pendingDeleted){pending=null;pendingArea=null;}
    await onDelete(id);
    if(editingDeleted||pendingDeleted&&preparing&&!active)await close();
    if(editingDeleted){editingId=null;areaContext=null;}
  }
  function removeCase(id,title) {
    if(removing.has(id))return removing.get(id);
    const name=title||latestJobs.find(job=>(job.caseId||job.id)===id)?.title;
    const operation=(async()=>{
      let confirmed=false;
      try {
        confirmed=await confirmDelete(`Permanently delete ${name?'“'+name+'”':'this study'}? Its waypoints, route exports and prepared terrain will be removed. This cannot be undone.`);
        if(!confirmed)return {cancelled:true};
        pollRevision++;clearTimeout(timer);
        const result=await api('/api/studies/delete',{caseId:id});
        pollRevision++;await forgetCase(id);librarySignature=undefined;
        return result;
      } finally {
        // Reconcile once, off the delete button's critical path. The
        // acknowledged tombstone already removes the local entry.
        removing.delete(id);if(confirmed)void refresh();
      }
    })();
    removing.set(id,operation);return operation;
  }
  function show(job) {
    const item=document.createElement('div'),title=document.createElement('strong'),status=document.createElement('p');
    item.className='study-job';item.dataset.jobId=job.id;item.dataset.state=job.state;
    const progress=studyProgress(job);
    title.textContent=`${job.title}${job.refreshSources?' · source tile refresh':job.mode==='coverage'?' · terrain expansion':''}`;status.textContent=progress.label;status.className='fine';item.append(title,status);
    if(job.state==='running'||job.state==='queued') {
      const bar=document.createElement('progress');bar.setAttribute('aria-label',`${job.title} terrain preparation`);
      if(progress.percent!==null){bar.max=100;bar.value=progress.percent;}
      item.append(bar);
      if(progress.detail){const detail=document.createElement('small');detail.textContent=progress.detail;item.append(detail);}
    }
    if(job.state==='ready'||job.state==='error'||job.routingReady) {
      const button=document.createElement('button');button.className='text-button';button.textContent=(job.state==='ready'||job.routingReady)?(job.mode==='coverage'?'Refresh terrain':'Open study ↗'):'Retry preparation';
      button.onclick=async()=>{button.disabled=true;try{
        if(job.state==='ready'||job.routingReady){
          if(job.mode==='coverage')await onCoverageReady(job);
          else {await close();await onReady(job.caseId||job.id);}
        } else {await api(`/api/studies/${job.id}/retry`,{});if(job.mode!=='coverage')pending=job.id;await refresh();}
      }catch(error){jobError(error.message);}finally{button.disabled=false;}};
      item.append(button);
    }
    if(Object.values(job.display||{}).some(v=>v?.state==='error')){const retry=document.createElement('button');retry.className='text-button';retry.textContent='Retry display layers';retry.onclick=async()=>{retry.disabled=true;try{await api(`/api/studies/${job.id}/retry`,{});await refresh();}catch(e){jobError(e.message);}};item.append(retry);}
    if(job.mode==='coverage'&&job.state==='error') {
      const edit=document.createElement('button');edit.className='text-button';edit.textContent='Edit terrain area';
      edit.onclick=async()=>{try{await onEditArea(job.caseId);}catch(e){jobError(e.message);}};item.append(edit);
    }
    if(job.mode!=='coverage'){
      if(job.state==='error') {
        const edit=document.createElement('button');edit.className='text-button';edit.textContent=job.kind==='endpoints'&&!job.routingReady?'Edit points / area':'Edit terrain area';
        edit.onclick=async()=>{edit.disabled=true;try{
          if(active)throw new Error('Close the current draft before editing this study.');
          if(job.routingReady)await onEditArea(job.caseId||job.id);else await open(await api(`/api/studies/${job.id}/draft`),job.id);
        }catch(e){jobError(e.message);}finally{edit.disabled=false;}};item.append(edit);
      }
      const remove=document.createElement('button');remove.className='text-button danger';remove.textContent='Delete study';remove.setAttribute('aria-label',`Delete study ${job.title}`);
      remove.onclick=async()=>{remove.disabled=true;try{await removeCase(job.caseId||job.id,job.title);}catch(e){jobError(e.message);}finally{remove.disabled=false;}};
      item.append(remove);
    }
    return item;
  }
  async function refreshNow() {
    clearTimeout(timer);
    if(removing.size){timer=setTimeout(refresh,1000);return;}
    const revision=pollRevision;
    try {
      const result=await api('/api/studies');if(revision!==pollRevision)return;
      enabled=result.enabled===true;
      supportedFetchProviders=Array.isArray(result.supportedFetchProviders)?result.supportedFetchProviders:[];
      if(active){
        renderBounds();
        if(!isRecording()&&!areaContext&&!coordinateInputsValid())$('create-study').disabled=true;
      }
      $('study-job-error').textContent='';$('new-study').disabled=enabled===false||active;
      if(!enabled){
        $('study-fetch-help').textContent='Study preparation is not available on this server.';
        $('study-job-list').replaceChildren();$('study-jobs').hidden=true;return;
      }
      for(const id of result.deletedCaseIds||[])await forgetCase(id);
      if(revision!==pollRevision)return;
      const jobs=(result.jobs||[]).filter(job=>!deletedIds.has(job.caseId||job.id));
      const watched=pending;
      if(preparing&&watched&&preparationTokens.has(watched)&&!jobs.some(job=>job.id===watched)){
        const ownJob=await api('/api/studies/'+watched);
        if(revision!==pollRevision||pending!==watched)return;
        jobs.push(ownJob);
      }
      latestJobs=jobs;
      // Publish progress before manifest/coverage work, and keep the last stage
      // if an older in-flight list response does not contain a newly created job.
      const preparingJob=preparing&&jobs.find(job=>job.id===pending);
      if(preparingJob)onPreparation(preparingJob.state==='ready'||preparingJob.routingReady
        ?{...preparingJob,state:'running',phase:'loading',message:preparingJob.mode==='coverage'?'Loading prepared terrain…':'Opening study…'}:preparingJob);
      const attention=studyPreparationRows(jobs),running=jobs.filter(j=>['queued','running'].includes(j.state)||Object.values(j.display||{}).some(item=>['queued','running'].includes(item?.state)));
      // The map HUD already follows a newly opened study. Only reveal its
      // error actions here on failure, never other studies' background work.
      const visible=preparing?attention.filter(job=>job.id===pending&&(job.state==='error'||Object.values(job.display||{}).some(layer=>layer?.state==='error'))):attention;
      const cleanup=preparing?{}:result.deletionCleanup||{},cleaning=cleanup.pending>0||cleanup.failed>0;
      $('study-job-list').replaceChildren(...visible.slice().reverse().map(show));$('study-jobs').hidden=!visible.length&&!cleaning;
      $('study-job-count').textContent=!preparing&&running.length?` · ${running.length} preparing`:'';
      $('study-job-error').textContent=cleanup.failed>0?`Study removed; file cleanup needs attention. ${cleanup.message||''}`:cleanup.pending>0?'Study removed; file cleanup will finish after current preparation.':'';
      $('retry-study-cleanup').hidden=!(cleanup.failed>0);$('retry-study-cleanup').disabled=retryingCleanup;
      $('study-fetch-help').textContent=studyFetchHelp(result);
      const signature=JSON.stringify([[...deletedIds].sort(),jobs.filter(j=>j.routingReady).map(j=>[j.caseId,j.assetRevision,j.displayRevision])]);
      if(signature!==librarySignature){librarySignature=signature;await onLibraryChange();}
      if(revision!==pollRevision)return;
      try{await onCoverageJobs(jobs);}catch(error){jobError(error.message);}
      if(revision!==pollRevision)return;
      const areaReady=pendingArea&&jobs.find(j=>j.id===pending&&(j.state==='ready'||j.routingReady));
      if(areaReady&&!active) {
        const area=pendingArea,areaId=pending,selection=selectionRevision;
        const current=()=>revision===pollRevision&&selection===selectionRevision&&pendingArea===area&&pending===areaId&&!active&&!deletedIds.has(areaReady.caseId);
        const finish=async job=>{
          pendingArea=null;pending=null;
          const closedSelection=selectionRevision+1;
          await close({keepPreparation:true});
          if(revision===pollRevision&&selectionRevision===closedSelection&&!active&&!deletedIds.has(job.caseId)) {
            try {
              await onCoverageReady(job);
              if(revision===pollRevision&&selectionRevision===closedSelection&&!active&&!deletedIds.has(job.caseId))area.applyWaypoints?.();
            } finally{if(selectionRevision===closedSelection&&!active)onPreparation(null);}
          }
        };
        await onCoverageReady(areaReady);
        if(current()) {
          if(area.fingerprint&&area.fingerprint!==areaReady.requestFingerprint) {
            const next=await api('/api/studies/coverage',area.request);
            if(current()) {
              area.fingerprint=next.requestedFingerprint;pending=next.id;
              if(next.state==='ready')await finish(next);else onPreparation(next);
            }
          } else await finish(areaReady);
        }
      }
      const ready=pending&&jobs.find(j=>j.id===pending&&(j.state==='ready'||j.routingReady)&&j.mode!=='coverage');
      if(ready){pending=null;if(!active){
        const selection=selectionRevision;preparing=false;
        onPreparation({...ready,state:'running',phase:'loading',message:'Opening study…'});
        await onDraftEnd({restore:false});
        if(revision!==pollRevision||deletedIds.has(ready.caseId||ready.id))return;
        if(selection===selectionRevision) {
          try{await onReady(ready.caseId||ready.id);}
          finally{if(selection===selectionRevision&&!active)onPreparation(null);}
        }
      }}
      if(revision!==pollRevision)return;
      timer=setTimeout(refresh,running.length||cleanup.pending>0?1000:10000);
    }catch(error){if(revision===pollRevision){jobError(error.message);timer=setTimeout(refresh,10000);}}
  }
  async function refresh() {
    if(refreshing){refreshAgain=true;return refreshing;}
    refreshing=refreshNow();
    try{await refreshing;}finally{refreshing=null;if(refreshAgain){refreshAgain=false;clearTimeout(timer);timer=setTimeout(refresh,0);}}
  }
  async function cancelPreparation(id) {
    if(!preparing||pending!==id)return;
    const job=await api('/api/studies/'+id+'/cancel',{});
    if(preparing&&pending===id){onPreparation(job);void refresh();}
  }
  async function editPreparation(id) {
    if(!preparing||pending!==id)return;
    const job=latestJobs.find(item=>item.id===id);
    if(job?.mode==='coverage'){await close();await onEditArea(job.caseId);}
    else {const request=await api('/api/studies/'+id+'/draft');if(preparing&&pending===id)open(request,id);}
  }
  async function coverageRequest(url,body) {
    const result=await api(url,body);
    clearTimeout(timer);timer=setTimeout(refresh,0);
    return result;
  }
  async function resume(rebuild,{preview}={}) {
    const revision=++selectionRevision;
    const job=await rebuild();
    if(revision!==selectionRevision)return;
    if(!job?.id)throw new Error('Could not prepare saved terrain.');
    if(preview){
      // An import can begin in a draft or in another ready study. Enter the
      // same map/progress state as Create study, but only after acceptance.
      pendingArea=null;areaContext=null;
      if(!active&&!preparing){
        active=true;
        Promise.resolve(onDraftStart()).catch(error=>{if(pending===job.id)jobError(error.message);});
      }
      onDraftChange(preview.endpoints?[preview.endpoints.start,preview.endpoints.end]:[],{
        bounds:preview.bounds,fit:true,picking:false,boundsEditing:false,greyOutside:true,
      });
    }
    pending=job.id;
    await close({job});
    $('study-jobs').open=true;
    if(preview)void refresh();else await refresh();
  }
  function open(request=null,id=null,area=null) {
    if(active||enabled===false)return;
    const selection=++selectionRevision,current=()=>active&&selection===selectionRevision;
    const replacing=preparing;
    onPreparation(null);
    if(replacing){
      preparing=false;pending=null;pendingArea=null;
      // A background preparation can still finish; it no longer owns this
      // editor. Don't restore a previous map or gate the new draft on it.
      Promise.resolve(onDraftEnd({restore:false,replacing:true})).catch(error=>{if(current())setError(error.message);});
    }
    active=true;gpxRevision++;points=[];gpxPoints=[];gpxParts=[];history=[];pickIndex=null;editingId=id;setError('');$('study-form').reset();
    areaContext=area;failedRecording=request?.kind==='recording';pendingArea=null;boundsMode='auto';customBounds=null;areaOffsets=null;boundsInputError=false;
    nativeSpacing=area?.nativeSpacingMetres||request?.nativeSpacingMetres||null;
    nativeSource=area?.sourceId||request?.sourceId||null;
    elevationChoice=area?.demSource||request?.demSource||(area||request?'auto':'mapterhorn');
    studyKind=failedRecording?'recording':'endpoints';$('study-margin').value=String(request?.marginMetres||500);$('study-grey-outside').checked=true;
    if(request) {
      $('study-title').value=request.title;
      if(failedRecording){gpxPoints=request.recording.points.map(p=>p.slice(0,2));gpxParts=recordingParts(gpxPoints,request.recording.gaps||[]);}
      else points=[request.endpoints.start,...request.waypoints||[],request.endpoints.end].map(p=>[...p]);
    }
    const initial=area?.bounds||request?.bounds;
    if(initial){boundsMode='custom';customBounds=[...initial];if(areaContext)areaOffsets=studyEdgeOffsets(customBounds,requiredPoints());}
    $('study-editor-title').textContent=area?`Terrain · ${area.title}`:editingId?'Edit study':'New route study';
    $('create-study').textContent=area?'Apply terrain changes':editingId?'Save and retry':'Create study';
    panel.hidden=false;$('new-study').disabled=true;
    try{
      const mapReady=onDraftStart({replacing});
      renderDraft({fit:!!request||!!area});
      $(area?'study-bounds-mode':'study-title').focus({preventScroll:true});
      Promise.resolve(mapReady).catch(error=>{if(current())setError(error.message);});
    }catch(error){if(current())setError(error.message);}
  }
  $('new-study').onclick=()=>open();
  $('retry-study-cleanup').onclick=async()=>{
    if(retryingCleanup)return;retryingCleanup=true;$('retry-study-cleanup').disabled=true;
    try{await api('/api/studies/cleanup',{});await refresh();}catch(error){jobError(error.message);}
    finally{retryingCleanup=false;$('retry-study-cleanup').disabled=false;}
  };
  $('close-study').onclick=()=>close({cancelled:true});
  $('study-margin').onchange=()=>renderDraft();
  $('study-dem-source').onchange=()=>{elevationChoice=$('study-dem-source').value;renderDraft({preserveCoordinates:true});};
  $('study-bounds-mode').onchange=()=>{boundsInputError=false;setError('');boundsMode=$('study-bounds-mode').value;if(boundsMode==='custom')customBounds=automaticStudyBounds(requiredPoints(),Number($('study-margin').value));else customBounds=null;areaOffsets=areaContext?studyEdgeOffsets(customBounds,requiredPoints()):null;renderDraft();};
  $('study-reset-bounds').onclick=()=>{boundsMode='auto';customBounds=null;boundsInputError=false;setError('');renderDraft({fit:true});};
  $('study-fit-bounds').onclick=()=>emitDraft({fit:true});
  $('study-grey-outside').onchange=()=>emitDraft();
  for(const key of ['west','south','east','north'])$(`study-bounds-${key}`).onchange=()=>{
    const bounds=['west','south','east','north'].map(key=>{const value=$(`study-bounds-${key}`).value;return value===''?NaN:Number(value);});
    changeBounds(bounds);
  };
  for(const kind of ['endpoints','recording'])$(`study-kind-${kind}`).onclick=()=>{
    if(busy||editingId||areaContext)return;
    studyKind=kind;pickIndex=null;renderDraft();
  };
  $('study-gpx').onchange=async()=>{
    const file=$('study-gpx').files[0],revision=++gpxRevision;gpxParts=[];gpxPoints=[];
    renderDraft();
    if(file&&!$('study-title').value)$('study-title').value=file.name.replace(/\.gpx$/i,'').replaceAll('_',' ');
    try{
      if(file){
        if(file.size>MAX_GPX_IMPORT_BYTES)throw new Error(GPX_IMPORT_SIZE_ERROR);
        const text=await file.text();if(revision!==gpxRevision||!active)return;
        const xml=new DOMParser().parseFromString(text,'application/xml');
        if(xml.querySelector('parsererror')||xml.documentElement.localName!=='gpx'||/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error('Invalid GPX file');
        let groups=[...xml.getElementsByTagNameNS('*','trkseg')],tag='trkpt';
        if(!groups.length){groups=[...xml.getElementsByTagNameNS('*','rte')];tag='rtept';}
        gpxParts=groups.map(group=>[...group.getElementsByTagNameNS('*',tag)].map(node=>[Number(node.getAttribute('lon')??NaN),Number(node.getAttribute('lat')??NaN)]));
        gpxPoints=gpxParts.flat();
        if(gpxPoints.length<2||gpxPoints.length>200000||gpxPoints.some(p=>!p.every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>=85.051129))throw new Error('GPX needs valid track or route coordinates');
        setError('');if(isRecording())emitDraft({fit:true});
      }
    }catch(e){gpxPoints=[];gpxParts=[];setError(e.message);}
    renderDraft();
  };
  $('undo-study-point').onclick=()=>{if(history.length){points=history.pop();pickIndex=null;setError('');renderDraft();}};
  $('study-append').onclick=()=>{pickIndex=null;renderDraft();};
  $('study-use-search').onclick=()=>{if(searchResult)pick(searchResult.center);};
  for(const which of ['start','end']) {
    const input=$(`study-${which}`);let committed;
    const update=commit=>{
      if(!active||busy||isRecording()||areaContext)return;
      try {
        const point=parseStudyCoordinate(input.value);
        if(which==='end'&&!points.length)throw new Error('Choose start A first.');
        const append=points.length<(which==='start'?1:2),index=which==='start'?0:points.length-1;
        if(commit)input.value=`${point[1].toFixed(6)}, ${point[0].toFixed(6)}`;
        if(append||point.some((value,i)=>value!==points[index][i])) {
          if(!edit(append?{type:'append',point}:{type:'move',index,point},{preserveCoordinates:true,fit:commit}))$('create-study').disabled=true;
        } else {setError('');renderDraft({preserveCoordinates:true,fit:commit});}
        if(commit)committed=input.value;
      }catch(error){$('create-study').disabled=true;if(commit)setError(error.message);}
    };
    // Input updates also cover paste, autofill and browser-controlled filling.
    // Keep the user's text/caret while typing; validate and fit on commitment.
    input.oninput=()=>{committed=undefined;update(false);};
    input.onchange=()=>update(true);
    input.onblur=()=>{if(input.value!==committed)update(true);};
  }
  $('study-refresh-sources').onclick=async()=>{
    if(!active||busy||!areaContext||!enabled)return;
    const selection=selectionRevision,current=()=>selection===selectionRevision&&active;
    if(!await confirmRefresh('Refresh tiles for the saved study area. Unsaved area or source edits won’t be applied.')||!current()||busy)return;
    const request={caseId:areaContext.request.caseId,segments:structuredClone(areaContext.savedSegments||areaContext.request.segments),refreshSources:true};
    busy=true;setError('');renderDraft();
    try{
      let created=await api('/api/studies/coverage',request);
      if(!current())return;
      if(created.state==='error'&&created.id&&created.requestMatched!==false)created=await api(`/api/studies/${created.id}/retry`,{});
      if(!current())return;
      if(created.requestMatched===false)throw new Error('Another terrain preparation is active for this study. Retry after it finishes.');
      if(created.state==='ready'||created.routingReady){
        await close({keepPreparation:true});try{await onCoverageReady(created);}finally{onPreparation(null);}
      }else{
        pending=created.id;pendingArea={request,fingerprint:created.requestedFingerprint};
        await close({job:created});$('study-jobs').open=true;await refresh();
      }
    }catch(error){if(current())setError(error.message);}
    finally{busy=false;renderDraft();}
  };
  $('study-form').onsubmit=async event=>{
    event.preventDefault();if(busy||!enabled||boundsInputError||preflightBlocked)return;
    if(!['auto','mapterhorn'].includes($('study-dem-source').value)){setError('Choose an elevation dataset.');$('study-dem-source').focus();return;}
    if(!isRecording()&&!areaContext&&!coordinateInputsValid()){setError('Enter valid start and end coordinates before creating the study.');$('create-study').disabled=true;return;}
    busy=true;setError('');renderDraft();
    const selection=selectionRevision,current=()=>selection===selectionRevision&&active;
    const report=message=>{if(current())onPreparation({id:'study-request',title:areaContext?.title||$('study-title').value.trim()||'New study',state:'running',phase:'request',message});};
    report('Checking study request and available storage…');
    try {
      const bounds=validateStudyBounds(selectedBounds(),requiredPoints());
      if(areaContext) {
        const applyWaypoints=areaContext.applyWaypoints;
        const request={...structuredClone(areaContext.request),bounds,demSource:$('study-dem-source').value},created=await api('/api/studies/coverage',request);
        if(!current())return;
        if(created.state==='ready'){
          report('Opening prepared terrain…');const closedSelection=selectionRevision+1;
          await close({keepPreparation:true});
          if(closedSelection===selectionRevision&&!active)try {
            await onCoverageReady(created);
            if(closedSelection===selectionRevision&&!active&&!deletedIds.has(created.caseId))applyWaypoints?.();
          } finally{if(closedSelection===selectionRevision&&!active)onPreparation(null);}
        }
        else {pending=created.id;pendingArea={request,fingerprint:created.requestedFingerprint,applyWaypoints};await close({job:created});$('study-jobs').open=true;await refresh();}
        return;
      }
      const body={title:$('study-title').value.trim(),marginMetres:Number($('study-margin').value),demSource:$('study-dem-source').value};
      if(failedRecording) {
        const created=await api(`/api/studies/${editingId}/revise`,{bounds:boundsMode==='custom'?bounds:null,marginMetres:body.marginMetres,demSource:$('study-dem-source').value});if(!current())return;pending=created.id||created.job?.id;
        await close({job:created.job||created});$('study-jobs').open=true;await refresh();return;
      } else if(isRecording()) {
        const file=$('study-gpx').files[0];if(!file)throw new Error('Choose a GPX file');
        if(file.size>MAX_GPX_IMPORT_BYTES)throw new Error(GPX_IMPORT_SIZE_ERROR);
        report('Reading GPX recording…');body.gpx=await file.text();if(!current())return;
        report('Sending recording and checking available storage…');
      } else Object.assign(body,draftRequest(points));
      if(boundsMode==='custom')body.bounds=bounds;
      const created=await api(editingId?`/api/studies/${editingId}/revise`:'/api/studies',body);if(!current())return;pending=created.id||created.job?.id;
      await close({job:created.job||created});$('study-jobs').open=true;await refresh();
    }catch(error){if(current()){setError(error.message);onPreparation(null);}}finally{busy=false;renderDraft();}
  };
  return {start(){
    // Geometry can be drafted while capabilities/jobs are still arriving.
    // Only the terrain submission is gated on a positive response.
    $('new-study').disabled=enabled===false||active;
    if(enabled===null)$('study-fetch-help').textContent='You can place route points while terrain options load.';
    return refresh();
  },open,resume,cancelPreparation,editPreparation,importPortable:body=>resume(()=>api('/api/studies',body),{preview:body}),openArea:area=>open(null,null,area),changeBounds,moveAreaWaypoint:(id,p)=>moveAreaPoint('moveWaypoint',id,p),moveAreaEndpoint:(id,p)=>moveAreaPoint('moveEndpoint',id,p),get active(){return active;},get previewing(){return active||preparing;},get editingArea(){return !!areaContext&&(active||preparing);},pick,move:(index,point)=>edit({type:'move',index,point}),close,
    chooseSearch:result=>{searchResult=result;if(active)renderDraft();},deleteCase:removeCase,
    prepareCoverage:body=>coverageRequest('/api/studies/coverage',body),retryCoverage:id=>coverageRequest(`/api/studies/${id}/retry`,{})};
}
