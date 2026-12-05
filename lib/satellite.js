const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { httpError, imageType } = require('./utils');

const WORLD_URL = 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer';
const CDSE_URL = 'https://sh.dataspace.copernicus.eu/ogc/wms/';
const WORLD_TTL = 72 * 3600000;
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
  const [from='',to=''] = settings.time.split('/');
  const cutoff=new Date(Math.floor(now.getTime()/3600000)*3600000).toISOString();
  const recipeQuery=`v=${revision(config)}&asOf=${encodeURIComponent(cutoff)}`;
  return [
    { id: 'world-imagery', label: 'World Imagery', available: true, tileSize: 256, minzoom: 0, maxzoom: 17,
      tiles: [`${origin}/satellite/world-imagery/{z}/{x}/{y}.jpg`],
      attribution: 'Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community' },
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
  let knownLayers = settings.layers, refreshLookup, lastRefreshAt = -Infinity;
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
    async readTile(id, tile, hold = async () => {}, query = {}) {
      validateTile(id,tile);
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
      const result = await cache.get({file,url,ttl,kind:'image',maxBytes:MAX_BYTES,allowEmptyBody:false,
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
