import {routingEvidenceRaster} from './routing-evidence-raster.mjs';
self.onmessage=async({data})=>{
  try {
    const result=routingEvidenceRaster(data),images={};
    for(const [key,pixels] of Object.entries(result.pixels)) {
      const canvas=new OffscreenCanvas(result.width,result.height);
      canvas.getContext('2d').putImageData(new ImageData(pixels,result.width,result.height),0,0);
      images[key]=await canvas.convertToBlob({type:'image/png'});
    }
    const {pixels,...metadata}=result;self.postMessage({...metadata,images},Object.values(metadata.probe).map(grid=>grid.buffer));
  }catch(error){self.postMessage({error:error.message});}
};
