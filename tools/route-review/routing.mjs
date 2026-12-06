import {routeStorage,DENSE_SEARCH_NODES} from './route-storage.mjs';
import {createEdgeCostCache,createNodePairKey} from './route-edge-cache.mjs';
export {SWITCHBACK_CACHE_BYTES} from './route-edge-cache.mjs';
import { distance, elevationSampler, MAX_ROUTE_METRES } from './core.mjs';
import { DEFAULT_WEIGHTS, routingSettings,routeGridPlan,waterAvoidanceCost } from './routing-config.mjs';
import { smoothTerrainRoute, smoothingHistoryGuard } from './route-smoothing.mjs';
import {createTrailGraph} from './trails.mjs';
import {createStreamCrossings,repriceStreamCrossings} from './streams.mjs';
import {heatmapTraceSamplers,HEATMAP_INPUT_COLOR,heatmapTraceThreshold,isHeatmapTrace,HEATMAP_CENTER_THRESHOLD,HEATMAP_STRONG_THRESHOLD,HEATMAP_REFERENCE_WIDTH_PIXELS} from './heatmap.mjs';
import {createHeatmapFollowing,HEAT_FOLLOWING} from './heatmap-following.mjs';
import {createHeatmapBandSampler} from './heatmap-area.mjs';
import {excludeHeatmapRoads} from './heatmap-roads.mjs';
import {heatmapStrengthCurve,heatmapStrengthVariation,HEATMAP_DROP_FREE_STRENGTH} from './heatmap-strength.mjs';
import {HeatStateFrontier,heatStateLimit} from './heat-state-index.mjs';
import {sidehillPenalty,steepGradePenalty,spurPenalty} from './cost-functions.mjs';
import { createWaterBarrier } from './water.mjs';
import {createCopernicusSampler,COPERNICUS_COST_MODEL} from './environmental-costs.mjs';

const MERCATOR = 6378137;
const EARTH = 6371008.8;
export const MAX_EXPANDED = 10000000;
export const ANCHOR_ESCAPE_LIMITS = Object.freeze({maxLengthMetres:1000,maxExpandedNodes:100000});
const EPSILON = 1e-7;
const BLOCKED_REASONS=['ground-slope','route-slope','water'];
const blockedWarning=()=>({kind:'blocked-sections',message:'Red: outside routing limits.'});
function recordViolation(violations,kind,from=0,to=1){
  violations.add(kind);
  violations.intervals?.push([from,to]);
}
function blockedMetres(intervals,length){
  intervals.sort((a,b)=>a[0]-b[0]);
  let total=0,end=0;
  for(const [from,to] of intervals){
    total+=Math.max(0,to-Math.max(from,end));
    end=Math.max(end,to);
  }
  // A touching edge may be blocked at a point (e.g. a steep DEM cell
  // corner). Preserve a nonzero cost without charging an entire coarse edge.
  return Math.max(Math.min(.01,length),total*length);
}
function addBlocked(ranges,index,legIndex,edge){
  const previous=ranges.at(-1),reasons=edge.reasons;
  if(previous?.legIndex===legIndex&&previous.endPointIndex===index-1&&previous.reasons.join()===reasons.join()){
    previous.endPointIndex=index;previous.lengthMetres+=edge.blocked;
  }else ranges.push({legIndex,startPointIndex:index-1,endPointIndex:index,reasons,lengthMetres:edge.blocked});
}

const DIRECTIONS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const EXTRA_DIRECTIONS=[];
for(const [a,b]of [[2,1],[3,1],[3,2]])for(const sx of [-1,1])for(const sy of [-1,1])EXTRA_DIRECTIONS.push([a*sx,b*sy],[b*sx,a*sy]);
const GULLY_RADIUS = 8;
const SPUR_RADII = [12,32,64];
const radians = degrees => degrees * Math.PI / 180;
const longitude = x => x / MERCATOR * 180 / Math.PI;
const latitude = y => Math.atan(Math.sinh(y / MERCATOR)) * 180 / Math.PI;
const validCoordinate = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
  && Math.abs(p[0]) <= 180 && Math.abs(p[1]) < 85.051129;
const withEnvironmentCoverage=metrics=>({...metrics,copernicusCoveragePercent:metrics.copernicusKnownLength+metrics.copernicusUnknownLength>0
  ?100*metrics.copernicusKnownLength/(metrics.copernicusKnownLength+metrics.copernicusUnknownLength):null});

