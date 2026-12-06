'use strict';
const {randomUUID}=require('node:crypto');
const {validateReview}=require('../tools/route-review/core.mjs');
const {validateRoutingProfiles}=require('../tools/route-review/routing-profiles.mjs');
const {validStudyGpx}=require('../tools/route-review/study-gpx.mjs');
const {STORAGE_QUOTA_MESSAGE}=require('./account-study-storage');
const MAX_BYTES=8*1024**2;
const idOk=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
const caseOk=id=>typeof id==='string'&&/^[a-z0-9-]{1,100}$/.test(id);
const fail=(status,error)=>({status,error});
const summary=r=>({id:r.id,caseId:r.case_id,name:r.name,updated:r.updated,...(r.has_gpx?{hasGpx:true}:{})});
function createAccountStudies(db,now=Date.now,{studyStorage,diskAllows=()=>true}={}){
  db.exec(`CREATE TABLE IF NOT EXISTS account_studies (
    id TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
    case_id TEXT NOT NULL, source_id TEXT NOT NULL, name TEXT NOT NULL, payload TEXT NOT NULL,
    bytes INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE(username,case_id), UNIQUE(username,source_id)
  )`);
  db.exec('CREATE TABLE IF NOT EXISTS account_study_exports (study_id TEXT PRIMARY KEY REFERENCES account_studies(id) ON DELETE CASCADE, gpx TEXT NOT NULL, bytes INTEGER NOT NULL)');
  if(!db.prepare('PRAGMA table_info(account_study_exports)').all().some(col=>col.name==='bytes')){
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE account_study_exports ADD COLUMN bytes INTEGER NOT NULL DEFAULT 0;
      UPDATE account_study_exports SET bytes=length(CAST(gpx AS BLOB));
      COMMIT;`);
  }
  db.exec('CREATE TABLE IF NOT EXISTS account_routing_profiles (username TEXT PRIMARY KEY REFERENCES users(username) ON DELETE CASCADE, payload TEXT NOT NULL, revision INTEGER NOT NULL)');
  const readProfiles=db.prepare('SELECT payload,revision FROM account_routing_profiles WHERE username=?');
  const putProfiles=db.prepare('INSERT INTO account_routing_profiles VALUES(?,?,?) ON CONFLICT(username) DO UPDATE SET payload=excluded.payload,revision=excluded.revision');
  const withExport='EXISTS(SELECT 1 FROM account_study_exports WHERE study_id=account_studies.id) AS has_gpx';
  const byId=db.prepare('SELECT *, '+withExport+' FROM account_studies WHERE username=? AND id=?');
  const getExport=db.prepare('SELECT e.gpx FROM account_studies s JOIN account_study_exports e ON e.study_id=s.id WHERE s.username=? AND s.id=?');
  const exportBytes=db.prepare('SELECT bytes FROM account_study_exports WHERE study_id=?');
  const saveExport=db.prepare(`INSERT INTO account_study_exports (study_id,gpx,bytes) VALUES(?,?,?)
    ON CONFLICT(study_id) DO UPDATE SET gpx=excluded.gpx,bytes=excluded.bytes`);
  const byCase=db.prepare('SELECT id FROM account_studies WHERE username=? AND (case_id=? OR source_id=?)');
  const summaryFields='id,case_id,name,updated,'+withExport;
  const list=db.prepare('SELECT source_id,'+summaryFields+' FROM account_studies WHERE username=? ORDER BY updated DESC');
  const renamed=db.prepare('UPDATE account_studies SET name=?,updated=max(updated+1,?) WHERE username=? AND id=? AND updated=? RETURNING '+summaryFields);
  const exists=db.prepare('SELECT 1 FROM account_studies WHERE username=? AND id=?');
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
    list:(username,{includeSource=false}={})=>list.all(username).map(row=>({...summary(row),
      ...(includeSource&&row.source_id!==row.case_id?{sourceCaseId:row.source_id}:{})})),
    get(username,id){const row=idOk(id)&&byId.get(username,id);return row?{...summary(row),snapshot:JSON.parse(row.payload)}:null;},
    getGpx(username,id){return idOk(id)?getExport.get(username,id)?.gpx??null:null;},
    removeCase(caseId){db.prepare('DELETE FROM account_studies WHERE case_id=?').run(caseId);},
    rename(username,body){
      const {id,expectedUpdated}=body??{};
      const name=typeof body?.name==='string'?body.name.trim():'';
      if(!idOk(id)||!Number.isSafeInteger(expectedUpdated)||expectedUpdated<0||!name||name.length>160||/\p{Cc}/u.test(name)
        ||Object.keys(body).some(key=>!['id','name','expectedUpdated'].includes(key)))
        return fail(400,'Choose a saved study and enter a name of up to 160 characters.');
      // Rename the account record only. Prepared terrain, project links and
      // GPX are keyed by stable IDs and must not be opened or rewritten here.
      const row=renamed.get(name,now(),username,id,expectedUpdated);
      if(row)return {item:summary(row)};
      if(!exists.get(username,id))return fail(404,'Saved study not found.');
      return fail(409,'This study changed on another device. Refresh before renaming.');
    },
    save(username,body,prepared){
      const {id,caseId,expectedUpdated,snapshot,gpx}=body??{};
      const name=typeof body?.name==='string'?body.name.trim():'';
      if((id!=null&&!idOk(id))||!caseOk(caseId)||!name||name.length>160||!snapshot?.entry)return fail(400,'Choose a prepared study and enter a name.');
      const existing=id!=null?byId.get(username,id):null;
      if(id!=null&&(!existing||existing.case_id!==caseId))return fail(404,'Saved study not found.');
      if(existing&&existing.updated!==expectedUpdated)return fail(409,'This study changed on another device. Reopen it before saving again.');
      if(!existing&&byCase.get(username,caseId,caseId))return fail(409,'You already saved this study. Open it from Saved before updating it.');
      if(gpx!==undefined&&!validStudyGpx(gpx))return fail(400,'The saved route export is not valid QTopo GPX.');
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
      if(!existing&&db.prepare('SELECT count(*) AS n FROM account_studies WHERE username=?').get(username).n>=50)
        return fail(409,'Your saved study library is full.');
      const gpxBytes=gpx===undefined?0:Buffer.byteLength(gpx);
      const growth=bytes-(existing?.bytes??0)+(gpx===undefined?0:gpxBytes-(existing?exportBytes.get(id)?.bytes??0:0));
      if(studyStorage&&!studyStorage.admit(username,growth))return fail(507,STORAGE_QUOTA_MESSAGE);
      if(!diskAllows(growth))return fail(507,'Not enough server disk space to save this study.');
      const copy=()=>prepared(caseId,true);
      const base=existing?current:studyStorage?studyStorage.withReservation(username,growth,copy):copy();
      if(!base)return fail(404,'Prepared study not found.');
      const key=existing?.id||randomUUID(),updated=Math.max(now(),(existing?.updated||0)+1),case_id=base.case.id;
      db.exec('BEGIN IMMEDIATE');
      try{
        if(existing)db.prepare('UPDATE account_studies SET name=?,payload=?,bytes=?,updated=? WHERE id=? AND username=?').run(name,payload,bytes,updated,key,username);
        else {
          db.prepare('INSERT INTO account_studies VALUES(?,?,?,?,?,?,?,?)').run(key,username,case_id,caseId,name,payload,bytes,updated);
          // The terrain job holds the confirmed folder across restarts and
          // changes of active project. Only override the default assignment
          // on the first save; subsequent manual moves belong to the user.
          const target=base.importProjectId;
          if(target&&db.prepare('SELECT 1 FROM account_projects WHERE username=? AND id=?').get(username,target))
            db.prepare("UPDATE account_project_items SET project_id=? WHERE username=? AND kind='study' AND item_id=?").run(target,username,key);
        }
        if(gpx!==undefined)saveExport.run(key,gpx,gpxBytes);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return {item:summary({id:key,case_id,name,updated,has_gpx:gpx!==undefined||existing?.has_gpx})};
    }
  };
}
module.exports={createAccountStudies};
