const {test}=require('node:test');
const assert=require('node:assert/strict');
const modulePromise=import('../tools/route-review/heatmap-v20.mjs');
const world=2*Math.PI*6378137,pixel=world/(32768*512);
function scene(pattern,{columns=1}={}){
  const width=columns*512,heat={z:15,minX:5193,minY:11096,columns,rows:1,tileSize:512,data:new Uint8Array(width*512)};
  for(let y=0;y<512;y++)for(let x=0;x<width;x++)heat.data[y*width+x]=pattern(x,y);
  return {heat,point:(x,y)=>[(heat.minX*512+x+.5)*pixel-world/2,world/2-(heat.minY*512+y+.5)*pixel]};
}
const gaussian=x=>Math.exp(-x*x);

test('v20 processing preserves raw bytes and a fixed monotone trace-strength curve',async()=>{
  const {createV20HeatmapSampler,v20TraceUtility}=await modulePromise;
  const curve=y=>256+5*Math.sin(y/30),samplers=[];
  let previous=-1;for(let value=0;value<=255;value++){const strength=v20TraceUtility(value/255);assert.ok(strength>=previous&&strength<=1);previous=strength;}
  assert.equal(v20TraceUtility(0),0);
  for(const alpha of [12,32,96,255]){
    const s=scene((x,y)=>Math.round(alpha*gaussian((x-curve(y))/2))),before=s.heat.data.slice(),sample=createV20HeatmapSampler(s.heat);
    const strengths=[];
    for(let y=100;y<400;y+=5){const p=s.point(curve(y),y);assert.equal(sample.support(...p),true);strengths.push(sample.travel(...p));assert.ok(strengths.at(-1)>=0&&strengths.at(-1)<=1);assert.ok(sample.raw(...p)<=alpha/255);}
    assert.deepEqual(s.heat.data,before);samplers.push(strengths);
  }
  for(let i=0;i<samplers[0].length;i++)assert.ok(samplers[0][i]<samplers[1][i]&&samplers[1][i]<samplers[2][i],'stronger supported traces retain their ordering');
});

test('v20 faint winding lines stay supported as their width changes',async()=>{
  const {createV20HeatmapSampler}=await modulePromise,curve=y=>256+7*Math.sin((y-100)/30);
  const s=scene((x,y)=>Math.round(32*gaussian((x-curve(y))/(2+Math.sin((y-100)/25))))),sample=createV20HeatmapSampler(s.heat);
  let min=1,max=0;
  for(let y=100;y<410;y+=.25){const p=s.point(curve(y),y),strength=sample.travel(...p);assert.equal(sample.support(...p),true);min=Math.min(min,strength);max=Math.max(max,strength);}
  assert.ok(min>.6&&max-min<.1,'changing line width must not alternate between a boosted thin ridge and an almost-unboosted broad line');
});

test('v20 processing does not connect parallel traces, bridge gaps, or extend dead ends',async()=>{
  const {createV20HeatmapSampler}=await modulePromise;
  for(const angle of [0,Math.PI/8,Math.PI/4,Math.PI*3/8]){
    const vx=Math.cos(angle),vy=Math.sin(angle),s=scene((x,y)=>{const cross=-(x-256)*vy+(y-256)*vx;return Math.abs(cross-4)<.5||Math.abs(cross+4)<.5?96:0;}),sample=createV20HeatmapSampler(s.heat);
    for(let d=-40;d<=40;d++){const p=s.point(256+d*vx,256+d*vy);assert.equal(sample.travel(...p),0);assert.equal(sample.support(...p),false);}
  }
  const gap=scene((x,y)=>x===256&&(y<245||y>260)?64:0),sample=createV20HeatmapSampler(gap.heat);
  for(let y=247;y<=258;y++){assert.equal(sample.travel(...gap.point(256,y)),0);assert.equal(sample.support(...gap.point(256,y)),false);}
  const end=scene((x,y)=>x===256&&y<=253?64:0),ended=createV20HeatmapSampler(end.heat);
  for(let y=255;y<=270;y++)assert.equal(ended.travel(...end.point(256,y)),0);
});

test('v20 haze and isolated speckles retain their measured intensity without line membership',async()=>{
  const {createV20HeatmapSampler}=await modulePromise;
  for(const alpha of [12,32,96]){
    for(const pattern of [()=>alpha,(x,y)=>x===256&&y===256?alpha:0]){
      const s=scene(pattern),sample=createV20HeatmapSampler(s.heat),p=s.point(256,256);
      assert.equal(sample.support(...p),false);assert.ok(Math.abs(sample.travel(...p)-alpha/255)<1e-7);assert.equal(sample.direction(...p),-1);
    }
  }
});

test('v20 sampling is continuous across pixel boundaries and tile seams with retained context',async()=>{
  const {createV20HeatmapSampler}=await modulePromise,s=scene((x,y)=>Math.round(64*gaussian((y-256)/2)),{columns:2}),sample=createV20HeatmapSampler(s.heat);
  for(const x of [255.5,511.5,512.5]){
    const a=sample.travel(...s.point(x-1e-5,256.2)),b=sample.travel(...s.point(x+1e-5,256.2));
    assert.ok(Math.abs(a-b)<1e-5);assert.equal(sample.support(...s.point(x,256)),true);
  }
});

