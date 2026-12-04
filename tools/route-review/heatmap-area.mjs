import {heatmapSampler} from './heatmap.mjs';

// Integrate the selected heat field across a perpendicular, ground-metre band. A
// triangular kernel peaks on the candidate path and reaches zero at its edges.
// Traverse native pixel boundaries exactly; a thin bright pixel cannot be
// overrepresented by the phase of a handful of transverse point samples.
export function createHeatmapBandSampler(heat,{widthMetres=10,strengthAt}={}) {
  if(!Number.isFinite(widthMetres)||widthMetres<1||widthMetres>30)throw new Error('Heatmap integration width must be between 1 and 30 metres');
  heatmapSampler(heat); // Validate the same raw-input contract as line sampling.
  if(!heat)return ()=>0;
  const {z,minX,minY,columns,rows,tileSize,data}=heat;
  const excluded=heat.excludedPixels;
  const width=columns*tileSize,height=rows*tileSize,world=2*Math.PI*6378137;
  const pixelsPerMetre=2**z*tileSize/world;
  const originX=minX*tileSize/pixelsPerMetre-world/2,originY=world/2-minY*tileSize/pixelsPerMetre;
  // Integral of 1 - |u| over [-1, 1] is exactly one.
  const primitive=u=>u-.5*u*Math.abs(u);
  return (x,y,east,north,groundScale)=>{
    if(!(groundScale>0)||!Number.isFinite(groundScale))throw new Error('Heatmap band requires a positive ground scale');
    const halfPixels=widthMetres*.5/groundScale*pixelsPerMetre;
    const cx=(x+world/2)*pixelsPerMetre-minX*tileSize;
    const cy=(world/2-y)*pixelsPerMetre-minY*tileSize;
    const centreX=Math.floor(cx),centreY=Math.floor(cy),centreIndex=centreY*width+centreX;
    if(excluded&&centreX>=0&&centreY>=0&&centreX<width&&centreY<height&&(excluded[centreIndex>>>3]&(1<<(centreIndex&7))))return 0;
    const vx=-north*halfPixels,vy=-east*halfPixels;
    const sx=cx-vx,sy=cy-vy;
    const stepX=Math.sign(vx),stepY=Math.sign(vy);
    let ix=Math.floor(sx),iy=Math.floor(sy);
    // A negative-going ray starting on a boundary occupies the preceding cell.
    if(vx<0&&sx===ix)ix--;
    if(vy<0&&sy===iy)iy--;
    const deltaX=vx?1/Math.abs(vx):Infinity,deltaY=vy?1/Math.abs(vy):Infinity;
    let nextX=vx?((vx>0?ix+1:ix)-cx)/vx:Infinity;
    let nextY=vy?((vy>0?iy+1:iy)-cy)/vy:Infinity;
    let u=-1,total=0;
    while(u<1) {
      const end=Math.max(u,Math.min(1,nextX,nextY));
      if(ix>=0&&iy>=0&&ix<width&&iy<height) {
        const index=iy*width+ix;
        const value=excluded&&(excluded[index>>>3]&(1<<(index&7)))?0:strengthAt?strengthAt(originX+(ix+.5)/pixelsPerMetre,originY-(iy+.5)/pixelsPerMetre):data[index]/255;
        total+=value*(primitive(end)-primitive(u));
      }
      u=end;
      if(u===1)break;
      if(nextX<=end+1e-12){ix+=stepX;nextX+=deltaX;}
      if(nextY<=end+1e-12){iy+=stepY;nextY+=deltaY;}
    }
    // Missing footprint remains zero; never renormalise the
    // surviving heat at a tile-window edge into stronger evidence.
    return Math.max(0,Math.min(1,total));
  };
}
