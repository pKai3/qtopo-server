'use strict';
const {createHash,randomUUID}=require('node:crypto');

const MAX_PROJECTS=100;
const MAX_NAME=100;
const DEFAULT_NAME='Default';
// Keep inserts from every account creation path atomic, with no per-connection SQL functions.
const uuidSql="lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-8' || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))";
const idOk=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const caseOk=value=>typeof value==='string'&&/^[a-z0-9-]{1,100}$/.test(value);
const kindOk=value=>value==='waypoint'||value==='route'||value==='study';
const fail=(status,error)=>({status,error});
const itemRevisions=items=>items.map(({kind,id,updated})=>[kind,id,updated]).sort((a,b)=>a[1].localeCompare(b[1]));
const removalToken=(project,items)=>createHash('sha256')
  .update(JSON.stringify([project.id,project.name,project.created,itemRevisions(items)])).digest('hex');
const checkedName=value=>{
  if(typeof value!=='string'||/[\p{C}\p{Zl}\p{Zp}]/u.test(value))return null;
  const name=value.trim().normalize('NFC');
  return name&&name.length<=MAX_NAME?name:null;
};

function createAccountProjects(db,now,transaction){
  transaction(()=>{
    db.exec(`
    CREATE TABLE IF NOT EXISTS account_projects (
      id TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE, created INTEGER NOT NULL,
      UNIQUE(username,id),UNIQUE(username,name)
    );
    CREATE TABLE IF NOT EXISTS account_project_preferences (
      username TEXT PRIMARY KEY REFERENCES users(username) ON DELETE CASCADE,
      default_id TEXT NOT NULL, active_id TEXT NOT NULL,
      FOREIGN KEY(username,default_id) REFERENCES account_projects(username,id),
      FOREIGN KEY(username,active_id) REFERENCES account_projects(username,id)
    );
    CREATE TABLE IF NOT EXISTS account_project_items (
      username TEXT NOT NULL, project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('waypoint','route','study')), item_id TEXT NOT NULL,
      PRIMARY KEY(username,kind,item_id),
      FOREIGN KEY(username,project_id) REFERENCES account_projects(username,id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS account_project_items_folder ON account_project_items(username,project_id);
    CREATE TRIGGER IF NOT EXISTS account_project_user_created AFTER INSERT ON users BEGIN
      INSERT INTO account_projects (id,username,name,created)
        VALUES (${uuidSql},NEW.username,'${DEFAULT_NAME}',unixepoch()*1000);
      INSERT INTO account_project_preferences (username,default_id,active_id)
        SELECT username,id,id FROM account_projects WHERE username=NEW.username AND name='${DEFAULT_NAME}';
    END;
    CREATE TRIGGER IF NOT EXISTS account_project_library_added AFTER INSERT ON account_library BEGIN
      INSERT INTO account_project_items (username,project_id,kind,item_id)
        SELECT username,active_id,NEW.kind,NEW.id FROM account_project_preferences WHERE username=NEW.username;
    END;
    CREATE TRIGGER IF NOT EXISTS account_project_study_added AFTER INSERT ON account_studies BEGIN
      INSERT INTO account_project_items (username,project_id,kind,item_id)
        SELECT username,active_id,'study',NEW.id FROM account_project_preferences WHERE username=NEW.username;
    END;
    CREATE TRIGGER IF NOT EXISTS account_project_library_removed AFTER DELETE ON account_library BEGIN
      DELETE FROM account_project_items WHERE username=OLD.username AND kind=OLD.kind AND item_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS account_project_study_removed AFTER DELETE ON account_studies BEGIN
      DELETE FROM account_project_items WHERE username=OLD.username AND kind='study' AND item_id=OLD.id;
    END;
    `);
    // Existing folders and assignments survive the upgrade. A pre-existing "Default"
    // is adopted to avoid renaming an existing folder or duplicating any items.
    db.prepare(`INSERT INTO account_projects (id,username,name,created)
      SELECT ${uuidSql},u.username,?,? FROM users u
      WHERE NOT EXISTS (SELECT 1 FROM account_project_preferences p WHERE p.username=u.username)
        AND NOT EXISTS (SELECT 1 FROM account_projects f WHERE f.username=u.username AND f.name=?)`)
      .run(DEFAULT_NAME,now(),DEFAULT_NAME);
    db.prepare(`INSERT INTO account_project_preferences (username,default_id,active_id)
      SELECT username,id,id FROM account_projects f WHERE name=?
        AND NOT EXISTS (SELECT 1 FROM account_project_preferences p WHERE p.username=f.username)`).run(DEFAULT_NAME);
    db.exec(`
      INSERT OR IGNORE INTO account_project_items (username,project_id,kind,item_id)
        SELECT l.username,p.default_id,l.kind,l.id FROM account_library l
        JOIN account_project_preferences p ON p.username=l.username;
      INSERT OR IGNORE INTO account_project_items (username,project_id,kind,item_id)
        SELECT s.username,p.default_id,'study',s.id FROM account_studies s
        JOIN account_project_preferences p ON p.username=s.username;
    `);
  });
  const folders=db.prepare('SELECT id,name,created FROM account_projects WHERE username=? ORDER BY name COLLATE NOCASE,id');
  const read=db.prepare('SELECT id,name,created FROM account_projects WHERE username=? AND id=?');
  const named=db.prepare('SELECT id FROM account_projects WHERE username=? AND name=?');
  const count=db.prepare('SELECT count(*) AS total FROM account_projects WHERE username=?');
  const create=db.prepare('INSERT INTO account_projects (id,username,name,created) VALUES (?,?,?,?)');
  const rename=db.prepare('UPDATE account_projects SET name=? WHERE username=? AND id=?');
  const remove=db.prepare('DELETE FROM account_projects WHERE username=? AND id=?');
  const ownedLibrary=db.prepare('SELECT 1 FROM account_library WHERE username=? AND id=? AND kind=?');
  const ownedStudy=db.prepare('SELECT 1 FROM account_studies WHERE username=? AND id=?');
  const projectForRoute=db.prepare(`SELECT p.project_id AS activeId FROM account_library l
    JOIN account_project_items p ON p.username=l.username AND p.kind=l.kind AND p.item_id=l.id
    WHERE l.username=? AND l.kind='route' AND l.id=?`);
  const projectForStudy=column=>db.prepare(`SELECT p.project_id AS activeId FROM account_studies s
    JOIN account_project_items p ON p.username=s.username AND p.kind='study' AND p.item_id=s.id
    WHERE s.username=? AND s.${column}=?`);
  const projectForStudyId=projectForStudy('id'),projectForStudyCase=projectForStudy('case_id');
  const move=db.prepare(`INSERT INTO account_project_items (username,project_id,kind,item_id) VALUES (?,?,?,?)
    ON CONFLICT(username,kind,item_id) DO UPDATE SET project_id=excluded.project_id`);
  const preferences=db.prepare('SELECT default_id AS defaultId,active_id AS activeId FROM account_project_preferences WHERE username=?');
  const activate=db.prepare('UPDATE account_project_preferences SET active_id=? WHERE username=?');
  const resetFolder=db.prepare('UPDATE account_projects SET created=? WHERE username=? AND id=?');
  const removeLibrary=db.prepare('DELETE FROM account_library WHERE username=? AND kind=? AND id=?');
  const libraryItems=db.prepare(`SELECT l.id,l.kind,l.name,l.notes,l.updated,
      CASE WHEN l.kind='waypoint' THEN l.payload ELSE NULL END AS position,p.project_id AS projectId
    FROM account_library l LEFT JOIN account_project_items p ON p.username=l.username AND p.kind=l.kind AND p.item_id=l.id
    WHERE l.username=?`);
  const studyItems=db.prepare(`SELECT s.id,'study' AS kind,s.name,s.updated,s.case_id AS caseId,p.project_id AS projectId
    FROM account_studies s LEFT JOIN account_project_items p ON p.username=s.username AND p.kind='study' AND p.item_id=s.id
    WHERE s.username=?`);
  const folderNotFound=()=>fail(404,'Project folder not found.');
  const badName=()=>fail(400,'Enter a project folder name of up to 100 characters.');
  function savedItems(username){
    const items=libraryItems.all(username).map(({position,...item})=>({
      ...item,...(position?{point:JSON.parse(position)}:{})
    })).concat(studyItems.all(username).map(row=>({...row})));
    items.sort((a,b)=>a.name.localeCompare(b.name)||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
    return items;
  }
  const changed=()=>fail(409,'This folder changed. Review its current contents before deleting it.');
  return {
    studyFolders(username) {
      const {defaultId=null}=preferences.get(username)||{};
      return {defaultId,folders:folders.all(username).map(({id,name})=>({id,name})),
        studies:studyItems.all(username).map(({caseId,projectId})=>({caseId,projectId}))};
    },
    list(username){
      const {defaultId=null,activeId=null}=preferences.get(username)||{};
      const items=savedItems(username);
      const byFolder=new Map();
      for(const item of items){
        if(!byFolder.has(item.projectId))byFolder.set(item.projectId,[]);
        byFolder.get(item.projectId).push(item);
      }
      const projects=folders.all(username).map(row=>({...row,isDefault:row.id===defaultId,
        removalToken:removalToken(row,byFolder.get(row.id)||[])}));
      projects.sort((a,b)=>Number(b.isDefault)-Number(a.isDefault));
      return {projects,items,defaultId,activeId};
    },
    create(username,value,{makeActive=true}={}){
      const name=checkedName(value);
      if(!name)return badName();
      return transaction(()=>{
        if(named.get(username,name))return fail(409,'You already have a project folder with that name.');
        if(count.get(username).total>=MAX_PROJECTS)return fail(409,'You can have up to 100 project folders.');
        const project={id:randomUUID(),name,created:now()};
        create.run(project.id,username,project.name,project.created);
        if(makeActive)activate.run(project.id,username);
        return {project,activeId:preferences.get(username).activeId};
      });
    },
    rename(username,id,value){
      const name=checkedName(value);
      if(!name)return badName();
      return transaction(()=>{
        const project=idOk(id)&&read.get(username,id);
        if(!project)return folderNotFound();
        if(preferences.get(username).defaultId===id)return fail(409,'The Default project cannot be renamed.');
        const duplicate=named.get(username,name);
        if(duplicate&&duplicate.id!==id)return fail(409,'You already have a project folder with that name.');
        rename.run(name,username,id);
        return {project:{...project,name}};
      });
    },
    activate(username,id){
      return transaction(()=>{
        if(!idOk(id)||!read.get(username,id))return folderNotFound();
        activate.run(id,username);
        return {ok:true,activeId:id};
      });
    },
    activateItem(username,{kind,id,caseId}={}){
      if(!(kind==='route'||kind==='study')||!(caseId===undefined?idOk(id):kind==='study'&&id===undefined&&caseOk(caseId)))
        return fail(400,'Choose a saved route or study.');
      return transaction(()=>{
        // Resolve assignment in the same transaction as activation. The joins
        // require the underlying item to belong to this account, not just its id.
        const row=kind==='route'?projectForRoute.get(username,id):caseId===undefined
          ?projectForStudyId.get(username,id):projectForStudyCase.get(username,caseId);
        if(!row)return fail(404,'Saved item not found.');
        const {activeId}=row;
        if(preferences.get(username)?.activeId!==activeId)activate.run(activeId,username);
        return {activeId};
      });
    },
    reviewRemoval(username,id,token){
      if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return fail(400,'Confirm the current project folder and its contents.');
      return transaction(()=>{
        const project=idOk(id)&&read.get(username,id);
        if(!project)return folderNotFound();
        const items=savedItems(username).filter(item=>item.projectId===id);
        if(token!==removalToken(project,items))return changed();
        return {project,items};
      });
    },
    finishRemoval(username,{project,items}){
      return transaction(()=>{
        const {defaultId,activeId}=preferences.get(username);
        const current=read.get(username,project.id);
        if(!current||current.name!==project.name||current.created!==project.created)return changed();
        const remaining=savedItems(username).filter(item=>item.projectId===project.id);
        // The study service has already journalled deletion and removed the saved
        // study rows. Never delete GPX or waypoints added, moved, or edited later.
        if(JSON.stringify(itemRevisions(remaining))!==JSON.stringify(itemRevisions(items.filter(i=>i.kind!=='study'))))
          return changed();
        for(const item of remaining)removeLibrary.run(username,item.kind,item.id);
        if(project.id===defaultId){
          // Reset the singleton without leaving an account without a folder
          // even briefly. Change its revision to invalidate confirmations.
          resetFolder.run(Math.max(now(),current.created+1),username,defaultId);
          activate.run(defaultId,username);
          return {ok:true,reset:true};
        }
        if(project.id===activeId)activate.run(defaultId,username);
        remove.run(username,project.id);
        return {ok:true};
      });
    },
    move(username,{kind,id,projectId}={}){
      if(!kindOk(kind)||!idOk(id)||!idOk(projectId))
        return fail(400,'Choose a saved item and a project folder.');
      return transaction(()=>{
        if(!(kind==='study'?ownedStudy.get(username,id):ownedLibrary.get(username,id,kind)))
          return fail(404,'Saved item not found.');
        if(!read.get(username,projectId))return folderNotFound();
        move.run(username,projectId,kind,id);
        return {ok:true};
      });
    },
  };
}

module.exports={createAccountProjects};
