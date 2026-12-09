import { effectiveMapMinZoom, FIRST_FLAT_ZOOM, setBasemapMinZoom } from './map-globe.mjs';

function project([lng, lat]) {
  return [(lng + 180) / 360, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2];
}
function contains(points, x, y) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i], [xj, yj] = points[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function createStateSelector(coverage) {
  const polygons = coverage.features.flatMap(({ geometry, properties }) => (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates)
    .map(polygon => {
      const rings = polygon.map(ring => ring.map(project));
      const box = rings[0].reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
      return { region: properties?.region || 'nsw', rings, box };
    }));
  const fullRegions = coverage.features.some(f => f.properties?.region === 'qld');
  return ({ lng, lat }) => {
    const longitude = ((lng + 180) % 360 + 360) % 360 - 180;
    const [x, y] = project([longitude, lat]);
    for (const region of ['nsw', 'qld']) if (polygons.some(p => p.region === region && x >= p.box[0] && y >= p.box[1] && x <= p.box[2] && y <= p.box[3]
      && contains(p.rings[0], x, y) && !p.rings.slice(1).some(hole => contains(hole, x, y)))) return region;
    return !fullRegions && longitude >= 137.8 && longitude <= 162.7 && lat >= -29.2 && lat <= -9 ? 'qld' : 'world';
  };
}
export function selectPreview(provider, mode) {
  return { provider, mode: provider.type === 'raster' ? 'raster' : mode };
}

// Automatic cartography chooses the source per geographic feature/tile.
export function automaticPreviewProvider(provider) { return provider; }

const sourceLabels = {
  qld: 'Queensland', nsw: 'NSW', 'nsw-topo': 'NSW (map sheets)',
  vic: 'Victoria', 'tas-topo': 'Tasmania', 'sa-topo': 'South Australia',
  canada: 'Canada', world: 'World',
};
export const basemapSourceLabel = provider => sourceLabels[provider.id] ?? provider.name;

export function previewProviders(providers, mode) {
  return providers.filter(provider => mode === 'raster' || provider.type !== 'raster');
}
export function providerForPreviewMode(providers, current, mode) {
  const available = previewProviders(providers, mode);
  return available.find(provider => provider.id === current?.id) || available.find(provider => provider.id === 'auto') || available[0];
}

// Tile bounds can be global for a regional publisher that includes context.
const regionalViewBounds = { canada: [-141.25, 41.5, -52, 84] };
const regionalFlights = new WeakMap();
const regionalPanLimits = new WeakMap();
function setRegionalPanLimit(map, bounds) {
  const key = bounds?.join(',');
  if (regionalPanLimits.get(map) === key) return;
  if (!bounds) {
    regionalPanLimits.delete(map);
    map.setTransformConstrain(null);
    return;
  }
  regionalPanLimits.set(map, key);
  const [w,s,e,n] = bounds;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  // Constrain the centre, not the whole viewport: setMaxBounds would force
  // extra zoom-in whenever the region and viewport have different shapes.
  map.setTransformConstrain((center, zoom) => {
    const lng = clamp(center.lng,w,e), lat = clamp(center.lat,s,n);
    return {
      center: center.lng === lng && center.lat === lat ? center : new center.constructor(lng,lat),
      zoom: clamp(zoom,map.getMinZoom(),map.getMaxZoom()),
    };
  });
}
export function applyBasemapRegionView(map, provider, { recenter = false } = {}) {
  if (!map) return;
  const active = regionalFlights.get(map);
  if (active) {
    if (!recenter && active.provider === provider?.id) return;
    map.off('moveend', active.arrive);
    regionalFlights.delete(map);
    map.stop();
  }
  const extent = !['auto', 'world'].includes(provider?.id) &&
    (regionalViewBounds[provider?.id] || provider?.bounds);
  const valid = Array.isArray(extent) && extent.length === 4 && extent.every(Number.isFinite) &&
    extent[0] < extent[2] && extent[1] < extent[3] && extent[2] - extent[0] < 360;
  if (!valid) {
    setRegionalPanLimit(map,null);
    setBasemapMinZoom(map,0);
    return;
  }
  const [west, south, east, north] = extent;
  const size = map.getContainer();
  const padding = Math.floor(Math.min(32, size.clientWidth / 10, size.clientHeight / 10));
  const fit = map.cameraForBounds([[west, south], [east, north]], { padding, bearing: 0 });
  if (!fit || !Number.isFinite(fit.zoom)) return;
  const floor = Math.max(0, fit.zoom);
  const minimum = effectiveMapMinZoom(map,floor);
  const { lng, lat } = map.getCenter();
  const lon = ((lng + 180) % 360 + 360) % 360 - 180;
  // Canada's full extent fits at globe scale and its Mercator midpoint
  // over-emphasizes the Arctic. Start with a useful view of the country
  // while keeping the full-extent floor for deliberate zoom-out.
  const target = provider.id === 'canada'
    ? { center: [-107.29558233224446, 58.43889349408698], zoom: Math.max(minimum, 3.5127700712211753), bearing: 0, pitch: 0 }
    : { center: fit.center, zoom: minimum, bearing: 0, pitch: 0 };
  if (recenter) {
    // Let a long flight zoom out en route, then restore this region's floor.
    map.stop();
    setRegionalPanLimit(map,null);
    setBasemapMinZoom(map,0);
    const arrive = () => {
      regionalFlights.delete(map);
      setBasemapMinZoom(map,floor);
      setRegionalPanLimit(map,extent);
    };
    regionalFlights.set(map, { provider: provider.id, arrive });
    map.once('moveend', arrive);
    map.flyTo({ ...target, duration: 1000 });
    return;
  }
  if (lon < west || lon > east || lat < south || lat > north) {
    if (map.getMinZoom() > minimum) setBasemapMinZoom(map,floor);
    map.jumpTo(target);
  }
  setBasemapMinZoom(map,floor);
  setRegionalPanLimit(map,extent);
}

// This remains an external tile recipe, but is no longer a separate live map.
export const liveBasemapId=id=>['default-vector-hillshade','default-computed-hillshade'].includes(id)?'default':id;
export const isCopyOnlyBasemap=profile=>['default-vector-hillshade','default-computed-hillshade'].includes(profile?.id);
export function vectorHillshadeCopyProfile(profiles,profile) {
  return ['default','readable'].includes(liveBasemapId(profile?.id))
    ?profiles?.find(p=>p.id==='default-vector-hillshade'):undefined;
}
export function computedHillshadeCopyURL(profile,provider={id:'auto'}) {
  if(provider.type==='raster')return undefined;
  return provider.id==='auto'?profile?.rasterComputeHillshade
    :profile?.rasterComputeHillshadeProvider?.replace('{provider}',encodeURIComponent(provider.id));
}

export function glo30HillshadeCopyURL(profile,provider={id:'auto'},opacity) {
  if(provider.type==='raster'||!Number.isFinite(opacity)||opacity<0||opacity>1)return undefined;
  const template=provider.id==='auto'?profile?.rasterGlo30Hillshade
    :profile?.rasterGlo30HillshadeProvider?.replace('{provider}',encodeURIComponent(provider.id));
  return template?.replace('{opacity}',String(Math.round(opacity*100)));
}

export function mapterhornHillshadeCopyURL(profile,provider={id:'auto'},opacity) {
  if(provider.type==='raster'||!Number.isFinite(opacity)||opacity<0||opacity>1)return undefined;
  const template=provider.id==='auto'?profile?.rasterMapterhornHillshade
    :profile?.rasterMapterhornHillshadeProvider?.replace('{provider}',encodeURIComponent(provider.id));
  return template?.replace('{opacity}',String(Math.round(opacity*100)));
}

// Tile zoom can round up before the camera reaches z6, especially during
// the globe transition. Use the camera threshold shared with the style, not
// native tile zoom, to decide whether World should leave regional holes.
const REGIONAL_SOURCE = /[?&]region=(?:qld|nsw|vic|canada|world)(?:&|$)/;
const isWorldOverview = url => url.searchParams.get('region') === 'world' && url.searchParams.get('worldOverview') === '1';
export function regionalTileURL(value, zoom) {
  if (!REGIONAL_SOURCE.test(value) || !Number.isFinite(zoom)) return value;
  const url = new URL(value, 'http://local.invalid');
  const overview = isWorldOverview(url);
  if (overview) url.searchParams.delete('worldOverview');
  if (url.searchParams.get('region') === 'world' && zoom < (overview ? FIRST_FLAT_ZOOM : 3)) {
    url.searchParams.delete('region'); url.searchParams.delete('regionDetail'); url.searchParams.delete('mask');
  } else url.searchParams.set('regionDetail', String(Math.max(0, Math.min(22, Math.ceil(zoom)))));
  return value.startsWith('/') ? url.pathname + url.search : url.href;
}

function regionalDetailKey(zoom) {
  return zoom < 3 ? 'overview' : zoom <= 5 ? 'coarse' : zoom <= 8 ? 'medium' : zoom <= 11 ? 'fine' : 'exact';
}

// An overzoomed source can keep the same native tile across display zooms.
// Refresh it at mask changes. At z6 only the World overview needs a refresh:
// the regional sources are already clipped and their style layers just appear.
export function attachRegionalTileRefresh(map) {
  let detail, overview;
  const loaded=()=>{const zoom=map.getZoom();detail=regionalDetailKey(zoom);overview=zoom<FIRST_FLAT_ZOOM;};
  loaded();
  const changed=()=>{
    const zoom=map.getZoom(), next=regionalDetailKey(zoom), nextOverview=zoom<FIRST_FLAT_ZOOM;
    const detailChanged=next!==detail, overviewChanged=nextOverview!==overview;
    if(!detailChanged&&!overviewChanged)return;
    detail=next;overview=nextOverview;
    for(const [id,source]of Object.entries(map.getStyle()?.sources||{})) {
      if(source.type!=='vector')continue;
      if(source.tiles?.some(value=>{
        if(!REGIONAL_SOURCE.test(value))return false;
        return isWorldOverview(new URL(value,'http://local.invalid')) ? overviewChanged || (detailChanged && !overview) : detailChanged;
      }))map.refreshTiles(id);
    }
  };
  map.on('zoomend',changed);map.on('style.load',loaded);
  const dispose=()=>{map.off('zoomend',changed);map.off('style.load',loaded);map.off('remove',dispose);};
  map.on('remove',dispose);
  return dispose;
}

// Named shaded basemaps use an unshaded base in the browser, where overlays
// remain independently adjustable. Their copy URLs keep the baked shading.
export function basemapRasterPreviewURL(profile, provider, origin) {
  if(provider.type==='raster')return provider.raster;
  if(provider.id==='auto')return profile.rasterNoHillshade||profile.raster;
  if(profile.rasterNoHillshadeProvider)return profile.rasterNoHillshadeProvider.replace('{provider}',encodeURIComponent(provider.id));
  return `${origin}/raster/${profile.id}/${provider.id}/{z}/{x}/{y}.png`;
}

export function basemapRasterExportURL(profile, provider, origin, { unshaded = false } = {}) {
  if(provider.type==='raster')return provider.raster;
  if(provider.id==='auto')return unshaded ? profile.rasterNoHillshade || profile.raster : profile.rasterReady || profile.raster;
  if(unshaded&&profile.rasterNoHillshadeProvider)return profile.rasterNoHillshadeProvider.replace('{provider}',encodeURIComponent(provider.id));
  return `${origin}/raster/${profile.id}/${provider.id}/{z}/{x}/{y}.png`;
}

export function basemapOverlaySettings(profile, value, {initial=false,mode='vector',params}={}) {
  if(initial&&params?.has('hillshade'))return value;
  // Basemap selection and copying never change live overlay preferences.
  // Fresh web views use Mapterhorn; explicit URLs retain their choice.
  if(!initial)return value;
  return {...value,hillshade:'mapterhorn',hillshadeOpacity:params?.has('shadeOpacity')?value.hillshadeOpacity:0.6};
}

// The source's inseparable shading replaces the live overlay only while that
// source is selected. Keep the original settings for controls and shared URLs.
export function basemapDisplayOverlays(provider,value) {
  return provider?.bakedHillshade ? {...value,hillshade:'off'} : value;
}

export function basemapCopyLabel(profile) {
  const shade=profile?.rasterShade;
  if(!shade||!['light','global-vector'].includes(shade.mode))return 'Copy basemap URL';
  if(shade.mode==='global-vector')return 'Copy with vector hillshade';
  return `Copy with ESRI hillshade · ${Math.round(shade.opacity*100)}%`;
}
