'use strict';

const GiB = 1024 ** 3;
const DEFAULT_STUDY_CACHE_BYTES = 5 * GiB;

function createStudyStorageLimits(db, isOwner) {
  db.exec('CREATE TABLE IF NOT EXISTS account_study_cache_limits (username TEXT PRIMARY KEY REFERENCES users(username) ON DELETE CASCADE, bytes INTEGER NOT NULL CHECK(bytes>=0))');
  const member = db.prepare('SELECT 1 FROM users WHERE username=?');
  const read = db.prepare('SELECT bytes FROM account_study_cache_limits WHERE username=?');
  const save = db.prepare('INSERT INTO account_study_cache_limits VALUES(?,?) ON CONFLICT(username) DO UPDATE SET bytes=excluded.bytes');
  const remove = db.prepare('DELETE FROM account_study_cache_limits WHERE username=?');
  return {
    limit(username) { return isOwner(username) ? null : read.get(username)?.bytes ?? DEFAULT_STUDY_CACHE_BYTES; },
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
module.exports = {createStudyStorageLimits, DEFAULT_STUDY_CACHE_BYTES};
