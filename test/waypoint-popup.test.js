const test=require('node:test'),assert=require('node:assert/strict');
test('waypoint popup permits save only when signed in and preserves pin coordinates',async t=>{
  const {waypointPopupContent}=await import('../tools/route-review/saved-places.mjs');
  const original=global.document;t.after(()=>{global.document=original;});
  global.document={createElement:tag=>({tag,children:[],append(...nodes){this.children.push(...nodes);},setAttribute(){},addEventListener(key,fn){this[key]=fn;}})};
  const event={preventDefault(){}},point=[-116.18,49.22],saved=[],copied=[];
  const guest=waypointPopupContent({point,writeClipboard:async text=>copied.push(text),onSave:async name=>saved.push(name)});
  assert.equal(guest.name,undefined);assert.equal(guest.form.onsubmit,undefined);
  assert.equal(guest.form.children[2].href,'/account/');
  await guest.form.children[1].click();
  assert.deepEqual(copied,['49.220000, -116.180000']);
  const member=waypointPopupContent({point,account:'test-member',onSave:async name=>saved.push(name)});
  member.name.value='   ';await member.form.onsubmit(event);assert.deepEqual(saved,[]);
  member.name.value=' Ridge pin ';await member.form.onsubmit(event);assert.deepEqual(saved,['Ridge pin']);
  const failure=waypointPopupContent({point,account:'test-member',onSave:async()=>{throw Error('Sign in again');}});
  failure.name.value='Unsaved';await failure.form.onsubmit(event);
  assert.equal(failure.form.children.at(-1).textContent,'Sign in again');assert.equal(failure.name.disabled,false);
});

test('existing waypoint can be adjusted without rounding untouched coordinates, or deleted',async t=>{
  const {waypointPopupContent}=await import('../tools/route-review/saved-places.mjs');
  const original=global.document;t.after(()=>{global.document=original;});
  global.document={createElement:tag=>({tag,children:[],append(...nodes){this.children.push(...nodes);},setAttribute(){},addEventListener(key,fn){this[key]=fn;}})};
  const point=[-116.180000123,49.22],log=[],existing={name:'Pass',id:'id'};
  const {form,name}=waypointPopupContent({point,existing,account:'member',parseCoordinate:()=>[-117,50],onSave:(...args)=>log.push(args),onDelete:()=>log.push('delete')});
  assert.equal(name.value,'Pass');
  const event={preventDefault(){}};
  await form.onsubmit(event);assert.deepEqual(log[0],['Pass',point]);
  const coordinates=form.children[2].children[0];coordinates.value='50, -117';
  await form.onsubmit(event);assert.deepEqual(log[1],['Pass',[-117,50]]);
  await form.children[3].children[2].click();assert.equal(log[2],'delete');
});

test('Escape consumes one waypoint layer before the drawer, never on key repeat or closed popups',async()=>{
  const {handleWaypointEscape}=await import('../tools/route-review/saved-places.mjs');
  const log=[],event=(repeat=false)=>({key:'Escape',repeat,preventDefault(){log.push('prevent');},stopPropagation(){log.push('stop');}});
  const actions={close:()=>log.push('close'),cancel:()=>log.push('cancel')};
  assert.equal(handleWaypointEscape(event(),{...actions,isOpen:true,isPicking:true}),true);
  assert.deepEqual(log,['prevent','stop','close']);
  assert.equal(handleWaypointEscape(event(true),{...actions,isOpen:true}),false);
  assert.equal(handleWaypointEscape(event(),actions),false);
  assert.equal(handleWaypointEscape(event(),{...actions,isPicking:true}),true);
  assert.deepEqual(log.slice(3),['prevent','stop','cancel']);
});
