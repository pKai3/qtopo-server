import { preparationBadge, readStudyPreparations, studyPreparationFailure } from './account-study-preparation.mjs';
import { confirmAction } from './action-dialog.mjs';
import {announceProjectNavigation,PROJECT_CHANGED} from './account-nav.mjs';
import { refreshActiveStudyStorage } from './account-study-storage.mjs';
import { MAX_PROJECT_IMPORT_BYTES, PROJECT_IMPORT_SIZE_ERROR, parseProjectImport, saveProjectImport } from './project-import.mjs';

const root=globalThis.document?.querySelector('#account-projects');
const api='/api/account/projects';
const typeLabel={waypoint:'Waypoint',route:'GPX route',study:'Routing study'};
let username=null,epoch=0,busy=false,model,controls,mapActions,editing=null,guestClient=null;

export function setProjectMapActions(actions){
  mapActions=actions;
  if(model)render();
}

export function projectLinkAction(event,handler,...args){
  if(typeof handler!=='function'||event.defaultPrevented||event.button!==0||
     event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return false;
  event.preventDefault();
  handler(...args);
  return true;
}

export function projectWaypointCoordinates(value){
  const fields=value.split(',').map(part=>part.trim());
  const decimal=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  if(fields.length!==2||!fields.every(field=>decimal.test(field)))
    throw new Error('Enter latitude, longitude, separated by a comma.');
  const [lat,lon]=fields.map(Number);
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>=85.051129||Math.abs(lon)>180)
    throw new Error('Enter a latitude between ±85.05° and a longitude between ±180°.');
  return [lon,lat];
}
const selected=()=>model?.projects.find(project=>project.id===model.activeId);
const guestMode=()=>!username&&!!guestClient;

function el(tag,text,className){
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(className)node.className=className;
  return node;
}
function button(text,options={}){
  const b=el('button',text,options.className);
  b.type=options.type||'button';
  if(options.click)b.addEventListener('click',options.click);
  return b;
}
function link(text,href){const a=el('a',text);a.href=href;return a;}
function label(text,node){const l=el('label',text);l.append(node);return l;}
function option(text,value){const o=el('option',text);o.value=value;return o;}
function say(text,error=false){
  if(!controls)return;
  controls.status.textContent=text;
  controls.status.dataset.error=String(error);
}
function accountRequest(url,account,body){
  return fetch(url,body?{method:'POST',headers:{'X-QTopo-Account':account,'Content-Type':'application/json'},body:JSON.stringify(body)}
    :{cache:'no-store',headers:{'X-QTopo-Account':account}})
    .then(async response=>{
      let data;
      try{data=await response.json();}catch{}
      if(!response.ok)throw new Error(data?.error||'Could not update project folders.');
      return data;
    });
}
const projectAction=(action,body,account)=>guestMode()
  ?guestClient.request(action==='remove'?'reset':action,body):accountRequest(api+'/'+action,account,body);
