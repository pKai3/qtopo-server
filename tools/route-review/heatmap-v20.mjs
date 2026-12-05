// Experimental v20 processor. Scalar brightness is evidence; line membership
// is geometry. Never use this processed output for terrain/slope exceptions.
const WORLD=2*Math.PI*6378137,CACHE_SIZE=32768;
export const V20_SAMPLER_CACHE_BYTES=CACHE_SIZE*(4+4+4+4+1+1);
export const V20_TRACE_CURVE=Object.freeze({floor:0.55,gamma:0.5});
const CROSSING_AXES=Array.from({length:16},(_,i)=>[Math.cos(i*Math.PI/16),Math.sin(i*Math.PI/16)]);
const TANGENTS=[[0,1],[1,0],[Math.SQRT1_2,Math.SQRT1_2],[-Math.SQRT1_2,Math.SQRT1_2]];
const tangentAxis=(tx,ty)=>{
  let best=-1,axis=-1;
  // Image rows increase southward; following uses projected coordinates.
  for(let i=0;i<4;i++){const a=Math.abs(tx*TANGENTS[i][0]-ty*TANGENTS[i][1]);if(a>best){best=a;axis=i;}}
  return axis;
};
const clamp=v=>Math.max(0,Math.min(1,v));
// A fixed, monotone utility curve, not an activity-count estimate. Matched v19
// tiles encode positive line pixels with a substantial alpha floor. Apply this
// only to coherent raw ridges; never normalize separately by tile or study.
export function v20TraceUtility(value){return value>0?V20_TRACE_CURVE.floor+(1-V20_TRACE_CURVE.floor)*Math.pow(clamp(value),V20_TRACE_CURVE.gamma):0;}

