import {BACKROAD_BOUNDS, BACKROAD_MAX_ZOOM, BACKROAD_TILE_URL} from './backroad-status.mjs';

const MERCATOR_LIMIT=85.05112878;
const MAX_TILES=128, MAX_TILE_BYTES=2*1024**2, MAX_TOTAL_BYTES=24*1024**2;
const MAX_FEATURES=20000, MAX_POINTS=100000, MAX_DICTIONARY=16384;
const UNAVAILABLE='Backroad Status roads could not load.';
const LIMIT='Backroad Status road coverage is too large for one study.';
const INVALID='Invalid Backroad Status vector tile.';
const encoder=new TextDecoder('utf-8',{fatal:true});
const webX=lon=>(lon+180)/360;
const webY=lat=>(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2;
const lon=x=>x*360-180;
const lat=y=>Math.atan(Math.sinh(Math.PI*(1-2*y)))*180/Math.PI;
const same=(a,b)=>a[0]===b[0]&&a[1]===b[1];
const project=([w,s,e,n],scale=1)=>[webX(w)*scale,webY(n)*scale,webX(e)*scale,webY(s)*scale];
const positiveBox=b=>b[0]<b[2]&&b[1]<b[3];
const empty=()=>({type:'FeatureCollection',features:[]});
const invalid=()=>{throw new Error(INVALID);};
const limit=()=>{throw new Error(LIMIT);};

function requestPlan(bounds){
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||!positiveBox(bounds)
    ||bounds[0]<-180||bounds[2]>180||bounds[1]<=-MERCATOR_LIMIT||bounds[3]>=MERCATOR_LIMIT)throw new Error('Invalid Backroad Status study bounds.');
  const clipped=[Math.max(bounds[0],BACKROAD_BOUNDS[0]),Math.max(bounds[1],BACKROAD_BOUNDS[1]),
    Math.min(bounds[2],BACKROAD_BOUNDS[2]),Math.min(bounds[3],BACKROAD_BOUNDS[3])];
  if(!positiveBox(clipped))return {tiles:[],clipped};
  const z=BACKROAD_MAX_ZOOM, count=2**z;
  const [l,t,r,b]=project(clipped,count);
  const x0=Math.floor(l), y0=Math.floor(t), x1=Math.ceil(r)-1,y1=Math.ceil(b)-1;
  if((x1-x0+1)*(y1-y0+1)>MAX_TILES)limit();
  const tiles=[];
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)tiles.push({z,x,y});
  return {tiles,clipped};
}

class Reader {
  constructor(bytes){this.bytes=bytes;this.pos=0;}
  uint(max=0xffffffff){
    let value=0, factor=1;
    for(let i=0;i<5;i++,factor*=128){
      if(this.pos>=this.bytes.length)invalid();
      const byte=this.bytes[this.pos++];value+=(byte&127)*factor;
      if(!(byte&128)){if(value>max)invalid();return value;}
    }
    invalid();
  }
  get done(){return this.pos===this.bytes.length;}
  skip(n){if(this.pos+n>this.bytes.length)invalid();this.pos+=n;}
  body(){
    const n=this.uint(), start=this.pos;this.skip(n);
    return this.bytes.subarray(start,this.pos);
  }
  skipField(wire){
    if(wire===0){
      // Some feature IDs are uint64. We don't need their values.
      for(let i=0;i<10;i++){
        if(this.done)invalid();
        const byte=this.bytes[this.pos++];
        if(i===9&&byte>1)invalid();
        if(!(byte&128))return;
      }
      invalid();
    } else if(wire===1)this.skip(8);
    else if(wire===2)this.skip(this.uint());
    else if(wire===5)this.skip(4);
    else invalid();
  }
  fields(){
    const reader=this;
    return (function*(){
      while(!reader.done){
        const key=reader.uint(),field=Math.floor(key/8),wire=key%8;
        if(!field)invalid();yield key; // Consumer reads or skips the value.
      }
    })();
  }
}
const skip=(reader,key)=>reader.skipField(key%8);
const signed=n=>n%2?-(n+1)/2:n/2;
function rowValue(bytes){
  const r=new Reader(bytes);let value, read=false;
  for(const f of r.fields()){
    if(read)invalid();
    read=true;
    if(f===10)value=encoder.decode(r.body());
    else if(f===56)value=r.uint(1)===1;
    else {skip(r,f);value=undefined;}
  }
  return value;
}
const CLOSED=new Set(['IMPASSABLE','CLOSED','ROAD_CLOSED','PERMANENTLY_CLOSED','TEMPORARILY_CLOSED',
  'CLOSED_TO_TRAFFIC','CLOSED_TO_PUBLIC','NOT_PASSABLE','NOT_TRAVERSABLE']);
