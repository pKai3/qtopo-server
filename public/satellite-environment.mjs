import {SCENE_CLASSES,isSceneClassificationLayer} from './scene-classification-legend.mjs';
import {satelliteCentreSample} from './satellite-acquisition.mjs';
const RECIPE='s2l2a-indices-v4',TILE_SIZE=256,MAX_TILES=64,MAX_LAT=85.0511287798066,WORLD=2*Math.PI*6378137;
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const unavailable=()=>new Error('Copernicus routing needs a configured Sentinel-2 L2A layer with SCL. Reload the map after configuring it, or turn off satellite routing inputs.');
function recipeSelection(settings={},source) {
  const input=source?.routingEnvironment;
  if(!source?.available||!input?.available||input.recipe!==RECIPE||input.tileSize!==TILE_SIZE||!input.tiles?.[0])throw unavailable();
  const template=input.tiles[0],url=new URL(template,'http://localhost'),asOf=url.searchParams.get('asOf'),revision=url.searchParams.get('v');
  if(!/\/satellite\/copernicus-environment\/\{z\}\/\{x\}\/\{y\}\.png$/.test(decodeURIComponent(url.pathname))
    ||!asOf||!Number.isFinite(Date.parse(asOf))||new Date(asOf).toISOString()!==asOf||!revision||!/^[a-f0-9]{16}$/.test(revision)
    ||!input.layer||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(input.layer))throw unavailable();
  let from=settings.from??'',to=settings.to??'';
  if(typeof from!=='string'||typeof to!=='string'||!!from!==!!to||from&&(!validDate(from)||!validDate(to)||from>to))throw new Error('Choose a valid Copernicus date range with both start and end dates.');
  if(!from){from='2015-01-01';to=asOf.slice(0,10);}
  if(from>asOf.slice(0,10))throw new Error('Copernicus routing dates must not start after the imagery cutoff.');
  const cloudCover=Number(settings.cloudCover??5);
  if(settings.cloudCover===''||!Number.isFinite(cloudCover)||cloudCover<0||cloudCover>100)throw new Error('Copernicus cloud cover must be between 0 and 100.');
  return {template,recipe:RECIPE,layer:input.layer,from,to,cloudCover,asOf,revision};
}

export function routingEnvironmentIdentity(settings,source) {
  const {template,recipe,layer,from,to,cloudCover,asOf,revision}=recipeSelection(settings,source);
  return JSON.stringify([template,recipe,layer,from,to,cloudCover,asOf,revision]);
}
const project=([lng,lat])=>[(lng+180)/360,(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2];
export function routingEnvironmentTiles(bounds) {
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite))throw new Error('Invalid satellite routing study bounds.');
  const [w,s,e,n]=bounds;
  if(w<-180||e>180||w>=e||s<=-MAX_LAT||n>=MAX_LAT||s>=n)throw new Error('Satellite routing requires a study within Mercator coverage that does not cross the date line.');
  const [west,north]=project([w,n]),[east,south]=project([e,s]);
  for(const z of [13,12]) {
    const size=2**z,x0=Math.max(0,Math.floor(west*size)),x1=Math.min(size-1,Math.ceil(east*size)-1),y0=Math.max(0,Math.floor(north*size)),y1=Math.min(size-1,Math.ceil(south*size)-1);
    if((x1-x0+1)*(y1-y0+1)>MAX_TILES)continue;
    const tiles=[];
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)tiles.push({z,x,y});
    return {z,tiles,projectedBounds:[west,north,east,south]};
  }
  throw new Error('Satellite routing is limited to 64 tiles per study. Choose a smaller terrain area or turn off satellite routing inputs.');
}
async function decodeImage(blob) {
  const bitmap=await createImageBitmap(blob,{colorSpaceConversion:'none',premultiplyAlpha:'none'});
  try {
    if(bitmap.width!==TILE_SIZE||bitmap.height!==TILE_SIZE)throw new Error('Unexpected Copernicus numeric tile dimensions.');
    const context=new OffscreenCanvas(TILE_SIZE,TILE_SIZE).getContext('2d',{willReadFrequently:true});
    context.imageSmoothingEnabled=false;context.drawImage(bitmap,0,0);
    return new Uint8Array(context.getImageData(0,0,TILE_SIZE,TILE_SIZE).data);
  }finally{bitmap.close();}
}
function pixelCounts(pixels,tile,projectedBounds) {
  if(!(pixels instanceof Uint8Array)||pixels.length!==TILE_SIZE*TILE_SIZE*4)throw new Error('Invalid Copernicus numeric routing pixels.');
  let valid=0,snow=0;
  for(let i=0;i<pixels.length;i+=4) {
    if(pixels[i+3]===0)continue;
    if(pixels[i+3]!==255||(![4,5,6,11].includes(pixels[i+2])&&!([2,3,8,9,10].includes(pixels[i+2])&&pixels[i]===0&&pixels[i+1]===0)))throw new Error('Copernicus routing received display colours instead of numeric indices. Check the Sentinel-2 L2A configuration.');
    if(pixels[i+2]===11)snow++;else if([4,5,6].includes(pixels[i+2]))valid++;
  }
  const scale=2**tile.z*TILE_SIZE,[w,n,e,s]=projectedBounds;
  const x0=Math.max(0,Math.floor(w*scale-tile.x*TILE_SIZE)),x1=Math.min(TILE_SIZE,Math.ceil(e*scale-tile.x*TILE_SIZE));
  const y0=Math.max(0,Math.floor(n*scale-tile.y*TILE_SIZE)),y1=Math.min(TILE_SIZE,Math.ceil(s*scale-tile.y*TILE_SIZE));
  let validPixels=0,snowPixels=0;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(pixels[(y*TILE_SIZE+x)*4+3]===255){const scl=pixels[(y*TILE_SIZE+x)*4+2];if(scl===11)snowPixels++;else if([4,5,6].includes(scl))validPixels++;}
  return {valid,snow,validPixels,snowPixels,totalPixels:Math.max(0,x1-x0)*Math.max(0,y1-y0)};
}

