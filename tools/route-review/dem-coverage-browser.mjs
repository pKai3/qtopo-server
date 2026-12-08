import {DEM_SPACING_HELP,coverageColor, coveragePaint, fetchCoverageJSON, mapterhornCoverageURL, studyCoverageLayers} from './study-elevation.mjs';
import {reviewPath} from './urls.mjs';

const OVERLAY='dem-coverage-browser';
export const DEM_COVERAGE_FILL=OVERLAY+'-fill';
export const STUDY_EXTERIOR_LAYER='study-terrain-exterior';
const aboveCoverage=new Set(['boundary','recorded','gaps','sections','attempts','attempts-pending','attempts-provisional','route-corridor','corridor-downloads','overrides','waypoints','alternatives','vertices','ends','study-bounds','study-draft','study-downloads']);
export function coverageBeforeLayer(map){
  return (map.getLayersOrder?.()||[]).find(id=>{
    const layer=map.getLayer(id);
    return aboveCoverage.has(layer?.source)||id==='boundary'||id==='study-bounds-halo'||layer?.type==='symbol';
  });
}
const MAX_LATITUDE=85.051128;
const VIEW_PROVIDERS=studyCoverageLayers([-180,-85,180,85],'mapterhorn');
const MAX_CACHED_VIEWS=32;
const REQUEST_VIEW_SCALE=2;
const MOTION_SAMPLE_MS=120;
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

