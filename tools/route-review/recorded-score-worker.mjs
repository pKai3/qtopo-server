import {createTerrainRouter} from './routing.mjs';
import {recordedScoreRequest} from './recorded-score.mjs';

let scorer,recording;
self.onmessage=({data})=>{
  if(data?.type==='init') {
    scorer=null;recording=null;
    try {
      scorer=createTerrainRouter(data.grid,data.buffer,{...data.settings,water:data.water??undefined,trails:data.trails,intermittentWater:data.intermittentWater,streams:data.streams,heatmap:data.heatmap,glaciers:data.glaciers,vegetation:data.vegetation,copernicus:data.copernicus,scoringOnly:true});
      recording=data.recording;self.postMessage({type:'ready'});
    }catch(error){self.postMessage({type:'error',message:error instanceof Error?error.message:String(error)});}
  }else if(data?.type==='score') {
    try {
      if(!scorer||!recording)throw new Error('Recorded cost scorer has not been initialized.');
      const request=recordedScoreRequest(recording,data.section);
      const result=scorer.scorePolyline(request,progress=>self.postMessage({type:'progress',requestId:data.requestId,progress}));
      self.postMessage({type:'result',requestId:data.requestId,...result,sharedWaypointNumbers:request.sharedWaypointNumbers,unmatchedWaypointNumbers:request.unmatchedWaypointNumbers});
    }catch(error){self.postMessage({type:'result',requestId:data.requestId,status:'error',metrics:null,feasible:null,message:error instanceof Error?error.message:String(error)});}
  }
};
