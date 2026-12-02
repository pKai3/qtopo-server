const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const {harmonizeStateStyle,qldOverviewContext,OVERVIEW_SOURCE}=require('../lib/style-harmony');
const {qldOverviewStyle}=require('../lib/low-zoom-style');
const {combineStyles}=require('../lib/combined-style');
const {createStyleCache,seedStyles}=require('../lib/styles');
const {loadConfig}=require('../lib/config');
const {createProviders}=require('../lib/providers');
const {createProfileCatalog}=require('../lib/profile-files');
const defaults=require('../styles/readable.json');
const vic=require('../styles/vic.style.json');
const value=(v,z)=>{
  if(typeof v==='number')return v;
  for(let i=5;i<v.length;i+=2)if(z<=v[i])return v[i-1]+(v[i+1]-v[i-1])*Math.max(0,(z-v[i-2])/(v[i]-v[i-2]));
  return v.at(-1);
};
function qldRoad(style,category,z,casing=false) {
  const layer=style.layers.find(l=>l.type==='line'&&l['source-layer']===(z<13?'Roads (Medium Detail)':'Roads (High Detail)')
    &&l.id.endsWith('/casing')===casing&&l.id.includes('/'+category)&&!l.id.includes('Tunnel')&&!l.id.includes('Bridge'));
  assert.ok(layer,`${category} QLD reference at${z}`);return layer.paint;
}

test('NSW road classes match the selected QLD width curves and colours through the border zoom',()=>{
  for(const profile of [defaults,require('../styles/mobile-2x.json'),require('../styles/mobile-3x.json')]) {
    const original=structuredClone(profile.styles.nsw),qld=structuredClone(profile.styles.qld);
    const style=harmonizeStateStyle(original,'nsw',qld);
    assert.deepEqual(validateStyleMin(style),[]);
    for(const [name,reference]of [['PrimaryRoad','Highway'],['Motorway','Highway'],['ArterialRoad','Secondary'],['SubArterialRoad','Secondary'],['DistributorRoad','Connector']]) {
      const stem=style.layers.find(l=>l.id.startsWith(`RoadAgg_M/${name}_`)&&l.id.endsWith('/0')).id.slice(0,-1);
      for(const z of [7,10,12.4,13,15,18])for(const casing of [false,true]) {
        const actual=style.layers.find(l=>l.id===stem+(casing?'1':'0')).paint,expected=qldRoad(qld,reference,z,casing);
        assert.ok(Math.abs(value(actual['line-width'],z)-value(expected['line-width'],z))<1e-9,`${profile.id}/${name}/${z}/${casing}`);
        assert.equal(actual['line-color'],expected['line-color']);
      }
    }
    for(const layer of style.layers) {
      const before=original.layers.find(l=>l.id===layer.id);assert.deepEqual(layer.filter,before.filter);assert.equal(layer['source-layer'],before['source-layer']);
      assert.equal(layer.minzoom,before.minzoom);assert.equal(layer.maxzoom,before.maxzoom);
    }
    assert.deepEqual(harmonizeStateStyle(style,'nsw',qld),style);
    assert.deepEqual(original,profile.styles.nsw);assert.deepEqual(qld,profile.styles.qld);
  }
});

test('split tunnel casings remain symmetric and bridge distinctions survive resizing',()=>{
  const style=harmonizeStateStyle(defaults.styles.nsw,'nsw',defaults.styles.qld),z=12.4;
  const sides=['1','2'].map(part=>style.layers.find(l=>l.id===`RoadSegment Tunnel/PrimaryRoad_2/${part}`).paint);
  const outer=qldRoad(defaults.styles.qld,'Highway',z,true)['line-width'];
  for(const p of sides){assert.equal(p['line-opacity'],.7);assert.ok(Math.abs(Math.abs(value(p['line-offset'],z))*2+value(p['line-width'],z)-value(outer,z))<1e-9);}
  assert.equal(value(sides[0]['line-offset'],z),-value(sides[1]['line-offset'],z));
  const bridge=style.layers.filter(l=>/^RoadSegment Bridge\/PrimaryRoad\/[012]$/.test(l.id));
  assert.equal(bridge.length,3);assert.ok(value(bridge.find(l=>l.id.endsWith('/2')).paint['line-width'],17)>value(bridge.find(l=>l.id.endsWith('/1')).paint['line-width'],17));
  assert.deepEqual(style.layers.find(l=>l.id==='RoadSegment UnderConstruction'),defaults.styles.nsw.layers.find(l=>l.id==='RoadSegment UnderConstruction'));
});