// Match the server's Mapterhorn coverageWindow tile budget. A cached wide
// request is spatially complete but cannot answer a finer coverage request.
export function mapterhornViewportDetail(windows) {
  const x=lon=>(lon+180)/360;
  const y=lat=>(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2;
  return Math.min(14,...windows.map(([w,s,e,n])=>{
    for(let z=14;z>0;z--){
      const k=2**z;
      const cols=Math.ceil(x(e)*k)-Math.floor(x(w)*k);
      const rows=Math.ceil(y(s)*k)-Math.floor(y(n)*k);
      if(cols*rows<=16)return z;
    }
    return 0;
  }));
}

export function coverageDetail(provider,windows,overview) {
  if(overview)return 'overview';
  if(provider==='mapterhorn')return mapterhornViewportDetail(windows);
  if(provider==='canada-mrdem-30'||!windows.length)return 'catalogue';
  // Regional queries generalize polygon edges according to request size.
  // Bucket by powers of two to keep small pans from invalidating the buffer.
  const tolerance=Math.max(...windows.map(([w,s,e,n])=>Math.min(.003,Math.max(.000002,Math.min(e-w,n-s)/400))));
  return Math.floor(Math.log2(tolerance));
}

export function uncoveredCoverageWindows(windows,cached){
  // Subtract known rectangles, not their terrain polygons: a successful
  // empty footprint response also tells us about the entire requested area.
  return cached.reduce((remaining,clip)=>remaining.flatMap(box=>{
    if(!intersects(box,clip))return [box];
    const [w,s,e,n]=box,lo=Math.max(w,clip[0]),hi=Math.min(e,clip[2]);
    return [[w,s,lo,n],[hi,s,e,n],[lo,s,hi,Math.max(s,clip[1])],[lo,Math.min(n,clip[3]),hi,n]]
      .filter(b=>b[0]<b[2]&&b[1]<b[3]);
  }),windows);
}

export function coverageLegendRows(results) {
  const rows=new Map();
  for(const {sources=[]} of results)for(const row of sources)
    if(!rows.has(row.id))rows.set(row.id,row);
  return [...rows.values()].sort((a,b)=>(a.resolutionMetres??Infinity)-(b.resolutionMetres??Infinity)||a.id.localeCompare(b.id));
}

export function attachDEMCoverageBrowser(map,{container,providerSelect,status,legend,sourceLink,retry,isSuspended=()=>false,draftProvider=()=>null,draftView=null,fetchImpl=fetch}) {
  const doc=container.ownerDocument;
  for(const provider of VIEW_PROVIDERS){
    const option=doc.createElement('option');option.value=provider.id;
    option.textContent=provider.id==='canada-hrdem'?'Canada HRDEM':provider.label;
    providerSelect.append(option);
  }
  const normalView={container,status,legend,sourceLink,retry};
  let view=normalView;
  const cachedViews=new Map();
  let selected='',lastKey='',timer,moveTimer,controller,data=empty(),disposed=false,pendingViewport=false,jobDetail=null;
  const updateDisplay=()=>{
    const source=map.getSource(OVERLAY);
    if(source){source.setData(data);return;}
    if(!data.features.length||!map.getStyle())return;
    const before=coverageBeforeLayer(map);
    map.addSource(OVERLAY,{type:'geojson',data});
    const color=coveragePaint();
    map.addLayer({id:DEM_COVERAGE_FILL,type:'fill',source:OVERLAY,paint:{'fill-color':color,'fill-opacity':.28}},before);
    map.addLayer({id:OVERLAY+'-outline',type:'line',source:OVERLAY,paint:{'line-color':color,'line-width':1,'line-opacity':['case',['==',['get','overview'],true],0,.8]}},before);
  };
  function setLegend(rows){
    const {legend}=view;if(!legend)return;
    legend.hidden=!rows.length;
    legend.replaceChildren(...rows.map(row=>{
      const item=doc.createElement('li'),swatch=doc.createElement('span');
      swatch.className='study-coverage-swatch';
      swatch.style.setProperty('--coverage-color',coverageColor(row.resolutionMetres));
      swatch.setAttribute('aria-hidden','true');
      const name=row.id==='glo30'?'Copernicus GLO-30':row.name;
      const detail=['glo30','nsw-5'].includes(row.id)?'':Number.isFinite(row.resolutionMetres)?` · ${row.resolutionMetres} m grid`:'';
      item.title=DEM_SPACING_HELP;
      item.append(swatch,doc.createTextNode(name+detail));
      return item;
    }));
  }
  function applyView(result){
    if(data.features.length!==result.data.features.length||data.features.some((feature,index)=>feature!==result.data.features[index])){
      data=result.data;
      updateDisplay();
    }
    setLegend(result.rows);
    view.status.textContent=result.label;
  }
  function overlappingViews(provider,windows,overview,detail){
    return [...cachedViews.values()].filter(view=>view.provider===provider&&view.overview===overview&&(detail===undefined||view.detail===detail)
      &&view.windows.some(c=>windows.some(w=>intersects(c,w))));
  }
  function composite(views){
    const features=views.flatMap(view=>view.data.features);
    const {label}=views.at(-1);
    return {data:{type:'FeatureCollection',features},rows:coverageLegendRows(views.map(view=>({sources:view.rows}))),
      label:features.length&&label==='No published footprints in this view.'?'Published source footprints.':label};
  }
  function saveView(view){
    cachedViews.delete(view.key);
    if(cachedViews.size>=MAX_CACHED_VIEWS)cachedViews.delete(cachedViews.keys().next().value);
    cachedViews.set(view.key,view);
  }
  function haltFetch(){
    controller?.abort();controller=null;jobDetail=null;
    clearTimeout(timer);pendingViewport=false;
  }
  function sync({force=false,settled=false}={}) {
    if(disposed)return;
    const editing=draftView?draftProvider():null;
    const nextView=editing===null?normalView:draftView;
    if(view!==nextView){
      haltFetch();lastKey='';
      view.status.hidden=true;view.retry.hidden=true;
      if(view.sourceLink)view.sourceLink.hidden=true;
      if(view.legend)view.legend.hidden=true;
      view.container.classList.toggle('showing-dem-coverage',false);
      view=nextView;
    }
    const {container,status,sourceLink,retry}=view;
    const provider=VIEW_PROVIDERS.find(item=>item.id===(editing===null?providerSelect.value:editing));
    const suspended=editing===null&&isSuspended();
    const next=provider?.id||'';
    if(next!==selected||!next||suspended){
      haltFetch();selected=next;lastKey='';data=empty();updateDisplay();setLegend([]);
      status.textContent='';
    }
    const enabled=!!next&&!suspended;
    status.hidden=!enabled;if(sourceLink)sourceLink.hidden=!enabled;
    container.classList.toggle('showing-dem-coverage',enabled);
    if(!enabled){retry.hidden=true;return;}
    const b=map.getBounds(),viewport=[b.getWest(),b.getSouth(),b.getEast(),b.getNorth()];
    const visibleWindows=coverageViewportWindows(viewport,provider);
    const overviewSpan=next==='canada-hrdem'?12:['qld','nsw'].includes(next)?4:Infinity;
    const overview=visibleWindows.some(b=>b[2]-b[0]>overviewSpan||b[3]-b[1]>overviewSpan);
    // Draw one cached, generalized regional layer instead of issuing many
    // detailed footprint requests for the visible tiles at statewide zooms.
    const windows=overview?[provider.bounds]:visibleWindows.length?coverageViewportWindows(viewport,provider,REQUEST_VIEW_SCALE):[];
    if(sourceLink)sourceLink.href=next==='mapterhorn'?mapterhornCoverageURL(windows[0]):provider.url;
    const detail=coverageDetail(next,windows,overview);
    const key=JSON.stringify([next,overview,detail,windows]);
    if(!force&&key===lastKey)return;
    // Keep the in-flight fetch useful during a drag. Remember only the newest
    // viewport; when this batch settles, sync reads that viewport afresh.
    if(controller&&!force&&!(settled&&jobDetail!==detail)){pendingViewport=true;return;}
    haltFetch();lastKey=key;
    retry.hidden=true;
    if(!windows.length){
      data=empty();updateDisplay();setLegend([]);
      status.textContent='This provider does not cover the area in view.';
      return;
    }
    const views=overlappingViews(next,windows,overview,detail);
    let usable=views.filter(view=>view.expires>Date.now());
    const known=()=>usable.flatMap(view=>view.windows);
    const complete=uncoveredCoverageWindows(overview?windows:visibleWindows,known()).length===0;
    if(usable.length)applyView(composite(usable));
    else {
      const previous=views.at(-1)||overlappingViews(next,windows,overview).at(-1)
        ||overlappingViews(next,windows,!overview).at(-1);
      if(previous)applyView(previous);
    }
    if(complete&&!force){
      for(const view of usable)saveView(view);
      return;
    }
    let requests=uncoveredCoverageWindows(windows,known());
    // If a user forces a refresh, or a heavily fragmented view would
    // require many tiny requests, replace those pieces with one query.
    const replace=force||requests.length>6;
    if(replace)requests=windows;
    status.textContent=data.features.length?'Loading new coverage…':'Checking coverage…';
    const job=controller=new AbortController();jobDetail=detail;
    const {signal}=job;
    timer=setTimeout(async()=>{
      let failed;
      const load=async bounds=>{
        const isMapterhorn=next==='mapterhorn';
        const query=new URLSearchParams({bounds:bounds.join(','),...(isMapterhorn?{map:'1'}:{provider:next,...(overview?{overview:'1'}:{})})});
        const path=isMapterhorn?'mapterhorn-coverage':'regional-coverage';
        try{
          const result=await fetchCoverageJSON(reviewPath('/api/terrain/'+path)+'?'+query,{signal,fetchImpl,onRetry:()=>{
            if(!signal.aborted)status.textContent=data.features.length?'Retrying coverage… Showing loaded areas.':'Retrying coverage…';
          }});
          if(signal.aborted)return;
          const features=result.map?.features||[];
          const label=!features.length?'No published footprints in this view.':overview?(result.stale?'Showing cached survey footprints.':'Survey footprint overview. Zoom in for detail.'):result.coarseFootprint?'Approximate catalogue extent.':'Published source footprints.';
          const view={key:JSON.stringify([next,overview,detail,bounds]),provider:next,overview,detail,windows:[bounds],label,rows:coverageLegendRows([result]),
            data:{type:'FeatureCollection',features},expires:Date.now()+(result.stale?0:overview?6*60:30)*60*1000};
          if(replace){
            const replaced=overlappingViews(next,[bounds],overview,detail);
            for(const old of replaced)cachedViews.delete(old.key);
            usable=usable.filter(old=>!replaced.includes(old));
          }
          saveView(view);
          usable.push(view);
          applyView(composite(usable));
        }catch(error){if(!signal.aborted)failed=error;}
      };
      // Stream successful pieces as they arrive, without flooding a provider
      // with concurrent requests after a fast drag across the map.
      for(let start=0;start<requests.length&&!signal.aborted;start+=2)await Promise.all(requests.slice(start,start+2).map(load));
      if(signal.aborted||controller!==job)return;
      controller=null;jobDetail=null;
      const again=pendingViewport;pendingViewport=false;
      if(again)sync();
      if(!controller&&failed&&lastKey===key){
        status.textContent=data.features.length?'Some coverage could not be refreshed. Showing loaded areas.':
          /zoom in|reduce the study area/i.test(failed.message)?'Zoom in to see coverage.':'Coverage unavailable. Try again or open the provider map.';
        retry.hidden=false;
      }
    },0);
  }
  const move=()=>{clearTimeout(moveTimer);moveTimer=undefined;sync({settled:true});};
  const inMotion=()=>{
    if(!(draftView?draftProvider()??providerSelect.value:providerSelect.value)||moveTimer!==undefined)return;
    moveTimer=setTimeout(()=>{moveTimer=undefined;sync();},MOTION_SAMPLE_MS);
  };
  const restyle=()=>updateDisplay(),retryLookup=()=>sync({force:true});
  const dispose=()=>{
    disposed=true;haltFetch();clearTimeout(moveTimer);cachedViews.clear();
    providerSelect.removeEventListener('change',move);retry.removeEventListener('click',retryLookup);
    draftView?.retry.removeEventListener('click',retryLookup);
    map.off('move',inMotion);map.off('moveend',move);map.off('resize',move);map.off('style.load',restyle);map.off('remove',dispose);
  };
  providerSelect.addEventListener('change',move);retry.addEventListener('click',retryLookup);
  draftView?.retry.addEventListener('click',retryLookup);
  map.on('move',inMotion);map.on('moveend',move);map.on('resize',move);map.on('style.load',restyle);map.on('remove',dispose);
  return {sync};
}
