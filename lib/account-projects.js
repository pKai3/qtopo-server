'use strict';
const {randomUUID}=require('node:crypto');

const MAX_PROJECTS=100;
const MAX_NAME=100;
const idOk=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const kindOk=value=>value==='waypoint'||value==='route'||value==='study';
const fail=(status,error)=>({status,error});
const checkedName=value=>{
  if(typeof value!=='string'||/[\p{C}\p{Zl}\p{Zp}]/u.test(value))return null;
  const name=value.trim().normalize('NFC');
  return name&&name.length<=MAX_NAME?name:null;
};

function createAccountProjects(db,now,transaction){
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_projects (
      id TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE, created INTEGER NOT NULL,
      UNIQUE(username,id),UNIQUE(username,name)
    );
    CREATE TABLE IF NOT EXISTS account_project_items (
      username TEXT NOT NULL, project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('waypoint','route','study')), item_id TEXT NOT NULL,
      PRIMARY KEY(username,kind,item_id),
      FOREIGN KEY(username,project_id) REFERENCES account_projects(username,id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS account_project_items_folder ON account_project_items(username,project_id);
    CREATE TRIGGER IF NOT EXISTS account_project_library_removed AFTER DELETE ON account_library BEGIN
      DELETE FROM account_project_items WHERE username=OLD.username AND kind=OLD.kind AND item_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS account_project_study_removed AFTER DELETE ON account_studies BEGIN
      DELETE FROM account_project_items WHERE username=OLD.username AND kind='study' AND item_id=OLD.id;
    END;
  `);
  const folders=db.prepare('SELECT id,name,created FROM account_projects WHERE username=? ORDER BY name COLLATE NOCASE,id');
  const read=db.prepare('SELECT id,name,created FROM account_projects WHERE username=? AND id=?');
  const named=db.prepare('SELECT id FROM account_projects WHERE username=? AND name=?');
  const count=db.prepare('SELECT count(*) AS total FROM account_projects WHERE username=?');
  const create=db.prepare('INSERT INTO account_projects (id,username,name,created) VALUES (?,?,?,?)');
  const rename=db.prepare('UPDATE account_projects SET name=? WHERE username=? AND id=?');
  const remove=db.prepare('DELETE FROM account_projects WHERE username=? AND id=?');
  const ownedLibrary=db.prepare('SELECT 1 FROM account_library WHERE username=? AND id=? AND kind=?');
  const ownedStudy=db.prepare('SELECT 1 FROM account_studies WHERE username=? AND id=?');
  const move=db.prepare(`INSERT INTO account_project_items (username,project_id,kind,item_id) VALUES (?,?,?,?)
    ON CONFLICT(username,kind,item_id) DO UPDATE SET project_id=excluded.project_id`);
  const unfile=db.prepare('DELETE FROM account_project_items WHERE username=? AND kind=? AND item_id=?');
  const libraryItems=db.prepare(`SELECT l.id,l.kind,l.name,
      CASE WHEN l.kind='waypoint' THEN l.payload ELSE NULL END AS position,p.project_id AS projectId
    FROM account_library l LEFT JOIN account_project_items p ON p.username=l.username AND p.kind=l.kind AND p.item_id=l.id
    WHERE l.username=?`);
  const studyItems=db.prepare(`SELECT s.id,'study' AS kind,s.name,s.case_id AS caseId,p.project_id AS projectId
    FROM account_studies s LEFT JOIN account_project_items p ON p.username=s.username AND p.kind='study' AND p.item_id=s.id
    WHERE s.username=?`);
  const folderNotFound=()=>fail(404,'Project folder not found.');
  const badName=()=>fail(400,'Enter a project folder name of up to 100 characters.');
  return {
    list(username){
      const projects=folders.all(username).map(row=>({...row}));
      const items=libraryItems.all(username).map(({position,...item})=>({
        ...item,...(position?{point:JSON.parse(position)}:{})
      })).concat(studyItems.all(username).map(row=>({...row})));
      items.sort((a,b)=>a.name.localeCompare(b.name)||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
      return {projects,items};
    },
    create(username,value){
      const name=checkedName(value);
      if(!name)return badName();
      return transaction(()=>{
        if(named.get(username,name))return fail(409,'You already have a project folder with that name.');
        if(count.get(username).total>=MAX_PROJECTS)return fail(409,'You can have up to 100 project folders.');
        const project={id:randomUUID(),name,created:now()};
        create.run(project.id,username,project.name,project.created);
        return {project};
      });
    },
    rename(username,id,value){
      const name=checkedName(value);
      if(!name)return badName();
      return transaction(()=>{
        const project=idOk(id)&&read.get(username,id);
        if(!project)return folderNotFound();
        const duplicate=named.get(username,name);
        if(duplicate&&duplicate.id!==id)return fail(409,'You already have a project folder with that name.');
        rename.run(name,username,id);
        return {project:{...project,name}};
      });
    },
    remove(username,id){
      return idOk(id)&&remove.run(username,id).changes?{ok:true}:folderNotFound();
    },
    move(username,{kind,id,projectId}={}){
      if(!kindOk(kind)||!idOk(id)||(projectId!==null&&!idOk(projectId)))
        return fail(400,'Choose a saved item and a project folder.');
      return transaction(()=>{
        if(!(kind==='study'?ownedStudy.get(username,id):ownedLibrary.get(username,id,kind)))
          return fail(404,'Saved item not found.');
        if(projectId===null)unfile.run(username,kind,id);
        else{
          if(!read.get(username,projectId))return folderNotFound();
          move.run(username,projectId,kind,id);
        }
        return {ok:true};
      });
    },
  };
}

module.exports={createAccountProjects};
