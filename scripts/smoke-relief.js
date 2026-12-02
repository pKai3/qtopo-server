// Native integration: run after test/fixtures/prepare-relief.py (or against
// prepared local DEMs with RELIEF_SMOKE_LON/LAT). No private fixtures in Git.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createCanvas, loadImage } = require('canvas');
const { EMPTY } = require('../lib/relief');
const { COMPUTED_ALPHA_SCALE, COMPUTED_SHADE_VERSION } = require('../lib/computed-hillshade');
const origin = 'http://127.0.0.1:' + (process.env.PORT || 8080);
const size = Number(process.env.TILE_PX || 1024);
const xyz = (lon, lat, z) => `${z}/${Math.floor((lon+180)/360*2**z)}/${Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z)}`;
let nativeRenderer;
async function get(url) {
  const response = await fetch(origin+url, { signal: AbortSignal.timeout(120000) });
  assert.equal(response.status, 200, response.ok ? '' : await response.text());
  return Buffer.from(await response.arrayBuffer());
}
async function pixels(data) {
  const image = await loadImage(data), canvas = createCanvas(image.width, image.height), ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  return { image, data: ctx.getImageData(0, 0, image.width, image.height).data };
}
function unchanged(a, b, label) {
  // Independent Native renders can differ by a few colour levels at isolated
  // glyph/line antialias pixels. Coverage and >99.99% of pixels must be exact.
  let changed = 0, maximum = 0;
  for (let i = 0; i < a.length; i += 4) {
    assert.equal(a[i+3], b[i+3], `${label}: identical coverage`);
    let delta = Math.max(...[0,1,2].map(j => Math.abs(a[i+j]-b[i+j])));
    if (delta) changed++;
    maximum = Math.max(maximum, delta);
  }
  assert.ok(changed < a.length/4/10000 && maximum <= 8, `${label}: ${changed} changed pixels, maximum channel delta ${maximum}`);
}
async function renderReference(style, tile, outPath, styleKey) {
  if (!nativeRenderer) {
    if (!process.env.DISPLAY) {
      for (const name of await fs.readdir('/tmp')) {
        if (!/^qtopo-display\.[A-Za-z0-9]{6}$/.test(name)) continue;
        const display = (await fs.readFile('/tmp/' + name, 'utf8')).trim();
        if (/^\d+$/.test(display)) { process.env.DISPLAY = ':' + display; break; }
      }
    }
    const { createRenderer } = require('../lib/render');
    const { loadConfig } = require('../lib/config');
    nativeRenderer = createRenderer(loadConfig());
  }
  const [z,x,y] = tile.split('/').map(Number);
  await nativeRenderer.render({ kind:'vector', z,x,y, size, outPath, origin, style, styleKey, priority:0 });
  return pixels(await fs.readFile(outPath));
}
async function checkRasterFallback(profile, provider, tile) {
  const style = await (await fetch(`${origin}/styles/${profile}/${provider}.json`)).json();
  const shade = style.layers.filter(layer => layer.source === 'qtopo-relief');
  assert.equal(shade.length, 1, 'Compute applies one shade layer');
  assert.equal(shade[0].paint['raster-opacity'], 1, 'legacy Compute uses full source opacity');
  const [z,x,y] = tile.split('/');
  const compositeURL = style.sources['qtopo-relief'].tiles[0].replace('{z}',z).replace('{x}',x).replace('{y}',y);
  const composite = await get(new URL(compositeURL).pathname + new URL(compositeURL).search);
  assert.deepEqual(composite,await get(`/overlays/hillshade/light-v3/${tile}.png`),'missing DEM preserves the exact Raster fallback, without alpha scaling');
  // Keep identical cartography, interpolation, placement and opacity. Default
  // itself uses 70% Raster, so it is not a matching reference for this profile.
  // Render both controls on the same grid: HTTP PNGs use a buffered metatile,
  // while these independent native renders use a single tile.
  const actual = await renderReference(style, tile, `/tmp/smoke/relief/compute-${profile}-${provider}.png`, `compute-${profile}-${provider}`);
  style.sources['qtopo-relief'].tiles = [`${origin}/overlays/hillshade/light-v3/{z}/{x}/{y}.png`];
  const reference = await renderReference(style, tile, `/tmp/smoke/relief/fallback-${profile}-${provider}.png`, `fallback-${profile}-${provider}`);
  unchanged(reference.data,actual.data,`uncovered ${profile} uses Raster fallback once`);
}
async function main() {
  for (let attempt = 0; ; attempt++) {
    try { if ((await fetch(origin + '/healthz', { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    assert.ok(attempt < 60, 'server starts within 30 seconds');
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  const catalog = await (await fetch(origin+'/api/providers')).json();
  const profile = catalog.profiles.find(p => p.id === 'hillshade');
  assert.equal(catalog.defaultProfile, 'default');
  assert.ok(catalog.profiles.find(p=>p.id==='default').aliases.includes('readable'));
  assert.ok(!catalog.profiles.some(p=>p.id.includes('mosaic')));
  assert.ok(profile.relief.qld);
  for (const dataset of Object.values(profile.relief)) {
    assert.equal(dataset.alphaScale,COMPUTED_ALPHA_SCALE);
    assert.equal(new URL(dataset.tiles,origin).searchParams.get('shade'),COMPUTED_SHADE_VERSION);
  }
  const covered = process.env.RELIEF_SMOKE_LON ? xyz(Number(process.env.RELIEF_SMOKE_LON), Number(process.env.RELIEF_SMOKE_LAT), 16) : '15/30258/19054';
  const uncovered = xyz(153.00782,-27.49382,15);
  await fs.mkdir('/tmp/smoke/relief', { recursive: true });
  const samples = [['covered', 'qld', covered], ['uncovered', 'qld', uncovered]];
  if (profile.relief.nsw) samples.push(['covered', 'nsw', '15/30065/19647'], ['uncovered', 'nsw', xyz(150.5, -33.8, 15)]);
  for (const [name, provider, tile] of samples) {
    // Compare the optional DEM overlay with the same unshaded cartography;
    // public Default/readable PNGs now include a separate Light overlay.
    const base = await get(`/raster/default-no-hillshade/${provider}/${tile}.png`), shaded = await get(`/raster/hillshade/${provider}/${tile}.png`);
    const finished=await fetch(`${origin}/ready/hillshade/${provider}/${tile}.png`);
    assert.equal(finished.status,200);assert.equal(finished.headers.get('x-qtopo-terrain'),'complete');
    assert.deepEqual(Buffer.from(await finished.arrayBuffer()),shaded,'finished delivery reuses the prepared PNG');
    const a=await pixels(base), b=await pixels(shaded);
    assert.equal(b.image.width,size); assert.equal(b.image.height,size);
    let changed=0, coloured=0;
    for (let i=0;i<a.data.length;i+=4) {
      if (a.data[i]!==b.data[i] || a.data[i+1]!==b.data[i+1] || a.data[i+2]!==b.data[i+2] || a.data[i+3]!==b.data[i+3]) changed++;
      if (b.data[i+3] && b.data[i] !== b.data[i+1]) coloured++;
    }
    assert.ok(coloured>10000, `${name}: retains map detail`);
    if (name==='covered') assert.ok(changed>1000,'native output must show shading');
    else await checkRasterFallback('hillshade',provider,tile);
    assert.deepEqual(await get(`/raster/hillshade/${provider}/${tile}.png`),shaded,'cached request is stable');
    const overlay=await get(`/ready/hillshade-overlay/${provider}/${tile}.png`),p=await pixels(overlay);
    assert.equal(p.image.width,size);assert.equal(p.image.height,size);
    let shadows=0,maximumAlpha=0;
    for(let i=0;i<p.data.length;i+=4) {
      assert.equal(p.data[i]+p.data[i+1]+p.data[i+2],0,'overlay contains only black shadow pixels');
      maximumAlpha=Math.max(maximumAlpha,p.data[i+3]);if(p.data[i+3])shadows++;
    }
    if(name==='covered') {
      assert.ok(maximumAlpha<=90*COMPUTED_ALPHA_SCALE && maximumAlpha<255,'prepared alpha90 cap is scaled once and remains translucent');
      assert.ok(shadows>1000,'covered overlay contains visible relief');
    } else await checkRasterFallback('hillshade-overlay',provider,tile);
    assert.deepEqual(await get(`/raster/hillshade-overlay/${provider}/${tile}.png`),overlay,'live and finished overlay pixels agree');
    await fs.writeFile(`/tmp/smoke/relief/${name}-${provider}-hillshade-overlay.png`,overlay);
    const canvas=createCanvas(size*2,size+40),ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(a.image,0,40);ctx.drawImage(b.image,size,40);
    ctx.fillStyle='#233b2b';ctx.font='22px sans-serif';ctx.fillText('Default — no hillshade',16,28);ctx.fillText('Hillshade',size+16,28);
    await fs.writeFile(`/tmp/smoke/relief/${name}-${provider}.png`,canvas.toBuffer('image/png'));
    console.log(`${name}/${provider}: ${changed} changed pixels, ${coloured} map pixels`);
  }
  const missing=await get(`/relief/qld/${'f'.repeat(64)}/15/30258/19054.png`);
  assert.deepEqual(missing,EMPTY);
  assert.deepEqual(await get(`/relief/qld/${'f'.repeat(64)}/15/30258/19054.png?shade=${COMPUTED_SHADE_VERSION}`),EMPTY,'the scaled source preserves the missing-data fallback');
  assert.ok((await pixels(missing)).data.every(value=>value===0),'missing relief decodes to transparent pixels');
  // Load an unprepared revision through the actual Native renderer, not just
  // HTTP. It must complete a nonblank map with no resource error or retry.
  const style=await (await fetch(origin+'/styles/hillshade/qld.json')).json();
  style.sources['qtopo-relief'].tiles=[`${origin}/relief/qld/${'e'.repeat(64)}/{z}/{x}/{y}.png?shade=${COMPUTED_SHADE_VERSION}`];
  const outPath='/tmp/smoke/relief/missing-native.png';
  const baseStyle = structuredClone(style);
  delete baseStyle.sources['qtopo-relief'];
  baseStyle.layers = baseStyle.layers.filter(layer => layer.source !== 'qtopo-relief');
  const baselinePath = '/tmp/smoke/relief/baseline-native.png';
  const emptyNative=await renderReference(style,covered,outPath,'missing-relief-smoke');
  const baseline=await renderReference(baseStyle,covered,baselinePath,'baseline-relief-smoke');
  assert.ok(emptyNative.data.some((value,index)=>index%4===3 && value>0),'a missing relief revision cannot blank the base map');
  unchanged(emptyNative.data, baseline.data, 'missing relief matches the ordinary base map');
  console.log('Native hillshade checks passed');
}
main().finally(()=>nativeRenderer?.close()).catch(error=>{console.error(error);process.exit(1);});
