const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createCanvas, loadImage } = require('canvas');
const origin = 'http://127.0.0.1:' + (process.env.PORT || 8080);
const size = Number(process.env.TILE_PX || 1024);
function tile(lng, lat, z) {
  const n = 2 ** z, phi = lat * Math.PI / 180;
  return { z, x: Math.floor((lng + 180) / 360 * n), y: Math.floor((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2 * n) };
}
async function main() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(origin + '/healthz')).ok) break; } catch {}
    if (i === 59) throw new Error('Server never became ready');
    await new Promise(r => setTimeout(r, 500));
  }
  assert.equal((await fetch(origin + '/raster/nsw/2/4/0.png')).status, 400);
  const before = await (await fetch(origin + '/readyz')).json();
  const samples = [
    ['qld', 153.03, -27.47, 13],
    ['qld', 153.07, -27.47, 13],
    ['qld', 153.03, -27.47, 18],
    ['nsw', 150.31, -33.72, 12],
    ['nsw', 151.21, -33.87, 16],
    ['nsw-topo', 150.31, -33.72, 13],
    ['auto', 153.03, -27.47, 13],
    ['auto', 150.31, -33.72, 13],
    ['auto', 150.31, -33.72, 18],
    ['auto', 153.539, -28.176, 14],
    ['auto', 11.39, 47.27, 13],
    ['world', 11.39, 47.27, 13],
  ];
  await fs.mkdir('/tmp/smoke', { recursive: true });
  const contact = createCanvas(512 * samples.length, 554), ctx = contact.getContext('2d');
  ctx.fillStyle = '#e4e7e1'; ctx.fillRect(0, 0, contact.width, contact.height);
  let col = 0;
  const timings = [];
  for (const [provider, lng, lat, z] of samples) {
    const t = tile(lng, lat, z), url = `${origin}/raster/${provider === 'auto' ? '' : provider + '/'}${t.z}/${t.x}/${t.y}.png`;
    console.log('Rendering', url);
    const started = performance.now();
    let r;
    for (let attempt = 0; attempt < 3; attempt++) {
      r = await fetch(url, { signal: AbortSignal.timeout(120000) });
      // A transient official raster-service failure must not skip validation;
      // retry it twice, then still fail if a real map cannot be rendered.
      if (attempt === 2 || r.status !== 502 || !/Upstream HTTP (502|503|504)/.test(await r.clone().text())) break;
      await r.body?.cancel();
      console.log('Retrying transient upstream failure', url);
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 2000));
    }
    assert.equal(r.status, 200, await (r.ok ? Promise.resolve('') : r.text()));
    assert.match(r.headers.get('content-type'), /image\/png/);
    const data = Buffer.from(await r.arrayBuffer());
    const firstMs = Math.round(performance.now() - started);
    const image = await loadImage(data);
    const expected = provider === 'nsw-topo' ? 256 : size;
    assert.equal(image.width, expected); assert.equal(image.height, expected);
    const canvas = createCanvas(expected, expected), c = canvas.getContext('2d'); c.drawImage(image, 0, 0);
    const pixels = c.getImageData(0, 0, expected, expected).data;
    const colors = new Set(); let visible = 0, opaque = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3]) { visible++; colors.add(`${pixels[i]},${pixels[i+1]},${pixels[i+2]}`); }
      if (pixels[i + 3] === 255) opaque++;
    }
    assert.ok(visible > 0 && colors.size > 20, `${provider} z${z} is empty or lacks map detail (${colors.size} colors)`);
    if (['auto','nsw','world'].includes(provider)) assert.equal(opaque, expected * expected, `${provider} basemaps must be opaque over the GPS application's own map`);
    await fs.writeFile(`/tmp/smoke/${provider}-z${z}-${size}-${t.x}-${t.y}.png`, data);
    const cachedStarted = performance.now();
    const cached = await fetch(url); assert.ok(Buffer.from(await cached.arrayBuffer()).equals(data),'cached PNG remains byte-identical');
    const cachedMs = Math.round(performance.now() - cachedStarted);
    timings.push({ provider, z, pixels: expected, firstMs, cachedMs });
    ctx.drawImage(image, col * 512, 42, 512, 512);
    ctx.fillStyle = '#233b2b'; ctx.font = '18px sans-serif'; ctx.fillText(`${provider} · z${z} · ${expected}px`, col * 512 + 12, 27); col++;
    console.log(provider, z, expected, 'pixels;', colors.size, 'colors;', firstMs, 'ms first;', cachedMs, 'ms cached');
  }
  await fs.writeFile('/tmp/smoke/contact-' + size + '.png', contact.toBuffer('image/png'));
  await fs.writeFile('/tmp/smoke/timings-' + size + '.json', JSON.stringify(timings, null, 2));
  // Canonical Default and retained Readable/Classic links share the real,
  // nonblank map and internal cache ID, including immediate revalidation.
  const aliasTile=tile(153.03,-27.47,13),aliasXYZ=`${aliasTile.z}/${aliasTile.x}/${aliasTile.y}.png`;
  let defaultPng;
  for(const profile of ['default','readable','classic']) {
    const response=await fetch(`${origin}/raster/${profile}/qld/${aliasXYZ}`);
    assert.equal(response.status,200);assert.equal(response.headers.get('x-qtopo-profile'),'readable');
    assert.equal(response.headers.get('cache-control'),'public, max-age=0');
    const data=Buffer.from(await response.arrayBuffer());
    if(defaultPng)assert.ok(data.equals(defaultPng),`${profile} aliases the same Default PNG`);else defaultPng=data;
  }
  // A global shade can be visible outside QLD, so blank native cartography is
  // checked using the explicitly unshaded version.
  const blank=await fetch(origin+'/raster/default-no-hillshade/qld/5/1/1.png');
  assert.equal(blank.status,200);assert.equal(blank.headers.get('cache-control'),'public, max-age=0');
  const blankPng = Buffer.from(await blank.arrayBuffer());
  const blankImage = await loadImage(blankPng);
  const blankCanvas = createCanvas(size, size), blankContext = blankCanvas.getContext('2d');
  blankContext.drawImage(blankImage, 0, 0);
  const blankPixels = blankContext.getImageData(0, 0, size, size).data;
  for (let i = 3; i < blankPixels.length; i += 4) assert.equal(blankPixels[i], 0);
  const catalog = await (await fetch(origin + '/api/providers')).json();
  assert.deepEqual(catalog.providers.map(p=>p.id).sort(),['canada','nsw','nsw-topo','qld','sa-topo','tas-topo','vic','world']);
  assert.deepEqual(catalog.providers.filter(p=>p.previewOnly).map(p=>p.id).sort(),['sa-topo','tas-topo','vic']);
  for(const [id,type,bakedHillshade]of [['vic','vector',false],['tas-topo','raster',true],['sa-topo','raster',true]]) {
    const provider=catalog.providers.find(p=>p.id===id);
    assert.equal(provider.type,type,`${id}: preview has the correct rendering mode`);
    assert.equal(provider.tileSize,type==='raster'?256:size,`${id}: preview retains its native output dimensions`);
    assert.equal(provider.bakedHillshade,bakedHillshade,`${id}: existing shade is exposed to overlay controls`);
    assert.equal(decodeURI(new URL(provider.raster).pathname),`/raster/${id}/{z}/{x}/{y}.png`);
  }
  assert.equal(catalog.defaultProfile,'default');
  const normal=catalog.profiles.find(p=>p.id==='default'),vector=catalog.profiles.find(p=>p.id==='default-vector-hillshade');
  assert.equal(normal.name,'Default');assert.ok(normal.aliases.includes('readable'));
  assert.deepEqual(normal.rasterShade,{mode:'light',opacity:.7});
  assert.deepEqual(vector.rasterShade,{mode:'global-vector',opacity:.7,styleOpacityScale:.4});
  assert.equal(vector.rasterNoHillshade,normal.rasterNoHillshade);
  assert.ok(!catalog.profiles.some(p=>p.id.includes('mosaic')));
  for(const removed of ['hillshade-mosaic','hillshade-mosaic-overlay']) {
    assert.equal((await fetch(`${origin}/${removed}/${aliasXYZ}`)).status,404,'retired Mosaic tile links cannot prepare DEMs');
    assert.equal((await fetch(`${origin}/api/relief?profile=${removed}`)).status,404);
  }
  const combined=await (await fetch(origin+'/styles/default/auto.json')).json();
  assert.equal(combined.metadata['qtopo:combined'],true);
  assert.equal(combined.layers.filter(layer=>layer.type==='background').length,1);
  assert.ok(!combined.layers.some(layer=>layer.id==='qtopo-default-global-hillshade'),'interactive vectors keep shading independent');
  const detailed=new Set();
  for(const [id,source]of Object.entries(combined.sources))if(source.type==='vector') {
    if(id.startsWith('overview:world:')) {
      for(const url of source.tiles)assert.equal(new URL(url).searchParams.get('region'),null,'the globe’s World overview must not have regional holes');
    } else {
      const owner=id.split(':')[0];
      detailed.add(owner);
      for(const url of source.tiles)assert.equal(new URL(url).searchParams.get('region'),owner,`detailed ${owner} geometry is clipped to its region`);
    }
  }
  assert.deepEqual([...detailed].sort(),['canada','nsw','qld','vic','world']);
  assert.ok(combined.sources['overview:world:esri']);
  assert.ok(!Object.keys(combined.sources).some(id=>/^(?:tas|sa)-topo:/.test(id)),'raster-only previews stay out of Automatic');
  const status = await (await fetch(origin + '/readyz')).json();
  assert.ok(status.renderer.spawned-before.renderer.spawned < samples.length, 'workers must be reused across this set of native renders');
  console.log('All live map smoke checks passed');
}
main().catch(err => { console.error(err); process.exit(1); });
