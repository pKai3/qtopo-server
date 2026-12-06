const test=require('node:test');
const assert=require('node:assert/strict');
const {summarizeRegional,createRegionalDemCoverage}=require('../lib/regional-dem-coverage');
const square=(w,s,e,n)=>({type:'Polygon',coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]});
test('Queensland distinguishes native survey spacing and keeps the published vertical standard',()=>{
  const bounds=[150,-28,152,-26];
  const f={properties:{title:'Queensland LiDAR field survey',res_value:.5,vert_acc:'0.15 m @ 68% CL'},geometry:square(149,-30,151,-24)};
  const r=summarizeRegional('qld',bounds,[f,f,{properties:{title:'Other product',res_value:1},geometry:square(...bounds)}]);
  assert.equal(r.coveredPercent,50);
  assert.equal(r.sources.length,1);
  assert.equal(r.sources[0].resolutionMetres,.5);
  assert.equal(r.sources[0].surveys[0].accuracy,'0.15 m @ 68% CL');
  assert.ok(r.map.features[0].geometry.coordinates.flat(2).every(([x,y])=>x>=150&&x<=151&&y>=-28&&y<=-26));
});
test('Canada project footprints exclude DSM-only projects and keep native 1m and 2m separate',()=>{
  const bounds=[-125,49,-123,50];
  const r=summarizeRegional('canada-hrdem',bounds,[
    {properties:{project_name:'coarse',ftp_dtm1:'/root/2m/coarse/'},geometry:square(-125,49,-124,50)},
    {properties:{project_name:'fine',ftp_dtm1:'/root/1m/fine/'},geometry:square(-124,49,-123,50)},
    {properties:{project_name:'surface only',ftp_dsm1:'/root/1m/surface/'},geometry:square(...bounds)},
  ]);
  assert.equal(r.coveredPercent,100);
  assert.deepEqual(r.sources.map(x=>x.resolutionMetres),[1,2]);
  assert.deepEqual(r.map.features.map(x=>x.properties.spacing),[2,1]);
});
test('NSW ArcGIS rings with holes are interpreted as coverage geometry',async()=>{
  const coverage=createRegionalDemCoverage({fetchImpl:async url=>{
    assert.equal(new URL(url).searchParams.get('f'),'json');
    const shell=[[149,-35],[149,-33],[151,-33],[151,-35],[149,-35]];
    const hole=[[149.5,-34.5],[150.5,-34.5],[150.5,-33.5],[149.5,-33.5],[149.5,-34.5]];
    return Response.json({features:[{attributes:{Name:'NSW DEM',Category:1},geometry:{rings:[shell,hole]}}]});
  }});
  const r=await coverage('nsw',[149,-35,151,-33]);
  assert.ok(r.coveredPercent>74&&r.coveredPercent<76);
  assert.equal(r.map.features[0].geometry.coordinates[0].length,2);
});
test('catalogue extent is labelled broad coverage rather than a native survey',async()=>{
  const coverage=createRegionalDemCoverage({fetchImpl:async()=>Response.json({features:[{collection:'mrdem-30',geometry:square(-140,45,-120,60)}]})});
  const r=await coverage('canada-mrdem-30',[-125,49,-123,50]);
  assert.equal(r.coarseFootprint,true);
  assert.equal(r.sources[0].resolutionMetres,30);
});

test('Queensland routing preflight checks eligible ground rasters in the download catalogue',async()=>{
  const coverage=createRegionalDemCoverage({fetchImpl:async url=>{
    const parsed=new URL(url),params=parsed.searchParams;
    assert.match(parsed.pathname,/DEM_TimeSeries_AllUsers\/ImageServer\/query$/);
    assert.match(params.get('where'),/res_value = 1 AND is_public = 1/);
    assert.equal(Number(params.get('maxAllowableOffset')),0.00001);
    const shell=[[149,-28],[149,-26],[151,-26],[151,-28],[149,-28]];
    return Response.json({features:[
      {attributes:{objectid:2,title:'ground elevations',res_value:1,is_public:1},geometry:{rings:[shell]}},
      {attributes:{objectid:3,title:'DSM',res_value:1,is_public:1},geometry:{rings:[shell]}},
      {attributes:{objectid:4,title:'ground elevations',res_value:.5,is_public:1},geometry:{rings:[shell]}},
    ]});
  }});
  const {candidateCount,footprints}=await coverage('qld-routing',[149,-28,152,-26]);
  assert.equal(candidateCount,1);
  const {regionalRoutingCoverage}=await import('../tools/route-review/study-elevation.mjs');
  assert.match(regionalRoutingCoverage(footprints,[[150,-27],[151.5,-27]],{singleSurvey:true}).message,/ at B/);
  assert.equal(regionalRoutingCoverage([],[[150,-27],[151.5,-27]]).blocked,true);
  assert.match(regionalRoutingCoverage(footprints,[[150,-27],[151,-27]]).message,/within published/);
  const other=[square(151,-28,152,-26).coordinates];
  assert.match(regionalRoutingCoverage([...footprints,other],[[150,-27],[151.5,-27]],{singleSurvey:true}).message,/No single Queensland/);
});

