const fs = require('node:fs/promises');
const path = require('node:path');

// Only automatic downloads are disposable. Never walk manual publications or
// user-supplied DEMs, and never follow symlinks inside a cache tree.
function createReliefCache({root, ttl, busy, touched, removeIndex, removed}) {
  const deleting = new Set();
  const areaPattern = /^(blocks|sources)\/(qld|nsw)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})$/;
  async function measure(file) {
    const info = await fs.lstat(file).catch(error => {if(error.code!=='ENOENT')throw error;});
    if (!info || info.isSymbolicLink()) return {bytes:0,files:0,mtimeMs:0};
    if (info.isFile()) return {bytes:info.size,files:1,mtimeMs:info.mtimeMs};
    if (!info.isDirectory()) return {bytes:0,files:0,mtimeMs:0};
    const result={bytes:0,files:0,mtimeMs:info.mtimeMs};
    for (const name of await fs.readdir(file)) {
      const child=await measure(path.join(file,name));
      result.bytes+=child.bytes; result.files+=child.files; result.mtimeMs=Math.max(result.mtimeMs,child.mtimeMs);
    }
    return result;
  }
  return {
    root, deleting,
    async scan(add,{expiry,now}) {
      const total={bytes:0,files:0};
      async function walk(file,relative='') {
        const info=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
        if(!info || info.isSymbolicLink())return;
        const match=areaPattern.exec(relative);
        if(match && info.isDirectory()) {
          const usage=await measure(file);
          total.bytes+=usage.bytes;total.files+=usage.files;
          const [,kind,provider,z,x,y]=match,job={provider,z:+z,x:+x,y:+y};
          const access=touched(relative),mtimeMs=Math.max(usage.mtimeMs,access);
          if(!busy(relative,job) && !deleting.has(relative))add({file,key:relative,kind,job,ino:info.ino,dev:info.dev,
            size:usage.bytes,files:usage.files,modified:usage.mtimeMs,mtimeMs,access,expired:!!(expiry&&ttl&&now-mtimeMs>ttl)});
        } else if(info.isDirectory()) {
          for(const name of await fs.readdir(file))await walk(path.join(file,name),relative?`${relative}/${name}`:name);
        } else if(info.isFile()) {total.bytes+=info.size;total.files++;}
      }
      await walk(root);return total;
    },
    async evict(item) {
      if(deleting.has(item.key)||busy(item.key,item.job))return;
      const info=await fs.lstat(item.file).catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(!info?.isDirectory()||info.ino!==item.ino)return;
      const current=await measure(item.file);
      if(current.mtimeMs!==item.modified||current.bytes!==item.size||touched(item.key)!==item.access||busy(item.key,item.job))return;
      deleting.add(item.key);
      try {
        // Index removal is synchronous: readers already hold their PNG Buffer;
        // subsequent reads get a normal cache miss. Admission excludes this area
        // until all its old files have been removed.
        removeIndex(item);
        await fs.rm(item.file,{recursive:true,force:true});
        if(item.kind==='blocks') {
          const j=item.job;
          await fs.rm(path.join(root,'work',`${j.provider}-${j.z}-${j.x}-${j.y}.json`),{force:true});
          await fs.rm(path.join(root,'work',`${j.provider}-${j.z}-${j.x}-${j.y}.json.progress`),{force:true});
          await fs.rm(path.join(root,'locks',`${j.provider}-${j.z}-${j.x}-${j.y}.lock`),{force:true});
        }
        removed();return {bytes:item.size,files:item.files};
      } finally {deleting.delete(item.key);}
    },
  };
}
module.exports={createReliefCache};
