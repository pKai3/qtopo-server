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

test('extra terrain cost, grade or gully risk separately reject dangerous rounding', async () => {
  const { smoothRouteLeg } = await smoothing;
  const raw = [vertex(0, 0), vertex(4, 0), vertex(4, 4)];
  const interior = p => p.x > 0 && p.x < 4 && p.y > 0 && p.y < 4;
  for (const field of ['forward', 'maxGrade', 'maxGully']) {
    const result = smoothRouteLeg(raw, { ...options, evaluateEdge(a, b) {
      const edge = flatEdge(a, b);
      if (interior(a) || interior(b)) edge[field] += field === 'forward' ? 20 : 0.1;
      return edge;
    } });
    assert.deepEqual(result, raw, `${field} must protect the corner independently of its shorter distance`);
  }
});

test('small grade tolerance cannot accumulate across smoothing passes', async () => {
  const { smoothRouteLeg } = await smoothing;
  const raw = [vertex(0, 0), vertex(4, 0), vertex(4, 4)];
  const evaluateEdge = (a, b) => ({ ...flatEdge(a, b), maxGrade: 0.1 + 0.014 * Math.max(
    a.id === -1 ? distance(a, raw[1]) : 0, b.id === -1 ? distance(b, raw[1]) : 0,
  ) });
  const once = smoothRouteLeg(raw, { ...options, evaluateEdge, passes: 1 });
  const twice = smoothRouteLeg(raw, { ...options, evaluateEdge, passes: 2 });
  assert.notDeepEqual(once, raw, 'a small initial change is allowed');
  assert.deepEqual(twice, once, 'the second pass cannot reuse an already consumed grade tolerance');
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
  for (const evaluateEdge of [() => null, () => ({ forward: NaN }), (a, b) => ({ ...flatEdge(a, b), maxGrade: a.id === -1 || b.id === -1 ? undefined : 0 })]) {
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