test('valid live QLD width edits preserve road classes that cannot safely share numeric casing curves',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-harmony-edits-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir}),providers=createProviders(config),cache=createStyleCache(config);
  await seedStyles(config,providers);
  const widths=[{low:undefined},{low:['step',['zoom'],1,13,5]},
    {low:['interpolate',['exponential',1.2],['zoom'],7,1,18,7]},{low:0.25},
    {low:['interpolate',['linear'],['zoom'],14,5,18,7],high:['interpolate',['linear'],['zoom'],0,5,3,7]}];
  for(const [index,{low,high}] of widths.entries()) {
    const profile=structuredClone(defaults);profile.token=`custom-casing-${index}`;
    const paint=qldRoad(profile.styles.qld,'Highway',12,true);
    if(low===undefined)delete paint['line-width'];else paint['line-width']=low;
    if(high)qldRoad(profile.styles.qld,'Highway',14,true)['line-width']=high;
    assert.deepEqual(validateStyleMin(profile.styles.qld),[], 'the live QLD edit is valid');
    for(const provider of ['nsw','vic']) {
      const {style}=await cache.get(providers[provider],profile),original=provider==='nsw'?defaults.styles.nsw:vic;
      assert.deepEqual(validateStyleMin(style),[]);
      const affected=provider==='nsw'?['RoadAgg_M/PrimaryRoad_2/0','RoadSegment Tunnel/PrimaryRoad_2/1','RoadSegment Bridge/PrimaryRoad/2']
        :['Roads/TR_ROAD/Freeway_2/0','Roads/TR_ROAD/Highway_2/0'];
      for(const id of affected)assert.deepEqual(style.layers.find(layer=>layer.id===id),original.layers.find(layer=>layer.id===id),`${index}/${provider}/${id}`);
    }
  }
});

test('road colour expressions transfer only when independent of provider-specific feature fields',()=>{
  const qld=structuredClone(defaults.styles.qld),paint=qldRoad(qld,'Highway',12);
  paint['line-color']=['case',['==',['get','_symbol'],0],'#123456','#abcdef'];
  assert.deepEqual(validateStyleMin(qld),[]);
  let style=harmonizeStateStyle(defaults.styles.nsw,'nsw',qld);
  const road=id=>style.layers.find(layer=>layer.id===id);
  assert.deepEqual(road('RoadAgg_M/PrimaryRoad_2/0'),defaults.styles.nsw.layers.find(layer=>layer.id==='RoadAgg_M/PrimaryRoad_2/0'));
  paint['line-color']=['step',['zoom'],'#123456',13,'#abcdef'];
  style=harmonizeStateStyle(defaults.styles.nsw,'nsw',qld);
  assert.deepEqual(validateStyleMin(style),[]);
  assert.deepEqual(road('RoadAgg_M/PrimaryRoad_2/0').paint['line-color'],paint['line-color']);
  delete paint['line-color'];
  style=harmonizeStateStyle(defaults.styles.nsw,'nsw',qld);
  assert.equal(road('RoadAgg_M/PrimaryRoad_2/0').paint['line-color'],'#000000','an omitted colour retains the style specification default');
});

