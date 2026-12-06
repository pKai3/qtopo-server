import { confirmAction } from './action-dialog.mjs';
const endpoint='/api/account/routing-profiles';

export async function accountRoutingProfiles(username,{request=fetch,body}={}){
  const headers={'X-QTopo-Account':username};
  const response=await request(endpoint,body?{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)}
    :{cache:'no-store',headers});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw Object.assign(new Error(result.error||'Could not load saved routing profiles.'),{status:response.status});
  if(!Number.isSafeInteger(result.revision)||result.revision<0||!Array.isArray(result.profiles))throw new Error('Could not read saved routing profiles.');
  return {profiles:result.profiles,revision:result.revision};
}

export function routingProfilesFile(profiles){
  // Same v1 envelope accepted by Routing's Import, using server-normalized profiles.
  return JSON.stringify({type:'qtopo-routing-profiles',version:1,profiles},null,2);
}

export function createRoutingProfileLibrary({read=(user,body)=>accountRoutingProfiles(user,{body}),
  confirm=name=>confirmAction({title:'Delete routing profile?',message:'“'+name+'” will be removed. Current routing settings and saved studies won’t change.',action:'Delete profile',danger:true}),
  onChanged=()=>{},render=()=>{},download=()=>{}}={}){
  let user=null,epoch=0,model=null,busy=false,pending=false,notice='';
  const draw=()=>render({user,profiles:model?.profiles??[],busy,notice});
  async function refresh(){
    if(!user)return;
    if(busy){pending=true;return;}
    const turn=++epoch,identity=user;
    busy=true;
    if(!model)notice='Loading saved routing profiles…';
    draw();
    try{
      const data=await read(identity);
      if(turn!==epoch)return;
      model=data;notice=model.profiles.length?'':'No saved routing profiles yet.';
    }catch(error){
      if(turn!==epoch)return;
      model=null;notice=error.message;
    }finally{
      if(turn===epoch){
        busy=false;draw();
        if(pending){pending=false;void refresh();}
      }
    }
  }
  async function remove(id){
    const profile=model?.profiles.find(item=>item.id===id);
    if(busy||!user||!profile)return false;
    const turn=++epoch,identity=user;
    busy=true;
    try{
      if(!await confirm(profile.name)||turn!==epoch)return false;
      notice='Deleting profile…';draw();
      const data=await read(identity,{revision:model.revision,profiles:model.profiles.filter(item=>item.id!==id)});
      if(turn!==epoch)return false;
      model=data;notice='Deleted “'+profile.name+'”.';onChanged();
      return true;
    }catch(error){
      if(turn===epoch){
        notice=error.status===409?'Profiles changed elsewhere. Refresh and confirm again before deleting.':error.message;
        if(error.status===401||error.status===409)model=null;
      }
      return false;
    }finally{
      if(turn===epoch){
        busy=false;draw();
        if(pending){pending=false;void refresh();}
      }
    }
  }
  function exportFile(id){
    if(!model||busy)return false;
    const profiles=id===undefined?model.profiles:model.profiles.filter(profile=>profile.id===id);
    if(!profiles.length)return false;
    download(routingProfilesFile(profiles),id===undefined?'qtopo-routing-profiles.json':'qtopo-routing-profile.json');
    return true;
  }
  return {setUser(identity){
    if(identity!==user){user=identity;epoch++;model=null;busy=false;pending=false;notice='';draw();}
    if(user)void refresh();
  },refresh,remove,exportFile};
}

export function attachAccountRoutingProfiles({doc=document,onChanged}={}){
  const panel=doc.getElementById('account-routing-profiles');
  const list=doc.getElementById('account-routing-profile-list'),status=doc.getElementById('account-routing-profile-status');
  const all=doc.getElementById('account-routing-profiles-export'),refresh=doc.getElementById('account-routing-profiles-refresh');
  const node=(tag,text,className)=>Object.assign(doc.createElement(tag),{...(text?{textContent:text}:{}),...(className?{className}:{})});
  const button=(label,style,action,name,disabled)=>{
    const b=node('button',label,style);b.type='button';b.disabled=disabled;
    b.setAttribute('aria-label',label+' '+name);b.addEventListener('click',action);
    return b;
  };
  const library=createRoutingProfileLibrary({onChanged,
    download(text,filename){
      const url=URL.createObjectURL(new Blob([text],{type:'application/json'}));
      const a=node('a');a.href=url;a.download=filename;a.hidden=true;panel.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    },
    render({user,profiles,busy,notice}){
      panel.hidden=!user;status.textContent=notice;all.disabled=busy||!profiles.length;refresh.disabled=busy;
      list.replaceChildren(...profiles.map(profile=>{
        const li=node('li',null,'account-row'),actions=node('div',null,'account-actions');
        actions.append(button('Export','secondary',()=>library.exportFile(profile.id),profile.name,busy),
          button('Delete','danger',()=>{void library.remove(profile.id).then(deleted=>{if(deleted)refresh.focus();});},profile.name,busy));
        li.append(node('strong',profile.name,'account-person'),actions);return li;
      }));
    },
  });
  all.addEventListener('click',()=>library.exportFile());
  refresh.addEventListener('click',()=>void library.refresh());
  return library;
}
