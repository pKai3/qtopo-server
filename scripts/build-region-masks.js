#!/usr/bin/env node
// Rebuild after changing assets/basemap-regions.geojson or the ABS Victoria land input. The gzip contains no
// timestamps or environment-specific paths, so identical source yields bytes
// identical across runs. --check verifies the checked-in derived asset.
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { buildRegionMaskAsset } = require('../lib/vector-regions');

function build({ sourcePath = path.join(__dirname, '../assets/basemap-regions.geojson'),
  outputPath = path.join(__dirname, '../assets/basemap-region-masks.json.gz'), check = false } = {}) {
  const source = fs.readFileSync(sourcePath), asset = buildRegionMaskAsset(source,{sourcePath});
  const json = Buffer.from(JSON.stringify(asset)), compressed = gzipSync(json, { level: 9 });
  if (check) {
    if (!fs.existsSync(outputPath) || !fs.readFileSync(outputPath).equals(compressed)) throw new Error('Prepared regional masks are stale. Run node scripts/build-region-masks.js.');
  } else {
    const temporary = `${outputPath}.${process.pid}.tmp`;
    try { fs.writeFileSync(temporary, compressed); fs.renameSync(temporary, outputPath); }
    finally { fs.rmSync(temporary, { force: true }); }
  }
  return { sourceSha256: asset.sourceSha256, regionRevision: asset.regionRevision, bytes: compressed.length, uncompressedBytes: json.length };
}

if (require.main === module) {
  try {
    const options = {}, args = process.argv.slice(2);
    while (args.length) {
      const flag = args.shift();
      if (flag === '--check') options.check = true;
      else if (['--source', '--output'].includes(flag) && args[0] && !args[0].startsWith('--')) options[flag === '--source' ? 'sourcePath' : 'outputPath'] = args.shift();
      else throw new Error('Usage: node scripts/build-region-masks.js [--check] [--source file] [--output file]');
    }
    process.stdout.write(`${JSON.stringify(build(options))}\n`);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
module.exports = { build };
