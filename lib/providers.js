const crypto = require('node:crypto');
const path = require('node:path');
const QLD = 'https://spatial.information.qld.gov.au/arcgis/rest/services/Hosted/Basemaps_QldBase_Topographic/VectorTileServer';
const NSW = 'https://portal.spatial.nsw.gov.au/vectortileservices/rest/services/Hosted/NSW_BaseMap_VectorTile/VectorTileServer';
const NSW_TOPO = 'https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Topo_Map/MapServer';
const VIC = 'https://tiles-ap1.arcgis.com/P744lA0wf4LlBZ84/arcgis/rest/services/Vicmap_Vector_Tile_Basemap_Colour_WM/VectorTileServer';
const TAS_TOPO = 'https://services.thelist.tas.gov.au/arcgis/rest/services/Basemaps/Topographic/MapServer';
const SA_TOPO = 'https://basemap.geohub.sa.gov.au/server/rest/services/BaseMaps/Topographic_wmas/MapServer';
const WORLD = 'https://basemaps.arcgis.com/arcgis/rest/services';
const CANADA = 'https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer';
const WORLD_BOUNDS = [-180, -85.0511287798066, 180, 85.0511287798066];
// Viewer/GPS range, separate from the upstream's native vector tile pyramid.
const MAX_MAP_ZOOM = 18;
const hash = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 20);
function createProviders(config) {
  const providers = {
    qld: {
      id: 'qld', name: 'Queensland Topographic', type: 'vector',
      upstream: config.qldUpstream || `${QLD}/tile/{z}/{y}/{x}.pbf`, resourceBase: `${QLD}/resources`,
      stylePath: config.stylePath, seed: 'style.json', minzoom: 2, maxzoom: 19,
      bounds: [137.8, -29.2, 162.7, -9], center: [153.03, -27.47], zoom: 10,
      attribution: '© State of Queensland',
    },
    nsw: {
      id: 'nsw', name: 'NSW Topographic (vector)', type: 'vector',
      upstream: `${NSW}/tile/{z}/{y}/{x}.pbf`, resourceBase: `${NSW}/resources`,
      tileMap: `${NSW}/tilemap?f=json`,
      stylePath: path.join(config.styleDir, 'nsw.style.json'), seed: 'nsw.style.json', minzoom: 3, maxzoom: 22,
      bounds: [140.99, -37.6, 159.3, -28.15], center: [150.31, -33.72], zoom: 11,
      attribution: '© State of New South Wales (Spatial Services)',
    },
    'nsw-topo': {
      id: 'nsw-topo', name: 'NSW Topographic (map sheets)', type: 'raster',
      upstream: `${NSW_TOPO}/tile/{z}/{y}/{x}?blankTile=false`,
      minzoom: 0, maxzoom: 16, tileSize: 256,
      bounds: [140.99, -37.6, 159.3, -28.15], center: [150.31, -33.72], zoom: 12,
      attribution: '© State of New South Wales (Spatial Services)',
    },
    vic: {
      id: 'vic', name: 'Victoria Colour', type: 'vector', previewOnly: true,
      note: 'Vicmap vector preview. Contours are not included in this basemap.',
      upstream: `${VIC}/tile/{z}/{y}/{x}.pbf`, resourceBase: `${VIC}/resources`,
      tileMap: `${VIC}/tilemap?f=json`,
      stylePath: path.join(config.styleDir, 'vic.style.json'), seed: 'vic.style.json', minzoom: 0, maxzoom: 23,
      bounds: [140.95, -39.2, 150.05, -33.95], center: [147.275, -36.865], zoom: 12,
      attribution: 'Vicmap © State of Victoria (Department of Transport and Planning), CC BY 4.0',
    },
    'tas-topo': {
      id: 'tas-topo', name: 'Tasmania Topographic', type: 'raster', previewOnly: true, bakedHillshade: true,
      note: 'LIST raster topo preview; contours, labels and hillshade are baked into the image.',
      upstream: `${TAS_TOPO}/tile/{z}/{y}/{x}`,
      minzoom: 0, maxzoom: 18, tileSize: 256,
      bounds: [143.5, -44, 149, -39], center: [145.94, -41.68], zoom: 12,
      attribution: 'Creative Commons BY 3.0 AU © State of Tasmania (the LIST)',
    },
    'sa-topo': {
      id: 'sa-topo', name: 'South Australia Topographic', type: 'raster', previewOnly: true, bakedHillshade: true,
      note: 'Location SA raster topo preview; contours, labels and hillshade are baked into the image.',
      upstream: `${SA_TOPO}/tile/{z}/{y}/{x}`,
      minzoom: 0, maxzoom: 18, tileSize: 256,
      bounds: [128.9, -38.1, 141.05, -25.9], center: [138.713, -34.974], zoom: 12,
      attribution: 'Government of South Australia — Location SA Topographic, sourced 2 December 2026',
    },
    canada: {
      id: 'canada', name: 'Canada Topographic (CBMT)', type: 'vector',
      upstream: `${CANADA}/tile/{z}/{y}/{x}.pbf`, resourceBase: `${CANADA}/resources`,
      tileMap: `${CANADA}/tilemap?f=json`,
      // The selected federal style uses an item sprite, with a versioned stem.
      spriteUrl: 'https://www.arcgis.com/sharing/rest/content/items/800d755712e8415aab301b9d55bc2800/resources/sprites/sprite-1755271409612',
      stylePath: path.join(config.styleDir, 'canada.style.json'), seed: 'canada.style.json',
      minzoom: 0, maxzoom: 23, bounds: [-180, -85, 180, 85.0511], center: [-123.04, 49.94], zoom: 11,
      attribution: 'Map data © OpenStreetMap contributors and © His Majesty the King in Right of Canada, as represented by the Minister of Natural Resources Canada · Open Government Licence – Canada',
    },
    world: {
      id: 'world', name: 'World Topographic', type: 'vector',
      upstream: `${WORLD}/World_Basemap_v2/VectorTileServer/tile/{z}/{y}/{x}.pbf`,
      resourceBase: `${WORLD}/World_Basemap_v2/VectorTileServer/resources`,
      spriteBase: 'https://cdn.arcgis.com/sharing/rest/content/items/d38e980fc20141a49231b9fcea1c9bc0/resources/sprites',
      stylePath: path.join(config.styleDir, 'world.style.json'), seed: 'world.style.json',
      minzoom: 0, maxzoom: 18, nativeMaxzoom: 16, bounds: [...WORLD_BOUNDS], center: [153.03, -27.47], zoom: 4,
      attribution: 'Sources: Esri, TomTom, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors, and the GIS User Community',
    },
    'world-contours': {
      id: 'world-contours', name: 'World Contours', type: 'vector', hidden: true,
      upstream: `${WORLD}/World_Contours_v2/VectorTileServer/tile/{z}/{y}/{x}.pbf`,
      resourceBase: `${WORLD}/World_Basemap_v2/VectorTileServer/resources`,
      spriteBase: 'https://cdn.arcgis.com/sharing/rest/content/items/d38e980fc20141a49231b9fcea1c9bc0/resources/sprites',
      stylePath: path.join(config.styleDir, 'world.style.json'), seed: 'world.style.json',
      minzoom: 0, maxzoom: 16, bounds: [...WORLD_BOUNDS], center: [0, 0], zoom: 4,
      attribution: 'Contours: Esri and the GIS User Community',
    },
    'world-hillshade': {
      id: 'world-hillshade', name: 'Global vector hillshade', type: 'vector', hidden: true,
      upstream: `${WORLD}/World_Hillshade_v2/VectorTileServer/tile/{z}/{y}/{x}.pbf`,
      minzoom: 0, maxzoom: 18, nativeMaxzoom: 16, bounds: [...WORLD_BOUNDS], center: [0, 0], zoom: 4,
      attribution: 'Vector hillshade: Esri and the GIS User Community',
    },
  };
  for (const p of Object.values(providers)) {
    if (!/^https?:\/\//.test(p.upstream) || !['{z}', '{x}', '{y}'].every(k => p.upstream.includes(k))) throw new Error(`Invalid tile URL template for ${p.id}`);
    p.cacheId = hash(p.upstream);
  }
  if (!Object.hasOwn(providers, config.defaultProvider)) throw new Error(`Unknown DEFAULT_PROVIDER: ${config.defaultProvider}`);
  return providers;
}
function tileURL(p, z, x, y) { return p.upstream.replaceAll('{z}', z).replaceAll('{x}', x).replaceAll('{y}', y); }
function parseTile(params, maxzoom = 22) {
  if (![params.z, params.x, params.y].every(v => /^\d+$/.test(v))) return null;
  const [z, x, y] = [params.z, params.x, params.y].map(Number);
  if (![z, x, y].every(Number.isSafeInteger) || z > maxzoom || x >= 2 ** z || y >= 2 ** z) return null;
  return { z, x, y };
}
module.exports = { createProviders, tileURL, parseTile, hash, MAX_MAP_ZOOM };
