'use strict';
const express=require('express');

function createAccountProjectsRouter({projects,studyIdentity,origin}){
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
  router.post('/:action',express.json({limit:'2kb',inflate:false}),(req,res)=>{
    const username=req.projectUsername,body=req.body??{};
    const {action}=req.params;
    let result;
    if(action==='create')result=projects.create(username,body.name);
    else if(action==='rename')result=projects.rename(username,body.id,body.name);
    else if(action==='remove'){
      if(body.confirm!==true)return res.status(400).json({error:'Confirm which project folder to delete.'});
      result=projects.remove(username,body.id);
    }else if(action==='move')result=projects.move(username,body);
    else return res.status(404).json({error:'Unknown project action.'});
    if(result.error)return res.status(result.status).json({error:result.error});
    res.status(action==='create'?201:200).json(result);
  });
  return router;
}

module.exports={createAccountProjectsRouter};
