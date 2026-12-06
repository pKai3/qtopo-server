'use strict';
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const sha=/^[a-f0-9]{40}$/;

function receipt(base,tree) {
  return sha.test(base)&&sha.test(tree)?`QTopo verified ${base} ${tree}`:'';
}
function mergeCandidate({parents,before,tree}) {
  if(!Array.isArray(parents)||parents.length!==2||parents[0]!==before||
    !sha.test(parents[0])||!sha.test(parents[1])||!sha.test(tree))return null;
  return {head:parents[1],name:receipt(parents[0],tree)};
}
async function findGreenProof({parents,before,tree,repo,repoId,api}) {
  const candidate=mergeCandidate({parents,before,tree});
  if(!candidate||!repoId)return null;
  const endpoint=`repos/${repo}/actions`;
  const runs=await api(`${endpoint}/workflows/docker.yml/runs?event=pull_request&status=success&head_sha=${candidate.head}&per_page=30`);
  for(const run of runs.workflow_runs||[]) {
    if(run.event!=='pull_request'||run.status!=='completed'||run.conclusion!=='success'||
      run.path!=='.github/workflows/docker.yml'||run.head_sha!==candidate.head||
      String(run.head_repository?.id)!==String(repoId)||!Number.isSafeInteger(run.id))continue;
    const {jobs}=await api(`${endpoint}/runs/${run.id}/jobs?filter=latest&per_page=100`);
    const required=['test','container',candidate.name];
    if(required.every(name=>jobs?.some(job=>job.name===name&&job.status==='completed'&&job.conclusion==='success')))return run.id;
  }
  return null;
}

async function main(env=process.env) {
  const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
  const [head,...parents]=git('rev-list','--parents','-n','1','HEAD').split(' ');
  const tree=git('rev-parse','HEAD^{tree}');
  let verified='',reused=null;
  if(head===env.GITHUB_SHA&&env.GITHUB_EVENT_NAME==='pull_request'&&parents.length===2&&
    parents[0]===env.PR_BASE&&parents[1]===env.PR_HEAD)verified=receipt(parents[0],tree);
  if(head===env.GITHUB_SHA&&env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_REF==='refs/heads/master') {
    try{
      reused=await findGreenProof({parents,before:env.PUSH_BEFORE,tree,repo:env.GITHUB_REPOSITORY,repoId:env.GITHUB_REPOSITORY_ID,
        api:route=>JSON.parse(execFileSync('gh',['api','--method','GET',route],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:15000}))});
    }catch{console.log('PR verification was unavailable; running the complete suite.');}
  }
  fs.appendFileSync(env.GITHUB_OUTPUT,`reuse=${!!reused}
receipt=${verified}
`);
  if(reused)console.log(`Reusing full PR checks from workflow run ${reused}; exact merge tree ${tree}.`);
  else console.log('No reusable proof for this run; running the complete suite.');
}

module.exports={receipt,mergeCandidate,findGreenProof};
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
