const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {Readable}=require('node:stream');
const {createStudyJobs,validateRequest,readStudyBody}=require('../scripts/route-study-jobs');
const {MAX_IMPORT_FILE_BYTES}=require('../lib/account-study-storage');
const {MAX_GPX_IMPORT_BYTES}=require('../tools/route-review/study-gpx.mjs');

function request(bytes){
  const req=Readable.from([bytes]);
  req.headers={'content-type':'application/json','content-length':String(bytes.length)};
  return req;
}
const gpx='<gpx><trk><trkseg><trkpt lon="152" lat="-28"/><trkpt lon="152.001" lat="-28.001"/></trkseg></trk></gpx>';

test('all import UI limits match exact UTF-8 MB, independently of JSON quoting overhead',async()=>{
  const {MAX_PROJECT_IMPORT_BYTES,parseProjectImport}=await import('../public/project-import.mjs');
  const {COMPARISON_GPX_MAX_BYTES,parseComparisonGpx}=await import('../tools/route-review/comparison-gpx.mjs');
  for(const cap of [MAX_PROJECT_IMPORT_BYTES,MAX_IMPORT_FILE_BYTES,MAX_GPX_IMPORT_BYTES,COMPARISON_GPX_MAX_BYTES])assert.equal(cap,25_000_000);
  const title='Quoted recording',prefix='<gpx><!--',suffix='-->'+gpx.slice(5);
  const track=prefix+'"'.repeat(MAX_GPX_IMPORT_BYTES-prefix.length-suffix.length)+suffix;
  const encoded=Buffer.from(JSON.stringify({title,gpx:track}));
  assert.ok(encoded.length>MAX_GPX_IMPORT_BYTES*1.9);
  const parsed=await readStudyBody(request(encoded));
  assert.equal(validateRequest(parsed).gpx.length,MAX_GPX_IMPORT_BYTES);
  assert.throws(()=>validateRequest({title,gpx:track+' '}),{statusCode:413,message:/up to 25 MB/});
  const wide='é'.repeat(MAX_GPX_IMPORT_BYTES/2+1);
  assert.throws(()=>validateRequest({title,gpx:wide}),{statusCode:413});
  assert.throws(()=>parseProjectImport(wide,'track.gpx'),/up to 25 MB/);
  assert.throws(()=>parseComparisonGpx(wide),/up to 25 MB/);
  const tooBig=Readable.from([Buffer.from('{}')]);tooBig.headers={'content-type':'application/json','content-length':'999999999'};
  await assert.rejects(readStudyBody(tooBig),{statusCode:413});
  await assert.rejects(readStudyBody(request(Buffer.from('{}')),{maxBytes:1}),{statusCode:413});
});

test('original study GPX is charged once to its owner, survives restart, and deletion releases the charge',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'qtopo-gpx-quota-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const requests=[];
  const opts={studiesDir:directory,basePack:directory,minFreeBytes:0,statfs:()=>({bavail:1000000,bsize:4096}),runner:async()=>1,
    admitRawStudyBytes:(username,bytes)=>{requests.push({username,bytes});return username==='alice'||username==='carol';}};
  let jobs=createStudyJobs(opts);
  const bytes=Buffer.byteLength(gpx);
  try{
    assert.throws(()=>jobs.create({title:'Denied',gpx},'bob'),{statusCode:507});
    assert.deepEqual(await fs.readdir(directory),[],'no retained GPX or job is written when disallowed');
    const a=jobs.create({title:'Alice recording',gpx},'alice');
    jobs.create({title:'Alice endpoints',endpoints:{start:[152,-28],end:[152.001,-28.001]}},'alice');
    const c=jobs.create({title:'Carol recording',gpx},'carol');
    jobs.create({title:'Local standalone',gpx});
    assert.deepEqual(requests,[{username:'bob',bytes},{username:'alice',bytes},{username:'carol',bytes}]);
    assert.deepEqual(jobs.rawStudyUsage('alice'),{usedBytes:bytes,studies:[{id:a.id,bytes}]});
    assert.deepEqual(jobs.rawStudyUsage('carol'),{usedBytes:bytes,studies:[{id:c.id,bytes}]});
    assert.deepEqual(jobs.rawStudyUsage(null),{usedBytes:0,studies:[]});
    await jobs.close();
    jobs=createStudyJobs(opts);
    assert.deepEqual(jobs.rawStudyUsage('alice'),{usedBytes:bytes,studies:[{id:a.id,bytes}]});
    assert.equal(await fs.readFile(path.join(directory,a.id,'original.gpx'),'utf8'),gpx);
    const run=jobs.remove({caseId:a.id});
    assert.deepEqual(jobs.rawStudyUsage('alice'),{usedBytes:0,studies:[]});
    await run;
    assert.deepEqual(jobs.rawStudyUsage('carol'),{usedBytes:bytes,studies:[{id:c.id,bytes}]});
    await assert.rejects(fs.access(path.join(directory,a.id,'original.gpx')),{code:'ENOENT'});
  }finally{await jobs.close();}
});
