#!/usr/bin/env node
'use strict';
const {loadConfig}=require('../lib/config');
const {createAccounts}=require('../lib/accounts');
const [command,arg]=process.argv.slice(2);
const usage="Usage: node scripts/accounts.js requests | invite <username> | owner-invite <username> | revoke <username> | dismiss <request-id>";
if(!['requests','invite','owner-invite','revoke','dismiss'].includes(command)||((command!=='requests')&&!arg)){
  console.error(usage);process.exit(1);
}
const config=loadConfig();
const store=createAccounts(config.dataDir);
try{
  if(command==='requests'){
    for(const r of store.requests())console.log([r.id,r.username,r.email,new Date(r.created).toISOString(),r.notified?'notified':'not yet emailed'].join('\t'));
  }else if(command==='invite'||command==='owner-invite'){
    const code=command==='owner-invite'?store.ownerInvite(arg):store.invite(arg);
    console.log(config.publicUrl?config.publicUrl+'/account/#invite='+code:code);
  }else if(command==='revoke'){
    store.revoke(arg);console.log('Account disabled and sessions revoked.');
  }else{
    store.dismiss(Number(arg));console.log('Request removed.');
  }
} catch(error){console.error(error.message);process.exitCode=1;}
finally{store.close();}
