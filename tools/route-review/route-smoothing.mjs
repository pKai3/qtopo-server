const COST_TOLERANCE = 0.005;
const GRADE_TOLERANCE = 0.02;
const GULLY_TOLERANCE = 0.01;
const MOVEMENT_EPSILON = 1e-6;

const validEdge = edge => edge && Number.isFinite(edge.forward) && edge.forward >= 0;
const withinCost = (candidate, original) => candidate <= original * (1 + COST_TOLERANCE)
  + 1e-9 * Math.max(1, original);

function withinMetric(edges, name, tolerance) {
  const values = edges.map(edge => edge[name]);
  // Tests or other callers may supply costs without terrain diagnostics. If a
  // diagnostic is supplied at all, unknown/nonfinite values cannot certify it.
  if (values.every(value => value === undefined)) return true;
  if (!values.every(value => Number.isFinite(value) && value >= 0)) return false;
  const [oldA, oldB, originalA, originalB, newA, newB] = values;
  return Math.max(newA, newB) <= Math.min(Math.max(oldA, oldB), Math.max(originalA, originalB))
    + tolerance + 1e-12;
}

function alreadyStraight(a, b, c) {
  const ax = b.x - a.x, ay = b.y - a.y, bx = c.x - b.x, by = c.y - b.y;
  return ax * bx + ay * by >= 0
    && Math.abs(ax * by - ay * bx) <= 1e-12 * Math.max(1, Math.hypot(ax, ay) * Math.hypot(bx, by));
}

function limitDisplacement(original, proposed, maximum, interpolate, distance) {
  const displacement = distance(original, proposed);
  if (!Number.isFinite(displacement) || displacement < 0) return null;
  if (displacement <= maximum) return proposed;
  const fraction = maximum / displacement;
  const limited = interpolate(original, proposed, fraction);
  const limitedDistance = distance(original, limited);
  if (Number.isFinite(limitedDistance) && limitedDistance <= maximum) return limited;
  // Ground distance is not exactly linear along a projected segment. Keep the
  // cap strict if the initial proportional clamp falls just outside it.
  let lo = 0, hi = fraction;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2, value = distance(original, interpolate(original, proposed, mid));
    if (Number.isFinite(value) && value >= 0 && value <= maximum) lo = mid;
    else hi = mid;
  }
  return interpolate(original, proposed, lo);
}

/**
 * Mild, terrain-checked smoothing of one leg between exact required anchors.
 *
 * Retains the number and order of vertices: each interior vertex moves halfway
 * towards its neighbours' projected midpoint, at most 2 ground metres from its
 * original position by default. Passes alternate direction to reduce sweep
 * bias. There are no splines, vertex removals, or unchecked shortcut edges.
 *
 * Both changed edges must pass evaluateEdge. Their combined cost may increase
 * by at most 0.5%, and the whole leg has the same 0.5% ceiling relative to the
 * input. Supplied maximum-grade/gully diagnostics may increase by at most 0.02
 * / 0.01 relative to both the current and original neighbouring edges, so the
 * tolerances cannot accumulate over passes. Entirely omitted diagnostics are
 * not inferred. Invalid input edges leave the leg unchanged.
 *
 * interpolate(a,b,f) returns a fresh projected-grid vertex with id=-1;
 * distance(a,b) returns ground metres. Inputs and exact endpoint objects are
 * never mutated. Work is O(vertices * passes), with at most eight passes.
 */
export function smoothRouteLeg(vertices, {
  evaluateEdge, interpolate, distance, maxDisplacementMetres = 2, passes = 2, averagingFraction = 0.5,
} = {}) {
  if (!Array.isArray(vertices)) throw new TypeError('Route vertices must be an array');
  if (!Number.isFinite(maxDisplacementMetres) || maxDisplacementMetres < 0
      || !Number.isInteger(passes) || passes < 0 || passes > 8
      || !Number.isFinite(averagingFraction) || averagingFraction < 0 || averagingFraction > 0.5) {
    throw new RangeError('Smoothing needs a nonnegative displacement and 0–8 passes');
  }
  const result = vertices.slice();
  if (result.length < 3 || passes === 0 || maxDisplacementMetres === 0) return result;
  if (typeof evaluateEdge !== 'function' || typeof interpolate !== 'function' || typeof distance !== 'function') {
    throw new TypeError('Smoothing needs edge validation, interpolation and ground distance functions');
  }
  const edges = [];
  let originalCost = 0;
  for (let i = 1; i < result.length; i++) {
    const edge = evaluateEdge(result[i - 1], result[i]);
    if (!validEdge(edge)) return result;
    edges.push(edge);
    originalCost += edge.forward;
  }
  if (!Number.isFinite(originalCost)) return result;
  const originalEdges = edges.slice();
  let totalCost = originalCost;
  for (let pass = 0; pass < passes; pass++) {
    const direction = pass % 2 ? -1 : 1;
    let changed = false;
    for (let i = direction > 0 ? 1 : result.length - 2; i > 0 && i < result.length - 1; i += direction) {
      const a = result[i - 1], current = result[i], b = result[i + 1];
      if (alreadyStraight(a, current, b)) continue;
      const midpoint = interpolate(a, b, 0.5);
      const proposed = interpolate(current, midpoint, averagingFraction);
      const candidate = limitDisplacement(vertices[i], proposed, maxDisplacementMetres, interpolate, distance);
      if (!candidate) continue;
      const displacement = distance(vertices[i], candidate), movement = distance(current, candidate);
      if (!Number.isFinite(displacement) || displacement < 0 || displacement > maxDisplacementMetres
          || !Number.isFinite(movement) || movement < MOVEMENT_EPSILON) continue;
      const left = evaluateEdge(a, candidate);
      if (!validEdge(left)) continue;
      const right = evaluateEdge(candidate, b);
      if (!validEdge(right)) continue;
      const oldCost = edges[i - 1].forward + edges[i].forward;
      const newCost = left.forward + right.forward;
      const nextTotal = totalCost + newCost - oldCost;
      if (!withinCost(newCost, oldCost) || !withinCost(nextTotal, originalCost)) continue;
      const compared = [edges[i - 1], edges[i], originalEdges[i - 1], originalEdges[i], left, right];
      if (!withinMetric(compared, 'maxGrade', GRADE_TOLERANCE)
          || !withinMetric(compared, 'maxGully', GULLY_TOLERANCE)) continue;
      result[i] = candidate;
      edges[i - 1] = left;
      edges[i] = right;
      totalCost = nextTotal;
      changed = true;
    }
    if (!changed) break;
  }
  return result;
}

// Keep mapped trail edges exact while smoothing every intervening off-trail
// run. Previously one trail edge disabled smoothing for the entire waypoint leg.
export function smoothTerrainRoute(vertices, options={}) {
  const strength=options.strength??1;
  if(!Number.isFinite(strength)||strength<0||strength>1)throw new RangeError('Smoothing strength must be between 0 and 1');
  if(strength===0)return vertices.slice();
  const result=vertices.slice();let start=0;
  for(let i=1;i<=vertices.length;i++) {
    if(i<vertices.length&&!vertices[i].trailFromPrevious)continue;
    if(i-start>2)result.splice(start,i-start,...smoothRouteLeg(vertices.slice(start,i),{
      ...options,passes:6,maxDisplacementMetres:4*strength,averagingFraction:.5*strength,
    }));
    start=i;
  }
  return result;
}
