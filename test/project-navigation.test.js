'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {attachProjectNavigation,PROJECT_CHANGED,accountFrameMessage,accountMessage}=require('../public/account-nav.mjs');

function fakePage({session={enabled:true,username:'alexa'},localProjects={projects:[
  {id:'base',name:'Default'},{id:'ridge',name:'Range planning'},
],activeId:'base'},activation,pathname='/',accountTrigger}={}){
  const status={textContent:''},wrapper={hidden:true,querySelector:()=>status};
  const select={value:'',disabled:false,title:'',parentElement:wrapper,options:[],
    addEventListener(){},replaceChildren(...options){this.options=options;},focus(){}};
  const target=new EventTarget(),calls=[],navigations=[];
  let actualProject=localProjects.activeId;
  const doc={querySelector:query=>query==='[data-project-selector]'?select:accountTrigger,createElement:tag=>({tag}),
    getElementById:id=>({scrollIntoView:()=>navigations.push('#'+id)})};
  const loc={pathname,assign:path=>navigations.push(path)};
  const response=(json,status=200)=>({ok:status>=200&&status<300,status,json:async()=>json});
  const request=async(path,options)=>{
    calls.push({path,options});
    if(path==='/api/account/session')return response(session);
    if(path==='/api/account/projects')return response({...localProjects,activeId:actualProject});
    if(path==='/api/account/projects/activate'){
      const {id}=JSON.parse(options.body),result=await activation?.(id);
      if(result)return response({error:result.message},result.status);
      actualProject=id;
      return response({ok:true,activeId:id});
    }
    assert.fail('Unexpected project path '+path);
  };
  const nav=attachProjectNavigation({doc,target,request,loc});
  return {select,wrapper,status,calls,navigations,target,nav};
}

test('navbar shows the account active project and changes it only after authorised confirmation',async()=>{
  let complete;
  const gate=new Promise(resolve=>{complete=resolve;});
  const page=fakePage({activation:()=>gate});
  const {select,wrapper,calls,target,nav,status}=page;
  await nav.refresh();
  assert.equal(wrapper.hidden,false);
  assert.equal(select.title,'Active project: Default');
  assert.deepEqual(select.options.map(({value,textContent})=>[value,textContent]),[
    ['base','Default'],['ridge','Range planning'],['manage-projects','Manage projects…'],
  ]);
  let notified=0;
  target.addEventListener(PROJECT_CHANGED,()=>notified++);
  select.value='ridge';
  const pending=nav.selectProject();
  assert.equal(select.disabled,true);
  assert.equal(select.value,'base','the previous project stays indicated during the request');
  assert.equal(notified,0);
  const activation=calls.find(call=>call.path.endsWith('/activate'));
  assert.deepEqual(activation.options,{method:'POST',headers:{'X-QTopo-Account':'alexa','Content-Type':'application/json'},body:'{"id":"ridge"}'});
  complete();await pending;
  assert.equal(select.disabled,false);
  assert.equal(select.value,'ridge');
  assert.equal(select.title,'Active project: Range planning');
  assert.equal(status.textContent,'Active project: Range planning');
  assert.equal(notified,1);
});
test('a failed switch does not change the active folder, and project management uses Account',async()=>{
  const {select,status,nav,navigations}=fakePage({activation:async()=>({status:503,message:'Try again later.'})});
  await nav.refresh();select.value='ridge';await nav.selectProject();
  assert.equal(select.value,'base');
  assert.equal(status.textContent,'Try again later.');
  select.value='manage-projects';await nav.selectProject();
  assert.deepEqual(navigations,['/account/#account-projects']);
});
test('signed-out mode indicates Default without reading saved folders or writing guest state',async()=>{
  let opened=0;
  const {select,calls,nav}=fakePage({session:{enabled:true},accountTrigger:{click(){opened++;}}});
  await nav.refresh();
  assert.equal(select.value,'temporary-default');
  assert.match(select.title,/Temporary Default/);
  await nav.selectProject();
  select.value='manage-projects';await nav.selectProject();
  assert.equal(opened,1);
  assert.ok(calls.every(call=>call.path==='/api/account/session'&&!call.options.method));
  const disabled=fakePage({session:{enabled:false}});
  await disabled.nav.refresh();
  assert.equal(disabled.wrapper.hidden,true);
});
test('Map and Routing give the remaining toolbar to Projects; Status remains on administrative pages',async()=>{
  for(const [filename,showStatus] of [['../public/index.html',false],['../tools/route-review/index.html',false],['../public/account-page.html',true],['../admin/status.html',true]]){
    const page=await fs.readFile(require.resolve(filename),'utf8');
    const nav=page.match(/<nav[^>]+aria-label="QTopo pages"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(nav,filename);
    assert.match(nav,/(?:Account|Sign in)<\/(?:button|a)>\s*<span class="project-nav" hidden><select aria-label="Active project" data-project-selector>/,filename);
    assert.equal(/<a href="\/status"/.test(nav),showStatus,filename);
  }
});
test('only the trusted Account frame can request project navigation refresh',()=>{
  const origin='https://example.test',source={},data=accountMessage('projects');
  assert.deepEqual(accountFrameMessage({origin,source,data},origin,source),{type:'projects'});
  assert.equal(accountFrameMessage({origin,source:{},data},origin,source),null);
  assert.equal(accountFrameMessage({origin:'https://untrusted.test',source,data},origin,source),null);
});

test('project switches use authenticated route identity and newer route opens win',async()=>{
  const {activateProjectForOpenedItem}=await import('../public/account-nav.mjs');
  const calls=[],notified=[];let current=1,release;
  const request=async(url,options)=>{
    const body=JSON.parse(options.body);calls.push({url,body,account:options.headers['X-QTopo-Account']});
    if(body.caseId==='study-old')await new Promise(r=>{release=r;});
    return {ok:true,json:async()=>({activeId:body.caseId||body.id})};
  };
  const old=activateProjectForOpenedItem({kind:'study',caseId:'study-old'},{account:'alice',current:()=>current===1,request,onActivated:()=>notified.push('old')});
  await new Promise(r=>setImmediate(r));current=2;
  const fresh=activateProjectForOpenedItem({kind:'route',id:'route-new'},{account:'alice',current:()=>current===2,request,onActivated:()=>notified.push('new')});
  assert.equal(calls.length,1,'the new activation waits until the older request completes');
  release();
  assert.equal(await old,false);assert.equal(await fresh,true);assert.deepEqual(notified,['new']);
  assert.deepEqual(calls.map(({url,account})=>[url,account]),[
    ['/api/account/projects/activate-item','alice'],['/api/account/projects/activate-item','alice']]);
  const skipped=await activateProjectForOpenedItem({kind:'study',caseId:'demo'},{request});
  assert.equal(skipped,false);assert.equal(calls.length,2);
});
