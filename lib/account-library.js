'use strict';
const {randomUUID}=require('node:crypto');
const POINT_LIMIT=85.051129;
const ROUTE_LIMIT=2*1024*1024;
const ACCOUNT_LIMIT=20*1024*1024;
const idOk=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
const validPoint=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<POINT_LIMIT;
const trim=(v,n)=>typeof v==='string'&&v.trim().length<=n?v.trim():null;
const kinds=new Set(['route','waypoint']);
const safeGpx=gpx=>typeof gpx==='string'&&Buffer.byteLength(gpx)<=ROUTE_LIMIT&&
  /^\s*(?:<\?xml[^>]*\?>\s*)?<gpx\b[\s\S]*<\/gpx>\s*$/.test(gpx)&&
  !/<(?!\?xml\s)[!?]/i.test(gpx)&&/<trkpt\s/i.test(gpx);
function createAccountLibrary(db,now,transaction){
  db.exec('CREATE TABLE IF NOT EXISTS account_library (id TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE, kind TEXT NOT NULL, name TEXT NOT NULL, notes TEXT NOT NULL, payload TEXT NOT NULL, bytes INTEGER NOT NULL, updated INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS account_library_user ON account_library(username,kind,updated);');
  const list=db.prepare('SELECT id,kind,name,notes,updated,CASE WHEN kind=\'waypoint\' THEN payload ELSE NULL END AS position FROM account_library WHERE username=? ORDER BY updated DESC,id');
  const read=db.prepare('SELECT id,kind,name,notes,payload,updated FROM account_library WHERE username=? AND id=?');
  const summary=row=>({id:row.id,kind:row.kind,name:row.name,notes:row.notes,updated:row.updated,
    ...(row.position?{point:JSON.parse(row.position)}:{})});
  const failure=(status,error)=>({status,error});
  return {
    list:username=>list.all(username).map(summary),
    get(username,id){
      if(!idOk(id))return null;
      const row=read.get(username,id);
      return row?{...summary(row),...(row.kind==='route'?{gpx:row.payload}:{point:JSON.parse(row.payload)})}:null;
    },
    save(username,body){
      const {id,kind,point,gpx}=body??{};
      const name=trim(body?.name,120),notes=trim(body?.notes??'',1000);
      if(id!=null&&!idOk(id))return failure(400,'Invalid saved item.');
      if(!kinds.has(kind)||!name||notes===null)return failure(400,'Enter a name up to 120 characters and notes up to 1,000 characters.');
      return transaction(()=>{
        const existing=id!=null?read.get(username,id):null;
        if(id!=null&&(!existing||existing.kind!==kind))return failure(404,'Saved item not found.');
        let payload;
        if(kind==='waypoint'){
          if(!validPoint(point))return failure(400,'Choose a valid waypoint coordinate.');
          payload=JSON.stringify(point);
        }else{
          if(gpx==null&&existing)payload=existing.payload;
          else if(safeGpx(gpx))payload=gpx;
          else return failure(400,'Save a valid QTopo route (maximum 2 MiB).');
        }
        const bytes=Buffer.byteLength(payload)+Buffer.byteLength(name)+Buffer.byteLength(notes);
        const q=db.prepare('SELECT count(*) AS count,coalesce(sum(bytes),0) AS bytes FROM account_library WHERE username=?').get(username);
        const old=existing?Buffer.byteLength(existing.payload)+Buffer.byteLength(existing.name)+Buffer.byteLength(existing.notes):0;
        if((!existing&&q.count>=500)||q.bytes-old+bytes>ACCOUNT_LIMIT)return failure(409,'Your saved places library is full.');
        const key=existing?id:randomUUID(),updated=now();
        if(existing)db.prepare('UPDATE account_library SET name=?,notes=?,payload=?,bytes=?,updated=? WHERE username=? AND id=?').run(name,notes,payload,bytes,updated,username,key);
        else db.prepare('INSERT INTO account_library VALUES (?,?,?,?,?,?,?,?)').run(key,username,kind,name,notes,payload,bytes,updated);
        return {item:summary({id:key,kind,name,notes,updated,position:kind==='waypoint'?payload:null})};
      });
    },
    remove(username,id){return idOk(id)&&db.prepare('DELETE FROM account_library WHERE username=? AND id=?').run(username,id).changes===1;},
  };
}
module.exports={createAccountLibrary};
