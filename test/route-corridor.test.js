const test = require('node:test');
const assert = require('node:assert/strict');
const {createCorridorChecks, validateCorridorRequest} = require('../scripts/route-corridor');

const studyBounds = [152, -28, 154, -27];
const qld = {caseId:'test-qld', points:[[153,-27.5],[153.01,-27.51]], widthMetres:35};

test('fine corridor chooses the provider without trusting an input provider URL', () => {
  assert.deepEqual(validateCorridorRequest(qld,studyBounds), {provider:'qld', points:qld.points, widthMetres:35});
  assert.equal(validateCorridorRequest({caseId:'test-ca',points:[[-123,50],[-123,50.01]]},[-124,49,-122,51]).provider,'canada');
  assert.throws(()=>validateCorridorRequest({...qld, provider:'https://example.invalid'},studyBounds), {statusCode:400});
  assert.throws(()=>validateCorridorRequest({...qld, caseId:'../outside'},studyBounds), {statusCode:400});
  assert.throws(()=>validateCorridorRequest({caseId:'test-fr',points:[[3,45],[3,45.01]]},[2,44,4,46]), {statusCode:422});
});

test('ELVIS is an independent NSW refinement source without automatic substitution',()=>{
  const bounds=[150,-34,151,-33],request={caseId:'nsw-study',points:[[150.25,-33.7],[150.26,-33.7]]};
  assert.equal(validateCorridorRequest({...request,source:'nsw-lidar'},bounds,true).provider,'nsw-lidar');
  assert.throws(()=>validateCorridorRequest(request,bounds,true),{statusCode:422});
  assert.throws(()=>validateCorridorRequest({...request,source:'nsw-lidar'},bounds,false),{statusCode:422});
  assert.throws(()=>validateCorridorRequest(request,bounds,false,true),{statusCode:422});
  assert.equal(validateCorridorRequest({...request,source:'nsw-lidar'},bounds,false,true).provider,'nsw-lidar');
  assert.throws(()=>validateCorridorRequest({...qld,source:'nsw-lidar'},studyBounds,true),{statusCode:422});
  assert.throws(()=>validateCorridorRequest({...request,source:'file:///dem.tif'},bounds,true),{statusCode:400});
});

test('fine corridor cannot leave prepared bounds or create unbounded work', () => {
  assert.throws(()=>validateCorridorRequest({...qld, widthMetres:151},studyBounds), {statusCode:400});
  assert.throws(()=>validateCorridorRequest({...qld, points:[[153,-27.5],[155,-27.5]]},studyBounds), {statusCode:400});
  assert.equal(validateCorridorRequest({...qld, points:[[153,-27.5],[153.8,-27.5]]},studyBounds).provider,'qld');
  assert.throws(()=>validateCorridorRequest({...qld,points:[[141,-27.5],[153.8,-27.5]]},[138,-30,155,-25]), {statusCode:413});
  assert.throws(()=>validateCorridorRequest({...qld, points:[qld.points[0],qld.points[0]]},studyBounds), {statusCode:400});
});

test('terrain checks bound concurrent work per account and globally, then free slots', async () => {
  const finish=[];
  const runner=async()=>new Promise(resolve=>finish.push(resolve));
  const check=createCorridorChecks({runner});
  const a=check(qld,{studyBounds,client:'a'});
  await assert.rejects(check(qld,{studyBounds,client:'a'}),{statusCode:429});
  const b=check(qld,{studyBounds,client:'b'});
  await assert.rejects(check(qld,{studyBounds,client:'c'}),{statusCode:429});
  finish[0]('done'); assert.equal(await a,'done');
  const c=check(qld,{studyBounds,client:'c'});
  finish[1]('done'); finish[2]('done');
  await Promise.all([b,c]);
});

test('review server gates corridor downloads before running its terrain worker', async t => {
  const fs=require('node:fs/promises'), os=require('node:os'), path=require('node:path');
  const {createReviewServer}=require('../scripts/route-review-server');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'route-corridor-http-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const caseDir=path.join(root,qld.caseId), vendor=path.join(root,'vendor');
  await fs.mkdir(caseDir); await fs.mkdir(vendor);
  for(const name of ['elevation.f32','hillshade.png','recorded.geojson','contours.geojson'])
    await fs.writeFile(path.join(caseDir,name),'fixture');
  for(const name of ['maplibre-gl.mjs','maplibre-gl-worker.mjs','maplibre-gl.css']) await fs.writeFile(path.join(vendor,name),'fixture');
  await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify({version:1,datasetId:'a'.repeat(64),cases:[
    {id:qld.caseId,bounds:studyBounds,source:{nativeSpacingMetres:5}},
  ]}));
  const calls=[];let finishStream;
  const server=createReviewServer({dataDir:root,vendorDir:vendor,requireStudyAccount:true,
    studyIdentity:req=>req.headers['x-test-identity']?{username:'tester'}:null,
    corridorRunner:async (request, options)=>{calls.push(request);assert.ok(options.signal instanceof AbortSignal);
      if(request.preview)return {chunks:[{id:0,bounds:studyBounds,state:'queued'}],corridor:{type:'Polygon',coordinates:[]}};
      if(options.onProgress){
        options.onProgress({type:'plan',chunks:[{id:0,bounds:studyBounds,state:'queued'}]});
        await new Promise(resolve=>{finishStream=resolve;});
        options.onProgress({type:'chunk',id:0,state:'ready'});
        await options.onTile({type:'tile',tile:{bounds:studyBounds}});
      }
      return {tiles:[],missing:[{reason:'no-coverage'}]};
    }});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const url=origin+'/api/terrain/corridor';
  const post=(body,headers={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json',origin,...headers},body:JSON.stringify(body)});
  assert.equal((await fetch(url)).status,405);
  assert.equal((await post(qld,{origin:'https://example.invalid'})).status,403);
  assert.equal((await post(qld)).status,401);
  assert.equal((await post({...qld,caseId:'missing'}, {'x-test-identity':'1'})).status,404);
  assert.equal((await post({...qld,points:[[153,-27.5],[154.2,-27.5]]},{'x-test-identity':'1'})).status,400);
  assert.equal(calls.length,0);
  const result=await post(qld,{'x-test-identity':'1'});
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.deepEqual(await result.json(),{tiles:[],missing:[{reason:'no-coverage'}]});
  assert.deepEqual(calls,[{provider:'qld',points:qld.points,widthMetres:35}]);
  const plan=await fetch(url+'-plan',{method:'POST',headers:{'content-type':'application/json',origin,'x-test-identity':'1'},body:JSON.stringify(qld)});
  assert.equal(plan.status,200);
  assert.equal((await plan.json()).chunks.length,1);
  assert.equal(calls[1].preview,true);
  const streamed=await post(qld,{'x-test-identity':'1',accept:'application/x-ndjson'});
  assert.match(streamed.headers.get('content-type'),/x-ndjson/);
  assert.equal(streamed.headers.get('x-accel-buffering'),'no');
  const reader=streamed.body.pipeThrough(new TextDecoderStream()).getReader();
  const first=await reader.read();
  assert.equal(JSON.parse(first.value).chunks[0].state,'queued');
  finishStream();
  let rest='';
  for(;;){const next=await reader.read();if(next.done)break;rest+=next.value;}
  assert.deepEqual(rest.trim().split('\n').map(line=>JSON.parse(line).type),['chunk','tile','result']);

});
