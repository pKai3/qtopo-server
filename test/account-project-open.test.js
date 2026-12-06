const {test}=require('node:test'),assert=require('node:assert/strict');
test('opening a project waypoint switches to Map before centring it',async t=>{
  const {attachSavedPlaces}=await import('../tools/route-review/saved-places.mjs');
  const point=[-123.5,50.4],log=[],node={};
  let controls,opened;
  const replace=(key,value)=>{const old=globalThis[key];globalThis[key]=value;t.after(()=>{globalThis[key]=old;});};
  replace('window',{addEventListener(){}});
  replace('document',{getElementById:key=>key==='account-dialog'?{close(){log.push('close');}}:node,addEventListener(){}});
  replace('fetch',path=>path==='/api/account/session'?new Promise(()=>{}):Promise.resolve({ok:true,json:async()=>({item:{id:'item',kind:'waypoint',name:'Trailhead',point}})}));
  attachSavedPlaces({initialUsername:'alice',createGuestProjectsStore:()=>({expireIfNeeded:()=>false}),openMap:()=>{log.push('map');return new Promise(resolve=>{opened=resolve;});},
    map:{on(){},getStyle(){return null;},getZoom(){return 10;},easeTo(view){log.push(view);}},
    attachAccountNavigation(options){controls=options;return {};}});
  const operation=controls.onItem('waypoint','item');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(log,['map']);
  opened();await operation;
  assert.deepEqual(log,['map',{center:point,zoom:13},'close']);
});