test('custom tunnel offsets remain editable and a zero offset stays centered',()=>{
  const id='RoadSegment Tunnel/PrimaryRoad_2/1';
  for(const offset of [['step',['zoom'],-1,13,-3],['case',['has','right'],1,-1],['interpolate',['linear'],['zoom'],7,-1,18,1]]) {
    const nsw=structuredClone(defaults.styles.nsw),before=nsw.layers.find(layer=>layer.id===id);before.paint['line-offset']=offset;
    assert.deepEqual(validateStyleMin(nsw),[]);
    const style=harmonizeStateStyle(nsw,'nsw',defaults.styles.qld);
    assert.deepEqual(style.layers.find(layer=>layer.id===id),before);
    assert.deepEqual(validateStyleMin(style),[]);
  }
  const nsw=structuredClone(defaults.styles.nsw);nsw.layers.find(layer=>layer.id===id).paint['line-offset']=0;
  const style=harmonizeStateStyle(nsw,'nsw',defaults.styles.qld);
  assert.equal(style.layers.find(layer=>layer.id===id).paint['line-offset'],0);
  assert.deepEqual(validateStyleMin(style),[]);
});

test('Victoria adopts QLD road hierarchy and land/water/park palette without changing source features or resource routes',()=>{
  const before=structuredClone(vic),style=harmonizeStateStyle(vic,'vic',defaults.styles.qld);
  assert.deepEqual(validateStyleMin(style),[]);
  for(const [id,category,z]of [['Roads/TR_ROAD/Freeway_2/0','Highway',12.4],['Roads/TR_ROAD/SubArterialRoad_1/0','Secondary',15],['Roads/TR_ROAD/Collector/0','Connector',17]]) {
    const p=style.layers.find(l=>l.id===id).paint,ref=qldRoad(defaults.styles.qld,category,z);
    assert.equal(p['line-color'],ref['line-color']);assert.ok(Math.abs(value(p['line-width'],z)-value(ref['line-width'],z))<1e-9);
  }
  const local=style.layers.find(l=>l.id==='Roads/Local Roads/Local Road/0/qtopo-casing');
  assert.ok(local);assert.equal(local.paint['line-color'],qldRoad(defaults.styles.qld,'Local',12,true)['line-color']);
  for(const [id,role]of [['FR_FRAMEWORK_AREA_POLYGON - Sea:1/mainland/1','mainland'],['FR_FRAMEWORK_AREA_POLYGON - Sea:1/sea/1','seas'],['Crown land/PLMGEN/NATIONAL PARKS ACT AND NATURE CONSERVATION RESERVES','national-park'],['Water/Hydro/Waterbodies','lake-small']]) {
    assert.equal(style.layers.find(l=>l.id===id).paint['fill-color'],defaults.styles.qld.layers.find(l=>l.id===role).paint['fill-color']);
  }
  for(const layer of before.layers){const actual=style.layers.find(l=>l.id===layer.id);assert.deepEqual(actual.filter,layer.filter);assert.equal(actual.minzoom,layer.minzoom);assert.equal(actual.maxzoom,layer.maxzoom);assert.equal(actual['source-layer'],layer['source-layer']);}
  assert.deepEqual(style.sources,before.sources);assert.equal(style.glyphs,before.glyphs);assert.deepEqual(style.sprite,before.sprite);
  assert.deepEqual(harmonizeStateStyle(style,'vic',defaults.styles.qld),style);assert.deepEqual(vic,before);
  assert.equal(harmonizeStateStyle(defaults.styles.qld,'qld'),defaults.styles.qld,'detailed QLD remains the unchanged reference');
});

