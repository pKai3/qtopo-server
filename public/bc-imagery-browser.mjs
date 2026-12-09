// Opt-in on the Map page. Unsupported tiles and failures use the original
// HTTP endpoint, including all international and cross-boundary composites.
export const supportsBrowserRegional=()=>!!(globalThis.Worker&&globalThis.OffscreenCanvas&&globalThis.createImageBitmap);
export function installBrowserRegionalImagery(maplibre,{onProcessed}={}) {
  if(!supportsBrowserRegional()||!maplibre.addProtocol)return null;
  const prefix='qtopo-regional://', idle=[];
  let running=0;
  const limit=Math.max(1,Math.min(4,(navigator.hardwareConcurrency||2)-1));
  const queue=[];
  const eligible=url=>{
    const match=/\/satellite\/best-regional\/(\d+)\/(\d+)\/(\d+)\.img$/.exec(url.pathname);
    if(!match)return false;
    const [z,x,y]=match.slice(1).map(Number),n=2**z;
    if(z<12||z>17)return false;
    // Broad routing hint only. The server validates whether the actual
    // regional tile can be composed safely in the browser.
    const lng=t=>t/n*360-180, lat=t=>Math.atan(Math.sinh(Math.PI*(1-2*t/n)))*180/Math.PI;
    return lng(x+1)>=-142&&lng(x)<=-113&&lat(y)>=47&&lat(y+1)<=61;
  };
  function next(){
    while(running<limit&&queue.length){
      const job=queue.shift();
      if(job.signal.aborted){job.resolve(null);continue;}
      let worker=idle.pop();
      try{worker??=new Worker(new URL('./bc-imagery-browser-worker.mjs',import.meta.url),{type:'module'});}
      catch{job.resolve(null);continue;}
      running++;
      const finish=(bytes,keep)=>{
        job.signal.removeEventListener('abort',abort);
        worker.onmessage=worker.onerror=null;
        if(keep)idle.push(worker);else worker.terminate();
        running--;job.resolve(bytes||null);next();
      };
      const abort=()=>finish(null,false);
      job.signal.addEventListener('abort',abort,{once:true});
      worker.onmessage=({data})=>finish(data.bytes,true);
      worker.onerror=()=>finish(null,false);
      try{worker.postMessage({url:job.url});}catch{finish(null,false);}
    }
  }
  maplibre.addProtocol('qtopo-regional',async(params,abort)=>{
    const requested=new URL(params.url.slice(prefix.length),location.origin),signal=abort.signal;
    signal.throwIfAborted();
    let data;
    if(eligible(requested)&&queue.length<96)
      data=await new Promise(resolve=>{
        const job={url:requested.href,signal,resolve};
        const remove=()=>{const i=queue.indexOf(job);if(i>=0){queue.splice(i,1);job.resolve(null);}};
        job.resolve=value=>{signal.removeEventListener('abort',remove);resolve(value);};
        signal.addEventListener('abort',remove,{once:true});
        queue.push(job);next();
      });
    signal.throwIfAborted();
    if(data){onProcessed?.();return {data};}
    const result=await fetch(requested,{signal,headers:params.headers,credentials:params.credentials});
    if(!result.ok)throw new Error('Regional imagery unavailable ('+result.status+')');
    return {data:await result.arrayBuffer(),cacheControl:result.headers.get('cache-control')||undefined,expires:result.headers.get('expires')||undefined};
  });
  return urls=>urls.map(url=>prefix+url);
}
