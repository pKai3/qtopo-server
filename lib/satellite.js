const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { httpError, imageType } = require('./utils');
const { PRIORITY } = require('./queue');
const {regionCoverage,regionRasterMask}=require('./vector-regions');
const {bcMosaicTile,BC_MOSAIC_REVISION}=require('./bc-regional-imagery');
const {worldFallbackAnchor}=require('./bc-imagery-matte');
const {createBcMattePool}=require('./bc-imagery-matte-pool');

const WORLD_URL = 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer';
const QLD_IMAGERY='https://spatial-img.information.qld.gov.au/arcgis/rest/services/Basemaps/LatestStateProgram_AllUsers/ImageServer';
const NSW_IMAGERY='https://portal.spatial.nsw.gov.au/aid/tile/rest/services/NSWWebImagery/MapServer';
const VIC_IMAGERY='https://base.maps.vic.gov.au/service';
const BC_ATTRIBUTION='British Columbia Imagery WMS · Province of British Columbia (GeoBC)';
const VIC_ATTRIBUTION='Vicmap Aerial © State Government of Victoria';
const arcgisTile=base=>({z,x,y})=>base+'/tile/'+z+'/'+y+'/'+x+'?blankTile=false';
const vicmapTile=({z,x,y})=>VIC_IMAGERY+'?'+new URLSearchParams({SERVICE:'WMTS',REQUEST:'GetTile',VERSION:'1.0.0',LAYER:'AERIAL_WM_256',STYLE:'default',TILEMATRIXSET:'EPSG:3857:256',TILEMATRIX:z,TILEROW:y,TILECOL:x,FORMAT:'image/png'});
const WORLD_ATTRIBUTION='Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community';
const QLD_ATTRIBUTION='© State of Queensland (DNRMMRRD), includes imagery © Planet Labs Netherlands B.V.';
const NSW_ATTRIBUTION='NSW DCS Spatial Services; SPOT Image (Geoimage GeoHD) © Airbus DS 2025, via NSW DCCEEW';
const CDSE_URL = 'https://sh.dataspace.copernicus.eu/ogc/wms/';
const WORLD_TTL = 72 * 3600000;
const REGIONAL_RETRY_MS = 60_000;
const COPERNICUS_TTL = 24 * 3600000;
const COPERNICUS_RECIPE_VERSION = 3;
// Before Sentinel-2 acquisitions began, so automatic selection includes the
// entire available archive instead of imposing an arbitrary recent window.
const ARCHIVE_START = '2015-01-01';
const MAX_BYTES = 4 * 1024 ** 2;
const ENVIRONMENT_RECIPE = 's2l2a-indices-v4';
// Numeric routing values, independent of the selected display visualisation.
// SCL 4/5/6 are vegetation, bare ground and water. Opaque markers for SCL 2
// (cast shadow), 3 (cloud shadow) and 8/9/10 (cloud) allow bounded vegetation
// estimates, but still leave water and snow unknown. SCL 11 is observed snow/ice,
// not a spectral index. Opaque alpha preserves these classes through decoding.
const ENVIRONMENT_EVALSCRIPT = `//VERSION=3
function setup(){return {input:["B03","B04","B08","SCL","dataMask"],output:{bands:4,sampleType:"UINT8"}};}
function evaluatePixel(s){
  if(s.dataMask===1 && [2,3,8,9,10,11].includes(s.SCL))return [0,0,s.SCL,255];
  const valid=s.dataMask===1 && [4,5,6].includes(s.SCL) && s.B03+s.B08>0 && s.B08+s.B04>0;
  if(!valid)return [0,0,s.SCL||0,0];
  const encode=v=>Math.round((Math.max(-1,Math.min(1,v))+1)*127.5);
  return [encode((s.B03-s.B08)/(s.B03+s.B08)),encode((s.B08-s.B04)/(s.B08+s.B04)),s.SCL,255];
}`;

