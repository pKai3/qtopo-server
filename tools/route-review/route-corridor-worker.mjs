import {createCorridorTerrain,corridorTerrain,checkCorridor,refinementWindows,refinementGrid} from './route-corridor.mjs';
import {createTerrainRouter} from './routing.mjs';
let terrain,checked;
self.onmessage=async ({data})=>{
  try {
    if(data.type==='tile'){
      terrain??=createCorridorTerrain();
      await terrain.add(data.tile);
      self.postMessage({type:'tile-ready'});
    }else if(data.type==='validate'){
      if(!data.streamed||!terrain)terrain=await corridorTerrain(data.elevation);
      checked=checkCorridor(data.points,terrain,data.settings,data.overrides);
      self.postMessage({type:'validated',checked});
    }else if(data.type==='refine'&&checked){
      const {points,settings,anchors,preferences,width}=data;
      const windows=refinementWindows(points,checked,anchors);
      const replacements=[];let skipped=0,nodeBudget=2000000;
      for(const {start,end} of windows.slice(0,8)) {
        const line=points.slice(start,end+1);
        try{
          if(nodeBudget<=0)break;
          const {grid,buffer}=refinementGrid(line,terrain,width);
          const router=createTerrainRouter(grid,buffer,{...settings,...preferences,maxExpandedNodes:Math.min(400000,nodeBudget),latticeSpacingMetres:Math.max(...terrain.spacing)});
          const original=router.scorePolyline({points:line});
          const candidate=router.route({start:line[0],end:line.at(-1),waypoints:[]});
          nodeBudget-=candidate.expandedNodes||0;
          if(candidate.status!=='ok'||candidate.anchorEscapes?.length){skipped++;continue;}
          const proposed=router.scorePolyline({points:candidate.points});
          if(proposed.status!=='ok'||!proposed.feasible||original.status!=='ok'||
            original.feasible&&proposed.metrics.cost>=original.metrics.cost-1e-6){skipped++;continue;}
          replacements.push({start,end,points:candidate.points});
        }catch{skipped++;}
      }
      const refined=points.slice();
      for(const part of replacements.toReversed())refined.splice(part.start,part.end-part.start+1,...part.points);
      self.postMessage({type:'refined',points:replacements.length?refined:null,count:replacements.length,
        skipped:Math.max(skipped,windows.length-replacements.length)});
    }
  }catch(error){self.postMessage({type:'error',message:error.message});}
};
