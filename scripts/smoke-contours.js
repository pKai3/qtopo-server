const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createCanvas, loadImage } = require('canvas');
const origin = 'http://127.0.0.1:' + (process.env.PORT || 8080);
const root = process.env.NSW_CONTOURS_DIR || path.join(process.env.DATA_DIR || '/data', 'contours/nsw');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function main() {
  let status;
  for (let attempt = 0; attempt < 120; attempt++) {
    try { status = await (await fetch(origin + '/api/contours')).json(); } catch {}
    if (status?.available && status.phase === 'ready') break;
    await pause(500);
  }
  assert.equal(status?.phase, 'ready', JSON.stringify(status));
  assert.equal(status.completedSheets, 1);
  assert.equal((await fetch(origin + '/readyz')).status, 200);
  const catalog = await (await fetch(origin + '/api/providers')).json();
  assert.equal(catalog.defaultProfile, 'default');
  assert.ok(catalog.profiles.some(profile => profile.id === 'nsw-2m'));
  const style = await (await fetch(origin + '/styles/nsw.json')).json();
  const source = style.sources['nsw-2m-contours'];
  const explicit = await (await fetch(origin + '/styles/nsw-2m/nsw.json')).json();
  assert.deepEqual(source, explicit.sources['nsw-2m-contours']);
  assert.equal(source.maxzoom, 16);
  assert.ok(style.layers.some(layer => layer.id === 'nsw-2m-contours-2m'));
  const fallback=style.layers.filter(layer=>['Contours','Contours/label'].includes(layer['source-layer']));
  assert.ok(fallback.length,'native contours remain available outside the small prepared sheet');
  const fallbackSources=new Set(fallback.map(layer=>layer.source));
  assert.equal(fallbackSources.size,1,'fallback lines and labels share one clipped native source');
  for(const id of fallbackSources) {
    assert.notEqual(id,'esri');assert.notEqual(id,'nsw-2m-contours');
    const native=style.sources[id];assert.equal(native.sparse,true);
    assert.deepEqual(native.bounds,style.sources.esri.bounds,'the fallback retains full native coverage');
    for(const tile of native.tiles) {
      const url=new URL(tile);assert.deepEqual(url.searchParams.getAll('excludeContours'),[source.bounds.join(',')]);
      assert.equal(url.searchParams.get('sparse'),'1');
    }
  }
  const mobile = await (await fetch(origin + '/styles/mobile/nsw.json')).json();
  assert.deepEqual(mobile.sources['nsw-2m-contours'], source);
  const contourLabel = layer => layer.id === 'nsw-2m-contours-10m-label';
  assert.ok(mobile.layers.find(contourLabel).layout['text-size'] > style.layers.find(contourLabel).layout['text-size']);
  await fs.mkdir('/tmp/smoke', { recursive: true });
  for (const [profile, zoom] of [['default-no-hillshade', 16], ['default-no-hillshade', 18], ['mobile', 16], ['mobile', 18]]) {
    const n = 2 ** zoom, x = Math.floor((150.314 + 180) / 360 * n);
    const y = Math.floor((1 - Math.asinh(Math.tan(-33.6767 * Math.PI / 180)) / Math.PI) / 2 * n);
    const route = `/${profile}/${zoom}/${x}/${y}.png`;
    const response = await fetch(origin + route, { signal: AbortSignal.timeout(120000) });
    assert.equal(response.status, 200, await (response.ok ? Promise.resolve('') : response.text()));
    // Public aliases deliberately retain their original internal cache IDs.
    assert.equal(response.headers.get('x-qtopo-profile'), profile === 'mobile' ? 'mobile-3x' : 'readable');
    const png = Buffer.from(await response.arrayBuffer()), image = await loadImage(png);
    assert.equal(image.width, Number(process.env.TILE_PX || 1024));
    const canvas = createCanvas(image.width, image.height), context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    const project=(lon,lat)=>[((lon+180)/360*n-x)*image.width,((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n-y)*image.height];
    const [left,top]=project(source.bounds[0],source.bounds[3]),[right,bottom]=project(source.bounds[2],source.bounds[1]);
    assert.ok(right>0&&left<image.width&&bottom>0&&top<image.height,'sample intersects the prepared footprint');
    let brown = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      // Restrict evidence to the prepared footprint: the retained native
      // contours outside it must not let missing generated lines pass.
      const pixel=i/4,px=pixel%image.width+.5,py=Math.floor(pixel/image.width)+.5;
      if(px<=left+2||px>=right-2||py<=top+2||py>=bottom-2)continue;
      // No global shading changes the fixture's known contour colours.
      if (pixels[i] > pixels[i + 1] + 15 && pixels[i + 1] > pixels[i + 2] + 10 && pixels[i + 3] === 255) brown++;
    }
    assert.ok(brown > 30, `Prepared contours missing from ${profile} native z${zoom} output (${brown} pixels)`);
    assert.deepEqual(Buffer.from(await (await fetch(origin + route)).arrayBuffer()), png);
    const filename = profile === 'mobile' ? 'contours-mobile' : 'contours';
    await fs.writeFile(`/tmp/smoke/${filename}-z${zoom}.png`, png);
    console.log(`Prepared 2 m contours rendered for ${profile} at z${zoom}: ${brown} contour-coloured pixels`);
  }
  const current = JSON.parse(await fs.readFile(path.join(root, 'current.json')));
  const stamp = { revision: current.revision, modified: (await fs.stat(path.join(root, current.file))).mtimeMs };
  const report = '/tmp/smoke/contours.json';
  try { assert.deepEqual(stamp, JSON.parse(await fs.readFile(report)), 'restart rebuilt the prepared tile set'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await fs.writeFile(report, JSON.stringify(stamp));
  console.log('Contour boot, native rendering, immutable caching and retained publication checks passed');
}
main().catch(error => { console.error(error); process.exit(1); });
