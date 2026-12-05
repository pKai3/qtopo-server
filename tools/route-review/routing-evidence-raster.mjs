import {createWaterBarrier} from './water.mjs';
import {createCopernicusSampler} from './environmental-costs.mjs';

const R=6378137,WORLD=2*Math.PI*R;
const project=([lon,lat])=>[R*lon*Math.PI/180,R*Math.asinh(Math.tan(lat*Math.PI/180))];
const unproject=([x,y])=>[x/R*180/Math.PI,Math.atan(Math.sinh(y/R))*180/Math.PI];
export const EVIDENCE_COLORS=Object.freeze({trails:'#8b4c24',roads:'#e4b500',streams:'#487f9c',water:'#1679bd',waterMargin:'#58b5e6',intermittentWater:'#398f9f',intermittentWaterMargin:'#84c5cb',satelliteWater:'#3458e5',satelliteVegetation:'#209545',satelliteVegetationEstimated:'#527634',glaciers:'#64c8df',vegetation:'#647c24',satelliteSnow:'#d271e5'});

// Run in a worker. Use the router's numeric samplers, including ice masks and
// margins. Display resolution is bounded; it never changes routing resolution.
export function routingEvidenceRaster({bounds,water,intermittentWater,copernicus,settings,maxDimension=2048}) {
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||bounds[0]>=bounds[2]||bounds[1]>=bounds[3]||Math.abs(bounds[0])>180||Math.abs(bounds[2])>180||Math.max(Math.abs(bounds[1]),Math.abs(bounds[3]))>=85.051129)throw new Error('Invalid routing evidence bounds');
  if(!Number.isInteger(maxDimension)||maxDimension<1||maxDimension>2048)throw new Error('Invalid evidence display size');
  const mapped=settings.useWater&&settings.waterBufferMeters>0&&water?createWaterBarrier(water,{bufferMeters:settings.waterBufferMeters}):null;
  const intermittent=settings.useIntermittentWater&&settings.intermittentWaterBufferMeters>0&&intermittentWater?createWaterBarrier(intermittentWater,{bufferMeters:settings.intermittentWaterBufferMeters}):null;
  const satellite=copernicus&&(settings.useCopernicusWater||settings.useCopernicusVegetation||settings.useCopernicusSnow)?createCopernicusSampler(copernicus,{estimateVegetation:!!settings.useCopernicusVegetation,waterBufferMeters:settings.useCopernicusWater?settings.satelliteWaterBufferMeters||0:0}):null;
  const west=project([bounds[0],bounds[1]])[0],south=project([bounds[0],bounds[1]])[1],east=project([bounds[2],bounds[3]])[0],north=project([bounds[2],bounds[3]])[1];
  const base=satellite?.pixelSize||WORLD/(2**15*256);
  // Snap to the imagery grid so undownsampled pixels match the router exactly.
  let step=base*Math.max(1,Math.ceil(Math.max(east-west,north-south)/(base*Math.max(1,maxDimension-2))));
  let left=Math.floor((west+WORLD/2)/step)*step-WORLD/2,top=WORLD/2-Math.floor((WORLD/2-north)/step)*step;
  let width=Math.ceil((east-left)/step),height=Math.ceil((top-south)/step);
  if(width>maxDimension||height>maxDimension){step*=2;left=Math.floor((west+WORLD/2)/step)*step-WORLD/2;top=WORLD/2-Math.floor((WORLD/2-north)/step)*step;width=Math.ceil((east-left)/step);height=Math.ceil((top-south)/step);}
  const pixels={};
  // The cursor reads the same sampled evidence that the worker paints. Values
  // 0–100 are measured, 101–201 estimated, and 255 is not observed.
  const probe={};
  if(satellite)for(const [key,flag] of [['vegetation','useCopernicusVegetation'],['water','useCopernicusWater'],['snow','useCopernicusSnow']]){
    if(settings[flag]){probe[key]=new Uint8Array(width*height);probe[key].fill(255);}
  }
  const percent=value=>Math.round(Math.min(1,Math.max(0,value))*100);
  if(mapped)pixels.waterMargin=new Uint8ClampedArray(width*height*4);
  if(intermittent)pixels.intermittentWaterMargin=new Uint8ClampedArray(width*height*4);
  if(satellite&&settings.useCopernicusWater)pixels.satelliteWater=new Uint8ClampedArray(width*height*4);
  if(satellite&&settings.useCopernicusVegetation)pixels.satelliteVegetation=new Uint8ClampedArray(width*height*4);
  if(satellite&&settings.useCopernicusSnow)pixels.satelliteSnow=new Uint8ClampedArray(width*height*4);
  const nonempty=Object.fromEntries(Object.keys(pixels).map(key=>[key,false]));
  const paint=(name,offset,strength,color)=>{const output=pixels[name];if(!output||!strength)return;nonempty[name]=true;output.set([...color,Math.round(175*Math.min(1,strength))],offset);};
  for(let row=0;row<height;row++)for(let col=0;col<width;col++) {
    const p=[left+(col+.5)*step,top-(row+.5)*step],offset=(row*width+col)*4;
    if(p[0]<west||p[0]>east||p[1]<south||p[1]>north)continue;
    if(mapped?.sampleProjected(p).margin)paint('waterMargin',offset,1,[88,181,230]);
    if(intermittent?.sampleProjected(p).margin)paint('intermittentWaterMargin',offset,1,[132,197,203]);
    if(satellite){const value=satellite.sampleProjected(p),sample=row*width+col;
      if(probe.vegetation&&!value.snow&&(value.known||value.vegetationEstimated))probe.vegetation[sample]=percent(value.vegetation)+(value.vegetationEstimated?101:0);
      if(probe.water&&!value.snow&&(value.known||value.waterMargin>0))probe.water[sample]=percent(value.water);
      if(probe.snow&&value.known)probe.snow[sample]=value.snow?100:0;
      paint('satelliteWater',offset,value.water,value.waterMargin>0?[112,146,240]:[52,88,229]);
      if(pixels.satelliteVegetation&&value.vegetationEstimated) {
        // Separate the provenance from measured NDVI. Allocate only if visible
        // positive estimates actually exist; stronger estimates tint more green.
        pixels.satelliteVegetationEstimated??=new Uint8ClampedArray(width*height*4);
        const stripe=(row+col)%6<2;
        const strength=Math.min(1,Math.max(0,value.vegetation||0));
        paint('satelliteVegetationEstimated',offset,(stripe ? .18 : .12)+(stripe ? .82 : .58)*strength,stripe?[48,101,48]:[126,175,93]);
      } else {
        paint('satelliteVegetation',offset,value.vegetation,[32,149,69]);
      }
      paint('satelliteSnow',offset,Number(value.snow),[210,113,229]);
    }
  }
  return {width,height,pixels,nonempty,probe,grid:{left,top,step},coordinates:[unproject([left,top]),unproject([left+width*step,top]),unproject([left+width*step,top-height*step]),unproject([left,top-height*step])],sampleSpacingMeters:step/Math.cosh((north+south)/(2*R)),downsampled:!!satellite&&step>base};
}
