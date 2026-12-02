// Opt-in live integration. Run against a fresh, isolated local data directory.
// It acquires bounded real QLD/NSW display DEMs; never run against a live release.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {createCanvas,loadImage}=require('canvas');
const origin='http://127.0.0.1:'+(process.env.PORT||8080);
async function get(url){const r=await fetch(origin+url,{signal:AbortSignal.timeout(120000)});assert.equal(r.status,200,await (r.ok?Promise.resolve(''):r.text()));return Buffer.from(await r.arrayBuffer());}
async function json(url){return JSON.parse((await get(url)).toString());}
async function pixels(data){const img=await loadImage(data),canvas=createCanvas(img.width,img.height),ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);return {img,rgba:ctx.getImageData(0,0,img.width,img.height).data};}
function difference(a,b){let changed=0,max=0;for(let i=0;i<a.length;i+=4){assert.equal(a[i+3],b[i+3]);const d=Math.max(...[0,1,2].map(j=>Math.abs(a[i+j]-b[i+j])));if(d)changed++;max=Math.max(max,d);}return {changed,max};}
async function main(){
  await fs.mkdir('/tmp/smoke/automatic',{recursive:true});
  for(const [provider,tile,dem] of [['qld','15/30327/19064','16/60655/38129'],['nsw','15/30065/19647','15/30065/19647']]){
    const other=provider==='qld'?'nsw':'qld';
    const priorOther=await json(`/styles/hillshade/${other}.json`);
    const prior=await json(`/styles/hillshade/${provider}.json`);
    const baseURL=`/raster/default-no-hillshade/${provider}/${tile}.png`,shadeURL=`/raster/hillshade/${provider}/${tile}.png`;
    const base=await get(baseURL),first=await get(shadeURL),a=await pixels(base),b=await pixels(first);
    assert.ok(b.rgba.some((value,index)=>index%4===3&&value>0),'pending DEM retains a visible map with Raster fallback');
    const start=Date.now();let state;
    do{state=await json('/api/relief');assert.ok(Date.now()-start<560000,'bounded DEM queue completes');if(state.active||state.queued||state.failed)await new Promise(r=>setTimeout(r,1000));}while(state.active||state.queued||state.failed);
    const after=await json(`/styles/hillshade/${provider}.json`);
    assert.notDeepEqual(after.sources['qtopo-relief'],prior.sources['qtopo-relief']);
    assert.deepEqual(await json(`/styles/hillshade/${other}.json`),priorOther,'other provider style remains unchanged');
    assert.deepEqual(after.layers,prior.layers,'all labels, contours and ordering preserved');
    const sourceURL=new URL(prior.sources['qtopo-relief'].tiles[0]);
    const oldURL=decodeURI(sourceURL.pathname).replace('{z}/{x}/{y}',dem)+sourceURL.search;
    assert.deepEqual(await get(oldURL),await get(`/overlays/hillshade/light-v3/${dem}.png`),'old snapshot retains Raster fallback without acquiring newer DEM pixels');
    const shaded=await get(shadeURL),c=await pixels(shaded),delta=difference(a.rgba,c.rgba);assert.ok(delta.changed>1000,'new PNG shows terrain');
    assert.notDeepEqual(shaded,first,'prepared DEM replaces the initial Raster fallback');
    assert.deepEqual(await get(baseURL),base,'Unshaded Default cache preserved');assert.deepEqual(await get(shadeURL),shaded,'new PNG cache stable');
    const canvas=createCanvas(a.img.width*2,a.img.height+40),ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(a.img,0,40);ctx.drawImage(c.img,a.img.width,40);ctx.fillStyle='#233b2b';ctx.font='22px sans-serif';ctx.fillText('Default — before DEM',16,28);ctx.fillText('Automatic hillshade — after DEM',a.img.width+16,28);
    await fs.writeFile(`/tmp/smoke/automatic/${provider}.png`,canvas.toBuffer('image/png'));
    console.log(`${provider}: automatic DEM publication, immutable snapshots and native PNG caches passed; ${delta.changed} shaded pixels; ${state.ready} total DEM tiles ready`);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
