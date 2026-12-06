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
