const {test} = require('node:test');
const assert = require('node:assert/strict');
const helpers = import('../tools/route-review/comparison-gpx.mjs');

const bounds = [152,-29,153,-28];
const ns = 'http://www.topografix.com/GPX/1/1';
const element = (localName,{children=[],attrs={},textContent='',namespaceURI=ns}={}) =>
  ({localName,namespaceURI,children,textContent,getAttribute:key=>attrs[key]??null});
const pt = (localName,lon,lat) => element(localName,{attrs:{lon,lat}});
const doc = root => ({documentElement:root,querySelector:()=>null,doctype:null});

test('parses distinct track segments without creating a connector, ignores routes when track exists',async()=>{
  const {parseComparisonGpx} = await helpers;
  const root = element('gpx',{children:[
    element('metadata',{children:[element('name',{textContent:'Recording title'})]}),
    element('trk',{children:[
      element('trkseg',{children:[pt('trkpt','151','-28.5'),pt('trkpt','151.5','-28.5')]}),
      element('trkseg',{children:[pt('trkpt','153.5','-28.5'),pt('trkpt','154','-28.5')]}),
    ]}),
    element('rte',{children:[pt('rtept','151','-28.5'),pt('rtept','154','-28.5')]}),
  ]});
  assert.deepEqual(parseComparisonGpx('<gpx/>',{parseXml:()=>doc(root)}),{
    name:'Recording title',
    segments:[[[151,-28.5],[151.5,-28.5]],[[153.5,-28.5],[154,-28.5]]],
  });
});

test('route-only GPX falls back to route points, with isolated segments kept separate',async()=>{
  const {parseComparisonGpx} = await helpers;
  const root = element('gpx',{children:[
    element('trk',{children:[element('trkseg')]}),
    element('rte',{children:[element('name',{textContent:' Route name '}),pt('rtept','152','-28.4'),pt('rtept','152.1','-28.5')]}),
    element('rte',{children:[pt('rtept','152.2','-28.6')]}),
  ]});
  const result = parseComparisonGpx('<gpx/>',{parseXml:()=>doc(root)});
  assert.deepEqual(result,{name:'Route name',segments:[[[152,-28.4],[152.1,-28.5]],[[152.2,-28.6]]]});
});

test('rejects malformed XML, external-entity declarations, invalid coordinates and non-route data',async()=>{
  const {parseComparisonGpx,planComparisonImport} = await helpers;
  const unexpected = ()=>{throw new Error('Should not invoke XML parser');};
  assert.throws(()=>parseComparisonGpx('<!DOCTYPE gpx [<!ENTITY x SYSTEM "file:///tmp/example">]><gpx/>',{parseXml:unexpected}),/external entities/);
  assert.throws(()=>parseComparisonGpx('<gpx',{parseXml:()=>({documentElement:element('gpx'),querySelector:()=>({})})}),/Invalid GPX/);
  assert.throws(()=>parseComparisonGpx('<gpx/>',{parseXml:()=>doc(element('gpx',{children:[
    element('rte',{children:[pt('rtept','','-28.4'),pt('rtept','152.1','-28.5')]}),
  ]}))}),/invalid coordinate/);
  assert.throws(()=>planComparisonImport([[[152.1,-28.5]],[[152.2,-28.6]]],bounds),/two points/);
  assert.throws(()=>planComparisonImport([[[179,-28.5],[-179,-28.6]]],bounds),/antimeridian/);
  assert.throws(()=>planComparisonImport([[[152.1,-28.5],[152.2,-28.6]]],[153,-29,152,-28]),/valid current study area/);
});

test('inside includes the boundary; partial includes crossing lines with both vertices outside',async()=>{
  const {planComparisonImport,segmentIntersectsBounds} = await helpers;
  assert.deepEqual(planComparisonImport([[[152,-29],[153,-28]]],bounds),
    {status:'inside',bounds:[...bounds],proposedBounds:[...bounds],routeBounds:[...bounds],intersects:true});
  const crossing = [[151,-28.5],[154,-28.5]];
  assert.equal(segmentIntersectsBounds(...crossing,bounds),true);
  assert.deepEqual(planComparisonImport([crossing],bounds),
    {status:'partial',bounds:[...bounds],proposedBounds:[151,-29,154,-28],routeBounds:[151,-28.5,154,-28.5],intersects:true});
});

test('corner touching, vertical crossing, collinear boundary, and diagonal near miss use segment clipping',async()=>{
  const {segmentIntersectsBounds} = await helpers;
  assert.equal(segmentIntersectsBounds([151,-30],[153,-28],bounds),true);
  assert.equal(segmentIntersectsBounds([151,-29],[153,-27],bounds),true);
  assert.equal(segmentIntersectsBounds([152.5,-30],[152.5,-27],bounds),true);
  assert.equal(segmentIntersectsBounds([151,-29],[154,-29],bounds),true);
  assert.equal(segmentIntersectsBounds([151,-28.9],[152.1,-27.5],bounds),false);
});

test('disjoint segments are outside despite a crossing aggregate envelope; partial preview preserves separate lines',async()=>{
  const {planComparisonImport,comparisonImportFeatures} = await helpers;
  const disconnected = [[[151,-28.5],[151.5,-28.5]],[[153.5,-28.5],[154,-28.5]]];
  const outside = planComparisonImport(disconnected,bounds);
  assert.equal(outside.status,'outside');
  assert.equal(outside.proposedBounds,null);
  const partial = [[[152.3,-28.6],[153.6,-28.6]],disconnected[0]];
  const plan = planComparisonImport(partial,bounds,{marginMetres:10});
  assert.equal(plan.status,'partial');
  assert.ok(plan.proposedBounds[0]<151 && plan.proposedBounds[2]>153.6);
  assert.equal(plan.proposedBounds[1],bounds[1]);
  assert.equal(plan.proposedBounds[3],bounds[3]);
  const features = comparisonImportFeatures(partial,plan);
  assert.deepEqual(features.features.map(x=>x.properties.kind),['current','proposed','route','route']);
  assert.deepEqual(features.features.filter(x=>x.properties.kind==='route').map(x=>x.geometry.coordinates),partial);
  assert.deepEqual(bounds,[152,-29,153,-28]);
});
