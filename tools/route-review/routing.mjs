import { distance, elevationSampler, MAX_ROUTE_METRES } from './core.mjs';
import { DEFAULT_WEIGHTS, routingSettings } from './routing-config.mjs';
import { smoothTerrainRoute } from './route-smoothing.mjs';
import {createTrailGraph} from './trails.mjs';
import {heatmapTraceSamplers,HEATMAP_TRACE_THRESHOLD,HEATMAP_STRONG_THRESHOLD,HEATMAP_REFERENCE_WIDTH_PIXELS} from './heatmap.mjs';
import { createWaterBarrier } from './water.mjs';

const MERCATOR = 6378137;
const EARTH = 6371008.8;
export const MAX_EXPANDED = 10000000;
const EPSILON = 1e-7;
const DIRECTIONS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const EXTRA_DIRECTIONS=[];
for(const [a,b]of [[2,1],[3,1],[3,2]])for(const sx of [-1,1])for(const sy of [-1,1])EXTRA_DIRECTIONS.push([a*sx,b*sy],[b*sx,a*sy]);
const GENTLE_GRADE = 0.35;
const GULLY_RADIUS = 8;
const SPUR_RADII = [12,32,64];
const radians = degrees => degrees * Math.PI / 180;
const longitude = x => x / MERCATOR * 180 / Math.PI;
const latitude = y => Math.atan(Math.sinh(y / MERCATOR)) * 180 / Math.PI;
const validCoordinate = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
  && Math.abs(p[0]) <= 180 && Math.abs(p[1]) < 85.051129;

class MinHeap {
  items = [];
  push(value) {
    let i = this.items.length;
    this.items.push(value);
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      if (this.items[parent].f <= value.f) break;
      this.items[i] = this.items[parent];
      i = parent;
    }
    this.items[i] = value;
  }
  pop() {
    const first = this.items[0], last = this.items.pop();
    if (this.items.length) {
      let i = 0;
      while (i * 2 + 1 < this.items.length) {
        let child = i * 2 + 1;
        if (child + 1 < this.items.length && this.items[child + 1].f < this.items[child].f) child++;
        if (this.items[child].f >= last.f) break;
        this.items[i] = this.items[child];
        i = child;
      }
      this.items[i] = last;
    }
    return first;
  }
}

function latticeAxis(size, step) {
  const result = [];
  for (let i = 0; i < size; i += step) result.push(i);
  if (result.at(-1) !== size - 1) result.push(size - 1);
  return result;
}