function copernicusSettings(config) {
  return { instanceId: '', layer: 'TRUE-COLOR', layers: [], time: '', maxCloudCover: 5, ...config.copernicus };
}
function revision(config) {
  return crypto.createHash('sha256').update(JSON.stringify({version:COPERNICUS_RECIPE_VERSION,settings:copernicusSettings(config)})).digest('hex').slice(0,16);
}
const environmentRevision=config=>crypto.createHash('sha256').update(`${revision(config)}/${ENVIRONMENT_RECIPE}`).digest('hex').slice(0,16);
function preferredLayer(settings, layers) {
  return layers.find(item=>item.id===settings.layer)?.id
    || layers.find(item=>['TRUE_COLOR','TRUE-COLOR'].includes(item.id))?.id
    || layers.find(item=>/true.colou?r/i.test(item.label))?.id || layers[0]?.id || '';
}
function satelliteCatalog(config, origin = '', layers = copernicusSettings(config).layers, now = new Date()) {
  const settings = copernicusSettings(config), available = !!settings.instanceId;
  const regionalRevision='3'+(config.nswRegionalImagery?'n2':'')+(config.vicRegionalImagery?'v':'')+(config.bcRegionalImagery?'b'+BC_MOSAIC_REVISION+'m49':'');
  const [from='',to=''] = settings.time.split('/');
  const cutoff=new Date(Math.floor(now.getTime()/3600000)*3600000).toISOString();
  const recipeQuery=`v=${revision(config)}&asOf=${encodeURIComponent(cutoff)}`;
  return [
    { id: 'world-imagery', label: 'World Imagery', available: true, tileSize: 256, minzoom: 0, maxzoom: 17,
      tiles: [`${origin}/satellite/world-imagery/{z}/{x}/{y}.jpg`],
      attribution: WORLD_ATTRIBUTION },
    { id: 'copernicus', label: 'Copernicus', available, tileSize: 256, minzoom: 6, maxzoom: 16,
      layers, defaultLayer: preferredLayer(settings,layers),
      defaults: {from,to,cloudCover:settings.maxCloudCover},
      tiles: available ? [`${origin}/satellite/copernicus/{z}/{x}/{y}.png?${recipeQuery}`] : [],
      ...(available ? {acquisitionUrl:`${origin}/satellite/copernicus/{z}/{x}/{y}.json?${recipeQuery}`} : {}),
      routingEnvironment: {available:available&&layers.length>0,recipe:ENVIRONMENT_RECIPE,layer:preferredLayer(settings,layers),
        tileSize:256,minzoom:12,maxzoom:13,maxTiles:64,
        tiles:available&&layers.length?[`${origin}/satellite/copernicus-environment/{z}/{x}/{y}.png?v=${environmentRevision(config)}&asOf=${encodeURIComponent(cutoff)}`]:[]},
      attribution: 'Contains modified Copernicus Sentinel data · Copernicus Data Space Ecosystem',
      ...(!available ? { setupHint: 'Copernicus imagery needs a configured instance and layers.' } : {}) },
    // UI owns presentation order; keep the existing World and Copernicus
    // catalog offsets stable for consumers of the published API.
    {id:'best-regional',label:'Regional',available:true,tileSize:256,minzoom:0,maxzoom:20,
      tiles:[origin+'/satellite/best-regional/{z}/{x}/{y}.img?v='+regionalRevision],
      browserProcessing:!!config.bcRegionalImagery,fallbackLabels:true,fallbackLabelUrl:origin+'/satellite/best-regional/{z}/{x}/{y}.json?v='+regionalRevision,
      attribution:[QLD_ATTRIBUTION,...(config.nswRegionalImagery?[NSW_ATTRIBUTION]:[]),...(config.vicRegionalImagery?[VIC_ATTRIBUTION]:[]),...(config.bcRegionalImagery?[BC_ATTRIBUTION]:[]),WORLD_ATTRIBUTION].join(' · '),
      description:new Intl.ListFormat('en-AU').format(['Queensland',...(config.nswRegionalImagery?['NSW']:[]),...(config.vicRegionalImagery?['Victoria']:[]),...(config.bcRegionalImagery?['parts of British Columbia']:[])])+' imagery where available; World Imagery elsewhere.'},
  ];
}

function decodeXml(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match,entity) => {
    const named = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
    if (named[entity]) return named[entity];
    const code = entity[0] === '#' ? Number.parseInt(entity.slice(entity[1]?.toLowerCase()==='x'?2:1),entity[1]?.toLowerCase()==='x'?16:10) : NaN;
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

// Parse only direct Layer/Name/Title elements. Never evaluate DTDs, external
// entities, styles, URLs or scripts from the service's capabilities document.
function capabilityLayers(data) {
  const xml = data.toString('utf8'), stack = [], layers = [], tags = [];
  for (const token of xml.matchAll(/<!--[\s\S]*?-->|<[^>]+>|[^<]+/g)) {
    const value = token[0];
    if (/^<\?|^<!/.test(value)) continue;
    if (value[0] === '<') {
      const tag = /^<\/?(?:[\w.-]+:)?([\w.-]+)/.exec(value)?.[1];
      if (!tag) continue;
      if (value.startsWith('</')) {
        if (tag === 'Layer') {
          const layer = stack.pop();
          if (layer?.id && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(layer.id)) layers.push({id:layer.id,label:layer.label||layer.id});
        }
        tags.pop();
      } else if (!value.endsWith('/>')) {
        tags.push(tag);
        if (tag === 'Layer') stack.push({});
      }
    } else if (stack.length && tags.at(-2) === 'Layer' && ['Name','Title'].includes(tags.at(-1))) {
      const key = tags.at(-1) === 'Name' ? 'id' : 'label';
      stack.at(-1)[key] = ((stack.at(-1)[key]||'')+decodeXml(value)).trim().slice(0,200);
    }
  }
  const unique = [...new Map(layers.map(layer=>[layer.id,layer])).values()];
  if (!unique.length || unique.length > 128) throw httpError('Copernicus configuration has no usable imagery layers');
  return unique;
}

function imagerySelection(settings, query = {}, now = new Date()) {
  const [defaultFrom='',defaultTo=''] = settings.time.split('/');
  let from = query.from ?? defaultFrom, to = query.to ?? defaultTo;
  if (typeof from !== 'string' || typeof to !== 'string' || !!from !== !!to) throw httpError('Choose both Copernicus dates or neither',400);
  if (from && ([from,to].some(date=>!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date) || from > to)) throw httpError('Invalid Copernicus date range',400);
  const rawCloud = query.cloudCover ?? settings.maxCloudCover, cloudCover = Number(rawCloud);
  if (!['string','number'].includes(typeof rawCloud) || rawCloud === '' || !Number.isFinite(cloudCover) || cloudCover < 0 || cloudCover > 100) throw httpError('Copernicus cloud cover must be between 0 and 100',400);
  if (query.layer != null && (typeof query.layer !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(query.layer))) throw httpError('Invalid Copernicus layer',400);
  // Always send explicit dates: a layer's saved absolute time must not turn
  // Latest into an empty minute-long request. Search the full archive and
  // anchor the end to UTC days so adjacent tiles share a stable recipe.
  if (!from) {
    const day = Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate());
    from = ARCHIVE_START;
    to = new Date(day).toISOString().slice(0,10);
  }
  return {layer:query.layer || settings.layer,from,to,cloudCover};
}

