const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {createCanvas,loadImage}=require('canvas');
const origin='http://127.0.0.1:'+(process.env.PORT||8080),size=Number(process.env.TILE_PX||1024);
const tile=(lng,lat,z)=>({z,x:Math.floor((lng+180)/360*2**z),y:Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z)});
async function main(){
  await fs.mkdir('/tmp/smoke',{recursive:true});
  // Gaia supplies its own map below custom sources. Every full basemap must
  // therefore be opaque, including World-only footprints outside QLD/NSW.
  for(const [name,coordinate]of [['australia-west',[127.2447,-19.2065,4]],['queensland',[151.57,-25.18,3]],['world',[0,51.5,3]]]) {
    const {z,x,y}=tile(...coordinate);
    for(const profile of ['default-no-hillshade','default','default-vector-hillshade','default-computed-hillshade','hillshade']) {
      const response=await fetch(`${origin}/${profile}/${z}/${x}/${y}.png`,{signal:AbortSignal.timeout(180000)});
      assert.equal(response.status,200,response.ok?'':await response.text());
      const bytes=Buffer.from(await response.arrayBuffer()),image=await loadImage(bytes),canvas=createCanvas(size,size),ctx=canvas.getContext('2d');
      ctx.drawImage(image,0,0);const pixels=ctx.getImageData(0,0,size,size).data;
      let translucent=0;for(let i=3;i<pixels.length;i+=4)translucent+=pixels[i]!==255;
      assert.equal(translucent,0,`${name}/${profile}: full basemap must not expose Gaia's map`);
      await fs.writeFile(`/tmp/smoke/${name}-${profile}.png`,bytes);
    }
    console.log(`${name}: all five basemap presets are fully opaque`);
  }
  for(const path of ['/raster/default-no-hillshade/world/4/13/8.png','/hillshade-overlay/4/13/8.png']) {
    const response=await fetch(origin+path,{signal:AbortSignal.timeout(180000)});assert.equal(response.status,200);
    const image=await loadImage(Buffer.from(await response.arrayBuffer())),canvas=createCanvas(size,size),ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0);const pixels=ctx.getImageData(0,0,size,size).data;
    let translucent=0;for(let i=3;i<pixels.length;i+=4)translucent+=pixels[i]!==255;
    if(path.includes('overlay'))assert.ok(translucent>size*size*.7,'hillshade-only export must remain transparent');
    else assert.equal(translucent,0,'standalone World must also be an opaque basemap');
  }
  for(const [name,coordinate]of [['cordeaux',[152.393,-28.0418,15]],['border',[152.717932,-28.34442,13]],['burnaby',[-122.96354,49.27735,13]]]){
    const {z,x,y}=tile(...coordinate),images={};
    for(const selection of ['all','base','labels']){
      const response=await fetch(`${origin}/default/${z}/${x}/${y}.png?layers=${selection}`,{signal:AbortSignal.timeout(180000)});
      assert.equal(response.status,200,response.ok?'':await response.text());assert.equal(response.headers.get('x-qtopo-layers'),selection);
      const data=Buffer.from(await response.arrayBuffer());images[selection]=await loadImage(data);
      assert.equal(images[selection].width,size);await fs.writeFile(`/tmp/smoke/${name}-${selection}.png`,data);
    }
    const canvas=createCanvas(size,size),ctx=canvas.getContext('2d');ctx.drawImage(images.labels,0,0);
    const labels=ctx.getImageData(0,0,size,size).data;
    let transparent=0,opaque=0;for(let i=3;i<labels.length;i+=4){transparent+=labels[i]===0;opaque+=labels[i]===255;}
    assert.ok(transparent>size*size*.7,`${name}: labels must have a transparent background`);
    assert.ok(opaque>100,`${name}: real text or icons must be present`);
    ctx.clearRect(0,0,size,size);ctx.drawImage(images.base,0,0);ctx.drawImage(images.labels,0,0);
    const combined=ctx.getImageData(0,0,size,size).data;
    ctx.clearRect(0,0,size,size);ctx.drawImage(images.all,0,0);
    const full=ctx.getImageData(0,0,size,size).data;
    let difference=0;for(let i=0;i<full.length;i++)difference+=Math.abs(full[i]-combined[i]);
    const mean=difference/full.length;assert.ok(mean<2,`${name}: splitting misaligned or altered the map (${mean})`);
    // Most map pixels contain no labels, which can hide severe halo darkening
    // in a whole-tile average. Check the partially transparent edges directly.
    let edgeDifference=0,edgeChannels=0;
    for(let i=0;i<labels.length;i+=4)if(labels[i+3]>0&&labels[i+3]<255)for(let k=0;k<3;k++){
      edgeDifference+=Math.abs(full[i+k]-combined[i+k]);edgeChannels++;
    }
    assert.ok(edgeChannels>0,`${name}: anti-aliased label edges are present`);
    assert.ok(edgeDifference/edgeChannels<3,`${name}: transparent label edges darkened (${edgeDifference/edgeChannels})`);
    // Darkening behind the label tile cannot change an opaque text/icon pixel.
    ctx.clearRect(0,0,size,size);ctx.drawImage(images.base,0,0);ctx.fillStyle='rgba(0,0,0,.6)';ctx.fillRect(0,0,size,size);ctx.drawImage(images.labels,0,0);
    const shaded=ctx.getImageData(0,0,size,size).data;
    for(let i=0;i<labels.length;i+=4)if(labels[i+3]===255)for(let k=0;k<3;k++)assert.equal(shaded[i+k],labels[i+k]);
    console.log(`${name}: ${transparent} transparent pixels, ${opaque} opaque label pixels; split/full mean delta ${mean.toFixed(3)}`);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
