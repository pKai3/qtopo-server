import {HEATMAP_ZOOM,heatmapTraceSamplers} from './heatmap.mjs';
import {excludeHeatmapRoads} from './heatmap-roads.mjs';
import {heatmapStrengthCurve} from './heatmap-strength.mjs';

const PALETTES={bluered:['#2145db','#ef3434'],hot:['#6d122c','#ef7d14','#fff0a0'],mobileblue:['#203fb5','#3ecbff'],purple:['#40277c','#d28aff'],orange:['#ba4512','#ffbd59'],gray:['#444444','#dddddd']};
export const PROCESSED_TILE_SIZE=512;
export function heatmapTileWindow(heat,x,y) {
  if(!Number.isInteger(x)||!Number.isInteger(y)||x<heat.minX||y<heat.minY||x>=heat.minX+heat.columns||y>=heat.minY+heat.rows)throw new Error('Processed tile is outside the heatmap');
  // A whole neighbouring tile supplies the bounded width/continuity context.
  // At a study crop edge retain the actual edge, never pad with zero.
  const minX=Math.max(heat.minX,x-1),minY=Math.max(heat.minY,y-1);
  const columns=Math.min(heat.minX+heat.columns,x+2)-minX,rows=Math.min(heat.minY+heat.rows,y+2)-minY;
  const width=columns*512,data=new Uint8Array(width*rows*512),sourceWidth=heat.columns*512;
  for(let row=0;row<rows*512;row++) {
    const offset=((minY-heat.minY)*512+row)*sourceWidth+(minX-heat.minX)*512;
    data.set(heat.data.subarray(offset,offset+width),row*width);
  }
  return {z:HEATMAP_ZOOM,minX,minY,columns,rows,tileSize:512,data,source:heat.source,activity:heat.activity,revision:heat.revision};
}
export function processedHeatmapPixels(heat,x,y,color='orange',{roads,roadBufferMetres,strengthCurve='linear'}={}) {
  if(roads!=null)heat=excludeHeatmapRoads(heat,roads,{bufferMetres:roadBufferMetres??30}).heat;
  const palette=(PALETTES[color]||PALETTES.orange).map(hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)));
  const {travel}=heatmapTraceSamplers(heat),curve=heatmapStrengthCurve(strengthCurve),pixels=new Uint8ClampedArray(512*512*4);
  const world=2*Math.PI*6378137,step=world/(2**HEATMAP_ZOOM*512);
  for(let row=0;row<512;row++)for(let col=0;col<512;col++) {
    const value=curve(travel((x*512+col+.5)*step-world/2,world/2-(y*512+row+.5)*step));
    if(!value)continue;
    const pos=value*(palette.length-1),a=Math.min(palette.length-2,Math.floor(pos)),f=pos-a,index=(row*512+col)*4;
    for(let channel=0;channel<3;channel++)pixels[index+channel]=Math.round(palette[a][channel]*(1-f)+palette[a+1][channel]*f);
    pixels[index+3]=Math.round(value*255);
  }
  return pixels;
}

// The Original display composites this exact exclusion mask over the selected
// source palette. A worker handles one bounded native tile window; no main-
// thread study copy is needed. Max-alpha downsampling conservatively hides a
// whole overview pixel if it mixes excluded and retained native cells, because
// the original tile's combined colour cannot be separated into those sources.
export function roadHeatmapMaskPixels(heat,x,y,{roads,roadBufferMetres=30}={}) {
  if(!heat||!Number.isInteger(x)||!Number.isInteger(y)||x<heat.minX||y<heat.minY||x>=heat.minX+heat.columns||y>=heat.minY+heat.rows)throw new Error('Road mask tile is outside the heatmap');
  const masked=excludeHeatmapRoads(heat,roads,{bufferMetres:roadBufferMetres}).heat;
  const pixels=new Uint8ClampedArray(512*512*4),excluded=masked.excludedPixels;
  if(!excluded)return pixels;
  const width=masked.columns*512,left=(x-masked.minX)*512,top=(y-masked.minY)*512;
  for(let row=0;row<512;row++)for(let col=0;col<512;col++) {
    const index=(top+row)*width+left+col;
    if(excluded[index>>>3]&(1<<(index&7)))pixels[(row*512+col)*4+3]=255;
  }
  return pixels;
}
// At overview zooms show the strongest routing signal in each display pixel.
// Ordinary image averaging erases a narrow faint line when 4×4 native pixels
// collapse into one. This changes the view's resolution, never routing costs.
export function downsampleProcessedHeatmap(pixels,size) {
  if(!(pixels instanceof Uint8ClampedArray)||pixels.length!==512*512*4||!Number.isInteger(size)||size<1||size>512||(size&(size-1)))throw new Error('Invalid processed heatmap output size');
  if(size===512)return pixels;
  const result=new Uint8ClampedArray(size*size*4),scale=512/size;
  for(let y=0;y<512;y++)for(let x=0;x<512;x++) {
    const source=(y*512+x)*4,target=(Math.floor(y/scale)*size+Math.floor(x/scale))*4;
    if(pixels[source+3]>result[target+3])for(let c=0;c<4;c++)result[target+c]=pixels[source+c];
  }
  return result;
}
export function processedTileParts(heat,z,x,y) {
  if(!Number.isInteger(z)||z<0||z>HEATMAP_ZOOM||!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=2**z||y>=2**z)throw new Error('Invalid processed heatmap tile');
  const scale=2**(HEATMAP_ZOOM-z),parts=[];
  for(let ty=Math.max(heat.minY,y*scale);ty<Math.min(heat.minY+heat.rows,(y+1)*scale);ty++)
    for(let tx=Math.max(heat.minX,x*scale);tx<Math.min(heat.minX+heat.columns,(x+1)*scale);tx++)
      parts.push({x:tx,y:ty,left:(tx-x*scale)*512/scale,top:(ty-y*scale)*512/scale,size:512/scale});
  return parts;
}
