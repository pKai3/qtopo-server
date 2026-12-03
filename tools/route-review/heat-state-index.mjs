// Keep exact following histories without one JavaScript Map entry per state.
// The finite graph has 48 nonzero histories per node; large searches have a
// second hard ceiling, explicitly included in worker memory admission.
export const MAX_HEAT_STATES=4*1024*1024;
const MiB=1024*1024;
export function heatStateLimit(nodes,maximum=MAX_HEAT_STATES) {
  return Math.max(1,Math.min(maximum,Math.floor(nodes)*48));
}
function slotsFor(limit) {return 2**Math.ceil(Math.log2(Math.max(2,limit*4/3)));}
export function heatStateMemoryBytes(limit,{wideKeys=false}={}) {
  // 24 bytes: score/parent/generations and reverse key. The index uses two
  // uint32 tables below75% occupancy. Reserve heap growth and the bounded
  // transition/profile cache separately; this is an admission estimate.
  return limit*(24+128+(wideKeys?4:0))+slotsFor(limit)*(wideKeys?12:8)+16*MiB;
}
export class HeatStateIndex {
  constructor(limit,{wideKeys=false}={}) {
    if(!Number.isInteger(limit)||limit<1||limit>MAX_HEAT_STATES)throw new Error('Invalid bounded heat-state capacity');
    this.limit=limit;this.size=0;
    const slots=slotsFor(limit);this.mask=slots-1;
    this.keys=new (wideKeys?Float64Array:Uint32Array)(slots);this.values=new Uint32Array(slots);
  }
  get byteLength(){return this.keys.byteLength+this.values.byteLength;}
  slot(key) {
    let slot=Math.imul(key,0x9e3779b1)>>>0;slot&=this.mask;
    while(this.keys[slot]&&this.keys[slot]!==key+1)slot=(slot+1)&this.mask;
    return slot;
  }
  get(key) {const slot=this.slot(key);return this.keys[slot]?this.values[slot]:undefined;}
  set(key,value) {
    const slot=this.slot(key);
    if(!this.keys[slot]) {
      if(this.size===this.limit)return false;
      this.keys[slot]=key+1;this.size++;
    }
    this.values[slot]=value;return true;
  }
  clear(){if(this.size)this.keys.fill(0);this.size=0;}
}
