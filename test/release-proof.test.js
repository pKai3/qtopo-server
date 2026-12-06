'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {receipt,mergeCandidate,findGreenProof}=require('../scripts/release-proof');
const base='a'.repeat(40),head='b'.repeat(40),tree='c'.repeat(40),other='d'.repeat(40);
const options={parents:[base,head],before:base,tree,repo:'owner/project',repoId:'42'};
const run={id:1,event:'pull_request',status:'completed',conclusion:'success',path:'.github/workflows/docker.yml',head_sha:head,head_repository:{id:42}};
const ok=name=>({name,status:'completed',conclusion:'success'});
const jobs=[ok('test'),ok('container'),ok(receipt(base,tree))];
const apiFor=(workflow_runs,listedJobs)=>async endpoint=>{
  if(endpoint.includes('/workflows/docker.yml/runs?')){
    assert.match(endpoint,new RegExp('head_sha='+head));return {workflow_runs};
  }
  assert.match(endpoint,/\/runs\/1\/jobs\?filter=latest/);
  return {jobs:listedJobs};
};
test('exact PR tree and base can authorize reuse after both full checks passed',async()=>{
  assert.deepEqual(mergeCandidate(options),{head,name:receipt(base,tree)});
  assert.equal(await findGreenProof({...options,api:apiFor([run],jobs)}),1);
});
test('branch movement, direct pushes, forks, stale receipts and failed checks cannot skip the suite',async()=>{
  for(const altered of [{before:other},{parents:[base]},{parents:[base,head,other]},{tree:'untrusted'}])
    assert.equal(await findGreenProof({...options,...altered,api:()=>assert.fail('ineligible push must not query CI')}),null);
  for(const changed of [{conclusion:'cancelled'},{head_sha:other},{head_repository:{id:1}},{event:'push'},{path:'.github/workflows/other.yml'}])
    assert.equal(await findGreenProof({...options,api:apiFor([{...run,...changed}],jobs)}),null);
  for(const list of [jobs.slice(0,2),[...jobs.slice(0,2),ok(receipt(base,other))],[...jobs.slice(0,2),ok(receipt(other,tree))],
    [jobs[0],{...jobs[1],conclusion:'skipped'},jobs[2]]])
    assert.equal(await findGreenProof({...options,api:apiFor([run],list)}),null);
});