export async function fetchRoutingEnvironment(bounds,{source,from='',to='',cloudCover=5,signal,onProgress=()=>{},fetchImpl=fetch,decodePixels=decodeImage}={}) {
  const selection=recipeSelection({from,to,cloudCover},source),identity=routingEnvironmentIdentity({from,to,cloudCover},source);
  const plan=routingEnvironmentTiles(bounds),result=Array(plan.tiles.length),hashes=Array(plan.tiles.length),controller=new AbortController();
  let next=0,done=0,validPixels=0,snowPixels=0,totalPixels=0;
  try {
    await Promise.all(Array.from({length:Math.min(4,plan.tiles.length)},async()=>{
      while(next<plan.tiles.length) {
        const index=next++,tile=plan.tiles[index];signal?.throwIfAborted();controller.signal.throwIfAborted();
        const target=new URL(selection.template.replace('{z}',tile.z).replace('{x}',tile.x).replace('{y}',tile.y),'http://localhost');
        for(const key of ['layer','from','to','cloudCover'])target.searchParams.set(key,String(selection[key]));
        const url=selection.template.startsWith('/')?target.pathname+target.search:target.href;
        const response=await fetchImpl(url,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(45000),...(signal?[signal]:[])])});
        if(!response.ok)throw new Error(response.status===409?'Copernicus routing configuration changed. Reload the map and retry.':response.status===503?'Copernicus routing is not configured. Configure a Sentinel-2 L2A layer with SCL or turn off satellite routing inputs.':'Copernicus routing data could not load. Retry, check the Sentinel-2 L2A layer, or turn off satellite routing inputs.');
        let metadata;
        try{metadata=JSON.parse(response.headers.get('X-QTopo-Environment'));}catch{}
        if(!metadata||['recipe','layer','from','to','cloudCover','asOf'].some(key=>metadata[key]!==selection[key])
          ||metadata.totalPixels!==TILE_SIZE*TILE_SIZE||!Number.isInteger(metadata.validPixels)||metadata.validPixels<0||metadata.validPixels>metadata.totalPixels
          ||!Number.isInteger(metadata.snowPixels)||metadata.snowPixels<0||metadata.observedPixels!==metadata.validPixels+metadata.snowPixels||metadata.observedPixels>metadata.totalPixels
          ||!/^[a-f0-9]{64}$/.test(metadata.sha256||''))throw new Error('Copernicus routing input identity is unavailable or changed. Reload the map and retry.');
        const pixels=await decodePixels(await response.blob());signal?.throwIfAborted();controller.signal.throwIfAborted();
        const counts=pixelCounts(pixels,tile,plan.projectedBounds);
        if(counts.valid!==metadata.validPixels||counts.snow!==metadata.snowPixels)throw new Error('Copernicus routing data mask does not match its source metadata.');
        validPixels+=counts.validPixels;snowPixels+=counts.snowPixels;totalPixels+=counts.totalPixels;
        result[index]={...tile,width:TILE_SIZE,height:TILE_SIZE,pixels};hashes[index]={...tile,sha256:metadata.sha256};
        onProgress(++done,plan.tiles.length);
      }
    }));
  }catch(error){controller.abort();throw error;}
  const observedPixels=validPixels+snowPixels;
  if(!observedPixels)throw new Error('No clear Copernicus pixels are available in this study. Choose a broader or different date range, adjust cloud cover, or turn off satellite routing inputs.');
  const {template,...provenance}=selection;
  return {tiles:result,provenance:{...provenance,identity,source:'copernicus',collection:'sentinel-2-l2a',mosaic:'mostRecent',
    z:plan.z,tileSize:TILE_SIZE,validPixels,snowPixels,observedPixels,totalPixels,validFraction:validPixels/totalPixels,snowFraction:snowPixels/totalPixels,observedFraction:observedPixels/totalPixels,tileHashes:hashes,
    sampleSpacingMeters:WORLD*Math.cos((bounds[1]+bounds[3])/2*Math.PI/180)/(2**plan.z*TILE_SIZE),
    bandSpacingMeters:10,classificationSpacingMeters:20}};
}

