// Native regression using the real Pulbah Island source and prepared fixtures.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {gunzipSync}=require('node:zlib');
const {createCanvas}=require('canvas');
const mbgl=require('@maplibre/maplibre-gl-native');
const {loadConfig}=require('../lib/config');
const {createProviders}=require('../lib/providers');
const {seedStyles,createStyleCache}=require('../lib/styles');
const {getProfile,NSW_CONTOUR_SOURCE}=require('../lib/profiles');
const origin=process.env.SMOKE_ORIGIN||`http://127.0.0.1:${process.env.PORT||8080}`;
const tile={z:14,x:15090,y:9790};
async function features(name,layerName) {
  const {VectorTile}=await import('@mapbox/vector-tile'),{PbfReader}=await import('pbf');
  let bytes=await fs.readFile(path.join(__dirname,'../test/fixtures/'+name));
  if(bytes[0]===31&&bytes[1]===139)bytes=gunzipSync(bytes);
  const layer=new VectorTile(new PbfReader(bytes)).layers[layerName];
  return Array.from({length:layer.length},(_,i)=>layer.feature(i).toGeoJSON(tile.x,tile.y,tile.z));
}
async function render(style) {
  const map=new mbgl.Map({mode:'static',ratio:2,request(request,callback){
    fetch(request.url).then(async response=>{assert.equal(response.status,200);callback(null,{data:Buffer.from(await response.arrayBuffer())});}).catch(callback);
  }});
  try {
    map.load(style);
    const n=2**tile.z,center=[(tile.x+.5)/n*360-180,Math.atan(Math.sinh(Math.PI*(1-2*(tile.y+.5)/n)))*180/Math.PI];
    return await new Promise((resolve,reject)=>map.render({zoom:tile.z,center,width:512,height:512},(error,pixels)=>error?reject(error):resolve(pixels)));
  }finally{map.release();}
}
(async()=>{
  if(!process.env.DISPLAY) {
    const displays=(await fs.readdir('/tmp')).filter(name=>/^qtopo-display\.[A-Za-z0-9]+$/.test(name));
    assert.equal(displays.length,1,'expected one active validation display');
    const number=(await fs.readFile(path.join('/tmp',displays[0]),'utf8')).trim();
    assert.match(number,/^\d+$/);process.env.DISPLAY=':'+number;
  }
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nsw-zero-native-'));
  try {
    const config=loadConfig({DATA_DIR:dir}),providers=createProviders(config);await seedStyles(config,providers);
    const revision='a'.repeat(64),contourDataset={revision,tiles:`/contours/nsw/${revision}/{z}/{x}/{y}.pbf`,bounds:[151.5,-33.5,151.75,-33],
      minzoom:10,maxzoom:16,attribution:'NSW Spatial Services',recipeVersion:2};
    const prepared=await createStyleCache(config).get(providers.nsw,{...getProfile('readable'),contourDataset,noHillshade:true});
    const contours=await features('nsw-pulbah-prepared-z14.pbf','contours'),water=await features('nsw-pulbah-basemap-z14.pbf','HydroArea');
    const collection=features=>({type:'FeatureCollection',features});
    const after={version:8,glyphs:origin+'/resources/nsw/fonts/{fontstack}/{range}.pbf',sources:{
      contours:{type:'geojson',data:collection(contours)},water:{type:'geojson',data:collection(water)}},layers:[
      {id:'land',type:'background',paint:{'background-color':'#f8f7ef'}},
      {id:'water',type:'fill',source:'water',paint:{'fill-color':'#c5e2ee'}},
      ...prepared.style.layers.filter(layer=>layer.source===NSW_CONTOUR_SOURCE).map(layer=>{
        const copy=structuredClone(layer);copy.source='contours';delete copy['source-layer'];return copy;
      }),
    ]};
    const guard=JSON.stringify(['!=',['number',['get','elevation'],-1],0]);
    const removeGuard=value=>JSON.stringify(value)===guard?true:Array.isArray(value)?value.map(removeGuard):value;
    const before=structuredClone(after);for(const layer of before.layers)if(layer.filter)layer.filter=removeGuard(layer.filter);
    const expected=structuredClone(before);expected.sources.contours.data=collection(contours.filter(feature=>feature.properties.elevation!==0));
    const oldPixels=await render(before),newPixels=await render(after),expectedPixels=await render(expected);
    assert.deepEqual(newPixels,expectedPixels,'the visible result is exactly the nonzero source geometry and labels');
    let changed=0;for(let i=0;i<newPixels.length;i+=4)if(!newPixels.subarray(i,i+4).equals(oldPixels.subarray(i,i+4)))changed++;
    assert.ok(changed>1000,'zero-metre source artifacts were visible before the fix');
    const out=process.env.SMOKE_OUTPUT||'/tmp/smoke/nsw-zero-contours';await fs.mkdir(out,{recursive:true});
    for(const [name,pixels]of [['before',oldPixels],['after',newPixels]]) {
      const canvas=createCanvas(1024,1024),ctx=canvas.getContext('2d'),image=ctx.createImageData(1024,1024);
      image.data.set(pixels);ctx.putImageData(image,0,0);await fs.writeFile(path.join(out,name+'.png'),canvas.toBuffer('image/png'));
    }
    console.log(`Pulbah native zero-contour regression passed: ${changed} changed pixels; output exactly matches retained nonzero lines/labels; ${out}`);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
