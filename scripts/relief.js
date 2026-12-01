#!/usr/bin/env node
// Operator-only reset. New map demand is still required; no bulk work is queued.
const {DatabaseSync}=require('node:sqlite');
const path=require('node:path');
const {loadConfig}=require('../lib/config');
const [command,provider,...extra]=process.argv.slice(2);
if(command!=='retry-failed'||(provider&&!['qld','nsw'].includes(provider))||extra.length){
  console.error('Usage: node scripts/relief.js retry-failed [qld|nsw]');process.exitCode=1;
}else{
  let db;
  try{
    const config=loadConfig();
    const file=path.join(config.reliefDir,config.reliefQldSource==='mosaic'?'automatic-mosaic':'automatic','index.sqlite');
    require('node:fs').statSync(file);
    db=new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout=2000');
    const table=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='block_jobs'").get()?'block_jobs':'jobs';
    const result=db.prepare(`UPDATE ${table} SET state='deferred',attempts=0,retry=0
      WHERE state IN ('error','exhausted') ${provider?'AND provider=?':''}`).run(...(provider?[provider]:[]));
    console.log(`${result.changes} failed DEM jobs reset. Reload the map to request them again.`);
  }catch(error){console.error(error.message);process.exitCode=1;}finally{db?.close();}
}