function mercatorBounds({z,x,y}) {
  const half = 20037508.342789244, span = 2 * half / 2 ** z;
  return [-half+x*span, half-(y+1)*span, -half+(x+1)*span, half-y*span];
}

function acquisitionMetadata(data) {
  let result;
  try { result=JSON.parse(data.toString('utf8')); } catch { throw httpError('Invalid Copernicus acquisition response'); }
  if(result?.type!=='FeatureCollection'||!Array.isArray(result.features)||result.features.length>256)throw httpError('Invalid Copernicus acquisition response');
  const dates=new Set(),acquiredAt=new Set();let transparent=0;
  for(const feature of result.features) {
    const properties=feature?.properties;
    if(!properties||typeof properties!=='object')continue;
    // GetFeatureInfo reports the processed output at the queried pixel. A
    // transparent RGBA sample has no displayed image to date.
    if(properties.out4!=null&&String(properties.out4).trim()!==''&&Number(properties.out4)===0){transparent++;continue;}
    if(typeof properties.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(properties.date)||!Number.isFinite(Date.parse(properties.date))||new Date(properties.date).toISOString().slice(0,10)!==properties.date)continue;
    dates.add(properties.date);
    if(typeof properties.time==='string'&&/^\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z?$/.test(properties.time)) {
      const timestamp=`${properties.date}T${properties.time.replace(/Z$/,'')}Z`;
      if(Number.isFinite(Date.parse(timestamp))&&new Date(timestamp).toISOString().slice(0,10)===properties.date)acquiredAt.add(timestamp);
    }
  }
  return {status:dates.size?'ready':transparent===result.features.length?'no-data':'unavailable',dates:[...dates].sort(),acquiredAt:[...acquiredAt].sort()};
}

async function imagePixel(data,{i,j}) {
  const {loadImage,createCanvas}=require('canvas'),image=await loadImage(data);
  if(image.width!==256||image.height!==256)throw new Error('Unexpected Copernicus tile dimensions');
  const context=createCanvas(256,256).getContext('2d');context.drawImage(image,0,0);
  return [...context.getImageData(i,j,1,1).data];
}
async function imagePixels(data) {
  const {loadImage,createCanvas}=require('canvas'),image=await loadImage(data);
  if(image.width!==256||image.height!==256)throw new Error('Unexpected Copernicus tile dimensions');
  const context=createCanvas(256,256).getContext('2d');context.drawImage(image,0,0);
  return context.getImageData(0,0,256,256).data;
}
function environmentPixelCounts(pixels) {
  if(!pixels||pixels.length!==256*256*4)throw httpError('Invalid Copernicus numeric tile dimensions');
  let validPixels=0,snowPixels=0;
  for(let i=0;i<pixels.length;i+=4) {
    const alpha=pixels[i+3];
    if(alpha===0)continue;
    if(alpha!==255||(![4,5,6,11].includes(pixels[i+2])&&!([2,3,8,9,10].includes(pixels[i+2])&&pixels[i]===0&&pixels[i+1]===0)))throw httpError('Copernicus numeric output is incompatible. Configure a Sentinel-2 L2A layer with scene classification (SCL).');
    if(pixels[i+2]===11)snowPixels++;else if([4,5,6].includes(pixels[i+2]))validPixels++;
  }
  return {validPixels,snowPixels,observedPixels:validPixels+snowPixels,totalPixels:256*256};
}

