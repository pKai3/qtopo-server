const {test} = require('node:test');
const assert = require('node:assert/strict');
const profiles = import('../tools/route-review/routing-profiles.mjs');
const config = import('../tools/route-review/routing-config.mjs');
const core = import('../tools/route-review/core.mjs');

test('strength trials survive profile and review backups with safe legacy defaults',async()=>{
  const {routingSettings}=await config,{routingProfileExport,readRoutingProfileExport}=await profiles;
  const {emptyReview,validateReview}=await core,manifest={datasetId:'strength-trials',cases:[]};
  for(const curve of ['linear','sqrt','fourth-root'])for(const enabled of [false,true]){
    const settings=routingSettings({...routingSettings(),useHeatmap:true,heatmapStrengthCurve:curve,heatmapStrengthDrop:enabled,heatmapExcludeRoads:enabled,heatmapRoadBufferMetres:45,weights:{...routingSettings().weights,heatmapDrop:375}});
    const profile={id:'trial',name:'Strava trial',settings};
    assert.deepEqual(readRoutingProfileExport(JSON.parse(JSON.stringify(routingProfileExport([profile])))),[profile]);
    const review=emptyReview(manifest);review.routing=settings;
    assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),manifest).routing,settings);
    assert.equal(settings.heatmapStrengthCurve,curve);assert.equal(settings.heatmapStrengthDrop,enabled);
  }
  const legacy=routingSettings();delete legacy.heatmapStrengthCurve;delete legacy.heatmapStrengthDrop;delete legacy.weights.heatmapDrop;
  const migrated=routingSettings(legacy);
  assert.equal(migrated.heatmapStrengthCurve,'linear');assert.equal(migrated.heatmapStrengthDrop,false);assert.equal(migrated.weights.heatmapDrop,200);
  for(const value of [null,'cube',0,{}])assert.throws(()=>routingSettings({...legacy,heatmapStrengthCurve:value}));
  for(const value of [null,1,'true',{}])assert.throws(()=>routingSettings({...legacy,heatmapStrengthDrop:value}));
});

test('named routing profiles snapshot all preferences and can be updated without mutating the source', async () => {
  const {saveRoutingProfile} = await profiles, {routingSettings} = await config;
  const settings = routingSettings();
  Object.assign(settings, {useTrails:false, useHeatmap:true, latticeSpacingMetres:8,heatmapActivity:'run',heatmapSource:'my-hikes',heatmapRevision:'a'.repeat(24),heatmapProcessing:'original', maxRouteSlopeDegrees:22, maxSlopeDegrees:35, smoothing:false});
  settings.weights.leaveTrail = 175;settings.weights.spur = 21;
  const saved = saveRoutingProfile([], {id:'qld', name:' QLD rainforest ', settings});
  assert.equal(saved[0].name, 'QLD rainforest');
  assert.deepEqual(saved[0].settings, settings);
  settings.weights.spur = 6;
  assert.equal(saved[0].settings.weights.spur, 21, 'slider edits must not mutate saved profiles');
  const updated = saveRoutingProfile(saved, {id:'qld', name:'Brogan · QLD', settings});
  assert.equal(updated.length, 1);assert.equal(updated[0].settings.weights.spur, 6);
  assert.equal(saved[0].name, 'QLD rainforest');assert.equal(saved[0].settings.weights.spur, 21);
  assert.throws(() => saveRoutingProfile(updated, {id:'other', name:'brogan · qld', settings}), /already saved/);
});

