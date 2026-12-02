// Run in the Linux validation container against its isolated HTTP server.
// This fetches two bounded real areas; it does not bulk-export the ArcGIS cache.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createCanvas,loadImage}=require('canvas');
const {validateStyleMin}=require('@maplibre/maplibre-gl-style-spec');
const origin=process.env.SMOKE_ORIGIN||`http://127.0.0.1:${process.env.PORT||8080}`;
const output=process.env.SMOKE_OUTPUT||'/tmp/smoke/canada';
async function get(route) {
  const response=await fetch(origin+route,{signal:AbortSignal.timeout(180000)});
  assert.equal(response.status,200,`${route}: HTTP ${response.status}`);return response;
}
(async()=>{
  await fs.mkdir(output,{recursive:true});
  const catalog=await(await get('/api/providers')).json(),provider=catalog.providers.find(p=>p.id==='canada');
  assert.equal(provider?.name,'Canada Topographic (CBMT)');
  const style=await(await get('/styles/default-no-hillshade/canada.json')).json();
  assert.deepEqual(validateStyleMin(style),[]);assert.equal(style.sources.esri.sparse,true);
  assert.ok(style.layers.some(layer=>layer.type==='background'),'standalone tiles have opaque ground');
  const fonts=[...new Set(style.layers.flatMap(layer=>layer.layout?.['text-font']||[]))];
  for(const font of fonts) {
    const response=await get(`/resources/canada/fonts/${encodeURIComponent(font)}/0-255.pbf`);
    assert.ok((await response.arrayBuffer()).byteLength>100,`${font}: nonempty glyph range`);
  }
  for(const file of ['sprite.json','sprite@2x.json','sprite.png','sprite@2x.png']) {
    const response=await get('/resources/canada/sprites/'+file);
    if(file.endsWith('.json'))assert.ok(Object.keys(await response.json()).length>10,'published symbols are present');
    else {const image=await loadImage(Buffer.from(await response.arrayBuffer()));assert.ok(image.width>1&&image.height>1);}
  }
  for(const [name,z,x,y]of [['garibaldi-bc',14,2592,5560],['banff-ab',14,2932,5471]]) {
    const response=await get(`/raster/default-no-hillshade/canada/${z}/${x}/${y}.png`),png=Buffer.from(await response.arrayBuffer());
    const image=await loadImage(png);assert.equal(image.width,provider.tileSize);assert.equal(image.height,provider.tileSize);
    const canvas=createCanvas(image.width,image.height),ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
    const pixels=ctx.getImageData(0,0,image.width,image.height).data,colors=new Set();let dark=0;
    for(let i=0;i<pixels.length;i+=4) {
      assert.equal(pixels[i+3],255,`${name}: no transparent pixels in standalone map`);
      colors.add(pixels[i]<<16|pixels[i+1]<<8|pixels[i+2]);
      // The federal map uses blue water labels and brown contours, so measure
      // luminance rather than requiring every color channel to be near black.
      if((pixels[i]*3+pixels[i+1]*6+pixels[i+2])/10<170)dark++;
    }
    await fs.writeFile(path.join(output,name+'.png'),png);
    console.log(`${name}: ${image.width}×${image.height}, opaque, ${colors.size} colors, ${dark} dark detail pixels`);
    assert.ok(colors.size>200,`${name}: detailed map rather than solid or blank output`);
    assert.ok(dark>100,`${name}: visible label/line detail`);
  }
  console.log(`CBMT live fonts, both sprite densities, BC sparse-parent and Alberta native rendering passed; artifacts: ${output}`);
})().catch(error=>{console.error(error);process.exitCode=1;});