const STATUS_KEYS=new Set(['condition','conditionDisplayName','status','accessStatus','closureStatus','roadStatus']);
const CLOSED_KEYS=new Set(['closed','isClosed','impassable','isImpassable']);
const PASSABLE_KEYS=new Set(['passable','isPassable']);
function blockedProperty(key,value){
  const token=typeof value==='string'?value.trim().toUpperCase().replace(/[ -]+/g,'_'):'';
  const trueValue=value===true||token==='TRUE';
  const falseValue=value===false||token==='FALSE';
  return (STATUS_KEYS.has(key)&&CLOSED.has(token))||(CLOSED_KEYS.has(key)&&trueValue)||(PASSABLE_KEYS.has(key)&&falseValue);
}
function roadLayer(bytes,budget){
  const r=new Reader(bytes), keys=[],values=[],features=[];
  let isRoad=false, extent=4096, sawName=false;
  for(const f of r.fields()){
    if(f===10){if(sawName)invalid();sawName=true;isRoad=encoder.decode(r.body())==='roads';if(!isRoad)return null;}
    else if(f===18){const body=r.body();features.push(body);if(features.length>MAX_FEATURES)limit();}
    else if(f===26){const body=r.body();keys.push(body);if(keys.length>MAX_DICTIONARY)limit();}
    else if(f===34){const body=r.body();values.push(body);if(values.length>MAX_DICTIONARY)limit();}
    else if(f===40)extent=r.uint();
    else skip(r,f);
  }
  if(!isRoad)return null;
  if(extent<1||extent>2**26)invalid();
  budget.features+=features.length;if(budget.features>MAX_FEATURES)limit();
  return {extent, features, keys:keys.map(b=>encoder.decode(b)), values:values.map(rowValue)};
}
function packed(bytes,parent,append){
  const r=new Reader(bytes);
  while(!r.done)append(r.uint(),parent);
}
function featureData(bytes,layer){
  const r=new Reader(bytes),tagFields=[],geometryFields=[];
  let type=0;
  for(const f of r.fields()){
    if(f===24)type=r.uint(3);
    else if(f===18)tagFields.push(r.body());
    else if(f===34)geometryFields.push(r.body());
    else skip(r,f);
  }
  if(type!==2)return null;
  if(!geometryFields.length)invalid();
  let key, blocked=false;
  for(const body of tagFields)packed(body,layer,(v,{keys,values})=>{
    if(key===undefined){if(v>=keys.length)invalid();key=keys[v];}
    else {if(v>=values.length)invalid();blocked ||= blockedProperty(key,values[v]);key=undefined;}
  });
  if(key!==undefined)invalid();
  return {blocked,geometryFields};
}
function decodeLines(geometryFields,extent,budget){
  let x=0,y=0,i=0,left=0,delta=0,move=false;
  const paths=[];
  for(const bytes of geometryFields)packed(bytes,null,v=>{
    if(i===0&&left===0){
      const id=v%8;left=Math.floor(v/8);
      // LineString: exactly one MoveTo followed by at least one LineTo.
      if(id===1){if(left!==1||paths.at(-1)?.length===1)invalid();move=true;paths.push([]);}
      else if(id===2){if(left<1||!move||paths.at(-1)?.length!==1)invalid();move=false;}
      else invalid();
      return;
    }
    if(i===0){delta=signed(v);i=1;return;}
    x+=delta;y+=signed(v);i=0;left--;
    // Preserve normal MVT tile-buffer geometry but never admit huge projected jumps.
    if(x< -extent||y< -extent||x>2*extent||y>2*extent)invalid();
    if(++budget.points>MAX_POINTS)limit();
    paths.at(-1).push([x,y]);
  });
  if(i||left||!paths.length||paths.at(-1).length<2)invalid();
  return paths;
}
function lineInBox(a,b,box){
  if(same(a,b))return null;
  let start=0,end=1;
  for(let k=0;k<2;k++){
    const d=b[k]-a[k];
    if(!d){if(a[k]<box[k]||a[k]>box[k+2])return null;continue;}
    const t=(box[k]-a[k])/d,u=(box[k+2]-a[k])/d;
    start=Math.max(start,Math.min(t,u));end=Math.min(end,Math.max(t,u));
    if(start>=end)return null;
  }
  const point=t=>t===0?a:t===1?b:a.map((v,k)=>Math.max(box[k],Math.min(box[k+2],v+t*(b[k]-v))));
  return [point(start),point(end)];
}
function clipPath(line,tile,extent,bounds){
  // Clip segments in their native projection and retain each disjoint piece.
  const scale=2**tile.z, [l,t,r,b]=project(bounds,scale);
  const box=[(l-tile.x)*extent,(t-tile.y)*extent,(r-tile.x)*extent,(b-tile.y)*extent];
  const paths=[];
  let current;
  for(let i=1;i<line.length;i++){
    const a=line[i-1], b=line[i];
    if(same(a,b))continue;
    const part=lineInBox(a,b,box);
    if(!part){current=null;continue;}
    if(current&&same(current.at(-1),part[0]))current.push(part[1]);
    else{current=part;paths.push(current);}
  }
  return paths.map(p=>p.map(([x,y])=>[
    Math.max(bounds[0],Math.min(bounds[2],lon((tile.x+x/extent)/scale))),
    Math.max(bounds[1],Math.min(bounds[3],lat((tile.y+y/extent)/scale))),
  ]));
}
function tilePaths(bytes,tile,bounds,budget){
  let seenRoads=false;
  const r=new Reader(bytes),paths=[];
  for(const f of r.fields()){
    if(f!==26){skip(r,f);continue;}
    const layer=roadLayer(r.body(),budget);
    if(!layer)continue;
    if(seenRoads)invalid();
    seenRoads=true;
    for(const body of layer.features){
      const feature=featureData(body,layer);
      if(!feature)continue;
      for(const line of decodeLines(feature.geometryFields,layer.extent,budget)){
        for(const coords of clipPath(line,tile,layer.extent,bounds))paths.push({coords,blocked:feature.blocked});
      }
    }
  }
  return paths;
}
const pointKey=p=>p.map(n=>n.toFixed(8)).join(',');
const edgeKey=(a,b)=>a<b?a+'/'+b:b+'/'+a;
function roadsFromPaths(paths){
  // Tile buffers may repeat geometry. A coincident segment reported closed in
  // either copy cannot acquire the Backroad Status road preference elsewhere.
  const closed=new Set(),used=new Set(),features=[];
  for(const {coords,blocked} of paths){
    if(!blocked)continue;
    for(let i=1;i<coords.length;i++)closed.add(edgeKey(pointKey(coords[i-1]),pointKey(coords[i])));
  }
  for(const {coords,blocked} of paths){
    if(blocked)continue;
    let line,before=pointKey(coords[0]);
    for(let i=1;i<coords.length;i++){
      const next=pointKey(coords[i]),key=edgeKey(before,next);
      if(before!==next){
        if(closed.has(key)||used.has(key))line=null;
        else {
          used.add(key);
          if(line)line.push(coords[i]);
          else {
            line=[coords[i-1],coords[i]];
            features.push({type:'Feature',properties:{kind:'road',source:'backroadstatus'},geometry:{type:'LineString',coordinates:line}});
          }
        }
      }
      before=next;
    }
  }
  return {type:'FeatureCollection',features};
}
async function readTile(response,budget){
  const length=Number(response.headers?.get('content-length'));
  if(length>MAX_TILE_BYTES)limit();
  if(!response.body?.getReader){
    const bytes=new Uint8Array(await response.arrayBuffer());
    budget.bytes+=bytes.length;if(bytes.length>MAX_TILE_BYTES||budget.bytes>MAX_TOTAL_BYTES)limit();
    return bytes;
  }
  const reader=response.body.getReader(), parts=[];
  let count=0;
  try{
    while(true){
      const {value,done}=await reader.read();if(done)break;
      count+=value.byteLength;budget.bytes+=value.byteLength;
      if(count>MAX_TILE_BYTES||budget.bytes>MAX_TOTAL_BYTES)limit();
      parts.push(value);
    }
  }catch(error){await reader.cancel().catch(()=>{});throw error;}
  finally{reader.releaseLock();}
  const result=new Uint8Array(count);
  let offset=0;
  for(const part of parts){result.set(part,offset);offset+=part.length;}
  return result;
}

