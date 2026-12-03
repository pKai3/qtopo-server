import {EVIDENCE_COLORS} from './routing-evidence-raster.mjs';
export const evidenceDisplaySettings=(value={})=>Object.fromEntries(['water','glaciers','vegetation','trails','satelliteWater','satelliteVegetation','satelliteSnow'].map(key=>[key,value?.[key]!==false]));
const empty={type:'FeatureCollection',features:[]},prefix='routing-evidence-';
const flag={waterMargin:'useWater',satelliteWater:'useCopernicusWater',satelliteVegetation:'useCopernicusVegetation',satelliteSnow:'useCopernicusSnow'};
const displayKey={waterMargin:'water',satelliteWater:'satelliteWater',satelliteVegetation:'satelliteVegetation',satelliteSnow:'satelliteSnow'};

export function createRoutingEvidenceDisplay(map,{makeWorker=()=>new Worker(new URL('./routing-evidence-worker.mjs',import.meta.url),{type:'module'}),urls=URL,onStatus=()=>{}}={}) {
  let context=null,worker=null,result=null,disposed=false,generation=0,buildKey='',input=null,waiting=false,error='';
  const images=new Map();
  function removeRaster() {
    for(const key of Object.keys(flag)){const id=prefix+key;if(map.getLayer(id))map.removeLayer(id);if(map.getSource(id))map.removeSource(id);}
    for(const url of images.values())urls.revokeObjectURL(url);images.clear();result=null;
  }
  function cancel(){generation++;worker?.terminate();worker=null;waiting=false;}
  function visible(key){return !!context?.settings[flag[key]]&&context.display[displayKey[key]]!==false;}
  function status() {
    const entries=[],s=context?.settings,d=context?.display;
    if(!s){onStatus({entries});return;}
    if(s.useWater&&d.water&&context.water?.features.length)entries.push({label:`Mapped water · ${(s.weights?.water??100)===100?'excluded':'avoidance'}${s.waterBufferMeters?` + ${s.waterBufferMeters} m`:''}`,color:EVIDENCE_COLORS.water});
    if(s.useCopernicusWater&&d.satelliteWater&&images.has('satelliteWater')&&result?.nonempty?.satelliteWater!==false)entries.push({label:`Satellite water · ${(s.weights?.copernicusWater??100)===100?'excluded':'avoidance'}${s.satelliteWaterBufferMeters?` + ${s.satelliteWaterBufferMeters} m`:''}`,color:EVIDENCE_COLORS.satelliteWater});
    if(s.useGlaciers&&d.glaciers&&context.glaciers?.features.length)entries.push({label:'Mapped glaciers · penalty',color:EVIDENCE_COLORS.glaciers});
    if(s.useCopernicusSnow&&d.satelliteSnow&&images.has('satelliteSnow')&&result?.nonempty?.satelliteSnow!==false)entries.push({label:'Satellite snow / ice · penalty',color:EVIDENCE_COLORS.satelliteSnow});
    if(s.useVegetation&&d.vegetation&&context.vegetation?.features.length)entries.push({label:'Mapped vegetation · penalty',color:EVIDENCE_COLORS.vegetation});
    if(s.useCopernicusVegetation&&d.satelliteVegetation&&images.has('satelliteVegetation')&&result?.nonempty?.satelliteVegetation!==false)entries.push({label:'Satellite vegetation · penalty',color:EVIDENCE_COLORS.satelliteVegetation,detail:'Green strength: NDVI 0.2 → 0.8. Vegetation signal, not percentage cover.'});
    if(s.useTrails&&d.trails&&context.trails?.features.length)entries.push({label:'Mapped trails · routing input',color:'#1166c2'});
    const needsSatellite=(s.useCopernicusWater&&d.satelliteWater)||(s.useCopernicusVegetation&&d.satelliteVegetation)||(s.useCopernicusSnow&&d.satelliteSnow);
    const hasRaster=Object.keys(flag).some(key=>visible(key)&&(key!=='waterMargin'||s.waterBufferMeters>0));
    const margins=(s.useWater&&d.water&&s.waterBufferMeters>0)||(s.useCopernicusWater&&d.satelliteWater&&s.satelliteWaterBufferMeters>0);
    const message=error&&hasRaster?`Evidence overlay unavailable: ${error}`:needsSatellite&&!context.copernicus?'Satellite routing inputs are loading or unavailable.':waiting&&hasRaster?'Routing inputs ready · drawing overlays…':hasRaster&&result?`Routing evidence${margins?' · lighter blue shows margins':''}${result.downsampled?` · display sampled at ${Math.round(result.sampleSpacingMeters)} m`:''}. Uncoloured: low signal, cloud/shadow, missing data or masked snow/ice.`:'';
    onStatus({entries,message});
  }
  function sync() {
    if(disposed)return;
    const before=map.getLayer('boundary')?'boundary':undefined,s=context?.settings,d=context?.display;
    for(const id of ['water-fill','water-shore'])if(map.getLayer(id)) {
      map.setLayoutProperty(id,'visibility',s?.useWater&&d.water?'visible':'none');
    }
    const vegetationId=prefix+'vegetation';
    if(context?.vegetation&&!map.getSource(vegetationId)){map.addSource(vegetationId,{type:'geojson',data:context.vegetation});map.addLayer({id:vegetationId,type:'fill',source:vegetationId,paint:{'fill-color':EVIDENCE_COLORS.vegetation,'fill-opacity':.32,'fill-outline-color':'#52621b'}},before);}
    if(map.getLayer(vegetationId))map.setLayoutProperty(vegetationId,'visibility',s?.useVegetation&&d.vegetation?'visible':'none');
    const iceId=prefix+'glaciers';
    if(context?.glaciers&&!map.getSource(iceId)){map.addSource(iceId,{type:'geojson',data:context.glaciers});map.addLayer({id:iceId,type:'fill',source:iceId,paint:{'fill-color':EVIDENCE_COLORS.glaciers,'fill-opacity':.35,'fill-outline-color':'#2894b6'}},before);}
    if(map.getLayer(iceId))map.setLayoutProperty(iceId,'visibility',s?.useGlaciers&&d.glaciers?'visible':'none');
    // Vegetation below water, and all evidence below route geometry.
    for(const key of ['satelliteVegetation','satelliteSnow','waterMargin','satelliteWater']) {
      const id=prefix+key,url=images.get(key);
      if(url&&result&&!map.getSource(id)){map.addSource(id,{type:'image',url,coordinates:result.coordinates});map.addLayer({id,type:'raster',source:id,paint:{'raster-opacity':1,'raster-fade-duration':0,'raster-resampling':'nearest'}},before);}
      if(map.getLayer(id))map.setLayoutProperty(id,'visibility',visible(key)?'visible':'none');
    }
    const trailId=prefix+'trails';
    if(context?.trails&&!map.getSource(trailId)){map.addSource(trailId,{type:'geojson',data:context.trails});map.addLayer({id:trailId,type:'line',source:trailId,paint:{'line-color':'#1166c2','line-width':2,'line-opacity':.8}},before);}
    if(map.getLayer(trailId))map.setLayoutProperty(trailId,'visibility',s?.useTrails&&d.trails?'visible':'none');
    // Repeated pan/status updates must leave the existing image layers in place.
    // Walk backwards so an already ordered group causes no style mutations.
    const order=map.getStyle?.()?.layers.map(layer=>layer.id);
    let anchor=before;
    for(const id of ['water-fill','water-shore',vegetationId,iceId,...['satelliteVegetation','satelliteSnow','waterMargin','satelliteWater'].map(key=>prefix+key),trailId].reverse()) {
      if(!map.getLayer(id))continue;
      const index=order?.indexOf(id);
      if(!order||order[index+1]!==anchor){map.moveLayer?.(id,anchor);if(order){order.splice(index,1);order.splice(anchor?order.indexOf(anchor):order.length,0,id);}}
      anchor=id;
    }
    status();
  }
  return {
    update(value) {
      if(disposed)return;
      if(context?.vegetation!==value?.vegetation)map.getSource(prefix+'vegetation')?.setData(value?.vegetation||empty);
      if(context?.trails!==value?.trails)map.getSource(prefix+'trails')?.setData(value?.trails||empty);
      context=value?{...value,display:evidenceDisplaySettings(value.display)}:null;
      const s=value?.settings||{},key=value?JSON.stringify([value.key,value.bounds,s.useWater,s.useCopernicusWater,s.useCopernicusVegetation,s.useCopernicusSnow,s.waterBufferMeters,s.satelliteWaterBufferMeters]):'';
      const changed=key!==buildKey||input!==value?.copernicus;
      if(changed){cancel();removeRaster();error='';buildKey=key;input=value?.copernicus;
        const ice=map.getSource(prefix+'glaciers');ice?.setData(value?.glaciers||empty);
        if(value&&((s.useWater&&s.waterBufferMeters>0&&value.water)||(value.copernicus&&(s.useCopernicusWater||s.useCopernicusVegetation||s.useCopernicusSnow)))) {
          waiting=true;const current=generation;
          try{worker=makeWorker();worker.onmessage=({data})=>{if(disposed||current!==generation)return;worker?.terminate();worker=null;waiting=false;
            if(data.error)error=data.error;else{result=data;for(const [name,blob]of Object.entries(data.images))images.set(name,urls.createObjectURL(blob));}sync();};
            worker.onerror=()=>{if(current!==generation)return;cancel();error='Could not draw the routing data';sync();};
            worker.postMessage({bounds:value.bounds,water:value.water,glaciers:value.glaciers,copernicus:value.copernicus,settings:s});
          }catch(cause){cancel();error=cause.message;}
        }
      }
      sync();
    },
    sync,
    dispose(){disposed=true;cancel();removeRaster();for(const name of ['glaciers','vegetation','trails']){const id=prefix+name;if(map.getLayer(id))map.removeLayer(id);if(map.getSource(id))map.removeSource(id);}},
  };
}
