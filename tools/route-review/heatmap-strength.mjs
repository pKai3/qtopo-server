// Radiometric trials change preference, never measured heat or recognition.
export function heatmapStrengthCurve(name='linear') {
  if(name==='linear')return value=>value;
  if(name==='sqrt')return Math.sqrt;
  if(name==='fourth-root')return value=>Math.sqrt(Math.sqrt(value));
  throw new Error('Unknown heatmap strength curve');
}

/** Positive variation of a sampled strength profile, in both directions.
 *
 * The sampling lattice is anchored to the grid origin, not either endpoint.
 * Endpoint values interpolate the two enclosing samples. Thus subdividing a
 * straight segment partitions the same piecewise-linear profile and cannot
 * discard a drop or manufacture an extra one. The sampler receives a canonical
 * heading so reversing an edge uses the exact same perpendicular band.
 *
 * A new heading defines a new profile. There is deliberately no charge for a
 * jump caused solely by rotating the band at a vertex, avoiding search history.
 * Sampling extends by at most one half native cell past each endpoint; these
 * heat-only samples never grant terrain coverage or a passability exception.
 */
export function heatmapStrengthVariation(from,to,{sample,spacing,origin=[0,0]}) {
  const px=to[0]-from[0],py=to[1]-from[1],length=Math.hypot(px,py);
  if(length<1e-9)return {forward:0,reverse:0};
  if(!(spacing>0&&Number.isFinite(spacing)))throw new Error('Invalid heat strength sampling spacing');
  const sign=px<0||(px===0&&py<0)?-1:1,east=sign*px/length,north=sign*py/length;
  const ax=from[0]-origin[0],ay=from[1]-origin[1],bx=to[0]-origin[0],by=to[1]-origin[1];
  const start=ax*east+ay*north,end=bx*east+by*north;
  const across=sign===1?-ax*north+ay*east:-bx*north+by*east;
  const low=Math.min(start,end),high=Math.max(start,end);
  const at=u=>sample(origin[0]+u*east-across*north,origin[1]+u*north+across*east,east,north);
  let cell=Math.floor(low/spacing),left=at(cell*spacing),right=at((cell+1)*spacing);
  let position=low,previous=left+(right-left)*(low/spacing-cell),down=0,up=0;
  while(position<high) {
    const next=Math.min(high,(cell+1)*spacing);
    const strength=left+(right-left)*(next/spacing-cell);
    down+=Math.max(0,previous-strength);up+=Math.max(0,strength-previous);
    position=next;previous=strength;
    if(position<high){cell++;left=right;right=at((cell+1)*spacing);}
  }
  return sign===1?{forward:down,reverse:up}:{forward:up,reverse:down};
}
