// Account exports store only the exact GPX profile written by routeGpx, not
// imported markup. Parse it in order so arbitrary XML, external entities,
// and malformed point data cannot be retained as a generated route.
export const MAX_GPX_IMPORT_BYTES=25_000_000;
export const GPX_IMPORT_SIZE_ERROR='GPX files can be up to 25 MB.';
export const MAX_STUDY_GPX_BYTES=2*1024**2;
const prefix='<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="QTopo terrain review" xmlns="http://www.topografix.com/GPX/1/1">';
const textPattern=/(?:[^<&]|&(?:amp|lt|gt|quot|apos);)*/uy;
const number=/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const pointPattern=/<(?:wpt|trkpt) lat="([^"]{1,40})" lon="([^"]{1,40})">/y;
export function validStudyGpx(value){
  if(typeof value!=='string'||value.length>MAX_STUDY_GPX_BYTES||!value.startsWith(prefix)||
    new TextEncoder().encode(value).byteLength>MAX_STUDY_GPX_BYTES||
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value))return false;
  let at=prefix.length;
  const tag=s=>{
    if(!value.startsWith(s,at))return false;
    at+=s.length;return true;
  };
  const field=(name,check=()=>true)=>{
    if(!tag('<'+name+'>'))return false;
    textPattern.lastIndex=at;
    const text=textPattern.exec(value)[0];
    at=textPattern.lastIndex;
    return check(text)&&tag('</'+name+'>');
  };
  const validNumber=text=>number.test(text)&&Number.isFinite(Number(text));
  const point=name=>{
    if(!value.startsWith('<'+name+' ',at))return false;
    pointPattern.lastIndex=at;
    const match=pointPattern.exec(value);
    if(!match)return false;
    const [,lat,lon]=match;
    at=pointPattern.lastIndex;
    return validNumber(lat)&&validNumber(lon)&&Math.abs(Number(lat))<85.051129&&Math.abs(Number(lon))<=180;
  };
  if(!tag('<metadata>')||!field('desc')||!tag('</metadata>'))return false;
  let waypoints=0;
  while(value.startsWith('<wpt ',at)){
    if(++waypoints>100||!point('wpt')||!field('name')||!field('desc')||
      !tag('<type>QTopo route stop</type></wpt>'))return false;
  }
  if(!tag('<trk>')||!field('name')||!field('desc')||!tag('<trkseg>\n'))return false;
  let points=0;
  while(value.startsWith('<trkpt ',at)){
    if(!point('trkpt'))return false;
    if(value.startsWith('<ele>',at)&&!field('ele',validNumber))return false;
    tag('<cmt>Anchor exit: locally relaxed exclusion</cmt>');
    if(!tag('</trkpt>\n'))return false;
    points++;
  }
  return points>=2&&tag('</trkseg></trk></gpx>\n')&&at===value.length;
}
