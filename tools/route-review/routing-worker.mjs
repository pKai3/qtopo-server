import { createTerrainRouter } from './routing.mjs';

let router;
self.onmessage = ({ data }) => {
  if (data?.type === 'init') {
    router = undefined;
    try {
      router = createTerrainRouter(data.grid, data.buffer, {...data.settings,maxHeatStates:data.maxHeatStates??data.settings?.maxHeatStates,water:data.water,trails:data.trails,intermittentWater:data.intermittentWater,streams:data.streams,heatmap:data.heatmap,glaciers:data.glaciers,vegetation:data.vegetation,copernicus:data.copernicus,slopeCellsBuffer:data.slopeCellsBuffer});
      self.postMessage({ type: 'ready', assumptions: router.assumptions });
    } catch (error) {
      self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  } else if (data?.type === 'route') {
    if (!router) {
      self.postMessage({ type: 'result', requestId: data.requestId, status: 'error', message: 'Terrain router has not been initialized.', assumptions: null });
      return;
    }
    const result = router.route(data, progress => self.postMessage({ type: 'progress', requestId: data.requestId, progress }),
      data.streamLegs ? (legIndex,result) => self.postMessage({type:'leg',requestId:data.requestId,legIndex,result}) : undefined,
      data.streamSearch ? (legIndex,preview) => self.postMessage({type:'preview',requestId:data.requestId,legIndex,preview}) : undefined);
    if(data.streamLegs&&result.status==='ok') {
      // Every native point already crossed the worker boundary exactly once.
      const {points,...summary}=result;
      self.postMessage({type:'result',requestId:data.requestId,...summary,streamedLegs:true});
    } else self.postMessage({ type: 'result', requestId: data.requestId, ...result });
  }
};
