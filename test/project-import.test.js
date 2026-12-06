'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const moduleReady=import('../public/project-import.mjs');

test('project CSV supports quoted labels, common coordinate headings and row errors',async()=>{
  const {parseProjectImport}=await moduleReady;
  const items=parseProjectImport('\ufeffTitle,latitude,lng,notes\r\n"Camp, north",-28,152.5,"By the \"\"old\"\" tree"\r\n,-29,151,\r\n','places.csv');
  assert.deepEqual(items,[
    {kind:'waypoint',name:'Camp, north',notes:'By the "old" tree',point:[152.5,-28]},
    {kind:'waypoint',name:'Waypoint 2',notes:'',point:[151,-29]},
  ]);
  assert.throws(()=>parseProjectImport('name,latitude,longitude\nEmpty,,-150','bad.csv'),/CSV row 2/);
  assert.throws(()=>parseProjectImport('name,x,y\nPoint,2,1','no-headers.csv'),/needs latitude and longitude/);
  assert.throws(()=>parseProjectImport('lat,lon\n'+Array(251).fill('0,0').join('\n'),'many.csv'),/up to 250/);
  assert.throws(()=>parseProjectImport('lat,lon\n"1,3','broken.csv'),/not closed/);
});

test('project GeoJSON imports point features, ignores lines and rejects invalid coordinates',async()=>{
  const {parseProjectImport}=await moduleReady;
  const json={type:'FeatureCollection',features:[
    {type:'Feature',properties:{name:'Camp',description:'Sheltered'},geometry:{type:'Point',coordinates:[152,-28,330]}},
    {type:'Feature',properties:{name:'Rapids'},geometry:{type:'MultiPoint',coordinates:[[152,-27],[153,-28]]}},
    {type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[[152,-28],[153,-29]]}},
  ]};
  assert.deepEqual(parseProjectImport(JSON.stringify(json),'features.geojson').map(x=>[x.name,x.point]),[
    ['Camp',[152,-28]],['Rapids 1',[152,-27]],['Rapids 2',[153,-28]],
  ]);
  assert.throws(()=>parseProjectImport('{"type":"Point","coordinates":[160,121]}','bad.geojson'),/invalid WGS84/);
  assert.throws(()=>parseProjectImport('{"type":"Point","coordinates":["160",20]}','bad.geojson'),/expected numeric/);
  assert.throws(()=>parseProjectImport('{"type":"LineString","coordinates":[]}','line.geojson'),/No waypoints/);
});

test('project GPX imports both waypoint and route geometry, preserving track breaks',async()=>{
  const {parseProjectImport}=await moduleReady;
  const element=(localName,children=[],attributes={},textContent='')=>({localName,children,textContent,getAttribute:k=>attributes[k]??null});
  const gps=(kind,lon,lat,ele)=>element(kind,ele?[element('ele',[],{},ele)]:[],{lat,lon});
  const route=element('trk',[
    element('name',[],{},'High <&> Test'),
    element('trkseg',[gps('trkpt','152','-28','100'),gps('trkpt','153','-29')]),
    element('trkseg',[gps('trkpt','154','-30'),gps('trkpt','155','-31')]),
  ]);
  const wpt=element('wpt',[element('name',[],{},'Water stop')],{lat:'-28',lon:'152'});
  const parseXml=()=>({documentElement:element('gpx',[route,wpt]),querySelector:()=>null});
  const [track,point]=parseProjectImport('<gpx></gpx>','mixed.gpx',parseXml);
  assert.equal(track.kind,'route');assert.equal(track.name,'High <&> Test');
  assert.match(track.gpx,/<name>High &lt;&amp;&gt; Test<\/name>/);
  assert.match(track.gpx,/<ele>100<\/ele>/);
  assert.equal((track.gpx.match(/<trkseg>/g)||[]).length,2);
  assert.deepEqual(point,{kind:'waypoint',name:'Water stop',notes:'',point:[152,-28]});
  assert.throws(()=>parseProjectImport('<!DOCTYPE gpx><gpx/>','bad.gpx',()=>{throw Error('should not parse');}),/document type/);
  assert.deepEqual(parseProjectImport('<gpx/>','points.gpx',()=>({documentElement:element('gpx',[wpt]),querySelector:()=>null})),[point]);
});

test('batch project import only moves confirmed items, stops early and reports partial saves',async()=>{
  const {saveProjectImport}=await moduleReady;
  const inputs=[{kind:'route'},{kind:'waypoint'},{kind:'waypoint'}],seen=[];
  const result=await saveProjectImport(inputs,{
    async save(entry){seen.push('save '+entry.kind);return {item:{id:String(seen.length)}};},
    async assign(item,kind){seen.push('move '+kind+' '+item.id);if(kind==='waypoint')throw new Error('Folder removed.');},
  });
  assert.deepEqual(seen,['save route','move route 1','save waypoint','move waypoint 3']);
  assert.equal(result.saved,2);assert.equal(result.routes,1);assert.equal(result.waypoints,1);
  assert.equal(result.assignmentFailed,true);assert.match(result.error.message,/Folder removed/);
});
