import {CORRIDOR_WIDTH,corridorBounds,mayReuseCanadaTerrain} from './route-corridor.mjs';
import {reviewPath} from './urls.mjs';

export function createRouteCorridorControls({context,preferences,setGeometry,keep,previewTerrain}){
  const el=id=>document.getElementById('route-'+id),controls=el('corridor-controls'),
    validate=el('validate'),refine=el('refine'),save=el('refine-keep'),cancel=el('corridor-cancel'),status=el('corridor-status'),width=el('corridor-width'),source=el('corridor-source'),sourceControl=el('corridor-source-control');
  let active=null;
  const same=(a,b)=>a&&b&&a.caseId===b.caseId&&a.generation===b.generation&&a.sectionId===b.sectionId&&(a.points===b.points||
      a.points.length===b.points.length&&a.points.every((p,i)=>p[0]===b.points[i][0]&&p[1]===b.points[i][1]))&&
    JSON.stringify(a.settings)===JSON.stringify(b.settings);
  const current=job=>active===job&&same(job.ctx,context());
  function draw(){
    const features=(active?.checked?.runs||[]).filter(r=>['flagged','missing'].includes(r.kind))
      .map(r=>({type:'Feature',geometry:{type:'LineString',coordinates:r.points},properties:{kind:r.kind}}));
    if(active?.refined?.points)features.push({type:'Feature',geometry:{type:'LineString',coordinates:active.refined.points},properties:{kind:'refined'}});
    setGeometry(features);
  }
  function clear(){
    active?.controller.abort();active?.worker?.terminate();active=null;status.textContent='';draw();
    validate.disabled=width.disabled=source.disabled=false;refine.hidden=true;refine.disabled=false;save.hidden=cancel.hidden=true;controls.hidden=true;
  }
  function refresh(){
    const ctx=context();
    if(active&&!same(active.ctx,ctx)){clear();if(ctx)status.textContent='The route changed. Validate again to check the updated line.';}
    controls.hidden=!ctx;sourceControl.hidden=!ctx?.canadian;
  }
  function busy(value){
    validate.disabled=refine.disabled=width.disabled=source.disabled=value;cancel.hidden=!value;
  }
  function checkedText(check){
    const {metres:m,spacing,sources}=check;
    if(!spacing.length||m.checked+m.flagged===0)return 'Not checked: no usable high-resolution terrain was available along this line.';
    const n=v=>Math.round(v).toLocaleString();
    const sourceLabel=sources.map(s=>s==='canada-hrdem'?'NRCan HRDEM':s==='cahrdem2'?'Mapterhorn (existing grid; HRDEM footprint)':s.startsWith('qld')?'QLD LiDAR':s).join(' / ');
    return [sourceLabel+' '+spacing.join(' / ')+' m',
      m.flagged>0?n(m.flagged)+' m flagged for slope':'No slope flags in checked sections',
      m.missing>0?n(m.missing)+' m not checked':null,m.override>0?n(m.override)+' m straight-line override not checked':null].filter(Boolean).join(' · ')+'.';
  }
  validate.onclick=async()=>{
    const ctx=context();if(!ctx)return;clear();
    const job={ctx,controller:new AbortController(),width:Number(width.value)||CORRIDOR_WIDTH};
    active=job;refresh();busy(true);status.textContent='Downloading high-resolution elevation along this route…';
    try{
      let data;
      if(ctx.canadian&&source.value==='auto'&&ctx.spacing<=2.01) {
        status.textContent='Checking whether the prepared grid already has 2 m coverage…';
        const bounds=corridorBounds(ctx.points,job.width);
        const outer=ctx.bounds;
        if(bounds[0]>=outer[0]&&bounds[1]>=outer[1]&&bounds[2]<=outer[2]&&bounds[3]<=outer[3]){
          try{
            const res=await fetch(reviewPath('/api/terrain/mapterhorn-coverage?bounds='+bounds.join(',')),{signal:job.controller.signal});
            if(res.ok&&mayReuseCanadaTerrain(await res.json(),ctx.spacing)&&current(job)){
              const tile=previewTerrain();if(tile)data={tiles:[tile]};
            }
          }catch(error){if(error.name==='AbortError')throw error;}
        }
      }
      if(!data){
        status.textContent='Downloading high-resolution elevation along this route…';
        const response=await fetch(reviewPath('/api/terrain/corridor'),{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({caseId:ctx.caseId,points:ctx.points.map(p=>p.slice(0,2)),widthMetres:job.width}),signal:job.controller.signal});
        data=await response.json();
        if(!response.ok)throw new Error(data.error||'Terrain could not be fetched.');
      }
      if(!current(job))return;
      job.worker=new Worker(new URL('./route-corridor-worker.mjs',import.meta.url),{type:'module'});
      job.worker.onerror=()=>{if(current(job)){status.textContent='The terrain check worker stopped.';busy(false);}};
      job.worker.onmessage=({data:reply})=>{
        if(!current(job))return;
        busy(false);
        if(reply.type==='error'){status.textContent=reply.message;return;}
        if(reply.type==='validated'){
          job.checked=reply.checked;refine.hidden=!(job.checked.metres.flagged>0);
          status.textContent=checkedText(job.checked);
        }else if(reply.type==='refined'){
          job.refined=reply;save.hidden=!reply.points;
          status.textContent=reply.points?'Refined '+reply.count+' section'+(reply.count===1?'':'s')+'. Original unchanged.'+
            (reply.skipped?' '+reply.skipped+' couldn’t be improved within the checked corridor.':''):
            'No better line found within the checked corridor. Original unchanged.';
        }
        draw();
      };
      status.textContent='Checking the existing line against high-resolution terrain…';
      job.worker.postMessage({type:'validate',elevation:data,points:ctx.points,settings:ctx.settings,overrides:ctx.overrides});
    }catch(error){if(current(job)){busy(false);status.textContent=error.message;}}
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
  width.onchange=source.onchange=()=>{clear();refresh();};
  cancel.onclick=()=>{clear();refresh();status.textContent='Terrain check cancelled.';};
  return {refresh,clear};
}
