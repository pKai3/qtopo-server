const { test } = require('node:test');
const assert = require('node:assert/strict');
const smoothing = import('../tools/route-review/route-smoothing.mjs');

const vertex = (x, y, id = 0) => ({ x, y, coordinate: [x, y], id });
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const interpolate = (a, b, f) => vertex(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, -1);
const flatEdge = (a, b) => ({ forward: distance(a, b), length: distance(a, b), ascent: 0, descent: 0, maxGrade: 0, maxGully: 0 });
const options = { evaluateEdge: flatEdge, interpolate, distance };
const length = points => points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);
const key = (a, b) => JSON.stringify([a.coordinate, b.coordinate]);

test('mixed trail legs smooth stair steps on both sides without moving any trail edge or junction', async () => {
  const { smoothTerrainRoute, smoothRouteLeg } = await smoothing;
  const raw = [[0,0],[8,0],[8,8],[16,8],[24,8],[24,16],[32,16],[32,24],[40,24]].map(([x,y],i)=>vertex(x,y,i));
  raw[4].trailFromPrevious=true;
  const result=smoothTerrainRoute(raw,options), previous=smoothRouteLeg(raw.slice(0,4),options);
  assert.equal(result[0],raw[0]);assert.equal(result.at(-1),raw.at(-1));
  assert.equal(result[3],raw[3]);assert.equal(result[4],raw[4]);
  assert.ok(distance(result[1],raw[1])>distance(previous[1],raw[1]),'additional passes soften the visible grid steps');
  assert.notEqual(result[6],raw[6],'a trail does not suppress smoothing on the rest of the leg');
  assert.ok(result.every((p,i)=>distance(p,raw[i])<=4));
  assert.ok(length(result)<length(raw));
});

test('a corner that changes a later departure is rejected without undoing independent rounding', async () => {
  const {smoothTerrainRoute,smoothingHistoryGuard}=await smoothing;
  const raw=[[0,0],[8,0],[8,8],[16,8],[24,8],[24,16],[32,16],[32,24],[40,24]].map(([x,y],i)=>vertex(x,y,i));
  raw[4].trailFromPrevious=true;
  // Moving the first corner arms a charge that only appears at the third
  // edge. A trail then resets history; later off-trail corners remain free.
  const transition=(state,a,b)=>b.trailFromPrevious?0:b.x>=16?(state?2:0):state||(b.id===-1?1:0);
  const result=smoothTerrainRoute(raw,{...options,acceptPathChange:smoothingHistoryGuard(raw,transition,2)});
  assert.equal(result[1],raw[1],'look past both edited edges to reject the delayed charge');
  assert.equal(result[3],raw[3]);assert.equal(result[4],raw[4],'mapped geometry remains exact');
  assert.notEqual(result[6],raw[6],'unrelated off-trail rounding survives, including after a mapped run');
  assert.equal(result[0],raw[0]);assert.equal(result.at(-1),raw.at(-1));
});

test('incremental smoothing history agrees with full repricing after accepted and rejected moves',async()=>{
  const {smoothingHistoryGuard}=await smoothing;
  const raw=Array.from({length:40},(_,i)=>vertex(i*4,i%4===0?0:4,i)),states=7;
  const transition=(state,a,b)=>b.y>2?Math.min(6,state+1):(state===6?states:0);
  const count=points=>{let state=0,total=0;for(let i=1;i<points.length;i++){const value=transition(state,points[i-1],points[i]);state=value%states;total+=Math.floor(value/states);}return total;};
  const accept=smoothingHistoryGuard(raw,transition,states),current=raw.slice();
  let accepted=0,rejected=0;
  for(let pass=0;pass<5;pass++)for(let j=1;j<raw.length-1;j++){
    const i=pass%2?raw.length-1-j:j,candidates=Array.from({length:Math.min(1+pass%3,raw.length-1-i)},(_,offset)=>vertex(current[i+offset].x,pass%2?0:4,-1)),proposed=current.slice();proposed.splice(i,candidates.length,...candidates);
    const expected=count(proposed)<=count(current);
    assert.equal(accept(i,candidates),expected,`full repricing at pass ${pass}, vertex ${i}`);
    if(expected){current.splice(i,candidates.length,...candidates);accepted++;}else rejected++;
  }
  assert.ok(accepted>0&&rejected>0);
  assert.ok(count(current)<=count(raw));
});

