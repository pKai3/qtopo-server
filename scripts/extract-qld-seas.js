#!/usr/bin/env node
// Extract the publisher's offshore footprint from cached QTopo vector tiles.
// Usage: node scripts/extract-qld-seas.js <QLD vector cache namespace>
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const polygon = require('polygon-clipping');
const { normalizeVectorValues } = require('../lib/vector-values');

async function main() {
  const root = process.argv[2];
  if (!root) throw new Error('Provide the QLD vector cache namespace containing z/x/y.pbf files');
  const { VectorTile } = await import('@mapbox/vector-tile');
  const { PbfReader } = await import('pbf');
  const source = 'https://spatial.information.qld.gov.au/arcgis/rest/services/Hosted/Basemaps_QldBase_Topographic/VectorTileServer';
  const geometries = [], tiles = [];
  for (const x of [28, 29, 30]) for (const y of [16, 17, 18]) {
    const bytes = fs.readFileSync(path.join(root, '5', String(x), `${y}.pbf`));
    const decoded = bytes[0] === 31 && bytes[1] === 139 ? gunzipSync(bytes) : bytes;
    const tile = new VectorTile(new PbfReader(normalizeVectorValues(decoded)));
    const layer = tile.layers.Seas;
    tiles.push({ z: 5, x, y, url: `${source}/tile/5/${y}/${x}.pbf`,
      sha256: createHash('sha256').update(decoded).digest('hex') });
    for (let i = 0; i < (layer?.length || 0); i++) {
      const geometry = layer.feature(i).toGeoJSON(x, y, 5).geometry;
      if (!['Polygon', 'MultiPolygon'].includes(geometry.type)) throw new Error('Seas must contain polygons');
      geometries.push(geometry.coordinates);
    }
  }
  if (!geometries.length) throw new Error('The supplied tiles contain no Seas geometry');
  const coordinates = polygon.union(...geometries);
  const result = {
    type: 'FeatureCollection',
    source, sourceLayer: 'Seas', copyright: '© State of Queensland',
    description: 'Native QTopo offshore water footprint at zoom 5. Its intentionally coarse outer edge is retained; this is display coverage, not a maritime jurisdiction boundary.',
    build: { command: 'node scripts/extract-qld-seas.js <QLD vector cache namespace>', tiles },
    features: [{ type: 'Feature', properties: { region: 'qld-seas' },
      geometry: { type: 'MultiPolygon', coordinates } }],
  };
  const output = path.join(__dirname, '../assets/qld-native-seas.geojson');
  fs.writeFileSync(output, `${JSON.stringify(result)}\n`);
  console.log(`Wrote ${output} (${fs.statSync(output).size.toLocaleString()} bytes; ${coordinates.length} polygons)`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
