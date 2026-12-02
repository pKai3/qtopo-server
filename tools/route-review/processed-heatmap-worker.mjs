import {processedHeatmapPixels,downsampleProcessedHeatmap} from './processed-heatmap.mjs';
self.onmessage=async({data:{id,heat,x,y,color,size=512}})=>{
  try {
    const pixels=downsampleProcessedHeatmap(processedHeatmapPixels(heat,x,y,color),size);
    const canvas=new OffscreenCanvas(size,size),context=canvas.getContext('2d');
    context.putImageData(new ImageData(pixels,size,size),0,0);
    const bytes=await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer();
    self.postMessage({id,bytes},[bytes]);
  }catch(error){self.postMessage({id,error:error.message});}
};
