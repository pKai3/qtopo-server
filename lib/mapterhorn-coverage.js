const polygon=require('polygon-clipping');
const {maxCells}=require('../tools/route-review/limits.json');

const WORLD=2*Math.PI*6378137, DEG=Math.PI/180;
const CATALOG='https://download.mapterhorn.com/attribution.json';
const TILE_ROOT='https://single-archive-tiles.mapterhorn.com/coverage';
const MAX_COVERAGE_TILES=16, MAX_TILE_BYTES=2*1024**2;
const CACHE_TTL=30*60*1000;

const xAt=lon=>(lon+180)/360;
const yAt=lat=>(1-Math.asinh(Math.tan(lat*DEG))/Math.PI)/2;
const latAt=y=>Math.atan(Math.sinh(Math.PI*(1-2*y)))/DEG;
function parseBounds(value) {
  const bounds=typeof value==='string'&&value.split(',').every(s=>s.trim()!=='')?value.split(',').map(Number):value;
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)
     ||bounds[0]<-180||bounds[2]>180||bounds[1]<=-85.051129||bounds[3]>=85.051129
     ||bounds[0]>=bounds[2]||bounds[1]>=bounds[3])throw new RangeError('Set a valid study area first.');
  return bounds;
}
function coverageWindow(bounds) {
  for(let z=14;z>=0;z--) {
    const n=2**z,x0=Math.max(0,Math.floor(xAt(bounds[0])*n)),x1=Math.min(n,Math.ceil(xAt(bounds[2])*n));
    const y0=Math.max(0,Math.floor(yAt(bounds[3])*n)),y1=Math.min(n,Math.ceil(yAt(bounds[1])*n));
    if((x1-x0)*(y1-y0)>MAX_COVERAGE_TILES)continue;
    return Array.from({length:y1-y0},(_,y)=>Array.from({length:x1-x0},(_,x)=>({z,x:x+x0,y:y+y0}))).flat();
  }
  return [];
}
// Keep the admission estimate in step with scripts/dem_mapterhorn.py:plan().
function plannedMapterhornGrid(bounds) {
  const lat=(bounds[1]+bounds[3])/2;
  for(let zoom=15;zoom>=0;zoom--) {
    const size=512*2**zoom;
    const starts=[xAt(bounds[0]),yAt(bounds[3])].map(t=>Math.max(0,Math.floor(t*size)-2));
    const ends=[xAt(bounds[2]),yAt(bounds[1])].map(t=>Math.min(size,Math.ceil(t*size)+2));
    const pixels=(ends[0]-starts[0])*(ends[1]-starts[1]);
    const n=ends.map((v,i)=>Math.ceil(v/512)-Math.floor(starts[i]/512));
    if(n[0]*n[1]<=256&&pixels<=maxCells)return {zoom,spacingMetres:WORLD/size*Math.cos(lat*DEG)};
  }
  throw new RangeError('Study area is too large.');
}
const rectangle=([w,s,e,n])=>[[[w,s],[e,s],[e,n],[w,n],[w,s]]];
// Integrate the spherical area of each ring. The common radius cancels
// when computing ratios. Do not count holes or duplicate buffered tile edges.
function ringArea(ring) {
  let sum=0;
  for(let i=1;i<ring.length;i++) {
    const [x0,y0]=ring[i-1],[x1,y1]=ring[i];
    const lat0=y0*DEG,lat1=y1*DEG;
    const mean=Math.abs(lat1-lat0)<1e-8?Math.sin((lat0+lat1)/2):(Math.cos(lat0)-Math.cos(lat1))/(lat1-lat0);
    sum+=(x1-x0)*mean;
  }
  return Math.abs(sum);
}
function area(multi) {
  return multi.reduce((sum,[shell,...holes])=>sum+ringArea(shell)-holes.reduce((s,r)=>s+ringArea(r),0),0);
}
async function decodeTile(bytes,{z,x,y}) {
  const [{VectorTile},{PbfReader}]=await Promise.all([import('@mapbox/vector-tile'),import('pbf')]);
  const layer=new VectorTile(new PbfReader(bytes)).layers.coverage;
  if(!layer)return [];
  if(layer.length>3000)throw new Error('Mapterhorn coverage tile has too many features.');
  return Array.from({length:layer.length},(_,i)=>layer.feature(i).toGeoJSON(x,y,z));
}
async function readLimited(url,fetchImpl,limit,{timeoutMs=6000}={}) {
  const response=await fetchImpl(url,{signal:AbortSignal.timeout(timeoutMs),redirect:'error'});
  if(!response.ok)throw Object.assign(new Error('Coverage source is unavailable.'),{status:response.status,retryAfter:response.headers.get('retry-after')});
  if(!response.body)return Buffer.alloc(0);
  const chunks=[];let count=0;
  for await(const chunk of response.body) {
    count+=chunk.byteLength;
    if(count>limit)throw new Error('Mapterhorn coverage response is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,count);
}
function createMapterhornCoverage({fetchImpl=fetch,decode=decodeTile}={}) {
  const cache=new Map();let active=0;
  function cached(key,load) {
    const entry=cache.get(key);
    if(entry&&entry.expiry>Date.now())return entry.promise;
    cache.delete(key);
    if(cache.size>=100)cache.delete(cache.keys().next().value);
    const promise=Promise.resolve().then(load);
    cache.set(key,{expiry:Date.now()+CACHE_TTL,promise});
    promise.catch(()=>{if(cache.get(key)?.promise===promise)cache.delete(key);});
    return promise;
  }
  function tile({z,x,y}) {
    const key=z+'/'+x+'/'+y;
    return cached(key,async()=>{
      const bytes=await readLimited(TILE_ROOT+'/'+key+'.mvt',fetchImpl,MAX_TILE_BYTES);
      return bytes.length?await decode(bytes,{z,x,y}):[];
    });
  }
  return async (value,{includeGeometry=false}={})=>{
    const bounds=parseBounds(value),grid=plannedMapterhornGrid(bounds);
    if(active>=4)throw new Error('Coverage lookup is busy. Try again.');
    active++;
    try {
      const [items,features]=await Promise.all([cached('catalog',async()=>{
        const rows=JSON.parse(await readLimited(CATALOG,fetchImpl,MAX_TILE_BYTES));
        if(!Array.isArray(rows))throw new Error('Invalid Mapterhorn source catalog.');
        return new Map(rows.filter(item=>typeof item?.source==='string').map(item=>[item.source,item]));
      }),
      // Keep concurrent upstream reads bounded even for the widest studies.
      (async()=>{
        const planned=coverageWindow(bounds),result=[];
        for(let i=0;i<planned.length;i+=4)result.push(...await Promise.all(planned.slice(i,i+4).map(async t=>({t,features:await tile(t)}))));
        return result;
      })()]);
      const query=rectangle(bounds),total=ringArea(query[0]),sources=new Map();
      if(!features.length||!(total>0))throw new RangeError('Set a study area large enough to check.');
      const n=2**features[0].t.z;
      for(const {t:{x,y},features:records} of features) {
        const tileRect=rectangle([x/n*360-180,latAt((y+1)/n),(x+1)/n*360-180,latAt(y/n)]);
        for(const {properties,geometry} of records) {
          const id=properties?.source,type=geometry?.type;
          if(typeof id!=='string'||!/^[a-z\d_-]{1,60}$/i.test(id)||!['Polygon','MultiPolygon'].includes(type))continue;
          const clipped=polygon.intersection(geometry.coordinates,tileRect,query);
          if(!clipped.length)continue;
          const parts=sources.get(id)||[];
          parts.push(clipped);
          sources.set(id,parts);
        }
      }
      const merged=[...sources].map(([id,parts])=>[id,polygon.union(...parts)]);
      const rows=merged.filter(([,shape])=>area(shape)>0).map(([id,shape])=>{
        const item=items.get(id),resolution=Number(item?.resolution);
        return {id,name:item?.name||id,producer:item?.producer||null,resolutionMetres:resolution>0?resolution:null,
          percent:Math.min(100,Math.max(0,area(shape)/total*100))};
      }).sort((a,b)=>(a.resolutionMetres??Infinity)-(b.resolutionMetres??Infinity)||b.percent-a.percent||a.id.localeCompare(b.id));
      const finer=merged.filter(([id])=>Number(items.get(id)?.resolution)>0&&Number(items.get(id).resolution)<30).map(([,shape])=>shape);
      const map=includeGeometry?coverageFeatures(merged,rows):undefined;
      return {sources:rows,...(map?{map}:{}),finerPercent:finer.length?Math.min(100,Math.max(0,area(polygon.union(...finer))/total*100)):0,
        coverageZoom:features[0].t.z,grid};
    } finally {active--;}
  };
}

// Finest footprint is drawn on top of coarser data. The order is a visual
// guide only: polygon overlap does not imply a provider's pixel priority.
function coverageFeatures(shapes, rows) {
  const byId=new Map(shapes),features=[];
  for(const row of rows.toReversed()){
    const shape=byId.get(row.id);
    if(!shape?.length)continue;
    const coordinates=shape.map(poly=>poly.map(ring=>ring.map(p=>p.map(n=>Number(n.toFixed(8))))));
    features.push({type:'Feature',properties:{id:row.id,spacing:row.resolutionMetres??0},geometry:{type:'MultiPolygon',coordinates}});
  }
  const map={type:'FeatureCollection',features};
  if(Buffer.byteLength(JSON.stringify(map))>900_000)throw new RangeError('Zoom in or reduce the study area to preview coverage.');
  return map;
}
module.exports={createMapterhornCoverage,plannedMapterhornGrid,coverageWindow,parseBounds,readLimited,coverageFeatures,rectangle,area};
