const fs = require('node:fs/promises');
const path = require('node:path');
const { hash } = require('./providers');
const { getProfile, applyProfile, NSW_CONTOUR_SOURCE, assertProviderSources, usesNswContours, RELIEF_SOURCE, usesRelief, isReliefOverlay } = require('./profiles');
const { httpError } = require('./utils');
const { improveTrailVisibility } = require('./trail-style');
const { respectWorldSpotHeightZoom } = require('./world-labels');
const { qldOverviewStyle } = require('./low-zoom-style');
const { HARMONY_PROFILES, harmonizeStateStyle, qldOverviewContext } = require('./style-harmony');
const { rasterLayerStyle } = require('./raster-layers');
const { defaultHillshade } = require('./default-hillshade');
const { COMPUTED_PRESET_OPACITY, computedDatasets } = require('./computed-hillshade');
const {fallbackDataset,fallbackSnapshots,stableFallbackURL}=require('./computed-fallback');
const { combineStyles, qldBackgroundColor, fontValue } = require('./combined-style');
const { withContourExclusion } = require('./vector-clip');
const { regionRevision } = require('./vector-regions');
const { withQldPlaceMarkers } = require('./qld-place-markers');
const { restoreNswPlaceLabelZoom } = require('./nsw-place-labels');
const { CANADA_PALETTE, normalizeCanadaPalette, retainCanadaLandFallbacks, orderCanadaIslandRelief, canadaWoodlandRasterStyle } = require('./canada-palette');
const { CANADA_OVERVIEW_SOURCE, addCanadaOverview } = require('./canada-overview');
const { convertFilter } = require('@maplibre/maplibre-gl-style-spec');
// Native pixels are unpremultiplied before Canvas consumes straight-alpha RGBA.
// Version every raster recipe, including locally keyed terrain variants.
const NATIVE_RENDER_VERSION = 4;
const VIC_CONTOUR_SOURCE='world-contours';
const worldStylePath=config=>path.join(config.styleDir,'world.style.json');
async function addVicWorldContours(config,style) {
  const world=JSON.parse(await fs.readFile(worldStylePath(config),'utf8'));
  // Borrow only contours and contour elevations, not World basemap geometry.
  const id=Object.keys(world.sources).find(key=>key==='contours'||/World_Contours_v2/.test(world.sources[key].url||''));
  if (!id) throw new Error('Missing World Contours source');
  style.sources[VIC_CONTOUR_SOURCE]={type:'vector',minzoom:0,maxzoom:16,
    bounds:[140.94,-39.3,150.05,-33.95],attribution:'Contours: Esri and the GIS User Community',
    tiles:[`/vector/world-contours/{z}/{x}/{y}.pbf?region=vic&mask=${regionRevision}`]};
  style.glyphs='/resources/auto/fonts/{fontstack}/{range}.pbf';
  for(const layer of style.layers) if(layer.layout?.['text-field']!==undefined) {
    const source=layer['source-layer'], settlement=source==='Towns';
    const city=settlement&&/^Towns\/label\/(Major City|Class 1)$/.test(layer.id);
    // NSW uses Bold for cities/suburbs and overview settlements; ordinary
    // towns, villages and localities switch to Regular at detail zooms.
    const bold=['nsw__Public Sans Bold'], regular=['nsw__Public Sans Regular'];
    layer.layout['text-font']=city||source==='AD_LOCALITY_AREA_POLYGON/label' ? bold
      : settlement ? ['step',['zoom'],['literal',bold],15,['literal',regular]]
      : fontValue(layer.layout['text-font']||['Open Sans Regular','Arial Unicode MS Regular'],'vic');
  }
  const contours=world.layers.filter(l=>l.source===id&&(l.type==='line'||(l.type==='symbol'&&l.layout?.['text-field']!==undefined))).map(l=>{
    const layer={...structuredClone(l),id:`world-contour/${l.id}`,source:VIC_CONTOUR_SOURCE};
    if(layer.type==='symbol'){
      delete layer.layout['icon-image'];
      layer.layout['text-font']=fontValue(layer.layout['text-font']||['Noto Sans Italic','Arial Unicode MS Regular'],'world');
    }
    return layer;
  });
  const firstLabel=style.layers.findIndex(layer=>layer.type==='symbol');
  style.layers.splice(firstLabel<0?style.layers.length:firstLabel,0,...contours.filter(l=>l.type==='line'));
  style.layers.push(...contours.filter(l=>l.type==='symbol'));
}
const NSW_PARCEL_LINES = new Map([
  ['Lot/StandardLot/0', 'Lot'], ['Lot/StandardPartLot/0', 'Lot'],
  ['Lot/Strata/0', 'Lot'], ['Lot/Stratum/0', 'Lot'], ['Property_M/0', 'Property_M'],
]);
function hideZeroNswContours(layer) {
  if (!['line', 'symbol'].includes(layer.type) || !['Contours', 'Contours/label'].includes(layer['source-layer'])) return;
  // Native contour lines often expose only a symbol class, not a height. Never
  // mistake _symbol=0 (intermediate contours) for elevation zero. Preserve
  // unknown values; hide explicit zero heights and the native zero label text.
  const fields = ['elevation', 'Elevation', ...(layer['source-layer'] === 'Contours/label' ? ['_name'] : [])];
  const guards = fields.map(field => ['any', ['!', ['has', field]], ['==', ['get', field], null],
    ['==', ['get', field], ''], ['!=', ['to-number', ['get', field], -1], 0]]);
  const filter = layer.filter ? convertFilter(layer.filter) : null;
  const parts = filter?.[0] === 'all' ? filter.slice(1) : filter ? [filter] : [];
  for (const guard of guards) if (!parts.some(part => JSON.stringify(part) === JSON.stringify(guard))) parts.push(guard);
  layer.filter = ['all', ...parts];
}
async function seedStyles(config, providers) {
  for (const p of Object.values(providers).filter(p => p.stylePath)) {
    await fs.mkdir(path.dirname(p.stylePath), { recursive: true });
    try { await fs.copyFile(path.join(config.root, 'styles', p.seed), p.stylePath, require('node:fs').constants.COPYFILE_EXCL); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    const style = JSON.parse(await fs.readFile(p.stylePath, 'utf8'));
    if (style.version !== 8 || !Array.isArray(style.layers)) throw new Error(`Invalid style: ${p.stylePath}`);
  }
}
// Keep camera expressions at the top level, as required by the style specification.
function scaleValue(value, factor) {
  if (typeof value === 'number') return value * factor;
  if (Array.isArray(value)) {
    const out = structuredClone(value);
    if (out[0] === 'interpolate' || out[0] === 'interpolate-hcl' || out[0] === 'interpolate-lab') {
      for (let i = 4; i < out.length; i += 2) out[i] = scaleValue(out[i], factor);
      return out;
    }
    if (out[0] === 'step') {
      out[2] = scaleValue(out[2], factor);
      for (let i = 4; i < out.length; i += 2) out[i] = scaleValue(out[i], factor);
      return out;
    }
    return ['*', factor, out];
  }
  if (value && typeof value === 'object' && value.stops) return { ...value, stops: value.stops.map(([input, output]) => [input, scaleValue(output, factor)]) };
  return value;
}
async function getStyle(config, provider, override) {
  if (provider.id === 'world-hillshade') return structuredClone(require('../public/vector-hillshade.json'));
  if (provider.type === 'raster') return {
    version: 8, glyphs: '/fonts/{fontstack}/{range}.pbf', sources: { [provider.id]: {
      type: 'raster', tiles: [`/raster/${provider.id}/{z}/{x}/{y}.png`], tileSize: 256,
      bounds: provider.bounds, minzoom: provider.minzoom, maxzoom: provider.maxzoom, attribution: provider.attribution,
    } }, layers: [{ id: 'topographic-map', type: 'raster', source: provider.id }],
  };
  const style = override ? structuredClone(override) : JSON.parse(await fs.readFile(provider.stylePath, 'utf8'));
  assertProviderSources(style);
  const world = provider.id === 'world' || provider.id === 'world-contours';
  if (world) {
    // This selected ArcGIS style publishes three distinct vector services.
    // The vector hillshade must not survive into the unshaded basemap; Light is
    // a separate raster overlay. Never redirect the contours to basemap tiles.
    const keep = new Set();
    for (const [id, source] of Object.entries(style.sources || {})) {
      const contour = id === 'contours' || /\/World_Contours_v2\/VectorTileServer\/?$/.test(source.url || '');
      const base = id === 'esri' || /\/World_Basemap_v2\/VectorTileServer\/?$/.test(source.url || '');
      if (source.type !== 'vector' || (!base && !contour) || (provider.id === 'world-contours' && !contour)) { delete style.sources[id]; continue; }
      keep.add(id); delete source.url;
      Object.assign(source, { tiles: [`/vector/${contour ? 'world-contours' : 'world'}/{z}/{x}/{y}.pbf`],
        attribution: contour ? 'Contours: Esri and the GIS User Community' : provider.attribution,
        minzoom: 0, maxzoom: provider.nativeMaxzoom ?? 16, bounds: [...provider.bounds] });
    }
    style.layers = style.layers.filter(layer => layer.type === 'background' || keep.has(layer.source));
    if (provider.id === 'world' && !style.layers.some(layer => layer.type === 'background')) {
      // The publisher's translucent Land fill relied on its baked hillshade
      // beneath it. Removing that shade must not turn a basemap into an overlay.
      const qld = JSON.parse(await fs.readFile(config.stylePath, 'utf8'));
      style.layers.unshift({id:'qtopo-world-background',type:'background',paint:{'background-color':qldBackgroundColor(qld)}});
    }
    style.glyphs = '/resources/world/fonts/{fontstack}/{range}.pbf';
    style.sprite = '/resources/world/sprites/sprite';
    return provider.id === 'world' ? respectWorldSpotHeightZoom(style) : style;
  }
  // These are the original provider sources. Generated contour sources are
  // added afterwards, so imported URLs never become an unrestricted proxy.
  for (const source of Object.values(style.sources || {})) {
    if (source.type !== 'vector') continue;
    delete source.url;
    Object.assign(source, { tiles: [`/vector/${provider.id}/{z}/{x}/{y}.pbf`], attribution: provider.attribution });
    source.maxzoom = Math.min(source.maxzoom ?? provider.maxzoom, provider.maxzoom);
    source.bounds = source.bounds || provider.bounds;
  }
  if (provider.id === 'nsw') {
    style.glyphs = '/resources/nsw/fonts/{fontstack}/{range}.pbf';
    style.sprite = '/resources/nsw/sprites/sprite';
    // Restore parcels in installed profiles as well as fresh defaults. Match
    // only the cadastral lines previously suppressed by this server.
    for (const layer of style.layers) {
      if (layer.type === 'line' && NSW_PARCEL_LINES.has(layer.id) && NSW_PARCEL_LINES.get(layer.id) === layer['source-layer']) {
        layer.layout = { ...layer.layout, visibility: 'visible' };
      }
      hideZeroNswContours(layer);
      restoreNswPlaceLabelZoom(layer);
    }
    // The published style is an overlay with no background. Supply the same
    // light base for the browser and standalone GPS PNGs, while honoring edits.
    if (!style.layers.some(layer => layer.type === 'background')) {
      style.layers.unshift({ id: 'qtopo-background', type: 'background', paint: { 'background-color': '#f8f7ef' } });
    }
  } else if (provider.id === 'vic') {
    style.glyphs = '/resources/vic/fonts/{fontstack}/{range}.pbf';
    style.sprite = '/resources/vic/sprites/sprite';
    await addVicWorldContours(config,style);
  } else if (provider.id === 'canada') {
    // Normalize official/relative ArcGIS resource URLs to this fixed provider's
    // cache. Imported profiles cannot select arbitrary upstream resources.
    style.glyphs = '/resources/canada/fonts/{fontstack}/{range}.pbf';
    style.sprite = '/resources/canada/sprites/sprite';
    if (!style.layers.some(layer => layer.type === 'background')) {
      // The publisher supplies land geometry, but no canvas background. Match
      // its land fill so standalone GPS tiles are opaque outside that geometry.
      style.layers.unshift({ id: 'qtopo-canada-background', type: 'background', paint: { 'background-color': CANADA_PALETTE.land } });
    }
    normalizeCanadaPalette(style);
    retainCanadaLandFallbacks(style);
    addCanadaOverview(style);
    orderCanadaIslandRelief(style);
  } else {
    const official = override && style.sprite === '/resources/qld/sprites/sprite';
    style.glyphs = official ? '/resources/qld/fonts/{fontstack}/{range}.pbf' : override ? '/fonts/{fontstack}/{range}.pbf' : style.glyphs || '/fonts/{fontstack}/{range}.pbf';
    style.sprite = official ? '/resources/qld/sprites/sprite' : override ? '/assets/sprites/qld' : style.sprite || '/assets/sprites/qld';
  }
  return provider.id === 'qld' ? withQldPlaceMarkers(style) : style;
}
function contourSource(dataset) {
  if (!dataset || typeof dataset.revision !== 'string' || !/^[a-f0-9]{64}$/.test(dataset.revision)) throw httpError('NSW 2 m contours are not ready', 503);
  const tiles = `/contours/nsw/${dataset.revision}/{z}/{x}/{y}.pbf`;
  const bounds = dataset.bounds;
  if (dataset.tiles !== tiles || !Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)
      || bounds[0] < -180 || bounds[2] > 180 || bounds[1] < -85.051129 || bounds[3] > 85.051129
      || bounds[0] >= bounds[2] || bounds[1] >= bounds[3]
      || !Number.isInteger(dataset.minzoom) || !Number.isInteger(dataset.maxzoom)
      || dataset.minzoom < 0 || dataset.maxzoom > 22 || dataset.minzoom > dataset.maxzoom
      || typeof dataset.attribution !== 'string' || !dataset.attribution.trim() || dataset.attribution.length > 4096) {
    throw httpError('Invalid prepared NSW 2 m contour dataset', 503);
  }
  return { type: 'vector', tiles: [tiles], bounds: [...bounds], minzoom: dataset.minzoom,
    maxzoom: dataset.maxzoom, attribution: dataset.attribution };
}
function addNSWContours(style, source, profile) {
  const copy = structuredClone(style);
  copy.sources[NSW_CONTOUR_SOURCE] = source;
  const legacySources=new Map();
  function outsidePrepared(layer) {
    const original=copy.sources[layer.source];
    if(!original||original.type!=='vector'||!original.tiles?.length)return null;
    if(!legacySources.has(layer.source)) {
      const id=`${layer.source}-outside-${NSW_CONTOUR_SOURCE}`;
      copy.sources[id]={...structuredClone(original),tiles:original.tiles.map(url=>withContourExclusion(url,source.bounds))};
      legacySources.set(layer.source,id);
    }
    return {...layer,source:legacySources.get(layer.source)};
  }
  // The importer stores a numeric elevation in metres. A nonnumeric/missing
  // value cannot accidentally become a zero-metre contour.
  const elevation = ['number', ['get', 'elevation'], -1];
  // The official derived source contains spurious sea-level loops across water.
  // Omit explicit zero only; valid negative and positive land contours remain.
  const multiple = interval => ['all', ['!=', elevation, 0], ['==', ['%', elevation, interval], 0]];
  const filters = [multiple(50), ['all', multiple(10), ['!', multiple(50)]], ['all', multiple(2), ['!', multiple(10)]]];
  const mobileFactor = { mobile: 3, 'mobile-2x': 2, 'mobile-3x': 3, 'mobile-light': 3 }[profile.id];
  const strokeScale = mobileFactor ? 1.5 : 1;
  const qldContours = profile.styles?.qld?.layers ?? [];
  // Use the companion QLD style's actual strokes, including live profile edits.
  // Equal colour/opacity and similar widths were hiding the index hierarchy.
  function contourPaint(role, scale, fallback) {
    const template = qldContours.find(layer => layer.type === 'line'
      && layer['source-layer'] === `Contour (${scale} Scale)` && layer.id.includes(`/${role} Contour`));
    return structuredClone(template?.paint ?? fallback);
  }
  const indexPaint = contourPaint('Index', 'Small', { 'line-color': '#80593d', 'line-width': 0.85 * strokeScale, 'line-opacity': 0.95 });
  const intermediatePaint = contourPaint('Intermediate', 'Small', { 'line-color': '#9b7a5d', 'line-width': 0.32 * strokeScale, 'line-opacity': 0.86 });
  const finePaint = contourPaint('Intermediate', 'Large', { 'line-color': '#a98c72', 'line-width': 0.32 * strokeScale, 'line-opacity': 0.78 });
  // Older publications lack the 80/40 m lines at low zoom. Keep their original
  // display until the replacement dataset has been completely published.
  const qldIntervals = profile.contourDataset.recipeVersion >= 2;
  const overview = qldIntervals ? [
    { interval: 80, minzoom: 10, maxzoom: 11 },
    { interval: 40, minzoom: 11, maxzoom: 12 },
    { interval: 20, minzoom: 12, maxzoom: 13 },
  ] : [];
  const lines = [50, 10, 2].map((interval, i) => ({
    id: `${NSW_CONTOUR_SOURCE}-${interval}m`, type: 'line', source: NSW_CONTOUR_SOURCE, 'source-layer': 'contours',
    minzoom: (qldIntervals ? [13, 13, 15] : [10, 12, 15])[i], filter: filters[i], layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: structuredClone([indexPaint, intermediatePaint, finePaint][i]),
  }));
  lines.unshift(...overview.flatMap(({ interval, minzoom, maxzoom }) => [
    { ...structuredClone(lines[1]), id: `${NSW_CONTOUR_SOURCE}-${interval}m`, minzoom, maxzoom,
      filter: ['all', multiple(interval), ['!', multiple(interval * 5)]] },
    // Every fifth line is an index contour, following QLD's 400/200/100 m steps.
    { ...structuredClone(lines[0]), id: `${NSW_CONTOUR_SOURCE}-${interval}m-index`, minzoom, maxzoom, filter: multiple(interval * 5) },
  ]));
  const legacyLabels = mobileFactor ? copy.layers.filter(layer => layer['source-layer'] === 'Contours/label') : [];
  const labels = [50, 10].map((interval, i) => {
    const template = legacyLabels.find(layer => (i === 0 ? /Index/i : /10m/i).test(layer.id)) ?? legacyLabels[0];
    const factor = mobileFactor ?? 1;
    return {
      id: `${NSW_CONTOUR_SOURCE}-${interval}m-label`, type: 'symbol', source: NSW_CONTOUR_SOURCE, 'source-layer': 'contours',
      minzoom: (qldIntervals ? [13, 13] : [12, 16])[i], filter: filters[i],
      layout: { 'symbol-placement': 'line', 'symbol-spacing': template?.layout?.['symbol-spacing'] ?? 1000 * factor,
        'text-font': ['Public Sans Bold'], 'text-size': template?.layout?.['text-size'] ?? 9.33333 * factor,
        'text-field': ['to-string', ['get', 'elevation']], 'text-optional': true },
      paint: { 'text-color': '#88654f', 'text-halo-color': '#ffffff',
        'text-halo-width': template?.paint?.['text-halo-width'] ?? 1.33333 * factor },
    };
  });
  labels.unshift(...overview.map(({ interval, minzoom, maxzoom }) => ({
    ...structuredClone(labels[0]), id: `${NSW_CONTOUR_SOURCE}-${interval}m-label`, minzoom, maxzoom, filter: multiple(interval),
  })));
  let addedLines = false, addedLabels = false;
  copy.layers = copy.layers.flatMap(layer => {
    if (layer['source-layer'] === 'Contours') {
      const fallback=outsidePrepared(layer),result=addedLines?[]:lines;
      addedLines = true; return [...result,...(fallback?[fallback]:[])];
    }
    if (layer['source-layer'] === 'Contours/label') {
      const fallback=outsidePrepared(layer),result=addedLabels?[]:labels;
      addedLabels = true; return [...result,...(fallback?[fallback]:[])];
    }
    return [layer];
  });
  // Custom base styles may have removed their original contours already.
  if (!addedLines) {
    const firstLabel = copy.layers.findIndex(layer => layer.type === 'symbol');
    copy.layers.splice(firstLabel < 0 ? copy.layers.length : firstLabel, 0, ...lines);
  }
  if (!addedLabels) copy.layers.push(...labels);
  return copy;
}
function addRelief(style, dataset, opacity = 1) {
  const copy = structuredClone(style);
  copy.sources[RELIEF_SOURCE] = { type: 'raster', tiles: [dataset.tiles], tileSize: 256,
    bounds: dataset.bounds, minzoom: dataset.minzoom, maxzoom: dataset.maxzoom, attribution: dataset.attribution };
  // Shadow pixels already carry alpha; ordinary raster compositing works in
  // both JS and Native. Place above the initial land fills, below EVERY stroke
  // and label. Later water/urban fills deliberately mask the relief.
  const firstDetail = copy.layers.findIndex(layer => !['background', 'fill'].includes(layer.type));
  copy.layers.splice(firstDetail < 0 ? copy.layers.length : firstDetail, 0, {
    id: RELIEF_SOURCE, type: 'raster', source: RELIEF_SOURCE,
    paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0 },
  });
  return copy;
}
function absoluteStyle(style, origin) {
  const result = structuredClone(style);
  const absolute = url => /^https?:\/\//i.test(url) ? url : origin + (url.startsWith('/') ? url : '/' + url);
  if (result.glyphs) result.glyphs = absolute(result.glyphs);
  if (typeof result.sprite === 'string') result.sprite = absolute(result.sprite);
  if (Array.isArray(result.sprite)) result.sprite = result.sprite.map(s => ({ ...s, url: absolute(s.url) }));
  for (const source of Object.values(result.sources || {})) {
    if (source.tiles) source.tiles = source.tiles.map(absolute);
    if (source.url) source.url = absolute(source.url);
    if (typeof source.data === 'string') source.data = absolute(source.data);
  }
  return result;
}
function renderStyle(style, labelScale, transparentBackground = true) {
  const copy = structuredClone(style);
  for (const l of copy.layers) {
    if (transparentBackground && l.type === 'background') l.paint = { ...l.paint, 'background-opacity': 0 };
    if (labelScale !== 1 && l.layout) {
      for (const k of ['text-size', 'icon-size']) if (k in l.layout) l.layout[k] = scaleValue(l.layout[k], labelScale);
    }
  }
  return copy;
}
function styleRevision(style, config, provider) {
  return hash(JSON.stringify({ version: 2, style, pixels: config.tilePx, scale: config.labelScale, upstream: provider.cacheId,
    ...(provider.type === 'vector' ? { renderVersion: NATIVE_RENDER_VERSION, metatileSize: config.metatileSize, buffer: config.renderBufferPx } : {}),
  }));
}
function createStyleCache(config) {
  const entries = new Map(), automatic = new Map();
  let loads = 0, hits = 0;
  const cache = {
    async get(provider, profileId = 'readable') {
      const profile = typeof profileId === 'string' ? getProfile(profileId) : profileId;
      if (!profile) throw new Error(`Unknown profile: ${profileId}`);
      const overlay=isReliefOverlay(profile.id);
      if(overlay && provider.type!=='vector')throw httpError('Hillshade overlays support QLD and NSW elevation providers',400);
      const contours = provider.id === 'nsw' && usesNswContours(profile.id) && (profile.id === 'nsw-2m' || profile.contourDataset)
        ? contourSource(profile.contourDataset) : null;
      const relief = usesRelief(profile.id) && provider.type === 'vector'
        ? fallbackDataset(computedDatasets(profile.reliefDatasets||{}),provider.id,{regionRevision}) : null;
      const key = `${provider.id}/${profile.id}/${profile.rasterLayers || 'vector'}/${profile.noHillshade?'unshaded':'default'}/${provider.id==='canada'&&profile.renderedPng?'png':'style'}`;
      // Check file metadata on every access so edits take effect immediately.
      const stat = !overlay && !profile.styles?.[provider.id] && provider.stylePath ? await fs.stat(provider.stylePath) : null;
      const harmony = !overlay && HARMONY_PROFILES.has(profile.id) && ['nsw','vic'].includes(provider.id);
      const needsQldReference = !overlay && (['nsw','world'].includes(provider.id) || harmony);
      const groundStat = needsQldReference && !profile.styles?.qld ? await fs.stat(config.stylePath) : null;
      const worldContoursStat = !overlay && provider.id === 'vic' ? await fs.stat(worldStylePath(config)) : null;
      const stamp = (profile.token || '') + (stat ? `${stat.ino}/${stat.size}/${stat.mtimeMs}/${stat.ctimeMs}` : '')
        + (worldContoursStat ? `/world-contours:${worldContoursStat.ino}/${worldContoursStat.size}/${worldContoursStat.mtimeMs}/${worldContoursStat.ctimeMs}` : '')
        + (groundStat ? `/qld-ground:${groundStat.ino}/${groundStat.size}/${groundStat.mtimeMs}/${groundStat.ctimeMs}` : '')
        + (contours ? JSON.stringify({ source: contours, recipeVersion: profile.contourDataset.recipeVersion ?? 1 }) : '')
        + (relief ? JSON.stringify(relief) : '');
      const previous = entries.get(key);
      if (previous?.stamp === stamp) { hits++; return previous.promise; }
      const entry = { stamp };
      entry.promise = (overlay ? Promise.resolve({version:8,sources:{},layers:[]}) : getStyle(config, provider, profile.styles?.[provider.id])).then(async style => {
        loads++;
        if (!overlay && provider.id === 'qld') style = qldOverviewStyle(style, profile.styles?.nsw);
        if (!overlay && !profile.styles?.[provider.id]) style = applyProfile(style, provider, { ...profile, factor: profile.factor ?? 1 }, scaleValue);
        const qld = needsQldReference ? profile.styles?.qld || JSON.parse(await fs.readFile(config.stylePath, 'utf8')) : null;
        if (!overlay && provider.id === 'world') {
          const background = style.layers.find(layer => layer.id === 'qtopo-world-background');
          if (background) background.paint['background-color'] = qldBackgroundColor(qld);
        }
        if (harmony) style = harmonizeStateStyle(style, provider.id, qld);
        if (!overlay && provider.id === 'qld' && HARMONY_PROFILES.has(profile.id)) {
          style = qldOverviewContext(style, {nswStyle:profile.styles?.nsw});
        }
        if (!overlay) style = improveTrailVisibility(style, provider, scaleValue);
        if (provider.id === 'nsw' && !overlay && !profile.styles?.nsw) {
          const color = qldBackgroundColor(qld);
          for (const layer of style.layers) if (layer.type === 'background') layer.paint = { ...layer.paint, 'background-color': color };
        }
        if (contours) style = addNSWContours(style, contours, profile);
        // The generated Canadian overview has its own complete world pyramid;
        // a sparse CBMT parent level must not cap its independently cached tiles.
        const providerSources = Object.keys(style.sources).filter(id => style.sources[id].type === 'vector'&&id!==NSW_CONTOUR_SOURCE
          &&!(provider.id==='canada'&&id===CANADA_OVERVIEW_SOURCE)
          &&!(provider.id==='vic'&&id===VIC_CONTOUR_SOURCE));
        if (provider.id==='canada'&&profile.renderedPng) style=canadaWoodlandRasterStyle(style);
        if (relief) style = addRelief(style, relief, profile.id === 'default-computed-hillshade' ? COMPUTED_PRESET_OPACITY : 1);
        style = defaultHillshade(style,profile,provider);
        style = rasterLayerStyle(style, profile.rasterLayers);
        const prepare = value => {
          const revision = styleRevision(value, config, provider);
          const profileRevision=revision=>provider.type === 'raster' ? revision
            : hash(JSON.stringify({ revision, profile: profile.id, recipe: profile.revision }));
          const result={style:value,revision:profileRevision(revision)};
          const source=value.sources[RELIEF_SOURCE],url=source?.tiles?.[0];
          const snapshots=fallbackSnapshots(relief),snapshot=snapshots[provider.id];
          if(url&&snapshot) {
            const stable=structuredClone(value);
            stable.sources[RELIEF_SOURCE].tiles=[stableFallbackURL(url,snapshots)];
            const recipe=profileRevision(styleRevision(stable,config,provider));
            result.reliefSnapshot=snapshot;
            result.withReliefKey=key=>({...result,revision:hash(JSON.stringify({recipe,relief:key}))});
          }
          return result;
        };
        const base = prepare(style), variants = new Map();
        return { ...base, atZoom(zoom) {
          if (!variants.has(zoom)) {
            let variant = structuredClone(style);
            for (const id of providerSources) {
              if (!variant.sources[id]) continue;
              if (zoom === null) delete variant.sources[id];
              else variant.sources[id].maxzoom = Math.min(variant.sources[id].maxzoom, zoom);
            }
            if (zoom === null) {
              variant.layers = variant.layers.filter(layer => !providerSources.includes(layer.source));
              if ((!contours && !relief) || !Object.keys(variant.sources).length) variant = { version: 8, sources: {}, layers: [] };
              else if (!contours && variant.layers.every(layer => layer.type === 'background' || layer.source === RELIEF_SOURCE)) {
                delete variant.sprite; delete variant.glyphs;
              }
            }
            variants.set(zoom, prepare(variant));
          }
          return variants.get(zoom);
        } };
      }).catch(err => { if (entries.get(key) === entry) entries.delete(key); throw err; });
      entries.set(key, entry);
      return entry.promise;
    },
    async getAuto(providers, profileId = 'readable', { nswZoom, vicZoom, browser = false, regionDetail = null } = {}) {
      const profile = typeof profileId === 'string' ? getProfile(profileId) : profileId;
      if (!profile) throw new Error(`Unknown profile: ${profileId}`);
      if (nswZoom !== undefined && nswZoom !== null && (!Number.isInteger(nswZoom) || nswZoom < 0 || nswZoom > 22)) throw new Error('Invalid NSW native zoom');
      if (vicZoom !== undefined && vicZoom !== null && (!Number.isInteger(vicZoom) || vicZoom < 0 || vicZoom > 22)) throw new Error('Invalid Victoria native zoom');
      if (regionDetail !== null && (!Number.isInteger(regionDetail) || regionDetail < 0 || regionDetail > 22)) throw new Error('Invalid regional display zoom');
      // Compose complete, unshaded components first. In particular, raster
      // label/base selection and the selected default shade are applied ONCE.
      const componentProfile = { ...profile, noHillshade: true, rasterLayers: undefined };
      const autoRelief=usesRelief(profile.id)?fallbackDataset(computedDatasets(profile.reliefDatasets||{}),'auto',{regionRevision}):null;
      const [qld, nsw, world, canada, vic] = await Promise.all(['qld', 'nsw', 'world', 'canada', 'vic'].map(id => providers[id] ? cache.get(providers[id], id==='canada'&&!browser?{...componentProfile,renderedPng:true}:componentProfile) : null));
      const provider = { id: 'auto', type: 'vector', cacheId: hash(JSON.stringify(['qld', 'nsw', 'vic', 'world', 'world-contours', 'canada'].map(id => providers[id]?.cacheId))) };
      const stamp = JSON.stringify([qld.revision, nsw.revision, world.revision, canada?.revision, vic?.revision, provider.cacheId, regionRevision, profile.revision]);
      const key = JSON.stringify([profile.id, profile.rasterLayers || 'vector', !!profile.noHillshade, browser, regionDetail, vicZoom]);
      let entry = automatic.get(key);
      if (entry?.stamp !== stamp) {
        const variants = new Map();
        const variant = zoom => {
          if (!variants.has(zoom)) {
            let style = combineStyles({ qld: qld.style, nsw: (zoom === undefined ? nsw : nsw.atZoom(zoom)).style, world: world.style, canada: canada?.style,
              vic: (vicZoom === undefined ? vic : vicZoom === null ? null : vic?.atZoom(vicZoom))?.style }, { browser });
            if (usesRelief(profile.id)) {
              // One compositor owns every pixel: prepared regional DEM inside
              // its package/tile coverage, global Raster in the remaining area.
              const regional=new Set(Object.keys(style.sources).filter(id=>id.endsWith(`:${RELIEF_SOURCE}`)));
              style.layers=style.layers.filter(layer=>!regional.has(layer.source));
              for(const id of regional)delete style.sources[id];
              style=addRelief(style,autoRelief,profile.id==='default-computed-hillshade'?COMPUTED_PRESET_OPACITY:1);
              // Match the Default combined placement: retain regional fill
              // order, then shade once per pixel, with every label above it.
              const shade = style.layers.filter(layer => layer.id===RELIEF_SOURCE);
              style.layers = style.layers.filter(layer => !shade.includes(layer));
              const labels = style.layers.findIndex(layer => layer.type === 'symbol');
              style.layers.splice(labels < 0 ? style.layers.length : labels, 0, ...shade);
            }
            for (const source of Object.values(style.sources)) if (source.type === 'vector' && source.tiles) {
              source.tiles = source.tiles.map(url => {
                const [pathname, query] = url.split('?'), params = new URLSearchParams(query || '');
                if (!params.has('region')) return url;
                if (!canada && !vic && regionDetail !== null && regionDetail < 3 && params.get('region') === 'world') { params.delete('region'); params.delete('regionDetail'); params.delete('mask'); return `${pathname}${params.size ? '?' + params : ''}`; }
                // The browser caches PBFs independently of the style document.
                // A changed ownership polygon must also change the tile URL.
                params.set('mask', regionRevision);
                if (regionDetail !== null) params.set('regionDetail', String(regionDetail));
                return `${pathname}?${params}`;
              });
            }
            if (isReliefOverlay(profile.id)) style.layers = style.layers.filter(layer => layer.type !== 'background');
            style = defaultHillshade(style, profile, provider);
            const shade = style.layers.findIndex(layer => layer.id === 'qtopo-default-global-hillshade');
            if (shade >= 0) {
              // Later regional fills must not cover the one global overlay.
              // Native default shading sits above map geometry, below labels.
              const [layer] = style.layers.splice(shade, 1), labels = style.layers.findIndex(layer => layer.type === 'symbol');
              style.layers.splice(labels < 0 ? style.layers.length : labels, 0, layer);
            }
            style = rasterLayerStyle(style, profile.rasterLayers);
            const revision = hash(JSON.stringify({ revision: styleRevision(style, config, provider), regionRevision,
              profile: profile.id, recipe: profile.revision, regionDetail, nswZoom: zoom ?? (zoom === null ? null : 'native') }));
            const result = { style, revision, atZoom: variant }, stable = structuredClone(style);
            const source=stable.sources[RELIEF_SOURCE],snapshots=source?fallbackSnapshots(autoRelief):{};
            if(source)source.tiles=[stableFallbackURL(source.tiles[0],snapshots)];
            if (Object.keys(snapshots).length) {
              const recipe = hash(JSON.stringify({ renderVersion:NATIVE_RENDER_VERSION, style:stable, regionRevision, profile:profile.id, recipe:profile.revision,
                config:[config.tilePx,config.labelScale,config.metatileSize,config.renderBufferPx], provider:provider.cacheId }));
              result.reliefSnapshots = snapshots;
              result.withReliefKeys = keys => ({ ...result, revision:hash(JSON.stringify({recipe,keys})) });
            }
            variants.set(zoom, result);
          }
          return variants.get(zoom);
        };
        entry = { stamp, variant }; automatic.set(key, entry);
      }
      return entry.variant(nswZoom);
    },
    get stats() { return { loads, hits, providers: entries.size }; },
  };
  return cache;
}
module.exports = { seedStyles, getStyle, absoluteStyle, renderStyle, styleRevision, scaleValue, createStyleCache };
