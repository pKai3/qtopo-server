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
  const polygons = coverage.features.flatMap(({ geometry }) => geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates)
    .map(polygon => polygon.map(ring => ring.map(project)));
  return ({ lng, lat }) => {
    const longitude=((lng + 180) % 360 + 360) % 360 - 180;
    const [x, y] = project([longitude, lat]);
    if(polygons.some(([outer, ...holes]) => contains(outer, x, y) && !holes.some(hole => contains(hole, x, y))))return 'nsw';
    return longitude>=137.8&&longitude<=162.7&&lat>=-29.2&&lat<=-9?'qld':'world';
  };
}
export function selectPreview(provider, mode) {
  return { provider, mode: provider.type === 'raster' ? 'raster' : mode };
}

// Named shaded basemaps use an unshaded base in the browser, where overlays
// remain independently adjustable. Their copy URLs keep the baked shading.
export function basemapRasterPreviewURL(profile, provider, origin) {
  if(provider.id==='auto')return profile.rasterNoHillshade||profile.raster;
  if(profile.rasterNoHillshadeProvider)return profile.rasterNoHillshadeProvider.replace('{provider}',encodeURIComponent(provider.id));
  return `${origin}/raster/${profile.id}/${provider.id}/{z}/{x}/{y}.png`;
}

export function basemapOverlaySettings(profile, value, {initial=false,mode='vector',params}={}) {
  if(initial&&params?.has('hillshade'))return value;
  const vector=profile?.hillshadeMode==='global-vector';
  // Existing profiles keep their current overlay preferences. Preserve the
  // original Light default for a new raster-preview session.
  if(!vector&&!(initial&&mode==='raster'))return value;
  const hillshade=vector?'global-vector':'light';
  const opacity=vector?profile.rasterShade?.opacity??0.7:0.7;
  return {...value,hillshade,hillshadeOpacity:initial&&params?.has('shadeOpacity')?value.hillshadeOpacity:opacity};
}

export function basemapCopyLabel(profile) {
  const shade=profile?.rasterShade;
  if(!shade||!['light','global-vector'].includes(shade.mode))return 'Copy basemap URL';
  const opacity=Math.round(shade.opacity*(shade.styleOpacityScale??1)*100);
  return `Copy with ${shade.mode==='global-vector'?'vector':'raster'} hillshade · ${opacity}%`;
}
