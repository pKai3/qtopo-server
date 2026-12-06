const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {atomicWrite,cachedRaster,httpError}=require('./utils');

const MIN_ZOOM=8,MAX_ZOOM=12,TTL=7*24*60*60*1000;
const run=promisify(execFile),script=path.join(__dirname,'../scripts/glo30-hillshade.py');

function createGlo30Hillshade(config,files,{render=async ({z,x,y})=>(await run('python3',[script,z,x,y].map(String),{
  encoding:'buffer',timeout:30000,maxBuffer:1024**2,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},
})).stdout,workers=3}={}){
  const pending=new Map(),queue=[];let active=0;
  function drain(){
    for(;active<workers&&queue.length;){
      const {work,resolve,reject}=queue.shift();active++;
      work().then(resolve,reject).finally(()=>{active--;drain();});
    }
  }
  return {async readTile(tile,hold){
    const {z,x,y}=tile;
    if(![z,x,y].every(Number.isInteger)||z<MIN_ZOOM||z>MAX_ZOOM||x<0||y<0||x>=2**z||y>=2**z)
      throw httpError('Invalid GLO-30 hillshade tile',400);
    const file=path.join(config.resourceDir,'v2','glo30-hillshade',String(z),String(x),y+'.png');
    await hold(file);
    if(await cachedRaster(file,TTL,config.emptyTTL))return file;
    if(!pending.has(file)){
      if(pending.size>=48)throw httpError('GLO-30 hillshade is busy; retry shortly',503);
      const work=async()=>{
        let data;
        try{data=await render(tile);}
        catch{throw httpError('Could not render Copernicus GLO-30 hillshade',502);}
        if(!Buffer.isBuffer(data)||data.length<24||data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')
          throw httpError('Invalid Copernicus hillshade output',502);
        await atomicWrite(file,data);files.written?.(data.length);return file;
      };
      const job=new Promise((resolve,reject)=>queue.push({work,resolve,reject})).finally(()=>pending.delete(file));
      pending.set(file,job);drain();
    }
    return pending.get(file);
  }};
}
module.exports={createGlo30Hillshade,MIN_ZOOM,MAX_ZOOM,TTL};