function createSatelliteTiles(config, cache, {catalogTimeoutMs=2000,now=()=>new Date(),readPixel=imagePixel,readPixels=imagePixels} = {}) {
  const settings = copernicusSettings(config), sources = satelliteCatalog(config);
  const bcMattePool=config.bcRegionalImagery?createBcMattePool():null;
  let knownLayers = settings.layers, refreshLookup, lastRefreshAt = -Infinity;
  const regionalSources={qld:arcgisTile(QLD_IMAGERY),...(config.nswRegionalImagery?{nsw:arcgisTile(NSW_IMAGERY)}:{}),...(config.vicRegionalImagery?{vic:vicmapTile}:{}),...(config.bcRegionalImagery?{canada:tile=>tile.z>=12?bcMosaicTile(mercatorBounds(tile)):null}:{})};
  async function cachedRegionalTile(id,{z,x,y},url,hold,priority) {
    const file=path.join(config.resourceDir,'v2','satellite','regional',id==='canada'?'canada-'+BC_MOSAIC_REVISION:id,String(z),String(x),y+'.image');
    await hold(file);
    try {
      const result=await cache.get({file,url,
        ttl:WORLD_TTL,kind:'image',provider:'satellite-regional-'+id,maxBytes:MAX_BYTES,priority,
        optional:true,failureCooldownMs:REGIONAL_RETRY_MS,
        emptyStatuses:[204,404]});
      if(result.empty)return null;
      const bytes=await fs.readFile(result.path),contentType=imageType(bytes);
      return contentType?{...result,bytes,contentType,ttl:WORLD_TTL}:null;
    }catch{return null;} // A regional provider outage must not leave holes.
  }
  async function readRegionalTile(id,tile,url,hold,priority) {
    const native=await cachedRegionalTile(id,tile,url,hold,priority);
    if(native||id!=='nsw'||tile.z<18)return native;
    // NSW advertises high zooms, but its native cache varies by location.
    // Walk a bounded number of ancestors and enlarge only the matching
    // window, leaving genuine coverage gaps to the ordinary World fallback.
    for(let z=tile.z-1;z>=16;z--){
      const scale=2**(tile.z-z),parent={z,x:Math.floor(tile.x/scale),y:Math.floor(tile.y/scale)};
      const result=await cachedRegionalTile(id,parent,regionalSources.nsw(parent),hold,priority);
      if(result)return {...result,scale,ttl:5*60000};
    }
    return null;
  }
  function drawTileWindow(ctx,image,{x,y},scale,size=256) {
    const w=image.width/scale,h=image.height/scale;
    ctx.drawImage(image,(x%scale)*w,(y%scale)*h,w,h,0,0,size,size);
  }
  async function cropRegional(result,tile) {
    const {loadImage,createCanvas}=require('canvas'),image=await loadImage(result.bytes);
    const canvas=createCanvas(256,256);
    drawTileWindow(canvas.getContext('2d'),image,tile,result.scale);
    return {data:canvas.toBuffer('image/png'),contentType:'image/png',ttl:result.ttl};
  }
  async function decodeBcCoverage(result,tile,region,trim=true,priority) {
    if(result?.contentType!=='image/png')return;
    let canvas,ctx,pixels;
    const size=256;
    try{
      const {loadImage,createCanvas}=require('canvas'),image=await loadImage(result.bytes);
      if(image.width!==size||image.height!==size)return;
      canvas=createCanvas(size,size);ctx=canvas.getContext('2d');
      ctx.drawImage(image,0,0);
      pixels=ctx.getImageData(0,0,size,size);
    }catch{return;} // A failed decode is not evidence of a coverage boundary.
    if(trim)await bcMattePool.run(pixels.data,size,{priority});
    if(region!=='canada'){
      const mask=regionRasterMask('canada',tile,size);
      for(let i=0;i<mask.length;i++)if(!mask[i])pixels.data[i*4+3]=0;
    }
    return {canvas,ctx,pixels};
  }
  async function readBcOutlineNeighbors(tile,rgba,hold,priority) {
    const {z,x,y}=tile,size=256,n=2**z;
    const sides=[
      ['north',0,-1,i=>i,i=>(size-1)*size+i],
      ['south',0,1,i=>(size-1)*size+i,i=>i],
      ['west',-1,0,i=>i*size,i=>i*size+size-1],
      ['east',1,0,i=>i*size+size-1,i=>i*size],
    ];
    const strips=await Promise.all(sides.map(async ([side,dx,dy,here,there])=>{
      if(y+dy<0||y+dy>=n)return [side,null];
      // Skip sides whose inner three-pixel strip has no photo to outline.
      const offset=-dy*size-dx;
      if(!Array.from({length:size},(_,i)=>here(i)).some(k=>[0,1,2].some(d=>rgba[(k+d*offset)*4+3]===255)))return [side,null];
      const neighbor={z,x:(x+dx+n)%n,y:y+dy},coverage=regionCoverage(neighbor);
      const url=coverage.regions.includes('canada')&&regionalSources.canada(neighbor);
      if(!url)return [side,new Uint8Array(size)];
      const result=await cachedRegionalTile('canada',neighbor,url,hold,priority);
      const decoded=await decodeBcCoverage(result,neighbor,coverage.region,true,priority);
      if(!decoded)return [side,null];
      return [side,Uint8Array.from({length:size},(_,i)=>decoded.pixels.data[there(i)*4+3])];
    }));
    return Object.fromEntries(strips);
  }
  const bcMetatiles=new Map(),bcMetaInputs=new Map(),bcBlankInputs=new Map();
  function rememberBC(map,key,max,load) {
    const existing=map.get(key);
    if(existing&&existing.until>Date.now())return existing.promise;
    if(map.size>=max)map.delete(map.keys().next().value);
    const entry={until:Infinity,promise:Promise.resolve().then(load).catch(()=>undefined)};
    map.set(key,entry);
    entry.promise.then(value=>{entry.until=Date.now()+(value?30_000:1_000);});
    return entry.promise;
  }
  async function readBcMetatile({z,x,y},hold,priority) {
    if(z<12||z>17)return;
    const children=Array.from({length:9},(_,i)=>({z,x:x+i%3-1,y:y+Math.floor(i/3)-1}));
    const sources=children.map(child=>{
      const coverage=regionCoverage(child);
      return coverage.region==='canada'&&coverage.regions.length===1&&regionalSources.canada(child);
    });
    if(sources.some(url=>!url))return;
    return rememberBC(bcMetatiles,z+'/'+x+'/'+y,64,async()=>{
      const inputs=await Promise.all(children.map((child,i)=>
        rememberBC(bcMetaInputs,z+'/'+child.x+'/'+child.y,64,async()=>{
          const result=await cachedRegionalTile('canada',child,sources[i],hold,priority);
          const pixels=(await decodeBcCoverage(result,child,'canada',false,priority))?.pixels.data;
          return pixels?{pixels,key:crypto.createHash('sha256').update(result.bytes).digest('hex')}:undefined;
        })));
      return inputs.every(Boolean)?bcMattePool.runMetatile(inputs.map(input=>input.pixels),256,priority,inputs.map(input=>input.key)):undefined;
    });
  }
  async function readBestRegional(tile,hold,readWorld,priority,labelOnly=false,useWorld=true) {
    const {z,x,y}=tile;
    // Use World Imagery at continental scales, where a regional survey is
    // neither useful nor likely to have a complete tile.
    const coverage=z>=7?regionCoverage(tile):{region:'world',regions:[]};
    const candidates=coverage.regions.flatMap(id=>{
      const url=Object.hasOwn(regionalSources,id)?regionalSources[id](tile):null;
      return url?[[id,url]]:[];
    });
    const local=(await Promise.all(candidates.map(async ([id,url])=>[id,await readRegionalTile(id,tile,url,hold,priority)]))).filter(([,result])=>result);
    const bc=local.find(([id])=>id==='canada')?.[1];
    let probe,emptyBc=false;
    if(useWorld&&bc&&coverage.region==='canada'&&coverage.regions.length===1){
      probe=await decodeBcCoverage(bc,tile,coverage.region,false,priority);
      if(probe){
        const rgba=probe.pixels.data;
        let transparent=true,dark=true;
        for(let i=0;i<rgba.length;i+=4)if(rgba[i+3]){
          transparent=false;
          if(Math.max(rgba[i],rgba[i+1],rgba[i+2])>13){dark=false;break;}
        }
        emptyBc=transparent;
        // A completely dark tile is only a cheap candidate. The existing
        // detector must confirm it is entirely padding before skipping any
        // neighbours; normal photo and border composition stay unchanged.
        if(!emptyBc&&dark){
          const key=crypto.createHash('sha256').update(bc.bytes).digest('hex');
          emptyBc=await rememberBC(bcBlankInputs,key,64,async()=>{
            const classified=rgba.slice();
            // Match the metatile classification pass; a fitted line is not
            // evidence that the source tile contains no photography.
            await bcMattePool.run(classified,256,{fit:false,priority});
            return !classified.some((value,i)=>i%4===3&&value!==0);
          });
        }
      }
      if(emptyBc)local.splice(local.findIndex(([,result])=>result===bc),1);
    }
    const metatile=useWorld&&bc&&!emptyBc&&coverage.region==='canada'?await readBcMetatile(tile,hold,priority):undefined;
    const decoded=emptyBc?undefined:(metatile&&probe)||await decodeBcCoverage(bc,tile,coverage.region,useWorld&&!metatile,priority);
    let strokeCanvas;
    if(decoded){
      const {canvas,ctx,pixels}=decoded;
      if(metatile)pixels.data.set(metatile.pixels);
      let occupied=0,opaque=true;
      for(let i=3;i<pixels.data.length;i+=4){if(pixels.data[i])occupied++;if(pixels.data[i]!==255)opaque=false;}
      if(!occupied)local.splice(local.findIndex(([,result])=>result===bc),1);
      else{
        const neighbors=useWorld&&!metatile?await readBcOutlineNeighbors(tile,pixels.data,hold,priority):null;
        const {changed,stroke}=metatile?{stroke:labelOnly?undefined:metatile.stroke}:useWorld?
          await bcMattePool.run(pixels.data,256,{neighbors,withOutline:!labelOnly,separateOutline:true,priority}):{};
        if(stroke){
          const {createCanvas,ImageData}=require('canvas');
          strokeCanvas=createCanvas(256,256);
          strokeCanvas.getContext('2d').putImageData(new ImageData(stroke,256,256),0,0);
        }
        if(changed){
          opaque=false;occupied=0;
          for(let i=3;i<pixels.data.length;i+=4)if(pixels.data[i])occupied++;
        }
        if(!occupied)local.splice(local.findIndex(([,result])=>result===bc),1);
        if(!opaque||strokeCanvas){ctx.putImageData(pixels,0,0);bc.image=canvas;}
        if(opaque&&strokeCanvas&&local.length===1&&coverage.region==='canada')ctx.drawImage(strokeCanvas,0,0);
        bc.opaque=opaque;
      }
    }
    // The common case: one opaque tile in the region. Serve its original
    // bytes, without requesting the global fallback or resampling.
    if(local.length===1 && local[0][0]===coverage.region){
      const [id,result]=local[0];
      if(result.contentType==='image/jpeg')return labelOnly?{anchor:null}:result.scale?cropRegional(result,tile):result;
      if(id==='canada'&&result.opaque){
        return labelOnly?{anchor:null}:result.image?{data:result.image.toBuffer('image/png'),contentType:'image/png',ttl:result.ttl}:result;
      }
      if((id==='vic'||id==='nsw')&&result.contentType==='image/png'){
        // These services return PNG even over fully covered tiles. Only composite if
        // the provider left holes; otherwise skip the global tile entirely.
        try{
          const {loadImage,createCanvas}=require('canvas'),image=await loadImage(result.bytes);
          if(image.width===256&&image.height===256){
            const ctx=createCanvas(256,256).getContext('2d');
            ctx.drawImage(image,0,0);
            const rgba=ctx.getImageData(0,0,256,256).data;
            if(rgba.every((value,index)=>index%4!==3||value===255))return labelOnly?{anchor:null}:result.scale?cropRegional(result,tile):result;
          }
        }catch{} // The normal fallback can still return imagery.
      }
    }
    const parentScale=2**Math.max(0,z-17),worldTile={z:Math.min(17,z),x:Math.floor(x/parentScale),y:Math.floor(y/parentScale)};
    // The switch is for holes inside returned imagery, not missing tiles.
    const world=(useWorld||!local.length)?await readWorld(worldTile).catch(error=>{if(!local.length&&!labelOnly)throw error;return {empty:true};}):{empty:true};
    // Browsers must revisit an outage fallback when the provider can be
    // probed again, rather than retaining World for several more minutes.
    const fallbackTTL=candidates.length>local.length?REGIONAL_RETRY_MS:local.some(([,result])=>result.scale)?5*60000:WORLD_TTL;
    if(labelOnly&&(world.empty||!local.length))return {anchor:world.empty?null:[128,128]};
    if(!local.length&&(world.empty||parentScale===1))return {...world,ttl:fallbackTTL};
    const {loadImage,createCanvas}=require('canvas'),size=256;
    const canvas=createCanvas(size,size),ctx=canvas.getContext('2d');
    if(!labelOnly&&!world.empty){
      const image=await loadImage(await fs.readFile(world.path));
      drawTileWindow(ctx,image,tile,parentScale,size);
    }
    if(local.length){
      const tmp=createCanvas(size,size),layer=tmp.getContext('2d');
      for(const [id,result] of local){
        let image;try{image=result.image||await loadImage(result.bytes);}catch{continue;}
        layer.clearRect(0,0,size,size);drawTileWindow(layer,image,tile,result.scale||1,size);
        if(coverage.region!==id){
          const mask=regionRasterMask(id,tile,size),pixels=layer.getImageData(0,0,size,size);
          for(let i=0;i<mask.length;i++)if(!mask[i])pixels.data[i*4+3]=0;
          layer.putImageData(pixels,0,0);
        }
        ctx.drawImage(tmp,0,0);
      }
    }
    if(labelOnly)return {anchor:worldFallbackAnchor(ctx.getImageData(0,0,size,size).data,size)};
    if(strokeCanvas)ctx.drawImage(strokeCanvas,0,0);
    return {data:canvas.toBuffer('image/png'),contentType:'image/png',ttl:fallbackTTL};
  }
  async function layers(hold = async () => {}, {force=false,strict=false} = {}) {
    if (!settings.instanceId || settings.layers.length) return settings.layers;
    const file = path.join(config.resourceDir,'v2','satellite','copernicus',revision(config),'layers.json');
    await hold(file);
    try {
      const result = await cache.get({file,url:`${CDSE_URL}${settings.instanceId}?SERVICE=WMS&REQUEST=GetCapabilities`,
        ttl:force?-1:60000,kind:'binary',maxBytes:MAX_BYTES,allowEmpty:false,allowEmptyBody:false,
        provider:'satellite-copernicus',transform:data=>Buffer.from(JSON.stringify(capabilityLayers(data)))});
      knownLayers = JSON.parse(await fs.readFile(result.path,'utf8'));
    } catch (error) { if (strict || !knownLayers.length) throw error; }
    return knownLayers;
  }
  function validateTile(id,tile) {
    const source=sources.find(item=>item.id===id);
    if(!source)throw httpError('Unknown satellite imagery source',404);
    const {z,x,y}=tile;
    if(![z,x,y].every(Number.isInteger)||z<source.minzoom||z>source.maxzoom||x<0||y<0||x>=2**z||y>=2**z)throw httpError('Invalid satellite tile coordinates',400);
    if(!source.available)throw httpError('Copernicus imagery is not configured',503);
    return source;
  }
  async function copernicusRequest(tile,query,hold) {
    const current=now();let asOf;
    if(query.asOf!=null) {
      if(typeof query.asOf!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(query.asOf)||!Number.isFinite(Date.parse(query.asOf))||new Date(query.asOf).toISOString()!==query.asOf||Date.parse(query.asOf)>current.getTime()+300000)throw httpError('Invalid Copernicus rendering time',400);
      asOf=query.asOf;
    }
    const selection=imagerySelection(settings,query,asOf?new Date(asOf):current),availableLayers=await layers(hold);
    if(asOf&&selection.from>asOf.slice(0,10))throw httpError('Copernicus date range starts after the rendering time',400);
    if(!query.layer)selection.layer=preferredLayer(settings,availableLayers);
    if(!availableLayers.some(layer=>layer.id===selection.layer))throw httpError('Unknown Copernicus layer',400);
    const params=new URLSearchParams({SERVICE:'WMS',VERSION:'1.3.0',REQUEST:'GetMap',
      LAYERS:selection.layer,CRS:'EPSG:3857',BBOX:mercatorBounds(tile).join(','),
      WIDTH:'256',HEIGHT:'256',FORMAT:'image/png',TRANSPARENT:'TRUE',
      MAXCC:String(selection.cloudCover),PRIORITY:'mostRecent',WARNINGS:'NO',SHOWLOGO:'false',
      TIME:`${selection.from}/${asOf&&selection.to>=asOf.slice(0,10)?asOf:selection.to}`});
    return {selection:{...selection,...(asOf?{asOf}:{})},params};
  }
  return {
    async catalog(origin = '', {refresh=false} = {}) {
      const unavailable = (setupHint,pending=false) => satelliteCatalog(config,origin,settings.layers,now()).map(source=>source.id==='copernicus'?{...source,available:false,tiles:[],routingEnvironment:{...source.routingEnvironment,available:false,tiles:[]},...(pending?{pending:true}:{}),setupHint}:source);
      const retained = extras => satelliteCatalog(config,origin,knownLayers,now()).map(source=>source.id==='copernicus'?{...source,...extras}:source);
      if(refresh && (!refreshLookup || now().getTime()-lastRefreshAt>=5000)) {
        lastRefreshAt=now().getTime();
        refreshLookup=layers(undefined,{force:true,strict:true});
      }
      const lookup = refresh ? refreshLookup : layers(undefined,{strict:true});
      let timer;
      try {
        const discovered = await Promise.race([lookup,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),catalogTimeoutMs);})]);
        return discovered ? satelliteCatalog(config,origin,discovered,now()) : knownLayers.length ? retained({pending:true,setupHint:'Copernicus layers are refreshing…'}) : unavailable('Copernicus layers are loading…',true);
      } catch {
        const setupHint='Copernicus layers could not be refreshed. Check the instance configuration or retry.';
        return knownLayers.length ? retained({refreshFailed:true,setupHint}) : unavailable(setupHint);
      }
      finally { clearTimeout(timer); }
    },
    async readAcquisition(tile,hold=async()=>{},query={}) {
      validateTile('copernicus',tile);
      const pixel={};
      for(const key of ['i','j']) {
        const value=query[key];
        if(!['string','number'].includes(typeof value)||String(value).trim()===''||!Number.isInteger(Number(value))||Number(value)<0||Number(value)>255)throw httpError('Invalid Copernicus image pixel',400);
        pixel[key]=Number(value);
      }
      const {selection,params}=await copernicusRequest(tile,query,hold);
      const context={scope:'pixel',...selection,tile:{...tile},pixel};
      const unavailable=reason=>({...context,status:'unavailable',dates:[],acquiredAt:[],reason});
      if(!selection.asOf)return unavailable('rendering-time-missing');
      const imageUrl=`${CDSE_URL}${settings.instanceId}?${params}`,imageRecipe=crypto.createHash('sha256').update(imageUrl).digest('hex').slice(0,24);
      const imageFile=path.join(config.resourceDir,'v2','satellite','copernicus',imageRecipe,String(tile.z),String(tile.x),`${tile.y}.image`);
      await hold(imageFile);
      let image;
      try{image=await fs.readFile(imageFile);}catch(error){if(error.code==='ENOENT')return unavailable('image-not-cached');throw error;}
      const imageHash=crypto.createHash('sha256').update(image).digest('hex');
      params.set('REQUEST','GetFeatureInfo');params.set('QUERY_LAYERS',selection.layer);
      params.set('INFO_FORMAT','application/json');params.set('I',String(pixel.i));params.set('J',String(pixel.j));
      const url=`${CDSE_URL}${settings.instanceId}?${params}`,recipe=crypto.createHash('sha256').update(`${url}\n${imageHash}`).digest('hex').slice(0,24);
      const file=path.join(config.resourceDir,'v2','satellite','copernicus',recipe,'acquisition.json');
      await hold(file);
      const result=await cache.get({file,url,ttl:COPERNICUS_TTL,kind:'binary',maxBytes:512*1024,allowEmpty:false,allowEmptyBody:false,emptyStatuses:[],provider:'satellite-copernicus',interactive:true,
        transform:data=>Buffer.from(JSON.stringify(acquisitionMetadata(data)))});
      const metadata=JSON.parse(await fs.readFile(result.path,'utf8'));
      if(metadata.status==='no-data') {
        try{return (await readPixel(image,pixel))[3]===0?{...context,...metadata}:unavailable('pixel-mismatch');}
        catch{return unavailable('pixel-unreadable');}
      }
      if(metadata.status!=='ready')return {...context,...metadata};
      // GFI samples can differ from GetMap resampling. Verify its reported
      // date through the same image-rendering path, not an arbitrary RGB
      // tolerance. Complex temporal composites are deliberately unavailable.
      if(metadata.dates.length!==1)return unavailable('temporal-composite');
      const date=metadata.dates[0];
      if(date<selection.from||date>selection.to||date>selection.asOf.slice(0,10))return unavailable('date-outside-rendering-range');
      const {params:verificationParams}=await copernicusRequest(tile,{...query,from:date,to:date},hold);
      const verificationUrl=`${CDSE_URL}${settings.instanceId}?${verificationParams}`,verificationRecipe=crypto.createHash('sha256').update(verificationUrl).digest('hex').slice(0,24);
      const verificationFile=path.join(config.resourceDir,'v2','satellite','copernicus',verificationRecipe,String(tile.z),String(tile.x),`${tile.y}.image`);
      await hold(verificationFile);
      const verified=await cache.get({file:verificationFile,url:verificationUrl,ttl:COPERNICUS_TTL,kind:'image',maxBytes:MAX_BYTES,allowEmptyBody:false,emptyStatuses:[],provider:'satellite-copernicus',interactive:true,
        transform:data=>{if(imageType(data)!=='image/png')throw httpError('Unexpected satellite image format');return data;}});
      const verificationImage=await fs.readFile(verified.path);
      if(!verificationImage.equals(image)) {
        try{
          const [displayed,candidate]=await Promise.all([readPixel(image,pixel),readPixel(verificationImage,pixel)]);
          if(displayed[3]===0)return {...context,status:'no-data',dates:[],acquiredAt:[]};
          if(displayed.some((value,index)=>value!==candidate[index]))return unavailable('pixel-mismatch');
        }catch{return unavailable('pixel-unreadable');}
      }
      return {...context,...metadata};
    },
    async readEnvironment(tile,hold=async()=>{},query={}) {
      validateTile('copernicus',tile);
      if(tile.z<12||tile.z>13)throw httpError('Copernicus routing tiles require zoom 12 or 13',400);
      if(query.v!==environmentRevision(config))throw httpError('Copernicus configuration changed. Reload the map and retry satellite routing.',409);
      const availableLayers=await layers(hold),layer=preferredLayer(settings,availableLayers);
      if(query.layer!=null&&query.layer!==layer)throw httpError('Copernicus routing layer changed. Reload the map and retry.',409);
      const asOf=query.asOf??new Date(Math.floor(now().getTime()/3600000)*3600000).toISOString();
      const {selection,params}=await copernicusRequest(tile,{...query,layer,asOf},hold);
      params.set('EVALSCRIPT',Buffer.from(ENVIRONMENT_EVALSCRIPT).toString('base64'));
      params.set('UPSAMPLING','NEAREST');params.set('DOWNSAMPLING','NEAREST');
      const url=`${CDSE_URL}${settings.instanceId}?${params}`;
      const recipe=crypto.createHash('sha256').update(`${ENVIRONMENT_RECIPE}\n${url}`).digest('hex').slice(0,24);
      const file=path.join(config.resourceDir,'v2','satellite','copernicus-environment',recipe,String(tile.z),String(tile.x),`${tile.y}.png`);
      await hold(file);
      let result;
      try {
        result=await cache.get({file,url,ttl:COPERNICUS_TTL,kind:'image',maxBytes:MAX_BYTES,allowEmptyBody:false,emptyStatuses:[],provider:'satellite-copernicus',
          transform:data=>{if(imageType(data)!=='image/png')throw httpError('Unexpected numeric satellite image format');return data;}});
      }catch(error){throw httpError('Copernicus routing data could not load. Check that the configured layer uses Sentinel-2 L2A with SCL, or retry later.',error.status===504?504:502);}
      const bytes=await fs.readFile(result.path);let coverage;
      try{coverage=environmentPixelCounts(await readPixels(bytes));}
      catch(error){await fs.rm(result.path,{force:true});throw httpError(error.status?error.message:'Copernicus numeric output could not be read. Configure a Sentinel-2 L2A layer with SCL.');}
      return {...result,contentType:'image/png',ttl:COPERNICUS_TTL,
        provenance:{source:'copernicus',collection:'sentinel-2-l2a',recipe:ENVIRONMENT_RECIPE,...selection,...coverage,
          sha256:crypto.createHash('sha256').update(bytes).digest('hex')}};
    },
    async readBrowserRegional(tile,hold,priority) {
      // The browser handles only tiles wholly inside Canadian coverage.
      // The server still owns multi-region composition and boundary clipping.
      if(!regionalSources.canada||tile.z<12||tile.z>17)return;
      const coverage=regionCoverage(tile);
      if(coverage.region!=='canada'||coverage.regions.length!==1)return;
      const url=regionalSources.canada(tile);
      if(!url)return;
      const result=await cachedRegionalTile('canada',tile,url,hold,priority);
      return result?.contentType==='image/png'?result:undefined;
    },
    close:()=>bcMattePool?.close(),
    async readFallbackLabel(tile,hold=async()=>{},priority=PRIORITY.REQUEST) {
      validateTile('best-regional',tile);
      return readBestRegional(tile,hold,parent=>this.readTile('world-imagery',parent,hold,{},priority),priority,true);
    },
    async readTile(id, tile, hold = async () => {}, query = {}, priority = PRIORITY.REQUEST) {
      validateTile(id,tile);
      if(id==='best-regional')return readBestRegional(tile,hold,parent=>this.readTile('world-imagery',parent,hold,{},priority),priority,false,query.worldFallback!=='0');
      const {z,x,y} = tile;
      const isCopernicus = id === 'copernicus', ttl = isCopernicus ? COPERNICUS_TTL : WORLD_TTL;
      let url;
      if (isCopernicus) {
        // Only the configured instance/layer and a bounded tile footprint are
        // accepted. No browser-supplied upstream URL or arbitrary WMS query.
        const {params}=await copernicusRequest(tile,query,hold);
        url = `${CDSE_URL}${settings.instanceId}?${params}`;
      } else url = `${WORLD_URL}/tile/${z}/${y}/${x}`;
      const recipe = isCopernicus ? crypto.createHash('sha256').update(url).digest('hex').slice(0,24) : '1';
      const file = path.join(config.resourceDir,'v2','satellite',id,recipe,String(z),String(x),`${y}.image`);
      await hold(file);
      const contentType = isCopernicus ? 'image/png' : 'image/jpeg';
      const result = await cache.get({file,url,ttl,kind:'image',maxBytes:MAX_BYTES,allowEmptyBody:false,priority,
        // A CDSE 404 can mean a wrong instance/layer: never cache that as coverage.
        emptyStatuses:isCopernicus?[]:[404], provider:`satellite-${id}`,
        // CDSE embeds its credential in the URL path; do not log that URL.
        ...(isCopernicus?{}:{logTag:'SATELLITE'}),
        transform:data=>{if(imageType(data)!==contentType)throw httpError('Unexpected satellite image format');return data;},
      });
      return {...result,contentType,ttl};
    },
  };
}

module.exports = { satelliteCatalog, createSatelliteTiles, mercatorBounds, capabilityLayers, imagerySelection, acquisitionMetadata, environmentPixelCounts, ENVIRONMENT_RECIPE, ENVIRONMENT_EVALSCRIPT, WORLD_TTL, COPERNICUS_TTL, ARCHIVE_START };
