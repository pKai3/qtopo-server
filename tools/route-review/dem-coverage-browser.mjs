import {coverageColor, coveragePaint, fetchCoverageJSON, mapterhornCoverageURL, studyCoverageLayers} from './study-elevation.mjs';
import {reviewPath} from './urls.mjs';

const OVERLAY='dem-coverage-browser';
const MAX_LATITUDE=85.051128;
const VIEW_PROVIDERS=studyCoverageLayers([-180,-85,180,85],'mapterhorn');
const MAX_CACHED_VIEWS=12;
const REQUEST_VIEW_SCALE=1.5;
const covers=(a,b)=>a[0]<=b[0]&&a[1]<=b[1]&&a[2]>=b[2]&&a[3]>=b[3];
const empty=()=>({type:'FeatureCollection',features:[]});
const roundOut=(value,fn)=>fn(value*1e5)/1e5;
const intersects=(a,b)=>a[0]<b[2]&&a[2]>b[0]&&a[1]<b[3]&&a[3]>b[1];

export function coverageViewportWindows(bounds,provider,scale=1) {
  if(!bounds.every(Number.isFinite)||bounds[0]>=bounds[2]||bounds[1]>=bounds[3])return [];
  const [westEdge,southEdge,eastEdge,northEdge]=bounds;
  const dx=(eastEdge-westEdge)*(scale-1)/2,dy=(northEdge-southEdge)*(scale-1)/2;
  const [w,s,e,n]=[westEdge-dx,southEdge-dy,eastEdge+dx,northEdge+dy];
  const south=Math.max(-MAX_LATITUDE,roundOut(s,Math.floor)),north=Math.min(MAX_LATITUDE,roundOut(n,Math.ceil));
  if(north<=south)return [];
  const width=e-w,west=((w+180)%360+360)%360-180;
  const ranges=width>=360?[[-180,180]]:west+width<=180?[[west,west+width]]:[[west,180],[-180,west+width-360]];
  return ranges.map(([left,right])=>[Math.max(-180,roundOut(left,Math.floor)),south,Math.min(180,roundOut(right,Math.ceil)),north])
    .filter(b=>b[0]<b[2]&&intersects(b,provider.bounds))
    .map(b=>b.map((value,index)=>provider.id==='mapterhorn'?value:index<2?Math.max(value,provider.bounds[index]):Math.min(value,provider.bounds[index])));
}

export function coverageLegendRows(results) {
  const rows=new Map();
  for(const {sources=[]} of results)for(const row of sources)
    if(!rows.has(row.id))rows.set(row.id,row);
  return [...rows.values()].sort((a,b)=>(a.resolutionMetres??Infinity)-(b.resolutionMetres??Infinity)||a.id.localeCompare(b.id));
}

