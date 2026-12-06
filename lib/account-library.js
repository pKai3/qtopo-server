'use strict';
const {randomUUID}=require('node:crypto');
const {MAX_IMPORT_FILE_BYTES,STORAGE_QUOTA_MESSAGE}=require('./account-study-storage');
const POINT_LIMIT=85.051129;
const PUBLIC_DEMO_FILE_LIMIT=2*1024*1024;
const PUBLIC_DEMO_TOTAL_LIMIT=20*1024*1024;
const idOk=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
const validPoint=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<POINT_LIMIT;
const trim=(v,n)=>typeof v==='string'&&v.trim().length<=n?v.trim():null;
const kinds=new Set(['route','waypoint']);
const safeGpx=gpx=>typeof gpx==='string'&&Buffer.byteLength(gpx)<=MAX_IMPORT_FILE_BYTES&&
  /^\s*(?:<\?xml[^>]*\?>\s*)?<gpx\b[\s\S]*<\/gpx>\s*$/.test(gpx)&&
  !/<(?!\?xml\s)[!?]/i.test(gpx)&&/<trkpt\s/i.test(gpx);
// Public examples carry only validated geometry and generic safety context, not
// a source title, notes, author, links, extensions, or private waypoint labels.
function demoGpx(gpx){
  const attr=(fragment,name)=>fragment.match(new RegExp('(?:^|\\s)'+name+'\\s*=\\s*(["\'])(.*?)\\1','i'))?.[2];
  if(!safeGpx(gpx))throw new Error('The source GPX cannot be copied.');
  // Scan tags once: a malformed private file must not cause repeated scans of
  // its full contents while the administrator tries to publish a copy.
  const segments=[];
  let segment=null,point=null,elevationAt=-1,count=0;
  const bad=()=>{throw new Error('The source GPX contains malformed track data.');};
  const finishPoint=()=>{
    if(!point||!segment)bad();
    segment.push('<trkpt lat="'+point.lat+'" lon="'+point.lon+'">'+point.elevation+'</trkpt>');
    point=null;elevationAt=-1;
  };
  for(const match of gpx.matchAll(/<(\/?)(trkseg|trkpt|ele)(?=[\s/>])([^<>]*)>/gi)){
    const [,closing,tag,attrs]=match,kind=tag.toLowerCase(),selfClosing=attrs.trimEnd().endsWith('/');
    if(kind==='trkseg'){
      if(closing){
        if(!segment||point)bad();
        if(segment.length)segments.push(segment);
        segment=null;
      }else if(!selfClosing){
        if(segment)bad();
        segment=[];
      }
    }else if(kind==='trkpt'){
      if(closing){finishPoint();continue;}
      if(!segment||point||++count>50000)bad();
      const lat=attr(attrs,'lat'),lon=attr(attrs,'lon');
      const coords=[lon,lat].map(v=>v==null||v.trim()===''?NaN:Number(v));
      if(!validPoint(coords))throw new Error('The source GPX contains invalid coordinates.');
      point={lon:coords[0],lat:coords[1],elevation:''};
      if(selfClosing)finishPoint();
    }else if(point){
      if(closing&&elevationAt!==-1){
        const end=match.index;
        const raw=end-elevationAt<=40?gpx.slice(elevationAt,end).trim():'';
        if(/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)&&Number.isFinite(Number(raw)))point.elevation='<ele>'+Number(raw)+'</ele>';
        elevationAt=-1;
      }else if(!closing&&!selfClosing)elevationAt=match.index+match[0].length;
    }
  }
  if(segment||point)bad();
  if(!segments.some(segment=>segment.length>=2))throw new Error('The source GPX has no usable track.');
  const generic='Public example only. This track may include unverified connectors or missing elevation. It is not a validated walking route.';
  return '<?xml version="1.0" encoding="UTF-8"?><gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="QTopo"><metadata><desc>'+generic+'</desc></metadata><trk>'+segments.map(segment=>'<trkseg>'+segment.join('')+'</trkseg>').join('')+'</trk></gpx>';
}
function createAccountLibrary(db,now,transaction,{studyStorage,diskAllows=()=>true}={}){
  db.exec('CREATE TABLE IF NOT EXISTS account_library (id TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE, kind TEXT NOT NULL, name TEXT NOT NULL, notes TEXT NOT NULL, payload TEXT NOT NULL, bytes INTEGER NOT NULL, updated INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS account_library_user ON account_library(username,kind,updated);');
  db.exec('CREATE TABLE IF NOT EXISTS library_demos (id TEXT PRIMARY KEY, name TEXT NOT NULL, gpx TEXT NOT NULL, bytes INTEGER NOT NULL, updated INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS library_demos_time ON library_demos(updated DESC,id);');
  db.exec('CREATE TABLE IF NOT EXISTS library_admin_log (seq INTEGER PRIMARY KEY, actor TEXT NOT NULL, username TEXT NOT NULL, item_id TEXT NOT NULL, action TEXT NOT NULL, updated INTEGER NOT NULL);');
  const list=db.prepare('SELECT id,kind,name,notes,updated,CASE WHEN kind=\'waypoint\' THEN payload ELSE NULL END AS position FROM account_library WHERE username=? ORDER BY updated DESC,id');
  const read=db.prepare('SELECT id,kind,name,notes,payload,bytes,updated FROM account_library WHERE username=? AND id=?');
  const summary=row=>({id:row.id,kind:row.kind,name:row.name,notes:row.notes,updated:row.updated,
    ...(row.position?{point:JSON.parse(row.position)}:{})});
  const failure=(status,error)=>({status,error});
  const demos=db.prepare('SELECT id,name,updated FROM library_demos ORDER BY updated DESC,id');
  const demoItem=row=>({id:row.id,kind:'route',name:row.name,updated:row.updated});
  function audit(actor,username,id,action){
    db.prepare('INSERT INTO library_admin_log (actor,username,item_id,action,updated) VALUES (?,?,?,?,?)').run(actor,username,id,action,now());
    db.exec('DELETE FROM library_admin_log WHERE seq <= (SELECT coalesce(max(seq),0)-1000 FROM library_admin_log);');
  }
  return {
    listDemos:()=>demos.all().map(demoItem),
    getDemo(id){
      if(!idOk(id))return null;
      const row=db.prepare('SELECT id,name,gpx,updated FROM library_demos WHERE id=?').get(id);
      return row?{...demoItem(row),gpx:row.gpx}:null;
    },
    adminHistory:()=>db.prepare('SELECT actor,username,action,updated,item_id AS itemId FROM library_admin_log ORDER BY seq DESC LIMIT 15').all(),
    copyToDemo(actor,username,body){
      const {id,expectedUpdated,confirmPublic}=body??{};
      const name=trim(body?.name,120);
      if(confirmPublic!==true||!idOk(id)||!name||!Number.isSafeInteger(expectedUpdated))return failure(400,'Confirm the public copy and enter a demo title.');
      return transaction(()=>{
        const source=read.get(username,id);
        if(!source||source.kind!=='route')return failure(404,'Saved route not found.');
        if(source.updated!==expectedUpdated)return failure(409,'The route changed. Refresh it before copying.');
        let gpx;
        try{gpx=demoGpx(source.payload);}catch(error){return failure(400,error.message);}
        const bytes=Buffer.byteLength(gpx)+Buffer.byteLength(name),updated=now();
        const q=db.prepare('SELECT count(*) AS count,coalesce(sum(bytes),0) AS bytes FROM library_demos').get();
        if(q.count>=100||bytes>PUBLIC_DEMO_FILE_LIMIT||q.bytes+bytes>PUBLIC_DEMO_TOTAL_LIMIT)return failure(409,'The public demo library is full.');
        const item=demoItem({id:randomUUID(),name,updated});
        db.prepare('INSERT INTO library_demos (id,name,gpx,bytes,updated) VALUES (?,?,?,?,?)').run(item.id,name,gpx,bytes,updated);
        audit(actor,username,id,'public demo copy');
        return {item};
      });
    },
    removeDemo(actor,id){
      if(!idOk(id))return false;
      return transaction(()=>{
        const removed=db.prepare('DELETE FROM library_demos WHERE id=?').run(id).changes===1;
        if(removed)audit(actor,actor,id,'public demo removed');
        return removed;
      });
    },
    duplicateForOwner(actor,username,body){
      const {id,expectedUpdated}=body??{};
      if(!idOk(id)||!Number.isSafeInteger(expectedUpdated)||!trim(body?.name,120))return failure(400,'Choose a saved item and enter a name for the copy.');
      const source=read.get(username,id);
      if(!source)return failure(404,'Saved item not found.');
      if(source.updated!==expectedUpdated)return failure(409,'The item changed. Refresh it before copying.');
      return this.save(actor,{kind:source.kind,name:body.name,notes:source.notes,
        ...(source.kind==='route'?{gpx:source.payload}:{point:JSON.parse(source.payload)})},{actor,originalOwner:username,originalId:id});
    },
    list:username=>list.all(username).map(summary),
    get(username,id){
      if(!idOk(id))return null;
      const row=read.get(username,id);
      return row?{...summary(row),...(row.kind==='route'?{gpx:row.payload}:{point:JSON.parse(row.payload)})}:null;
    },
    save(username,body,admin=null){
      const {id,kind,point,gpx}=body??{};
      const name=trim(body?.name,120),notes=trim(body?.notes??'',1000);
      if(id!=null&&!idOk(id))return failure(400,'Invalid saved item.');
      if(!kinds.has(kind)||!name||notes===null)return failure(400,'Enter a name up to 120 characters and notes up to 1,000 characters.');
      return transaction(()=>{
        const existing=id!=null?read.get(username,id):null;
        if(id!=null&&(!existing||existing.kind!==kind))return failure(404,'Saved item not found.');
        if(!admin&&id!=null&&body.expectedUpdated!==undefined){
          if(!Number.isSafeInteger(body.expectedUpdated))return failure(400,'Choose a current saved item.');
          if(body.expectedUpdated!==existing.updated)return failure(409,'The item changed. Refresh it before saving.');
        }
        if(kind==='route'&&typeof gpx==='string'&&Buffer.byteLength(gpx)>MAX_IMPORT_FILE_BYTES)
          return failure(413,'GPX files must be 25 MB or smaller.');
        if(admin&&id!=null){
          if(body.confirmOriginal!==true||!Number.isSafeInteger(body.expectedUpdated))return failure(400,'Explicitly confirm editing the original.');
          if(body.expectedUpdated!==existing.updated)return failure(409,'The item changed. Refresh it before saving.');
          if(gpx!=null){
            if(kind!=='route'||admin.geometry!==true||body.confirmGeometry!==true)return failure(400,'Track replacement requires a separate confirmation.');
            try{demoGpx(gpx);}catch(error){return failure(400,error.message);}
          }
        }
        let payload;
        if(kind==='waypoint'){
          if(!validPoint(point))return failure(400,'Choose a valid waypoint coordinate.');
          payload=JSON.stringify(point);
        }else{
          if(gpx==null&&existing)payload=existing.payload;
          else if(safeGpx(gpx))payload=gpx;
          else return failure(400,'Save a valid QTopo route GPX.');
        }
        const bytes=Buffer.byteLength(payload)+Buffer.byteLength(name)+Buffer.byteLength(notes);
        if(!existing&&db.prepare('SELECT count(*) AS count FROM account_library WHERE username=?').get(username).count>=500)
          return failure(409,'Your saved places library is full.');
        const growth=bytes-(existing?.bytes??0);
        if(studyStorage&&!studyStorage.admit(username,growth))return failure(507,STORAGE_QUOTA_MESSAGE);
        if(!diskAllows(growth))return failure(507,'Not enough server disk space to save this item.');
        const key=existing?id:randomUUID(),updated=existing?Math.max(now(),existing.updated+1):now();
        if(existing)db.prepare('UPDATE account_library SET name=?,notes=?,payload=?,bytes=?,updated=? WHERE username=? AND id=?').run(name,notes,payload,bytes,updated,username,key);
        else db.prepare('INSERT INTO account_library VALUES (?,?,?,?,?,?,?,?)').run(key,username,kind,name,notes,payload,bytes,updated);
        if(admin)audit(admin.actor,admin.originalOwner??username,existing?key:admin.originalId??key,existing?(admin.geometry?'original track replaced':'original edited'):'copied to owner library');
        return {item:summary({id:key,kind,name,notes,updated,position:kind==='waypoint'?payload:null})};
      });
    },
    recordStudyAdminAction(actor,username,id,action){audit(actor,username,id,action);},
    removeRouteForAdmin(actor,username,id,expectedUpdated){
      if(!idOk(id)||!Number.isSafeInteger(expectedUpdated))return failure(400,'Choose an existing saved GPX snapshot.');
      return transaction(()=>{
        const found=read.get(username,id);
        if(found?.kind!=='route')return failure(404,'Saved GPX snapshot not found.');
        if(found.updated!==expectedUpdated)return failure(409,'This snapshot changed. Refresh before deleting.');
        db.prepare('DELETE FROM account_library WHERE username=? AND id=?').run(username,id);
        audit(actor,username,id,'GPX snapshot deleted');
        return {ok:true};
      });
    },
    removeIfCurrent(username,id,expectedUpdated){
      if(!idOk(id)||!Number.isSafeInteger(expectedUpdated))return failure(400,'Choose a current saved item.');
      return transaction(()=>{
        const existing=read.get(username,id);
        if(!existing)return failure(404,'Saved item not found.');
        if(existing.updated!==expectedUpdated)return failure(409,'The item changed. Refresh it before deleting.');
        db.prepare('DELETE FROM account_library WHERE username=? AND id=?').run(username,id);
        return {ok:true};
      });
    },
    remove(username,id){return idOk(id)&&db.prepare('DELETE FROM account_library WHERE username=? AND id=?').run(username,id).changes===1;},
  };
}
module.exports={createAccountLibrary};