test('profile import retains conflicting preferences and is idempotent, including long names', async () => {
  const {mergeRoutingProfiles} = await profiles, {routingSettings} = await config;
  const name = 'Rainforest '.repeat(7).trim(), original = {id:'region', name, settings:routingSettings()};
  const incoming = structuredClone(original);incoming.settings.weights.gully = 0;
  const merged = mergeRoutingProfiles([original], [incoming], () => 'imported');
  assert.equal(merged.length, 2);assert.equal(merged[0].settings.weights.gully, 8);assert.equal(merged[1].settings.weights.gully, 0);
  assert.notEqual(merged[0].id, merged[1].id);assert.notEqual(merged[0].name, merged[1].name);
  assert.deepEqual(mergeRoutingProfiles(merged, [incoming], () => assert.fail('Repeated import')), merged);
  const changed = structuredClone(incoming);changed.settings.weights.gully = 2;
  const again = mergeRoutingProfiles(merged, [changed], () => 'imported-2');
  assert.equal(again.length, 3);assert.ok(again.every(p => p.name.length <= 80));
  assert.deepEqual(mergeRoutingProfiles(again, [changed], () => assert.fail('Repeated import')), again);
});

test('profiles export independently of terrain and survive review exports, imports and legacy migration', async () => {
  const {routingProfileExport,readRoutingProfileExport} = await profiles, {routingSettings} = await config;
  const {emptyReview, validateReview, mergeReviews} = await core;
  const manifest = {datasetId:'pack', cases:[]}, review = emptyReview(manifest);
  review.routingProfiles = [{id:'canada', name:'Canada · ridges', settings:routingSettings()}];
  review.routingProfiles[0].settings.weights.ascent = 28;
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),manifest), review);
  const old = structuredClone(review);delete old.routingProfiles;
  assert.deepEqual(validateReview(old,manifest).routingProfiles, []);
  const merged = mergeReviews(old,review,manifest,()=>assert.fail());
  assert.deepEqual(merged.routingProfiles, review.routingProfiles);
  const exported = routingProfileExport(review.routingProfiles);
  assert.equal(exported.datasetId, undefined, 'profiles can be shared across independent terrain libraries');
  assert.deepEqual(readRoutingProfileExport(JSON.parse(JSON.stringify(exported))),review.routingProfiles);
  assert.throws(()=>readRoutingProfileExport({...exported,version:99}),/Unsupported/);
  assert.throws(()=>readRoutingProfileExport({type:exported.type,version:1}),/Unsupported/);
});

test('invalid profiles cannot import impossible weights or slope limits and old profiles gain new defaults', async () => {
  const {validateRoutingProfiles,MAX_PROFILES} = await profiles, {routingSettings} = await config;
  const profile = {id:'one', name:'Test', settings:routingSettings()};
  delete profile.settings.weights.leaveTrail;
  delete profile.settings.weights.leaveHeatmap;delete profile.settings.weights.heatmapCenter;
  delete profile.settings.heatmapSource;delete profile.settings.heatmapRevision;
  assert.equal(validateRoutingProfiles([profile])[0].settings.weights.leaveTrail,100);
  assert.equal(validateRoutingProfiles([profile])[0].settings.weights.leaveHeatmap,100);
  assert.equal(validateRoutingProfiles([profile])[0].settings.weights.heatmapCenter,6);
  assert.equal(validateRoutingProfiles([profile])[0].settings.heatmapSource,'global');
  assert.equal(validateRoutingProfiles([profile])[0].settings.heatmapRevision,'');
  assert.throws(()=>validateRoutingProfiles([profile,profile]),/Invalid saved/);
  assert.throws(()=>validateRoutingProfiles([{...profile,name:' '}]),/Invalid saved/);
  assert.throws(()=>validateRoutingProfiles(Array.from({length:MAX_PROFILES+1},(_,i)=>({...profile,id:String(i)}))),/at most/);
  profile.settings.maxSlopeDegrees=90;
  assert.throws(()=>validateRoutingProfiles([profile]),/Maximum ground slope/);
  profile.settings.maxSlopeDegrees=45;profile.settings.weights.trailCost=-1;
  assert.throws(()=>validateRoutingProfiles([profile]),/Trail cost multiplier/);
});

