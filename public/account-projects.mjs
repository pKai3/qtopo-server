const root=document.querySelector('#account-projects');
const api='/api/account/projects';
const typeLabel={waypoint:'Waypoint',route:'GPX route',study:'Routing study'};
const maxGpxBytes=2*1024**2;
let username=null,epoch=0,selected='',busy=false,model,controls;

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
const projectAction=(action,body,account)=>accountRequest(api+'/'+action,account,body);
function action(work){
  if(busy||!username)return;
  const account=username,current=epoch,valid=()=>current===epoch;
  busy=true;controls.panel.setAttribute('aria-busy','true');
  void (async()=>{
    try{await work(account,valid);}
    catch(error){if(valid())say(error.message||'Could not update project folders.',true);}
    finally{if(valid()){busy=false;controls.panel.removeAttribute('aria-busy');}}
  })();
}
async function reload(account,valid){
  const [projects,storage]=await Promise.all([
    accountRequest(api,account),
    accountRequest('/api/account/study-storage',account).catch(()=>null),
  ]);
  if(!valid())return;
  model={...projects,studyState:new Map(storage?.items?.map(item=>[item.id,item])||[])};
  if(selected&&!model.projects.some(p=>p.id===selected))selected='';
  render();
}
function safeFilename(name){return name.replace(/[^\p{L}\p{N}_. -]/gu,'_').trim().slice(0,120)||'route';}
function downloadRoute(item){
  action(async(account,valid)=>{
    const {item:record}=await accountRequest('/api/account/library/'+encodeURIComponent(item.id),account);
    if(!valid())return;
    const href=URL.createObjectURL(new Blob([record.gpx],{type:'application/gpx+xml'}));
    const a=link('',href);
    a.download=safeFilename(record.name)+'.gpx';a.click();
    setTimeout(()=>URL.revokeObjectURL(href),1000);
  });
}
function row(item){
  const li=el('li',null,'account-row');
  const main=el('div',null,'account-person');
  const tools=el('div',null,'account-actions');
  let href,detail=typeLabel[item.kind];
  if(item.kind==='waypoint'&&Array.isArray(item.point))
    href='/?view='+encodeURIComponent([...item.point,15,0,0].join(','));
  if(item.kind==='route'){
    href='/?viewRoute=saved&route='+encodeURIComponent(item.id);
    tools.append(button('Download GPX',{className:'secondary',click:()=>downloadRoute(item)}));
  }
  if(item.kind==='study'){
    const state=model.studyState.get(item.id);
    const unavailable=state&&!state.routingReady&&state.state!==undefined;
    if(unavailable){
      href=state.hasGpx?'/?viewRoute=study&route='+encodeURIComponent(item.id):'#account-saved-studies';
      detail+=state.state==='released'?' · terrain released':' · terrain not ready';
    }else href='/routing/?savedStudy='+encodeURIComponent(item.id);
  }
  const title=el('strong');
  if(href)title.append(link(item.name,href));
  else title.textContent=item.name;
  main.append(title,el('small',detail));
  if(model.projects.length){
    const move=el('form',null,'project-move');
    const target=el('select');
    target.setAttribute('aria-label','Move '+item.name+' to project folder');
    target.append(option('Unfiled',''),...model.projects.map(p=>option(p.name,p.id)));
    target.value=item.projectId||'';
    const submit=button('Move',{type:'submit',className:'secondary'});
    submit.disabled=true;
    target.addEventListener('change',()=>{submit.disabled=target.value===(item.projectId||'');});
    move.onsubmit=event=>{
      event.preventDefault();
      const id=target.value||null;
      if((id||'')===(item.projectId||''))return;
      const name=id?model.projects.find(p=>p.id===id)?.name:'Unfiled';
      action(async(account,valid)=>{
        await projectAction('move',{id:item.id,kind:item.kind,projectId:id},account);
        await reload(account,valid);
        if(valid()){say('Moved '+item.name+' to '+name+'.');controls.folder.focus();}
      });
    };
    move.append(target,submit);
    tools.append(move);
  }
  li.append(main,tools);
  return li;
}
function render(){
  const {folder,foldersBar,items,importHint,rename}=controls;
  folder.replaceChildren(option('Unfiled',''),...model.projects.map(p=>option(p.name,p.id)));
  folder.value=selected;
  const project=model.projects.find(p=>p.id===selected);
  foldersBar.hidden=!project;
  rename.hidden=true;
  const selectedItems=model.items.filter(item=>(item.projectId||'')===selected);
  items.replaceChildren(...(selectedItems.length?selectedItems.map(row):[
    el('li',selected?'This project is empty. Open Unfiled or another project to move saved items here.':'No unfiled items. Save a waypoint or routing study on the map, or import a GPX file below.'),
  ]));
  importHint.textContent=project?'This GPX will be added to '+project.name+'.':'This GPX will be saved in Unfiled.';
}
function nameField(){
  const input=el('input');input.type='text';input.required=true;input.maxLength=100;
  input.autocomplete='off';return input;
}
function selectProject(id){
  selected=id;render();controls.folder.focus();
}
function formRow(){return el('form',null,'project-form-row');}
function setup(){
  const panel=el('details',null,'account-project-panel');
  const heading=el('summary','Projects');
  const info=el('p','Keep saved waypoints, GPX routes and routing studies together. Moving an item doesn’t change its contents.');
  const status=el('p',null,'project-status');
  status.setAttribute('role','status');
  const create=formRow(),name=nameField();
  const createButton=button('Create folder',{type:'submit'});
  create.append(label('New project folder',name),createButton);
  create.onsubmit=event=>{
    event.preventDefault();
    const requested=name.value.trim();
    action(async(account,valid)=>{
      const {project}=await projectAction('create',{name:requested},account);
      if(!valid())return;
      name.value='';selected=project.id;
      await reload(account,valid);
      if(valid()){say('Created '+project.name+'.');controls.folder.focus();}
    });
  };
  const browse=el('div',null,'project-folder-bar'),folder=el('select');
  const foldersBar=el('div',null,'project-folder-actions');
  const rename=formRow(),newName=nameField();
  rename.hidden=true;
  const startRename=button('Rename',{className:'secondary',click:()=>{
    newName.value=model.projects.find(p=>p.id===selected)?.name||'';
    rename.hidden=false;newName.focus();newName.select();
  }});
  rename.append(label('Rename folder',newName),button('Save name',{type:'submit'}),
    button('Cancel',{className:'secondary',click:()=>{rename.hidden=true;startRename.focus();}}));
  rename.onsubmit=event=>{
    event.preventDefault();
    const id=selected,name=newName.value.trim();
    action(async(account,valid)=>{
      const {project}=await projectAction('rename',{id,name},account);
      await reload(account,valid);
      if(valid()){say('Renamed to '+project.name+'.');controls.folder.focus();}
    });
  };
  foldersBar.append(startRename,button('Delete folder',{className:'danger',click:()=>{
    const project=model.projects.find(p=>p.id===selected);
    if(!project||!window.confirm('Delete the folder “'+project.name+'”? Its saved items will move to Unfiled, not be deleted.'))return;
    action(async(account,valid)=>{
      await projectAction('remove',{id:project.id,confirm:true},account);
      if(!valid())return;
      selected='';
      await reload(account,valid);
      if(valid()){say('Folder deleted. Its items are now Unfiled.');controls.folder.focus();}
    });
  }}));
  folder.addEventListener('change',()=>selectProject(folder.value));
  browse.append(label('View folder',folder),foldersBar);
  const items=el('ul',null,'account-list project-items');
  const importTitle=el('h4','Import a GPX file');
  const importHint=el('p',null,'project-hint');
  const importForm=formRow(),file=el('input');
  file.type='file';file.accept='.gpx,application/gpx+xml';file.required=true;
  importForm.append(label('GPX track (up to 2 MiB)',file),button('Import GPX',{type:'submit',className:'secondary'}));
  importForm.onsubmit=event=>{
    event.preventDefault();
    const picked=file.files[0],target=selected;
    if(!picked||!picked.size||picked.size>maxGpxBytes)return say('Choose a GPX track no larger than 2 MiB.',true);
    action(async(account,valid)=>{
      const gpx=await picked.text();
      if(!valid())return;
      const name=picked.name.replace(/\.gpx$/i,'').trim().slice(0,120)||'Imported GPX';
      const {item}=await accountRequest('/api/account/library/save',account,{kind:'route',name,gpx});
      if(!valid())return;
      file.value='';
      if(target){
        try{
          await projectAction('move',{id:item.id,kind:'route',projectId:target},account);
        }catch{
          if(!valid())return;
          selected='';await reload(account,valid);
          if(valid())say('GPX saved in Unfiled. Could not move it to the selected folder.',true);
          return;
        }
      }
      await reload(account,valid);
      if(valid())say('GPX imported.');
    });
  };
  const content=el('div',null,'project-content');
  content.hidden=true;
  content.append(create,browse,rename,items,importTitle,importHint,importForm);
  panel.append(heading,info,status,content);
  panel.addEventListener('toggle',()=>{
    if(panel.open)action(async(account,valid)=>{
      say('Loading project folders…');
      await reload(account,valid);
      if(valid()){content.hidden=false;say('');}
    });
  });
  root.append(panel);
  return {panel,status,folder,foldersBar,items,importHint,rename};
}

export function showProjects(account){
  if(!root||username===account)return;
  epoch++;username=account;selected='';model=undefined;busy=false;controls=undefined;
  root.hidden=!account;root.replaceChildren();
  if(!account)return;
  controls=setup();
  if(location.hash==='#account-projects'){
    controls.panel.open=true;
    root.scrollIntoView({block:'start'});
  }
}
