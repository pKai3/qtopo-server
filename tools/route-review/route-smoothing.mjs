const COST_TOLERANCE = 0.005;
const MOVEMENT_EPSILON = 1e-6;

const validEdge = edge => edge && Number.isFinite(edge.forward) && edge.forward >= 0;
const withinCost = (candidate, original) => candidate <= original * (1 + COST_TOLERANCE)
  + 1e-9 * Math.max(1, original);

// A move can change a history-dependent penalty several edges downstream.
// Recheck until the history rejoins the accepted path, then reuse its suffix.
// Commit cached states only when the move does not increase exit cost. This keeps
// a conflicting corner from cancelling valid smoothing elsewhere in the leg.
export function smoothingHistoryGuard(vertices, transition, stateCount, terminalCharge=()=>0) {
  const points = vertices.slice(), states = new Float64Array(points.length), charges = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    const value = transition(states[i - 1], points[i - 1], points[i]);
    states[i] = typeof value==='number'?value%stateCount:value.state;
    charges[i] = typeof value==='number'?Math.floor(value/stateCount):value.charge;
  }
  return (index, candidates) => {
    const end = index + candidates.length;
    const point = i => i >= index && i < end ? candidates[i - index] : points[i];
    let state = states[index - 1], extra = 0;
    const updates = [];
    for (let i = index; i < points.length; i++) {
      const a = point(i - 1), b = point(i);
      const value = transition(state, a, b), charge = typeof value==='number'?Math.floor(value/stateCount):value.charge;
      state = typeof value==='number'?value%stateCount:value.state;
      extra += charge - charges[i];
      updates.push([i, state, charge]);
      if(i===points.length-1)extra+=terminalCharge(state)-terminalCharge(states[i]);
      // Visit every changed edge, including the connector after the span.
      if (i >= end && state === states[i]) break;
    }
    if (extra > 1e-9) return false;
    points.splice(index, candidates.length, ...candidates);
    for (const [i, next, charge] of updates) { states[i] = next; charges[i] = charge; }
    return true;
  };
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
 * Remove lattice steps within a bounded corridor, then round remaining bends.
 * Retains vertex count/order and exact anchors. Nearby bends can move together
 * onto a checked chord; this permits arbitrary headings without expanding the
 * search lattice. Each moved vertex stays within the displacement cap measured
 * from the input. The same edge validator enforces coverage and user-selected
 * terrain/water limits. Local and whole-run costs stay within 0.5% of baseline.
 *
 * There is no additional hidden grade/gully limit relative to the raw lattice:
 * those preferences already contribute to edge cost and the selected slope
 * limits. acceptPathChange(index,candidates) checks and commits path history
 * after geometric/cost checks. Windows are bounded to eight edges, followed by
 * at most eight averaging passes; histories can propagate down the suffix.
 */
export function smoothRouteLeg(vertices, {
  evaluateEdge, interpolate, distance, acceptPathChange, traceThreshold, maxDisplacementMetres = 2, passes = 2, averagingFraction = 0.5,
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
  let totalCost = originalCost;
  function replaceSpan(start, candidates) {
    const end = start + candidates.length, changedEdges = [];
    let oldCost = 0, newCost = 0;
    for (let i = start; i <= end; i++) {
      const a = i === start ? result[i - 1] : candidates[i - start - 1];
      const b = i === end ? result[i] : candidates[i - start];
      const edge = evaluateEdge(a, b);
      if (!validEdge(edge)) return false;
      oldCost += edges[i - 1].forward; newCost += edge.forward;
      changedEdges.push(edge);
    }
    // Keep a continuously followed trace continuous through refinement.
    // Mixed/off-trail spans remain governed by costs and following history.
    const onTrace = edge => edge.length > 0 && edge.heatmapLength > 0 && edge.heatmapLength / edge.length >= traceThreshold;
    if (traceThreshold !== undefined && edges.slice(start-1,end).every(onTrace) && !changedEdges.every(onTrace)) return false;
    const nextTotal = totalCost + newCost - oldCost;
    if (!withinCost(newCost, oldCost) || !withinCost(nextTotal, originalCost)) return false;
    if (acceptPathChange && !acceptPathChange(start, candidates)) return false;
    result.splice(start, candidates.length, ...candidates);
    edges.splice(start - 1, changedEdges.length, ...changedEdges);
    totalCost = nextTotal;
    return true;
  }
  // Joint moves avoid freezing a staircase because moving one corner alone
  // briefly leaves a narrow trace. Only monotone, nearby spans are straightened.
  for (const window of [8, 4, 2]) for (let start = 0; start + window < result.length; start++) {
    const a = result[start], b = result[start + window], vx = b.x - a.x, vy = b.y - a.y, squared = vx * vx + vy * vy;
    if (squared < 1e-12) continue;
    const candidates = []; let last = 0, moved = false;
    for (let j = 1; j < window; j++) {
      const current = result[start + j], t = ((current.x - a.x) * vx + (current.y - a.y) * vy) / squared;
      if (t <= last || t >= 1) break;
      last = t;
      const candidate = interpolate(current, interpolate(a, b, t), 2 * averagingFraction);
      const displacement = distance(vertices[start + j], candidate), movement = distance(current, candidate);
      if (!Number.isFinite(displacement) || displacement > maxDisplacementMetres || !Number.isFinite(movement)) break;
      moved ||= movement > MOVEMENT_EPSILON;
      candidates.push(candidate);
    }
    if (moved && candidates.length === window - 1) replaceSpan(start + 1, candidates);
  }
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
      if (replaceSpan(i, [candidate])) changed = true;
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
      acceptPathChange:options.acceptPathChange?(index,candidates)=>options.acceptPathChange(start+index,candidates):undefined,
    }));
    start=i;
  }
  return result;
}
