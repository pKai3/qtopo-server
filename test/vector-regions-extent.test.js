const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {gzipSync,gunzipSync}=require('node:zlib');
const {createHash}=require('node:crypto');
const {createRegionClipper,clipRegionTile}=require('../lib/vector-regions');
const {message,encode}=require('../lib/vector-values');
const source=fs.readFileSync(path.join(__dirname,'fixtures/nsw-z5-30-19-large-extent.pbf'));
const tile={z:5,x:30,y:19},extent=2**26;
const lonlat=([x,y])=>[x*360-180,Math.atan(Math.sinh(Math.PI*(1-2*y)))*180/Math.PI];
const rectangle=(left,top,right,bottom)=>({type:'Polygon',coordinates:[[[left,top],[right,top],[right,bottom],[left,bottom],[left,top]].map(lonlat)]});
async function decode(bytes){const {VectorTile}=await import('@mapbox/vector-tile'),{PbfReader}=await import('pbf');return new VectorTile(new PbfReader(bytes[0]===31&&bytes[1]===139?gunzipSync(bytes):bytes));}
const box=feature=>feature.loadGeometry().flat().reduce((b,p)=>[Math.min(b[0],p.x),Math.min(b[1],p.y),Math.max(b[2],p.x),Math.max(b[3],p.y)],[Infinity,Infinity,-Infinity,-Infinity]);
function stripBox(feature,left,right) {
  const ring=feature.loadGeometry()[0],points=ring.filter(p=>p.x>=left&&p.x<=right);
  for(let i=1;i<ring.length;i++)for(const x of [left,right]) {
    const a=ring[i-1],b=ring[i];if(a.x===b.x||x<Math.min(a.x,b.x)||x>Math.max(a.x,b.x))continue;
    points.push({x,y:Math.round(a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x))});
  }
  return points.reduce((b,p)=>[Math.min(b[0],p.x),Math.min(b[1],p.y),Math.max(b[2],p.x),Math.max(b[3],p.y)],[Infinity,Infinity,-Infinity,-Infinity]);
}
const field=(key,value)=>Buffer.concat([encode(key),encode(value)]);
const feature=(type,geometry,id=1)=>message(18,Buffer.concat([field(8,id),field(24,type),message(34,Buffer.concat(geometry.map(encode)))]));
const layer=(name,extent,...features)=>message(26,Buffer.concat([message(10,Buffer.from(name)),field(120,2),field(40,extent),...features]));
const simpleTile=(extent,geometry=[9,0,0],type=1)=>layer('test',extent,feature(type,geometry));

test('official NSW water tile retains its 2^26 coordinate scale and attributes through regional clipping',async()=>{
  assert.equal(source.length,372);assert.equal(createHash('sha256').update(source).digest('hex'),'f4d8594f71be93c5a7a5d57986a9e9df925d04f679d3c85df693ae7f18042857');
  const name='FuzzyExtentWaterArea',original=(await decode(source)).layers[name];
  assert.equal(original.extent,extent);assert.equal(original.length,8);
  // A simple independent geographic strip cuts all eight real quadrilaterals.
  // Exact expected coordinates detect accidental extent clamping/rescaling.
  const n=2**tile.z,left=extent/16,right=extent/8;
  const clipper=createRegionClipper({nsw:rectangle((tile.x+1/16)/n,(tile.y-1)/n,(tile.x+1/8)/n,(tile.y+2)/n)});
  for(const bytes of [source,gzipSync(source)]) {
    const output=(await decode(clipper.clipRegionTile(bytes,'nsw',tile))).layers[name];
    assert.equal(output.extent,extent);assert.equal(output.length,8);
    for(let i=0;i<8;i++) {
      const f=output.feature(i);
      assert.deepEqual(box(f),stripBox(original.feature(i),left,right));
      assert.equal(f.type,3);assert.equal(f.properties._symbol,2);
    }
  }
  for(const region of ['nsw','qld','world'])for(const detailZoom of [5,null]) {
    const output=await decode(clipRegionTile(source,region,tile,{detailZoom}));
    if(output.layers[name])assert.equal(output.layers[name].extent,extent,'real coastline masks also accept the source extent');
  }
});