// Probe the selected display class tile exactly, or the numeric index recipe
// (never invert the colour ramp of a provider's rendered vegetation overlay).
const sceneNames=new Map(SCENE_CLASSES.map(([id,name])=>[id,name]));
const sceneRGB=new Map(SCENE_CLASSES.map(([id,,hex])=>[parseInt(hex.slice(1),16),id]));
function cursorTarget(map,position,{settings,source}={}) {
  if(!position||settings?.satellite!=='copernicus'||settings.satelliteOpacity===0||!source?.available)return null;
  const displayed=map.getStyle()?.sources?.['satellite-imagery'];
  if(!displayed?.tiles?.[0])return null;
  const url=new URL(displayed.tiles[0],'http://localhost');
  const layerId=url.searchParams.get('layer')||source.defaultLayer;
  if(settings.copernicusLayer&&settings.copernicusLayer!==layerId)return null;
  const layer=source.layers?.find(item=>item.id===layerId)||{id:layerId};
  if(isSceneClassificationLayer(layer)) {
    const sample=satelliteCentreSample(map,displayed,position);
    if(!sample)return null;
    const {tile:{z,x,y},pixel:{i,j}}=sample;
    return {type:'scl',url:displayed.tiles[0].replace('{z}',z).replace('{x}',x).replace('{y}',y),i,j};
  }
  const id=String(layer.id||'')+' '+String(layer.label||'');
  const type=/\bndvi\b|vegetation[ _-]*index/i.test(id)?'NDVI':/\bndwi\b|(?:water[ _-]*index)/i.test(id)&&!/\b(ndmi|mndwi)\b/i.test(id)?'NDWI':null;
  if(!type)return null;
  const selection=recipeSelection({from:url.searchParams.get('from')||'',to:url.searchParams.get('to')||'',cloudCover:url.searchParams.get('cloudCover')??5},source);
  const [u,v]=project([position.lng,position.lat]);
  if(!Number.isFinite(u)||!Number.isFinite(v)||v<0||v>=1)return null;
  const z=map.getZoom()>=12.5?13:12,n=2**z,gx=((u%1+1)%1)*n,gy=v*n,x=Math.floor(gx),y=Math.floor(gy);
  const request=new URL(selection.template.replace('{z}',z).replace('{x}',x).replace('{y}',y),'http://localhost');
  for(const key of ['layer','from','to','cloudCover'])request.searchParams.set(key,String(selection[key]));
  return {type,url:selection.template.startsWith('/')?request.pathname+request.search:request.href,
    i:Math.floor((gx-x)*256),j:Math.floor((gy-y)*256)};
}
export function satelliteCursorLabel(target,pixels){
  const i=(target.j*256+target.i)*4;
  if(!pixels?.[i+3])return target.type==='scl'?'SCL: No data':target.type+': no data';
  if(target.type==='scl') {
    const id=sceneRGB.get((pixels[i]<<16)|(pixels[i+1]<<8)|pixels[i+2]);
    return id===undefined?'SCL: class unavailable':'SCL '+id+': '+sceneNames.get(id);
  }
  const id=pixels[i+2];
  if(![4,5,6].includes(id))return target.type+': masked'+(sceneNames.has(id)?' ('+sceneNames.get(id)+')':'');
  return target.type+' '+(pixels[i+(target.type==='NDVI'?1:0)]*2/255-1).toFixed(2)+' · SCL '+id+': '+sceneNames.get(id);
}
export function createSatelliteCursor(map,getContext,{getTile=async(url,signal)=>{
  const response=await fetch(url,{signal});if(!response.ok)throw new Error('Satellite pixel unavailable');
  return decodeImage(await response.blob());
},delay=120,schedule=setTimeout,cancel=clearTimeout,now=Date.now}={}) {
  let desired='',pending=null,disposed=false;
  const cache=new Map();
  function stop(){if(pending){cancel(pending.timer);pending.controller.abort();pending=null;}}
  function remember(key,value){cache.delete(key);cache.set(key,value);if(cache.size>12)cache.delete(cache.keys().next().value);}
  function read(position) {
    if(disposed)return '';
    let t;try{t=position&&!map.isMoving?.()?cursorTarget(map,position,getContext()):null;}catch{}
    desired=t?.url||'';
    if(pending&&pending.key!==desired)stop();
    if(!desired)return '';
    const item=cache.get(desired);
    if(item&&(item.pixels||item.retryAfter>now())){
      remember(desired,item);
      return item.pixels?satelliteCursorLabel(t,item.pixels):(t.type==='scl'?'SCL: value unavailable':t.type+': value unavailable');
    }
    if(!pending){
      const key=desired,controller=new AbortController(),job={key,controller};pending=job;
      job.timer=schedule(async()=>{
        try {
          const pixels=await getTile(key,AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]));
          if(!controller.signal.aborted)remember(key,{pixels});
        }catch{if(!controller.signal.aborted)remember(key,{retryAfter:now()+15000});}
        finally {
          if(pending===job)pending=null;
          if(!disposed&&desired===key)map.fire('overlayreadout');
        }
      },delay);
    }
    return '';
  }
  return {read,dispose(){disposed=true;desired='';stop();cache.clear();}};
}
