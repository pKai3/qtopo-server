const {test}=require('node:test');
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {contourExclusion,clipContourTile,withContourExclusion}=require('../lib/vector-clip');
const lon=x=>x/100*360-180,lat=y=>Math.atan(Math.sinh(Math.PI*(1-2*y/100)))*180/Math.PI;
const bounds=[lon(40),lat(60),lon(60),lat(40)],tile={z:0,x:0,y:0};
async function fixture(){
  const {PbfWriter,PbfReader}=await import('pbf'),{VectorTile}=await import('@mapbox/vector-tile');
  const writer=new PbfWriter();
  for(const name of ['Contours','Paths'])writer.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);layer.writeVarintField(15,2);layer.writeVarintField(5,100);
    layer.writeStringField(3,'elevation');layer.writeMessage(4,(_,v)=>v.writeVarintField(4,100));
    const features=[
      {id:1,type:2,paths:[[[10,50],[90,50]]]}, // crosses the entire crop
      {id:2,type:2,paths:[[[45,45],[55,55]]]}, // entirely inside
      {id:3,type:2,paths:[[[10,10],[90,10]]]}, // outside
      {id:4,type:2,paths:[[[10,45],[50,45],[50,55],[90,55]],[[10,70],[90,70]]]},
      {id:5,type:1,paths:[[[50,50]]]},
      {id:6,type:1,paths:[[[20,20]]]},
    ];
    for(const f of features)layer.writeMessage(2,(_,feature)=>{
      feature.writeVarintField(1,f.id);feature.writePackedVarint(2,[0,0]);feature.writeVarintField(3,f.type);
      let x=0,y=0;const geometry=[];
      const point=p=>{for(const d of [p[0]-x,p[1]-y])geometry.push(d<0?-2*d-1:2*d);[x,y]=p;};
      for(const path of f.paths){geometry.push(9);point(path[0]);if(path.length>1){geometry.push((path.length-1)*8+2);for(const p of path.slice(1))point(p);}}
      feature.writePackedVarint(4,geometry);
    });
  });
  return {bytes:Buffer.from(writer.finish()),decode:b=>new VectorTile(new PbfReader(b))};
}
test('clipping keeps contour portions on both sides of the study while other map geometry remains byte-for-byte intact',async()=>{
  const {bytes,decode}=await fixture(),raw=decode(bytes),result=decode(clipContourTile(bytes,bounds,tile));
  const c=result.layers.Contours,paths=f=>f.loadGeometry().map(line=>line.map(p=>[p.x,p.y]));
  assert.equal(c.length,4);assert.deepEqual(Array.from({length:c.length},(_,i)=>c.feature(i).id),[1,3,4,6]);
  assert.deepEqual(paths(c.feature(0)),[[[10,50],[40,50]],[[60,50],[90,50]]]);
  assert.deepEqual(paths(c.feature(1)),[[[10,10],[90,10]]]);
  assert.deepEqual(paths(c.feature(2)),[[[10,45],[40,45]],[[60,55],[90,55]],[[10,70],[90,70]]]);
  assert.equal(c.feature(0).properties.elevation,100);assert.equal(c.extent,100);
  for(let i=0;i<raw.layers.Paths.length;i++)assert.deepEqual(paths(result.layers.Paths.feature(i)),paths(raw.layers.Paths.feature(i)));
  assert.deepEqual(clipContourTile(gzipSync(bytes),bounds,tile),clipContourTile(bytes,bounds,tile));
  assert.strictEqual(clipContourTile(bytes,null,tile),bytes);
  assert.deepEqual(clipContourTile(bytes,[160,-10,170,10],tile),bytes,'non-intersecting terrain does not alter the tile');
});
test('contour crop validation rejects malformed or unbounded requests',()=>{
  assert.equal(contourExclusion(undefined),null);assert.deepEqual(contourExclusion('152,-28.1,152.1,-28'),[152,-28.1,152.1,-28]);
  for(const value of ['',[],{},'NaN,0,1,1',',0,1,1','0,1,0,2','-181,0,0,1','0,-90,1,1','0,0,1,90'])assert.throws(()=>contourExclusion(value),e=>e.status===400);
  const a='152,-28.1,152.1,-28',b='152.05,-28.05,152.2,-27.9';
  assert.deepEqual(contourExclusion([a,b]),[a.split(',').map(Number),b.split(',').map(Number)]);
  assert.deepEqual(contourExclusion([a,a]),a.split(',').map(Number),'identical repeated boxes are deduplicated');
  for(const value of [[a,'bad'],[[1,2,3,4]],Array(9).fill(a)])assert.throws(()=>contourExclusion(value),e=>e.status===400);
});

test('prepared and study exclusions subtract their geometric union while retaining lines between disjoint crops',async()=>{
  const {bytes,decode}=await fixture(),second=[lon(70),lat(60),lon(80),lat(40)];
  const paths=b=>{const layer=decode(b).layers.Contours;return layer.feature(0).loadGeometry().map(line=>line.map(p=>[p.x,p.y]));};
  assert.deepEqual(paths(clipContourTile(bytes,[bounds,second],tile)),[[[10,50],[40,50]],[[60,50],[70,50]],[[80,50],[90,50]]]);
  const overlapping=[lon(50),lat(60),lon(80),lat(40)];
  assert.deepEqual(paths(clipContourTile(bytes,[bounds,overlapping],tile)),[[[10,50],[40,50]],[[80,50],[90,50]]]);
  assert.deepEqual(clipContourTile(gzipSync(bytes),[bounds,second],tile),clipContourTile(bytes,[bounds,second],tile));
  const labels=decode(clipContourTile(bytes,[bounds,[lon(10),lat(30),lon(30),lat(10)]],tile)).layers.Contours;
  assert.equal(Array.from({length:labels.length},(_,i)=>labels.feature(i).id).includes(6),false,'label anchors are excluded by either crop');
});

test('NSW contours immediately east of the prepared 153° boundary survive at the reported z14 location',async()=>{
  const {bytes,decode}=await fixture(),prepared=[152.5,-28.4999,153,-27.9999],locationTile={z:14,x:15155,y:9537};
  const layer=decode(clipContourTile(bytes,prepared,locationTile)).layers.Contours;
  const line=Array.from({length:layer.length},(_,i)=>layer.feature(i)).find(feature=>feature.id===1);
  assert.deepEqual(line.loadGeometry().map(path=>path.map(p=>[p.x,p.y])),[[[20,50],[90,50]]],'crossing line is clipped at 153°, not dropped or left doubled');
  assert.ok(Array.from({length:layer.length},(_,i)=>layer.feature(i)).some(feature=>feature.id===5),'outside label remains east of the boundary');
});

test('appending exclusions retains source options and does not duplicate an identical rectangle',()=>{
  const first=[152.5,-28.4999,153,-27.9999],second=[152.9,-28.4,153.1,-28.2];
  const original='/vector/nsw/{z}/{x}/{y}.pbf?sparse=1&region=nsw&values=2';
  const once=withContourExclusion(original,first),twice=withContourExclusion(once,second),url=new URL(twice,'http://localhost');
  assert.equal(withContourExclusion(twice,first),twice);
  assert.deepEqual(url.searchParams.getAll('excludeContours'),[first.join(','),second.join(',')]);
  for(const [key,value]of [['sparse','1'],['region','nsw'],['values','2']])assert.equal(url.searchParams.get(key),value);
});