test('QLD overview adds only clipped environment geometry above opaque land and below native linework',()=>{
  const native=qldOverviewStyle(defaults.styles.qld,defaults.styles.nsw),before=structuredClone(native),style=qldOverviewContext(native,{nswStyle:defaults.styles.nsw});
  assert.deepEqual(validateStyleMin(style),[]);
  assert.deepEqual(style.sources[OVERVIEW_SOURCE].tiles,['/vector/world/{z}/{x}/{y}.pbf?region=qld']);
  const context=style.layers.filter(l=>l.source===OVERVIEW_SOURCE);assert.ok(context.length>=5);
  assert.ok(context.every(l=>['line','fill'].includes(l.type)&&l.maxzoom<=7));
  assert.ok(context.every(l=>!/Road|Boundary|Border|City|Marine|Bathymetry/.test(l['source-layer'])));
  const ground=Math.max(...style.layers.map((l,i)=>['Mainland','Island','Seas'].includes(l['source-layer'])?i:-1));
  for(const layer of context.filter(l=>l.type==='fill'))assert.ok(style.layers.indexOf(layer)>ground,layer.id);
  const nativeLine=style.layers.findIndex(l=>l.type==='line'&&l.source!==OVERVIEW_SOURCE);
  for(const layer of context.filter(l=>l.type==='line')){assert.ok(style.layers.indexOf(layer)<nativeLine);assert.ok(layer.maxzoom<=6);}
  assert.ok(context.some(l=>l.type==='fill'&&l.minzoom===0),'overview context survives below zoom3');
  assert.deepEqual(style.layers.filter(l=>l.source!==OVERVIEW_SOURCE),native.layers);assert.deepEqual(native,before);
  assert.deepEqual(qldOverviewContext(style),style);
  const combined=combineStyles({qld:style});
  assert.equal(new URL(combined.sources[`qld:${OVERVIEW_SOURCE}`].tiles[0],'http://fixture').searchParams.get('region'),'qld');
  assert.ok(!combined.layers.some(l=>l.source===`qld:${OVERVIEW_SOURCE}`&&l.type==='symbol'));
  const water=style.layers.find(l=>l.id==='watercourses-small/qtopo-overview');
  assert.equal(water.paint['line-width'],defaults.styles.nsw.layers.find(l=>l.id==='NamedWatercourse').paint['line-width']);
  assert.deepEqual(style.layers.find(l=>l.id==='watercourses-small').paint,defaults.styles.qld.layers.find(l=>l.id==='watercourses-small').paint);
});

test('named browser and raster styles share harmony while original-colour and arbitrary profiles remain editable',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-harmony-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const config=loadConfig({DATA_DIR:dir}),providers=createProviders(config),cache=createStyleCache(config),catalog=createProfileCatalog(config);
  await seedStyles(config,providers);await catalog.refresh(true);
  for(const id of ['readable','mobile-3x'])for(const rasterLayers of [undefined,'all']) {
    const profile={...catalog.get(id),rasterLayers,noHillshade:true},reference=profile.styles.qld;
    for(const provider of ['nsw','vic']) {
      const {style}=await cache.get(providers[provider],profile);
      const road=style.layers.find(l=>l.id===(provider==='nsw'?'RoadAgg_M/PrimaryRoad_2/0':'Roads/TR_ROAD/Highway_2/0'));
      assert.equal(road.paint['line-color'],qldRoad(reference,'Highway',12.4)['line-color']);
      assert.equal(value(road.paint['line-width'],12.4),value(qldRoad(reference,'Highway',12.4)['line-width'],12.4));
    }
    assert.ok((await cache.get(providers.qld,profile)).style.sources[OVERVIEW_SOURCE]);
  }
  const custom=structuredClone(defaults.styles.nsw);custom.layers.find(l=>l.id==='RoadAgg_M/PrimaryRoad_2/0').paint['line-color']='#123456';
  assert.equal((await cache.get(providers.nsw,{id:'personal',styles:{nsw:custom}})).style.layers.find(l=>l.id==='RoadAgg_M/PrimaryRoad_2/0').paint['line-color'],'#123456');
  assert.equal((await cache.get(providers.vic,'size-2x')).style.metadata?.['qtopo:state-harmony'],undefined);
  for(const profile of ['size-2x','size-3x',{id:'personal',styles:{qld:defaults.styles.qld}}]) {
    const {style}=await cache.get(providers.qld,profile);
    assert.ok(!style.sources[OVERVIEW_SOURCE], 'original-colour and personal profiles do not receive generated context');
    assert.ok(!style.layers.some(layer=>layer.source===OVERVIEW_SOURCE));
  }
});