function libraryRequest(action,body,account){
  if(guestMode())return guestClient.request(action,body);
  return action==='get'
    ?accountRequest('/api/account/library/'+encodeURIComponent(body.id),account)
    :accountRequest('/api/account/library/'+action,account,body);
}
function action(work){
  if(busy||(!username&&!guestClient))return;
  const account=username,current=epoch,valid=()=>current===epoch;
  busy=true;controls.panel.setAttribute('aria-busy','true');
  void (async()=>{
    try{await work(account,valid);}
    catch(error){if(valid())say(error.message||'Could not update project folders.',true);}
    finally{if(valid()){busy=false;controls.panel.removeAttribute('aria-busy');}}
  })();
}
async function reload(account,valid){
  const [projects,storage,preparations]=guestMode()?[await guestClient.request('list'),null,new Map()]:await Promise.all([
    accountRequest(api,account),
    accountRequest('/api/account/study-storage',account).catch(()=>null),
    readStudyPreparations(account),
  ]);
  if(!valid())return;
  model={...projects,preparations,studyState:new Map(storage?.items?.map(item=>[item.id,item])||[])};
  render();
  controls.content.hidden=false;
  if(controls.status.textContent==='Loading project folders…')say('');
}
function safeFilename(name){return name.replace(/[^\p{L}\p{N}_. -]/gu,'_').trim().slice(0,120)||'route';}
function downloadRoute(item){
  action(async(account,valid)=>{
    const {item:record}=await libraryRequest('get',{id:item.id},account);
    if(!valid())return;
    const href=URL.createObjectURL(new Blob([record.gpx],{type:'application/gpx+xml'}));
    const a=link('',href);
    a.download=safeFilename(record.name)+'.gpx';a.click();
    setTimeout(()=>URL.revokeObjectURL(href),1000);
  });
}
function closeItemEdit(){
  editing=null;controls.editor.form.hidden=true;
}
function editItem(item){
  const fields=controls.editor;
  editing=item;fields.form.hidden=false;
  fields.name.value=item.name;fields.notes.value=item.notes||'';
  fields.name.maxLength=item.kind==='study'?160:120;
  fields.notes.parentElement.hidden=item.kind!=='waypoint';
  fields.coordinate.parentElement.hidden=item.kind!=='waypoint';
  fields.coordinate.required=item.kind==='waypoint';
  fields.coordinate.value=item.point?[item.point[1],item.point[0]].join(', '):'';
  fields.name.focus();fields.name.select();
}
function removeItem(item){
  const study=item.kind==='study';
  if(study&&guestMode())return;
  const details=study?' Its saved waypoints, route exports and prepared terrain will also be removed.':'';
  action(async(account,valid)=>{
    if(!await confirmAction({title:study?'Delete study?':'Delete project item?',message:'“'+item.name+'” will be removed from its project.'+details+' This cannot be undone.',action:'Delete',danger:true})||!valid())return;
    let result;
    try{
      result=study?await accountRequest('/api/account/study-storage/delete',account,{caseId:item.caseId,confirm:true})
        :await libraryRequest('remove',{id:item.id,expectedUpdated:item.updated,confirm:true},account);
    }finally{if(valid())await Promise.all([reload(account,valid),account&&refreshActiveStudyStorage(account)]);}
    if(valid()){
      mapActions?.onChanged?.();
      say(result?.pending?'Deleting '+item.name+'…':'Deleted '+item.name+'.');
      focusFolder();
      if(result?.pending)setTimeout(()=>{
        if(valid())action((account,stillValid)=>Promise.all([reload(account,stillValid),refreshActiveStudyStorage(account)]));
      },2500);
    }
  });
}
function row(item){
  const li=el('li',null,'account-row');
  const main=el('div',null,'account-person');
  const tools=el('div',null,'account-actions');
  let href,detail=typeLabel[item.kind];
  let handleLink;
  if(item.kind==='waypoint'&&Array.isArray(item.point)){
    if(!guestMode())href='/?view='+encodeURIComponent([...item.point,15,0,0].join(','));
    if(mapActions?.showWaypoint)handleLink=[mapActions.showWaypoint,item.id];
  }
  if(item.kind==='route'){
    if(!guestMode())href='/?viewRoute=saved&route='+encodeURIComponent(item.id);
    if(mapActions?.showRoute)handleLink=[mapActions.showRoute,item.id,'saved'];
    tools.append(button('Download GPX',{className:'secondary',click:()=>downloadRoute(item)}));
  }
  if(item.kind==='study'&&guestMode()){
    if(mapActions?.showGuestStudy)handleLink=[mapActions.showGuestStudy,item.id];
    detail='Temporary routing study';
  }else if(item.kind==='study'){
    const state=model.studyState.get(item.id);
    const unavailable=state&&!state.routingReady&&state.state!==undefined;
    if(unavailable){
      href=state.hasGpx?'/?viewRoute=study&route='+encodeURIComponent(item.id):'#account-saved-studies';
      if(state.hasGpx&&mapActions?.showRoute)handleLink=[mapActions.showRoute,item.id,'study'];
      detail+=state.state==='released'?' · terrain released':' · terrain not ready';
    }else href='/routing/?savedStudy='+encodeURIComponent(item.id);
  }
  main.append(el('strong',item.name),el('small',detail));
  if(item.kind==='study'&&!guestMode()){
    const failure=studyPreparationFailure(model.preparations?.get(item.caseId),model.studyState.get(item.id));
    if(failure)main.append(preparationBadge(failure));
  }
  if(item.notes)main.append(el('small',item.notes,'project-item-notes'));
  const labelOpen=href?.startsWith('#')?'Manage':'Open';
  if(href||handleLink){
    const open=href?link(labelOpen,href):button(labelOpen,{className:'secondary',click:()=>handleLink[0](...handleLink.slice(1))});
    if(href){open.className='project-open';if(handleLink)open.addEventListener('click',event=>projectLinkAction(event,...handleLink));}
    open.setAttribute('aria-label',labelOpen+' '+item.name);tools.prepend(open);
  }
  const edit=button('Edit',{className:'secondary',click:()=>editItem(item)});
  edit.setAttribute('aria-label','Edit '+item.name);
  tools.append(edit);
  if(item.kind!=='study'||(!guestMode()&&item.caseId)){
    const remove=button('Delete',{className:'danger',click:()=>removeItem(item)});
    remove.setAttribute('aria-label','Delete '+item.name);
    tools.append(remove);
  }
  if(model.projects.length>1){
    const move=el('form',null,'project-move');
    const target=el('select');
    target.setAttribute('aria-label','Move '+item.name+' to project folder');
    target.append(option('Move to…',''),...model.projects.filter(p=>p.id!==item.projectId).map(p=>option(p.name,p.id)));
    const submit=button('Move',{type:'submit',className:'secondary'});
    submit.disabled=true;
    target.addEventListener('change',()=>{submit.disabled=!target.value;});
    move.onsubmit=event=>{
      event.preventDefault();
      const id=target.value;
      if(!id)return;
      const name=model.projects.find(p=>p.id===id)?.name;
      action(async(account,valid)=>{
        await projectAction('move',{id:item.id,kind:item.kind,projectId:id},account);
        await reload(account,valid);
        if(valid()){say('Moved '+item.name+' to '+name+'.');focusFolder();}
      });
    };
    move.append(target,submit);
    tools.append(move);
  }
  li.append(main,tools);
  return li;
}
function folderIcon(open){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('width','20');svg.setAttribute('height','20');
  const outline=document.createElementNS(ns,'path');
  outline.setAttribute('d',open?'M3 17V6h6l2 2h10v3 M2 19l3-8h17l-3 8z':'M3 19V6h6l2 2h10v11z');
  outline.setAttribute('fill','none');outline.setAttribute('stroke','currentColor');outline.setAttribute('stroke-width','1.65');
  outline.setAttribute('stroke-linejoin','round');outline.setAttribute('stroke-linecap','round');
  svg.append(outline);return svg;
}
function focusFolder(){controls.folders.querySelector('[aria-current="true"]')?.focus();}
function render(){
  const {folders,foldersBar,items,folderName,importHint,rename,startRename,showCreate,importPanel,restart,mapTools}=controls;
  const project=selected();
  const counts=new Map();
  for(const item of model.items)counts.set(item.projectId,(counts.get(item.projectId)||0)+1);
  folders.replaceChildren(...model.projects.map(folder=>{
    const li=el('li');
    const active=folder.id===model.activeId;
    const count=counts.get(folder.id)||0;
    const entry=button('',{className:'project-folder',click:()=>selectProject(folder.id)});
    entry.setAttribute('aria-label',folder.name+', '+count+(count===1?' item':' items'));
    if(active)entry.setAttribute('aria-current','true');
    entry.append(folderIcon(active),el('span',folder.name,'project-folder-name'),el('small',String(count),'project-folder-count'));
    li.append(entry);return li;
  }));
  folderName.textContent=project?.name||'Projects';
  foldersBar.hidden=!project||model.expired;
  showCreate.hidden=guestMode();
  importPanel.hidden=model.expired===true;
  restart.hidden=model.expired!==true;
  mapTools.hidden=model.expired===true||!(mapActions?.pickWaypoint||mapActions?.setShowPins||mapActions?.saveStudy);
  mapTools.replaceChildren();
  if(mapActions?.pickWaypoint)mapTools.append(button('Add waypoint',{className:'secondary',click:mapActions.pickWaypoint}));
  if(mapActions?.setShowPins){
    const pins=el('input');pins.type='checkbox';pins.checked=mapActions.showPins===true;
    pins.onchange=()=>{mapActions.showPins=pins.checked;mapActions.setShowPins(pins.checked);};
    const caption=label('Show waypoints',pins);caption.className='project-show-pins';
    mapTools.append(caption);
  }
  if(mapActions?.saveStudy)mapTools.append(button('Save study',{className:'secondary',click:mapActions.saveStudy}));
  startRename.hidden=project?.isDefault===true;
  rename.hidden=true;
  closeItemEdit();
  const selectedItems=model.items.filter(item=>item.projectId===project?.id);
  items.replaceChildren(...(selectedItems.length?selectedItems.map(row):[
    el('li',model.expired?'This temporary project was cleared after six hours of inactivity.':
      guestMode()?'Use the map to save a waypoint, import waypoints or a GPX below, or edit an existing demo in Routing. Preparing new terrain requires an account.':
      'This folder is empty. Save a waypoint, GPX route or routing study, or move an item here from another folder.','project-empty'),
  ]));
  importHint.textContent='Waypoints and GPX tracks will be saved in '+(project?.name||'the active project')+'.';
}
function nameField(){
  const input=el('input');input.type='text';input.required=true;input.maxLength=100;
  input.autocomplete='off';return input;
}
function selectProject(id){
  if(id===model?.activeId)return;
  action(async(account,valid)=>{
    await projectAction('activate',{id},account);
    await reload(account,valid);
    if(valid()){say('');focusFolder();announceProjectNavigation();}
  });
}
function formRow(){return el('form',null,'project-form-row');}
function setup(){
  const panel=el('details',null,'account-project-panel');
  const heading=el('summary','Projects');
  const info=el('p',guestMode()?'Temporary project · This tab only. Work disappears when you refresh or close the tab, or after six hours of inactivity. Sign in before starting work you want to keep.':
    'New waypoints, GPX routes and routing studies go into the folder you select here.');
  const status=el('p',null,'project-status');
  status.setAttribute('role','status');
  const create=formRow(),name=nameField();
  create.hidden=true;
  const showCreate=button('New folder',{className:'secondary',click:()=>{
    create.hidden=false;showCreate.hidden=true;name.focus();
  }});
  const createButton=button('Create folder',{type:'submit'});
  create.append(label('Folder name',name),createButton,button('Cancel',{className:'secondary',click:()=>{
    create.hidden=true;showCreate.hidden=false;showCreate.focus();
  }}));
  create.onsubmit=event=>{
    event.preventDefault();
    const requested=name.value.trim();
    action(async(account,valid)=>{
      const {project}=await projectAction('create',{name:requested},account);
      if(!valid())return;
      name.value='';create.hidden=true;showCreate.hidden=false;
      await reload(account,valid);
      if(valid()){say('Created '+project.name+'.');focusFolder();announceProjectNavigation();}
    });
  };
  const rail=el('nav',null,'project-sidebar');rail.setAttribute('aria-label','Project folders');
  const folders=el('ul',null,'project-folders');
  rail.append(showCreate,create,folders);
  const folderName=el('h3');
  const headingBar=el('header',null,'project-folder-bar');
  const mapTools=el('div',null,'project-map-tools');
  headingBar.append(folderName);
  const foldersBar=el('div',null,'project-folder-actions');
  const rename=formRow(),newName=nameField();
  rename.hidden=true;
  const startRename=button('Rename',{className:'secondary',click:()=>{
    newName.value=selected()?.name||'';
    rename.hidden=false;newName.focus();newName.select();
  }});
  rename.append(label('Rename folder',newName),button('Save name',{type:'submit'}),
    button('Cancel',{className:'secondary',click:()=>{rename.hidden=true;startRename.focus();}}));
  rename.onsubmit=event=>{
    event.preventDefault();
    const id=selected()?.id,name=newName.value.trim();
    action(async(account,valid)=>{
      const {project}=await projectAction('rename',{id,name},account);
      await reload(account,valid);
      if(valid()){say('Renamed to '+project.name+'.');focusFolder();announceProjectNavigation();}
    });
  };
  foldersBar.append(startRename,button('Delete folder',{className:'danger',click:()=>{
    const project=selected();
    if(!project||!project.removalToken)return;
    const contents=model.items.filter(item=>item.projectId===project.id);
    const counts=[['waypoint','waypoint'],['route','GPX route'],['study','routing study']].map(([kind,label])=>{
      const count=contents.filter(item=>item.kind===kind).length;
      return count+' '+label+(count===1?'':'s');
    });
    action(async(account,valid)=>{
      if(!await confirmAction({title:'Delete project folder?',message:'“'+project.name+'” and everything in it will be deleted permanently.\n\n'+
        counts.join(', ')+'.'+(project.isDefault?' An empty Default folder will be active.':''),action:'Delete folder',danger:true})||!valid())return;
      let result;
      try{
        result=await projectAction('remove',{id:project.id,confirm:true,token:project.removalToken},account);
      }finally{
        if(valid()){
          await reload(account,valid);
          void refreshActiveStudyStorage(account);
        }
      }
      if(!valid())return;
      mapActions?.onChanged?.();
      announceProjectNavigation();
      const message=result.reset?'Default folder reset and active.':'Folder and its items deleted.';
      const cleanup=result.cleanup==='pending'?' Study file cleanup is still running.':
        result.cleanup==='failed'?' Some study files still need cleanup.':'';
      say(message+cleanup,result.cleanup==='failed');
      focusFolder();
    });
  }}));
  headingBar.append(foldersBar);
  const items=el('ul',null,'account-list project-items');
  const editor={form:formRow(),name:nameField(),notes:el('textarea'),coordinate:el('input')};
  editor.form.hidden=true;
  editor.form.classList.add('project-edit-item');
  editor.name.maxLength=120;
  editor.notes.maxLength=1000;editor.notes.rows=2;
  editor.coordinate.autocomplete='off';editor.coordinate.placeholder='-28.28, 152.69';
  editor.form.append(label('Name',editor.name),label('Notes',editor.notes),label('Latitude, longitude',editor.coordinate),
    button('Save changes',{type:'submit'}),button('Cancel',{className:'secondary',click:()=>{closeItemEdit();focusFolder();}}));
  editor.form.onsubmit=event=>{
    event.preventDefault();
    const item=editing;
    if(!item)return;
    let point;
    try{if(item.kind==='waypoint')point=projectWaypointCoordinates(editor.coordinate.value);}
    catch(error){say(error.message,true);editor.coordinate.focus();return;}
    action(async(account,valid)=>{
      const rename={id:item.id,expectedUpdated:item.updated,name:editor.name.value};
      const {item:record}=item.kind==='study'
        ?guestMode()?await guestClient.request('rename-study',rename):await accountRequest('/api/account/studies/rename',account,rename)
        :await libraryRequest('save',{...rename,kind:item.kind,notes:editor.notes.value,...(point?{point}:{})},account);
      if(!valid())return;
      if(item.kind==='study'&&!guestMode())mapActions?.onStudyRenamed?.(record,item.updated);
      await reload(account,valid);
      if(valid()){
        if(item.kind==='study'&&!guestMode())void refreshActiveStudyStorage(account);
        mapActions?.onChanged?.();say('Saved '+record.name+'.');focusFolder();
      }
    });
  };
  const importHint=el('p',null,'project-hint');
  const importForm=formRow(),file=el('input');
  file.type='file';file.accept='.gpx,.geojson,.json,.csv,application/gpx+xml,application/geo+json,text/csv';file.required=true;
  importForm.append(label('GPX, GeoJSON or CSV (up to 25 MB)',file),button('Import',{type:'submit',className:'secondary'}));
  importForm.onsubmit=event=>{
    event.preventDefault();
    const picked=file.files[0],target=selected()?.id;
    if(!picked||!picked.size||picked.size>MAX_PROJECT_IMPORT_BYTES)return say(PROJECT_IMPORT_SIZE_ERROR,true);
    action(async(account,valid)=>{
      const text=await picked.text();
      if(!valid())return;
      const entries=parseProjectImport(text,picked.name), guest=guestMode();
      say('Importing '+entries.length+(entries.length===1?' item…':' items…'));
      const result=await saveProjectImport(entries,{
        save:entry=>libraryRequest('save',entry,account),isCurrent:valid,
        assign:target&&!guest?(item,kind)=>projectAction('move',{id:item.id,kind,projectId:target},account):null,
      });
      if(!valid())return;
      if(result.saved)file.value='';
      await Promise.all([reload(account,valid),result.saved&&account&&refreshActiveStudyStorage(account)]);
      if(!valid())return;
      if(result.saved)mapActions?.onChanged?.();
      const label=(n,one,many)=>n+' '+(n===1?one:many);
      const imported=[...(result.waypoints?[label(result.waypoints,'waypoint','waypoints')]:[]),...(result.routes?[label(result.routes,'GPX track','GPX tracks')]:[])].join(' and ');
      if(result.error){
        const detail=result.assignmentFailed?'The last saved item could not be moved to the selected project.':result.error.message||'Could not finish the import.';
        say((result.saved?'Saved '+imported+' before the import stopped. ':'')+detail,true);
      }else say('Imported '+imported+'.');
    });
  };
  const content=el('div',null,'project-content');
  content.hidden=true;
  const pane=el('section',null,'project-item-pane');
  const restart=button('Start new temporary project',{click:()=>action(async(account,valid)=>{
    await guestClient.request('start');
    await reload(account,valid);
    if(valid()){say('A fresh temporary Default is ready.');mapActions?.onChanged?.();focusFolder();}
  })});
  restart.hidden=true;
  folderName.id='active-project-heading';
  pane.setAttribute('aria-labelledby',folderName.id);
  const importPanel=el('details',null,'project-import');
  importPanel.append(el('summary','Import waypoints or GPX'),importHint,importForm);
  pane.append(headingBar,mapTools,rename,editor.form,items,restart,importPanel);
  content.append(rail,pane);
  panel.append(heading,info,status,content);
  panel.addEventListener('toggle',()=>{
    if(panel.open)action(async(account,valid)=>{
      say('Loading project folders…');
      await reload(account,valid);
    });
  });
  root.append(panel);
  return {panel,content,status,folders,foldersBar,folderName,items,importHint,rename,startRename,editor,showCreate,importPanel,restart,mapTools};
}

export function refreshGuestProjects(){
  if(guestMode())action(async(account,valid)=>{await reload(account,valid);});
}

export function showProjects(account,{guestClient:client=null}={}){
  if(!root||(username===account&&guestClient===client))return;
  epoch++;username=account;guestClient=client;model=undefined;busy=false;controls=undefined;editing=null;
  root.hidden=!account&&!guestMode();root.replaceChildren();
  if(root.hidden)return;
  controls=setup();
  controls.panel.open=true;
  say('Loading project folders…');
  action(reload);
  if(location.hash==='#account-projects')root.scrollIntoView({block:'start'});
}

if(root)window.addEventListener(PROJECT_CHANGED,()=>{
  if(username&&controls?.panel.open)action(async(account,valid)=>reload(account,valid));
});
