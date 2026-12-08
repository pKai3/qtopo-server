export const DEM_SPACING_HELP='DEM resolution in metres is horizontal (XY) grid spacing, not elevation precision or vertical accuracy.';
// Planned acquisition only: survey discovery and numeric coverage validation
// still run during preparation. Keep these bounds/priorities aligned with
// selected_dem_source and regional discovery in prepare-route-study.py.
const datasets=[
  {id:'canada-mrdem-30',name:'NRCan MRDEM30',bounds:[-139,48,-110,60],
    url:'https://open.canada.ca/data/en/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da',resolution:'30 m',note:'30 m terrain; coverage checked during preparation.'},
  {id:'qld',name:'Queensland elevation surveys',bounds:[138,-29.5,155,-9],
    url:'https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer',resolution:'1 m public surveys; availability checked during preparation',note:'Survey and coverage selected during preparation.'},
  {id:'nsw',name:'NSW 5 m DEM',bounds:[140.9,-37.6,154,-28.15],
    url:'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer',resolution:'nominal 5 m',note:'Coverage checked during preparation.'},
  {id:'nsw-lidar',name:'NSW Spatial Services · provisioned LiDAR',bounds:[140.9,-37.6,154,-28.15],
    url:'https://elevation.fsdf.org.au/',resolution:'native 1 m or 2 m',note:'Only the installed ELVIS survey. Coverage is checked during preparation.'},
  {id:'mapterhorn',name:'Mapterhorn',url:'https://mapterhorn.com/data-access/',
    resolution:'varies by location; 30 m global baseline, finer local data',
    links:[{name:'Coverage',url:'https://mapterhorn.com/coverage/'},{name:'Source attribution',url:'https://mapterhorn.com/attribution/'}],
    note:'Global terrain; underlying resolution varies by location.'},
];
const valid=b=>Array.isArray(b)&&b.length===4&&b.every(Number.isFinite)&&b[0]<b[2]&&b[1]<b[3]
  &&b[0]>=-180&&b[2]<=180&&b[1]>-85.051129&&b[3]<85.051129;
const contains=(a,b)=>a[0]<=b[0]&&a[1]<=b[1]&&a[2]>=b[2]&&a[3]>=b[3];

export function mapterhornCoverageURL(bounds) {
  const url=new URL('https://mapterhorn.com/coverage/');
  if(valid(bounds))url.searchParams.set('bbox',bounds.map(value=>value.toFixed(6)).join(','));
  return url.href;
}
export const COVERAGE_PALETTE=[0,'#8a8893',.5,'#2e9c40',1,'#058d7f',2,'#287bd3',5,'#7a56c3',10,'#d28a2e',30,'#bf668c'];
export function coverageColor(spacing){
  if(!Number.isFinite(spacing)||spacing<=0)return COVERAGE_PALETTE[1];
  for(let i=2;i<COVERAGE_PALETTE.length;i+=2)if(spacing<=COVERAGE_PALETTE[i])return COVERAGE_PALETTE[i+1];
  return COVERAGE_PALETTE.at(-1);
}
export function coveragePaint(){
  const expr=['step',['coalesce',['get','spacing'],0],COVERAGE_PALETTE[1]];
  for(let i=2;i<COVERAGE_PALETTE.length;i+=2)expr.push(COVERAGE_PALETTE[i-2]+.00001,COVERAGE_PALETTE[i+1]);
  return expr;
}
const coverageLayers={
  mapterhorn:{label:'Mapterhorn',bounds:[-180,-85,180,85]},
  qld:{label:'Queensland LiDAR',bounds:[130,-32,164,-8],url:'https://spatial.information.qld.gov.au/arcgis/home/item.html?id=8863f9b61f44461ab03f064b2006f5a7'},
  nsw:{label:'NSW 5 m DEM',bounds:[140,-38,155,-27],url:'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer'},
  'canada-mrdem-30':{label:'Canada MRDEM30',bounds:[-142,41,-52,84],url:'https://open.canada.ca/data/en/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da'},
  'canada-hrdem':{label:'Canada HRDEM · Validate',bounds:[-142,41,-52,84],url:'https://open.canada.ca/data/en/dataset/957782bf-847c-4644-a757-e383c0057995'},
};
export function studyCoverageLayers(bounds,provider){
  if(!bounds||!provider)return [];
  return Object.entries(coverageLayers).filter(([id,layer])=>id===provider||bounds[0]<layer.bounds[2]&&bounds[2]>layer.bounds[0]&&bounds[1]<layer.bounds[3]&&bounds[3]>layer.bounds[1])
    .map(([id,layer])=>({id,...layer}));
}

export function mapterhornCoverageSummary({sources=[],finerPercent,grid}={}) {
  const format=(value,digits=1)=>value.toLocaleString(undefined,{maximumFractionDigits:digits});
  const percent=value=>value<=0?'0%':value<1?'<1%':value>=99.95?'100%':value>99?'>99%':format(value)+'%';
  const finer=Number.isFinite(finerPercent)?Math.min(100,Math.max(0,finerPercent)):null;
  const sourceRows=sources.filter(source=>source.id!=='glo30'&&Number.isFinite(source.percent)&&source.percent>0).map(source=>{
    const title=source.producer?source.producer+' · '+source.name:source.name;
    const spacing=Number.isFinite(source.resolutionMetres)?format(source.resolutionMetres,2)+' m source grid':'source spacing not published';
    return {id:source.id,title,detail:spacing+' · '+percent(source.percent)+' of area'};
  });
  const fallback=finer===null?'Regional detail could not be determined.'
    :finer>=99.95?'Finer source footprints span the area.':'Copernicus GLO-30'+(finer===0?'':' · '+percent(100-finer)+' fallback');
  const estimate=Number.isFinite(grid?.spacingMetres)?`Routing tile grid: about ${format(grid.spacingMetres,2)} m at the centre if zoom ${grid.zoom} is available throughout. It may be coarser and does not add native terrain detail.`:'';
  return {sourceRows,fallback,estimate};
}

