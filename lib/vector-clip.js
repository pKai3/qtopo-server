const {gunzipSync}=require('node:zlib');
const {fields,message,varint,encode}=require('./vector-values');

function contourExclusion(value) {
  if(value===undefined)return null;
  if(Array.isArray(value)) {
    if(!value.length||value.length>8||value.some(v=>typeof v!=='string'))throw Object.assign(new Error('Invalid contour exclusion bounds'),{status:400});
    const unique=[...new Map(value.map(v=>{const bounds=contourExclusion(v);return [JSON.stringify(bounds),bounds];})).values()];
    return unique.length===1?unique[0]:unique;
  }
  const b=typeof value==='string'&&value.length<=160?value.split(',').map(v=>v.trim()?Number(v):NaN):[];
  if(b.length!==4||!b.every(Number.isFinite)||b[0]<-180||b[2]>180||b[1]<=-85.051129||b[3]>=85.051129||b[0]>=b[2]||b[1]>=b[3])
    throw Object.assign(new Error('Invalid contour exclusion bounds'),{status:400});
  return b;
}
function withContourExclusion(url,bounds) {
  const query=new URLSearchParams(url.split('?')[1]||'');
  if(query.getAll('excludeContours').some(value=>value.split(',').map(Number).join(',')===bounds.join(',')))return url;
  return `${url}${url.includes('?')?'&':'?'}excludeContours=${bounds.join(',')}`;
}
const same=(a,b)=>a[0]===b[0]&&a[1]===b[1];
function inside(p,[w,s,e,n]){return p[0]>=w&&p[0]<=e&&p[1]>=s&&p[1]<=n;}
// Subtract a rectangle from each segment, retaining both sides of a crossing.
function outsideParts(a,b,box) {
  let lo=0,hi=1;
  for(let k=0;k<2;k++) {
    const delta=b[k]-a[k];
    if(!delta){if(a[k]<box[k]||a[k]>box[k+2])return [[a,b]];continue;}
    const t0=(box[k]-a[k])/delta,t1=(box[k+2]-a[k])/delta;
    lo=Math.max(lo,Math.min(t0,t1));hi=Math.min(hi,Math.max(t0,t1));
    if(lo>hi)return [[a,b]];
  }
  const at=t=>a.map((v,k)=>Math.round(v+(b[k]-v)*t));
  return [...(lo>0?[[a,at(lo)]]:[]),...(hi<1?[[at(hi),b]]:[])].filter(([p,q])=>!same(p,q));
}
function decodeGeometry(body) {
  const cursor={pos:0},paths=[];let x=0,y=0,line;
  while(cursor.pos<body.length){
    const command=varint(body,cursor),id=command%8,count=Math.floor(command/8);
    if(!count||![1,2,7].includes(id))throw new Error('Invalid contour geometry');
    for(let i=0;i<count;i++) {
      if(id===7){if(line?.length)line.push([...line[0]]);continue;}
      const dx=varint(body,cursor),dy=varint(body,cursor);
      x+=dx%2?-(dx+1)/2:dx/2;y+=dy%2?-(dy+1)/2:dy/2;
      if(id===1){line=[];paths.push(line);}
      if(!line)throw new Error('Invalid contour line');
      line.push([x,y]);
    }
  }
  return paths;
}
function geometry(paths,type) {
  let x=0,y=0;const commands=[];
  const point=p=>{for(const d of [p[0]-x,p[1]-y])commands.push(encode(d<0?-2*d-1:2*d));[x,y]=p;};
  for(const line of paths) {
    commands.push(encode(9));point(line[0]);
    if(type===2){commands.push(encode((line.length-1)*8+2));for(const p of line.slice(1))point(p);}
  }
  return Buffer.concat(commands);
}
function clipFeature(buffer,box) {
  const entries=fields(buffer),kind=entries.find(f=>f.key===24),shape=entries.find(f=>f.key===34);
  if(!kind||!shape)return buffer;
  const type=varint(kind.body,{pos:0});if(type!==1&&type!==2)return buffer;
  const original=decodeGeometry(shape.body),clipped=[];
  if(type===1)clipped.push(...original.filter(line=>!inside(line[0],box)));
  else for(const line of original){
    let current=[];
    const flush=()=>{if(current.length>1)clipped.push(current);current=[];};
    for(let i=1;i<line.length;i++) {
      const parts=outsideParts(line[i-1],line[i],box);
      if(!parts.length){flush();continue;}
      for(const [a,b]of parts){if(current.length&&!same(current.at(-1),a))flush();if(!current.length)current.push(a);current.push(b);}
    }
    flush();
  }
  if(!clipped.length)return null;
  const encoded=geometry(clipped,type);if(encoded.equals(shape.body))return buffer;
  return Buffer.concat(entries.map(f=>f===shape?message(f.key,encoded):f.raw));
}
function clipContourTile(bytes,bounds,{z,x,y}) {
  if(!bounds)return bytes;
  const exclusions=Array.isArray(bounds[0])?bounds:[bounds];
  const data=bytes[0]===0x1f&&bytes[1]===0x8b?gunzipSync(bytes,{maxOutputLength:32*1024*1024}):bytes;
  const project=(lon,lat,extent)=>[(lon+180)/360*2**z*extent-x*extent,(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z*extent-y*extent];
  return Buffer.concat(fields(data).map(tileField=>{
    if(tileField.key!==26)return tileField.raw;
    const entries=fields(tileField.body),name=entries.find(f=>f.key===10)?.body.toString('utf8');
    if(!/contour/i.test(name||''))return tileField.raw;
    const extentField=entries.find(f=>f.key===40),extent=extentField?varint(extentField.body,{pos:0}):4096;
    const boxes=exclusions.map(bounds=>{const [w,n]=project(bounds[0],bounds[3],extent),[e,s]=project(bounds[2],bounds[1],extent);return [w,n,e,s];});
    let changed=false;
    const output=entries.map(f=>{
      if(f.key!==18)return f.raw;
      let result=f.body;
      for(const box of boxes){result=clipFeature(result,box);if(!result)break;}
      if(result===f.body)return f.raw;
      changed=true;return result?message(f.key,result):Buffer.alloc(0);
    });
    return changed?message(26,Buffer.concat(output)):tileField.raw;
  }));
}
module.exports={contourExclusion,clipContourTile,withContourExclusion};
