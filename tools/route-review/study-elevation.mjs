// Planned acquisition only: survey discovery and numeric coverage validation
// still run during preparation. Keep these bounds/priorities aligned with
// selected_dem_source and regional discovery in prepare-route-study.py.
const datasets=[
  {id:'canada-mrdem-30',name:'NRCan MRDEM30',bounds:[-139,48,-110,60],
    url:'https://open.canada.ca/data/en/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da',resolution:'30 m',note:'30 m terrain; coverage checked during preparation.'},
  {id:'qld',name:'Queensland elevation surveys',bounds:[138,-29.5,155,-9],
    url:'https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer',resolution:'1 m public surveys; availability checked during preparation',note:'Survey and coverage selected during preparation.'},
  {id:'nsw',name:'NSW elevation',bounds:[140.9,-37.6,154,-28.15],
    url:'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer',resolution:'nominal 5 m',note:'Coverage checked during preparation.'},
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
    :finer>=99.95?'Finer source footprints span the area.':'About '+percent(100-finer)+' of the area has no mapped source finer than the Copernicus 30 m baseline.';
  const estimate=Number.isFinite(grid?.spacingMetres)?`Routing tile grid: about ${format(grid.spacingMetres,2)} m at the centre if zoom ${grid.zoom} is available throughout. It may be coarser and does not add native terrain detail.`:'';
  return {sourceRows,fallback,estimate};
}

export function studyElevationPlan(bounds,choice,supportedFetchProviders=[]) {
  const hasBounds=valid(bounds),available=hasBounds?datasets.filter(dataset=>supportedFetchProviders.includes(dataset.id)
    &&(!dataset.bounds||contains(dataset.bounds,bounds))):[];
  const choices=available.length?[{id:'auto',name:'Automatic · regional first'},...(available.some(dataset=>dataset.id==='mapterhorn')?[{id:'mapterhorn',name:'Mapterhorn · global'}]:[])]:[];
  const result={hasBounds,available,choices};
  if(!hasBounds)return {...result,message:'Set route bounds first by placing A and B or importing a GPX recording.'};
  if(!available.length)return {...result,message:'No downloadable elevation dataset is configured for this area.'};
  if(!choices.some(item=>item.id===choice))return {...result,message:'Choose an elevation dataset.'};
  const dataset=choice==='mapterhorn'?available.find(dataset=>dataset.id==='mapterhorn'):available[0];
  const overlap=choice==='auto'&&dataset.id==='qld'&&available.some(item=>item.id==='nsw');
  return {...result,id:dataset.id,message:`Planned: ${dataset.name}. ${overlap?'Survey coverage checked during preparation; NSW elevation may be used here.':dataset.note}`};
}