export function createV20HeatmapSampler(heat,{raw}={}) {
  const {z,minX,minY,columns,rows,tileSize,data,excludedPixels}=heat??{},width=columns*tileSize,height=rows*tileSize;
  if(z!==15||tileSize!==512||![minX,minY,columns,rows].every(Number.isInteger)||minX<0||minY<0||columns<1||rows<1||columns*rows>512||minX+columns>2**z||minY+rows>2**z||!(data instanceof Uint8Array)||data.length!==width*height)throw new Error('Invalid v20 routing heatmap');
  if(excludedPixels!==undefined&&(!(excludedPixels instanceof Uint8Array)||excludedPixels.length!==Math.ceil(data.length/8)))throw new Error('Invalid v20 road exclusion mask');
  const size=WORLD/(2**z*tileSize),grid={x:minX*tileSize*size-WORLD/2,y:WORLD/2-minY*tileSize*size,size};
  const pixel=(x,y)=>[(x-grid.x)/size-.5,(grid.y-y)/size-.5];
  const excluded=i=>!!(excludedPixels?.[i>>>3]&(1<<(i&7)));
  const at=(x,y)=>{
    if(x<0||y<0||x>=width||y>=height)return 0;
    const i=y*width+x;return excluded(i)?0:data[i]/255;
  };
  const maskedAt=(x,y)=>!!excludedPixels&&x>=0&&y>=0&&x<width&&y<height&&excluded(y*width+x);
  const measured=(x,y)=>{
    const [px,py]=pixel(x,y),ix=Math.floor(px+.5),iy=Math.floor(py+.5);
    if(maskedAt(ix,iy))return 0;
    return raw?raw(x,y):at(ix,iy);
  };
  const hasHeat=data.some((a,i)=>a>0&&!excluded(i));
  const recipe='experimental-v20-ridges';
  if(!hasHeat)return {raw:measured,travel:()=>0,center:()=>0,direction:()=>-1,offset:()=>Infinity,support:()=>false,isTrace:()=>false,hasHeat,pixelGrid:grid,recipe};
  // Fixed 576 KiB memo, regardless of study size. All entries depend on raw
  // source pixels only; inferred output can never grow a bridge or shoulder.
  const crossingScores=new Float32Array(CROSSING_AXES.length),section=new Float64Array(13);
  const keys=new Uint32Array(CACHE_SIZE),travel=new Float32Array(CACHE_SIZE),centres=new Float32Array(CACHE_SIZE),offsets=new Float32Array(CACHE_SIZE),axes=new Int8Array(CACHE_SIZE),supported=new Uint8Array(CACHE_SIZE);
  const sample=(x,y)=>{const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy;return at(ix,iy)*(1-fx)*(1-fy)+at(ix+1,iy)*fx*(1-fy)+at(ix,iy+1)*(1-fx)*fy+at(ix+1,iy+1)*fx*fy;};
  // Opposite, independently ridge-supported arms can meet at a crossing even
  // when the local structure tensor has no preferred direction. Check rays
  // beyond the intersection, not contrast immediately beside its bright core.
  // Require two distinct through-axes; a blob, dead end, or nearby parallel
  // ridges must not turn into a junction. A crossing is hot but has no forced
  // tangent or centre penalty.
  function crossing(x,y,alpha) {
    let strongest=0,second=0,best=-1,other=-1;
    const scores=crossingScores;
    for(let i=0;i<CROSSING_AXES.length;i++){
      const [tx,ty]=CROSSING_AXES[i],nx=-ty,ny=tx;
      let pair=Infinity;
      for(const sign of [-1,1]){
        let score=0;
        for(let d=5;d<=7;d++){
          const cx=x+tx*d*sign,cy=y+ty*d*sign,center=sample(cx,cy);
          const flank=Math.max(sample(cx+3*nx,cy+3*ny),sample(cx-3*nx,cy-3*ny));
          score+=Math.max(0,center-flank);
        }
        pair=Math.min(pair,score/3);
      }
      scores[i]=pair;
    }
    for(let i=0;i<scores.length;i++)if(scores[i]>strongest){strongest=scores[i];best=i;}
    for(let i=0;i<scores.length;i++){
      const distance=Math.abs(i-best);
      if(Math.min(distance,scores.length-distance)>=4&&scores[i]>second){second=scores[i];other=i;}
    }
    if(second<Math.max(alpha*.14,.5/255))return 0;
    // A broad circular bright patch can produce positive flank contrast in
    // every direction. Require separate angular peaks, not just any two rays.
    let a=Math.min(best,other),b=Math.max(best,other),valleyA=Infinity,valleyB=Infinity;
    for(let i=a+1;i<b;i++)valleyA=Math.min(valleyA,scores[i]);
    for(let i=b+1;i<a+scores.length;i++)valleyB=Math.min(valleyB,scores[i%scores.length]);
    if(Math.max(valleyA,valleyB)>second*.4)return 0;
    return v20TraceUtility(Math.min(alpha,strongest));
  }
  function analyse(x,y) {
    if(x<0||y<0||x>=width||y>=height)return -1;
    const id=y*width+x,slot=(id^(id>>>15))&(CACHE_SIZE-1);
    if(keys[slot]===id+1)return slot;
    keys[slot]=id+1;travel[slot]=at(x,y);centres[slot]=0;offsets[slot]=Infinity;axes[slot]=-1;supported[slot]=0;
    const alpha=travel[slot];if(!alpha||x<8||y<8||x>=width-8||y>=height-8)return slot;
    let xx=0,xy=0,yy=0;
    for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++) {
      const gx=at(x+dx+1,y+dy)-at(x+dx-1,y+dy),gy=at(x+dx,y+dy+1)-at(x+dx,y+dy-1),w=(3-Math.abs(dx))*(3-Math.abs(dy));
      xx+=w*gx*gx;xy+=w*gx*gy;yy+=w*gy*gy;
    }
    const total=xx+yy;if(total<=1e-12)return slot;
    const coherence=Math.hypot(xx-yy,2*xy)/total,angle=.5*Math.atan2(2*xy,xx-yy),nx=Math.cos(angle),ny=Math.sin(angle),tx=-ny,ty=nx;
    if(coherence<.5){
      const strength=crossing(x,y,alpha);
      if(strength){travel[slot]=Math.max(alpha,strength);supported[slot]=1;offsets[slot]=0;return slot;}
    }
    for(let d=-6;d<=6;d++)section[d+6]=sample(x+d*nx,y+d*ny);
    let peak=-1;
    for(let i=1;i<12;i++)if(section[i]>=section[i-1]&&section[i]>=section[i+1]&&(section[i]>section[i-1]||section[i]>section[i+1])&&(peak<0||Math.abs(i-6)<Math.abs(peak-6)))peak=i;
    if(peak<0)return slot;
    let left=peak,right=peak;while(left>0&&section[left-1]<=section[left])left--;while(right<12&&section[right+1]<=section[right])right++;
    if(left>6||right<6)return slot; // Never borrow the adjacent parallel peak.
    // An elevated valley on one side (e.g. a nearby arm) must not erase
    // the opposite, supported shoulder. Taper to the valley of the sampled
    // side so the saddle itself gains neither membership nor a boost.
    const background=Math.min(section[left],section[right]),prominence=section[peak]-background;
    if(prominence<=0)return slot;
    const curvature=section[peak-1]-2*section[peak]+section[peak+1],fraction=curvature<0?Math.max(-.5,Math.min(.5,.5*(section[peak-1]-section[peak+1])/curvature)):0;
    const shift=peak-6+fraction,cx=x+shift*nx,cy=y+shift*ny,peakAlpha=sample(cx,cy);
    let forward=0,backward=0,flank=0;
    for(let d=2;d<=4;d++){forward+=sample(cx+d*tx,cy+d*ty);backward+=sample(cx-d*tx,cy-d*ty);flank+=(sample(cx+d*nx,cy+d*ny)+sample(cx-d*nx,cy-d*ny))*.5;}
    const along=Math.min(forward,backward)/3;flank/=3;
    const confidence=clamp((coherence-.15)/.35)*clamp((along-flank)/Math.max(peakAlpha,1/255)*4)*clamp((along/Math.max(peakAlpha,1/255)-.2)/.3)*clamp((prominence/Math.max(peakAlpha,1/255)-.1)/.25);
    if(confidence<=0)return slot;
    const side=shift>=0?left:right;
    if(section[6]<=section[side])return slot;
    const fractionToValley=clamp(Math.abs(shift)/Math.max(1,Math.abs(peak+fraction-side)));
    const localBackground=background+(section[side]-background)*fractionToValley;
    const localProminence=section[peak]-localBackground;
    const relative=localProminence>0?clamp((alpha-localBackground)/localProminence):0;
    travel[slot]=Math.max(alpha,Math.min(1,alpha+confidence*(v20TraceUtility(peakAlpha)-peakAlpha)*relative));
    supported[slot]=confidence>=.2&&relative>=.08;
    let mass=0,variance=0;for(let i=left;i<=right;i++){const w=Math.max(0,section[i]-background);mass+=w;variance+=w*(i-peak-fraction)**2;}
    const spread=Math.sqrt(variance/Math.max(mass,1e-12));
    offsets[slot]=Math.abs(shift)*size;centres[slot]=supported[slot]?Math.min(2,Math.max(0,Math.abs(shift)-.75)/Math.max(1,spread)):0;
    // Existing following state uses four undirected tangent bins. Analysis is
    // continuous; quantization is only this compatibility output.
    if(supported[slot])axes[slot]=tangentAxis(tx,ty);
    return slot;
  }
  const value=(x,y,field,missing=0)=>{const slot=analyse(x,y);return slot<0?missing:field[slot];};
  const bilinear=(x,y,field)=>{const [px,py]=pixel(x,y),ix=Math.floor(px),iy=Math.floor(py),fx=px-ix,fy=py-iy;if(maskedAt(Math.floor(px+.5),Math.floor(py+.5)))return 0;return value(ix,iy,field)*(1-fx)*(1-fy)+value(ix+1,iy,field)*fx*(1-fy)+value(ix,iy+1,field)*(1-fx)*fy+value(ix+1,iy+1,field)*fx*fy;};
  const nearest=(x,y,field,missing=0)=>{const [px,py]=pixel(x,y);return value(Math.floor(px+.5),Math.floor(py+.5),field,missing);};
  const support=(x,y)=>nearest(x,y,supported)===1;
  return {raw:measured,travel:(x,y)=>bilinear(x,y,travel),center:(x,y)=>bilinear(x,y,centres),direction:(x,y)=>nearest(x,y,axes,-1),offset:(x,y)=>nearest(x,y,offsets,Infinity),support,isTrace:support,hasHeat,pixelGrid:grid,recipe};
}
