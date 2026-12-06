import {fetchHeatmap} from './heatmap.mjs';
import {heatmapTileWindow,processedTileParts} from './processed-heatmap.mjs';
import {heatmapInputKey,heatmapURL} from './heatmap-options.mjs';

const SOURCE='strava-processed',PROTOCOL='qtopo-processed-heat',MAX_CACHE_BYTES=32*1024*1024;
const aborted=()=>new DOMException('Processed heatmap changed','AbortError');
// Analyse only requested tiles. Worker inputs contain a tile and its neighbours,
// never a copy of the complete study. Duplicate requests share one pixel job.
export function createProcessedHeatmapDisplay(map,maplibre,{onStatus=()=>{},onLayerOrder=()=>{},makeWorker=()=>new Worker(new URL('./processed-heatmap-worker.mjs',import.meta.url),{type:'module'}),loadHeatmap=fetchHeatmap,fetchImpl=fetch,workers=Math.min(4,globalThis.navigator?.hardwareConcurrency||2),maxPending=128}={}) {
  workers=Math.max(1,Math.min(4,Math.floor(workers)||1));maxPending=Math.max(workers,Math.floor(maxPending)||128);
  let context=null,sequence=0,settings=null,visible=false,disposed=false,paused=false;
  const slots=[],queue=[],jobs=new Map(),requests=new Set(),cache=new Map();let cacheBytes=0,nextJob=0;
  const remove=()=>{if(map.getLayer(SOURCE))map.removeLayer(SOURCE);if(map.getSource(SOURCE))map.removeSource(SOURCE);};
  function retire(slot) {
    slot.worker.onmessage=slot.worker.onerror=null;slot.worker.terminate();
    const index=slots.indexOf(slot);if(index>=0)slots.splice(index,1);
  }
  function settle(job,error,bytes) {
    if(jobs.get(job.key)!==job)return;
    jobs.delete(job.key);const index=queue.indexOf(job);if(index>=0)queue.splice(index,1);
    for(const interest of job.interests){interest.signal.removeEventListener('abort',interest.cancel);error?interest.reject(error):interest.resolve(bytes);}
    job.interests.clear();
  }
  function cancel(job) {
    const slot=slots.find(slot=>slot.job===job);if(slot)retire(slot);
    settle(job,aborted());pump();
  }
  function cancelPixels({dropCache=false}={}) {
    paused=true;
    for(const controller of requests)controller.abort(aborted());
    for(const job of [...jobs.values()])cancel(job);
    for(const slot of [...slots])retire(slot);
    if(dropCache){cache.clear();cacheBytes=0;}
    paused=false;
  }
  function releaseContext() {
    const c=context;context=null;cancelPixels({dropCache:true});
    // Routing may borrow this input; it then owns the download until completion.
    // Inputs supplied by the route cache are never cancelled by a display change.
    if(c?.controller&&!c.borrowed&&!c.settled)c.controller.abort(aborted());
  }
  function remember(key,bytes) {
    cache.set(key,bytes);cacheBytes+=bytes.byteLength;
    for(const [old,value]of cache){if(cacheBytes<=MAX_CACHE_BYTES)break;cacheBytes-=value.byteLength;cache.delete(old);}
  }
  function pump() {
    if(paused||disposed||!visible)return;
    while(queue.length&&slots.length<workers) {
      let worker;
      try{worker=makeWorker();}catch(error){for(const job of [...queue])settle(job,error);return;}
      const slot={worker,job:null};slots.push(slot);
      worker.onmessage=({data})=>{
        if(!slots.includes(slot))return;
        const job=slot.job;if(!job||data.id!==job.id)return;slot.job=null;
        if(data.error)settle(job,new Error(data.error));
        else {if(context===job.context)remember(job.key,data.bytes);settle(job,null,data.bytes);}
        pump();
      };
      worker.onerror=error=>{if(!slots.includes(slot))return;const job=slot.job;retire(slot);if(job)settle(job,new Error(error.message||'Heatmap processing failed'));pump();};
    }
    for(const slot of slots)if(!slot.job&&queue.length) {
      const job=queue.shift();slot.job=job;
      try {const heat=heatmapTileWindow(job.context.heat,job.x,job.y);slot.worker.postMessage({id:job.id,heat,x:job.x,y:job.y,color:job.color,size:job.size,mode:job.context.mode,strengthCurve:job.context.strengthCurve,roads:job.context.roads,roadBufferMetres:job.context.roadBufferMetres},[heat.data.buffer]);}
      catch(error){slot.job=null;settle(job,error);queueMicrotask(pump);}
    }
  }
  function nativeTile(c,x,y,color,size,signal) {
    signal.throwIfAborted();const key=`${c.id}/${x}/${y}/${color}/${size}`;
    if(cache.has(key)){const bytes=cache.get(key);cache.delete(key);cache.set(key,bytes);return Promise.resolve(bytes);}
    let job=jobs.get(key);
    if(!job) {
      // MapLibre normally aborts off-screen tiles. Bound the backlog as well so
      // rapid panning cannot retain unlimited requests or stale worker inputs.
      while(jobs.size>=maxPending&&queue.length)cancel(queue[0]);
      if(jobs.size>=maxPending)return Promise.reject(aborted());
      job={id:++nextJob,key,context:c,x,y,color,size,interests:new Set()};jobs.set(key,job);queue.push(job);
    }
    return new Promise((resolve,reject)=>{
      const interest={resolve,reject,signal,cancel:()=>{signal.removeEventListener('abort',interest.cancel);job.interests.delete(interest);reject(aborted());if(!job.interests.size)cancel(job);}};
      job.interests.add(interest);signal.addEventListener('abort',interest.cancel,{once:true});pump();
    });
  }
  async function protocol({url},abortController) {
    const parsed=new URL(url),c=context;
    if(!visible||!c?.heat||parsed.hostname!==String(c.id))throw aborted();
    const match=parsed.pathname.match(/^\/(\d+)\/(\d+)\/(\d+)\/([a-z]+)\.png$/);if(!match)throw new Error('Invalid processed heatmap request');
    const [,z,x,y,color]=match,parts=processedTileParts(c.heat,Number(z),Number(x),Number(y));
    const controller=new AbortController(),signal=controller.signal;
    const stop=()=>controller.abort(aborted());
    abortController.signal.addEventListener('abort',stop,{once:true});if(abortController.signal.aborted)stop();
    requests.add(controller);
    const check=()=>{signal.throwIfAborted();if(context!==c||disposed||!visible||color!==settings.heatmapColor)throw aborted();};
    try {
      check();const canvas=new OffscreenCanvas(512,512),draw=canvas.getContext('2d');let next=0;
      if(c.mode==='road-mask') {
        // Preserve the selected Original palette and its source zoom. Only
        // remove road pixels; do not recolour or process the surviving image.
        const tileURL=heatmapURL(c.activity,color,c.source,c.revision).replace('{z}',z).replace('{x}',x).replace('{y}',y);
        const response=await fetchImpl(tileURL,{signal});check();
        if(!response.ok&&response.status!==404)throw new Error('Original heatmap tile could not load');
        if(response.status===404&&c.source!=='global')throw new Error('Selected Strava heatmap source is unavailable');
        if(response.ok&&response.status!==204&&response.headers.get('X-QTopo-Empty')!=='1') {
          const original=await createImageBitmap(await response.blob());
          try{check();draw.drawImage(original,0,0,512,512);}finally{original.close();}
        }
        draw.globalCompositeOperation='destination-out';
        draw.imageSmoothingEnabled=false;
      }
      await Promise.all(Array.from({length:Math.min(workers,parts.length)},async()=>{
        while(next<parts.length){check();const part=parts[next++],bytes=await nativeTile(c,part.x,part.y,color,Math.max(1,part.size),signal);check();
          const image=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
          try{check();if(c.mode==='road-mask'&&part.size<1){const left=Math.floor(part.left),top=Math.floor(part.top);draw.drawImage(image,left,top,Math.ceil(part.left+part.size)-left,Math.ceil(part.top+part.size)-top);}else draw.drawImage(image,part.left,part.top,part.size,part.size);}finally{image.close();}
        }
      }));
      // Availability bounds do not clip raster pixels: mask the actual crop.
      const scale=2**Number(z)*512;
      const px=lon=>(lon+180)/360*scale-Number(x)*512;
      const py=lat=>(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*scale-Number(y)*512;
      const clamp=value=>Math.max(0,Math.min(512,value));
      if(c.mode==='processed') {
        const [west,south,east,north]=c.bounds,left=clamp(px(west)),right=clamp(px(east)),top=clamp(py(north)),bottom=clamp(py(south));
        draw.clearRect(0,0,left,512);draw.clearRect(right,0,512-right,512);draw.clearRect(0,0,512,top);draw.clearRect(0,bottom,512,512-bottom);
      }
      check();const image=await createImageBitmap(canvas);
      try{check();return {data:image};}catch(error){image.close();throw error;}
    }catch(error){if(context===c&&visible&&error.name!=='AbortError')onStatus(`Heatmap unavailable: ${error.message}`);throw error;}finally{stop();requests.delete(controller);abortController.signal.removeEventListener('abort',stop);}
  }
  maplibre.addProtocol(PROTOCOL,protocol);
  function display() {
    const c=context,style=map.getStyle();if(!visible||!c?.heat||disposed||!style)return;
    const before=style.layers.find(l=>l.type==='symbol'||l.id==='boundary')?.id;
    const url=`${PROTOCOL}://${c.id}/{z}/{x}/{y}/${settings.heatmapColor}.png`;
    if(map.getSource(SOURCE)&&style.sources[SOURCE]?.tiles?.[0]!==url)remove();
    const added=!map.getSource(SOURCE);
    if(added) {
      map.addSource(SOURCE,{type:'raster',tiles:[url],tileSize:512,maxzoom:15,...(c.mode==='processed'?{bounds:c.bounds}:{}),attribution:c.mode==='processed'?'Strava Heatmap · effective heat':'Strava Heatmap · road exclusion'});
      map.addLayer({id:SOURCE,type:'raster',source:SOURCE,paint:{'raster-opacity':settings.heatmapOpacity,'raster-fade-duration':0,'raster-resampling':'linear'}},before);
    }
    map.setPaintProperty(SOURCE,'raster-opacity',settings.heatmapOpacity);map.moveLayer?.(SOURCE,before);
    onLayerOrder();
    onStatus(c.mode==='road-mask'?'':`Effective heat · ${{linear:'Linear',sqrt:'Square root','fourth-root':'Fourth root'}[c.strengthCurve]}`);
  }
  return {
    heatmapFor(key,activity,source='global',revision='') {
      if(context?.key!==key||context.inputKey!==heatmapInputKey({heatmapActivity:activity,heatmapSource:source,heatmapRevision:revision})||context.error)return null;
      context.borrowed=true;return context.promise;
    },
    update(value,{key,bounds,heat,roadFilter,strengthCurve='linear'}={}) {
      if(disposed)return;
      const oldColor=settings?.heatmapColor;
      settings=value;visible=!!value.heatmap&&(value.heatmapView==='processed'||!!roadFilter)&&!!key&&!!bounds;
      const mode=value.heatmapView==='processed'?'processed':'road-mask',roads=roadFilter?.roads??null,roadBufferMetres=roadFilter?.bufferMetres;
      if(mode==='road-mask')strengthCurve='linear';
      const inputKey=heatmapInputKey(value);
      if(context&&(context.key!==key||context.inputKey!==inputKey||context.mode!==mode||context.roads!==roads||context.roadBufferMetres!==roadBufferMetres)) {remove();releaseContext();}
      if(!visible){remove();cancelPixels();if(context&&(context.error||context.controller&&!context.borrowed&&!context.settled))releaseContext();onStatus('');return;}
      if(roadFilter&&!roads){remove();cancelPixels();onStatus('Loading roads for heatmap exclusion…');return;}
      if(oldColor!==value.heatmapColor)cancelPixels();
      if(context&&context.strengthCurve!==strengthCurve) {
        // Recolour the existing input, preserving any download borrowed by routing.
        remove();cancelPixels({dropCache:true});context.id=++sequence;context.strengthCurve=strengthCurve;
      }
      if(!context) {
        const c={id:++sequence,key,inputKey,mode,strengthCurve,roads,roadBufferMetres,bounds:bounds.slice(),activity:value.heatmapActivity,source:value.heatmapSource||'global',revision:value.heatmapRevision||'',heat:null,borrowed:false,settled:false,controller:heat?null:new AbortController()};context=c;
        onStatus('Loading heatmap view…');
        try{c.promise=Promise.resolve(heat||loadHeatmap(bounds,{activity:c.activity,source:c.source,revision:c.revision,signal:c.controller.signal,onProgress:(done,total)=>{if(context===c&&visible)onStatus(`Loading heatmap view · ${done}/${total} tiles`);}}));}
        catch(error){c.promise=Promise.reject(error);}
        c.promise.then(result=>{c.settled=true;if(context===c&&!disposed){c.heat=result;display();}}).catch(error=>{c.settled=true;c.error=error;if(context===c&&visible)onStatus(`Heatmap unavailable: ${error.message}`);});
      }
      display();
    },
    dispose(){if(disposed)return;disposed=true;visible=false;remove();releaseContext();maplibre.removeProtocol(PROTOCOL);},
  };
}