export function attachDEMCoverageBrowser(map,{container,providerSelect,status,legend,sourceLink,retry,isSuspended=()=>false,fetchImpl=fetch}) {
  const doc=container.ownerDocument;
  for(const provider of VIEW_PROVIDERS){
    const option=doc.createElement('option');option.value=provider.id;
    option.textContent=provider.id==='canada-hrdem'?'Canada HRDEM':provider.label;
    providerSelect.append(option);
  }
  const cachedViews=new Map();
  let selected='',lastKey='',timer,controller,data=empty(),disposed=false;
  const updateDisplay=()=>{
    const source=map.getSource(OVERLAY);
    if(source){source.setData(data);return;}
    if(!data.features.length||!map.getStyle())return;
    const before=map.getLayersOrder().find(id=>id==='boundary'||id==='study-bounds-halo'||map.getLayer(id)?.type==='symbol');
    map.addSource(OVERLAY,{type:'geojson',data});
    const color=coveragePaint();
    map.addLayer({id:OVERLAY+'-fill',type:'fill',source:OVERLAY,paint:{'fill-color':color,'fill-opacity':.28}},before);
    map.addLayer({id:OVERLAY+'-outline',type:'line',source:OVERLAY,paint:{'line-color':color,'line-width':1,'line-opacity':['case',['==',['get','overview'],true],0,.8]}},before);
  };
  function setLegend(rows){
    legend.hidden=!rows.length;
    legend.replaceChildren(...rows.map(row=>{
      const item=doc.createElement('li'),swatch=doc.createElement('span');
      swatch.className='study-coverage-swatch';
      swatch.style.setProperty('--coverage-color',coverageColor(row.resolutionMetres));
      swatch.setAttribute('aria-hidden','true');
      const name=row.id==='glo30'?'Copernicus GLO-30':row.name;
      const detail=row.id==='glo30'?'':Number.isFinite(row.resolutionMetres)?` · ${row.resolutionMetres} m grid`:'';
      item.append(swatch,doc.createTextNode(name+detail));
      return item;
    }));
  }
  function applyView(view){
    data=view.data;
    updateDisplay();
    setLegend(view.rows);
    status.textContent=view.label;
  }
  function cachedCandidate(provider,windows,overview){
    const candidates=[...cachedViews.values()].reverse().filter(view=>view.provider===provider);
    // A previously fetched window can serve a more closely zoomed view.
    // Do not substitute detailed coverage for a requested overview or vice versa.
    const complete=candidates.find(view=>view.overview===overview&&windows.every(w=>view.windows.some(c=>covers(c,w)))&&view.expires>Date.now());
    const fallback=candidates.find(view=>view.data.features.length&&view.windows.some(c=>windows.some(w=>intersects(c,w))));
    return {complete,fallback};
  }
  function sync({force=false}={}) {
    if(disposed)return;
    const provider=VIEW_PROVIDERS.find(item=>item.id===providerSelect.value);
    const next=provider?.id||'';
    if(next!==selected||!next||isSuspended()){
      selected=next;lastKey='';data=empty();updateDisplay();setLegend([]);
      status.textContent='';
    }
    const enabled=!!next&&!isSuspended();
    status.hidden=sourceLink.hidden=!enabled;
    container.classList.toggle('showing-dem-coverage',enabled);
    if(!enabled){controller?.abort();clearTimeout(timer);retry.hidden=true;return;}
    const b=map.getBounds(),viewport=[b.getWest(),b.getSouth(),b.getEast(),b.getNorth()];
    const visibleWindows=coverageViewportWindows(viewport,provider);
    const overviewSpan=next==='canada-hrdem'?12:['qld','nsw'].includes(next)?4:Infinity;
    const overview=visibleWindows.some(b=>b[2]-b[0]>overviewSpan||b[3]-b[1]>overviewSpan);
    // Draw one cached, generalized regional layer instead of issuing many
    // detailed footprint requests for the visible tiles at statewide zooms.
    const windows=overview?[provider.bounds]:visibleWindows.length?coverageViewportWindows(viewport,provider,REQUEST_VIEW_SCALE):[];
    sourceLink.href=next==='mapterhorn'?mapterhornCoverageURL(windows[0]):provider.url;
    const key=JSON.stringify([next,overview,windows]);
    if(!force&&key===lastKey)return;
    lastKey=key;
    controller?.abort();clearTimeout(timer);
    retry.hidden=true;
    if(!windows.length){
      data=empty();updateDisplay();setLegend([]);
      status.textContent='This provider does not cover the area in view.';
      return;
    }
    const exact=cachedViews.get(key);
    const {complete,fallback}=cachedCandidate(next,overview?windows:visibleWindows,overview);
    const hit=exact?.expires>Date.now()?exact:complete;
    if(hit&&!force){
      cachedViews.delete(hit.key);cachedViews.set(hit.key,hit);
      applyView(hit);
      return;
    }
    if(exact||fallback)applyView(exact||fallback);
    status.textContent=data.features.length?'Updating coverage…':'Checking coverage…';
    controller=new AbortController();
    const {signal}=controller;
    timer=setTimeout(async()=>{
      try{
        const results=await Promise.all(windows.map(async bounds=>{
          const isMapterhorn=next==='mapterhorn';
          const query=new URLSearchParams({bounds:bounds.join(','),...(isMapterhorn?{map:'1'}:{provider:next,...(overview?{overview:'1'}:{})})});
          const path=isMapterhorn?'mapterhorn-coverage':'regional-coverage';
          return fetchCoverageJSON(reviewPath('/api/terrain/'+path)+'?'+query,{signal,fetchImpl,onRetry:()=>{
            if(!signal.aborted)status.textContent=data.features.length?'Retrying coverage… Showing the previous view.':'Retrying coverage…';
          }});
        }));
        if(signal.aborted)return;
        const features=results.flatMap(result=>result.map?.features||[]);
        const stale=results.some(result=>result.stale);
        const label=!features.length?'No published footprints in this view.':overview?(stale?'Showing cached survey footprints.':'Survey footprint overview. Zoom in for detail.'):results.some(result=>result.coarseFootprint)?'Approximate catalogue extent.':'Published source footprints.';
        const view={key,provider:next,overview,windows,label,rows:coverageLegendRows(results),
          data:{type:'FeatureCollection',features},
          expires:Date.now()+(stale?0:overview?6*60:30)*60*1000};
        cachedViews.delete(key);
        if(cachedViews.size>=MAX_CACHED_VIEWS)cachedViews.delete(cachedViews.keys().next().value);
        cachedViews.set(key,view);
        applyView(view);
      }catch(error){
        if(signal.aborted)return;
        // A failed detail request should not erase the last successful view.
        status.textContent=data.features.length?'Coverage refresh failed. Showing the previous view.':
          /zoom in|reduce the study area/i.test(error.message)?'Zoom in to see coverage.':'Coverage unavailable. Try again or open the provider map.';
        retry.hidden=false;
      }
    },200);
  }
  const move=()=>sync(),restyle=()=>updateDisplay(),retryLookup=()=>sync({force:true});
  const dispose=()=>{
    disposed=true;controller?.abort();clearTimeout(timer);cachedViews.clear();
    providerSelect.removeEventListener('change',move);retry.removeEventListener('click',retryLookup);
    map.off('moveend',move);map.off('resize',move);map.off('style.load',restyle);map.off('remove',dispose);
  };
  providerSelect.addEventListener('change',move);retry.addEventListener('click',retryLookup);
  map.on('moveend',move);map.on('resize',move);map.on('style.load',restyle);map.on('remove',dispose);
  return {sync};
}
