const clients=new WeakMap();

function modal(doc){
  if(clients.has(doc))return clients.get(doc);
  const make=(tag,text)=>Object.assign(doc.createElement(tag),{textContent:text??''});
  const styles=doc.createElement('link');
  styles.rel='stylesheet';styles.href=new URL('./action-dialog.css',import.meta.url).href;
  doc.head.append(styles);
  const dialog=make('dialog'),icon=make('div'),heading=make('h2'),description=make('p');
  const form=make('form'),label=make('label'),input=make('input'),error=make('p');
  const controls=make('div'),cancel=make('button','Cancel'),accept=make('button');
  dialog.className='qtopo-action-dialog';icon.className='qtopo-dialog-icon';
  icon.setAttribute('aria-hidden','true');
  icon.innerHTML='<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v4m0 4h.01"/></svg>';
  heading.id='qtopo-action-title';description.id='qtopo-action-description';input.id='qtopo-action-input';
  error.id='qtopo-action-error';error.className='qtopo-action-error';error.setAttribute('aria-live','polite');
  dialog.setAttribute('aria-labelledby',heading.id);dialog.setAttribute('aria-describedby',description.id);
  label.htmlFor=input.id;input.type='text';input.autocomplete='off';input.setAttribute('aria-describedby',error.id);
  form.className='qtopo-dialog-form';controls.className='qtopo-dialog-actions';
  cancel.type='button';accept.type='submit';accept.className='qtopo-dialog-accept';
  cancel.onclick=()=>dialog.close('cancel');
  controls.append(cancel,accept);form.append(label,input,error,controls);dialog.append(icon,heading,description,form);doc.body.append(dialog);
  // Escape closes only this dialog, not a routing interaction or Account iframe.
  dialog.addEventListener('keydown',event=>{if(event.key==='Escape')event.stopPropagation();});
  let active=null;
  dialog.addEventListener('close',()=>{
    const current=active;if(!current)return;
    active=null;input.value='';
    if(current.focus?.isConnected)current.focus.focus({preventScroll:true});
    current.resolve(dialog.returnValue==='accept'?current.answer:null);
  });
  form.onsubmit=event=>{
    event.preventDefault();
    if(!active)return;
    const answer=active.mode==='input'?input.value:true;
    const message=active.validate?.(answer);
    if(message){error.textContent=message;input.setAttribute('aria-invalid','true');input.focus();return;}
    active.answer=answer;dialog.close('accept');
  };
  input.oninput=()=>{error.textContent='';input.removeAttribute('aria-invalid');};
  const open=({mode,title,message='',action='Continue',danger=false,fieldLabel='Value',value='',validate,inputMode='text'})=>{
    if(active||dialog.open)return Promise.resolve(null);
    heading.textContent=title;description.textContent=message;
    dialog.toggleAttribute('data-danger',danger);
    label.hidden=input.hidden=mode==='confirm';
    label.textContent=fieldLabel;input.readOnly=mode==='copy';input.value=value;input.inputMode=inputMode;
    input.removeAttribute('aria-invalid');error.textContent='';cancel.hidden=mode==='copy';accept.textContent=action;dialog.returnValue='';
    const focus=doc.activeElement;
    return new Promise(resolve=>{
      active={focus,resolve,mode,validate};
      dialog.showModal();
      if(mode==='confirm')cancel.focus({preventScroll:true});
      else{input.focus({preventScroll:true});input.select();}
    });
  };
  clients.set(doc,open);
  return open;
}

export async function confirmAction(options,doc=document){return await modal(doc)({...options,mode:'confirm'})===true;}
export function askText(options,doc=document){return modal(doc)({...options,mode:'input'});}
export function showCopyValue(title,value,doc=document){
  return modal(doc)({mode:'copy',title,value,fieldLabel:'Link',action:'Done',message:'The link is selected. Copy it with your browser’s Copy command.'});
}
