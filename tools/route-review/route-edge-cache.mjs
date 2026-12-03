const DEFAULT_SLOTS=1<<18;
export const SWITCHBACK_CACHE_BYTES=DEFAULT_SLOTS*16;

// A direct-mapped memo has a fixed footprint and constant replacement cost.
// Store the full numeric key, so collisions only cause recomputation and can
// never return a cost for another directed edge. Missing entries use key zero.
export function createEdgeCostCache(slots=DEFAULT_SLOTS) {
  if(!Number.isInteger(slots)||slots<1||slots>DEFAULT_SLOTS||(slots&(slots-1)))throw new RangeError('Edge cache size must be a bounded power of two');
  const keys=new Float64Array(slots),costs=new Float64Array(slots),mask=slots-1;
  const slot=key=>(Math.imul(key,0x9e3779b1)>>>0)&mask;
  return {
    get(key){const index=slot(key);return keys[index]===key+1?costs[index]:undefined;},
    set(key,cost){const index=slot(key);keys[index]=key+1;costs[index]=cost;},
    byteLength:keys.byteLength+costs.byteLength,
  };
}

// Small grids retain fast numeric keys. Full-resolution grids can exceed the
// integer precision of a * count + b; text keys preserve every ordered pair.
export function createNodePairKey(count) {
  return Number.isSafeInteger(count*count-1)?(a,b)=>a*count+b:(a,b)=>`${a}:${b}`;
}