test('v20 memo is bounded and empty input has no invented support',async()=>{
  const {createV20HeatmapSampler,V20_SAMPLER_CACHE_BYTES}=await modulePromise;
  assert.ok(V20_SAMPLER_CACHE_BYTES<1024*1024);
  const s=scene(()=>0),sample=createV20HeatmapSampler(s.heat);assert.equal(sample.hasHeat,false);
  assert.equal(sample.travel(...s.point(256,256)),0);assert.equal(sample.support(...s.point(256,256)),false);
  assert.throws(()=>createV20HeatmapSampler({...s.heat,data:new Uint8Array(2)}),/Invalid/);
});

test('v20 recognises the shared core of crossings without choosing one arm',async()=>{
  const {createV20HeatmapSampler}=await modulePromise;
  for(const a of [0,Math.PI/16,Math.PI/8,Math.PI/4])for(const alpha of [12,64])for(const width of [.65,2,3]){
    const s=scene((x,y)=>{
      const dx=x-256,dy=y-256,u=dx*Math.cos(a)+dy*Math.sin(a),v=-dx*Math.sin(a)+dy*Math.cos(a);
      return Math.round(alpha*gaussian(Math.min(Math.abs(u),Math.abs(v))/width));
    }),sample=createV20HeatmapSampler(s.heat),p=s.point(256,256);
    assert.equal(sample.support(...p),true,`angle ${a}, alpha ${alpha}, width ${width}`);
    assert.equal(sample.direction(...p),-1,`junction must not force an exit tangent`);
    assert.equal(sample.center(...p),0);
    assert.ok(sample.travel(...p)>sample.raw(...p));
  }
});

test('v20 crossings reject rounded blobs and horizontally/vertically opposed nearby traces',async()=>{
  const {createV20HeatmapSampler}=await modulePromise;
  for(const pattern of [
    (x,y)=>Math.round(64*gaussian(Math.hypot(x-256,y-256)/5)),
    ...[3,4,5,6,7,8].map(r=>(x,y)=>Math.hypot(x-256,y-256)<=r?64:0),
    (x,y)=>Math.max(1,Math.round(64*gaussian((Math.abs(x-256)-4)/1.2))),
    (x,y)=>Math.max(1,Math.round(64*gaussian((Math.abs(y-256)-4)/1.2))),
  ]){
    const s=scene(pattern),sample=createV20HeatmapSampler(s.heat),p=s.point(256,256);
    assert.equal(sample.support(...p),false);assert.equal(sample.direction(...p),-1);
    assert.ok(Math.abs(sample.travel(...p)-sample.raw(...p))<1e-7);
  }
});

test('v20 tangent bins account for image rows increasing southwards',async()=>{
  const {createV20HeatmapSampler}=await modulePromise;
  for(const [sign,bin] of [[1,3],[-1,2]]){
    const s=scene((x,y)=>Math.round(64*gaussian((x-256-sign*(y-256))/2))),sample=createV20HeatmapSampler(s.heat);
    assert.equal(sample.direction(...s.point(256,256)),bin);
  }
});


test('asymmetric shoulders remain eligible without boosting a measured saddle between arms',async()=>{
  const {createV20HeatmapSampler}=await modulePromise;
  const intensity=x=>Math.round(6+32*gaussian((x-252)/2.2)+85*gaussian((x-259)/3));
  const s=scene(x=>intensity(x)),sample=createV20HeatmapSampler(s.heat);
  for(const x of [251,252,259,260])assert.equal(sample.support(...s.point(x,256)),true,`ridge at ${x}`);
  let valley=253;for(let x=254;x<259;x++)if(intensity(x)<intensity(valley))valley=x;
  for(let x=253;x<259;x++)if(intensity(x)===intensity(valley)){
    const p=s.point(x,256);
    assert.equal(sample.support(...p),false);
    assert.ok(Math.abs(sample.travel(...p)-sample.raw(...p))<1e-7);
  }
});


test('main routing can consume geometric membership and masked pixels supply no evidence',async()=>{
  const {createV20HeatmapSampler}=await modulePromise;
  const s=scene((x,y)=>x===256?96:0);
  const excludedPixels=new Uint8Array(Math.ceil(s.heat.data.length/8));
  for(let y=241;y<=260;y++)for(let x=253;x<=260;x++){
    const i=y*512+x;excludedPixels[i>>>3]|=1<<(i&7);
  }
  const sample=createV20HeatmapSampler({...s.heat,excludedPixels});
  assert.equal(sample.isTrace(...s.point(256,220)),true);
  for(let y=240.6;y<260.4;y+=.25){
    const p=s.point(256,y);
    assert.equal(sample.raw(...p),0);
    assert.equal(sample.travel(...p),0);
    assert.equal(sample.isTrace(...p),false);
  }
  assert.throws(()=>createV20HeatmapSampler({...s.heat,excludedPixels:new Uint8Array(1)}),/road exclusion mask/);
});
