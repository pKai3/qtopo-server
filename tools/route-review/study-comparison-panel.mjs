import {createMultiRouteComparison} from './multi-route-comparison.mjs';

const make=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
const action=(text,fn)=>{const b=make('button',text);b.type='button';b.onclick=fn;return b;};
const options=(select,rows)=>select.replaceChildren(...rows.map(([label,val])=>new Option(label,val)));
export function createStudyComparisonPanel({panel,getModel,selected,profiles,parseCoordinate,onCreate,onLink,onBreak,onShow,onSelect,onRemove,onImport,onChange}){
  const status=panel.querySelector('[data-multi-status]'),list=panel.querySelector('[data-multi-routes]'),output=panel.querySelector('[data-multi-output]');
  const basis=panel.querySelector('[data-multi-basis]'),common=panel.querySelector('[data-multi-profile]');
  const comparison=createMultiRouteComparison(output),chosen=new Map();
  const form=panel.querySelector('[data-multi-form]'),base=form.elements.base,stops=form.querySelector('[data-multi-stops]');
  let formKey='', listKey='', baseKey='';
  const report=fn=>{try{fn();status.textContent='';}catch(error){status.textContent=error.message;}};
  const selectedFor=(r)=>chosen.get(r.id)??true;
  const endpointMode=key=>form.elements[key+'Mode'];
  function updateSources() {
    const model=getModel(),src=model?.routes.find(r=>r.id===base.value);
    for(const k of ['start','end']){
      const select=endpointMode(k);select.querySelector('option[value=link]').disabled=!src?.[k];select.querySelector('option[value=copy]').disabled=!src?.[k];
      if(!src?.[k])select.value='new';
      const entry=form.elements[k];entry.required=select.value==='new';entry.closest('label').hidden=!entry.required;
    }
    const key=JSON.stringify([src?.id,src?.stops.map(s=>[s.id,s.name])]);
    if(key===baseKey)return;
    baseKey=key;
    stops.replaceChildren(...(src?.stops??[]).map((stop,i)=>{
      const row=make('label',stop.name||'Stop '+(i+1)),mode=make('select');mode.dataset.stop=stop.id;
      options(mode,[['Skip','skip'],['Copy','copy'],['Link','link']]);row.append(mode);return row;
    }));
  }
  function openCreate(){
    const model=getModel();if(!model)return;
    form.hidden=false;form.reset();baseKey='';formKey='';
    const rows=model.routes.filter(r=>r.kind==='computed');
    options(base,[['No source route',''],...rows.map(r=>[r.name,r.id])]);
    base.value=rows.find(r=>r.id===selected())?.id||rows[0]?.id||'';
    for(const k of ['start','end'])endpointMode(k).value=base.value?'copy':'new';
    updateSources();
    form.elements.name.focus();
  }
  for(const key of ['start','end'])endpointMode(key).onchange=updateSources;
  base.onchange=updateSources;
  form.addEventListener('submit',e=>{
    e.preventDefault();report(()=>{
      const point=k=>{const mode=endpointMode(k).value;return mode==='new'?{mode,point:parseCoordinate(form.elements[k].value)}:{mode,routeId:base.value,refId:k};};
      const stopsValue=[...stops.querySelectorAll('select')].filter(s=>s.value!=='skip').map(s=>({mode:s.value,routeId:base.value,refId:s.dataset.stop}));
      onCreate({name:form.elements.name.value.trim(),start:point('start'),end:point('end'),stops:stopsValue},base.value);
      form.hidden=true;
    });
  });
  panel.querySelector('[data-multi-create]').onclick=openCreate;
  panel.querySelector('[data-multi-cancel]').onclick=()=>{form.hidden=true;};
  panel.querySelector('[data-multi-import]').onclick=onImport;
  basis.onchange=common.onchange=onChange;
  panel.addEventListener('toggle',onChange);
  function config(){
    const p=profiles().find(p=>p.id===common.value);
    return {open:panel.open,mode:basis.value,profile:p};
  }
  function render(routes){
    const model=getModel();
    panel.hidden=!model;
    if(!model)return;
    common.hidden=basis.value!=='common';
    const profileRows=profiles(), profileKey=JSON.stringify(profileRows.map(p=>[p.id,p.name]));
    if(formKey!==profileKey){
      const value=common.value;
      options(common,[['Selected route settings',''],...profileRows.map(p=>[p.name,p.id])]);
      if(profileRows.some(p=>p.id===value))common.value=value;
      formKey=profileKey;
    }
    const route=model.routes.find(r=>r.id===selected()),selection=config();
    const key=JSON.stringify([model.routes.map(r=>[r.id,r.name,r.kind,r.visible,selectedFor(r),r.start?.pointId,r.end?.pointId,r.stops.map(s=>[s.id,s.name,s.pointId])]),route?.id]);
    if(listKey!==key){
      listKey=key;list.replaceChildren(...model.routes.map(r=>{
        const row=make('li'),title=make('strong',r.name||'Untitled route'),controls=make('div');
        const toggle=(label,checked,fn)=>{const l=make('label'),c=make('input');c.type='checkbox';c.checked=checked;c.onchange=()=>fn(c.checked);l.append(c,document.createTextNode(label));return l;};
        controls.append(toggle('Show',r.visible,value=>onShow(r.id,value)),toggle('Compare',selectedFor(r),value=>{chosen.set(r.id,value);onChange();}));
        controls.append(action(r.kind==='imported'?'Focus':'Edit',()=>onSelect(r.id)));
        if(r.kind==='imported')controls.append(action('Remove',()=>{if(window.confirm('Remove this imported alternative?'))onRemove(r.id);}));
        if(r.id===route?.id&&r.kind==='computed'){
          const points=make('details'),summary=make('summary','Link or copy points');points.append(summary);
          const source=make('select'),mode=make('select');
          const other=model.routes.filter(x=>x.id!==r.id&&x.kind==='computed').flatMap(x=>[x.start,...x.stops,x.end].filter(Boolean).map(w=>[x.name+' · '+(w.id==='start'?'A':w.id==='end'?'B':w.name),JSON.stringify([x.id,w.id])]));
          options(source,[['Choose another route point',''],...other]);
          options(mode,[['Link','link'],['Copy','copy']]);
          points.append(mode,source);
          const apply=refId=>report(()=>{if(!source.value)throw new Error('Choose a source point first.');const [routeId,ref]=JSON.parse(source.value);onLink(r.id,refId,{mode:mode.value,routeId,refId:ref});});
          points.append(action('Replace A',()=>apply('start')),action('Replace B',()=>apply('end')),action('Add as stop',()=>apply(null)));
          for(const w of [r.start,...r.stops,r.end].filter(Boolean)){
            const count=model.routes.flatMap(x=>[x.start,...x.stops,x.end]).filter(x=>x?.pointId===w.pointId).length;
            if(count>1)points.append(action('Break link: '+(w.id==='start'?'A':w.id==='end'?'B':w.name),()=>report(()=>onBreak(r.id,w.id))));
          }
          controls.append(points);
        }
        row.append(title,controls);return row;
      }));
    }
    if(selection.open)comparison.update({routes:routes.map(r=>({...r,selected:selectedFor(r)})),basis:{mode:selection.mode,label:selection.profile?.name||'Selected route settings'}});
  }
  return {render,config,selectedFor};
}
