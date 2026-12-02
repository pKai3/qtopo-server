const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {createCanvas,loadImage}=require('canvas');
const origin='http://127.0.0.1:'+(process.env.PORT||8080),size=Number(process.env.TILE_PX||1024);
const tile=(lng,lat,z)=>({z,x:Math.floor((lng+180)/360*2**z),y:Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z)});
async function main(){
  await fs.mkdir('/tmp/smoke',{recursive:true});
  for(const [name,coordinate]of [['cordeaux',[152.393,-28.0418,15]],['border',[152.717932,-28.34442,13]]]){
    const {z,x,y}=tile(...coordinate),images={};
    for(const selection of ['all','base','labels']){
      const response=await fetch(`${origin}/readable/${z}/${x}/${y}.png?layers=${selection}`,{signal:AbortSignal.timeout(180000)});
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
    // Darkening behind the label tile cannot change an opaque text/icon pixel.
    ctx.clearRect(0,0,size,size);ctx.drawImage(images.base,0,0);ctx.fillStyle='rgba(0,0,0,.6)';ctx.fillRect(0,0,size,size);ctx.drawImage(images.labels,0,0);
    const shaded=ctx.getImageData(0,0,size,size).data;
    for(let i=0;i<labels.length;i+=4)if(labels[i+3]===255)for(let k=0;k<3;k++)assert.equal(shaded[i+k],labels[i+k]);
    console.log(`${name}: ${transparent} transparent pixels, ${opaque} opaque label pixels; split/full mean delta ${mean.toFixed(3)}`);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
