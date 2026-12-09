const EMPTY={type:'FeatureCollection',features:[]};
export const FALLBACK_LABEL_LAYER='satellite-fallback-labels';
const caption='World Imagery Fallback';

export function fallbackLabelFeature({z,x,y},anchor) {
  if(!Array.isArray(anchor)||anchor.length!==2||!anchor.every(v=>Number.isFinite(v)&&v>0&&v<256))return null;
  const n=2**z;
  const lng=(x+anchor[0]/256)/n*360-180;
  const lat=Math.atan(Math.sinh(Math.PI*(1-2*(y+anchor[1]/256)/n)))*180/Math.PI;
  return {type:'Feature',properties:{caption},geometry:{type:'Point',coordinates:[lng,lat]}};
}

export function createFallbackLabels(map,{fetchTile=async(url,signal)=>{
  const response=await fetch(url,{signal});
  if(!response.ok)throw new Error('Fallback labels unavailable');
  return response.json();
}}={}) {
  const cache=new Map();
  let source,template='',enabled=false,controller,visibleKey='',generation=0;
  function stop(){generation++;controller?.abort();controller=undefined;visibleKey='';}
  async function refresh() {
    if(!enabled||!source||!map.coveringTiles||map.getSource(FALLBACK_LABEL_LAYER)!==source)return;
    const raster=map.getStyle()?.sources['satellite-imagery'];
    if(!raster)return;
    let visible;
    try{
      // Take the exact canonical raster tiles, accounting for rounded zoom,
      // overzooming and mixed LOD under pitch/globe.
      visible=map.coveringTiles({tileSize:raster.tileSize??256,minzoom:raster.minzoom??0,maxzoom:raster.maxzoom??20,roundZoom:true});
    }catch{return;}
    const tiles=new Map();
    for(const {canonical:t} of visible||[])if(t)tiles.set(t.z+'/'+t.x+'/'+t.y,t);
    const key=[...tiles.keys()].sort().join(';');
    if(visibleKey===key)return;
    stop();visibleKey=key;
    const current=++generation,target=source,request=controller=new AbortController(),url=template;
    const features=[],pending=[];
    let failed=false;
    for(const t of [...tiles.values()].slice(0,192)){
      const path=url.replace('{z}',String(t.z)).replace('{x}',String(t.x)).replace('{y}',String(t.y));
      const hit=cache.get(path);
      if(hit&&hit.expiry>Date.now()){
        const feature=fallbackLabelFeature(t,hit.anchor);
        if(feature)features.push(feature);
      }else pending.push([path,t]);
    }
    const emit=()=>{if(current===generation&&enabled&&map.getSource(FALLBACK_LABEL_LAYER)===target)
      target.setData?.({type:'FeatureCollection',features:[...features]});};
    emit();
    let i=0;
    await Promise.all(Array.from({length:Math.min(8,pending.length)},async()=>{
      while(i<pending.length&&!request.signal.aborted){
        const [path,t]=pending[i++];
        try{
          const {anchor}=await fetchTile(path,AbortSignal.any([request.signal,AbortSignal.timeout(15000)]));
          if(request.signal.aborted)return;
          cache.delete(path);cache.set(path,{anchor,expiry:Date.now()+60000});
          if(cache.size>512)cache.delete(cache.keys().next().value);
          const feature=fallbackLabelFeature(t,anchor);
          if(feature)features.push(feature);
        }catch{failed=true;} // An unknown tile is not evidence of fallback.
      }
    }));
    emit();
    if(failed&&current===generation)visibleKey='';
  }
  const start=()=>{if(enabled)stop();};
  const end=()=>void refresh();
  const dispose=()=>{stop();enabled=false;map.off?.('movestart',start);map.off?.('moveend',end);map.off?.('remove',dispose);};
  map.on?.('movestart',start);map.on?.('moveend',end);map.on?.('remove',dispose);
  return {update(next,wanted) {
    const nextSource=map.getSource(FALLBACK_LABEL_LAYER);
    if(next!==template||source!==nextSource||wanted!==enabled){
      stop();template=next;source=nextSource;enabled=wanted;
    }
    if(enabled&&!map.isMoving?.())void refresh();
  }};
}
