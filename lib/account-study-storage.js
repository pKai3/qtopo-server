'use strict';

const GiB = 1024 ** 3;
const DEFAULT_STUDY_CACHE_BYTES = 5 * GiB;
const MAX_IMPORT_FILE_BYTES = 25_000_000;
const STORAGE_QUOTA_MESSAGE = 'Saved storage allowance reached. Delete a saved item, release study terrain, or ask the administrator to raise your limit.';

function createStudyStorageLimits(db, isOwner, externalUsage=()=>({})) {
  db.exec('CREATE TABLE IF NOT EXISTS account_study_cache_limits (username TEXT PRIMARY KEY REFERENCES users(username) ON DELETE CASCADE, bytes INTEGER NOT NULL CHECK(bytes>=0))');
  const member = db.prepare('SELECT 1 FROM users WHERE username=?');
  const read = db.prepare('SELECT bytes FROM account_study_cache_limits WHERE username=?');
  const save = db.prepare('INSERT INTO account_study_cache_limits VALUES(?,?) ON CONFLICT(username) DO UPDATE SET bytes=excluded.bytes');
  const remove = db.prepare('DELETE FROM account_study_cache_limits WHERE username=?');
  const limit=username=>isOwner(username)?null:read.get(username)?.bytes??DEFAULT_STUDY_CACHE_BYTES;
  // The other account stores create their tables in the same connection.
  // Prepare on first use, after their startup migrations are complete.
  let libraryTotal,studyTotal,studyRows;
  const reservations=new Map();
  function savedUsage(username) {
    libraryTotal??=db.prepare('SELECT coalesce(sum(bytes),0) AS bytes FROM account_library WHERE username=?');
    studyRows??=db.prepare(`SELECT s.case_id AS id,s.bytes+coalesce(e.bytes,0) AS bytes FROM account_studies s
      LEFT JOIN account_study_exports e ON e.study_id=s.id WHERE s.username=?`);
    studyTotal??=db.prepare(`SELECT coalesce(sum(s.bytes+coalesce(e.bytes,0)),0) AS bytes FROM account_studies s
      LEFT JOIN account_study_exports e ON e.study_id=s.id WHERE s.username=?`);
    return {libraryBytes:libraryTotal.get(username).bytes,studyDataBytes:studyTotal.get(username).bytes};
  }
  function remainingForCache(username,rawStudyBytes=0){
    const allowance=limit(username);
    if(allowance===null)return null;
    const {libraryBytes,studyDataBytes}=savedUsage(username);
    return Math.max(0,allowance-libraryBytes-studyDataBytes-rawStudyBytes-(reservations.get(username)||0));
  }
  return {
    limit,savedUsage,remainingForCache,
    savedStudyRows(username){savedUsage(username);return studyRows.all(username);},
    admit(username,additionalBytes){
      if(additionalBytes<=0||limit(username)===null)return true;
      const {cacheBytes=0,rawStudyBytes=0}=externalUsage(username);
      return cacheBytes+additionalBytes<=remainingForCache(username,rawStudyBytes);
    },
    withReservation(username,additionalBytes,operation){
      // The copy path can synchronously pin new sources before its snapshot
      // record is written. Include the pending snapshot in that admission.
      if(additionalBytes<=0||limit(username)===null)return operation();
      const before=reservations.get(username)||0;
      reservations.set(username,before+additionalBytes);
      try{return operation();}
      finally{if(before)reservations.set(username,before);else reservations.delete(username);}
    },
    settings(username) { return {limitBytes:this.limit(username), overrideBytes:read.get(username)?.bytes ?? null}; },
    set(username, bytes) {
      if (!member.get(username) || isOwner(username)) return false;
      if (bytes === null) remove.run(username);
      else {
        if (!Number.isSafeInteger(bytes) || bytes < 0) return false;
        save.run(username, bytes);
      }
      return true;
    },
  };
}
module.exports = {createStudyStorageLimits, DEFAULT_STUDY_CACHE_BYTES,MAX_IMPORT_FILE_BYTES,STORAGE_QUOTA_MESSAGE};