function lowerCell(values, value) {
  let lo = 0, hi = values.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (values[mid] <= value) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * A provisional terrain and optional trail baseline. The graph uses a coarse lattice, but
 * every traversed edge and exact-anchor connector is checked at native scale.
 * No recorded GPX geometry is read, and failure never produces a straight line.
 *
 * Options: latticeSpacingMetres (default 4), maxExpandedNodes (explicit shared
 * cap up to 10M; otherwise 10M shared across all terrain-routed legs).
 * route() is synchronous; use routing-worker.mjs to keep the UI responsive.
 */
export function createTerrainRouter(grid, buffer, options = {}) {
  elevationSampler(grid, buffer); // Keep the numeric-grid contract identical to the review app.
  const { width, height, nodata, transform: [x0, dx, , y0, , dy] } = grid;
  const spacing = options.latticeSpacingMetres ?? 4;
  const configuredMaxExpanded = options.maxExpandedNodes;
  const maxLatticeNodes=options.maxLatticeNodes??2000000;
  const settings=routingSettings({weights:{...DEFAULT_WEIGHTS,...options.weights},smoothing:options.smoothing??true,maxSlopeDegrees:options.maxSlopeDegrees,maxRouteSlopeDegrees:options.maxRouteSlopeDegrees,useTrails:options.useTrails,useHeatmap:options.useHeatmap,heatmapActivity:options.heatmapActivity});
  const weights=Object.freeze(settings.weights);
  const maxGroundGrade=Math.tan(radians(settings.maxSlopeDegrees));
  const maxRouteGrade=Math.tan(radians(settings.maxRouteSlopeDegrees));
  const heatSamples=heatmapTraceSamplers(settings.useHeatmap?options.heatmap:null);
  const heatAt=heatSamples.travel,rawHeatAt=heatSamples.raw;
  const heatCenterAt=weights.heatmapCenter?heatSamples.center:()=>0;
  const heatCenter=v=>heatCenterAt(x0+(v.x+.5)*dx,y0+(v.y+.5)*dy);
  const heatStrengthAt=v=>heatAt(x0+(v.x+.5)*dx,y0+(v.y+.5)*dy);
  const water=options.water===undefined?null:createWaterBarrier(options.water);
  if (!Number.isFinite(spacing) || spacing < 1 || spacing > 20
      || (configuredMaxExpanded!==undefined&&(!Number.isInteger(configuredMaxExpanded)||configuredMaxExpanded<1||configuredMaxExpanded>MAX_EXPANDED))
      || !Number.isInteger(maxLatticeNodes)||maxLatticeNodes<16||maxLatticeNodes>2000000) {
    throw new Error('Invalid router spacing or expansion budget');
  }
  const view = new DataView(buffer);
  const validElevation = z => Number.isFinite(z) && z !== nodata;
  const read = (x, y) => view.getFloat32((y * width + x) * 4, true);
  let missingCells = 0;
  for (let i = 0; i < width * height; i++) if (!validElevation(view.getFloat32(i * 4, true))) missingCells++;
  const centreScale = EARTH / MERCATOR / Math.cosh((y0 + height * dy / 2) / MERCATOR);
  let strideX = Math.max(1, Math.round(spacing / (dx * centreScale)));
  let strideY = Math.max(1, Math.round(spacing / (-dy * centreScale)));
  const axisCount=(size,stride)=>Math.ceil((size-1)/stride)+1;
  const initialStride=[strideX,strideY];
  while(axisCount(width,strideX)*axisCount(height,strideY)>maxLatticeNodes) {
    if(width/strideX>=height/strideY)strideX++;else strideY++;
  }
  const columns = latticeAxis(width, strideX), rows = latticeAxis(height, strideY);
  const nx = columns.length, ny = rows.length, latticeCount = nx * ny;
  const trails=createTrailGraph(settings.useTrails?options.trails:null,{toVertex:anchor,inside:p=>{const v=anchor(p);return sample(v.x,v.y)!==null;}});
  const count=latticeCount+trails.nodes.length;
  const trailLinks=new Map(),trailToLattice=[];
  trails.nodes.forEach((v,i)=>{
    const ix=lowerCell(columns,v.x),iy=lowerCell(rows,v.y),links=[];
    for(let y=Math.max(0,iy);y<=Math.min(ny-1,iy+1);y++)for(let x=Math.max(0,ix);x<=Math.min(nx-1,ix+1);x++){
      const id=y*nx+x;links.push(id);if(!trailLinks.has(id))trailLinks.set(id,[]);trailLinks.get(id).push(i+latticeCount);
    }
    trailToLattice.push(links);
  });
  // Static directed connectors are identical across arrival states and legs.
  // Cache each direction independently; reverse sampling can differ by tiny
  // floating-point amounts. Four lattice links per trail node bound this to
  // at most 7.2 MB. Exact anchors and final smoothed geometry are rechecked.
  const trailConnectorCosts=new Float64Array(trails.nodes.length*8).fill(NaN);
  const trailConnectorModes=new Uint8Array(trailConnectorCosts.length);
  // Mapped line edges use a bounded FIFO memo rather than duplicating the
  // potentially large network. A miss or eviction simply reevaluates it.
  const trailEdgeCosts=new Map(),maxTrailEdgeCosts=65536;
  const minimumTravelMultiplier=Math.min(1,trails.nodes.length?weights.trailCost:1,heatSamples.hasHeat?weights.heatmapCost:1);
  if (latticeCount > maxLatticeNodes) throw new Error('Elevation crop is too large for this bounded local router');
  const lons = columns.map(x => longitude(x0 + (x + 0.5) * dx));
  const lats = rows.map(y => latitude(y0 + (y + 0.5) * dy));
  // Eight directed costs share each native evaluation with its reverse edge.
  const edgeCosts = new Float64Array(latticeCount * 8).fill(NaN);
  const gullies = new Float64Array(count).fill(NaN);
  const spurCosts = new Float64Array(count).fill(NaN);
  // One byte per native interpolation cell; shared by search, connectors and
  // smoothing. Zero means unchecked, 1 allowed, 2 too steep, 3 missing data.
  const sharedSlopeCells = typeof SharedArrayBuffer !== 'undefined' && options.slopeCellsBuffer instanceof SharedArrayBuffer;
  if (options.slopeCellsBuffer !== undefined && (!sharedSlopeCells || options.slopeCellsBuffer.byteLength !== width * height)) throw new Error('Invalid shared slope-cell cache');
  const slopeCells = sharedSlopeCells ? new Uint8Array(options.slopeCellsBuffer) : new Uint8Array(width * height);
  const slopeMemo = (key, value) => value === undefined ? (sharedSlopeCells ? Atomics.load(slopeCells, key) : slopeCells[key])
    : sharedSlopeCells ? Atomics.store(slopeCells, key, value) : (slopeCells[key] = value);
  // Arrival on a trail and arrival off trail are separate search states: the
  // next off-track edge has a departure cost only in the former. Collapsing
  // them by location would discard valid alternatives and break A*'s costs.
  const stateCount = count * 2;
  const scores = new Float64Array(stateCount);
  const parents = new Int32Array(stateCount);
  const seen = new Uint32Array(stateCount), closed = new Uint32Array(stateCount);
  let generation = 0;

  const assumptions = Object.freeze({
    version: 10,
    kind: trails.nodes.length||settings.useHeatmap?'provisional-terrain-and-trail-baseline':'provisional-terrain-only-baseline',
    algorithm: 'A* on an 8-neighbour lattice with 24 additional switchback headings near blocked edges, plus explicit mapped-trail edges and separate on/off-trail arrival states; admissible spherical ground-distance plus unavoidable net elevation-cost lower bound scaled by the lowest enabled travel multiplier; independent ordered waypoint legs',
    source: 'Float32 LE review DEM in EPSG:3857; original resolution and processing are recorded in case metadata; no recorded-line attraction or learned weights',
    lattice: Object.freeze({ requestedGroundMetres: spacing, strideCells: [strideX, strideY],
      approximateGroundMetres: [strideX * dx * centreScale, strideY * -dy * centreScale], nodes: count,
      adjustedForSize:strideX!==initialStride[0]||strideY!==initialStride[1],maxNodes:maxLatticeNodes }),
    maxExpandedNodes: configuredMaxExpanded??MAX_EXPANDED,
    budget: configuredMaxExpanded===undefined?'Shared request cap: 10,000,000 node expansions across all terrain-routed legs; straight overrides need no search budget; no partial route on exhaustion':'Explicit shared node-expansion cap across all legs of one request; no partial route on exhaustion',
    weights,
    costFormula: 'Leaving a mapped trail adds leaveTrail once per departure. Leaving a Strava trace across the 0.4642 effective-strength boundary adds leaveHeatmap once per departure, sampled along every off-trail edge. Strava centre preference adds heatmapCenter times the integral of local transverse distance from the heat centre, measured in trace widths. Mapped trail edges pay trailCost times distance, ascent and descent; hillside, gully, spur and steep-grade penalties apply only off trail. Heat elsewhere multiplies terrain components by 1-(1-heatmapCost)*strength. Travel strength is at least linear alpha/255; local transverse linear-opacity mass may boost broad traces, attenuated towards the edges and capped at1. Components: distance*ground metres + ascent*cumulative rise + descent*cumulative fall + steepGrade*integral(max(0,abs(along-grade)-0.35)^2 ds) + crossSlope*integral(abs(cross-slope grade) ds) + gully*integral(local gully strength ds) + spur*integral(flank penalty ds)',
    grade: 'Rise/run in ground metres; native-sampled cumulative ascent/descent; quadratic penalty beyond 35% along-grade',
    maxSlopeDegrees: settings.maxSlopeDegrees,
    maxRouteSlopeDegrees:settings.maxRouteSlopeDegrees,
    trails: {enabled:settings.useTrails,nodes:trails.nodes.length,costMultiplier:weights.trailCost,departureCost:weights.leaveTrail,gradientOverride:true},
    heatmap: {enabled:settings.useHeatmap,costMultiplier:weights.heatmapCost,departureCost:weights.leaveHeatmap,centrePreference:weights.heatmapCenter,traceThreshold:HEATMAP_TRACE_THRESHOLD,strongThreshold:HEATMAP_STRONG_THRESHOLD,thresholdSource:'Effective width-aware strength for departure and centre eligibility. Raw displayed alpha/255 only for slope exceptions; width never grants a slope exception.',referenceWidthPixels:HEATMAP_REFERENCE_WIDTH_PIXELS,widthMethod:'Linear opacity mass above local valley background across one transverse peak, divided by4 heat pixels; attenuated by relative peak height at the pixel; capped at1 and never below raw alpha/255. Four axes within12 pixels, sharing the centre cache. Uniform heat has no width boost.',centreMethod:'Local alpha-cubed-weighted transverse peak, bounded by valleys so adjacent switchback arms are not averaged together; no centre inferred in uniform heat. Centre contrast is separate from travel strength.',source:`Strava ${settings.heatmapActivity}/bluered; linear displayed alpha/255 plus local trace width for travel; relative visual strength, not activity counts`},
    slopeLimit: 'Hard maximum ground slope in degrees, independent of travel direction. Every touched native bilinear interpolation cell must have its maximum gradient at or below the limit. Cell-corner maxima and conservative ground scale prevent narrow cliffs or diagonal travel being averaged away. Applies to anchors, connectors, search and smoothing; mapped trail edges, strong heat (at least 94.73% displayed opacity) and explicit straight-line overrides bypass it.',
    crossSlope: 'Gradient perpendicular to travel from native neighbouring cells; centred differences where available, otherwise one-sided differences within coverage',
    gully: 'Maximum positive min(opposing bank elevations)-centre elevation, divided by an 8 m radius, over four axes; only valid opposing samples count; a local concavity proxy, not mapped hydrology',
    gullyRadiusMetres: GULLY_RADIUS,
    spur: 'Flank penalty min(1,slope/0.15)/(1+crestStrength/0.08); crestStrength is the largest positive min(centre-left,centre-right)/radius perpendicular to the 8 m terrain gradient, at radii 12,32,64 m. Unknown gradient uses an undiscounted penalty of1, not a flat-ground assumption. This is a local crest proxy, not a mapped ridge network or recorded-GPX attraction.',
    spurRadiiMetres:SPUR_RADII,
    smoothing:settings.smoothing?'Mapped trail geometry is preserved. Off-trail runs use six bounded local averaging passes, at most 4 ground m displacement; exact anchors and trail junctions retained; every moved edge rechecked for coverage, terrain cost, grade and gully strength.':'Disabled; raw lattice route.',
    validation: 'Every lattice edge and exact-anchor connector samples at at most half the smaller native pixel spacing; every touched native interpolation cell is checked for the hard ground-slope limit and complete elevation support, including diagonal corners',
    anchors: 'Exact start, end and required waypoints in supplied order; native-verified connectors to nearby lattice nodes; no straight-line fallback. Explicit user-selected straight legs bypass search and checks only between their two anchors.',
    nativeMissingCells: missingCells,
    water: water?`Mapped water is a hard vector barrier (${water.polygonCount} polygon parts). Shoreline intersections, anchors, lattice edges and smoothed edges are rejected; island holes remain land. No automatic bridge or ford exceptions. Explicit straight-line overrides bypass the barrier only on the chosen legs.`:'Water polygons were not supplied for this case; no water exclusion is available.',
    straightOverrides: Object.freeze({legIndices:[],validation:'Explicit straight legs are user-directed geometry, not searched or terrain/water-verified. Their cost and gain/loss are excluded from verified terrain metrics.'}),
    approximation: 'Coarse lattice can miss narrow passages or better routes; native DEM noise can inflate climb cost; incomplete gully stencils omit unavailable bank pairs; crest preference requires coverage on both flanks and can miss or misclassify terrain forms',
    limitations: 'No vegetation, verified cliff passability, water flow, land access or safety model; not a safe-route or continuous-terrain optimality claim',
  });

  function sample(x, y) {
    if (x < -0.5 - EPSILON || x > width - 0.5 + EPSILON || y < -0.5 - EPSILON || y > height - 0.5 + EPSILON) return null;
    x = Math.max(0, Math.min(width - 1, x));
    y = Math.max(0, Math.min(height - 1, y));
    // Avoid projection round-off changing the support at an exact cell centre.
    if (Math.abs(x - Math.round(x)) < 1e-8) x = Math.round(x);
    if (Math.abs(y - Math.round(y)) < 1e-8) y = Math.round(y);
    const left = Math.floor(x), top = Math.floor(y);
    const right = Math.min(width - 1, left + 1), bottom = Math.min(height - 1, top + 1);
    const fx = x - left, fy = y - top;
    const zs = [read(left, top), read(right, top), read(left, bottom), read(right, bottom)];
    const ws = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
    let z = 0;
    for (let i = 0; i < 4; i++) {
      if (ws[i] <= 1e-12) continue;
      if (!validElevation(zs[i])) return null;
      z += zs[i] * ws[i];
    }
    return z;
  }

  function vertex(id) {
    if(id>=latticeCount)return {...trails.nodes[id-latticeCount],id};
    const ix = id % nx, iy = Math.floor(id / nx);
    return { x: columns[ix], y: rows[iy], coordinate: [lons[ix], lats[iy]], id };
  }

  function anchor(coordinate) {
    return { x: (MERCATOR * radians(coordinate[0]) - x0) / dx - 0.5,
      y: (MERCATOR * Math.asinh(Math.tan(radians(coordinate[1]))) - y0) / dy - 0.5,
      coordinate: [...coordinate], id: -1 };
  }

  function interpolate(a,b,t) {
    const x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t;
    return {x,y,id:-1,coordinate:[longitude(x0+(x+0.5)*dx),latitude(y0+(y+0.5)*dy)]};
  }

  function spurCost(v) {
    if(v.id>=0&&!Number.isNaN(spurCosts[v.id]))return spurCosts[v.id];
    const z=sample(v.x,v.y);
    if(z===null)return 0;
    const scale=EARTH/MERCATOR/Math.cosh((y0+(v.y+0.5)*dy)/MERCATOR);
    const px=dx*scale,py=-dy*scale,r=8;
    const west=sample(v.x-r/px,v.y),east=sample(v.x+r/px,v.y);
    const north=sample(v.x,v.y-r/py),south=sample(v.x,v.y+r/py);
    if((west===null&&east===null)||(north===null&&south===null)) {
      if(v.id>=0)spurCosts[v.id]=1;
      return 1;
    }
    // Missing flanks supply no crest discount; they never become synthetic data.
    const gx=west!==null&&east!==null?(east-west)/(2*r):east!==null?(east-z)/r:west!==null?(z-west)/r:0;
    const gy=north!==null&&south!==null?(north-south)/(2*r):north!==null?(north-z)/r:south!==null?(z-south)/r:0;
    const slope=Math.hypot(gx,gy);
    let crest=0;
    if(slope>1e-6)for(const radius of SPUR_RADII) {
      const tx=-gy/slope*radius/px,ty=-gx/slope*radius/py;
      const a=sample(v.x+tx,v.y+ty),b=sample(v.x-tx,v.y-ty);
      if(a!==null&&b!==null)crest=Math.max(crest,Math.max(0,Math.min(z-a,z-b))/radius);
    }
    // Flat ground stays neutral. Keep every term nonnegative for A*'s bound.
    const cost=Math.min(1,slope/0.15)*(1/(1+crest/0.08));
    if(v.id>=0)spurCosts[v.id]=cost;
    return cost;
  }

  function gully(v) {
    if (v.id >= 0 && !Number.isNaN(gullies[v.id])) return gullies[v.id];
    const z = sample(v.x, v.y);
    if (z === null) return 0;
    const scale = EARTH / MERCATOR / Math.cosh((y0 + (v.y + 0.5) * dy) / MERCATOR);
    const rx = GULLY_RADIUS / (dx * scale), ry = GULLY_RADIUS / (-dy * scale);
    let strength = 0;
    for (const [ux, uy] of [[1, 0], [0, 1], [Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]]) {
      const a = sample(v.x + ux * rx, v.y + uy * ry), b = sample(v.x - ux * rx, v.y - uy * ry);
      if (a !== null && b !== null) strength = Math.max(strength, (Math.min(a, b) - z) / GULLY_RADIUS);
    }
    if (v.id >= 0) gullies[v.id] = strength;
    return strength;
  }

  function crossSlope(x, y, east, north, scale) {
    const col = Math.max(0, Math.min(width - 1, Math.round(x)));
    const row = Math.max(0, Math.min(height - 1, Math.round(y)));
    const z = read(col, row);
    const west = col > 0 ? read(col - 1, row) : NaN;
    const eastZ = col + 1 < width ? read(col + 1, row) : NaN;
    const northZ = row > 0 ? read(col, row - 1) : NaN;
    const south = row + 1 < height ? read(col, row + 1) : NaN;
    const gradient = (negative, positive, step) => validElevation(negative) && validElevation(positive)
      ? (positive - negative) / (2 * step)
      : validElevation(positive) ? (positive - z) / step
        : validElevation(negative) ? (z - negative) / step : 0;
    const gx = gradient(west, eastZ, dx * scale);
    const gy = gradient(south, northZ, -dy * scale);
    return Math.abs(gx * north - gy * east);
  }

  function slopeCell(col, row) {
    const key=row*width+col;
    const cached = slopeMemo(key); if(cached)return cached;
    const right=Math.min(width-1,col+1),bottom=Math.min(height-1,row+1);
    const z00=read(col,row),z10=read(right,row),z01=read(col,bottom),z11=read(right,bottom);
    if(![z00,z10,z01,z11].every(validElevation))return slopeMemo(key,3);
    // A bilinear surface's two gradient components are linear in y and x.
    // Their squared magnitude is convex, so its maximum over the whole cell
    // occurs at a corner. Use the smallest ground metres/pixel in that cell.
    const farthestY=Math.max(Math.abs(y0+(row+0.5)*dy),Math.abs(y0+(bottom+0.5)*dy));
    const scale=EARTH/MERCATOR/Math.cosh(farthestY/MERCATOR);
    const gx=Math.max(Math.abs(z10-z00),Math.abs(z11-z01))/(dx*scale);
    const gy=Math.max(Math.abs(z01-z00),Math.abs(z11-z10))/(-dy*scale);
    return slopeMemo(key,Math.hypot(gx,gy)>maxGroundGrade*(1+1e-10)?2:1);
  }

  function slopeAt(x,y) {
    // Clamp only the half-pixel outer fringe already accepted by sample().
    x=Math.max(0,Math.min(width-1,x));y=Math.max(0,Math.min(height-1,y));
    if(Math.abs(x-Math.round(x))<1e-8)x=Math.round(x);
    if(Math.abs(y-Math.round(y))<1e-8)y=Math.round(y);
    const right=Math.min(Math.max(0,width-2),Math.floor(x));
    const bottom=Math.min(Math.max(0,height-2),Math.floor(y));
    const left=x===Math.floor(x)?Math.max(0,x-1):right;
    const top=y===Math.floor(y)?Math.max(0,y-1):bottom;
    let state=1;
    // Travel on a cell boundary must satisfy both sides, not exploit rounding
    // to skim a steep face or a tiny corner of it.
    for(let row=top;row<=bottom;row++)for(let col=left;col<=right;col++) {
      const value=slopeCell(col,row);
      if(value===3)return 3;
      if(value===2)state=2;
    }
    return state;
  }

  function supportsPassable(a, b, onTrail=false) {
    const allowed=(x,y)=>{const slope=slopeAt(x,y);return slope===1||(slope===2&&(onTrail||rawHeatAt(x0+(x+.5)*dx,y0+(y+.5)*dy)>=HEATMAP_STRONG_THRESHOLD));};
    const breaks = [0, 1];
    for (const axis of ['x', 'y']) {
      const delta = b[axis] - a[axis];
      if (Math.abs(delta) < 1e-12) continue;
      const low = Math.min(a[axis], b[axis]), high = Math.max(a[axis], b[axis]);
      for (let cell = Math.floor(low) + 1; cell < high; cell++) breaks.push((cell - a[axis]) / delta);
    }
    breaks.sort((a, b) => a - b);
    for(const t of breaks)if(!allowed(a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t))return false;
    for (let i = 1; i < breaks.length; i++) {
      if (breaks[i] - breaks[i - 1] <= 1e-12) continue;
      const t = (breaks[i] + breaks[i - 1]) / 2;
      if (!allowed(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) return false;
    }
    return true;
  }

  function evaluateEdge(a, b, onTrail=false) {
    if(water?.segmentBlocked(a.coordinate,b.coordinate))return null;
    let previousZ = sample(a.x, a.y);
    if (previousZ === null || sample(b.x, b.y) === null || !supportsPassable(a, b,onTrail)) return null;
    const length = distance(a.coordinate, b.coordinate);
    if (length < 1e-9) return { forward: 0, reverse: 0, length: 0, ascent: 0, descent: 0, maxGrade:0,maxGully:0,breakdown:{distance:0,ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0,leaveHeatmap:0},trailLength:0,heatmapLength:0,heatmapDepartures:0 };
    const px = (b.x - a.x) * dx, py = (b.y - a.y) * dy;
    const projected = Math.hypot(px, py), scale = length / projected;
    const east = px / projected, north = py / projected;
    const heatPixel=settings.useHeatmap?2*Math.PI*MERCATOR/(2**15*512):Infinity;
    const steps = Math.max(1, Math.ceil(projected / (0.5 * Math.min(dx, -dy,heatPixel))));
    const ds = length / steps;
    let ascent = 0, descent = 0, steep = 0, cross = 0,maxGrade=0,paidLength=0,paidAscent=0,paidDescent=0,heatmapLength=0;
    let heatmapDepartures=0,heatmapEntries=0;
    let previousCross = onTrail?0:crossSlope(a.x, a.y, east, north, scale);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      const z = sample(x, y);
      if (z === null) return null;
      const change = z - previousZ, grade = Math.abs(change) / ds;
      const strength=heatAt(x0+(x+.5)*dx,y0+(y+.5)*dy);
      const previousStrength=heatAt(x0+(a.x+(b.x-a.x)*(i-1)/steps+.5)*dx,y0+(a.y+(b.y-a.y)*(i-1)/steps+.5)*dy);
      const rawStrength=rawHeatAt(x0+(x+.5)*dx,y0+(y+.5)*dy);
      const previousRawStrength=rawHeatAt(x0+(a.x+(b.x-a.x)*(i-1)/steps+.5)*dx,y0+(a.y+(b.y-a.y)*(i-1)/steps+.5)*dy);
      if(!onTrail){
        if(previousStrength>=HEATMAP_TRACE_THRESHOLD&&strength<HEATMAP_TRACE_THRESHOLD)heatmapDepartures++;
        if(previousStrength<HEATMAP_TRACE_THRESHOLD&&strength>=HEATMAP_TRACE_THRESHOLD)heatmapEntries++;
      }
      if(!onTrail&&Math.min(rawStrength,previousRawStrength)<HEATMAP_STRONG_THRESHOLD&&grade>maxRouteGrade*(1+1e-7))return null;
      const factor=onTrail?weights.trailCost:1-(1-weights.heatmapCost)*(strength+previousStrength)/2;
      paidLength+=ds*factor;paidAscent+=Math.max(0,change)*factor;paidDescent+=Math.max(0,-change)*factor;
      heatmapLength+=ds*(strength+previousStrength)/2;
      maxGrade=Math.max(maxGrade,grade);
      ascent += Math.max(0, change);
      descent += Math.max(0, -change);
      if(!onTrail)steep += factor * ds * Math.max(0, grade - GENTLE_GRADE) ** 2;
      const currentCross = onTrail?0:crossSlope(x, y, east, north, scale);
      cross += factor * ds * (previousCross + currentCross) / 2;
      previousCross = currentCross;
      previousZ = z;
    }
    let gullyIntegral=0,spurIntegral=0,centerIntegral=0,maxGully=0;
    const terrainSteps=Math.max(1,Math.ceil(length/4));
    const initialFactor=onTrail?weights.trailCost:1-(1-weights.heatmapCost)*heatStrengthAt(a);
    let previousGully=onTrail?0:gully(a)*initialFactor,previousSpur=!onTrail&&weights.spur?spurCost(a)*initialFactor:0;
    let previousCenter=onTrail?0:heatCenter(a);
    maxGully=previousGully;
    for(let i=1;!onTrail&&i<=terrainSteps;i++) {
      const v=i===terrainSteps?b:interpolate(a,b,i/terrainSteps);
      const factor=onTrail?weights.trailCost:1-(1-weights.heatmapCost)*heatStrengthAt(v);
      const g=gully(v)*factor,s=weights.spur?spurCost(v)*factor:0;
      const centre=heatCenter(v);centerIntegral+=(previousCenter+centre)*.5*length/terrainSteps;previousCenter=centre;
      gullyIntegral+=(previousGully+g)*0.5*length/terrainSteps;
      spurIntegral+=(previousSpur+s)*0.5*length/terrainSteps;
      maxGully=Math.max(maxGully,g);previousGully=g;previousSpur=s;
    }
    const breakdown={distance:weights.distance*paidLength,ascent:weights.ascent*paidAscent,descent:weights.descent*paidDescent,
      steepGrade:weights.steepGrade*steep,crossSlope:weights.crossSlope*cross,gully:weights.gully*gullyIntegral,spur:weights.spur*spurIntegral,leaveHeatmap:weights.leaveHeatmap*heatmapDepartures,heatmapCenter:weights.heatmapCenter*centerIntegral};
    const forward=Object.values(breakdown).reduce((a,b)=>a+b,0);
    return {forward,reverse:forward-breakdown.ascent-breakdown.descent+weights.ascent*paidDescent+weights.descent*paidAscent+weights.leaveHeatmap*(heatmapEntries-heatmapDepartures),
      length,ascent,descent,maxGrade,maxGully,breakdown,trailLength:onTrail?length:0,heatmapLength,heatmapDepartures};
  }

  function neighbourCost(id, next, direction) {
    const key = id * 8 + direction;
    if (Number.isNaN(edgeCosts[key])) {
      const edge = evaluateEdge(vertex(id), vertex(next));
      edgeCosts[key] = edge ? edge.forward : Infinity;
      edgeCosts[next * 8 + (direction + 4) % 8] = edge ? edge.reverse : Infinity;
    }
    return edgeCosts[key];
  }

  function trailConnector(a,b) {
    if(!trails.nodes.length||!trails.onTrail(a.coordinate)||!trails.onTrail(b.coordinate))return false;
    const steps=Math.max(1,Math.ceil(distance(a.coordinate,b.coordinate)));
    for(let i=1;i<steps;i++)if(!trails.onTrail(interpolate(a,b,i/steps).coordinate))return false;
    return true;
  }
  function trailLatticeNeighbour(lattice,trail,fromTrail) {
    const index=trail-latticeCount,slot=trailToLattice[index].indexOf(lattice);
    const key=index*8+slot*2+Number(fromTrail);
    if(Number.isNaN(trailConnectorCosts[key])){
      const a=vertex(fromTrail?trail:lattice),b=vertex(fromTrail?lattice:trail),onTrail=trailConnector(a,b);
      const edge=evaluateEdge(a,b,onTrail);
      trailConnectorCosts[key]=edge?edge.forward:Infinity;trailConnectorModes[key]=Number(onTrail);
    }
    return [fromTrail?lattice:trail,trailConnectorCosts[key],!!trailConnectorModes[key]];
  }
  function mappedTrailCost(id,next) {
    const key=id*count+next;
    if(trailEdgeCosts.has(key))return trailEdgeCosts.get(key);
    const edge=evaluateEdge(vertex(id),vertex(next),true),cost=edge?edge.forward:Infinity;
    if(trailEdgeCosts.size>=maxTrailEdgeCosts)trailEdgeCosts.delete(trailEdgeCosts.keys().next().value);
    trailEdgeCosts.set(key,cost);return cost;
  }
  function connections(v, outgoing) {
    const ix = lowerCell(columns, v.x), iy = lowerCell(rows, v.y);
    const result = new Map();result.trailEdges=new Set();
    for (let y = Math.max(0, iy - 1); y <= Math.min(ny - 1, iy + 2); y++) {
      for (let x = Math.max(0, ix - 1); x <= Math.min(nx - 1, ix + 2); x++) {
        const id = y * nx + x, edge = evaluateEdge(v, vertex(id));
        if (edge) result.set(id, outgoing ? edge.forward : edge.reverse);
      }
    }
    for(const {id}of trails.near(v.coordinate,16)){
      const next=id+latticeCount,b=vertex(next),onTrail=trailConnector(v,b),edge=evaluateEdge(v,b,onTrail);
      if(edge){result.set(next,outgoing?edge.forward:edge.reverse);if(onTrail)result.trailEdges.add(next);}
    }
    return result;
  }

  function legRoute(start, end, state, progress) {
    if (start.coordinate.every((v, i) => v === end.coordinate[i])) return { status: 'ok', vertices: [start, {...end,trailFromPrevious:trails.onTrail(start.coordinate)}] };
    const starts = connections(start, true), ends = connections(end, false);
    if (!starts.size || !ends.size) return { status: 'no-route', message: `An anchor has no verified connection to the search lattice under the ${settings.maxSlopeDegrees}° ground / ${settings.maxRouteSlopeDegrees}° route-slope limits. Mapped water, a data gap or a passage narrower than the lattice may also prevent routing.` };
    generation = (generation + 1) >>> 0;
    if (!generation) { seen.fill(0); closed.fill(0); generation = 1; }
    const heap = new MinHeap();
    const endElevation = sample(end.x, end.y);
    // Any route must cover the ground displacement and its net elevation
    // change. Their costs are separate nonnegative terms in every graph edge,
    // so their sum remains an admissible, consistent lower bound.
    const heuristic = id => {
      const v = vertex(id), delta = endElevation - sample(v.x, v.y);
      return minimumTravelMultiplier*(weights.distance*distance(v.coordinate,end.coordinate)+weights.ascent*Math.max(0,delta)+weights.descent*Math.max(0,-delta));
    };
    const startedOnTrail=trails.onTrail(start.coordinate);
    const departure=(wasOnTrail,onTrail)=>wasOnTrail&&!onTrail?weights.leaveTrail:0;
    for (const [node, cost] of starts) {
      const onTrail=starts.trailEdges.has(node),id=node*2+Number(onTrail);
      const g=cost+departure(startedOnTrail,onTrail);
      seen[id] = generation;scores[id] = g;parents[id] = -1;
      heap.push({ id, g, f: g + heuristic(node) });
    }
    let best = Infinity, bestNode = -1;
    while (heap.items.length) {
      const current = heap.pop(), { id:searchId, g } = current;
      const id=Math.floor(searchId/2),wasOnTrail=!!(searchId%2);
      if (g !== scores[searchId] || closed[searchId] === generation) continue;
      if (current.f >= best) break;
      if (state.sharedBudget && Atomics.load(state.sharedBudget, 2)) return { status: 'cancelled', message: 'Obsolete route search cancelled; no partial route is returned.' };
      let admitted = false;
      if (state.sharedBudget) {
        // All concurrently routed legs spend from this one exact counter.
        // CAS avoids overshooting the cap when workers reach it together.
        let used = Atomics.load(state.sharedBudget, 0);
        while (used < state.maxExpanded) {
          const previous = Atomics.compareExchange(state.sharedBudget, 0, used, used + 1);
          if (previous === used) { admitted = true; break; }
          used = previous;
        }
      } else admitted = state.expanded < state.maxExpanded;
      if (!admitted) return { status: 'budget-exceeded', message: `The shared ${state.maxExpanded.toLocaleString('en-US')}-node search budget was reached before all required legs were solved. No partial route is returned.` };
      closed[searchId] = generation;
      state.expanded++;
      const finalCost=ends.has(id)?g+ends.get(id)+departure(wasOnTrail,ends.trailEdges.has(id)):Infinity;
      if(finalCost<best){best=finalCost;bestNode=searchId;}
      const neighbours=[];
      if(id<latticeCount){
        const ix=id%nx,iy=Math.floor(id/nx);let blocked=false;
        for(let direction=0;direction<8;direction++){
          const [vx,vy]=DIRECTIONS[direction],x=ix+vx,y=iy+vy;
          if(x<0||x>=nx||y<0||y>=ny)continue;
          const next=y*nx+x,cost=neighbourCost(id,next,direction);if(!Number.isFinite(cost))blocked=true;
          neighbours.push([next,cost,false]);
        }
        if(blocked&&settings.maxRouteSlopeDegrees<settings.maxSlopeDegrees)for(const [vx,vy]of EXTRA_DIRECTIONS){
          const x=ix+vx,y=iy+vy;if(x<0||x>=nx||y<0||y>=ny)continue;
          const next=y*nx+x;if(closed[next*2]===generation)continue;
          const edge=evaluateEdge(vertex(id),vertex(next));if(edge)neighbours.push([next,edge.forward,false]);
        }
        for(const next of trailLinks.get(id)||[])neighbours.push(trailLatticeNeighbour(id,next,false));
      } else {
        const index=id-latticeCount;
        for(const j of trails.edges[index]){const next=j+latticeCount;neighbours.push([next,mappedTrailCost(id,next),true]);}
        for(const next of trailToLattice[index])neighbours.push(trailLatticeNeighbour(next,id,true));
      }
      for(const [next,cost,onTrail]of neighbours){
        const nextState=next*2+Number(onTrail);
        if(closed[nextState]===generation)continue;const score=g+cost+departure(wasOnTrail,onTrail);
        if(!Number.isFinite(cost)||score>=best||(seen[nextState]===generation&&score>=scores[nextState]))continue;
        seen[nextState]=generation;scores[nextState]=score;parents[nextState]=searchId;
        heap.push({id:nextState,g:score,f:score+heuristic(next)});
      }
      if (state.expanded % 4096 === 0) progress?.({ expandedNodes: state.expanded,
        ...(state.sharedBudget ? { sharedExpandedNodes: Atomics.load(state.sharedBudget, 0) } : {}), frontierNodes: heap.items.length });
    }
    if (bestNode < 0) return { status: 'no-route', message: `No route was found within the available DEM and coarse search lattice under the ${settings.maxSlopeDegrees}° ground / ${settings.maxRouteSlopeDegrees}° route-slope limits. Data gaps, mapped water or narrow passages may also disconnect the graph; this does not prove the terrain is impassable.` };
    const vertices = [];
    for (let id = bestNode; id >= 0; id = parents[id]) vertices.push({...vertex(Math.floor(id/2)),trailFromPrevious:!!(id%2)});
    vertices.reverse();
    return { status: 'ok', vertices: [start, ...vertices, {...end,trailFromPrevious:ends.trailEdges.has(Math.floor(bestNode/2))}] };
  }

  function route(request, onProgress, onLeg) {
    const state = { expanded: 0, maxExpanded:configuredMaxExpanded??MAX_EXPANDED };
    let requestAssumptions=assumptions;
    const result = (status, extra = {}) => ({ status, ...extra, assumptions:requestAssumptions, expandedNodes: state.expanded });
    try {
      const { start, end, waypoints = [] } = request ?? {};
      if (!validCoordinate(start) || !validCoordinate(end) || !Array.isArray(waypoints)
          || waypoints.length > 100 || !waypoints.every(validCoordinate)) return result('error', { message: 'Provide valid start/end coordinates and at most 100 ordered waypoints.' });
      const straightLegs=request.straightLegs===undefined?Array(waypoints.length+1).fill(false):request.straightLegs;
      if(!Array.isArray(straightLegs)||straightLegs.length!==waypoints.length+1||!Array.from(straightLegs).every(v=>typeof v==='boolean'))return result('error',{message:'Provide one explicit true/false straight-line choice for every ordered leg.'});
      const overriddenLegs=straightLegs.flatMap((enabled,index)=>enabled?[index]:[]);
      state.maxExpanded=configuredMaxExpanded??(straightLegs.every(Boolean)?0:MAX_EXPANDED);
      if (request.sharedBudget !== undefined) {
        if (typeof SharedArrayBuffer === 'undefined' || !(request.sharedBudget instanceof SharedArrayBuffer) || request.sharedBudget.byteLength !== 12) return result('error', { message: 'Invalid shared route-search budget.' });
        state.sharedBudget = new Int32Array(request.sharedBudget);
        const cap = Atomics.load(state.sharedBudget, 1), used = Atomics.load(state.sharedBudget, 0);
        if (cap < 0 || cap > MAX_EXPANDED || used < 0 || used > cap || (configuredMaxExpanded !== undefined && cap !== configuredMaxExpanded)) return result('error', { message: 'Invalid shared route-search budget.' });
        state.maxExpanded = cap;
      }
      requestAssumptions={...assumptions,maxExpandedNodes:state.maxExpanded,
        ...(overriddenLegs.length?{straightOverrides:{...assumptions.straightOverrides,legIndices:overriddenLegs}}:{})};
      const anchors = [start, ...waypoints, end].map(anchor);
      // A wet/missing-data anchor may be used only when every adjacent leg is
      // explicitly overridden. It can never become a connector for A* search.
      const uncheckedAnchor=i=>(i===0||straightLegs[i-1])&&(i===anchors.length-1||straightLegs[i]);
      for (let i = 0; i < anchors.length; i++) if (!uncheckedAnchor(i)&&sample(anchors[i].x, anchors[i].y) === null) {
        return result('outside-coverage', { message: `Required anchor ${i + 1} is outside the DEM or needs missing elevation cells.`, anchorIndex: i });
      }
      for(let i=0;i<anchors.length;i++)if(!uncheckedAnchor(i)&&water?.pointBlocked(anchors[i].coordinate)) {
        return result('blocked-water',{message:`Required anchor ${i+1} is in mapped water or on its shoreline. Move the anchor onto land; it has not been snapped automatically.`,anchorIndex:i});
      }
      for(let i=0;i<anchors.length;i++)if(!uncheckedAnchor(i)&&slopeAt(anchors[i].x,anchors[i].y)===2&&!trails.onTrail(anchors[i].coordinate)&&rawHeatAt(x0+(anchors[i].x+.5)*dx,y0+(anchors[i].y+.5)*dy)<HEATMAP_STRONG_THRESHOLD) {
        return result('blocked-slope',{message:`Required anchor ${i+1} touches ground above the ${settings.maxSlopeDegrees}° slope limit. Move the anchor or change the limit; it has not been snapped automatically.`,anchorIndex:i,maxSlopeDegrees:settings.maxSlopeDegrees});
      }
      const vertices = [], waypointIndices = [0],overrides=[];
      const metrics = { length: 0, ascent: 0, descent: 0, cost: 0,trailLength:0,trailDepartures:0,heatmapLength:0,heatmapDepartures:0,breakdown:{distance:0,ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0,leaveTrail:0,leaveHeatmap:0,heatmapCenter:0} };
      const travelSegments=[];
      const addTravel=(segments,i,mode)=>{
        const previous=segments.at(-1);
        if(previous?.mode===mode)previous.endPointIndex=i;
        else segments.push({startPointIndex:i-1,endPointIndex:i,mode});
      };
      let directLength=0;
      for (let i = 1; i < anchors.length; i++) {
        const progress = value => onProgress?.({ leg: i, legs: anchors.length - 1, maxExpandedNodes: state.maxExpanded, ...value });
        progress({ expandedNodes: state.expanded, frontierNodes: 0 });
        const straight=straightLegs[i-1];
        const leg = straight?{status:'ok',vertices:[anchors[i-1],anchors[i]]}:legRoute(anchors[i - 1], anchors[i], state, progress);
        if (leg.status !== 'ok') return result(leg.status, { message: leg.message, leg: i });
        const legVertices=!straight&&settings.smoothing?smoothTerrainRoute(leg.vertices,{evaluateEdge,interpolate,distance:(a,b)=>distance(a.coordinate,b.coordinate)}):leg.vertices;
        const startPointIndex=Math.max(0,vertices.length-1),legTravel=[];
        // Verify the final smoothed leg before exposing it. Later legs cannot
        // change its geometry or costs, and a progress tick never carries it.
        for(let j=1;j<legVertices.length;j++) {
          const a=legVertices[j-1],b=legVertices[j];
          let mode='override';
          if(straight)directLength+=distance(a.coordinate,b.coordinate);
          else {
            const edge=evaluateEdge(a,b,!!b.trailFromPrevious);
            if(!edge)return result('error',{message:'Final DEM, ground-slope or water-barrier verification failed; no route is returned.',leg:i});
            mode=b.trailFromPrevious?'trail':settings.useHeatmap&&edge.length>0&&edge.heatmapLength/edge.length>=HEATMAP_TRACE_THRESHOLD?'heatmap':'bushbash';
            metrics.length+=edge.length;metrics.ascent+=edge.ascent;metrics.descent+=edge.descent;
            metrics.cost+=edge.forward;metrics.trailLength+=edge.trailLength;metrics.heatmapLength+=edge.heatmapLength;metrics.heatmapDepartures+=edge.heatmapDepartures;
            for(const [key,value]of Object.entries(edge.breakdown))metrics.breakdown[key]+=value;
            const wasOnTrail=j===1?trails.onTrail(a.coordinate):!!a.trailFromPrevious;
            if(wasOnTrail&&!b.trailFromPrevious){metrics.trailDepartures++;metrics.breakdown.leaveTrail+=weights.leaveTrail;metrics.cost+=weights.leaveTrail;}
          }
          addTravel(travelSegments,startPointIndex+j,mode);addTravel(legTravel,j,mode);
        }
        for(let j=vertices.length?1:0;j<legVertices.length;j++)vertices.push(legVertices[j]);
        waypointIndices.push(vertices.length-1);
        const legOverrides=straight?[{legIndex:0,startPointIndex:0,endPointIndex:legVertices.length-1,lengthMetres:distance(anchors[i-1].coordinate,anchors[i].coordinate)}]:[];
        if(straight)overrides.push({...legOverrides[0],legIndex:i-1,startPointIndex,endPointIndex:vertices.length-1});
        onLeg?.(i-1,{status:'ok',points:legVertices.map(v=>[...v.coordinate]),travelSegments:legTravel,overrides:legOverrides});
      }
      if(metrics.length+directLength>MAX_ROUTE_METRES)return result('error',{message:'Review routes are limited to 500 km; no partial route is returned.'});
      return result('ok', { points: vertices.map(v => [...v.coordinate]), waypointIndices, overrides, travelSegments,
        metrics:overrides.length?{length:metrics.length+directLength,ascent:null,descent:null,cost:null}:metrics,
        ...(overrides.length?{verifiedTerrainMetrics:metrics}:{}) });
    } catch (error) {
      return result('error', { message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { route, assumptions };
}

export function createSharedRouteBudget(maxExpandedNodes = MAX_EXPANDED) {
  if (typeof SharedArrayBuffer === 'undefined' || !Number.isInteger(maxExpandedNodes) || maxExpandedNodes < 0 || maxExpandedNodes > MAX_EXPANDED) throw new Error('Invalid shared route-search budget');
  const buffer = new SharedArrayBuffer(12), view = new Int32Array(buffer);
  Atomics.store(view, 1, maxExpandedNodes);
  return buffer;
}

// Join independently verified single-leg results only after every leg succeeds.
// Each leg's trail departure state resets at its anchor, exactly as route().
export function mergeRouteLegResults(request, legs, { expandedNodes, workers = 1, assumptions } = {}) {
  const results = Array.isArray(legs) ? legs : [];
  const anchors = [request?.start, ...(Array.isArray(request?.waypoints) ? request.waypoints : []), request?.end];
  const failure = (status, message, extra = {}) => ({ status, message, ...extra, assumptions: assumptions || results.find(Boolean)?.assumptions || null,
    expandedNodes: expandedNodes ?? results.reduce((n, leg) => n + (leg?.expandedNodes || 0), 0) });
  if (!Array.isArray(legs) || legs.length !== anchors.length - 1 || anchors.length > 102 || !anchors.every(validCoordinate)) return failure('error', 'Invalid ordered leg results; no partial route is returned.');
  // A later leg may fail before earlier workers return. Report that actual
  // failure, rather than treating an unfinished earlier slot as an error.
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    if (leg && leg.status !== 'ok') {
      const anchorIndex = Number.isInteger(leg?.anchorIndex) ? i + leg.anchorIndex : undefined;
      const message = anchorIndex === undefined ? leg?.message : leg?.message?.replace(/Required anchor \d+/, `Required anchor ${anchorIndex + 1}`);
      return failure(leg?.status || 'error', message || 'A required leg failed; no partial route is returned.', { leg: i + 1,
        ...(anchorIndex === undefined ? {} : { anchorIndex }), ...(leg?.maxSlopeDegrees === undefined ? {} : { maxSlopeDegrees: leg.maxSlopeDegrees }) });
    }
  }
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    if (!leg) return failure('error', 'A required leg has not finished; no partial route is returned.');
    if (!Array.isArray(leg.points) || leg.points.length < 2 || !leg.points.every(validCoordinate)
      || !leg.points[0].every((v, k) => v === anchors[i][k]) || !leg.points.at(-1).every((v, k) => v === anchors[i + 1][k])) return failure('error', 'A routed leg did not preserve its exact anchors; no partial route is returned.');
  }
  const points = [], waypointIndices = [0], overrides = [], travelSegments = [];
  const metrics = { length: 0, ascent: 0, descent: 0, cost: 0, trailLength: 0, trailDepartures: 0, heatmapLength: 0, heatmapDepartures: 0,
    breakdown: { distance: 0, ascent: 0, descent: 0, steepGrade: 0, crossSlope: 0, gully: 0, spur: 0, leaveTrail: 0, leaveHeatmap: 0, heatmapCenter: 0 } };
  let length = 0;
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i], offset = Math.max(0, points.length - 1), verified = leg.verifiedTerrainMetrics || leg.metrics;
    if (!verified || !Number.isFinite(leg.metrics?.length) || leg.metrics.length < 0
      || ['length', 'ascent', 'descent', 'cost'].some(key => !Number.isFinite(verified[key]) || verified[key] < 0)
      || Object.keys(metrics).some(key => key !== 'breakdown' && !Number.isFinite(verified[key] ?? 0))) return failure('error', 'A routed leg has invalid metrics; no partial route is returned.');
    for (let pointIndex = points.length ? 1 : 0; pointIndex < leg.points.length; pointIndex++) points.push(leg.points[pointIndex]);
    waypointIndices.push(points.length - 1); length += leg.metrics.length;
    for (const key of Object.keys(metrics)) if (key !== 'breakdown') metrics[key] += verified[key] || 0;
    for (const [key, value] of Object.entries(verified.breakdown || {})) {
      if (!Number.isFinite(value)) return failure('error', 'A routed leg has invalid costs; no partial route is returned.');
      metrics.breakdown[key] = (metrics.breakdown[key] || 0) + value;
    }
    for (const override of leg.overrides || []) overrides.push({ ...override, legIndex: i, startPointIndex: offset + override.startPointIndex, endPointIndex: offset + override.endPointIndex });
    for (const segment of leg.travelSegments || []) {
      const current = { ...segment, startPointIndex: offset + segment.startPointIndex, endPointIndex: offset + segment.endPointIndex }, previous = travelSegments.at(-1);
      if (previous?.mode === current.mode && previous.endPointIndex === current.startPointIndex) previous.endPointIndex = current.endPointIndex;
      else travelSegments.push(current);
    }
  }
  if (length > MAX_ROUTE_METRES) return failure('error', 'Review routes are limited to 500 km; no partial route is returned.');
  const base = assumptions || legs[0].assumptions, totalExpanded = expandedNodes ?? legs.reduce((sum, leg) => sum + (leg.expandedNodes || 0), 0);
  return { status: 'ok', points, waypointIndices, overrides, travelSegments, expandedNodes: totalExpanded,
    assumptions: { ...base, straightOverrides: { ...base?.straightOverrides, legIndices: overrides.map(leg => leg.legIndex) },
      execution: { mode: 'parallel-waypoint-legs', workers, sharedSearchBudget: true } },
    metrics: overrides.length ? { length, ascent: null, descent: null, cost: null } : metrics,
    ...(overrides.length ? { verifiedTerrainMetrics: metrics } : {}) };
}