test('higher extents retain a finite upper bound and the original cumulative coordinate ceiling',()=>{
  const maximum=2**30,clipper=createRegionClipper({nsw:rectangle(.4,.4,.6,.6)}),worldTile={z:22,x:0,y:0};
  const valid=simpleTile(maximum,[9,maximum*2,0]);
  assert.strictEqual(clipper.clipRegionTile(valid,'world',worldTile),valid);
  for(const invalid of [0,maximum+1,2**32,Number.MAX_SAFE_INTEGER])assert.throws(()=>clipper.clipRegionTile(simpleTile(invalid),'world',worldTile),/Invalid MVT extent/);
  for(const geometry of [[9,(maximum+1)*2,0],[17,maximum*2,0,2,0],[17,maximum*2-1,0,1,0]])
    assert.throws(()=>clipper.clipRegionTile(simpleTile(extent,geometry),'world',worldTile),/Invalid MVT coordinate/,'large extent cannot admit unsafe absolute or accumulated coordinates');
});

test('maximum supported extent still splits tiny boundary crossings at zoom22',async()=>{
  const clipper=createRegionClipper({nsw:rectangle(.5,.25,.75,.75)}),tile={z:22,x:2**21,y:2**21};
  const bytes=simpleTile(2**30,[9,7,0,10,16,0],2); // (-4,0) -> (4,0)
  for(const [region,expected]of [['nsw',[[0,0],[4,0]]],['world',[[-4,0],[0,0]]]]) {
    const output=(await decode(clipper.clipRegionTile(bytes,region,tile))).layers.test;
    assert.equal(output.length,1);assert.equal(output.extent,2**30);
    assert.deepEqual(output.feature(0).loadGeometry()[0].map(p=>[p.x,p.y]),expected);
  }
});

test('Canada tiles retain water geometry, buffered labels and feature IDs despite the faraway origin label',async()=>{
  const tile={z:13,x:1282,y:2736}, extent=524288;
  const name='Waterbody50K/labels/(9-24)/label';
  // Exact placeholder coordinates observed in the upstream BC tile, with
  // independently authored neighbouring features to exercise pass-through.
  const remote=feature(1,[9,2950692864,1426063360],101);
  const local=feature(1,[9,8000,4000],102);
  const buffered=feature(1,[9,1999,10000],103);
  const water=layer('Waterbody50K',extent,feature(3,[9,20,20,26,80,0,0,80,79,0,15],104));
  const wanted=Buffer.concat([layer(name,extent,local,buffered),water]);
  const source=Buffer.concat([layer(name,extent,remote,local,buffered),water]);
  for(const bytes of [source,gzipSync(source)]) {
    const output=clipRegionTile(bytes,'canada',tile,{detailZoom:14});
    assert.deepEqual(output,wanted);
    const decoded=await decode(output);
    assert.deepEqual([decoded.layers[name].feature(0).id,decoded.layers[name].feature(1).id],[102,103]);
    assert.deepEqual(box(decoded.layers[name].feature(1)),[-1000,5000,-1000,5000]);
    assert.equal(decoded.layers.Waterbody50K.feature(0).id,104);
  }
  assert.deepEqual(clipRegionTile(Buffer.concat([layer(name,extent,remote),water]),'canada',tile),water);
  assert.throws(()=>clipRegionTile(layer(name,extent,feature(1,[9,2950692866,1426063360])),'canada',tile),/Invalid MVT coordinate/);
  assert.throws(()=>clipRegionTile(layer(name,extent,feature(1,[9,2950692864,1426063360,9,0,0])),'canada',tile),/Invalid MVT coordinate/);
  assert.throws(()=>clipRegionTile(layer('Waterbody50K',extent,feature(3,[9,2950692864,1426063360,18,10,10,9,0,15])),'canada',tile),/Invalid MVT coordinate/);
});
