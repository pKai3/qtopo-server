const {test}=require('node:test');
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {contourExclusion,clipContourTile}=require('../lib/vector-clip');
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
});
