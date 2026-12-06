'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');

function fixture(){
  const doc={};
  const element=tag=>({tag,children:[],attrs:{},listeners:{},isConnected:true,
    append(...items){this.children.push(...items);},
    setAttribute(name,value){this.attrs[name]=value;},
    removeAttribute(name){delete this.attrs[name];},
    toggleAttribute(name,enabled){if(enabled)this.attrs[name]='';else delete this.attrs[name];},
    addEventListener(event,fn){this.listeners[event]=fn;},
    focus(){doc.activeElement=this;},
    select(){this.selected=true;},
    showModal(){this.open=true;},
    close(value){this.open=false;this.returnValue=value;this.listeners.close();},
  });
  doc.createElement=element;
  doc.head=element('head');doc.body=element('body');doc.activeElement=element('button');
  return doc;
}

test('destructive action shows Cancel first, isolates Escape and restores focus without accepting',async()=>{
  const {confirmAction}=await import('../public/action-dialog.mjs'),doc=fixture(),trigger=doc.activeElement;
  const pending=confirmAction({title:'Delete study?',message:'This cannot be undone.',action:'Delete study',danger:true},doc);
  const [dialog]=doc.body.children,[,heading,description,form]=dialog.children,[cancel,yes]=form.children.at(-1).children;
  assert.equal(heading.textContent,'Delete study?');
  assert.equal(description.textContent,'This cannot be undone.');
  assert.equal(dialog.attrs['aria-labelledby'],heading.id);
  assert.equal(dialog.attrs['aria-describedby'],description.id);
  assert.equal(dialog.attrs['data-danger'],'');
  assert.equal(doc.activeElement,cancel);
  assert.equal(yes.textContent,'Delete study');
  assert.equal(await confirmAction({title:'Second action?'},doc),false);
  let stopped=false;
  dialog.listeners.keydown({key:'Escape',stopPropagation(){stopped=true;}});
  assert.equal(stopped,true);
  dialog.close('');
  assert.equal(await pending,false);
  assert.equal(doc.activeElement,trigger);
  const approving=confirmAction({title:'Purge tiles?',action:'Purge'},doc);
  form.onsubmit({preventDefault(){}});
  assert.equal(await approving,true);
  assert.equal(doc.head.children.length,1,'shared styling is loaded only once per document');
});

test('text dialogs validate and failed clipboard permissions expose a selected read-only link',async()=>{
  const {askText,showCopyValue}=await import('../public/action-dialog.mjs'),doc=fixture();
  const pending=askText({title:'Name a copy',fieldLabel:'Title',value:'Draft',action:'Save',
    validate:value=>value.trim()?'':'Enter a title.'},doc);
  const [dialog]=doc.body.children,form=dialog.children.at(-1),[label,input,error]=form.children;
  assert.equal(label.textContent,'Title');
  assert.equal(doc.activeElement,input);
  assert.equal(input.selected,true);
  input.value='  ';form.onsubmit({preventDefault(){}});
  assert.equal(error.textContent,'Enter a title.');
  assert.equal(dialog.open,true);
  input.value='New title';input.oninput();
  assert.equal(error.textContent,'');
  form.onsubmit({preventDefault(){}});
  assert.equal(await pending,'New title');
  const url='https://example.test/tiles/{z}/{x}/{y}',copy=showCopyValue('Copy basemap URL',url,doc);
  assert.equal(input.value,url);
  assert.equal(input.readOnly,true);
  assert.equal(doc.activeElement,input);
  form.onsubmit({preventDefault(){}});
  assert.equal(await copy,true);
  assert.equal(input.value,'','no old copy URL remains in the dialog');
});