test('statewide coverage pages through catalogues and reuses one overview across the region',async()=>{
  for(const provider of ['qld','nsw']){
    const offsets=[];
    const coverage=createRegionalDemCoverage({fetchImpl:async url=>{
      const params=new URL(url).searchParams;
      const offset=Number(params.get('resultOffset'));offsets.push(offset);
      assert.equal(Number(params.get('maxAllowableOffset')),0.008);
      assert.equal(params.get('orderByFields'),provider==='qld'?'OBJECTID ASC':null);
      const x=offset?151:149;
      const feature=provider==='qld'?{properties:{title:'QLD LiDAR',res_value:1},geometry:square(x,-30,x+1,-29)}:
        {attributes:{Name:'NSW 5 m'},geometry:{rings:[[[x,-30],[x,-29],[x+1,-29],[x+1,-30],[x,-30]]]}};
      return Response.json({features:[feature],exceededTransferLimit:!offset});
    }});
    const a=await coverage(provider,[148,-31,151,-29],{overview:true});
    const b=await coverage(provider,[151,-31,153,-29],{overview:true});
    assert.equal(a,b);
    assert.equal(a.overview,true);
    assert.equal(a.map.features[0].geometry.coordinates.length,2);
    assert.deepEqual(offsets,[0,160]);
  }
});

test('Canadian wide-view uses the same footprint layer and respects a throttled detail service',async()=>{
  const bounds=[-130,45,-110,55],calls=[];
  const coverage=createRegionalDemCoverage({fetchImpl:async url=>{
    const parsed=new URL(url);calls.push(parsed.pathname);
    assert.match(parsed.pathname,/\/5\/query$/);
    if(parsed.searchParams.has('geometry'))return new Response(null,{status:429,headers:{'Retry-After':'60'}});
    assert.match(parsed.searchParams.get('where'),/ftp_dtm1 IS NOT NULL/);
    return Response.json({features:[
      {properties:{ftp_dtm1:'/root/2m/terrain/'},geometry:square(-125,49,-124,50)},
      {properties:{ftp_dsm1:'/root/1m/surface/'},geometry:square(-125,49,-124,50)},
    ]});
  }});
  const overview=await coverage('canada-hrdem',bounds,{overview:true});
  assert.equal(overview.overview,true);assert.equal(overview.map.features.length,1);
  assert.deepEqual(overview.sources.map(r=>r.resolutionMetres),[2]);
  await assert.rejects(coverage('canada-hrdem',[-125,49,-124,50]),/unavailable/);
  await assert.rejects(coverage('canada-hrdem',[-124,49,-123,50]),/slow down/);
  assert.equal(await coverage('canada-hrdem',[-125,49,-112,53],{overview:true}),overview);
  assert.equal(calls.length,2);
});

test('HRDEM overview merges overlaps, with finer coverage taking precedence',async()=>{
  const geometry=square(-125,49,-123,50);
  const coverage=createRegionalDemCoverage({fetchImpl:async()=>Response.json({features:[
    {properties:{ftp_dtm1:'/root/1m/terrain/'},geometry},
    {properties:{ftp_dtm1:'/root/1m/terrain/'},geometry},
    {properties:{ftp_dtm1:'/root/2m/terrain/'},geometry:square(-124,49,-122,50)},
  ]})});
  const {map}=await coverage('canada-hrdem',[-130,45,-110,55],{overview:true});
  assert.equal(map.features.length,2);
  for(const f of map.features)assert.equal(f.geometry.coordinates.length,1);
  const [coarse,fine]=map.features;
  assert.equal(Math.min(...coarse.geometry.coordinates.flat(2).map(p=>p[0])),-123);
  assert.equal(Math.max(...fine.geometry.coordinates.flat(2).map(p=>p[0])),-123);
  assert.ok(map.features.every(f=>f.properties.overview));
});
