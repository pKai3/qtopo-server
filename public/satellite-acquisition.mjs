const SOURCE='satellite-imagery';
const MAX_LAT=85.0511287798066;

export function satelliteAcquisitionText(info) {
  if(!info)return '';
  if(info.state==='loading')return 'Image at map centre: checking date…';
  if(info.state==='not-visible')return 'Zoom in to check the image date';
  if(info.state==='no-data')return 'No imagery at map centre';
  if(info.state!=='ready'||!info.dates?.length)return 'Image date unavailable at map centre';
  const format=new Intl.DateTimeFormat('en-AU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
  const dates=info.dates.map(date=>format.format(new Date(date+'T00:00:00Z')));
  return `${dates.length>1?'Scenes':'Image'} at map centre: ${dates.join(' / ')}`;
}

// Ask MapLibre for its raster tile coverage rather than using map zoom: raster
// sources round zoom, 256px tiles add a zoom, and pitched views use mixed LODs.
// Canonical coordinates also preserve the native tile while overzooming.
export function satelliteCentreSample(map,source,position=map.getCenter?.()) {
  if(!source?.tiles?.[0]||!map.coveringTiles||!map.getCenter)return null;
  const {lng,lat}=position||{};if(!Number.isFinite(lng)||!Number.isFinite(lat)||Math.abs(lat)>MAX_LAT)return null;
  const size=source.tileSize||256,u=((lng+180)/360%1+1)%1;
  const v=Math.max(0,Math.min(1-Number.EPSILON,(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2));
  const tiles=map.coveringTiles({tileSize:size,minzoom:source.minzoom??0,maxzoom:source.maxzoom??18,roundZoom:true});
  const tile=tiles.map(item=>item.canonical).filter(Boolean).filter(({z,x,y})=>Math.floor(u*2**z)===x&&Math.floor(v*2**z)===y)
    .sort((a,b)=>b.z-a.z)[0];
  if(!tile)return null;
  const {z,x,y}=tile,pixel={i:Math.min(size-1,Math.floor((u*2**z-x)*size)),j:Math.min(size-1,Math.floor((v*2**z-y)*size))};
  const [path,query]=source.tiles[0].split('?');if(!path.endsWith('.png'))return null;
  const params=new URLSearchParams(query||'');params.set('i',String(pixel.i));params.set('j',String(pixel.j));
  const url=path.replace(/\.png$/,'.json').replace('{z}',String(z)).replace('{x}',String(x)).replace('{y}',String(y))+`?${params}`;
  return {url,tile:{z,x,y},pixel};
}

export function createSatelliteAcquisition(map,{onChange=()=>{},fetchInfo=async(url,signal)=>{
  const response=await fetch(url,{signal});if(!response.ok)throw new Error('Image date unavailable');return response.json();
},schedule=setTimeout,cancel=clearTimeout,delay=250,retryDelays=[500,1000,2000,4000,8000]}={}) {
  let source=null,signature='',timer,controller,generation=0,settled='',pendingTile='',retries=0,disposed=false;
  const cache=new Map();
  function abort(){generation++;if(timer!==undefined)cancel(timer);timer=undefined;controller?.abort();controller=null;}
  function emit(value){if(!disposed)onChange(value);}
  function enqueue() {
    if(!source||disposed||map.isMoving?.())return;
    if(timer!==undefined)cancel(timer);timer=schedule(refresh,delay);
  }
  async function refresh() {
    timer=undefined;if(!source||disposed||map.isMoving?.())return;
    let sample;
    try {
      if(!map.getSource(SOURCE)){emit({state:'loading'});return;}
      sample=satelliteCentreSample(map,source);
    }catch {emit({state:'unavailable'});return;}
    if(!sample){emit({state:'not-visible'});return;}
    if(settled===sample.url)return;
    if(cache.has(sample.url)){settled=sample.url;emit(cache.get(sample.url));return;}
    abort();const request=generation,aborter=controller=new AbortController();settled=sample.url;emit({state:'loading'});
    // Do not let an unresponsive metadata service leave a permanent spinner.
    const timeout=schedule(()=>aborter.abort(),30000);
    try {
      const value=await fetchInfo(sample.url,aborter.signal);
      if(disposed||request!==generation||aborter.signal.aborted)return;
      // The centre tile may not have reached the server cache yet. The server
      // verifies this exact image recipe and pixel; other map tiles do not need
      // to finish. Retry only this transient condition, with a finite budget.
      if(value.status==='unavailable'&&value.reason==='image-not-cached') {
        pendingTile=sample.url;
        if(retries<retryDelays.length) {
          settled='';emit({state:'loading'});timer=schedule(refresh,retryDelays[retries++]);return;
        }
      }else pendingTile='';
      const dates=[...new Set((Array.isArray(value.dates)?value.dates:[]).filter(date=>typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)
        &&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date))].sort();
      const state=value.status==='no-data'?'no-data':value.status==='unavailable'||value.scope!=='pixel'||!dates.length?'unavailable':'ready';
      const result={state,dates,...sample};if(state!=='unavailable')cache.set(sample.url,result);if(cache.size>32)cache.delete(cache.keys().next().value);emit(result);
    }catch {
      if(!disposed&&request===generation)emit({state:'unavailable'});
    }finally{cancel(timeout);if(controller===aborter)controller=null;}
  }
  const start=()=>{if(source){abort();settled='';pendingTile='';retries=0;emit({state:'loading'});}};
  const end=()=>{settled='';pendingTile='';retries=0;enqueue();};
  const loaded=event=>{
    if(!source||event.sourceId!==SOURCE||event.sourceDataType&&event.sourceDataType!=='content'||event.tile?.state==='errored')return;
    if(event.source?.tiles&&JSON.stringify(event.source.tiles)!==JSON.stringify(source.tiles))return;
    const tile=event.coord?.canonical||event.tile?.tileID?.canonical;
    if(tile) {
      let sample;try{sample=satelliteCentreSample(map,source);}catch{return;}
      if(!sample||['z','x','y'].some(key=>sample.tile[key]!==tile[key]))return;
      if(pendingTile===sample.url&&!controller){pendingTile='';settled='';}
    }
    // Tile-specific content events fire before isSourceLoaded becomes true.
    // Ignore unrelated tiles so their arrivals cannot postpone this lookup.
    if(tile||event.sourceDataType!=='content')enqueue();
  };
  const style=()=>{if(source&&!map.getSource(SOURCE)){abort();settled='';emit({state:'loading'});}};
  map.on?.('movestart',start);map.on?.('moveend',end);map.on?.('sourcedata',loaded);map.on?.('styledata',style);
  const api={
    update(next) {
      const key=next?JSON.stringify([next.tiles,next.tileSize,next.minzoom,next.maxzoom]):'';
      if(key===signature){if(source&&!settled)enqueue();return;}abort();signature=key;source=next;settled='';pendingTile='';retries=0;
      emit(source?{state:'loading'}:null);enqueue();
    },
    dispose() {disposed=true;abort();cache.clear();map.off?.('movestart',start);map.off?.('moveend',end);map.off?.('sourcedata',loaded);map.off?.('styledata',style);map.off?.('remove',api.dispose);},
  };
  map.on?.('remove',api.dispose);return api;
}