export async function fetchBackroadRoads(bounds,{signal,fetchImpl=fetch}={}){
  signal?.throwIfAborted();
  const {tiles,clipped}=requestPlan(bounds);
  if(!tiles.length)return empty();
  const controller=new AbortController(), combined=AbortSignal.any([controller.signal,AbortSignal.timeout(15000),...(signal?[signal]:[])]);
  const budget={bytes:0,features:0,points:0}, results=[];
  let next=0;
  try{
    await Promise.all(Array.from({length:Math.min(6,tiles.length)},async()=>{
      while(next<tiles.length){
        const i=next++, {z,x,y}=tiles[i];combined.throwIfAborted();
        const url=BACKROAD_TILE_URL.replace('{z}',z).replace('{x}',x).replace('{y}',y);
        const response=await fetchImpl(url,{signal:combined});
        combined.throwIfAborted();
        if(response.status===204){results[i]=[];continue;}
        if(!response.ok)throw new Error(UNAVAILABLE);
        const bytes=await readTile(response,budget);
        combined.throwIfAborted();
        results[i]=tilePaths(bytes,tiles[i],clipped,budget);
      }
    }));
  }catch(error){
    controller.abort();
    signal?.throwIfAborted();
    if([INVALID,LIMIT,UNAVAILABLE].includes(error?.message))throw error;
    throw new Error(UNAVAILABLE,{cause:error});
  }
  return roadsFromPaths(results.flat());
}