test('personal routing source identity survives review/profile export and rejects unsafe identifiers',async()=>{
  const {routingProfileExport,readRoutingProfileExport}=await profiles,{routingSettings}=await config;
  const settings=routingSettings({...routingSettings(),useHeatmap:true,heatmapSource:'personal-hikes',heatmapRevision:'c'.repeat(24)});
  const saved={id:'personal',name:'Personal hikes',settings};
  assert.deepEqual(readRoutingProfileExport(routingProfileExport([saved])),[saved]);
  const {emptyReview,validateReview}=await core,manifest={datasetId:'personal-pack',cases:[]},review=emptyReview(manifest);review.routing=settings;
  assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),manifest).routing,settings);
  assert.throws(()=>routingSettings({...settings,heatmapSource:'../personal'}),/source or revision/);
  assert.throws(()=>routingSettings({...settings,heatmapRevision:'old'}),/source or revision/);
  const combined={id:'combined-route',name:'Global and personal',settings:routingSettings({...settings,heatmapSource:'combined',heatmapRevision:'d'.repeat(24)})};
  assert.deepEqual(readRoutingProfileExport(routingProfileExport([combined])),[combined]);
  review.routing=combined.settings;assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),manifest).routing,combined.settings);
});

test('smoothing strength survives settings serialization and defaults to the previous full effect',async()=>{
  const {routingSettings}=await import('../tools/route-review/routing-config.mjs');
  const settings=routingSettings();assert.equal(settings.smoothingStrength,100);
  for(const value of [0,35,100])assert.equal(routingSettings(JSON.parse(JSON.stringify({...settings,smoothingStrength:value}))).smoothingStrength,value);
  for(const value of [-1,101,NaN,'35'])assert.throws(()=>routingSettings({...settings,smoothingStrength:value}),/Smoothing strength/);
});

test('routing heat processing survives review and profile backups while legacy settings remain processed',async()=>{
  const {routingSettings}=await config,{routingProfileExport,readRoutingProfileExport,validateRoutingProfiles}=await profiles;
  const {emptyReview,validateReview}=await core,manifest={datasetId:'heat-inputs',cases:[]};
  assert.equal(routingSettings().heatmapProcessing,'processed');
  for(const mode of ['original','processed']) {
    const settings=routingSettings({...routingSettings(),useHeatmap:true,heatmapSource:'global',heatmapProcessing:mode});
    const saved={id:mode,name:mode,settings};
    assert.deepEqual(readRoutingProfileExport(JSON.parse(JSON.stringify(routingProfileExport([saved])))),[saved]);
    const review=emptyReview(manifest);review.routing=settings;review.routingProfiles=[saved];
    const restored=validateReview(JSON.parse(JSON.stringify(review)),manifest);
    assert.equal(restored.routing.heatmapProcessing,mode);assert.equal(restored.routingProfiles[0].settings.heatmapProcessing,mode);
  }
  const legacy=routingSettings();delete legacy.heatmapProcessing;
  assert.equal(routingSettings(legacy).heatmapProcessing,'processed');
  assert.equal(validateRoutingProfiles([{id:'old',name:'Old',settings:legacy}])[0].settings.heatmapProcessing,'processed');
  for(const value of ['raw','unknown',null,false,1,{}])assert.throws(()=>routingSettings({...legacy,heatmapProcessing:value}),/Original or Processed/);
});

test('v20 saved settings and profiles always restore Original while v19 retains the selected input',async()=>{
  const {routingSettings}=await config,{validateRoutingProfiles}=await profiles;
  const {emptyReview,validateReview}=await core,manifest={datasetId:'v20-original',cases:[]};
  for(const mode of [undefined,'original','processed']) {
    const legacy={...routingSettings(),heatmapSource:'global-v20',heatmapProcessing:mode,heatmapAreaIntegration:true,heatmapIntegrationWidthMetres:15};
    const review=emptyReview(manifest);review.routing=legacy;review.routingProfiles=[{id:'v20',name:'v20',settings:legacy}];
    const restored=validateReview(JSON.parse(JSON.stringify(review)),manifest);
    assert.equal(restored.routing.heatmapProcessing,'original');assert.equal(restored.routingProfiles[0].settings.heatmapProcessing,'original');
    assert.equal(restored.routing.heatmapAreaIntegration,true);assert.equal(restored.routing.heatmapIntegrationWidthMetres,15);
    assert.equal(validateRoutingProfiles(review.routingProfiles)[0].settings.heatmapProcessing,'original');
  }
  for(const mode of ['original','processed'])assert.equal(routingSettings({...routingSettings(),heatmapSource:'global',heatmapProcessing:mode}).heatmapProcessing,mode);
});

