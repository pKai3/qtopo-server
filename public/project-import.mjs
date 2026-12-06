// Keep imports private and bounded. All supported inputs specify WGS84
// coordinates; don't guess units or swap latitude and longitude.
export const MAX_PROJECT_IMPORT_BYTES=25_000_000;
export const PROJECT_IMPORT_SIZE_ERROR='Choose a GPX, GeoJSON or CSV file up to 25 MB.';
const MAX_POINTS=250, LAT_LIMIT=85.051129;
const MAX_TRACK_POINTS=200_000;
const clean=(value,limit)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,limit):'';
const num=value=>typeof value==='number'?value:typeof value==='string'&&/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(value.trim())?Number(value):NaN;
const escapeXml=value=>String(value).replace(/[<>&"']/g,ch=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[ch]));
function point(lon,lat,where){
  const p=[num(lon),num(lat)];
  if(!p.every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>=LAT_LIMIT)throw new Error(where+': invalid WGS84 longitude or latitude.');
  return p;
}
function waypoint(list,coords,name,notes,where){
  if(list.length>=MAX_POINTS)throw new Error('Import up to '+MAX_POINTS+' waypoints per file. Split this file and try again.');
  list.push({kind:'waypoint',name:clean(name,120)||'Waypoint '+(list.length+1),notes:clean(notes,1000),point:point(coords[0],coords[1],where)});
}
function parseGeoJson(text){
  const out=[];
  let json;
  try{json=JSON.parse(text);}catch{throw new Error('This is not valid GeoJSON.');}
  const features=json?.type==='FeatureCollection'?json.features:json?.type==='Feature'?[json]:[{geometry:json}];
  if(!Array.isArray(features))throw new Error('This GeoJSON has no valid features.');
  for(const [i,feature] of features.entries()){
    const g=feature?.geometry,p=feature?.properties||{};
    if(!g||!['Point','MultiPoint'].includes(g.type))continue;
    const coords=g.type==='Point'?[g.coordinates]:g.coordinates;
    if(!Array.isArray(coords))throw new Error('GeoJSON feature '+(i+1)+': expected coordinates.');
    for(const [j,coord] of coords.entries()){
      if(!Array.isArray(coord)||coord.length<2||typeof coord[0]!=='number'||typeof coord[1]!=='number')throw new Error('GeoJSON feature '+(i+1)+': expected numeric longitude and latitude.');
      const name=p.name||p.title;
      waypoint(out,coord,name&&coords.length>1?name+' '+(j+1):name,p.description||p.notes,'GeoJSON feature '+(i+1));
    }
  }
  return out;
}
function csvRows(text){
  const rows=[];let row=[],field='',quoted=false,closed=false;
  const push=()=>{row.push(field);field='';closed=false;};
  const finish=()=>{push();if(row.some(cell=>cell.trim()))rows.push(row);row=[];if(rows.length>MAX_POINTS+1)throw new Error('Import up to '+MAX_POINTS+' waypoints per CSV file.');};
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'){
        if(text[i+1]==='"'){field+='"';i++;}
        else {quoted=false;closed=true;}
      }else field+=ch;
    }else if(ch===',')push();
    else if(ch==='\n'||ch==='\r'){finish();if(ch==='\r'&&text[i+1]==='\n')i++;}
    else if(ch==='"'&&!field&&!closed)quoted=true;
    else if(closed){if(ch!==' '&&ch!=='\t')throw new Error('Invalid CSV quoting.');}
    else if(ch==='"')throw new Error('Invalid CSV quoting.');
    else field+=ch;
    if(row.length>100)throw new Error('CSV has too many columns.');
  }
  if(quoted)throw new Error('Invalid CSV: a quoted field was not closed.');
  finish();return rows;
}
function parseCsv(text){
  const rows=csvRows(text), header=(rows.shift()||[]).map(v=>v.trim().toLowerCase());
  const col=(...names)=>header.findIndex(x=>names.includes(x));
  const lat=col('lat','latitude'),lon=col('lon','lng','long','longitude'),name=col('name','title','label'),notes=col('notes','description','comment');
  if(lat<0||lon<0)throw new Error('CSV needs latitude and longitude columns, for example: name,lat,lon.');
  const out=[];
  for(const [i,row] of rows.entries())waypoint(out,[row[lon],row[lat]],row[name],row[notes],'CSV row '+(i+2));
  return out;
}
function parseGpx(text,name,parseXml){
  if(/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error('GPX files must not contain XML entities or a document type.');
  const xml=parseXml(text);
  if(xml?.documentElement?.localName!=='gpx'||xml.querySelector('parsererror')||xml.doctype)throw new Error('This is not valid GPX.');
  const get=(node,tag)=>[...node.children].filter(child=>child.localName===tag);
  const value=(node,tag)=>get(node,tag)[0]?.textContent;
  const root=xml.documentElement,output=[];
  for(const [i,node] of get(root,'wpt').entries())
    waypoint(output,[node.getAttribute('lon'),node.getAttribute('lat')],value(node,'name'),value(node,'desc')||value(node,'cmt'),'GPX waypoint '+(i+1));
  const segments=get(root,'trk').flatMap(track=>get(track,'trkseg').map(segment=>get(segment,'trkpt')));
  segments.push(...get(root,'rte').map(route=>get(route,'rtept')));
  let trackPoints=0;
  const track=segments.flatMap((nodes,index)=>{
    // A standalone point is never treated as a route.
    if(nodes.length<2)return [];
    trackPoints+=nodes.length;
    if(trackPoints>MAX_TRACK_POINTS)throw new Error('Import up to 200,000 GPX track points. Split this file and try again.');
    return ['<trkseg>'+nodes.map(node=>{
      const [lon,lat]=point(node.getAttribute('lon'),node.getAttribute('lat'),'GPX track segment '+(index+1));
      const ele=num(value(node,'ele'));
      return '<trkpt lat="'+lat+'" lon="'+lon+'"'+(Number.isFinite(ele)?'><ele>'+ele+'</ele></trkpt>':'/>');
    }).join('')+'</trkseg>'];
  });
  if(track.length){
    const title=clean(value(get(root,'trk')[0]??get(root,'rte')[0],'name'),120)||name;
    const gpx='<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="QTopo" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>'+escapeXml(title)+'</name>'+track.join('')+'</trk></gpx>';
    if(new TextEncoder().encode(gpx).byteLength>MAX_PROJECT_IMPORT_BYTES)throw new Error('The imported track is too large after conversion. Split it into shorter tracks.');
    output.unshift({kind:'route',name:title,notes:'',gpx});
  }
  return output;
}
export function parseProjectImport(input,filename='',parseXml=text=>new DOMParser().parseFromString(text,'application/xml')){
  if(typeof input!=='string'||input.length>MAX_PROJECT_IMPORT_BYTES||new TextEncoder().encode(input).byteLength>MAX_PROJECT_IMPORT_BYTES)throw new Error(PROJECT_IMPORT_SIZE_ERROR);
  const text=input.replace(/^\ufeff/,'').trim(),name=clean(filename.replace(/\.(gpx|geojson|json|csv)$/i,''),120)||'Imported route';
  const format=filename.toLowerCase().split('.').pop(),first=text[0];
  const items=format==='gpx'||first==='<'?parseGpx(text,name,parseXml)
    :format==='geojson'||format==='json'||first==='{'?parseGeoJson(text)
      :format==='csv'?parseCsv(text):null;
  if(!items)throw new Error('Choose a GPX, GeoJSON, or CSV file.');
  if(!items.length)throw new Error('No waypoints or usable tracks were found in this file.');
  return items;
}

// Do not retry a failed upload automatically: an uncertain response can have
// committed an item. Report confirmed saves and stop before another write.
export async function saveProjectImport(items,{save,assign,isCurrent=()=>true}){
  const result={saved:0,waypoints:0,routes:0,assignmentFailed:false,error:null};
  for(const entry of items){
    if(!isCurrent())break;
    let item;
    try{
      ({item}=await save(entry));
      if(typeof item?.id!=='string')throw new Error('Could not confirm whether the item was saved.');
    }catch(error){result.error=error;break;}
    result.saved++;
    result[entry.kind==='waypoint'?'waypoints':'routes']++;
    if(!isCurrent())break;
    if(assign)try{await assign(item,entry.kind);}
      catch(error){result.error=error;result.assignmentFailed=true;break;}
  }
  return result;
}
