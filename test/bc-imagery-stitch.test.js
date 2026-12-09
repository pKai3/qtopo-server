const {test}=require('node:test');
const assert=require('node:assert/strict');
const {repairBcMetatile,createBcMatteProcessor}=require('../lib/bc-imagery-matte');
const {simplifyBcCoverage}=require('../public/bc-imagery-stitch.mjs');
const edge=256;
function inputs(centerX=0,cut=99){
  return Array.from({length:9},(_,tile)=>{
    const p=new Uint8ClampedArray(edge*edge*4);
    for(let y=0;y<edge;y++)for(let x=0;x<edge;x++){
      const gx=(centerX+tile%3-1)*edge+x,gy=(Math.floor(tile/3)-1)*edge+y;
      const limit=gx<335?cut:90;
      const rgb=gy<limit?[65+((gx*3+gy*7)&63),85+((gx+gy)&31),62]:gy<145?[3,3,3]:[253,253,253];
      p.set([...rgb,255],(y*edge+x)*4);
    }
    return p;
  });
}
const alpha=(r,x,y)=>r.pixels[(y*edge+x)*4+3];
test('one metatile stitch retains a source step rather than moving it onto the tile grid',()=>{
  const left=repairBcMetatile(inputs(0)),right=repairBcMetatile(inputs(1));
  for(const [r,x]of [[left,255],[right,0],[right,30]]){
    assert.equal(alpha(r,x,96),255,'real photo beside the join remains');
    assert.equal(alpha(r,x,101),0,'black padding is the same gap');
    assert.equal(alpha(r,x,160),0,'white padding cannot create a second line');
  }
  assert.equal(alpha(right,70,95),255,'the short horizontal leg remains');
  assert.equal(alpha(right,85,95),0,'the turn stays at the source step');
  assert.equal(alpha(right,85,85),255);
});
test('simplification retains a large gap corner and an information island without joining disjoint gaps',()=>{
  const a=new Uint8Array(edge*edge).fill(255);
  for(let y=0;y<edge;y++)for(let x=0;x<edge;x++)if((x<90&&y>130)||(x>180&&y<60))a[y*edge+x]=0;
  const r=simplifyBcCoverage(a,edge);
  for(const [x,y,v]of [[30,180,0],[85,135,0],[95,135,255],[85,125,255],[210,30,0],[128,128,255]])assert.equal(r[y*edge+x],v);
  const donut=new Uint8Array(edge*edge);for(let y=70;y<185;y++)donut.fill(255,y*edge+70,y*edge+185);
  const island=simplifyBcCoverage(donut,edge);assert.equal(island[128*edge+128],255);assert.equal(island[40*edge+40],0);
});
test('the finalized cut and gold stroke share coverage and never fill provider NoData',()=>{
  const p=inputs();p[4][(20*edge+20)*4+3]=0;
  const r=repairBcMetatile(p);assert.equal(alpha(r,20,20),0);
  let strokes=0;for(let i=0;i<edge*edge;i++)if(r.stroke?.[4*i+3]){strokes++;assert.equal(r.pixels[4*i+3],255);}
  assert.ok(strokes>0);
});
test('native classification reuse is immutable, expires, and is bounded',()=>{
  let now=0;const cache=createBcMatteProcessor({now:()=>now,ttlMs:1000}),keys=Array.from({length:9},(_,i)=>'v1/'+i);
  const first=cache.process(inputs(),edge,keys),expected=first.pixels.slice();first.pixels.fill(0);
  now=500;const second=cache.process(inputs(),edge,keys);assert.deepEqual(second.pixels,expected);assert.equal(cache.stats.hits,9);assert.equal(cache.stats.misses,9);
  now=1001;cache.process(inputs(),edge,keys);assert.equal(cache.stats.misses,18,'a cache read does not extend source lifetime');
  const changed=cache.process(inputs(0,110),edge,keys.map(k=>'v2/'+k));assert.equal(alpha(changed,128,105),255,'a new source identity is reclassified');
  const small=createBcMatteProcessor({maxEntries:2});small.process(inputs(),edge,keys);assert.equal(small.stats.entries,2);assert.equal(small.stats.bytes,2*edge*edge);
  small.clear();assert.equal(small.stats.bytes,0);
});
