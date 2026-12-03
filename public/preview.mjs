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

// Match routing's Canadian map region. The combined automatic style contains
// Australian regional maps and a world fallback, so Canada needs its own style.
export function automaticPreviewProvider(provider, providers, {lng,lat}) {
  const longitude=((lng+180)%360+360)%360-180;
  return provider.id==='auto'&&longitude>=-141&&longitude<=-52&&lat>=41&&lat<=84
    ?providers.find(item=>item.id==='canada')||provider:provider;
}

export function previewProviders(providers, mode) {
  return providers.filter(provider => mode === 'raster' || provider.type !== 'raster');
}
export function providerForPreviewMode(providers, current, mode) {
  const available = previewProviders(providers, mode);
  return available.find(provider => provider.id === current?.id) || available.find(provider => provider.id === 'auto') || available[0];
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

// All providers use one display-scale mask even when their native tiles are
// overzoomed differently. Below z3 World supplies the overview features absent
// from NSW's empty z2 tiles and QLD's very sparse z2 data.
export function regionalTileURL(value, zoom) {
  if (!value.includes('region=') || !Number.isFinite(zoom)) return value;
  const url = new URL(value, 'http://local.invalid');
  if (!['qld', 'nsw', 'world'].includes(url.searchParams.get('region'))) return value;
  if (zoom < 3 && url.searchParams.get('region') === 'world') {
    url.searchParams.delete('region'); url.searchParams.delete('regionDetail'); url.searchParams.delete('mask');
  } else url.searchParams.set('regionDetail', String(Math.max(0, Math.min(22, Math.ceil(zoom)))));
  return value.startsWith('/') ? url.pathname + url.search : url.href;
}

function regionalDetailKey(zoom) {
  return zoom < 3 ? 'overview' : zoom <= 5 ? 'coarse' : zoom <= 8 ? 'medium' : zoom <= 11 ? 'fine' : 'exact';
}

// An overzoomed source can keep the same native tile across several display
// zooms. Refresh it when the shared boundary detail changes, without reloading
// unrelated hillshade, terrain or route sources.
export function attachRegionalTileRefresh(map) {
  let detail=regionalDetailKey(map.getZoom());
  const loaded=()=>{detail=regionalDetailKey(map.getZoom());};
  const changed=()=>{
    const next=regionalDetailKey(map.getZoom());
    if(next===detail)return;
    detail=next;
    for(const [id,source]of Object.entries(map.getStyle()?.sources||{})) {
      if(source.type==='vector'&&source.tiles?.some(url=>/[?&]region=(?:qld|nsw|world)(?:&|$)/.test(url)))map.refreshTiles(id);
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
  // Fresh web views use raster hillshade at 70%; saved URLs retain their choice.
  if(!initial)return value;
  return {...value,hillshade:'light',hillshadeOpacity:params?.has('shadeOpacity')?value.hillshadeOpacity:0.7};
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
  return `Copy with raster hillshade · ${Math.round(shade.opacity*100)}%`;
}