test('heat averaging is opt-in and preserves its width through review and profile backups',async()=>{
  const {routingSettings}=await config,{routingProfileExport,readRoutingProfileExport,validateRoutingProfiles}=await profiles;
  const {emptyReview,validateReview}=await core,manifest={datasetId:'heat-band',cases:[]};
  assert.equal(routingSettings().heatmapAreaIntegration,false);assert.equal(routingSettings().heatmapIntegrationWidthMetres,10);
  for(const width of [1,10,30]) {
    const settings=routingSettings({...routingSettings(),useHeatmap:true,heatmapProcessing:'original',heatmapAreaIntegration:true,heatmapIntegrationWidthMetres:width});
    const saved={id:'band',name:'Average heat',settings};
    assert.deepEqual(readRoutingProfileExport(JSON.parse(JSON.stringify(routingProfileExport([saved])))),[saved]);
    const review=emptyReview(manifest);review.routing=settings;review.routingProfiles=[saved];
    assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),manifest),review);
    assert.equal(routingSettings({...settings,heatmapAreaIntegration:false}).heatmapIntegrationWidthMetres,width,'disabling retains the chosen width');
  }
  const legacy=routingSettings();delete legacy.heatmapAreaIntegration;delete legacy.heatmapIntegrationWidthMetres;
  const migrated=validateRoutingProfiles([{id:'old',name:'Old',settings:legacy}])[0].settings;
  assert.equal(migrated.heatmapAreaIntegration,false);assert.equal(migrated.heatmapIntegrationWidthMetres,10);
  for(const value of [0,31,-1,NaN,Infinity,null,'10',false])assert.throws(()=>routingSettings({...legacy,heatmapIntegrationWidthMetres:value}),/integration width/);
  for(const value of [null,0,1,'true',{}])assert.throws(()=>routingSettings({...legacy,heatmapAreaIntegration:value}),/consideration setting/);
});

test('gradual trace departures and partial-fee refunds are opt-in and round-trip in reviews and profiles',async()=>{
  const {routingSettings}=await config,{routingProfileExport,readRoutingProfileExport,validateRoutingProfiles}=await profiles;
  const {emptyReview,validateReview}=await core,manifest={datasetId:'exit-modes',cases:[]};
  for(const key of ['heatmapGradualExit','heatmapExitRefund'])assert.equal(routingSettings()[key],false);
  for(const heatmapGradualExit of [false,true])for(const heatmapExitRefund of [false,true]) {
    const settings=routingSettings({...routingSettings(),useHeatmap:true,heatmapGradualExit,heatmapExitRefund});
    const saved={id:'exit',name:'Exit settings',settings};
    assert.deepEqual(readRoutingProfileExport(JSON.parse(JSON.stringify(routingProfileExport([saved])))),[saved]);
    const review=emptyReview(manifest);review.routing=settings;review.routingProfiles=[saved];
    assert.deepEqual(validateReview(JSON.parse(JSON.stringify(review)),manifest),review);
  }
  const legacy=routingSettings();delete legacy.heatmapGradualExit;delete legacy.heatmapExitRefund;
  const migrated=validateRoutingProfiles([{id:'old',name:'Old',settings:legacy}])[0].settings;
  for(const key of ['heatmapGradualExit','heatmapExitRefund']) {
    assert.equal(migrated[key],false);
    for(const value of [null,0,1,'true',{}])assert.throws(()=>routingSettings({...legacy,[key]:value}),/consideration setting/);
  }
});
