import { createTerrainRouter } from './routing.mjs';

let router;
self.onmessage = ({ data }) => {
  if (data?.type === 'init') {
    router = undefined;
    try {
      router = createTerrainRouter(data.grid, data.buffer, {...data.settings,water:data.water,trails:data.trails,heatmap:data.heatmap});
      self.postMessage({ type: 'ready', assumptions: router.assumptions });
    } catch (error) {
      self.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  } else if (data?.type === 'route') {
    if (!router) {
      self.postMessage({ type: 'result', requestId: data.requestId, status: 'error', message: 'Terrain router has not been initialized.', assumptions: null });
      return;
    }
    const result = router.route(data, progress => self.postMessage({ type: 'progress', requestId: data.requestId, progress }));
    self.postMessage({ type: 'result', requestId: data.requestId, ...result });
  }
};
