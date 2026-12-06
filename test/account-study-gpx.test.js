'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {createAccountStudies}=require('../lib/account-studies');
const {emptyReview,routeGpx}=require('../tools/route-review/core.mjs');
const {validStudyGpx,MAX_STUDY_GPX_BYTES}=require('../tools/route-review/study-gpx.mjs');

const coordinate=[152.3,-27.4], second=[152.4,-27.5];
const exportRoute=(notes='Use track & turn <here>')=>routeGpx(
  {name:'Hill "loop" ☀️',notes,points:[coordinate,second]},()=>153,
  "One person's terrain plan",{
    routeStops:[{name:'Rest & refill',point:coordinate}],
    anchorEscapes:[{ranges:[{startPointIndex:0,endPointIndex:1}]}]
  });

test('only bounded generated route GPX with valid geographic points is accepted',()=>{
  const gpx=exportRoute();
  assert.ok(validStudyGpx(gpx));
  assert.match(gpx,/<wpt /);
  assert.match(gpx,/<cmt>Anchor exit/);
  assert.match(gpx,/&lt;here&gt;/);
  assert.ok(validStudyGpx(routeGpx({name:'Override',notes:'',points:[coordinate,second]},()=>null,'Straight override',
    {overrides:[{startPointIndex:0,endPointIndex:1}]})));
  for(const bad of [
    '<!DOCTYPE gpx SYSTEM "file:///dev/null">'+gpx,
    gpx.replace('&amp;','&external;'),
    gpx.replace('<ele>153.00</ele>','<script/>'),
    gpx.replace('lon="152.3000000"','lon="181"'),
    gpx.replace('lat="-27.4000000"','lat="NaN"'),
    gpx.replace(/<trkpt[^\n]*\n/,''),
    gpx.replace('Hill','Hill\u0000'),
    gpx.replace('Hill','Hill\ud800'),
    gpx.trimEnd()+'<gpx/>\n',
    exportRoute('✔'.repeat(MAX_STUDY_GPX_BYTES/2))
  ])assert.equal(validStudyGpx(bad),false);
});

test('a completed GPX is kept independently of terrain and edits, privately and across restart',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'qtopo-gpx-store-'));
  const file=path.join(directory,'accounts.sqlite');
  const open=()=>{
    const db=new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS users(username TEXT PRIMARY KEY); INSERT OR IGNORE INTO users VALUES (\'mapper\'),(\'other\')');
    return db;
  };
  let db=open();
  t.after(()=>{db.close();fs.rmSync(directory,{recursive:true,force:true});});
  const firstId='study-11111111-1111-1111-1111-111111111111';
  const c={id:firstId,kind:'endpoints',endpoints:{start:coordinate,end:second}};
  const datasetId='a'.repeat(64),review=emptyReview({datasetId,cases:[c]});
  const entry=review.cases[firstId];
  entry.segments[0].waypoints.push({id:'rest',name:'Rest & refill',point:coordinate});
  const body={caseId:firstId,name:'Archived route',snapshot:{entry,routing:review.routing}};
  const terrain=id=>id===firstId?{case:c,datasetId}:null;
  let store=createAccountStudies(db);
  const initial=store.save('mapper',body,terrain).item;
  assert.equal(initial.hasGpx,undefined);
  const update={...body,id:initial.id,expectedUpdated:initial.updated};
  const gpx=exportRoute();
  assert.equal(store.save('mapper',{...update,gpx:'garbage'},terrain).status,400);
  const retained=store.save('mapper',{...update,gpx},terrain).item;
  assert.equal(retained.hasGpx,true);
  assert.equal(store.save('mapper',{...update,gpx:exportRoute('another device')},terrain).status,409);
  const edited=store.save('mapper',{...update,expectedUpdated:retained.updated,name:'Updated title'},terrain).item;
  assert.equal(edited.hasGpx,true);
  // Legacy databases did not store GPX byte counts. Recover them without
  // modifying the archived GPX text, including UTF-8 rather than UTF-16 sizes.
  db.exec(`ALTER TABLE account_study_exports RENAME TO exports_old;
    CREATE TABLE account_study_exports (study_id TEXT PRIMARY KEY REFERENCES account_studies(id) ON DELETE CASCADE,gpx TEXT NOT NULL);
    INSERT INTO account_study_exports SELECT study_id,gpx FROM exports_old;
    DROP TABLE exports_old;`);
  db.close();db=open();store=createAccountStudies(db);
  assert.equal(db.prepare('SELECT bytes FROM account_study_exports').get().bytes,Buffer.byteLength(gpx));
  assert.equal(store.getGpx('mapper',initial.id),gpx);
  assert.equal(store.getGpx('other',initial.id),null);
  assert.equal(store.getGpx('mapper','not-a-study-id'),null);
  assert.equal(store.list('mapper')[0].hasGpx,true);
  assert.equal(store.list('mapper')[0].gpx,undefined);
  assert.equal(store.get('mapper',initial.id).gpx,undefined);
  assert.equal(store.get('mapper',initial.id).snapshot.entry.segments[0].waypoints.length,1);
  assert.equal(store.list('other').length,0);
  const next=exportRoute('New completed geometry');
  assert.equal(store.save('mapper',{...update,expectedUpdated:edited.updated,gpx:next},terrain).item.hasGpx,true);
  assert.equal(store.getGpx('mapper',initial.id),next);
  store.removeCase(firstId);
  assert.equal(store.getGpx('mapper',initial.id),null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_study_exports').get().n,0);
});
