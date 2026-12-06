'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {promisify}=require('node:util');
const {DatabaseSync}=require('node:sqlite');
const {createAccountLibrary}=require('./account-library');
const {createAccountStudies}=require('./account-studies');
const {createAccountProjects}=require('./account-projects');
const derive=promisify(crypto.scrypt);
const DAY=86400000,SESSION_MS=7*DAY;
const REGISTRATION_MS=60*60000,REGISTRATION_RESEND_MS=5*60000;
const PASSWORD_RESET_MS=60*60000,PASSWORD_RESET_RESEND_MS=5*60000;
const PASSWORD_RESET_PER_DAY=4,PASSWORD_RESET_GLOBAL_PER_DAY=300;
const options={N:32768,r:8,p:3,maxmem:64*1024**2};
const token=()=>crypto.randomBytes(32).toString('base64url');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const validToken=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
const userName=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(value)?value.toLowerCase():null;
const validPassword=value=>typeof value==='string'&&value.length>=12&&value.length<=128;
const userEmail=value=>typeof value==='string'&&value.length<=200&&/^[a-z0-9.!#$%&'*+/=?^_+-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(value)?value.toLowerCase():null;

function createAccounts(dataDir,{now=Date.now,externalStorageUsage,minStorageFreeBytes=0}={}){
  const dir=path.join(dataDir,'accounts');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  fs.chmodSync(dir,0o700);
  const file=path.join(dir,'accounts.sqlite');
  const db=new DatabaseSync(file);
  fs.chmodSync(file,0o600);
  db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, salt TEXT NOT NULL, pass TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0);'+
    'CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE, expires INTEGER NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS sessions_user ON sessions(username);'+
    'CREATE TABLE IF NOT EXISTS account_owner (id INTEGER PRIMARY KEY CHECK(id=1), username TEXT NOT NULL, hash TEXT, expires INTEGER);'+
    'CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, username TEXT NOT NULL, email TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, notified INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0);'+
    'CREATE TABLE IF NOT EXISTS account_verified_emails (email TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE REFERENCES users(username) ON DELETE CASCADE, verified INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS account_owner_email_tokens (username TEXT PRIMARY KEY REFERENCES users(username) ON DELETE CASCADE, email TEXT NOT NULL, hash TEXT NOT NULL, salt TEXT NOT NULL, sent INTEGER NOT NULL, expires INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS account_registration_tokens (hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS account_registration_mail (email TEXT NOT NULL, sent INTEGER NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS account_registration_mail_sent ON account_registration_mail(sent);'+
    'CREATE TABLE IF NOT EXISTS account_email_invites (hash TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS account_password_reset_tokens (hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE, email TEXT NOT NULL, salt TEXT NOT NULL, expires INTEGER NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS account_password_reset_tokens_user ON account_password_reset_tokens(username);'+
    'CREATE TABLE IF NOT EXISTS account_password_reset_requests (address_hash TEXT NOT NULL, requested INTEGER NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS account_password_reset_requests_time ON account_password_reset_requests(requested);'+
    'CREATE INDEX IF NOT EXISTS account_password_reset_requests_addr ON account_password_reset_requests(address_hash,requested);'
  );
  const run=(sql,...params)=>db.prepare(sql).run(...params);
  const get=(sql,...params)=>db.prepare(sql).get(...params);
  const transaction=fn=>{
    db.exec('BEGIN IMMEDIATE');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
  };
  const newSession=username=>{
    const value=token(),time=now();
    run('DELETE FROM sessions WHERE expires<=?',time);
    run('INSERT INTO sessions VALUES (?,?,?)',digest(value),username,time+SESSION_MS);
    run('DELETE FROM sessions WHERE username=? AND hash NOT IN (SELECT hash FROM sessions WHERE username=? ORDER BY rowid DESC LIMIT 10)',username,username);
    return {username,token:value};
  };

  function revokeRecovery(username){
    run('DELETE FROM account_password_reset_tokens WHERE username=?',username);
    run('DELETE FROM account_owner_email_tokens WHERE username=?',username);
    run('DELETE FROM invites WHERE username=?',username);
    run('UPDATE account_owner SET hash=NULL,expires=NULL WHERE username=?',username);
  }
  const isOwner=username=>!!username&&!!get('SELECT 1 FROM account_owner WHERE id=1 AND username=?',username);
  const studyStorage=require('./account-study-storage').createStudyStorageLimits(db,isOwner,externalStorageUsage);
  const registeredName=username=>isOwner(username)||get('SELECT 1 FROM users WHERE username=?',username)||
    get('SELECT 1 FROM invites WHERE username=? AND expires>?',username,now());
  function diskAllows(bytes) {
    if(!minStorageFreeBytes||bytes<=0)return true;
    try{
      const disk=fs.statfsSync(dir,{bigint:true});
      return disk.bavail*disk.bsize>=BigInt(minStorageFreeBytes)+BigInt(bytes);
    }catch{return false;}
  }
  const storage={studyStorage,diskAllows};
  const library=createAccountLibrary(db,now,transaction,storage),studies=createAccountStudies(db,now,storage);
  return {
    library,studies,projects:createAccountProjects(db,now,transaction),
    isOwner,
    ownerInvite(username){
      username=userName(username);
      if(!username)throw new Error('Invalid owner username.');
      const value=token();
      return transaction(()=>{
        const owner=get('SELECT username FROM account_owner WHERE id=1');
        if(owner&&owner.username!==username)throw new Error('An owner is already configured.');
        if(!owner&&(get('SELECT 1 FROM users WHERE username=?',username)||get('SELECT 1 FROM invites WHERE username=? AND expires>?',username,now())))
          throw new Error('Choose an owner username not already registered or invited.');
        run('INSERT INTO account_owner VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,expires=excluded.expires',username,digest(value),now()+30*60000);
        return value;
      });
    },
    studyStorage,
    overview(){
      return {
        requests:this.requests(),
        users:db.prepare('SELECT username, disabled FROM users ORDER BY username').all().map(r=>({...r,admin:isOwner(r.username)})),
        invites:db.prepare('SELECT username, expires FROM invites WHERE expires>? ORDER BY username').all(now()),
        emailInvites:db.prepare('SELECT email, expires FROM account_email_invites WHERE expires>? ORDER BY email').all(now()),
      };
    },
    cancelInvite(username){
      const clean=userName(username);if(!clean||isOwner(clean))throw new Error('Invalid member username.');
      run('DELETE FROM invites WHERE username=?',clean);
    },
    invite(username){
      username=userName(username);
      if(!username)throw new Error('Username must be 3–32 letters, numbers, dots, dashes or underscores.');
      const value=token();
      transaction(()=>{
        if(isOwner(username))throw new Error('Owner recovery is not available through member invitations.');
        run('INSERT INTO invites VALUES (?,?,?) ON CONFLICT(username) DO UPDATE SET hash=excluded.hash, expires=excluded.expires',digest(value),username,now()+2*DAY);
      });
      return value;
    },
    async accept(value,password){
      if(!validToken(value)||!validPassword(password))return null;
      const hash=digest(value);
      const ownerTicket=()=>get('SELECT username FROM account_owner WHERE id=1 AND hash=? AND expires>?',hash,now());
      if(!ownerTicket()&&!get('SELECT 1 FROM invites WHERE hash=? AND expires>?',hash,now()))return null;
      const salt=crypto.randomBytes(16);
      const pass=await derive(password,salt,32,options);
      return transaction(()=>{
        const owner=ownerTicket();
        const found=owner||get('SELECT username FROM invites WHERE hash=? AND expires>?',hash,now());
        if(!found||(!owner&&isOwner(found.username)))return null;
        const {username}=found;
        if(owner) run('UPDATE account_owner SET hash=NULL, expires=NULL WHERE id=1');
        else run('DELETE FROM invites WHERE hash=?',hash);
        run('INSERT INTO users VALUES (?,?,?,0) ON CONFLICT(username) DO UPDATE SET salt=excluded.salt, pass=excluded.pass, disabled=0',username,salt.toString('hex'),pass.toString('hex'));
        run('DELETE FROM sessions WHERE username=?',username);
        revokeRecovery(username);
        run('DELETE FROM requests WHERE username=?',username);
        return newSession(username);
      });
    },
    async login(username,password){
      username=userName(username);
      if(!username||!validPassword(password))return null;
      const row=get('SELECT salt, pass FROM users WHERE username=? AND disabled=0',username);
      const expected=Buffer.from(row?.pass||'00'.repeat(32),'hex');
      const found=await derive(password,Buffer.from(row?.salt||'00'.repeat(16),'hex'),32,options);
      if(!crypto.timingSafeEqual(found,expected)||!row)return null;
      return transaction(()=>{
        if(!get('SELECT 1 FROM users WHERE username=? AND disabled=0 AND salt=?',username,row.salt))return null;
        return newSession(username);
      });
    },
    async changePassword(value,currentPassword,newPassword){
      if(!validToken(value)||!validPassword(currentPassword)||!validPassword(newPassword))return null;
      const lookup=()=>get('SELECT username,salt,pass FROM sessions JOIN users USING(username) WHERE hash=? AND expires>? AND disabled=0',digest(value),now());
      const row=lookup();
      if(!row)return null;
      const current=await derive(currentPassword,Buffer.from(row.salt,'hex'),32,options);
      if(!crypto.timingSafeEqual(current,Buffer.from(row.pass,'hex')))return null;
      const salt=crypto.randomBytes(16),next=await derive(newPassword,salt,32,options);
      return transaction(()=>{
        const fresh=lookup();
        if(!fresh||fresh.username!==row.username||fresh.salt!==row.salt)return null;
        run('UPDATE users SET salt=?,pass=? WHERE username=?',salt.toString('hex'),next.toString('hex'),row.username);
        run('DELETE FROM sessions WHERE username=?',row.username);
        revokeRecovery(row.username);
        return newSession(row.username);
      });
    },
    ownerEmail(username){
      return isOwner(username)?get('SELECT email FROM account_verified_emails WHERE username=?',username)?.email??null:null;
    },
    async beginOwnerEmail(sessionToken,email,password){
      const addr=userEmail(email);
      if(!addr||!validToken(sessionToken)||!validPassword(password))return {status:400,error:'Enter an email address and your current password.'};
      const sessionHash=digest(sessionToken);
      const lookup=()=>get(`SELECT u.username,u.salt,u.pass FROM sessions s
        JOIN users u ON u.username=s.username JOIN account_owner o ON o.username=u.username
        WHERE s.hash=? AND s.expires>? AND u.disabled=0`,sessionHash,now());
      const row=lookup();
      if(!row)return {status:403,error:'Sign in as the administrator.'};
      const derived=await derive(password,Buffer.from(row.salt,'hex'),32,options);
      if(!crypto.timingSafeEqual(derived,Buffer.from(row.pass,'hex')))return {status:403,error:'Current password is incorrect.'};
      return transaction(()=>{
        const current=lookup(),time=now();
        if(!current||current.username!==row.username||current.salt!==row.salt)return {status:403,error:'Sign in again and retry.'};
        const existing=get('SELECT username FROM account_verified_emails WHERE email=?',addr);
        if(existing)return {status:409,error:existing.username===row.username?'This email is already verified.':'This email is already used by another account.'};
        const pending=get('SELECT sent FROM account_owner_email_tokens WHERE username=?',row.username);
        if(pending&&pending.sent+REGISTRATION_RESEND_MS>time)
          return {status:429,error:'A verification link was requested recently. Wait five minutes before sending another.'};
        const value=token();
        run(`INSERT INTO account_owner_email_tokens VALUES (?,?,?,?,?,?) ON CONFLICT(username)
          DO UPDATE SET email=excluded.email,hash=excluded.hash,salt=excluded.salt,sent=excluded.sent,expires=excluded.expires`,row.username,addr,digest(value),row.salt,time,time+REGISTRATION_MS);
        return {email:addr,token:value};
      });
    },
    discardOwnerEmail(value){
      if(validToken(value))run('UPDATE account_owner_email_tokens SET expires=0 WHERE hash=?',digest(value));
    },
    confirmOwnerEmail(sessionToken,value){
      if(!validToken(sessionToken)||!validToken(value))return null;
      return transaction(()=>{
        const time=now(),row=get(`SELECT p.username,p.email FROM account_owner_email_tokens p
          JOIN account_owner o ON o.username=p.username JOIN users u ON u.username=p.username AND u.salt=p.salt
          JOIN sessions s ON s.username=u.username
          WHERE s.hash=? AND s.expires>? AND p.hash=? AND p.expires>? AND u.disabled=0`,digest(sessionToken),time,digest(value),time);
        if(!row||get('SELECT 1 FROM account_verified_emails WHERE email=? AND username<>?',row.email,row.username))return null;
        run(`INSERT INTO account_verified_emails VALUES (?,?,?) ON CONFLICT(username)
          DO UPDATE SET email=excluded.email,verified=excluded.verified`,row.email,row.username,time);
        run('UPDATE account_owner_email_tokens SET expires=0 WHERE username=?',row.username);
        run('DELETE FROM account_password_reset_tokens WHERE username=?',row.username);
        return row.email;
      });
    },
    beginPasswordReset(email){
      const addr=userEmail(email);
      if(!addr)return null;
      const time=now(),addressHash=digest('qtopo-password-reset-address:'+addr);
      return transaction(()=>{
        run('DELETE FROM account_password_reset_requests WHERE requested<=?',time-DAY);
        run('DELETE FROM account_password_reset_tokens WHERE expires<=?',time);
        if(get('SELECT count(*) AS n FROM account_password_reset_requests').n>=PASSWORD_RESET_GLOBAL_PER_DAY)return null;
        const recent=get('SELECT count(*) AS n,max(requested) AS latest FROM account_password_reset_requests WHERE address_hash=?',addressHash);
        if(recent.n>=PASSWORD_RESET_PER_DAY||(recent.latest!==null&&recent.latest+PASSWORD_RESET_RESEND_MS>time))return null;
        // Record valid requests identically whether or not the address is known.
        run('INSERT INTO account_password_reset_requests VALUES (?,?)',addressHash,time);
        const account=get('SELECT u.username,u.salt FROM account_verified_emails v JOIN users u USING(username) WHERE v.email=? AND u.disabled=0',addr);
        if(!account)return null;
        const value=token();
        run('INSERT INTO account_password_reset_tokens VALUES (?,?,?,?,?)',digest(value),account.username,addr,account.salt,time+PASSWORD_RESET_MS);
        return {email:addr,token:value};
      });
    },
    discardPasswordReset(value){
      if(validToken(value))run('DELETE FROM account_password_reset_tokens WHERE hash=?',digest(value));
    },
    async completePasswordReset(value,password){
      if(!validToken(value)||!validPassword(password))return null;
      const hash=digest(value);
      const lookup=()=>get(`SELECT r.username FROM account_password_reset_tokens r
        JOIN users u ON u.username=r.username AND u.salt=r.salt AND u.disabled=0
        JOIN account_verified_emails v ON v.username=r.username AND v.email=r.email
        WHERE r.hash=? AND r.expires>?`,hash,now());
      if(!lookup())return null;
      const salt=crypto.randomBytes(16),pass=await derive(password,salt,32,options);
      return transaction(()=>{
        const row=lookup();if(!row)return null;
        run('UPDATE users SET salt=?,pass=? WHERE username=?',salt.toString('hex'),pass.toString('hex'),row.username);
        run('DELETE FROM sessions WHERE username=?',row.username);
        revokeRecovery(row.username);
        return row.username;
      });
    },
    session(value){
      if(!validToken(value))return null;
      return get('SELECT sessions.username FROM sessions JOIN users USING(username) WHERE hash=? AND expires>? AND disabled=0',digest(value),now())?.username??null;
    },
    logout(value){if(validToken(value))run('DELETE FROM sessions WHERE hash=?',digest(value));},
    revoke(username){
      const clean=userName(username);if(!clean)throw new Error('Invalid username.');
      transaction(()=>{
        if(isOwner(clean))throw new Error('The owner cannot be disabled through member management.');
        run('UPDATE users SET disabled=1 WHERE username=?',clean);
        run('DELETE FROM sessions WHERE username=?',clean);
        revokeRecovery(clean);
      });
    },
    beginRegistration(email){
      const addr=userEmail(email);
      if(!addr)return null;
      const time=now();
      return transaction(()=>{
        run('DELETE FROM account_registration_tokens WHERE expires<=?',time);
        run('DELETE FROM account_registration_mail WHERE sent<=?',time-REGISTRATION_MS);
        if(get('SELECT 1 FROM account_verified_emails WHERE email=?',addr))return null;
        const recent=get('SELECT count(*) AS n, max(sent) AS latest FROM account_registration_mail WHERE email=?',addr);
        if(recent.n>=4||(recent.latest!==null&&recent.latest>time-REGISTRATION_RESEND_MS)||
          get('SELECT count(*) AS n FROM account_registration_mail').n>=30)return null;
        const value=token();
        run('INSERT INTO account_registration_tokens VALUES (?,?,?)',digest(value),addr,time+REGISTRATION_MS);
        run('INSERT INTO account_registration_mail VALUES (?,?)',addr,time);
        return {token:value,email:addr};
      });
    },
    beginEmailInvite(email){
      const addr=userEmail(email);
      if(!addr)return {error:'Enter a valid email address.',status:400};
      const time=now();
      return transaction(()=>{
        run('DELETE FROM account_email_invites WHERE expires<=?',time);
        if(get('SELECT 1 FROM account_verified_emails WHERE email=?',addr))
          return {error:'An account already uses this email address.',status:409};
        if(get('SELECT 1 FROM account_email_invites WHERE email=?',addr))
          return {error:'This address already has an active invitation. Cancel it before sending another.',status:409};
        if(get('SELECT count(*) AS n FROM account_email_invites').n>=100)
          return {error:'There are too many outstanding email invitations.',status:429};
        const value=token(),expires=time+2*DAY;
        run('INSERT INTO account_email_invites VALUES (?,?,?)',digest(value),addr,expires);
        return {email:addr,token:value,expires};
      });
    },
    cancelEmailInvite(email){
      const addr=userEmail(email);
      if(addr)run('DELETE FROM account_email_invites WHERE email=?',addr);
    },
    discardEmailInvite(value){
      if(validToken(value))run('DELETE FROM account_email_invites WHERE hash=?',digest(value));
    },
    async verifyRegistration(value,username,password){
      username=userName(username);
      if(!validToken(value)||!username||!validPassword(password))return null;
      const hash=digest(value);
      const find=()=>get('SELECT email FROM account_registration_tokens WHERE hash=? AND expires>?',hash,now())||
        get('SELECT email FROM account_email_invites WHERE hash=? AND expires>?',hash,now());
      if(!find())return null;
      if(registeredName(username))return {nameUnavailable:true};
      const salt=crypto.randomBytes(16),pass=await derive(password,salt,32,options);
      return transaction(()=>{
        const row=find();
        if(!row||get('SELECT 1 FROM account_verified_emails WHERE email=?',row.email))return null;
        if(registeredName(username))return {nameUnavailable:true};
        run('INSERT INTO users (username,salt,pass) VALUES (?,?,?)',username,salt.toString('hex'),pass.toString('hex'));
        run('INSERT INTO account_verified_emails VALUES (?,?,?)',row.email,username,now());
        run('DELETE FROM account_registration_tokens WHERE email=?',row.email);
        run('DELETE FROM account_email_invites WHERE email=?',row.email);
        run('DELETE FROM requests WHERE email=? AND username=?',row.email,username);
        return newSession(username);
      });
    },
    request(username,email){
      const user=userName(username),addr=userEmail(email);
      if(!user||!addr)throw new Error('Invalid username or email.');
      return transaction(()=>{
        run('DELETE FROM requests WHERE created<?',now()-30*DAY);
        if(isOwner(user)||get('SELECT 1 FROM requests WHERE email=?',addr)||get('SELECT 1 FROM users WHERE username=?',user))
          return true;
        if(get('SELECT count(*) AS n FROM requests').n>=250)return false;
        run('INSERT INTO requests (username,email,created) VALUES (?,?,?)',user,addr,now());
        return true;
      });
    },
    requests(){return db.prepare('SELECT id,username,email,created,notified FROM requests ORDER BY created DESC').all();},
    dismiss(id){if(!Number.isSafeInteger(id)||id<1)throw new Error('Invalid request ID.');run('DELETE FROM requests WHERE id=?',id);},
    claimMail(){
      return transaction(()=>{
        const req=get('SELECT id,username,email,attempts FROM requests WHERE notified=0 AND next_attempt<=? AND attempts<12 ORDER BY created LIMIT 1',now());
        if(req)run('UPDATE requests SET next_attempt=?, attempts=attempts+1 WHERE id=?',now()+Math.min(60,2**(req.attempts+1))*60000,req.id);
        return req;
      });
    },
    finishMail(id){run('UPDATE requests SET notified=? WHERE id=?',now(),id);},
    close(){db.close();},
  };
}
module.exports={createAccounts,userName,userEmail,validPassword,SESSION_MS,REGISTRATION_RESEND_MS,PASSWORD_RESET_RESEND_MS};
