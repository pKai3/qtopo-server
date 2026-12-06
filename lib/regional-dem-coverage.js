const polygon=require('polygon-clipping');
const {parseBounds,readLimited,coverageFeatures,rectangle,area}=require('./mapterhorn-coverage');

const providers={
  'qld-routing':{label:'Queensland routing DEM catalogue',url:'https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer',fields:'objectid,title,res_value,is_public',where:'category = 1 AND product_type IN (8,13) AND res_type = 1 AND res_value = 1 AND is_public = 1',bounds:[138,-29.5,155,-9]},
  qld:{label:'Queensland survey footprints',url:'https://spatial-gis.information.qld.gov.au/arcgis/rest/services/Elevation/ElevationProjectExtents/MapServer/0',fields:'project_name,title,res_value,vert_acc',where:'res_value > 0 AND res_value <= 1',bounds:[130,-32,164,-8]},
  'canada-hrdem':{label:'NRCan project footprints',url:'https://maps-cartes.services.geo.ca/server_serveur/rest/services/NRCan/coverage_HRDEM_en/MapServer/5',fields:'project_name,ftp_dtm1,ftp_dtm2,ftp_dtm3',bounds:[-142,41,-52,84]},
  'canada-mrdem-30':{label:'NRCan MRDEM catalogue extent',url:'https://datacube.services.geo.ca/stac/api/search?collections=mrdem-30&limit=1',bounds:[-142,41,-52,84]},
  nsw:{label:'NSW 5 m elevation footprints',url:'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer',fields:'Name,Category',where:'Category=1',bounds:[140,-38,155,-27]},
};
const text=value=>typeof value==='string'?value.trim().slice(0,130):'';
const overlaps=(a,b)=>a[0]<b[2]&&a[2]>b[0]&&a[1]<b[3]&&a[3]>b[1];
const MAX_RECORDS=160;
const HRDEM_COOLDOWN=30000;
function record(provider,properties){
  if(provider==='qld'){
    const spacing=Number(properties.res_value);
    if(!(spacing>0&&spacing<=1)||!/lidar/i.test(properties.title??''))return null;
    return {spacing,title:text(properties.title)||text(properties.project_name),accuracy:text(properties.vert_acc)};
  }
  if(provider==='canada-hrdem'){
    const resolutions=['ftp_dtm1','ftp_dtm2','ftp_dtm3'].map(key=>/\/(1|2)m(?:\/|$)/i.exec(properties[key]??'')?.[1]).filter(Boolean).map(Number);
    if(!resolutions.length)return null;
    return {spacing:Math.min(...resolutions),title:text(properties.project_name)};
  }
  if(provider==='canada-mrdem-30')return {spacing:30,title:'NRCan MRDEM30'};
  return {spacing:5,title:text(properties.Name)};
}
function summarizeRegional(provider,bounds,features) {
  const query=rectangle(bounds),total=area([query]),groups=new Map;
  for(const {properties={},geometry} of features) {
    const detail=record(provider,properties);
    if(!detail||!['Polygon','MultiPolygon'].includes(geometry?.type))continue;
    const shape=polygon.intersection(query,geometry.coordinates);
    if(!shape.length)continue;
    let group=groups.get(detail.spacing);
    if(!group)groups.set(detail.spacing,group={parts:[],surveys:new Map()});
    group.parts.push(shape);
    if(detail.title)group.surveys.set(detail.title,detail.accuracy||null);
  }
  const rows=[],shapes=[];
  for(const [spacing,{parts,surveys}]of [...groups].sort((a,b)=>a[0]-b[0])){
    const shape=polygon.union(...parts),id=provider+'-'+spacing;
    shapes.push([id,shape]);
    rows.push({id,name:provider==='qld'?'Queensland LiDAR':provider==='nsw'?'NSW elevation':provider==='canada-mrdem-30'?'NRCan MRDEM30':'NRCan bare-earth HRDEM',
      resolutionMetres:spacing,percent:Math.min(100,area(shape)/total*100),
      surveys:[...surveys].slice(0,10).map(([name,accuracy])=>({name,accuracy}))});
  }
  const all=shapes.map(([,shape])=>shape);
  return {sources:rows,coveredPercent:all.length?Math.min(100,area(polygon.union(...all))/total*100):0,map:coverageFeatures(shapes,rows)};
}
function arcgisGeometry({rings}={}) {
  if(!Array.isArray(rings))return null;
  const shells=[],holes=[];
  for(const ring of rings){
    if(ring.length<4)continue;
    let sign=0;
    for(let i=1;i<ring.length;i++)sign+=ring[i-1][0]*ring[i][1]-ring[i][0]*ring[i-1][1];
    if(sign<0)shells.push([ring]);else if(sign>0)holes.push([ring]);
  }
  if(!shells.length)return null;
  return {type:'MultiPolygon',coordinates:holes.length?polygon.difference(polygon.union(...shells),...holes):polygon.union(...shells)};
}
async function hrdemOverview(source,fetchImpl){
  // Use the same project-footprint layer as the detailed view, not the
  // generalized Project Extent layer. Dissolve only after reading the data.
  const url=source.url;
  const params=new URLSearchParams({f:'geojson',where:'ftp_dtm1 IS NOT NULL OR ftp_dtm2 IS NOT NULL OR ftp_dtm3 IS NOT NULL',
    outFields:'ftp_dtm1,ftp_dtm2,ftp_dtm3',returnGeometry:'true',outSR:'4326',maxAllowableOffset:'0.035',resultRecordCount:'1500'});
  const j=JSON.parse(await readLimited(url+'/query?'+params,fetchImpl,12*1024**2,{timeoutMs:35000}));
  if(!Array.isArray(j.features)||j.features.length>=1500||j.exceededTransferLimit||j.properties?.exceededTransferLimit)
    throw new Error('NRCan did not return the complete overview.');
  const parts=new Map();
  for(const {properties,geometry} of j.features){
    const detail=record('canada-hrdem',properties||{});
    if(!detail||!['Polygon','MultiPolygon'].includes(geometry?.type))continue;
    if(!parts.has(detail.spacing))parts.set(detail.spacing,[]);
    const polygons=geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates;
    // The overview is already generalized to hundredths of a degree.
    // Snap to integer hundredths before dissolving to avoid almost-coincident
    // vertices creating broken rings. Detailed project geometry is unchanged.
    for(const shape of polygons)parts.get(detail.spacing).push(shape.map(ring=>ring.map(([x,y])=>[Math.round(x*100),Math.round(y*100)])));
  }
  const sources=[],shapes=[];let finer=[];
  for(const [spacing,polygons] of [...parts].sort(([a],[b])=>a-b)){
    const dissolved=polygon.union(...polygons);
    const visible=finer.length?polygon.difference(dissolved,finer):dissolved;
    if(!visible.length)continue;
    const id='canada-hrdem-'+spacing;
    shapes.push([id,visible.map(shape=>shape.map(ring=>ring.map(([x,y])=>[x/100,y/100])))]);
    sources.push({id,name:'NRCan bare-earth HRDEM',resolutionMetres:spacing});
    finer=finer.length?polygon.union(finer,dissolved):dissolved;
  }
  if(!sources.length)throw new Error('No bare-earth overview footprints were returned.');
  const map=coverageFeatures(shapes,sources);
  for(const feature of map.features)feature.properties.overview=true;
  return {sources,map,label:source.label,overview:true};
}
function providerDelay(retryAfter,now){
  if(!retryAfter)return HRDEM_COOLDOWN;
  const delay=/^\d+$/.test(retryAfter)?Number(retryAfter)*1000:Date.parse(retryAfter)-now;
  return Number.isFinite(delay)?Math.max(HRDEM_COOLDOWN,delay):HRDEM_COOLDOWN;
}
function createRegionalDemCoverage({fetchImpl=fetch}={}){
  const cache=new Map();let active=0,hrdemActive=0,hrdemRetryAt=0,lastHrdemOverview;
  return async (provider,value,{overview=false}={})=>{
    const bounds=parseBounds(value),source=providers[provider];
    if(!Object.hasOwn(providers,provider)||!source||!overlaps(bounds,source.bounds))
      throw new RangeError('Choose a regional provider for this study area.');
    overview=overview&&['qld','nsw','canada-hrdem'].includes(provider);
    const window=overview?source.bounds:bounds;
    const key=JSON.stringify([provider,overview,window]),cached=cache.get(key);
    if(cached?.expiry>Date.now())return cached.promise;
    const hrdem=provider==='canada-hrdem';
    if(hrdem&&Date.now()<hrdemRetryAt){
      if(overview&&lastHrdemOverview)return {...lastHrdemOverview,stale:true};
      throw Object.assign(new Error('NRCan asked QTopo to slow down. Try again shortly.'),{status:429,retryAfter:String(Math.ceil((hrdemRetryAt-Date.now())/1000))});
    }
    if(active>=4||(hrdem&&hrdemActive>=2))throw new Error('Coverage lookup is busy.');

    if(cache.size>=60)cache.delete(cache.keys().next().value);
    const promise=(async()=>{
      active++;if(hrdem)hrdemActive++;
      try{
        if(hrdem&&overview){
          lastHrdemOverview=await hrdemOverview(source,fetchImpl);
          return lastHrdemOverview;
        }
        if(provider==='canada-mrdem-30'){
          const j=JSON.parse(await readLimited(source.url,fetchImpl,2*1024**2));
          const features=j.features?.filter(f=>f.collection==='mrdem-30'&&f.geometry);
          if(!features?.length)throw new Error('NRCan catalogue did not report a product footprint.');
          return {...summarizeRegional(provider,bounds,features),label:source.label,coarseFootprint:true};
        }
        const [xmin,ymin,xmax,ymax]=window;
        const imageService=provider==='nsw'||provider==='qld-routing';
        const p=new URLSearchParams({f:imageService?'json':'geojson',where:source.where||'1=1',inSR:'4326',outSR:'4326',geometryType:'esriGeometryEnvelope',
          geometry:JSON.stringify({xmin,ymin,xmax,ymax,spatialReference:{wkid:4326}}),spatialRel:'esriSpatialRelIntersects',
          returnGeometry:'true',outFields:source.fields,resultRecordCount:String(MAX_RECORDS),
          maxAllowableOffset:String(overview?0.008:provider==='qld-routing'?0.00001:Math.min(0.003,Math.max(0.000002,Math.min(xmax-xmin,ymax-ymin)/400)))});
        if(overview){
          const features=[];
          // NSW ImageServer pages in object-ID order by default; its query
          // rejects an explicit ORDER BY. The QLD feature layer accepts it.
          if(!imageService)p.set('orderByFields','OBJECTID ASC');
          // ArcGIS can return a short page and still report more records.
          // Do not publish a partial statewide map as complete.
          for(let page=0;page<12;page++){
            p.set('resultOffset',String(page*MAX_RECORDS));
            const j=JSON.parse(await readLimited(source.url+'/query?'+p,fetchImpl,4*1024**2));
            if(!Array.isArray(j.features))throw new Error('The catalogue did not return survey footprints.');
            features.push(...(imageService?j.features.map(f=>({properties:f.attributes,geometry:arcgisGeometry(f.geometry)})):j.features));
            if(j.exceededTransferLimit!==true&&j.properties?.exceededTransferLimit!==true&&j.features.length<MAX_RECORDS)
              return {...summarizeRegional(provider,window,features),label:source.label,overview:true};
          }
          throw new Error('The coverage catalogue did not finish loading.');
        }
        const j=JSON.parse(await readLimited(source.url+'/query?'+p,fetchImpl,(provider==='qld-routing'?16:2)*1024**2));
        if(j.exceededTransferLimit||j.properties?.exceededTransferLimit||j.features?.length>=MAX_RECORDS)
          throw new RangeError('Reduce the study area to preview all footprints.');
        const features=imageService?j.features?.map(f=>({properties:f.attributes,geometry:arcgisGeometry(f.geometry)})):j.features;
        if(!Array.isArray(features)||features.length&&!features.some(f=>f.geometry))
          throw new Error('This provider did not supply footprint geometry.');
        if(provider==='qld-routing'){
          const candidates=features.filter(({properties={}})=>Number(properties.res_value)===1&&properties.is_public===1
            &&!/\b(dsm|canopy|bathymetr\w*|surface model)\b/i.test(properties.title||''));
          if(candidates.some(f=>!f.geometry))throw new Error('A survey footprint is unavailable.');
          const query=rectangle(bounds);
          const footprints=candidates.map(({geometry})=>polygon.intersection(query,geometry.coordinates)).filter(shape=>shape.length);
          return {candidateCount:candidates.length,footprints};
        }
        return {...summarizeRegional(provider,bounds,features),label:source.label};
      }catch(error){
        if(hrdem&&(error.status===429||(error.status===503&&error.retryAfter))){
          const now=Date.now();hrdemRetryAt=Math.max(hrdemRetryAt,now+providerDelay(error.retryAfter,now));
          error.retryAfter=String(Math.ceil((hrdemRetryAt-now)/1000));
        }
        if(hrdem&&overview&&lastHrdemOverview)return {...lastHrdemOverview,stale:true};
        throw error;
      }finally{active--;if(hrdem)hrdemActive--;}
    })();
    cache.set(key,{expiry:Date.now()+(overview?6*60:30)*60*1000,promise});
    promise.catch(()=>{if(cache.get(key)?.promise===promise)cache.delete(key);});
    return promise;
  };
}
module.exports={createRegionalDemCoverage,summarizeRegional};
