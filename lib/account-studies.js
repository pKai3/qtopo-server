'use strict';
const {randomUUID}=require('node:crypto');
const {validateReview}=require('../tools/route-review/core.mjs');
const {validateRoutingProfiles}=require('../tools/route-review/routing-profiles.mjs');
const MAX_BYTES=8*1024**2, ACCOUNT_LIMIT=64*1024**2;
const idOk=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
const caseOk=id=>typeof id==='string'&&/^[a-z0-9-]{1,100}$/.test(id);
const fail=(status,error)=>({status,error});
const summary=r=>({id:r.id,caseId:r.case_id,name:r.name,updated:r.updated});
function createAccountStudies(db,now=Date.now){
  db.exec(`CREATE TABLE IF NOT EXISTS account_studies (
    id TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
    case_id TEXT NOT NULL, source_id TEXT NOT NULL, name TEXT NOT NULL, payload TEXT NOT NULL,
    bytes INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE(username,case_id), UNIQUE(username,source_id)
  )`);
  db.exec('CREATE TABLE IF NOT EXISTS account_routing_profiles (username TEXT PRIMARY KEY REFERENCES users(username) ON DELETE CASCADE, payload TEXT NOT NULL, revision INTEGER NOT NULL)');
  const readProfiles=db.prepare('SELECT payload,revision FROM account_routing_profiles WHERE username=?');
  const putProfiles=db.prepare('INSERT INTO account_routing_profiles VALUES(?,?,?) ON CONFLICT(username) DO UPDATE SET payload=excluded.payload,revision=excluded.revision');
  const byId=db.prepare('SELECT * FROM account_studies WHERE username=? AND id=?');
  const byCase=db.prepare('SELECT id FROM account_studies WHERE username=? AND (case_id=? OR source_id=?)');
  const list=db.prepare('SELECT id,case_id,name,updated FROM account_studies WHERE username=? ORDER BY updated DESC');
  return {
    profiles(username){const row=readProfiles.get(username);return row?{profiles:JSON.parse(row.payload),revision:row.revision}:{profiles:[],revision:0};},
    saveProfiles(username,body){
      const row=readProfiles.get(username),revision=row?.revision||0;
      if(body?.revision!==revision)return fail(409,'Profiles changed on another device. Export your local changes before reloading.');
      if(!Array.isArray(body.profiles))return fail(400,'Expected a list of routing profiles.');
      let profiles;try{profiles=validateRoutingProfiles(body.profiles);}catch(error){return fail(400,error.message);}
      putProfiles.run(username,JSON.stringify(profiles),revision+1);
      return {profiles,revision:revision+1};
    },
    list:username=>list.all(username).map(summary),
    get(username,id){const row=idOk(id)&&byId.get(username,id);return row?{...summary(row),snapshot:JSON.parse(row.payload)}:null;},
    removeCase(caseId){db.prepare('DELETE FROM account_studies WHERE case_id=?').run(caseId);},
    save(username,body,prepared){
      const {id,caseId,expectedUpdated,snapshot}=body??{};
      const name=typeof body?.name==='string'?body.name.trim():'';
      if((id!=null&&!idOk(id))||!caseOk(caseId)||!name||name.length>160||!snapshot?.entry)return fail(400,'Choose a prepared study and enter a name.');
      const existing=id!=null?byId.get(username,id):null;
      if(id!=null&&(!existing||existing.case_id!==caseId))return fail(404,'Saved study not found.');
      if(existing&&existing.updated!==expectedUpdated)return fail(409,'This study changed on another device. Reopen it before saving again.');
      if(!existing&&byCase.get(username,caseId,caseId))return fail(409,'You already saved this study. Open it from Saved before updating it.');
      const current=prepared(caseId,false);
      if(!current)return fail(404,'Prepared study not found.');
      let payload;
      try{
        const {case:c,datasetId}=current;
        const review=validateReview({version:2,datasetId,routing:snapshot.routing,cases:{[c.id]:snapshot.entry}},{version:2,datasetId,cases:[c]});
        const ui=snapshot.view??{};
        const view={...(typeof ui.selected==='string'&&ui.selected.length<=160?{selected:ui.selected}:{}),
          ...(Array.isArray(ui.camera)&&ui.camera.length===5&&ui.camera.every(Number.isFinite)?{camera:ui.camera}:{})};
        payload=JSON.stringify({entry:review.cases[c.id],routing:review.routing,view});
      }catch(error){return fail(400,error.message);}
      const bytes=Buffer.byteLength(payload);
      if(bytes>MAX_BYTES)return fail(413,'Editable study exceeds the 8 MiB limit.');
      const quota=db.prepare('SELECT count(*) AS n,COALESCE(sum(bytes),0) AS bytes FROM account_studies WHERE username=?').get(username);
      if((!existing&&quota.n>=50)||quota.bytes-(existing?.bytes||0)+bytes>ACCOUNT_LIMIT)return fail(409,'Your saved study library is full.');
      const base=existing?current:prepared(caseId,true);
      if(!base)return fail(404,'Prepared study not found.');
      const key=existing?.id||randomUUID(),updated=Math.max(now(),(existing?.updated||0)+1),case_id=base.case.id;
      if(existing)db.prepare('UPDATE account_studies SET name=?,payload=?,bytes=?,updated=? WHERE id=? AND username=?').run(name,payload,bytes,updated,key,username);
      else db.prepare('INSERT INTO account_studies VALUES(?,?,?,?,?,?,?,?)').run(key,username,case_id,caseId,name,payload,bytes,updated);
      return {item:summary({id:key,case_id,name,updated})};
    }
  };
}
module.exports={createAccountStudies};