test('smoothing retains fractional histories and prices an unfinished refundable endpoint ramp',async()=>{
  const {smoothingHistoryGuard}=await smoothing;
  const raw=[vertex(0,0),vertex(1,.25),vertex(2,.25),vertex(3,.25)];
  const transition=(state,a,b)=>({state:state+b.y,charge:0,departures:0});
  const terminal=state=>state/50;
  const accept=smoothingHistoryGuard(raw,transition,undefined,terminal);
  assert.equal(accept(1,[vertex(1,.5)]),false,'a later partial endpoint charge cannot be hidden by fractional state truncation');
  assert.equal(accept(1,[vertex(1,.125)]),true,'lower endpoint cost is allowed');
  assert.equal(accept(2,[vertex(2,.375)]),false,'the accepted fractional history must be retained for the next candidate');
});

function crossesBox(a, b, box) {
  let lo = 0, hi = 1;
  for (const [axis, min, max] of [['x', box[0], box[2]], ['y', box[1], box[3]]]) {
    const delta = b[axis] - a[axis];
    if (delta === 0) {
      if (a[axis] < min || a[axis] > max) return false;
    } else {
      const t1 = (min - a[axis]) / delta, t2 = (max - a[axis]) / delta;
      lo = Math.max(lo, Math.min(t1, t2)); hi = Math.min(hi, Math.max(t1, t2));
      if (lo > hi) return false;
    }
  }
  return true;
}

test('stair-step smoothing preserves exact anchors, input and every native-checked vertex slot', async () => {
  const { smoothRouteLeg } = await smoothing;
  const raw = [[0, 0], [4, 0], [4, 4], [8, 4], [8, 8], [12, 8], [12, 12]].map(([x, y], i) => vertex(x, y, i));
  const before = structuredClone(raw), checked = new Set();
  const result = smoothRouteLeg(raw, { ...options, evaluateEdge(a, b) { checked.add(key(a, b)); return flatEdge(a, b); } });
  assert.deepEqual(raw, before, 'smoothing cannot mutate the input route');
  assert.equal(result[0], raw[0]); assert.equal(result.at(-1), raw.at(-1));
  assert.equal(result.length, raw.length, 'no distant vertices are joined by a shortcut');
  assert.ok(result.some((p, i) => distance(p, raw[i]) > 0.1), 'corners should visibly soften');
  assert.ok(result.every((p, i) => distance(p, raw[i]) <= 2));
  assert.ok(length(result) < length(raw));
  assert.ok(result.slice(1).every((p, i) => checked.has(key(result[i], p))), 'every returned edge has passed the supplied native checker');
  assert.ok(result.slice(1, -1).filter((p, i) => p !== raw[i + 1]).every(p => p.id === -1));
});

test('total displacement remains bounded through repeated passes and long corner arms', async () => {
  const { smoothRouteLeg } = await smoothing;
  const raw = [vertex(0, 0), vertex(40, 0), vertex(40, 40)];
  const result = smoothRouteLeg(raw, { ...options, maxDisplacementMetres: 1.25, passes: 8 });
  assert.ok(distance(raw[1], result[1]) <= 1.25);
  assert.ok(distance(raw[1], result[1]) > 1.2);
  assert.equal(result[0], raw[0]); assert.equal(result[2], raw[2]);
});

test('a nodata/barrier intersection rejects rounding even when the new corner itself has coverage', async () => {
  const { smoothRouteLeg } = await smoothing;
  const raw = [vertex(0, 0), vertex(4, 0), vertex(4, 4)];
  const box = [1.5, 0.45, 2.1, 0.75];
  const candidate = vertex(3, 1);
  assert.equal(crossesBox(candidate, candidate, box), false, 'proposed corner is outside the unavailable patch');
  assert.ok(crossesBox(raw[0], candidate, box), 'the new connector crosses unavailable terrain');
  const result = smoothRouteLeg(raw, { ...options, evaluateEdge: (a, b) => crossesBox(a, b, box) ? null : flatEdge(a, b) });
  assert.deepEqual(result, raw, 'failed native checks cannot be replaced by a straight fallback');
});

test('smoothing respects selected edge limits and cost without a hidden raw-grade tolerance',async()=>{
  const {smoothRouteLeg}=await smoothing,raw=[vertex(0,0),vertex(4,0),vertex(4,4)];
  const interior=p=>p.x>0&&p.x<4&&p.y>0&&p.y<4;
  for(const blocked of ['limit','cost']){
    const result=smoothRouteLeg(raw,{...options,evaluateEdge(a,b){
      if(interior(a)||interior(b))return blocked==='limit'?null:{...flatEdge(a,b),forward:20};
      return flatEdge(a,b);
    }});
    assert.deepEqual(result,raw,`${blocked} rejects the changed connectors`);
  }
  const result=smoothRouteLeg(raw,{...options,evaluateEdge:(a,b)=>({...flatEdge(a,b),maxGrade:(interior(a)||interior(b)) ? .2 : 0,maxGully:.1})});
  assert.notDeepEqual(result,raw,'valid edges are governed by selected limits and weighted cost, not the raw grid direction');
});

