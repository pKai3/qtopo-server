// Exact off-trace distances can produce several non-dominated histories at a
// node. Bound their total storage rather than rounding distance per search edge.
export const MAX_HEAT_STATES=4*1024*1024;
export const HEAT_STATES_PER_NODE=64;
const MiB=1024*1024;
export function heatStateLimit(nodes,maximum=MAX_HEAT_STATES) {
  return Math.max(1,Math.min(maximum,Math.floor(nodes)*HEAT_STATES_PER_NODE));
}
function slotsFor(limit) {return 2**Math.ceil(Math.log2(Math.max(2,limit*4/3)));}
export function heatStateMemoryBytes(limit,{wideKeys=false}={}) {
  // 37 bytes: score/parent/generations plus node, exact history, link and live
  // flag. The hash indexes node heads, not floating-point history keys. Allow
  // heap growth and bounded profiles separately; this is an admission estimate.
  return limit*(37+128)+slotsFor(limit)*(wideKeys?12:8)+16*MiB;
}

// A model supplies the safe ordering of histories; default to exact equality.
// In particular, fixed and gradual penalties order pending distances differently.
export const heatHistoryDominates=(a,b)=>a===b;

export class HeatStateFrontier {
  constructor(limit,scoreAt,dominates=heatHistoryDominates) {
    this.heads=new HeatStateIndex(limit);this.limit=limit;this.size=0;this.scoreAt=scoreAt;this.dominates=dominates;
    this.nodes=new Uint32Array(limit);this.histories=new Float64Array(limit);
    this.links=new Int32Array(limit);this.live=new Uint8Array(limit);
  }
  get byteLength(){return this.heads.byteLength+this.nodes.byteLength+this.histories.byteLength+this.links.byteLength+this.live.byteLength;}
  // Returns a record index, -1 on memory exhaustion, or -2 if dominated.
  // Retired records remain immutable for already-created parent chains.
  admit(node,history,score) {
    let head=(this.heads.get(node)??-1)|0,existing=-1;
    for(let i=head;i>=0;i=this.links[i]) {
      const old=this.histories[i],cost=this.scoreAt(i);
      if(cost<=score&&this.dominates(old,history))return -2;
      if(old===history)existing=i;
    }
    if(existing<0&&this.size===this.limit)return -1;
    let previous=-1;
    for(let i=head;i>=0;) {
      const next=this.links[i];
      if(i!==existing&&score<=this.scoreAt(i)&&this.dominates(history,this.histories[i])) {
        this.live[i]=0;if(previous<0)head=next;else this.links[previous]=next;
      }else previous=i;
      i=next;
    }
    if(existing<0) {
      existing=this.size++;this.nodes[existing]=node;this.histories[existing]=history;
      this.links[existing]=head;this.live[existing]=1;head=existing;
    }
    this.heads.set(node,head);return existing;
  }
  discardDominated(node,history,score) {
    let head=(this.heads.get(node)??-1)|0,previous=-1;
    for(let i=head;i>=0;) {
      const next=this.links[i];
      if(score<=this.scoreAt(i)&&this.dominates(history,this.histories[i])) {
        this.live[i]=0;if(previous<0)head=next;else this.links[previous]=next;
      }else previous=i;
      i=next;
    }
    if(head>=0)this.heads.set(node,head);
    // Uint32 values use a sentinel for an empty chain at an existing key.
    else if(this.heads.get(node)!==undefined)this.heads.set(node,0xffffffff);
  }
  clear(){this.heads.clear();this.size=0;}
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