// Exact at the scale of the published footprints, including holes. Treat a
// boundary hit as covered: a catalogue boundary is not proof of raster NoData.
function ringPosition([x,y],ring){
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [ax,ay]=ring[j],[bx,by]=ring[i];
    const cross=(x-ax)*(by-ay)-(y-ay)*(bx-ax);
    if(Math.abs(cross)<1e-12&&x>=Math.min(ax,bx)-1e-9&&x<=Math.max(ax,bx)+1e-9&&y>=Math.min(ay,by)-1e-9&&y<=Math.max(ay,by)+1e-9)return 0;
    if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)inside=!inside;
  }
  return inside?1:-1;
}
function coversPoint(shape,point){
  return shape.some(([outer,...holes])=>ringPosition(point,outer)>=0&&!holes.some(ring=>ringPosition(point,ring)>0));
}
export function regionalRoutingCoverage(footprints,points,{recording=false,singleSurvey=false}={}){
  if(!footprints.length)return {blocked:true,message:'No published coverage for this DEM. Choose Mapterhorn or move the route.'};
  // Large recordings can contain hundreds of thousands of vertices. Check an
  // even sample, including both ends, and leave numerical proof to preparation.
  const count=Math.min(64,points.length);
  const sample=Array.from({length:count},(_,i)=>points[Math.round(i*(points.length-1)/Math.max(1,count-1))]);
  const covered=footprints.map(shape=>sample.map(p=>coversPoint(shape,p)));
  const missing=sample.map((_,i)=>i).filter(i=>!covered.some(hits=>hits[i]));
  if(missing.length){
    const where=recording?'part of the recording':missing.map(i=>i===0?'A':i===count-1?'B':`Stop ${i}`).join(', ');
    return {blocked:!recording&&missing.length===count,warning:true,message:`No published DEM footprint at ${where}. Choose Mapterhorn or move the route.`};
  }
  if(singleSurvey&&!covered.some(hits=>hits.every(Boolean)))
    return {blocked:false,warning:true,message:'No single Queensland 1 m survey covers the checked route points. Try Mapterhorn.'};
  return {blocked:false,message:recording?'Checked recording points are within published footprints.':'Route points are within published footprints.'};
}

export function studyElevationPlan(bounds,choice,supportedFetchProviders=[]) {
  const hasBounds=valid(bounds),available=hasBounds?datasets.filter(dataset=>supportedFetchProviders.includes(dataset.id)
    &&(!dataset.bounds||contains(dataset.bounds,bounds))):[];
  const choices=available.length?[...(available.some(dataset=>dataset.id==='mapterhorn')?[{id:'mapterhorn',name:'Mapterhorn · global'}]:[]),...(available.some(dataset=>dataset.id==='nsw')?[{id:'nsw-5m',name:'NSW 5 m DEM'}]:[]),...(available.some(dataset=>dataset.id==='nsw-lidar')?[{id:'nsw-lidar',name:'NSW LiDAR · installed survey'}]:[]),...(available.some(dataset=>dataset.id!=='nsw-lidar')?[{id:'auto',name:'Automatic · regional first'}]:[])]:[];
  const result={hasBounds,available,choices};
  if(!hasBounds)return {...result,message:'Set route bounds first by placing A and B or importing a GPX recording.'};
  if(!available.length)return {...result,message:'No downloadable elevation dataset is configured for this area.'};
  if(!choices.some(item=>item.id===choice))return {...result,message:'Choose an elevation dataset.'};
  const dataset=choice==='auto'?available.find(dataset=>dataset.id!=='nsw-lidar'):available.find(dataset=>dataset.id===(choice==='nsw-5m'?'nsw':choice));
  if(!dataset)return {...result,message:'Choose a configured elevation dataset.'};
  const overlap=choice==='auto'&&dataset.id==='qld'&&available.some(item=>item.id==='nsw');
  return {...result,id:dataset.id,message:`Planned: ${dataset.name}. ${overlap?'Survey coverage checked during preparation; NSW 5 m DEM may be used here.':dataset.note}`};
}


// Only retry transport and transient HTTP failures. A stale pan or source
// choice aborts both the request and any backoff timer.
export async function fetchCoverageJSON(url,{signal,fetchImpl=fetch,onRetry=()=>{},delays=[1500,4000]}={}){
  for(let attempt=0;;attempt++){
    signal?.throwIfAborted();
    let response,error;
    try{response=await fetchImpl(url,{signal});}
    catch(failure){error=failure;}
    signal?.throwIfAborted();
    if(response?.ok)return response.json();
    const status=response?.status;
    const retryable=error?.name==='TypeError'||status===408||status===429||[500,502,503,504].includes(status);
    if(!retryable||attempt>=delays.length){
      const body=await response?.json().catch(()=>null);
      throw new Error(body?.error||'Coverage lookup failed.');
    }
    const header=response?.headers?.get('Retry-After');
    const retryAt=header&&/^\d+$/.test(header)?Number(header)*1000:header?Date.parse(header)-Date.now():0;
    const delay=Math.max(delays[attempt],Number.isFinite(retryAt)?retryAt:0);
    // Leave the manual option available for long provider outages instead of
    // scheduling a hidden browser operation far into the future.
    if(delay>120000)throw new Error('The coverage provider is busy. Try again later.');
    onRetry(attempt+1);
    await new Promise((resolve,reject)=>{
      const abort=()=>{clearTimeout(timer);reject(signal.reason);};
      const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},delay);
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();
    });
  }
}