class MinHeap {
  items = [];
  constructor(compare=(a,b)=>a.f-b.f){this.compare=compare;}
  push(value) {
    let i = this.items.length;
    this.items.push(value);
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      if (this.compare(this.items[parent],value)<=0) break;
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
        if (child + 1 < this.items.length && this.compare(this.items[child+1],this.items[child])<0) child++;
        if (this.compare(this.items[child],last)>=0) break;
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
  const scoringOnly=options.scoringOnly===true;
  const { width, height, nodata, transform: [x0, dx, , y0, , dy] } = grid;
  const spacing = options.latticeSpacingMetres ?? 4;
  const configuredMaxExpanded = options.maxExpandedNodes;
  const maxLatticeNodes=options.maxLatticeNodes??2000000;
  const settings=routingSettings({...options,weights:{...DEFAULT_WEIGHTS,...options.weights},smoothing:options.smoothing??true});
  const weights=Object.freeze(settings.weights);
  const maxGroundGrade=Math.tan(radians(settings.maxSlopeDegrees));
  const maxRouteGrade=Math.tan(radians(settings.maxRouteSlopeDegrees));
  const roadExclusion=settings.useHeatmap&&settings.heatmapExcludeRoads?excludeHeatmapRoads(options.heatmap,options.trails,{bufferMetres:settings.heatmapRoadBufferMetres}):null;
  const routingHeat=roadExclusion?.heat??options.heatmap;
  const heatSamples=heatmapTraceSamplers(settings.useHeatmap?routingHeat:null,{directions:weights.leaveHeatmap>0,processing:settings.heatmapProcessing});
  const heatAt=heatSamples.travel,rawHeatAt=heatSamples.raw;
  const heatBandAt=settings.useHeatmap&&settings.heatmapAreaIntegration?createHeatmapBandSampler(routingHeat,{widthMetres:settings.heatmapIntegrationWidthMetres,strengthAt:settings.heatmapProcessing==='processed'?heatAt:undefined}):null;
  const curveHeat=heatmapStrengthCurve(settings.heatmapStrengthCurve);
  const dropWeight=settings.useHeatmap&&settings.heatmapStrengthDrop?weights.heatmapDrop:0;
  const heatCenterAt=weights.heatmapCenter?heatSamples.center:()=>0;
  const heatCenter=v=>heatCenterAt(x0+(v.x+.5)*dx,y0+(v.y+.5)*dy);
  const mappedWater=!settings.useWater||options.water===undefined?null:createWaterBarrier(options.water,{bufferMeters:settings.waterBufferMeters});
  const wetAreas=settings.useIntermittentWater?options.intermittentWater:null;
  const wetlands=wetAreas?.features?.filter(f=>f.properties?.kind==='wetland')||[];
  const tidal=wetlands.length?{...wetAreas,features:wetAreas.features.filter(f=>f.properties?.kind!=='wetland')}:wetAreas;
  const intermittentWater=tidal&&(!wetlands.length||tidal.features.length)?createWaterBarrier(tidal,{bufferMeters:settings.intermittentWaterBufferMeters}):null;
  const wetland=wetlands.length?createWaterBarrier({...wetAreas,features:wetlands}):null;
  const wetlandRate=weights.intermittentWater/100;
  const streams=settings.useStreamCrossings?createStreamCrossings(options.streams):null;
  const glaciers=settings.useGlaciers&&options.glaciers!=null?createWaterBarrier(options.glaciers):null;
  let vegetation=null;
  if(settings.useVegetation) {
    if(options.vegetation==null)throw new Error('Mapped vegetation data has not loaded. Retry or turn off mapped vegetation routing.');
    try {
      vegetation=createWaterBarrier(options.vegetation);
    }catch(error){throw new Error(`Invalid mapped vegetation polygons: ${error.message}`);}
  }
  const copernicus=settings.useCopernicusWater||settings.useCopernicusVegetation||settings.useCopernicusSnow?createCopernicusSampler(options.copernicus,{estimateVegetation:settings.useCopernicusVegetation,waterBufferMeters:settings.useCopernicusWater?settings.satelliteWaterBufferMeters:0}):null;
  const project=coordinate=>[MERCATOR*radians(coordinate[0]),MERCATOR*Math.asinh(Math.tan(radians(coordinate[1])))];
  const hardMapped=mappedWater&&weights.water===100,hardIntermittent=intermittentWater&&weights.intermittentWater===100,hardSatellite=copernicus&&settings.useCopernicusWater&&weights.copernicusWater===100;
  const blockedWaterIntervals=(a,b,allowMapped=false)=>{
    const intervals=hardMapped&&!allowMapped?mappedWater.blockedIntervals(a,b):[];
    if(hardIntermittent&&!allowMapped)intervals.push(...intermittentWater.blockedIntervals(a,b));
    if(hardSatellite)intervals.push(...copernicus.waterIntervals(project(a),project(b)));
    intervals.sort((a,b)=>a[0]-b[0]);const merged=[];
    for(const interval of intervals){const previous=merged.at(-1);if(previous&&interval[0]<=previous[1]+1e-10)previous[1]=Math.max(previous[1],interval[1]);else merged.push(interval);}
    return merged;
  };
  const water=hardMapped||hardIntermittent||hardSatellite?{pointBlocked:(p,allowMapped=false)=>!!(!allowMapped&&((hardMapped&&mappedWater.pointBlocked(p))||(hardIntermittent&&intermittentWater.pointBlocked(p))))||!!(hardSatellite&&copernicus.sampleProjected(project(p)).water>0),
    segmentBlocked:(a,b,allowMapped=false)=>!!(!allowMapped&&((hardMapped&&mappedWater.segmentBlocked(a,b))||(hardIntermittent&&intermittentWater.segmentBlocked(a,b))))||!!(hardSatellite&&copernicus.waterIntervals(project(a),project(b)).length),blockedIntervals:blockedWaterIntervals}:null;
  const mappedWaterRate=waterAvoidanceCost(weights.water),intermittentWaterRate=waterAvoidanceCost(weights.intermittentWater),satelliteWaterRate=waterAvoidanceCost(weights.copernicusWater);
  const unknownCostPerMetre=Math.min(COPERNICUS_COST_MODEL.unknownMaxCostPerMetre,COPERNICUS_COST_MODEL.unknownWeightFraction*((settings.useCopernicusWater?weights.copernicusWater:0)+(settings.useCopernicusVegetation?weights.copernicusVegetation:0)+(settings.useCopernicusSnow?weights.copernicusSnow:0)));
  if (!Number.isFinite(spacing) || spacing < 1 || spacing > 200
      || (configuredMaxExpanded!==undefined&&(!Number.isInteger(configuredMaxExpanded)||configuredMaxExpanded<1||configuredMaxExpanded>MAX_EXPANDED))
      || !Number.isInteger(maxLatticeNodes)||maxLatticeNodes<16||maxLatticeNodes>2000000) {
    throw new Error('Invalid router spacing or expansion budget');
  }
  const view = new DataView(buffer);
  const validElevation = z => Number.isFinite(z) && z !== nodata;
  const read = (x, y) => view.getFloat32((y * width + x) * 4, true);
  let missingCells = scoringOnly?null:0;
  if(!scoringOnly)for (let i = 0; i < width * height; i++) if (!validElevation(view.getFloat32(i * 4, true))) missingCells++;
  const centreScale = EARTH / MERCATOR / Math.cosh((y0 + height * dy / 2) / MERCATOR);
  const following=settings.useHeatmap&&weights.leaveHeatmap>0&&heatSamples.hasHeat?createHeatmapFollowing(heatSamples,{originX:x0,originY:y0,groundScale:centreScale,gradualExit:settings.heatmapGradualExit,refundExit:settings.heatmapExitRefund}):null;
  const requestedHeatStates=options.maxHeatStates??HEAT_FOLLOWING.maxExtraStates;
  if(!Number.isInteger(requestedHeatStates)||requestedHeatStates<1||requestedHeatStates>HEAT_FOLLOWING.maxExtraStates)throw new Error('Invalid heat-following state budget');
  const gridPlan=routeGridPlan(grid,options),initialStride=gridPlan.initialStride;
  const [strideX,strideY]=scoringOnly?initialStride:gridPlan.strideCells;
  const columns = scoringOnly?[]:latticeAxis(width, strideX), rows = scoringOnly?[]:latticeAxis(height, strideY);
  const nx = columns.length, ny = rows.length, latticeCount = nx * ny;
  const trailData=options.trails&&!settings.includeRoads&&Array.isArray(options.trails.features)?{...options.trails,features:options.trails.features.filter(f=>f.properties?.kind!=='road'||f.properties?.source==='backroadstatus')}:options.trails;
  const trails=createTrailGraph(settings.useTrails?trailData:null,{toVertex:anchor,inside:p=>{const v=anchor(p);return sample(v.x,v.y)!==null;}});
  const count=latticeCount+trails.nodes.length;
  const pairKey=createNodePairKey(count);
  const maxHeatStates=heatStateLimit(count,requestedHeatStates);
  const trailLinks=new Map(),trailToLattice=[];
  if(!scoringOnly)trails.nodes.forEach((v,i)=>{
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
  const trailConnectorCosts=new Float64Array(scoringOnly?0:trails.nodes.length*8).fill(NaN);
  const trailConnectorModes=new Uint8Array(trailConnectorCosts.length);
  // Mapped line edges use a bounded FIFO memo rather than duplicating the
  // potentially large network. A miss or eviction simply reevaluates it.
  const trailEdgeCosts=new Map(),maxTrailEdgeCosts=65536;
  // Alternate switchback edges have the same terrain cost for every arrival
  // history. Keep a bounded directed memo so Strava states do not repeatedly
  // resample the same native terrain. Reverse directions are evaluated on
  // their own, preserving directional ascent/descent and sampling arithmetic.
  const switchbackCosts=scoringOnly?null:createEdgeCostCache();
  const minimumTravelMultiplier=Math.min(1,trails.nodes.length?weights.trailCost:1,heatSamples.hasHeat?weights.heatmapCost:1);
  if (!Number.isSafeInteger(count) || count*2+maxHeatStates>=2**31) throw new Error('The selected search grid exceeds the supported node index range. Choose a coarser grid.');
  const storage=routeStorage({paged:latticeCount>DENSE_SEARCH_NODES});
  const lons = columns.map(x => longitude(x0 + (x + 0.5) * dx));
  const lats = rows.map(y => latitude(y0 + (y + 0.5) * dy));
  // Eight directed costs share each native evaluation with its reverse edge.
  const edgeCosts = storage.array(Float64Array,latticeCount * 8,NaN);
  const gullies = storage.array(Float64Array,scoringOnly?0:count,NaN);
  const spurCosts = storage.array(Float64Array,scoringOnly?0:count,NaN);
  // One byte per native interpolation cell; shared by search, connectors and
  // smoothing. Zero means unchecked, 1 allowed, 2 too steep, 3 missing data.
  const sharedSlopeCells = typeof SharedArrayBuffer !== 'undefined' && options.slopeCellsBuffer instanceof SharedArrayBuffer;
  if (options.slopeCellsBuffer !== undefined && (!sharedSlopeCells || options.slopeCellsBuffer.byteLength !== width * height)) throw new Error('Invalid shared slope-cell cache');
  const slopeCells = sharedSlopeCells ? new Uint8Array(options.slopeCellsBuffer) : scoringOnly?null:new Uint8Array(width * height);
  // Recorded scoring visits a narrow line, so it needs neither the full native
  // memo nor any A* arrays. Bound its sparse cell memo independently of crop size.
  const scoredSlopeCells=scoringOnly&&!sharedSlopeCells?new Map():null;
  const slopeMemo = (key, value) => {
    if(scoredSlopeCells) {
      if(value===undefined)return scoredSlopeCells.get(key)||0;
      if(!scoredSlopeCells.has(key)&&scoredSlopeCells.size>=65536)scoredSlopeCells.delete(scoredSlopeCells.keys().next().value);
      scoredSlopeCells.set(key,value);return value;
    }
    return value === undefined ? (sharedSlopeCells ? Atomics.load(slopeCells, key) : slopeCells[key])
      : sharedSlopeCells ? Atomics.store(slopeCells, key, value) : (slopeCells[key] = value);
  };
  // Dense states distinguish mapped-trail arrival. Bounded sparse states keep
  // Strava-following history off trail. Collapsing either history by location
  // would discard valid alternatives and break A*'s departure costs.
  const baseStateCount=count*2,stateCount=scoringOnly?0:baseStateCount+(following?maxHeatStates:0);
  const scores = storage.array(Float64Array,stateCount);
  const parents = storage.array(Int32Array,stateCount);
  const seen = storage.array(Uint32Array,stateCount), closed = storage.array(Uint32Array,stateCount);
  const heatStates=following&&!scoringOnly?new HeatStateFrontier(maxHeatStates,index=>scores.get(baseStateCount+index),following.historyDominates):null;
  const heatProfiles=following?new Map():null;let heatProfileBytes=0;
  // Most lattice edges never establish following. Remember that exact
  // uncommitted transition without retaining a heap object/profile per edge.
  const heatZero=following?storage.array(Uint8Array,latticeCount*8):null;
  const searchNode=id=>id<baseStateCount?Math.floor(id/2):heatStates.nodes[id-baseStateCount];
  const searchHeat=id=>id<baseStateCount?0:heatStates.histories[id-baseStateCount];
  const searchTrail=id=>id<baseStateCount&&!!(id%2);
  function searchState(node,onTrail,heatState,score) {
    const base=node*2+Number(onTrail);
    if(onTrail||!heatState) {
      if(seen.get(base)===generation&&scores.get(base)<=score)return -2;
      if(!onTrail)heatStates?.discardDominated(node,0,score);
      return base;
    }
    if(seen.get(node*2)===generation&&scores.get(node*2)<=score&&following.historyDominates(0,heatState))return -2;
    const record=heatStates.admit(node,heatState,score);
    return record<0?record:baseStateCount+record;
  }
  let generation = 0;

  const assumptions = Object.freeze({
    version: 20,
    kind: trails.nodes.length||settings.useHeatmap?'provisional-terrain-and-trail-baseline':'provisional-terrain-only-baseline',
    algorithm: 'A* on an 8-neighbour lattice with 24 additional switchback headings near blocked edges, plus explicit mapped-trail edges and separate mapped-trail/Strava-following arrival states; admissible spherical ground-distance plus unavoidable net elevation-cost lower bound scaled by the lowest enabled travel multiplier; independent ordered waypoint legs',
    source: 'Float32 LE review DEM in EPSG:3857; original resolution and processing are recorded in case metadata; no recorded-line attraction or learned weights',
    lattice: Object.freeze({ requestedGroundMetres: spacing, strideCells: [strideX, strideY],
      approximateGroundMetres: [strideX * dx * centreScale, strideY * -dy * centreScale], nodes: count,
      adjustedForSize:strideX!==initialStride[0]||strideY!==initialStride[1],maxNodes:settings.latticeSpacingMetres===null?maxLatticeNodes:null,storage:latticeCount>DENSE_SEARCH_NODES?'paged':'dense' }),
    maxExpandedNodes: configuredMaxExpanded??MAX_EXPANDED,
    budget: configuredMaxExpanded===undefined?'Shared request cap: 10,000,000 node expansions across all terrain-routed legs; straight overrides need no search budget; no partial route on exhaustion':'Explicit shared node-expansion cap across all legs of one request; no partial route on exhaustion',
    weights,
    environment:{glaciers:{enabled:settings.useGlaciers,available:!!glaciers,polygonCount:glaciers?.polygonCount??null,costPerMetre:weights.glaciers},
      vegetation:{enabled:settings.useVegetation,available:!!vegetation,polygonCount:vegetation?.polygonCount??null,costPerMetre:weights.vegetation,provenance:settings.useVegetation&&options.vegetation?.provenance?structuredClone(options.vegetation.provenance):null,model:'Union of mapped vegetation polygons. Mangroves are handled under Tidal areas where mapped. Not verified passability.'},
      copernicus:{waterEnabled:settings.useCopernicusWater,vegetationEnabled:settings.useCopernicusVegetation,snowEnabled:settings.useCopernicusSnow,snowCostPerMetre:weights.copernicusSnow,
        waterBufferMeters:settings.satelliteWaterBufferMeters,bufferModel:'Nearest classified water-pixel strength expanded by Euclidean pixel-centre distance, corrected to ground metres per row; retained imagery grid resolution. Current SCL snow/ice pixels are excluded; mapped glacier outlines do not suppress source water or margins. Cloud targets can have a nearby-water margin and retain their separate unknown cost.',
        available:!!(copernicus?.validPixels||copernicus?.snowPixels),tiles:copernicus?.tileCount??0,validPixels:copernicus?.validPixels??0,snowPixels:copernicus?.snowPixels??0,unknownPixels:copernicus?.unknownPixels??0,
        provenance:copernicus?.provenance??null,model:COPERNICUS_COST_MODEL,unknownCostPerMetre,
        unknown:'Supported cloud, cloud-shadow or terrain-shadow gaps use a surrounding-area vegetation estimate instead of the vegetation unknown cost. Water and snow are still unobserved; unsupported gaps remain unknown. half of the enabled satellite weights, capped together at 2 per metre, is charged separately; the vegetation share receives the same trail/Strava reduction as known vegetation. SCL11 snow/ice has no spectral water, vegetation or unknown penalty. Ice cost is distance × max(mapped glacier weight × mapped ice flag, satellite snow weight × satellite ice flag); enabled flags are binary. Snow/ice includes seasonal snow.'},
      costs:'Water below 100% costs signal × metres × 100 × p/(100-p); at 100% it blocks ordinary edges. Vegetation costs on mapped trails and included roads retain the selected percentage; Strava additionally multiplies them by 1-strength. Water and ice costs are not discounted; overlapping ice detections pay their higher weight once. Polygon and pixel boundaries are checked during routing, smoothing and recorded scoring.'},
    costFormula: 'Leaving a mapped trail adds leaveTrail once per departure. A Strava exit adds leaveHeatmap only after roughly 24 m of longitudinal progress within about 4 m of a local trace centre with eligible heat (v19 at least 0.1; v20 any positive intensity). Fixed spatial progress bins preserve short-edge continuity. By default the fixed penalty preserves roughly 8 m aligned-gap tolerance and immediate transverse exits. Gradual exit penalty instead charges leaveHeatmap × min(continuous off-trace metres / 50,1), in any direction, retaining partial charges on rejoining. Optional refund on rejoining cancels sub-50 m excursions; its nonnegative search costs are deferred until completion or the endpoint. Starts, required waypoints and mapped-trail edges reset commitment. heatmapDepartures counts completed exits, while partial charges are included in breakdown.leaveHeatmap. Strava centre preference adds heatmapCenter times the integral of transverse distance beyond a 5 m free corridor, divided by local trace width. Mapped trail edges pay trailCost times distance, ascent and descent; hillside, gully, spur and steep-grade penalties apply only off trail. Optional road exclusion masks all Strava evidence within the configured ground-metre road buffer before processing, including raw slope exceptions. It uses only road-tagged lines and conservatively includes boundary pixels; it does not alter mapped-trail routing or displayed source tiles. Heat elsewhere multiplies terrain components by 1-(1-heatmapCost)*q(strength), where q is the selected linear, square-root or fourth-root curve. The curve is applied after area averaging and changes only terrain/vegetation preference; raw slope evidence, trace recognition, commitment and centre preference are unchanged. The optional strength-drop trial adds heatmapDrop times decreases beyond 10 percentage points per descending run in q(strength), sampled on an origin-anchored native half-cell profile. Flat samples preserve the allowance; a rise starts a new run and costs zero. Straight subdivisions share the same interpolated profile; rotating an edge band does not itself add a vertex fee. This adds no history states and does not charge mapped-trail edges. When area integration is enabled, travel strength is the selected Original/Processed heat average across a ground-metre band perpendicular to each edge, with triangular weights falling to zero at half the configured total width. Along-edge integration remains at native scale; empty/outside pixels stay zero. Centre and exit controls remain separate, and raw point evidence alone grants slope exceptions. Otherwise the selected processing mode supplies travel strength. In Original mode this is exactly source alpha/255. In legacy Processed mode, travel strength is at least linear alpha/255; local transverse linear-opacity mass may boost broad traces, attenuated towards the edges and capped at1. Narrow raw ridges accumulate opacity evidence over up to16 connected pixel steps in each direction; both sides need at least3 pixels of support, with transverse contrast and no inferred pixels. Components: distance*ground metres + ascent*cumulative rise + descent*cumulative fall + steepGrade*integral(max(0,abs(along-grade)-0.35)^2 ds) + crossSlope*integral(cross-slope grade^2 / 0.15 ds) + gully*integral(local gully strength ds) + spur*integral(flank penalty ds)',
    grade: 'Rise/run in ground metres; native-sampled cumulative ascent/descent; quadratic penalty beyond 35% along-grade',
    maxSlopeDegrees: settings.maxSlopeDegrees,
    maxRouteSlopeDegrees:settings.maxRouteSlopeDegrees,
    streamCrossings:{enabled:settings.useStreamCrossings,available:!!streams,segments:streams?.segmentCount??0,costPerCrossing:weights.streamCrossings,method:'Final costs count bank-to-bank crossings of mapped centre lines, including travel along a stream before changing banks. Search uses an edge-local endpoint-contact estimate; final totals reprice complete bank changes. Flow, depth and bridge clearance are not inferred.'},
    trails: {enabled:settings.useTrails,includeRoads:settings.includeRoads,backroadStatus:trails.hasBackroadRoads===true,backroadStatusLimited:trails.backroadLimited===true,vegetationRetainedPercent:settings.trailVegetationPercent,nodes:trails.nodes.length,costMultiplier:weights.trailCost,departureCost:weights.leaveTrail,gradientOverride:true,backroadExceptionScope:trails.hasBackroadRoads?'Covered road edges bypass slope and mapped-water limits, not satellite water or missing terrain':null},
    heatmap: {enabled:settings.useHeatmap,roadExclusion:{enabled:!!roadExclusion,bufferMetres:settings.heatmapRoadBufferMetres,roadSegments:roadExclusion?.roadSegments??0,excludedPixels:roadExclusion?.excludedPixels??0,boundary:'Conservative native heat pixels intersecting the buffer; at most one pixel diagonal of boundary slack',scope:'Road-tagged mapped lines only; all heat benefits, recognition and raw slope exceptions are removed before processing; displayed source tiles are unchanged'},sourceId:settings.heatmapSource,revision:settings.heatmapRevision,processing:settings.heatmapProcessing,areaIntegration:{enabled:!!heatBandAt,widthMetres:settings.heatmapIntegrationWidthMetres,kernel:'triangular',input:settings.heatmapProcessing,width:'total ground metres; half each side',integration:'exact transverse native-pixel integral; along-edge native half-cell sampling'},processingRecipe:heatSamples.recipe??(settings.heatmapProcessing==='original'?'original-alpha':'legacy-width-ridge-continuity'),costMultiplier:weights.heatmapCost,strengthCurve:settings.heatmapStrengthCurve,strengthDrop:{enabled:!!dropWeight,weight:weights.heatmapDrop,freeStrength:HEATMAP_DROP_FREE_STRENGTH,method:'10 percentage points free per descending run of transformed travel strength; plateaus retain the allowance, rises reset it',endpointSampling:'origin-anchored interpolated profile; heat-only context through the loaded raster',bandScale:'local ground metres at each sample',headingChanges:'no separate vertex fee',mappedTrails:'no drop penalty',heatmapLength:'untransformed selected travel evidence'},departureCost:weights.leaveHeatmap,centrePreference:weights.heatmapCenter,centreFreeMetres:5,traceThreshold:heatmapTraceThreshold(settings.heatmapSource),traceRequiresPositive:true,centreThreshold:HEATMAP_CENTER_THRESHOLD,strongThreshold:HEATMAP_STRONG_THRESHOLD,following:{enabled:!!following,...(following?.metadata??HEAT_FOLLOWING),maxExtraStates:maxHeatStates,gradualExit:settings.heatmapGradualExit,refundOnRejoining:settings.heatmapGradualExit&&settings.heatmapExitRefund,reset:'Each required anchor and mapped-trail edge starts uncommitted. In gradual mode an off-trace endpoint retains its partial charge.',approximation:'Initial commitment uses fixed 4 m progress boundaries along one of four local tangent axes within a 4 m centre corridor. Near-parallel crossings can count as following; uniform or ambiguous heat cannot establish commitment. Gradual-mode off-trace distance is accumulated continuously, independent of edge subdivision.'},thresholdSource:'Selected travel strength for recognition: v19 at least 0.1, v20 strictly positive. Centre-cost eligibility remains separate at 0.4642. Raw displayed alpha/255 only for slope exceptions; width never grants a slope exception.',referenceWidthPixels:HEATMAP_REFERENCE_WIDTH_PIXELS,widthMethod:'Linear opacity mass above local valley background across one transverse peak, divided by4 heat pixels; attenuated by relative peak height at the pixel; capped at1 and never below raw alpha/255. Four axes within12 pixels, sharing the centre cache. Uniform heat has no width boost.',centreMethod:'Local alpha-cubed-weighted transverse peak, bounded by valleys so adjacent switchback arms are not averaged together; no centre inferred in uniform heat. Centre contrast is separate from travel strength.',ridgeMethod:'Raw-connected narrow ridges with alpha at least8 are followed for up to16 neighbouring pixel steps in each direction. Both directions require at least3 pixels of support. With length L and a=min(local alpha, length-weighted support alpha)/255, evidence=1-(1-a)^(1+max(0,L-8)/1.5). The greater of this, width strength and raw opacity drives travel. No inferred pixel supplies evidence; slope exceptions remain raw-only.',source:`Strava ${settings.heatmapSource}/${settings.heatmapActivity}/${HEATMAP_INPUT_COLOR}; ${settings.heatmapProcessing} input; relative visual strength, not activity counts`},
    heatmapContinuity: 'Coherent thin traces allow one-pixel shoulders with travel strength tapering away from the measured centre; under-resolved traces receive no additional centre-distance penalty. Aligned gaps up to 16 native heat pixels (roughly 34 m in Queensland) require raw support and continuing trace at both ends; inferred pixels cannot anchor another gap. Strong-heat slope exceptions use raw pixels only. This sampling support is separate from the selected fixed or gradual departure model.',
    slopeLimit: 'Hard maximum ground slope in degrees, independent of travel direction. Every touched native bilinear interpolation cell must have its maximum gradient at or below the limit. Cell-corner maxima and conservative ground scale prevent narrow cliffs or diagonal travel being averaged away. Applies to anchors, connectors, search and smoothing; mapped trail edges, strong heat (at least 94.73% displayed opacity) and explicit straight-line overrides bypass it.',
    crossSlope: 'Cost per metre = weight × perpendicular grade squared / 0.15; matches the former linear penalty at 15% grade. Native neighbouring cells use centred differences where available, otherwise one-sided differences within coverage',
    gully: 'Maximum positive min(opposing bank elevations)-centre elevation, divided by an 8 m radius, over four axes; only valid opposing samples count; a local concavity proxy, not mapped hydrology',
    gullyRadiusMetres: GULLY_RADIUS,
    spur: 'Flank penalty min(1,slope/0.15)/(1+crestStrength/0.08); crestStrength is the largest positive min(centre-left,centre-right)/radius perpendicular to the 8 m terrain gradient, at radii 12,32,64 m. Unknown gradient uses an undiscounted penalty of1, not a flat-ground assumption. This is a local crest proxy, not a mapped ridge network or recorded-GPX attraction.',
    spurRadiiMetres:SPUR_RADII,
    smoothing:settings.smoothing&&settings.smoothingStrength>0?`Mapped trail and included road geometry is preserved. Off-trail runs refine short grid-step spans and use six bounded averaging passes at ${settings.smoothingStrength}% strength, at most ${4*settings.smoothingStrength/100} ground m displacement; exact anchors and junctions retained; every changed segment respects coverage, selected slope/water limits and weighted cost; trace continuity and full downstream exit costs are retained.`:'Disabled; raw lattice route.',
    validation: 'Every lattice edge and exact-anchor connector samples at at most half the smaller native pixel spacing; complete elevation support is mandatory, including diagonal corners. Hard water and slope restrictions apply except on explicitly marked, locally searched anchor-escape connectors.',
    anchors: 'Exact start, end and required waypoints in supplied order; no straight-line fallback. A water/ground-slope blocked anchor gets a bounded shortest-distance lattice connector to valid terrain, with warnings and marked ranges; each restriction resumes after its initial exit. Explicit user-selected straight legs bypass search and checks only between their two anchors.',
    anchorEscapes:{...ANCHOR_ESCAPE_LIMITS,objective:'Shortest ground-distance path on the available lattice to an unblocked lattice node; no destination-dependent lake shortcut, no missing-elevation exception. Connector geometry is retained unsmoothed and rechecked. Trail/Strava following history resets at its junction with ordinary routing.'},
    nativeMissingCells: missingCells,
    waterBufferMeters:settings.waterBufferMeters,
    intermittentWater:{enabled:settings.useIntermittentWater&&!!(intermittentWater||wetland),requestedEnabled:settings.useIntermittentWater,available:!!(intermittentWater||wetland),wetlandCostPerMetre:wetland?wetlandRate:0,wetlandPolygonCount:wetland?.polygonCount??0,avoidancePercent:weights.intermittentWater,bufferMeters:settings.intermittentWaterBufferMeters,polygonCount:(intermittentWater?.polygonCount??0)+(wetland?.polygonCount??0),hardExcluded:!!hardIntermittent,formula:'Tidal or intermittent water: 100% blocks crossings; below 100%, cost is metres × 100 × p/(100-p). Wetland and bog: metres × p/100, never a hard block. Mapped trails or included roads bypass both; Strava does not.'},
    water: !settings.useWater?'Mapped-water avoidance is disabled.':mappedWater?`Mapped water: ${weights.water}% avoidance across ${mappedWater.polygonCount} polygon parts and a ${settings.waterBufferMeters} m margin. ${hardMapped?'Mapped trails and included roads bypass this layer; crossing conditions are unverified.':'Cost = metres in water or margin × 100 × p/(100-p), except while following a mapped trail or included road.'} Satellite water uses the same curve and blocks at 100%. Blocked anchors may use marked local exits, without re-entering water. Explicit straight overrides apply only to selected legs.`:'Water polygons were not supplied for this case; no mapped-water exclusion is available.',
    straightOverrides: Object.freeze({legIndices:[],validation:'Explicit straight legs are user-directed geometry, not searched or terrain/water-verified. Their cost and gain/loss are excluded from verified terrain metrics.'}),
    approximation: 'Coarse lattice can miss narrow passages or better routes; native DEM noise can inflate climb cost; incomplete gully stencils omit unavailable bank pairs; crest preference requires coverage on both flanks and can miss or misclassify terrain forms',
    limitations: 'Satellite indices are dated land-cover proxies, not verified vegetation passability or water depth. Glacier outlines do not establish glacier safety. No verified cliff passability, water flow, land access or safety model; not a safe-route or continuous-terrain optimality claim',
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
    if(v.id>=0&&!Number.isNaN(spurCosts.get(v.id)))return spurCosts.get(v.id);
    const z=sample(v.x,v.y);
    if(z===null)return 0;
    const scale=EARTH/MERCATOR/Math.cosh((y0+(v.y+0.5)*dy)/MERCATOR);
    const px=dx*scale,py=-dy*scale,r=8;
    const west=sample(v.x-r/px,v.y),east=sample(v.x+r/px,v.y);
    const north=sample(v.x,v.y-r/py),south=sample(v.x,v.y+r/py);
    if((west===null&&east===null)||(north===null&&south===null)) {
      if(v.id>=0)spurCosts.set(v.id,1);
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
    const cost=spurPenalty(slope,crest);
    if(v.id>=0)spurCosts.set(v.id,cost);
    return cost;
  }

  function gully(v) {
    if (v.id >= 0 && !Number.isNaN(gullies.get(v.id))) return gullies.get(v.id);
    const z = sample(v.x, v.y);
    if (z === null) return 0;
    const scale = EARTH / MERCATOR / Math.cosh((y0 + (v.y + 0.5) * dy) / MERCATOR);
    const rx = GULLY_RADIUS / (dx * scale), ry = GULLY_RADIUS / (-dy * scale);
    let strength = 0;
    for (const [ux, uy] of [[1, 0], [0, 1], [Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]]) {
      const a = sample(v.x + ux * rx, v.y + uy * ry), b = sample(v.x - ux * rx, v.y - uy * ry);
      if (a !== null && b !== null) strength = Math.max(strength, (Math.min(a, b) - z) / GULLY_RADIUS);
    }
    if (v.id >= 0) gullies.set(v.id,strength);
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

  function supportsPassable(a, b, onTrail=false, violations) {
    const allowed=(x,y,from,to)=>{
      const slope=slopeAt(x,y);
      if(slope===1||(slope===2&&(onTrail||rawHeatAt(x0+(x+.5)*dx,y0+(y+.5)*dy)>=HEATMAP_STRONG_THRESHOLD)))return true;
      if(slope===2&&violations){recordViolation(violations,'ground-slope',from,to);return true;}
      return false;
    };
    const breaks = [0, 1];
    for (const axis of ['x', 'y']) {
      const delta = b[axis] - a[axis];
      if (Math.abs(delta) < 1e-12) continue;
      const low = Math.min(a[axis], b[axis]), high = Math.max(a[axis], b[axis]);
      for (let cell = Math.floor(low) + 1; cell < high; cell++) breaks.push((cell - a[axis]) / delta);
    }
    breaks.sort((a, b) => a - b);
    for(const t of breaks)if(!allowed(a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,t,t))return false;
    for (let i = 1; i < breaks.length; i++) {
      if (breaks[i] - breaks[i - 1] <= 1e-12) continue;
      const t = (breaks[i] + breaks[i - 1]) / 2;
      if (!allowed(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t,breaks[i-1],breaks[i])) return false;
    }
    return true;
  }

  // Line strength is constant inside each native heatmap pixel. Split there
  // for vegetation overlap; area integration also needs bounded along-edge steps.
  function vegetationTravel(a,b,onTrail,travelAt,steps) {
    const retained=onTrail?settings.trailVegetationPercent/100:1;
    if(!retained||!settings.useHeatmap||(!vegetation&&!settings.useCopernicusVegetation))return {cuts:[],factor:()=>retained};
    const pixel=2*Math.PI*MERCATOR/(2**15*512),half=Math.PI*MERCATOR;
    const from=[x0+(a.x+.5)*dx,y0+(a.y+.5)*dy],to=[x0+(b.x+.5)*dx,y0+(b.y+.5)*dy],cuts=[];
    for(let axis=0;axis<2;axis++) {
      const first=(from[axis]+half)/pixel,last=(to[axis]+half)/pixel,delta=last-first;
      if(!delta)continue;
      if(Math.abs(delta)>65536)throw new Error('Vegetation segment exceeds the bounded heatmap traversal');
      for(let edge=Math.floor(Math.min(first,last))+1;edge<Math.max(first,last);edge++)cuts.push((edge-first)/delta);
    }
    // Area strength varies continuously as the transverse band moves. Bound
    // vegetation integration along the path as tightly as terrain costs.
    if(heatBandAt)for(let i=1;i<steps;i++)cuts.push(i/steps);
    return {cuts,factor:t=>retained*(1-travelAt(from[0]+(to[0]-from[0])*t,from[1]+(to[1]-from[1])*t))};
  }

  function evaluateEdge(a, b, onTrail=false, violations) {
    // Only the enabled mapped lines grant an exception to mapped water and
    // tidal areas. Approach edges, Strava and satellite water are unchanged.
    const backroad=onTrail&&backroadConnector(a,b);
    const mappedCrossing=onTrail&&(
      ((hardMapped||mappedWaterRate>0)&&mappedWater?.segmentBlocked(a.coordinate,b.coordinate))
      ||((hardIntermittent||intermittentWaterRate>0)&&intermittentWater?.segmentBlocked(a.coordinate,b.coordinate))
      ||(wetlandRate>0&&wetland?.segmentBlocked(a.coordinate,b.coordinate))
    )&&(backroad||trailConnector(a,b,true));
    if(water?.segmentBlocked(a.coordinate,b.coordinate,mappedCrossing)) {
      if(!violations)return null;
      violations.add('water');
      if(violations.intervals)violations.intervals.push(...blockedWaterIntervals(a.coordinate,b.coordinate,mappedCrossing));
    }
    let previousZ = sample(a.x, a.y);
    const slopeExempt=onTrail&&(!trails.hasBackroadRoads||backroad||trailConnector(a,b,true));
    if (previousZ === null || sample(b.x, b.y) === null || !supportsPassable(a, b,slopeExempt,violations)) return null;
    const length = distance(a.coordinate, b.coordinate);
    if (length < 1e-9) return { forward: 0, reverse: 0, length: 0, ascent: 0, descent: 0, maxGrade:0,maxGully:0,breakdown:{streamCrossings:0,water:0,intermittentWater:0,distance:0,ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0,leaveHeatmap:0,heatmapDrop:0,glaciers:0,vegetation:0,copernicusWater:0,copernicusVegetation:0,copernicusSnow:0,copernicusUnknown:0},trailLength:0,heatmapLength:0,heatmapDepartures:0,streamCrossings:0,intermittentWaterLength:0,glacierLength:0,vegetationLength:0,copernicusKnownLength:0,copernicusUnknownLength:0,copernicusSnowLength:0 };
    const px = (b.x - a.x) * dx, py = (b.y - a.y) * dy;
    const projected = Math.hypot(px, py), scale = length / projected;
    const east = px / projected, north = py / projected;
    const travelAt=heatBandAt?(x,y)=>heatBandAt(x,y,east,north,scale):heatAt;
    const costTravelAt=settings.heatmapStrengthCurve==='linear'?travelAt:(x,y)=>curveHeat(travelAt(x,y));
    const heatStrengthAt=v=>costTravelAt(x0+(v.x+.5)*dx,y0+(v.y+.5)*dy);
    const heatPixel=settings.useHeatmap?2*Math.PI*MERCATOR/(2**15*512):Infinity;
    const steps = Math.max(1, Math.ceil(projected / (0.5 * Math.min(dx, -dy,heatPixel))));
    const ds = length / steps;
    let ascent = 0, descent = 0, steep = 0, cross = 0,maxGrade=0,paidLength=0,paidAscent=0,paidDescent=0,heatmapLength=0;
    let previousBandStrength=heatBandAt?travelAt(x0+(a.x+.5)*dx,y0+(a.y+.5)*dy):0;
    let previousCross = onTrail?0:sidehillPenalty(crossSlope(a.x, a.y, east, north, scale));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      const z = sample(x, y);
      if (z === null) return null;
      const change = z - previousZ, grade = Math.abs(change) / ds;
      const strength=travelAt(x0+(x+.5)*dx,y0+(y+.5)*dy);
      const previousStrength=heatBandAt?previousBandStrength:heatAt(x0+(a.x+(b.x-a.x)*(i-1)/steps+.5)*dx,y0+(a.y+(b.y-a.y)*(i-1)/steps+.5)*dy);
      previousBandStrength=strength;
      const rawStrength=rawHeatAt(x0+(x+.5)*dx,y0+(y+.5)*dy);
      const previousRawStrength=rawHeatAt(x0+(a.x+(b.x-a.x)*(i-1)/steps+.5)*dx,y0+(a.y+(b.y-a.y)*(i-1)/steps+.5)*dy);
      if(!slopeExempt&&Math.min(rawStrength,previousRawStrength)<HEATMAP_STRONG_THRESHOLD&&grade>maxRouteGrade*(1+1e-7)) {
        if(!violations)return null;
        recordViolation(violations,'route-slope',(i-1)/steps,t);
      }
      const factor=onTrail?weights.trailCost:1-(1-weights.heatmapCost)*(curveHeat(strength)+curveHeat(previousStrength))/2;
      paidLength+=ds*factor;paidAscent+=Math.max(0,change)*factor;paidDescent+=Math.max(0,-change)*factor;
      heatmapLength+=ds*(strength+previousStrength)/2;
      maxGrade=Math.max(maxGrade,grade);
      ascent += Math.max(0, change);
      descent += Math.max(0, -change);
      if(!onTrail)steep += factor * ds * steepGradePenalty(grade);
      const currentCross = onTrail?0:sidehillPenalty(crossSlope(x, y, east, north, scale));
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
    const glacierLength=glaciers?length*glaciers.segmentFraction(a.coordinate,b.coordinate):0;
    const waterLength=mappedWater&&mappedWaterRate&&!mappedCrossing?length*mappedWater.blockedIntervals(a.coordinate,b.coordinate).reduce((sum,[from,to])=>sum+to-from,0):0;
    const tidalIntervals=intermittentWater?.blockedIntervals(a.coordinate,b.coordinate)||[];
    const tidalLength=length*tidalIntervals.reduce((sum,[from,to])=>sum+to-from,0);
    // Two overlapping polygons must not pay both the hard/steep tidal
    // setting and the ordinary wetland rate. Each barrier returns a union.
    const wetlandLength=wetland?length*wetland.blockedIntervals(a.coordinate,b.coordinate).reduce((sum,[a,b])=>{
      const overlap=tidalIntervals.reduce((n,[c,d])=>n+Math.max(0,Math.min(b,d)-Math.max(a,c)),0);
      return sum+Math.max(0,b-a-overlap);
    },0):0;
    const intermittentWaterLength=tidalLength+wetlandLength;
    const vegetationIntervals=vegetation?.blockedIntervals(a.coordinate,b.coordinate,{includeBuffer:false})||[];
    const vegetationLength=length*vegetationIntervals.reduce((sum,[from,to])=>sum+to-from,0);
    const vegetationTravelCost=vegetationTravel(a,b,onTrail,costTravelAt,steps);
    let paidVegetationLength=0;
    if(vegetationLength) {
      const cuts=[0,...vegetationTravelCost.cuts,1].sort((a,b)=>a-b);
      let interval=0;
      for(let i=1;i<cuts.length;i++) {
        const from=cuts[i-1],to=cuts[i];if(to<=from)continue;
        while(interval<vegetationIntervals.length&&vegetationIntervals[interval][1]<=from)interval++;
        const factor=vegetationTravelCost.factor((from+to)/2);
        for(let j=interval;j<vegetationIntervals.length&&vegetationIntervals[j][0]<to;j++)paidVegetationLength+=length*Math.max(0,Math.min(to,vegetationIntervals[j][1])-Math.max(from,vegetationIntervals[j][0]))*factor;
      }
    }
    const unknownCost=(factor,vegetationEstimated)=>Math.min(COPERNICUS_COST_MODEL.unknownMaxCostPerMetre,COPERNICUS_COST_MODEL.unknownWeightFraction*((settings.useCopernicusWater?weights.copernicusWater:0)+(settings.useCopernicusSnow?weights.copernicusSnow:0)+(settings.useCopernicusVegetation&&!vegetationEstimated?weights.copernicusVegetation*factor:0)));
    const environment=copernicus?.segment([x0+(a.x+.5)*dx,y0+(a.y+.5)*dy],[x0+(b.x+.5)*dx,y0+(b.y+.5)*dy],
      undefined,
      {extraCuts:vegetationTravelCost.cuts,vegetationFactor:vegetationTravelCost.factor,unknownCost,
        snowOverlap:settings.useGlaciers&&settings.useCopernicusSnow&&glaciers?(from,to)=>glaciers.segmentFraction(interpolate(a,b,from).coordinate,interpolate(a,b,to).coordinate):undefined});
    const copernicusKnownLength=length*(environment?.known??0),copernicusUnknownLength=length*(environment?.unknown??0),copernicusSnowLength=length*(environment?.snow??0);
    // Binary ice detections combine only in cost, never in the displayed masks.
    // Attribute overlap to its higher-cost source (mapped wins equal weights).
    const iceOverlapLength=length*(environment?.snowOverlap??0);
    const mappedIceCost=settings.useGlaciers?weights.glaciers*Math.max(0,glacierLength-(weights.copernicusSnow>weights.glaciers?iceOverlapLength:0)):0;
    const satelliteIceCost=settings.useCopernicusSnow?weights.copernicusSnow*Math.max(0,copernicusSnowLength-(weights.glaciers>=weights.copernicusSnow?iceOverlapLength:0)):0;
    const streamCrossings=streams?.count(a.coordinate,b.coordinate)??0;
    const variation=dropWeight&&!onTrail?heatmapStrengthVariation(
      [x0+(a.x+.5)*dx,y0+(a.y+.5)*dy],[x0+(b.x+.5)*dx,y0+(b.y+.5)*dy],
      {spacing:.5*Math.min(dx,-dy,heatPixel),origin:[x0,y0],
        maxContextSamples:routingHeat?Math.ceil((Math.hypot(routingHeat.columns,routingHeat.rows)*routingHeat.tileSize*heatPixel+2*settings.heatmapIntegrationWidthMetres*Math.cosh(y0/MERCATOR)*MERCATOR/EARTH)/(.5*Math.min(dx,-dy,heatPixel)))+4:1,
        sample:(x,y,east,north)=>curveHeat(heatBandAt?heatBandAt(x,y,east,north,EARTH/MERCATOR/Math.cosh(y/MERCATOR)):heatAt(x,y))}):null;
    const forwardDrop=dropWeight*(variation?.forward??0),reverseDrop=dropWeight*(variation?.reverse??0);
    const breakdown={heatmapDrop:forwardDrop,streamCrossings:weights.streamCrossings*streamCrossings,distance:weights.distance*paidLength,ascent:weights.ascent*paidAscent,descent:weights.descent*paidDescent,
      steepGrade:weights.steepGrade*steep,crossSlope:weights.crossSlope*cross,gully:weights.gully*gullyIntegral,spur:weights.spur*spurIntegral,leaveHeatmap:0,heatmapCenter:weights.heatmapCenter*centerIntegral,
      water:mappedWaterRate*waterLength,intermittentWater:mappedCrossing?0:intermittentWaterRate*tidalLength+wetlandRate*wetlandLength,glaciers:mappedIceCost,vegetation:weights.vegetation*paidVegetationLength,copernicusWater:settings.useCopernicusWater?satelliteWaterRate*length*(environment?.water??0):0,
      copernicusVegetation:settings.useCopernicusVegetation?weights.copernicusVegetation*length*(environment?.vegetation??0):0,copernicusSnow:satelliteIceCost,copernicusUnknown:length*(environment?.unknownCost??unknownCostPerMetre*(environment?.unknown??0))};
    const forward=Object.values(breakdown).reduce((a,b)=>a+b,0);
    return {forward,reverse:forward-breakdown.ascent-breakdown.descent+weights.ascent*paidDescent+weights.descent*paidAscent-forwardDrop+reverseDrop,
      length,ascent,descent,maxGrade,maxGully,breakdown,trailLength:onTrail?length:0,heatmapLength,heatmapDepartures:0,streamCrossings,intermittentWaterLength,glacierLength,vegetationLength,copernicusKnownLength,copernicusUnknownLength,copernicusSnowLength};
  }

  function neighbourCost(id, next, direction) {
    const key = id * 8 + direction;
    if (Number.isNaN(edgeCosts.get(key))) {
      const edge = evaluateEdge(vertex(id), vertex(next));
      edgeCosts.set(key,edge ? edge.forward : Infinity);
      edgeCosts.set(next * 8 + (direction + 4) % 8,edge ? edge.reverse : Infinity);
    }
    return edgeCosts.get(key);
  }

  function backroadConnector(a,b){
    if(!trails.hasBackroadRoads)return false;
    const from=a.id-latticeCount,to=b.id-latticeCount;
    // Graph hops are exactly provider edges. Anchor/projection connectors
    // need an unbroken, aligned chain of those edges instead of proximity.
    if(from>=0&&to>=0&&trails.edges[from]?.has(to))return trails.edgeBackroad(from,to);
    return trails.backroadCovers(a.coordinate,b.coordinate);
  }
  function trailConnector(a,b,verifiedOnly=false) {
    if(a.id>=latticeCount&&b.id>=latticeCount&&trails.edges[a.id-latticeCount]?.has(b.id-latticeCount))
      return !verifiedOnly||trails.edgeVerified(a.id-latticeCount,b.id-latticeCount);
    if(!verifiedOnly&&backroadConnector(a,b))return true;
    const basemapOnly=verifiedOnly||trails.hasBackroadRoads;
    if(!trails.nodes.length||!trails.onTrail(a.coordinate,.25,basemapOnly)||!trails.onTrail(b.coordinate,.25,basemapOnly))return false;
    const steps=Math.max(1,Math.ceil(distance(a.coordinate,b.coordinate)));
    for(let i=1;i<steps;i++)if(!trails.onTrail(interpolate(a,b,i/steps).coordinate,.25,basemapOnly))return false;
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
    const key=pairKey(id,next);
    if(trailEdgeCosts.has(key))return trailEdgeCosts.get(key);
    const edge=evaluateEdge(vertex(id),vertex(next),true),cost=edge?edge.forward:Infinity;
    if(trailEdgeCosts.size>=maxTrailEdgeCosts)trailEdgeCosts.delete(trailEdgeCosts.keys().next().value);
    trailEdgeCosts.set(key,cost);return cost;
  }
  function switchbackCost(id,next,direction) {
    const key=id*EXTRA_DIRECTIONS.length+direction,cached=switchbackCosts.get(key);
    if(cached!==undefined)return cached;
    const edge=evaluateEdge(vertex(id),vertex(next)),cost=edge?edge.forward:Infinity;
    switchbackCosts.set(key,cost);return cost;
  }
  const terminalHeatCharge=state=>following?.terminalCharge(state)||0;
  const addPendingExit=(metrics,state)=>{const charge=weights.leaveHeatmap*terminalHeatCharge(state);metrics.cost+=charge;metrics.breakdown.leaveHeatmap+=charge;};
  const noHeatTransition=Object.freeze({state:0,charge:0,departures:0}),heatTransitionResult={};
  function heatTransition(state,a,b,onTrail=false,flagKey) {
    if(!following||onTrail)return noHeatTransition;
    const projected=v=>[x0+(v.x+.5)*dx,y0+(v.y+.5)*dy];
    let profile,reverse=false;
    if(a.id>=0&&b.id>=0) {
      reverse=a.id>b.id;const key=pairKey(Math.min(a.id,b.id),Math.max(a.id,b.id));
      profile=heatProfiles.get(key);
      if(!profile) {
        profile=following.profile(projected(reverse?b:a),projected(reverse?a:b));
        let canAdvance=false;for(let i=1;i<profile.length;i+=following.profileStride)if(profile[i]>0&&profile[i]<5&&profile[i+profile[i]]){canAdvance=true;break;}
        if(!canAdvance&&flagKey!==undefined) {
          heatZero.set(flagKey,1);heatZero.set(b.id*8+(flagKey%8+4)%8,1);
        }
        if(state||canAdvance) {
          while(heatProfiles.size>=65536||heatProfileBytes+profile.byteLength>8*1024**2) {
            const oldest=heatProfiles.keys().next().value;if(oldest===undefined)break;
            heatProfileBytes-=heatProfiles.get(oldest).byteLength;heatProfiles.delete(oldest);
          }
          if(profile.byteLength<=8*1024**2){heatProfiles.set(key,profile);heatProfileBytes+=profile.byteLength;}
        }
      }
    }else profile=following.profile(projected(a),projected(b));
    const result=following.advance(state,profile,reverse,heatTransitionResult);
    if(!state&&!result.state&&!result.charge&&flagKey!==undefined)heatZero.set(flagKey,1);
    return result;
  }
  function heatExitCharge(vertices) {
    let state=0,count=0;
    for(let i=1;i<vertices.length;i++) {
      const value=heatTransition(state,vertices[i-1],vertices[i],!!vertices[i].trailFromPrevious);
      state=value.state;count+=value.charge;
    }
    return count+terminalHeatCharge(state);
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

  const followsTrailPoint=p=>trails.onTrail(p,.25,true)||(trails.hasBackroadRoads&&trails.onBackroad(p));
  function anchorRestrictions(v) {
    const backroad=trails.hasBackroadRoads&&trails.onBackroad(v.coordinate);
    const ground=slopeAt(v.x,v.y)===2&&!backroad&&!trails.onTrail(v.coordinate,.25,true)&&rawHeatAt(x0+(v.x+.5)*dx,y0+(v.y+.5)*dy)<HEATMAP_STRONG_THRESHOLD;
    return Number(!!water?.pointBlocked(v.coordinate,backroad))|(ground?2:0);
  }
  function anchorRestrictionDescription(v,reason) {
    const descriptions=[],p=project(v.coordinate);
    for(const [enabled,barrier,label]of [[hardMapped,mappedWater,'mapped water'],[hardIntermittent,intermittentWater,'mapped intermittent water']]) {
      if(!enabled)continue;
      const sample=barrier.sampleProjected(p);
      if(sample.water)descriptions.push(`a ${label} polygon`);
      else if(sample.margin)descriptions.push(`the ${barrier.bufferMeters} m clearance around ${label}`);
    }
    if(hardSatellite&&copernicus.sampleProjected(p).water>0)descriptions.push('the satellite water exclusion');
    if(reason&2)descriptions.push('ground above the slope limit');
    return descriptions.join(' and ');
  }
  function escapeStep(a,b,active) {
    const onTrail=trailConnector(a,b),violations=new Set();
    if(sample(a.x,a.y)===null||sample(b.x,b.y)===null||!supportsPassable(a,b,onTrail,violations))return null;
    let next=active;
    if(water) {
      if(active&1) {
        const intervals=water.blockedIntervals(a.coordinate,b.coordinate);
        // A connector may leave its initial forbidden water once, never pass
        // through a land gap and enter a second lake or another shoreline.
        if(intervals.length>1||intervals[0]?.[0]>1e-9)return null;
        if(!water.pointBlocked(b.coordinate))next&=~1;
      }else if(water.segmentBlocked(a.coordinate,b.coordinate))return null;
    }
    const breaks=[0,1];
    for(const axis of ['x','y']) {
      const delta=b[axis]-a[axis];if(Math.abs(delta)<1e-12)continue;
      for(let cell=Math.floor(Math.min(a[axis],b[axis]))+1;cell<Math.max(a[axis],b[axis]);cell++)breaks.push((cell-a[axis])/delta);
    }
    breaks.sort((a,b)=>a-b);const checks=[...breaks];
    for(let i=1;i<breaks.length;i++)checks.push((breaks[i-1]+breaks[i])/2);
    checks.sort((a,b)=>a-b);let slopeExit=active&2?1:0;
    for(const t of checks) {
      const v=interpolate(a,b,t),slope=slopeAt(v.x,v.y),allowed=slope===1||(slope===2&&(onTrail||rawHeatAt(x0+(v.x+.5)*dx,y0+(v.y+.5)*dy)>=HEATMAP_STRONG_THRESHOLD));
      if(slope===3)return null;
      if(allowed){if(next&2)slopeExit=t;next&=~2;}else if(!(next&2))return null;
    }
    // Water alone never grants a slope exception. After leaving the initial
    // steep ground, the ordinary along-route grade limit applies again.
    const length=distance(a.coordinate,b.coordinate),steps=Math.max(1,Math.ceil(Math.hypot((b.x-a.x)*dx,(b.y-a.y)*dy)/(.5*Math.min(dx,-dy))));
    let previous=a,z=sample(a.x,a.y);
    for(let i=1;i<=steps;i++) {
      const v=interpolate(a,b,i/steps),nextZ=sample(v.x,v.y);if(nextZ===null)return null;
      const ds=distance(previous.coordinate,v.coordinate),strong=Math.min(rawHeatAt(x0+(previous.x+.5)*dx,y0+(previous.y+.5)*dy),rawHeatAt(x0+(v.x+.5)*dx,y0+(v.y+.5)*dy))>=HEATMAP_STRONG_THRESHOLD;
      if(ds>1e-9&&!onTrail&&!strong&&Math.abs(nextZ-z)/ds>maxRouteGrade*(1+1e-7)&&(!(active&2)||(i-1)/steps>=slopeExit+1e-10))return null;
      previous=v;z=nextZ;
    }
    return {active:next,length};
  }
  function escapeAnchor(origin,reason,state,progress) {
    const heap=new MinHeap(),best=new Map(),previous=new Map();let expanded=0;
    const add=(from,v,active,length)=>{
      const step=escapeStep(from,v,active);if(!step)return;
      const g=length+step.length;if(g>ANCHOR_ESCAPE_LIMITS.maxLengthMetres)return;
      const id=v.id*4+step.active;if(g>=(best.get(id)??Infinity))return;
      best.set(id,g);previous.set(id,from.escapeState??-1);heap.push({id,g,f:g});
    };
    const ix=lowerCell(columns,origin.x),iy=lowerCell(rows,origin.y);
    for(let y=Math.max(0,iy-1);y<=Math.min(ny-1,iy+2);y++)for(let x=Math.max(0,ix-1);x<=Math.min(nx-1,ix+2);x++)add(origin,vertex(y*nx+x),reason,0);
    while(heap.items.length&&expanded<ANCHOR_ESCAPE_LIMITS.maxExpandedNodes) {
      const {id,g}=heap.pop();if(g!==best.get(id))continue;
      if(state.sharedBudget&&Atomics.load(state.sharedBudget,2))return {status:'cancelled',message:'Obsolete anchor escape cancelled.'};
      let admitted=state.expanded<state.maxExpanded;
      if(state.sharedBudget) {
        admitted=false;let used=Atomics.load(state.sharedBudget,0);
        while(used<state.maxExpanded){const before=Atomics.compareExchange(state.sharedBudget,0,used,used+1);if(before===used){admitted=true;break;}used=before;}
      }
      if(!admitted)return {status:'budget-exceeded',message:'The shared route-search budget was reached while finding an anchor escape.'};
      state.expanded++;expanded++;
      const node=Math.floor(id/4),active=id%4,v={...vertex(node),escapeState:id};
      if(!active) {
        const vertices=[];for(let key=id;key!==-1;key=previous.get(key))vertices.push(vertex(Math.floor(key/4)));vertices.reverse();vertices.unshift(origin);
        return {status:'ok',vertices,length:g,reasonBits:reason};
      }
      const x=node%nx,y=Math.floor(node/nx);
      for(const [vx,vy]of DIRECTIONS){const tx=x+vx,ty=y+vy;if(tx>=0&&tx<nx&&ty>=0&&ty<ny)add(v,vertex(ty*nx+tx),active,g);}
      if(expanded%4096===0)progress?.({expandedNodes:state.expanded,frontierNodes:heap.items.length,phase:'anchor-escape'});
    }
    return {status:reason&1?'blocked-water':'blocked-slope',message:`No valid anchor escape was found within ${ANCHOR_ESCAPE_LIMITS.maxLengthMetres} m and ${ANCHOR_ESCAPE_LIMITS.maxExpandedNodes.toLocaleString('en-US')} local search nodes. Move the anchor; missing elevation and other barriers were not bypassed.`};
  }

  function legRoute(start, end, state, progress,preview) {
    if (start.coordinate.every((v, i) => v === end.coordinate[i])) return { status: 'ok', vertices: [start, {...end,trailFromPrevious:followsTrailPoint(start.coordinate)}] };
    const starts = connections(start, true), ends = connections(end, false);
    if (!starts.size || !ends.size) return { status: 'no-route', message: `An anchor has no verified connection to the search lattice under the ${settings.maxSlopeDegrees}° ground / ${settings.maxRouteSlopeDegrees}° route-slope limits. Mapped water, a data gap or a passage narrower than the lattice may also prevent routing.` };
    generation = (generation + 1) >>> 0;
    if (!generation) { seen.fill(0); closed.fill(0); generation = 1; }
    heatStates?.clear();
    const heap = new MinHeap();
    const endElevation = sample(end.x, end.y);
    // Any route must cover the ground displacement and its net elevation
    // change. Their costs are separate nonnegative terms in every graph edge,
    // so their sum remains an admissible, consistent lower bound.
    const heuristic = id => {
      const v = vertex(id), delta = endElevation - sample(v.x, v.y);
      return minimumTravelMultiplier*(weights.distance*distance(v.coordinate,end.coordinate)+weights.ascent*Math.max(0,delta)+weights.descent*Math.max(0,-delta));
    };
    const startedOnTrail=followsTrailPoint(start.coordinate);
    const departure=(wasOnTrail,onTrail)=>wasOnTrail&&!onTrail?weights.leaveTrail:0;
    const recordStates=()=>{state.extraStateCount=Math.max(state.extraStateCount||0,heatStates?.size||0);};
    const memoryFailure=()=>{recordStates();return {status:'budget-exceeded',message:`The bounded ${maxHeatStates.toLocaleString('en-US')}-state Strava-following memory budget was reached. No complete route was found; try fewer heat preferences or a smaller study.`};};
    for (const [node, cost] of starts) {
      const onTrail=starts.trailEdges.has(node),heat=following&&!onTrail?heatTransition(0,start,vertex(node)):noHeatTransition;
      const g=cost+departure(startedOnTrail,onTrail)+weights.leaveHeatmap*heat.charge;
      const id=searchState(node,onTrail,heat.state,g);
      if(id===-2)continue;if(id<0)return memoryFailure();
      seen.set(id,generation);scores.set(id,g);parents.set(id,-1);
      heap.push({ id, g, f: g + heuristic(node) });
    }
    let best = Infinity, bestNode = -1;
    const now=()=>globalThis.performance?.now?.()??Date.now();
    let previewNode=-1,previewH=Infinity,lastPreviewNode=-1,lastPreview=preview?now():0,lastPreviewExpanded=state.expanded;
    function emitPreview() {
      if(!preview||previewNode===lastPreviewNode||state.expanded-lastPreviewExpanded<1024||now()-lastPreview<250)return;
      lastPreview=now();lastPreviewExpanded=state.expanded;lastPreviewNode=previewNode;
      const points=[];let id=previewNode;
      for(;id>=0&&points.length<32768;id=parents.get(id))points.push(vertex(searchNode(id)).coordinate);
      if(id>=0)return; // Never shortcut a long unfinished parent chain.
      points.push(start.coordinate);points.reverse();
      preview({points:points.map(p=>[...p]),expandedNodes:state.expanded,estimatedRemainingMetres:distance(points.at(-1),end.coordinate)});
    }
    while (heap.items.length) {
      const current = heap.pop(), { id:searchId, g } = current;
      const id=searchNode(searchId),wasOnTrail=searchTrail(searchId),heatState=searchHeat(searchId);
      if (g !== scores.get(searchId) || closed.get(searchId) === generation || (searchId>=baseStateCount&&!heatStates.live[searchId-baseStateCount])) continue;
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
      closed.set(searchId,generation);
      state.expanded++;
      if(preview) {
        const h=current.f-g;
        if(h<previewH){previewH=h;previewNode=searchId;}
        emitPreview();
      }
      const ending=following&&ends.has(id)&&!ends.trailEdges.has(id)?heatTransition(heatState,vertex(id),end):noHeatTransition;
      const finalCost=ends.has(id)?g+ends.get(id)+departure(wasOnTrail,ends.trailEdges.has(id))+weights.leaveHeatmap*(ending.charge+terminalHeatCharge(ending.state)):Infinity;
      if(finalCost<best){best=finalCost;bestNode=searchId;}
      const neighbours=[];
      if(id<latticeCount){
        const ix=id%nx,iy=Math.floor(id/nx);let blocked=false;
        for(let direction=0;direction<8;direction++){
          const [vx,vy]=DIRECTIONS[direction],x=ix+vx,y=iy+vy;
          if(x<0||x>=nx||y<0||y>=ny)continue;
          const next=y*nx+x,cost=neighbourCost(id,next,direction);if(!Number.isFinite(cost))blocked=true;
          neighbours.push([next,cost,false,id*8+direction]);
        }
        if(blocked&&settings.maxRouteSlopeDegrees<settings.maxSlopeDegrees)for(let direction=0;direction<EXTRA_DIRECTIONS.length;direction++){
          const [vx,vy]=EXTRA_DIRECTIONS[direction];
          const x=ix+vx,y=iy+vy;if(x<0||x>=nx||y<0||y>=ny)continue;
          const next=y*nx+x;if(!following&&closed.get(next*2)===generation)continue;
          const cost=switchbackCost(id,next,direction);if(Number.isFinite(cost))neighbours.push([next,cost,false]);
        }
        for(const next of trailLinks.get(id)||[])neighbours.push(trailLatticeNeighbour(id,next,false));
      } else {
        const index=id-latticeCount;
        for(const j of trails.edges[index]){const next=j+latticeCount;neighbours.push([next,mappedTrailCost(id,next),true]);}
        for(const next of trailToLattice[index])neighbours.push(trailLatticeNeighbour(next,id,true));
      }
      for(const [next,cost,onTrail,flagKey]of neighbours){
        if(!Number.isFinite(cost))continue;
        const heat=following&&!onTrail&&(heatState||flagKey===undefined||!heatZero.get(flagKey))?heatTransition(heatState,vertex(id),vertex(next),false,flagKey):noHeatTransition;
        const score=g+cost+departure(wasOnTrail,onTrail)+weights.leaveHeatmap*heat.charge;
        if(score>=best)continue;
        const estimate=score+heuristic(next);
        if(estimate>=best)continue;
        const nextState=searchState(next,onTrail,heat.state,score);if(nextState===-2)continue;if(nextState<0)return memoryFailure();
        if(closed.get(nextState)===generation||(seen.get(nextState)===generation&&score>=scores.get(nextState)))continue;
        seen.set(nextState,generation);scores.set(nextState,score);parents.set(nextState,searchId);
        heap.push({id:nextState,g:score,f:estimate});
      }
      if (state.expanded % 4096 === 0) {recordStates();progress?.({ expandedNodes: state.expanded,extraStateCount:state.extraStateCount,extraStateLimit:following?maxHeatStates:0,
        ...(state.sharedBudget ? { sharedExpandedNodes: Atomics.load(state.sharedBudget, 0) } : {}), frontierNodes: heap.items.length });}
    }
    recordStates();
    if (bestNode < 0) return { status: 'no-route', message: `No route was found within the available DEM and coarse search lattice under the ${settings.maxSlopeDegrees}° ground / ${settings.maxRouteSlopeDegrees}° route-slope limits. Data gaps, mapped water or narrow passages may also disconnect the graph; this does not prove the terrain is impassable.` };
    const vertices = [];
    for (let id = bestNode; id >= 0; id = parents.get(id)) vertices.push({...vertex(searchNode(id)),trailFromPrevious:searchTrail(id)});
    vertices.reverse();
    return { status: 'ok', vertices: [start, ...vertices, {...end,trailFromPrevious:ends.trailEdges.has(searchNode(bestNode))}],searchCost:best };
  }

  // Run only after the normal search proves disconnection. A fallback uses
  // the same terrain samples, trail exceptions and route geometry graph. The
  // primary objective is the union of restricted metres, then ordinary edge
  // cost. Strava strength still influences edge costs, but history-based
  // Strava departures are priced only on the final fallback geometry.
  function relaxedEdge(a,b,onTrail=false){
    const violations=new Set();
    violations.intervals=[];
    const edge=evaluateEdge(a,b,onTrail,violations);
    if(!edge)return null; // Never invent support across a DEM or nodata gap.
    return {...edge,blocked:violations.size?blockedMetres(violations.intervals,edge.length):0,
      reasons:BLOCKED_REASONS.filter(kind=>violations.has(kind))};
  }
  function relaxedConnections(anchorPoint,outgoing) {
    const costs=new Map(),ix=lowerCell(columns,anchorPoint.x),iy=lowerCell(rows,anchorPoint.y);
    const add=(id,onTrail)=>{
      const v=vertex(id),edge=outgoing?relaxedEdge(anchorPoint,v,onTrail):relaxedEdge(v,anchorPoint,onTrail);
      if(edge)costs.set(id,{blocked:edge.blocked,cost:edge.forward,onTrail});
    };
    for(let y=Math.max(0,iy-1);y<=Math.min(ny-1,iy+2);y++)for(let x=Math.max(0,ix-1);x<=Math.min(nx-1,ix+2);x++)add(y*nx+x,false);
    for(const {id} of trails.near(anchorPoint.coordinate,16)){
      const node=id+latticeCount;
      add(node,trailConnector(anchorPoint,vertex(node)));
    }
    return costs;
  }
  let violationScores;
  function relaxedLeg(start,end,state,progress) {
    const starts=relaxedConnections(start,true),ends=relaxedConnections(end,false);
    if(!starts.size||!ends.size)return {status:'no-route',message:'No DEM-supported path connects an anchor to the search lattice, even with routing restrictions relaxed.'};
    violationScores??=storage.array(Float64Array,baseStateCount);
    generation=(generation+1)>>>0;
    if(!generation){seen.fill(0);closed.fill(0);generation=1;}
    const lowerCost=id=>minimumTravelMultiplier*weights.distance*distance(vertex(id).coordinate,end.coordinate);
    const heap=new MinHeap((a,b)=>a.blocked-b.blocked||a.f-b.f);
    const better=(blocked,cost,oldBlocked,oldCost)=>blocked<oldBlocked||(blocked===oldBlocked&&cost<oldCost);
    let bestBlocked=Infinity,best=Infinity,bestState=-1;
    const depart=(onTrail,next)=>onTrail&&!next?weights.leaveTrail:0;
    function admit(node,onTrail,blocked,cost,parent){
      const id=node*2+Number(onTrail),f=cost+lowerCost(node);
      if(closed.get(id)===generation||!better(blocked,f,bestBlocked,best)
        ||seen.get(id)===generation&&!better(blocked,cost,violationScores.get(id),scores.get(id)))return;
      seen.set(id,generation);violationScores.set(id,blocked);scores.set(id,cost);parents.set(id,parent);
      heap.push({id,blocked,g:cost,f});
    }
    const startedOnTrail=followsTrailPoint(start.coordinate);
    for(const [node,edge] of starts)admit(node,edge.onTrail,edge.blocked,edge.cost+depart(startedOnTrail,edge.onTrail),-1);
    while(heap.items.length){
      const {id,blocked,g,f}=heap.pop();
      if(closed.get(id)===generation||g!==scores.get(id)||blocked!==violationScores.get(id))continue;
      if(!better(blocked,f,bestBlocked,best))break;
      if(state.sharedBudget&&Atomics.load(state.sharedBudget,2))return {status:'cancelled',message:'Obsolete route search cancelled.'};
      let available=state.expanded<state.maxExpanded;
      if(state.sharedBudget){
        available=false;let used=Atomics.load(state.sharedBudget,0);
        while(used<state.maxExpanded){const old=Atomics.compareExchange(state.sharedBudget,0,used,used+1);if(old===used){available=true;break;}used=old;}
      }
      if(!available)return {status:'budget-exceeded',message:'The shared search budget was reached before a DEM-supported fallback could be verified.'};
      closed.set(id,generation);state.expanded++;
      const node=Math.floor(id/2),onTrail=!!(id%2),ending=ends.get(node);
      if(ending&&better(blocked+ending.blocked,g+ending.cost+depart(onTrail,ending.onTrail),bestBlocked,best)){
        bestBlocked=blocked+ending.blocked;best=g+ending.cost+depart(onTrail,ending.onTrail);bestState=id;
      }
      const step=(next,cost,trail)=>{
        if(closed.get(next*2+Number(trail))===generation)return;
        if(Number.isFinite(cost)){admit(next,trail,blocked,g+cost+depart(onTrail,trail),id);return;}
        const edge=relaxedEdge(vertex(node),vertex(next),trail);
        if(edge)admit(next,trail,blocked+edge.blocked,g+edge.forward+depart(onTrail,trail),id);
      };
      if(node<latticeCount){
        const ix=node%nx,iy=Math.floor(node/nx);let barrier=false;
        for(let direction=0;direction<DIRECTIONS.length;direction++){
          const [vx,vy]=DIRECTIONS[direction],x=ix+vx,y=iy+vy;if(x<0||x>=nx||y<0||y>=ny)continue;
          const next=y*nx+x,cost=neighbourCost(node,next,direction);
          if(!Number.isFinite(cost))barrier=true;
          step(next,cost,false);
        }
        if(barrier&&settings.maxRouteSlopeDegrees<settings.maxSlopeDegrees)for(let direction=0;direction<EXTRA_DIRECTIONS.length;direction++){
          const [vx,vy]=EXTRA_DIRECTIONS[direction],x=ix+vx,y=iy+vy;if(x<0||x>=nx||y<0||y>=ny)continue;
          const next=y*nx+x;if(closed.get(next*2)===generation)continue;
          step(next,switchbackCost(node,next,direction),false);
        }
        for(const next of trailLinks.get(node)||[])step(...trailLatticeNeighbour(node,next,false));
      }else{
        const index=node-latticeCount;
        for(const next of trails.edges[index])step(next+latticeCount,mappedTrailCost(node,next+latticeCount),true);
        for(const next of trailToLattice[index])step(...trailLatticeNeighbour(next,node,true));
      }
      if(state.expanded%4096===0)progress?.({expandedNodes:state.expanded,frontierNodes:heap.items.length,phase:'constraint-fallback',
        ...(state.sharedBudget?{sharedExpandedNodes:Atomics.load(state.sharedBudget,0)}:{})});
    }
    if(bestState<0)return {status:'no-route',message:'No connected route exists within the available DEM and search lattice, even with routing restrictions relaxed.'};
    const vertices=[];
    for(let id=bestState;id>=0;id=parents.get(id))vertices.push({...vertex(Math.floor(id/2)),trailFromPrevious:!!(id%2)});
    vertices.reverse();
    return {status:'ok',relaxed:true,vertices:[start,...vertices,{...end,trailFromPrevious:ends.get(Math.floor(bestState/2)).onTrail}]};
  }

  function route(request, onProgress, onLeg,onSearchProgress) {
    if(scoringOnly)return {status:'error',message:'This worker scores supplied geometry only; route search is unavailable.'};
    heatStates?.clear();
    const state = { expanded: 0, maxExpanded:configuredMaxExpanded??MAX_EXPANDED,extraStateCount:0 };
    let requestAssumptions=assumptions;const anchorEscapes=[],warnings=[];
    const result = (status, extra = {}) => ({ status,anchorEscapes,warnings, ...extra, assumptions:requestAssumptions, expandedNodes: state.expanded,extraStateCount:Math.max(state.extraStateCount,heatStates?.size||0),extraStateLimit:following?maxHeatStates:0 });
    try {
      const { start, end, waypoints = [] } = request ?? {};
      const allowFallback=request?.allowConstraintFallback===true;
      if (!validCoordinate(start) || !validCoordinate(end) || !Array.isArray(waypoints)
          || waypoints.length > 100 || !waypoints.every(validCoordinate)) return result('error', { message: 'Provide valid start/end coordinates and at most 100 ordered waypoints.' });
      const straightLegs=request.straightLegs===undefined?Array(waypoints.length+1).fill(false):request.straightLegs;
      if(!Array.isArray(straightLegs)||straightLegs.length!==waypoints.length+1||!Array.from(straightLegs).every(v=>typeof v==='boolean'))return result('error',{message:'Provide one explicit true/false straight-line choice for every ordered leg.'});
      const overriddenLegs=straightLegs.flatMap((enabled,index)=>enabled?[index]:[]);
      state.maxExpanded=configuredMaxExpanded??(straightLegs.every(Boolean)?0:MAX_EXPANDED);
      if (request.remainingExpandedNodes !== undefined) {
        const remaining = request.remainingExpandedNodes;
        if (request.sharedBudget !== undefined || !Number.isInteger(remaining) || remaining < 0 || remaining > (configuredMaxExpanded ?? MAX_EXPANDED)) return result('error', {message:'Invalid remaining route-search budget.'});
        state.maxExpanded = remaining;
      }
      if (request.sharedBudget !== undefined) {
        if (typeof SharedArrayBuffer === 'undefined' || !(request.sharedBudget instanceof SharedArrayBuffer) || request.sharedBudget.byteLength !== 12) return result('error', { message: 'Invalid shared route-search budget.' });
        state.sharedBudget = new Int32Array(request.sharedBudget);
        const cap = Atomics.load(state.sharedBudget, 1), used = Atomics.load(state.sharedBudget, 0);
        if (cap < 0 || cap > MAX_EXPANDED || used < 0 || used > cap || (configuredMaxExpanded !== undefined && cap !== configuredMaxExpanded)) return result('error', { message: 'Invalid shared route-search budget.' });
        state.maxExpanded = cap;
      }
      requestAssumptions={...assumptions,maxExpandedNodes:state.maxExpanded,
        ...(overriddenLegs.length?{straightOverrides:{...assumptions.straightOverrides,legIndices:overriddenLegs}}:{}),
        ...(allowFallback?{constraintFallback:{model:'Only after strict disconnection, minimize native-sampled restricted metres before ordinary edge cost without crossing missing DEM. Strava exit history is repriced after the fallback search. Right of access and safety are unverified.'}}:{})};
      const anchors = [start, ...waypoints, end].map(anchor);
      // A wet/missing-data anchor may be used only when every adjacent leg is
      // explicitly overridden. It can never become a connector for A* search.
      const uncheckedAnchor=i=>(i===0||straightLegs[i-1])&&(i===anchors.length-1||straightLegs[i]);
      for (let i = 0; i < anchors.length; i++) if (!uncheckedAnchor(i)&&sample(anchors[i].x, anchors[i].y) === null) {
        return result('outside-coverage', { message: `Required anchor ${i + 1} is outside the DEM or needs missing elevation cells.`, anchorIndex: i });
      }
      const escapes=Array(anchors.length).fill(null),blockedAnchors=new Set();
      for(let i=0;i<anchors.length;i++)if(!uncheckedAnchor(i)) {
        const reason=anchorRestrictions(anchors[i]);if(!reason)continue;
        const escape=escapeAnchor(anchors[i],reason,state,value=>onProgress?.({leg:Math.max(1,i),legs:anchors.length-1,maxExpandedNodes:state.maxExpanded,...value}));
        if(escape.status!=='ok'){
          if(allowFallback&&['blocked-slope','blocked-water'].includes(escape.status)){blockedAnchors.add(i);continue;}
          return result(escape.status,{message:`Required anchor ${i+1}: ${escape.message}`,anchorIndex:i});
        }
        const reasonName=reason===3?'water-and-ground-slope':reason===1?'water':'ground-slope';
        const description=anchorRestrictionDescription(anchors[i],reason);
        const activeBefore=[];let active=reason;
        for(let j=1;j<escape.vertices.length;j++) {
          activeBefore.push(active);const step=escapeStep(escape.vertices[j-1],escape.vertices[j],active);
          if(!step)return result('error',{message:'Anchor escape verification failed; no route is returned.',anchorIndex:i});active=step.active;
        }
        const record={anchorIndex:i,reason:reasonName,points:escape.vertices.map(v=>[...v.coordinate]),length:escape.length,ranges:[]};
        escapes[i]={...escape,record,activeBefore};anchorEscapes.push(record);
        warnings.push({kind:'anchor-escape',anchorIndex:i,message:`Required anchor ${i+1} is in ${description}. Its marked ${Math.round(escape.length)} m connection crosses that restriction to reach valid terrain; the anchor has not moved.`});
      }
      const vertices = [], waypointIndices = [0],overrides=[],blockedSegments=[];
      const metrics = { length: 0, ascent: 0, descent: 0, cost: 0,trailLength:0,trailDepartures:0,heatmapLength:0,heatmapDepartures:0,streamCrossings:0,intermittentWaterLength:0,glacierLength:0,vegetationLength:0,copernicusKnownLength:0,copernicusUnknownLength:0,copernicusSnowLength:0,breakdown:{streamCrossings:0,water:0,intermittentWater:0,distance:0,ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0,leaveTrail:0,leaveHeatmap:0,heatmapCenter:0,heatmapDrop:0,glaciers:0,vegetation:0,copernicusWater:0,copernicusVegetation:0,copernicusSnow:0,copernicusUnknown:0} };
      const travelSegments=[];
      const addTravel=(segments,i,mode)=>{
        const previous=segments.at(-1);
        if(previous?.mode===mode)previous.endPointIndex=i;
        else segments.push({startPointIndex:i-1,endPointIndex:i,mode});
      };
      let directLength=0;
      for (let i = 1; i < anchors.length; i++) {
        const before = onLeg ? {...metrics, breakdown:{...metrics.breakdown}} : null;
        const beforeExpanded = state.expanded, beforeDirect = directLength;
        const progress = value => onProgress?.({ leg: i, legs: anchors.length - 1, maxExpandedNodes: state.maxExpanded, ...value });
        progress({ expandedNodes: state.expanded, frontierNodes: 0 });
        const straight=straightLegs[i-1];
        const startEscape=straight?null:escapes[i-1],endEscape=straight?null:escapes[i];
        const head=startEscape?.vertices.at(-1)||anchors[i-1],tail=endEscape?.vertices.at(-1)||anchors[i];
        let leg = straight?{status:'ok',vertices:[anchors[i-1],anchors[i]]}
          :blockedAnchors.has(i-1)||blockedAnchors.has(i)?{status:'no-route',message:'A required anchor has no local exit under the selected constraints.'}
          :legRoute(head,tail,state,progress,
          onSearchProgress?preview=>onSearchProgress(i-1,{...preview,points:startEscape?[...startEscape.record.points.slice(0,-1),...preview.points]:preview.points}):undefined);
        if(allowFallback&&leg.status==='no-route'){
          progress({expandedNodes:state.expanded,frontierNodes:0,phase:'constraint-fallback'});
          leg=relaxedLeg(head,tail,state,progress);
        }
        if (leg.status !== 'ok') return result(leg.status, { message: leg.message, leg: i });
        const smooth=!straight&&!leg.relaxed&&settings.smoothing&&settings.smoothingStrength>0;
        const acceptPathChange=smooth&&following?smoothingHistoryGuard(leg.vertices,
          (state,a,b)=>heatTransition(state,a,b,!!b.trailFromPrevious),undefined,terminalHeatCharge):undefined;
        let legVertices=smooth?smoothTerrainRoute(leg.vertices,{strength:settings.smoothingStrength/100,evaluateEdge,interpolate,acceptPathChange,traceThreshold:settings.useHeatmap?heatmapTraceThreshold(settings.heatmapSource):undefined,distance:(a,b)=>distance(a.coordinate,b.coordinate)}):leg.vertices;
        // Each move already checks downstream trace history. Retain a final
        // whole-leg check as a defensive invariant before exposing geometry.
        if(following&&legVertices!==leg.vertices&&heatExitCharge(legVertices)>heatExitCharge(leg.vertices)+1e-9)legVertices=leg.vertices;
        if(streams&&legVertices!==leg.vertices&&streams.countPolyline(legVertices.map(v=>v.coordinate))>streams.countPolyline(leg.vertices.map(v=>v.coordinate)))legVertices=leg.vertices;
        // Only the ordinary middle is smoothed. Escape chains retain their
        // exact distance-minimizing lattice vertices and exceptional ranges.
        if(startEscape)legVertices=[...startEscape.vertices.map((v,j)=>({...v,...(j?{escapeAnchorIndex:i-1}:{})})),...legVertices.slice(1)];
        if(endEscape)legVertices=[...legVertices,...endEscape.vertices.slice(0,-1).reverse().map(v=>({...v,escapeAnchorIndex:i}))];
        const startPointIndex=Math.max(0,vertices.length-1),legTravel=[];
        const legEscapes=[],legBlocked=[];
        for(const [escape,index,start,end]of [[startEscape,i-1,0,(startEscape?.vertices.length||1)-1],[endEscape,i,legVertices.length-(endEscape?.vertices.length||1),legVertices.length-1]])if(escape) {
          const range={startPointIndex:start,endPointIndex:end,legIndex:0};
          escape.record.ranges.push({...range,startPointIndex:startPointIndex+start,endPointIndex:startPointIndex+end,legIndex:i-1});
          legEscapes.push({...escape.record,anchorIndex:index-(i-1),ranges:[range]});
        }
        let legHeatState=0;
        // Verify the final smoothed leg before exposing it. Later legs cannot
        // change its geometry or costs, and a progress tick never carries it.
        for(let j=1;j<legVertices.length;j++) {
          const a=legVertices[j-1],b=legVertices[j];
          let mode='override';
          if(straight)directLength+=distance(a.coordinate,b.coordinate);
          else {
            const escape=b.escapeAnchorIndex===undefined?null:escapes[b.escapeAnchorIndex];
            let edge;
            if(escape) {
              const matches=(v,w)=>v.coordinate.every((value,k)=>value===w.coordinate[k]);
              const pair=escape.vertices.findIndex((v,k)=>k&&((matches(escape.vertices[k-1],a)&&matches(v,b))||(matches(escape.vertices[k-1],b)&&matches(v,a))));
              if(pair<1)return result('error',{message:'An anchor escape connector changed before final verification.',leg:i});
              if(!escapeStep(escape.vertices[pair-1],escape.vertices[pair],escape.activeBefore[pair-1]))return result('error',{message:'Anchor escape verification failed; no route is returned.',leg:i});
              const violations=new Set();edge=evaluateEdge(a,b,trailConnector(a,b),violations);
              if([...violations].some(kind=>kind==='water'?!(escape.reasonBits&1):!(escape.reasonBits&2)))edge=null;
            }else edge=leg.relaxed?relaxedEdge(a,b,!!b.trailFromPrevious):evaluateEdge(a,b,!!b.trailFromPrevious);
            if(!edge)return result('error',{message:'Final DEM, ground-slope or water-barrier verification failed; no route is returned.',leg:i});
            if(escape||a.escapeAnchorIndex!==undefined){addPendingExit(metrics,legHeatState);legHeatState=0;}
            const heat=escape?noHeatTransition:heatTransition(legHeatState,a,b,!!b.trailFromPrevious),departures=heat.departures;
            legHeatState=heat.state;
            const onHeatTrace=isHeatmapTrace(edge.heatmapLength/edge.length,settings.heatmapSource);
            mode=escape?'anchor-escape':edge.blocked>0?'blocked':b.trailFromPrevious?'trail':settings.useHeatmap&&edge.length>0&&onHeatTrace?'heatmap':'bushbash';
            if(mode==='blocked'){
              addBlocked(legBlocked,j,0,edge);addBlocked(blockedSegments,startPointIndex+j,i-1,edge);
            }
            metrics.length+=edge.length;metrics.ascent+=edge.ascent;metrics.descent+=edge.descent;
            metrics.cost+=edge.forward+weights.leaveHeatmap*heat.charge;metrics.trailLength+=edge.trailLength;metrics.heatmapLength+=edge.heatmapLength;metrics.heatmapDepartures+=departures;
            for(const key of ['streamCrossings','intermittentWaterLength','glacierLength','vegetationLength','copernicusKnownLength','copernicusUnknownLength','copernicusSnowLength'])metrics[key]+=edge[key];
            for(const [key,value]of Object.entries(edge.breakdown))metrics.breakdown[key]+=value;
            metrics.breakdown.leaveHeatmap+=weights.leaveHeatmap*heat.charge;
            const wasOnTrail=j===1||a.escapeAnchorIndex!==undefined?followsTrailPoint(a.coordinate):!!a.trailFromPrevious;
            if(!escape&&wasOnTrail&&!b.trailFromPrevious){metrics.trailDepartures++;metrics.breakdown.leaveTrail+=weights.leaveTrail;metrics.cost+=weights.leaveTrail;}
          }
          addTravel(travelSegments,startPointIndex+j,mode);addTravel(legTravel,j,mode);
        }
        addPendingExit(metrics,legHeatState);
        for(let j=vertices.length?1:0;j<legVertices.length;j++)vertices.push(legVertices[j]);
        waypointIndices.push(vertices.length-1);
        const legOverrides=straight?[{legIndex:0,startPointIndex:0,endPointIndex:legVertices.length-1,lengthMetres:distance(anchors[i-1].coordinate,anchors[i].coordinate)}]:[];
        if(straight)overrides.push({...legOverrides[0],legIndex:i-1,startPointIndex,endPointIndex:vertices.length-1});
        if (onLeg) {
          const legMetrics = Object.fromEntries(Object.keys(metrics).filter(key => key !== 'breakdown').map(key => [key, metrics[key] - before[key]]));
          legMetrics.breakdown = Object.fromEntries(Object.entries(metrics.breakdown).map(([key, value]) => [key, value - before.breakdown[key]]));
          repriceStreamCrossings(legMetrics,legVertices.map(v=>v.coordinate),streams,weights.streamCrossings,legOverrides);
          const legWarnings=warnings.filter(w=>w.anchorIndex===i-1&&startEscape||w.anchorIndex===i&&endEscape).map(w=>({...w,anchorIndex:w.anchorIndex-(i-1)}));
          if(legBlocked.length)legWarnings.push(blockedWarning());
          onLeg(i-1,{status:'ok',points:legVertices.map(v=>[...v.coordinate]),travelSegments:legTravel,overrides:legOverrides,anchorEscapes:legEscapes,
            warnings:legWarnings,...(legBlocked.length?{constraintFallback:true,blockedSegments:legBlocked}:{}),
            expandedNodes:state.expanded-beforeExpanded, assumptions:requestAssumptions,
            metrics:straight?{length:directLength-beforeDirect,ascent:null,descent:null,cost:null}:withEnvironmentCoverage(legMetrics),
            ...(straight?{verifiedTerrainMetrics:withEnvironmentCoverage(legMetrics)}:{})});
        }
      }
      if(metrics.length+directLength>MAX_ROUTE_METRES)return result('error',{message:'Review routes are limited to 500 km; no partial route is returned.'});
      repriceStreamCrossings(metrics,vertices.map(v=>v.coordinate),streams,weights.streamCrossings,overrides);
      if(blockedSegments.length)warnings.push(blockedWarning());
      return result('ok', { points: vertices.map(v => [...v.coordinate]), waypointIndices, overrides, travelSegments,
        ...(blockedSegments.length?{constraintFallback:true,blockedSegments}:{}),
        metrics:overrides.length?{length:metrics.length+directLength,ascent:null,descent:null,cost:null}:withEnvironmentCoverage(metrics),
        ...(overrides.length?{verifiedTerrainMetrics:withEnvironmentCoverage(metrics)}:{}) });
    } catch (error) {
      return result('error', { message: error instanceof Error ? error.message : String(error) });
    }
  }
  // Evaluate the supplied polyline as plotted. No lattice search, snapping,
  // smoothing, or recorder altitude is used. A hard barrier is reported rather
  // than silently changing the line; incomplete DEM support has no total cost.
  function scorePolyline(request,onProgress) {
    const scoreAssumptions={...assumptions,kind:'plotted-recording-cost',algorithm:'Native DEM evaluation of the supplied polyline; no route search or geometry changes',
      smoothing:'Not applied to the recording',nativeMissingCells:missingCells,
      scoring:{barriers:'Water and slope violations retain model cost but make feasible false; missing DEM support and recording gaps have no complete total',
        trails:'The same 0.25 m mapped-line tolerance as route connectors; sparse GPX edges are sampled in at most 4 m pieces when mapped trails are enabled',
        resets:'Strava and trail departure state reset only at supplied shared waypoint indices; unmatched off-recording stops are not inserted'}};
    const result=(status,extra={})=>({status,metrics:null,feasible:null,violations:[],...extra,assumptions:scoreAssumptions,expandedNodes:0});
    try {
      const points=request?.points;
      if(!Array.isArray(points)||points.length<2||points.length>500000||!points.every(p=>Array.isArray(p)&&validCoordinate(p.slice(0,2))))return result('error',{message:'Provide a recording with 2 to 500,000 valid coordinates.'});
      const gaps=request.gaps??[],resetIndices=request.resetIndices??[];
      if(!Array.isArray(gaps)||gaps.some(g=>!Number.isInteger(g.afterIndex)||g.afterIndex<0||g.afterIndex>=points.length-1))return result('error',{message:'Invalid recording gap indices.'});
      if(gaps.length)return result('recording-gap',{message:`The selected recording contains ${gaps.length===1?'a recording gap':`${gaps.length} recording gaps`}; no joined path or total cost was invented.`,gapCount:gaps.length});
      if(!Array.isArray(resetIndices)||resetIndices.some(i=>!Number.isInteger(i)||i<0||i>=points.length))return result('error',{message:'Invalid shared recording waypoint indices.'});
      const resets=new Set(resetIndices),vertices=points.map(p=>anchor(p.slice(0,2)));
      let length=0;
      for(let i=1;i<points.length;i++)length+=distance(points[i-1],points[i]);
      if(length>MAX_ROUTE_METRES)return result('error',{message:'Recorded comparisons are limited to 500 km.'});
      const metrics={length:0,ascent:0,descent:0,cost:0,trailLength:0,trailDepartures:0,heatmapLength:0,heatmapDepartures:0,streamCrossings:0,intermittentWaterLength:0,glacierLength:0,vegetationLength:0,copernicusKnownLength:0,copernicusUnknownLength:0,copernicusSnowLength:0,
        breakdown:{streamCrossings:0,water:0,intermittentWater:0,distance:0,ascent:0,descent:0,steepGrade:0,crossSlope:0,gully:0,spur:0,leaveTrail:0,leaveHeatmap:0,heatmapCenter:0,heatmapDrop:0,glaciers:0,vegetation:0,copernicusWater:0,copernicusVegetation:0,copernicusSnow:0,copernicusUnknown:0}};
      const violations=[],violationKinds=new Set();let heatState=0,wasOnTrail=followsTrailPoint(vertices[0].coordinate),violationCount=0;
      for(let i=1;i<vertices.length;i++) {
        if(resets.has(i-1)){addPendingExit(metrics,heatState);heatState=0;wasOnTrail=followsTrailPoint(vertices[i-1].coordinate);}
        const a=vertices[i-1],b=vertices[i],parts=trails.nodes.length?Math.max(1,Math.ceil(distance(a.coordinate,b.coordinate)/4)):1;
        let previous=a;
        for(let part=1;part<=parts;part++) {
          const next=part===parts?b:interpolate(a,b,part/parts),onTrail=trailConnector(previous,next),blocked=new Set();
          const edge=evaluateEdge(previous,next,onTrail,blocked);
          if(!edge)return result('outside-coverage',{message:`The recorded line needs missing elevation data near point ${i+1}; no partial total cost is shown.`,segmentIndex:i-1});
          for(const kind of blocked){violationKinds.add(kind);violationCount++;if(violations.length<100)violations.push({kind,segmentIndex:i-1});}
          const heat=heatTransition(heatState,previous,next,onTrail),departures=heat.departures;
          heatState=heat.state;
          metrics.length+=edge.length;metrics.ascent+=edge.ascent;metrics.descent+=edge.descent;metrics.cost+=edge.forward+weights.leaveHeatmap*heat.charge;
          metrics.trailLength+=edge.trailLength;metrics.heatmapLength+=edge.heatmapLength;metrics.heatmapDepartures+=departures;
          for(const key of ['streamCrossings','intermittentWaterLength','glacierLength','vegetationLength','copernicusKnownLength','copernicusUnknownLength','copernicusSnowLength'])metrics[key]+=edge[key];
          for(const [key,value]of Object.entries(edge.breakdown))metrics.breakdown[key]+=value;
          metrics.breakdown.leaveHeatmap+=weights.leaveHeatmap*heat.charge;
          if(wasOnTrail&&!onTrail){metrics.trailDepartures++;metrics.breakdown.leaveTrail+=weights.leaveTrail;metrics.cost+=weights.leaveTrail;}
          wasOnTrail=onTrail;previous=next;
        }
        if(i%256===0||i===vertices.length-1)onProgress?.({completedSegments:i,segments:vertices.length-1});
      }
      addPendingExit(metrics,heatState);
      repriceStreamCrossings(metrics,points,streams,weights.streamCrossings);
      const descriptions=[violationKinds.has('water')?'mapped water':null,violationKinds.has('ground-slope')?'the ground-slope limit':null,violationKinds.has('route-slope')?'the route-slope limit':null].filter(Boolean);
      return result('ok',{metrics:withEnvironmentCoverage(metrics),feasible:!violations.length,violations,violationCount,
        message:descriptions.length?`The recorded line crosses ${descriptions.join(' and ')}. Cost is evaluated as plotted, but this line does not meet the current routing constraints.`:'Cost evaluated on the recorded line using the current routing settings.'});
    } catch(error) {return result('error',{message:error instanceof Error?error.message:String(error)});}
  }
  return { route, scorePolyline, assumptions };
}

export function createSharedRouteBudget(maxExpandedNodes = MAX_EXPANDED) {
  if (typeof SharedArrayBuffer === 'undefined' || !Number.isInteger(maxExpandedNodes) || maxExpandedNodes < 0 || maxExpandedNodes > MAX_EXPANDED) throw new Error('Invalid shared route-search budget');
  const buffer = new SharedArrayBuffer(12), view = new Int32Array(buffer);
  Atomics.store(view, 1, maxExpandedNodes);
  return buffer;
}

// Join independently verified single-leg results only after every leg succeeds.
// Each leg's trail departure state resets at its anchor, exactly as route().
export function mergeRouteLegResults(request, legs, { expandedNodes, workers = 1, assumptions,streamCounter } = {}) {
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
  const points = [], waypointIndices = [0], overrides = [], travelSegments = [],anchorEscapes=[],warnings=[],blockedSegments=[],escapeByAnchor=new Map();
  const metrics = { length: 0, ascent: 0, descent: 0, cost: 0, trailLength: 0, trailDepartures: 0, heatmapLength: 0, heatmapDepartures: 0,streamCrossings:0,intermittentWaterLength:0,glacierLength:0,vegetationLength:0,copernicusKnownLength:0,copernicusUnknownLength:0,copernicusSnowLength:0,
    breakdown: { streamCrossings:0,water: 0,intermittentWater:0, distance: 0, ascent: 0, descent: 0, steepGrade: 0, crossSlope: 0, gully: 0, spur: 0, leaveTrail: 0, leaveHeatmap: 0, heatmapCenter: 0,heatmapDrop:0,glaciers:0,vegetation:0,copernicusWater:0,copernicusVegetation:0,copernicusSnow:0,copernicusUnknown:0 } };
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
    if(leg.blockedSegments!==undefined&&!Array.isArray(leg.blockedSegments))return failure('error','Invalid blocked segment metadata.');
    let previousBlockedEnd=0;
    for(const segment of leg.blockedSegments||[]){
      const {startPointIndex:start,endPointIndex:end,reasons,lengthMetres}=segment??{};
      if(!Number.isInteger(start)||!Number.isInteger(end)||start<previousBlockedEnd||end<=start||end>=leg.points.length
        ||!Array.isArray(reasons)||!reasons.length||reasons.length>BLOCKED_REASONS.length
        ||new Set(reasons).size!==reasons.length||reasons.some(reason=>!BLOCKED_REASONS.includes(reason))
        ||!Number.isFinite(lengthMetres)||lengthMetres<=0||leg.overrides?.length)
        return failure('error','Blocked segment ranges do not match the routed leg.');
      let measured=0;
      for(let j=start+1;j<=end;j++)measured+=distance(leg.points[j-1],leg.points[j]);
      if(lengthMetres>measured+1e-7*Math.max(1,measured))return failure('error','Invalid blocked segment length.');
      blockedSegments.push({legIndex:i,startPointIndex:offset+start,endPointIndex:offset+end,reasons,lengthMetres});
      previousBlockedEnd=end;
    }
    for (const override of leg.overrides || []) overrides.push({ ...override, legIndex: i, startPointIndex: offset + override.startPointIndex, endPointIndex: offset + override.endPointIndex });
    if(leg.anchorEscapes!==undefined&&!Array.isArray(leg.anchorEscapes))return failure('error','Invalid anchor escape metadata.');
    for(const escape of leg.anchorEscapes||[]) {
      const local=escape?.anchorIndex,globalIndex=i+local;
      if(![0,1].includes(local)||!['water','ground-slope','water-and-ground-slope'].includes(escape.reason)
        ||!Array.isArray(escape.points)||escape.points.length<2||!escape.points.every(validCoordinate)
        ||!escape.points[0].every((v,k)=>v===anchors[globalIndex][k])||!Number.isFinite(escape.length)||escape.length<0||escape.length>ANCHOR_ESCAPE_LIMITS.maxLengthMetres+1e-5
        ||!Array.isArray(escape.ranges)||escape.ranges.length!==1)return failure('error','Invalid anchor escape metadata.');
      const range=escape.ranges[0],first=range?.startPointIndex,last=range?.endPointIndex;
      if(!Number.isInteger(first)||!Number.isInteger(last)||first<0||last>=leg.points.length||last<=first||last-first!==escape.points.length-1
        ||(local===0?first!==0:last!==leg.points.length-1))return failure('error','Anchor escape ranges do not match the route.');
      let measured=0;
      for(let j=0;j<escape.points.length;j++) {
        if(!escape.points[j].every((v,k)=>v===leg.points[local===0?first+j:last-j][k]))return failure('error','Anchor escape geometry does not match the route.');
        if(j)measured+=distance(escape.points[j-1],escape.points[j]);
      }
      if(Math.abs(measured-escape.length)>1e-5*Math.max(1,measured))return failure('error','Invalid anchor escape length.');
      let merged=escapeByAnchor.get(globalIndex);
      if(merged&&(merged.reason!==escape.reason||JSON.stringify(merged.points)!==JSON.stringify(escape.points)))return failure('error','Adjacent legs disagree on an anchor escape.');
      if(!merged){merged={...escape,anchorIndex:globalIndex,ranges:[]};escapeByAnchor.set(globalIndex,merged);anchorEscapes.push(merged);}
      merged.ranges.push({...range,startPointIndex:offset+first,endPointIndex:offset+last,legIndex:i});
    }
    for(const warning of leg.warnings||[])if(warning?.kind==='anchor-escape'&&[0,1].includes(warning.anchorIndex)&&typeof warning.message==='string') {
      const anchorIndex=i+warning.anchorIndex;
      if(!warnings.some(w=>w.anchorIndex===anchorIndex))warnings.push({...warning,anchorIndex,message:warning.message.replace(/Required anchor \d+/,`Required anchor ${anchorIndex+1}`)});
    }
    for (const segment of leg.travelSegments || []) {
      const current = { ...segment, startPointIndex: offset + segment.startPointIndex, endPointIndex: offset + segment.endPointIndex }, previous = travelSegments.at(-1);
      if (previous?.mode === current.mode && previous.endPointIndex === current.startPointIndex) previous.endPointIndex = current.endPointIndex;
      else travelSegments.push(current);
    }
  }
  if (length > MAX_ROUTE_METRES) return failure('error', 'Review routes are limited to 500 km; no partial route is returned.');
  const base = assumptions || legs[0].assumptions, totalExpanded = expandedNodes ?? legs.reduce((sum, leg) => sum + (leg.expandedNodes || 0), 0);
  repriceStreamCrossings(metrics,points,streamCounter,base?.streamCrossings?.costPerCrossing??0,overrides);
  if(blockedSegments.length)warnings.push(blockedWarning());
  return { status: 'ok', points, waypointIndices, overrides, travelSegments,anchorEscapes,warnings, expandedNodes: totalExpanded,
    ...(blockedSegments.length?{constraintFallback:true,blockedSegments}:{}),
    assumptions: { ...base, straightOverrides: { ...base?.straightOverrides, legIndices: overrides.map(leg => leg.legIndex) },
      execution: { mode: workers > 1 ? 'parallel-waypoint-legs' : workers ? 'sequential-waypoint-legs' : 'cached-waypoint-legs', workers, sharedSearchBudget: workers > 1 } },
    metrics: overrides.length ? { length, ascent: null, descent: null, cost: null } : withEnvironmentCoverage(metrics),
    ...(overrides.length ? { verifiedTerrainMetrics: withEnvironmentCoverage(metrics) } : {}) };
}
