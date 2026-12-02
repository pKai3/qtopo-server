const {test}=require('node:test');
const assert=require('node:assert/strict');

test('3D terrain survives style changes and toggles while tiles are loading',async()=>{
  const {attachMapTerrain,TERRAIN_SOURCE}=await import('../public/map-terrain.mjs');
  const listeners=new Map(),sources={},saved=new Map();let terrain=null,pitch=0,style={layers:[]},button;
  const document={createElement:tag=>({append(node){button=node;},setAttribute(k,v){this[k]=v;},remove(){}})};
  const map={isStyleLoaded:()=>false,getStyle:()=>style,getSource:id=>sources[id],addSource:(id,s)=>sources[id]=s,removeSource:id=>delete sources[id],
    getTerrain:()=>terrain,setTerrain:value=>terrain=value,getPitch:()=>pitch,easeTo:value=>pitch=value.pitch,
    on:(event,fn)=>listeners.set(event,fn),off:event=>listeners.delete(event),addControl:c=>c.onAdd(map)};
  const location={href:'https://example.test/?terrain=mapterhorn',search:'?terrain=mapterhorn'},urls=[];
  const control=attachMapTerrain(map,{document,location,history:{replaceState:(_,__,url)=>urls.push(String(url))},storage:{setItem:(k,v)=>saved.set(k,v)}});
  listeners.get('style.load')();assert.equal(terrain.source,TERRAIN_SOURCE);assert.equal(pitch,55);
  button.onclick();assert.equal(terrain,null);assert.equal(sources[TERRAIN_SOURCE],undefined);assert.equal(pitch,0);
  button.onclick();assert.equal(terrain.source,TERRAIN_SOURCE,'pending tile downloads do not prevent activating terrain');
  assert.equal(saved.get('qtopo-terrain'),'mapterhorn');assert.match(urls.at(-1),/terrain=mapterhorn/);
  delete sources[TERRAIN_SOURCE];terrain=null;listeners.get('style.load')();assert.equal(terrain.source,TERRAIN_SOURCE);
  style=undefined;button.onclick();listeners.get('style.load')();assert.equal(terrain,null,'preference changed during reload is applied to the next style');
  control.onRemove();assert.equal(listeners.size,0);
});