test('joint refinement removes grid steps that cannot be moved one vertex at a time',async()=>{
  const {smoothTerrainRoute}=await smoothing;
  const raw=[[0,0],[4,0],[4,4],[8,4],[8,8],[12,8],[12,12],[16,12],[16,16]].map(([x,y],i)=>vertex(x,y,i));
  const result=smoothTerrainRoute(raw,{...options,evaluateEdge(a,b){
    // A cheap measured diagonal and the raw staircase: a move of just one
    // corner cannot connect the two without an expensive intermediate edge.
    const diagonal=Math.abs(a.x-a.y)<1e-9&&Math.abs(b.x-b.y)<1e-9;
    return {...flatEdge(a,b),forward:diagonal||a.id>=0&&b.id>=0?distance(a,b):100};
  }});
  assert.ok(result.every(p=>Math.abs(p.x-p.y)<1e-9),'the whole short staircase can move onto the validated diagonal');
  assert.ok(result.every((p,i)=>distance(p,raw[i])<=4));
  assert.equal(result[0],raw[0]);assert.equal(result.at(-1),raw.at(-1));
});

test('many locally small cost increases cannot exceed the whole-leg cost ceiling', async () => {
  const { smoothRouteLeg } = await smoothing;
  const raw = Array.from({ length: 25 }, (_, i) => vertex(i * 4, (i % 2) * 4, i));
  const evaluateEdge = (a, b) => ({ ...flatEdge(a, b), forward: 1 + (a.id === -1 ? 0.004 : 0) + (b.id === -1 ? 0.004 : 0) });
  const result = smoothRouteLeg(raw, { ...options, evaluateEdge });
  const cost = result.slice(1).reduce((sum, p, i) => sum + evaluateEdge(result[i], p).forward, 0);
  const moved = result.filter((p, i) => p !== raw[i]).length;
  assert.ok(moved > 0 && moved < raw.length - 2);
  assert.ok(cost <= (raw.length - 1) * 1.005 + 1e-8);
});

test('tiny inputs, coincident anchors and disabled smoothing stay exact', async () => {
  const { smoothRouteLeg } = await smoothing;
  const a = vertex(1, 2), b = vertex(5, 6);
  for (const raw of [[], [a], [a, b], [a, a, a, a]]) {
    const result = smoothRouteLeg(raw, options);
    assert.deepEqual(result, raw);
    assert.notEqual(result, raw, 'the returned array is independent');
    result.forEach((p, i) => assert.equal(p, raw[i]));
  }
  const corner = [a, vertex(5, 2), b];
  assert.deepEqual(smoothRouteLeg(corner, { ...options, passes: 0 }), corner);
  assert.deepEqual(smoothRouteLeg(corner, { ...options, maxDisplacementMetres: 0 }), corner);
});

test('optional diagnostics are not invented and uncertifiable input is left unchanged', async () => {
  const { smoothRouteLeg } = await smoothing;
  const raw = [vertex(0, 0), vertex(4, 0), vertex(4, 4)];
  const costOnly = smoothRouteLeg(raw, { ...options, evaluateEdge: (a, b) => ({ forward: distance(a, b) }) });
  assert.notDeepEqual(costOnly, raw, 'generic callers can supply just verified cost');
  for (const evaluateEdge of [() => null, () => ({ forward: NaN })]) {
    assert.deepEqual(smoothRouteLeg(raw, { ...options, evaluateEdge }), raw);
  }
});

test('smoothing strength scales movement and displacement while retaining checked edges and exact anchors',async()=>{
  const {smoothTerrainRoute}=await smoothing,raw=[vertex(0,0),vertex(40,0),vertex(40,40)];
  assert.deepEqual(smoothTerrainRoute(raw,{...options,strength:0}),raw);
  assert.deepEqual(smoothTerrainRoute(raw,{...options,strength:1}),smoothTerrainRoute(raw,options));
  let previous=0;
  for(const strength of [.25,.5,1]){
    const checked=new Set(),result=smoothTerrainRoute(raw,{...options,strength,evaluateEdge(a,b){checked.add(key(a,b));return flatEdge(a,b);}}),movement=distance(raw[1],result[1]);
    assert.ok(movement>previous&&movement<=4*strength);previous=movement;
    assert.equal(result[0],raw[0]);assert.equal(result[2],raw[2]);assert.ok(checked.has(key(result[0],result[1]))&&checked.has(key(result[1],result[2])));
  }
  for(const strength of [-1,1.1,NaN])assert.throws(()=>smoothTerrainRoute(raw,{...options,strength}),/strength/);
});
