// Radiometric trials change preference, never measured heat or recognition.
export function heatmapStrengthCurve(name='linear') {
  if(name==='linear')return value=>value;
  if(name==='sqrt')return Math.sqrt;
  if(name==='fourth-root')return value=>Math.sqrt(Math.sqrt(value));
  throw new Error('Unknown heatmap strength curve');
}

export const HEATMAP_DROP_FREE_STRENGTH=.1;

/** Positive variation after a 10-point allowance per descending run.
 *
 * The sampling lattice is anchored to the grid origin, not either endpoint.
 * Endpoint values interpolate the two enclosing samples. Thus subdividing a
 * straight segment partitions the same piecewise-linear profile and cannot
 * discard a drop or manufacture an extra one. The sampler receives a canonical
 * heading so reversing an edge uses the exact same perpendicular band.
 *
 * The allowance starts at the preceding local high, continues over flat
 * samples, and resets after a rise. Context is read outside an edge so splitting
 * a gradual fall into short edges cannot repeatedly claim the allowance.
 * A new heading defines a new profile. There is deliberately no charge for a
 * jump caused solely by rotating the band at a vertex, avoiding search history.
 * Context is heat-only and never grants terrain coverage or slope exceptions.
 * maxContextSamples must cover the loaded heat's diagonal (including the band).
 * The generic default bounds callers without a finite raster. No path-history
 * states or study-sized auxiliary arrays are added.
 */
export function heatmapStrengthVariation(from,to,{sample,spacing,origin=[0,0],tolerance=HEATMAP_DROP_FREE_STRENGTH,maxContextSamples=4096}) {
  const px=to[0]-from[0],py=to[1]-from[1],length=Math.hypot(px,py);
  if(length<1e-9)return {forward:0,reverse:0};
  if(!(spacing>0&&Number.isFinite(spacing)))throw new Error('Invalid heat strength sampling spacing');
  if(!(tolerance>=0&&tolerance<=1))throw new Error('Invalid strength drop tolerance');
  if(!Number.isSafeInteger(maxContextSamples)||maxContextSamples<1)throw new Error('Invalid strength profile context');
  const sign=px<0||(px===0&&py<0)?-1:1,east=sign*px/length,north=sign*py/length;
  const ax=from[0]-origin[0],ay=from[1]-origin[1],bx=to[0]-origin[0],by=to[1]-origin[1];
  const start=ax*east+ay*north,end=bx*east+by*north;
  const across=sign===1?-ax*north+ay*east:-bx*north+by*east;
  const low=Math.min(start,end),high=Math.max(start,end);
  const at=u=>sample(origin[0]+u*east-across*north,origin[1]+u*north+across*east,east,north);
  const peakBefore=(cell,step,value)=>{
    let peak=value;
    for(let i=1;i<=maxContextSamples&&peak<1&&peak-value<tolerance;i++) {
      const next=at((cell+i*step)*spacing);
      if(next<peak-1e-12)break;
      peak=Math.max(peak,next);
    }
    return peak;
  };
  let cell=Math.floor(low/spacing),left=at(cell*spacing),right=at((cell+1)*spacing);
  let position=low,previous=left+(right-left)*(low/spacing-cell),down=0,up=0;
  let downPeak=null,upPeak=null;
  while(position<high) {
    const next=Math.min(high,(cell+1)*spacing);
    const strength=left+(right-left)*(next/spacing-cell);
    if(left>right+1e-12) {
      downPeak??=peakBefore(cell,-1,left);upPeak=null;
      down+=Math.max(0,downPeak-strength-tolerance)-Math.max(0,downPeak-previous-tolerance);
    } else if(right>left+1e-12) {
      // The reverse run's peak lies ahead. Re-evaluate its bounded context as
      // we approach it; a peak capped at 10 points above an earlier sample
      // must not become a false low peak for later cells.
      upPeak=peakBefore(cell+1,1,right);downPeak=null;
      up+=Math.max(0,upPeak-previous-tolerance)-Math.max(0,upPeak-strength-tolerance);
    }
    position=next;previous=strength;
    if(position<high){cell++;left=right;right=at((cell+1)*spacing);}
  }
  return sign===1?{forward:down,reverse:up}:{forward:up,reverse:down};
}
