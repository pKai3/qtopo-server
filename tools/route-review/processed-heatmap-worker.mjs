import {processedHeatmapPixels,roadHeatmapMaskPixels,downsampleProcessedHeatmap} from './processed-heatmap.mjs';
self.onmessage=async({data:{id,heat,x,y,color,size=512,roads,roadBufferMetres,strengthCurve='linear',mode='processed'}})=>{
  try {
    if(!['processed','road-mask'].includes(mode))throw new Error('Unknown heatmap display worker mode');
    const options={roads,roadBufferMetres,strengthCurve};
    const nativePixels=mode==='road-mask'?roadHeatmapMaskPixels(heat,x,y,options):processedHeatmapPixels(heat,x,y,color,options);
    const pixels=downsampleProcessedHeatmap(nativePixels,size);
    const canvas=new OffscreenCanvas(size,size),context=canvas.getContext('2d');
    context.putImageData(new ImageData(pixels,size,size),0,0);
    const bytes=await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer();
    self.postMessage({id,bytes},[bytes]);
  }catch(error){self.postMessage({id,error:error.message});}
};
