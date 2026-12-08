import {CORRIDOR_WIDTH,corridorBounds,mayReuseCanadaTerrain} from './route-corridor.mjs';
import {reviewPath} from './urls.mjs';
import {DEM_SPACING_HELP} from './study-elevation.mjs';

import {downloadChunks} from './study-map.mjs';

export async function readCorridorResponse(response,onProgress) {
  if(!response.ok||!response.headers.get('Content-Type')?.includes('application/x-ndjson')){
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'Terrain could not be fetched.');
    return data;
  }
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending=[],result;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      const lines=value.split('\n');
      for(let i=0;i<lines.length-1;i++){
        if(lines[i].length)pending.push(lines[i]);
        if(!pending.length)continue;
        const event=JSON.parse(pending.join(''));pending=[];
        if(event.type==='error')throw new Error(event.error);
        if(event.type==='result')result=event.result;
        else await onProgress(event);
      }
      if(lines.at(-1).length)pending.push(lines.at(-1));
    }
    if(!result)throw new Error('The terrain download ended before the check was ready.');
    return result;
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}

export function createRouteCorridorControls({context,preferences,setGeometry,keep,previewTerrain,setDownloadGeometry=()=>{}}){
  const el=id=>document.getElementById('route-'+id),controls=el('corridor-controls'),
    validate=el('validate'),refine=el('refine'),save=el('refine-keep'),cancel=el('corridor-cancel'),status=el('corridor-status'),width=el('corridor-width'),source=el('corridor-source'),sourceControl=el('corridor-source-control');
  const confirm=el('corridor-confirm');
  source.title=DEM_SPACING_HELP;
  let active=null,planned=null,planning=null,supported=null,optionsRequest;
  const option=value=>source.querySelector('option[value="'+value+'"]');
  const same=(a,b)=>a&&b&&a.caseId===b.caseId&&a.generation===b.generation&&a.sectionId===b.sectionId&&(a.points===b.points||
      a.points.length===b.points.length&&a.points.every((p,i)=>p[0]===b.points[i][0]&&p[1]===b.points[i][1]))&&
    JSON.stringify(a.settings)===JSON.stringify(b.settings);
  const current=job=>active===job&&same(job.ctx,context());
  function draw(){
    const features=(active?.checked?.runs||[]).filter(r=>['flagged','missing'].includes(r.kind))
      .map(r=>({type:'Feature',geometry:{type:'LineString',coordinates:r.points},properties:{kind:r.kind}}));
    if(planned?.coverage)for(const geometry of planned.coverage){
      if(['Polygon','MultiPolygon'].includes(geometry?.type))features.push({type:'Feature',geometry,properties:{kind:'coverage'}});
    }
    if(planned?.corridor)features.push({type:'Feature',geometry:planned.corridor,properties:{kind:'offset'}});
    if(active?.refined?.points)features.push({type:'Feature',geometry:{type:'LineString',coordinates:active.refined.points},properties:{kind:'refined'}});
    setGeometry(features);
  }
  function clear(){
    planning?.abort();planning=null;planned=null;confirm.hidden=true;
    active?.controller.abort();active?.tileWait?.reject(new Error('Terrain check cancelled.'));active?.worker?.terminate();active=null;status.textContent='';draw();
    setDownloadGeometry(downloadChunks());
    validate.disabled=width.disabled=source.disabled=false;refine.hidden=true;refine.disabled=false;save.hidden=cancel.hidden=true;controls.hidden=true;
  }
  function refresh(){
    const ctx=context();
    if((active||planned||planning)&&!same((active||planned||planning).ctx,ctx)){clear();if(ctx)status.textContent='The route changed. Validate again to check the updated line.';}
    controls.hidden=!ctx;sourceControl.hidden=!(ctx?.canadian||ctx?.nsw);
    option('direct').hidden=!ctx?.canadian;
    const elvis=option('nsw-lidar');
    elvis.hidden=!ctx?.nsw;elvis.disabled=!supported?.elvis;
    elvis.textContent=supported?.elvis?'NSW ELVIS LiDAR DEM':'NSW ELVIS LiDAR DEM (no survey installed)';
    if(source.selectedOptions[0]?.hidden||source.selectedOptions[0]?.disabled)source.value='auto';
    if(ctx?.nsw&&!supported&&!optionsRequest){
      optionsRequest=fetch(reviewPath('/api/terrain/corridor-options'))
        .then(response=>response.ok?response.json():null).then(data=>{if(data){supported=data;refresh();}})
        .catch(()=>{}).finally(()=>{optionsRequest=null;});
    }
  }
  function busy(value){
    validate.disabled=refine.disabled=width.disabled=source.disabled=value;cancel.hidden=!value&&!planned;
  }
  function checkedText(check){
    const {metres:m,spacing,sources}=check;
    if(!spacing.length||m.checked+m.flagged===0)return (planned?.label?planned.label+': ':'')+'No usable terrain to validate this line.';
    const n=v=>Math.round(v).toLocaleString();
    const sourceLabel=[...new Set(sources.map(s=>s==='canada-hrdem'?'NRCan HRDEM':s==='cahrdem2'?'Mapterhorn (existing grid; HRDEM footprint)':s.startsWith('qld')?'Queensland LiDAR':s==='nsw-lidar'?'NSW ELVIS LiDAR DEM':s))].join(' / ');
    return [sourceLabel+' '+spacing.join(' / ')+' m',
      m.flagged>0?n(m.flagged)+' m flagged for slope':'No slope flags in checked sections',
      m.missing>0?n(m.missing)+' m not checked':null,m.override>0?n(m.override)+' m straight-line override not checked':null].filter(Boolean).join(' · ')+'.';
  }
  const body=(ctx,w,choice)=>JSON.stringify({caseId:ctx.caseId,points:ctx.points.map(p=>p.slice(0,2)),
    widthMetres:w,source:choice==='nsw-lidar'?'nsw-lidar':'auto'});
  validate.onclick=async()=>{
    const ctx=context();if(!ctx)return;clear();refresh();
    const controller=new AbortController(),w=Number(width.value)||CORRIDOR_WIDTH,choice=source.value;
    const job={ctx,abort:()=>controller.abort()};planning=job;busy(true);
    status.textContent='Checking available surveys and planning terrain blocks…';
    try{
      const options={method:'POST',headers:{'Content-Type':'application/json'},body:body(ctx,w,choice),signal:controller.signal};
      const response=await fetch(reviewPath('/api/terrain/corridor-plan'),options);
      const plan=await readCorridorResponse(response,()=>{});
      if(planning!==job)return;
      let reuse=null;
      if(ctx.canadian&&ctx.mapterhorn&&choice==='auto'&&ctx.spacing<=2.01){
        const bounds=corridorBounds(ctx.points,w),outer=ctx.bounds;
        if(bounds[0]>=outer[0]&&bounds[1]>=outer[1]&&bounds[2]<=outer[2]&&bounds[3]<=outer[3]){
          try{
            const res=await fetch(reviewPath('/api/terrain/mapterhorn-coverage?bounds='+bounds.join(',')),{signal:controller.signal});
            if(res.ok&&mayReuseCanadaTerrain(await res.json(),ctx.spacing))reuse=previewTerrain();
          }catch(error){if(error.name==='AbortError')throw error;}
        }
      }
      if(planning!==job)return;
      planned={...plan,ctx,width:w,choice,reuse};
      if(reuse){planned.label='Mapterhorn · existing '+ctx.spacing+' m grid';planned.coverageNote='No elevation download needed; shaded area shows the published HRDEM footprint.';}
      setDownloadGeometry(downloadChunks(reuse?[]:plan.chunks));draw();
      const available=reuse||(!plan.unavailable&&plan.chunks.some(chunk=>chunk.state!=='unavailable')&&plan.coverage?.length!==0);
      confirm.textContent=reuse?'Validate existing grid':'Download & validate';confirm.hidden=!available;
      const label=planned.label+(plan.spacingMetres?' · '+plan.spacingMetres+' m grid':'');
      const blocks=reuse?'':plan.chunks.filter(c=>c.state!=='unavailable').length+' / '+plan.chunks.length+' blocks planned. ';
      const gaps=plan.chunks.some(c=>c.state==='unavailable'||c.state==='partial');
      status.textContent=label+' · ±'+w+' m. '+blocks+(planned.coverageNote||'')+
        (planned.coverage?.length?' Green: survey footprint. ':' ')+(reuse?'':'Squares: planned grid. ')+(gaps?'Amber: partial. Red: outside coverage. ':'')+'Blue outline: corridor offsets.';
    }catch(error){if(planning===job)status.textContent=error.message;}
    finally{if(planning===job){planning=null;busy(false);}}
  };
  confirm.onclick=async()=>{
    if(!planned||!same(planned.ctx,context()))return;
    const {ctx,width:w,choice,reuse}=planned;
    confirm.hidden=true;
    const job={ctx,controller:new AbortController(),width:w,chunks:new Map()};
    active=job;busy(true);status.textContent='Loading '+planned.label+'…';
    try{
      job.worker=new Worker(new URL('./route-corridor-worker.mjs',import.meta.url),{type:'module'});
      job.worker.onerror=()=>{if(current(job)){
        const error=new Error('The terrain check worker stopped.');
        job.tileWait?.reject(error);
        status.textContent=error.message;busy(false);setDownloadGeometry(downloadChunks());
      }};
      job.worker.onmessage=({data:reply})=>{
        if(!current(job))return;
        if(reply.type==='tile-ready'){job.tileWait?.resolve();job.tileWait=null;return;}
        if(reply.type==='error'&&job.tileWait){job.tileWait.reject(new Error(reply.message));job.tileWait=null;return;}
        busy(false);setDownloadGeometry(downloadChunks([...job.chunks.values()]));
        if(reply.type==='error'){status.textContent=reply.message;confirm.hidden=false;return;}
        if(reply.type==='validated'){
          job.checked=reply.checked;refine.hidden=!(job.checked.metres.flagged>0);
          status.textContent=checkedText(job.checked);
        }else if(reply.type==='refined'){
          job.refined=reply;save.hidden=!reply.points;
          status.textContent=checkedText(job.checked)+' '+(reply.points?'Refined '+reply.count+' section'+(reply.count===1?'':'s')+'. Original unchanged.'+
            (reply.skipped?' '+reply.skipped+' couldn’t be improved within the checked corridor.':''):
            'No better line found within the checked corridor. Original unchanged.');
        }
        draw();
      };
      let data=reuse?{tiles:[reuse]}:null;
      if(!data){
        status.textContent='Downloading high-resolution elevation along this route…';
        const response=await fetch(reviewPath('/api/terrain/corridor'),{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/x-ndjson'},
          body:body(ctx,job.width,choice),signal:job.controller.signal});
        data=await readCorridorResponse(response,async event=>{
          if(!current(job))return;
          if(event.type==='tile'){
            job.streamed=true;
            await new Promise((resolve,reject)=>{
              job.tileWait={resolve,reject};
              job.worker.postMessage({type:'tile',tile:event.tile});
            });
            return;
          }
          if(event.type==='plan'){
            if(!event.append){job.chunks.clear();job.done=0;}
            for(const chunk of event.chunks)job.chunks.set(chunk.id,chunk);
            job.total=event.total||job.chunks.size;
          }
          if(event.type==='chunk'&&job.chunks.has(event.id)){
            const chunk=job.chunks.get(event.id);
            const complete=s=>!['queued','downloading'].includes(s);
            job.done+=Number(complete(event.state))-Number(complete(chunk.state));
            chunk.state=event.state;
          }
          if(!job.paintPending){
            job.paintPending=true;
            requestAnimationFrame(()=>{
              job.paintPending=false;
              if(current(job)&&!job.checked&&!job.failed)setDownloadGeometry(downloadChunks([...job.chunks.values()]));
            });
          }
          status.textContent='High-resolution terrain · checked '+(job.done||0)+' / '+(job.total||0)+' tiles';
        });
      }
      if(!current(job))return;
      status.textContent='Checking the existing line against high-resolution terrain…';
      job.worker.postMessage({type:'validate',elevation:data,streamed:job.streamed,points:ctx.points,settings:ctx.settings,overrides:ctx.overrides});
    }catch(error){if(current(job)){job.failed=true;job.worker?.terminate();busy(false);setDownloadGeometry(downloadChunks());status.textContent=error.message;confirm.hidden=false;}}
  };
  refine.onclick=()=>{
    const job=active;if(!job?.checked||!current(job))return;
    try{
      const inputs=preferences(job.ctx.settings);
      if(!inputs){status.textContent='Wait for the routing layers to finish loading before refining.';return;}
      busy(true);save.hidden=true;status.textContent='Refining flagged sections within the checked corridor…';
      job.worker.postMessage({type:'refine',points:job.ctx.points,settings:job.ctx.settings,anchors:job.ctx.anchors,preferences:inputs,width:job.width});
    }catch(error){busy(false);status.textContent=error.message;}
  };
  save.onclick=()=>{
    if(!active?.refined?.points||!current(active))return;
    try{keep(active.ctx,active.refined.points);clear();refresh();}
    catch(error){status.textContent=error.message;}
  };
  width.onchange=source.onchange=()=>{const replan=!!planned;clear();refresh();if(replan)void validate.onclick();};
  cancel.onclick=()=>{clear();refresh();status.textContent='Terrain check cancelled.';};
  return {refresh,clear};
}
