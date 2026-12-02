const {test}=require('node:test');
const assert=require('node:assert/strict');
const polygon=require('polygon-clipping');
const {clipMaskRectangle}=require('../lib/vector-regions');
const rect=([l,t,r,b])=>[[[[l,t],[r,t],[r,b],[l,b],[l,t]]]];
const ringArea=ring=>Math.abs(ring.slice(1).reduce((sum,p,i)=>sum+ring[i][0]*p[1]-p[0]*ring[i][1],0)/2);
const area=polys=>polys.reduce((sum,rings)=>sum+ringArea(rings[0])-rings.slice(1).reduce((a,r)=>a+ringArea(r),0),0);

test('linear rectangle masks match Boolean clipping through concave pieces, open holes and islands',()=>{
  const shape=polygon.difference(polygon.union(
    rect([0,0,12,2]),rect([0,4,12,6]),rect([0,8,12,10]),rect([0,0,2,10]),rect([14,0,18,10])),
    rect([14.5,1,17.5,9]),rect([.5,.5,1.5,8.5]));
  for(const box of [[3,-1,10,11],[1,1,15,9],[14.5,2,17.5,7],[-1,-1,19,11],[1,1,14,8],[12,0,14,10]]) {
    const expected=polygon.intersection(shape,rect(box)),actual=clipMaskRectangle(shape,box);
    // The internal mask can have zero-width rectangle-edge bridges. Final
    // Boolean normalization must give exactly the same filled area and holes.
    assert.ok(area(polygon.xor(actual,expected))<1e-9,JSON.stringify(box));
    const feature=rect([box[0]-.1,box[1]+.25,box[2]+.1,box[3]-.25]);
    assert.ok(area(polygon.xor(polygon.intersection(feature,actual),polygon.intersection(feature,expected)))<1e-9);
  }
});

test('subdividing detailed coast masks preserves every sampled intersection without invoking a Boolean sweep',()=>{
  const coast=Array.from({length:1001},(_,i)=>[i/10,5+Math.sin(i/17)*3+Math.sin(i/3)*.2]);
  const mask=[[ [...coast,[100,20],[0,20],coast[0]] ]];
  const parent=clipMaskRectangle(mask,[0,0,100,20]);
  const original=polygon.intersection;let calls=0;
  polygon.intersection=(...args)=>{calls++;return original(...args);};
  let subsets;
  try{subsets=Array.from({length:40},(_,i)=>{const box=[i*2,2,i*2+3,9];return{box,mask:clipMaskRectangle(parent,box)};});}
  finally{polygon.intersection=original;}
  assert.equal(calls,0,'rectangle subdivision is linear even with a detailed coast');
  for(const subset of subsets)assert.ok(area(polygon.xor(subset.mask,original(mask,rect(subset.box))))<1e-8);
});
