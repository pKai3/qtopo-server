'use strict';
const express=require('express');

function createAccountProjectsRouter({projects,studyIdentity,origin,studyViewer=()=>null}){
  const router=express.Router();
  router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    const {username}=studyIdentity(req);
    if(!username)return res.status(401).json({error:'Sign in to see your project folders.'});
    const expected=req.get('X-QTopo-Account');
    if(expected&&expected!==username)return res.status(409).json({error:'The signed-in account changed. Reload to see your projects.'});
    req.projectUsername=username;
    next();
  });
  router.get('/',(req,res)=>res.json(projects.list(req.projectUsername)));
  router.use((req,res,next)=>{
    if(req.method!=='POST')return res.status(405).json({error:'Method not allowed.'});
    if(req.get('Origin')!==origin)return res.status(403).json({error:'Use the QTopo account page.'});
    if(!req.is('application/json'))return res.status(415).json({error:'Expected JSON.'});
    next();
  });
  router.post('/:action',express.json({limit:'2kb',inflate:false}),async(req,res)=>{
    const username=req.projectUsername,body=req.body??{};
    const {action}=req.params;
    let result;
    if(action==='create')result=projects.create(username,body.name,{makeActive:body.makeActive!==false});
    else if(action==='activate')result=projects.activate(username,body.id);
    else if(action==='activate-item'){
      // Unlike a manual project choice this can happen after an asynchronous
      // load. Require the captured account to match the current session.
      if(req.get('X-QTopo-Account')!==username)return res.status(409).json({error:'The signed-in account changed. Reload to see your projects.'});
      result=projects.activateItem(username,body);
    }
    else if(action==='rename')result=projects.rename(username,body.id,body.name);
    else if(action==='remove'){
      if(body.confirm!==true)return res.status(400).json({error:'Confirm which project folder to delete.'});
      const review=projects.reviewRemoval(username,body.id,body.token);
      if(review.error)return res.status(review.status).json({error:review.error});
      const studies=review.items.filter(item=>item.kind==='study');
      const viewer=studies.length?studyViewer():null;
      if(studies.length&&(!viewer?.deleteOwnedStudy||studies.some(item=>viewer.ownerOfStudy(item.caseId)!==username)))
        return res.status(409).json({error:'Could not verify that every study in this folder can be deleted. Nothing was removed.'});
      let timer;
      try{
        // Start all reviewed owned-study deletions synchronously. The study
        // service journals each removal, clears the saved GPX and releases pins
        // before its asynchronous terrain cleanup.
        const operations=studies.map(item=>{
          try{return Promise.resolve(viewer.deleteOwnedStudy(item.caseId,username));}
          catch(error){return Promise.reject(error);}
        });
        const cleanup=operations.length?await Promise.race([
          Promise.allSettled(operations),
          new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1000);}),
        ]):[];
        result=projects.finishRemoval(username,review);
        if(result.error)return res.status(result.status).json({error:studies.length?
          'Some reviewed studies may already be deleted. The folder and other items were not removed. Refresh and review again.':result.error});
        if(!cleanup)return res.status(202).json({...result,cleanup:'pending'});
        if(cleanup.some(operation=>operation.status==='rejected'))
          return res.json({...result,cleanup:'failed'});
      }finally{clearTimeout(timer);}
    }else if(action==='move')result=projects.move(username,body);
    else return res.status(404).json({error:'Unknown project action.'});
    if(result.error)return res.status(result.status).json({error:result.error});
    res.status(action==='create'?201:200).json(result);
  });
  return router;
}

module.exports={createAccountProjectsRouter};
