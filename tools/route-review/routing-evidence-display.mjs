import {EVIDENCE_COLORS} from './routing-evidence-raster.mjs';
export const evidenceDisplaySettings=(value={})=>Object.fromEntries(['all','water','intermittentWater','glaciers','vegetation','trails','streams','satelliteWater','satelliteVegetation','satelliteSnow'].map(key=>[key,value?.[key]!==false]));
const empty={type:'FeatureCollection',features:[]},prefix='routing-evidence-';
const flag={waterMargin:'useWater',intermittentWaterMargin:'useIntermittentWater',satelliteWater:'useCopernicusWater',satelliteVegetation:'useCopernicusVegetation',satelliteSnow:'useCopernicusSnow'};
const displayKey={waterMargin:'water',intermittentWaterMargin:'intermittentWater',satelliteWater:'satelliteWater',satelliteVegetation:'satelliteVegetation',satelliteSnow:'satelliteSnow'};
const marginKey={waterMargin:'waterBufferMeters',intermittentWaterMargin:'intermittentWaterBufferMeters'};
const rasterOrder=['satelliteVegetation','satelliteSnow','waterMargin','intermittentWaterMargin','satelliteWater'];

export function createRoutingEvidenceDisplay(map,{makeWorker=()=>new Worker(new URL('./routing-evidence-worker.mjs',import.meta.url),{type:'module'}),urls=URL,onStatus=()=>{}}={}) {
  let context=null,worker=null,result=null,disposed=false,generation=0,buildKey='',input=null,intermittentInput=null,waiting=false,error='';
  const images=new Map();
  function removeRaster() {
    for(const key of Object.keys(flag)){const id=prefix+key;if(map.getLayer(id))map.removeLayer(id);if(map.getSource(id))map.removeSource(id);}
    for(const url of images.values())urls.revokeObjectURL(url);images.clear();result=null;
  }
  function cancel(){generation++;worker?.terminate();worker=null;waiting=false;}
  function setVisibility(id,visibility){
    const layer=map.getLayer(id);if(!layer)return;
    const current=map.getLayoutProperty?.(id,'visibility')??layer.layout?.visibility??layer.visibility??'visible';
    if(current!==visibility)map.setLayoutProperty(id,'visibility',visibility);
  }
  function visible(key){return context?.display.all!==false&&!!context?.settings[flag[key]]&&context.display[displayKey[key]]!==false;}
  function status() {
    const entries=[],s=context?.settings,d=context?.display;
    if(!s||d.all===false){onStatus({entries});return;}
    if(s.useWater&&d.water&&context.water?.features.length)entries.push({label:`Mapped water · ${(s.weights?.water??100)===100?'excluded':'avoidance'}${s.waterBufferMeters?` + ${s.waterBufferMeters} m`:''}`,color:EVIDENCE_COLORS.water});
    if(s.useIntermittentWater&&d.intermittentWater&&context.intermittentWater?.features.length)entries.push({label:`Intermittent water · ${(s.weights?.intermittentWater??100)===100?'excluded':'avoidance'}${s.intermittentWaterBufferMeters?` + ${s.intermittentWaterBufferMeters} m`:''}`,color:EVIDENCE_COLORS.intermittentWater});
    if(s.useCopernicusWater&&d.satelliteWater&&images.has('satelliteWater')&&result?.nonempty?.satelliteWater!==false)entries.push({label:`Satellite water · ${(s.weights?.copernicusWater??100)===100?'excluded':'avoidance'}${s.satelliteWaterBufferMeters?` + ${s.satelliteWaterBufferMeters} m`:''}`,color:EVIDENCE_COLORS.satelliteWater});
    if(s.useStreamCrossings&&d.streams&&context.streams?.features.length)entries.push({label:'Stream crossings · penalty',color:EVIDENCE_COLORS.streams});
    if(s.useGlaciers&&d.glaciers&&context.glaciers?.features.length)entries.push({label:'Mapped glaciers · penalty',color:EVIDENCE_COLORS.glaciers});
    if(s.useCopernicusSnow&&d.satelliteSnow&&images.has('satelliteSnow')&&result?.nonempty?.satelliteSnow!==false)entries.push({label:'Satellite snow / ice · penalty',color:EVIDENCE_COLORS.satelliteSnow});
    if(s.useVegetation&&d.vegetation&&context.vegetation?.features.length)entries.push({label:'Mapped vegetation · penalty',color:EVIDENCE_COLORS.vegetation});
    if(s.useCopernicusVegetation&&d.satelliteVegetation&&images.has('satelliteVegetation')&&result?.nonempty?.satelliteVegetation!==false)entries.push({label:'Satellite vegetation · penalty',color:EVIDENCE_COLORS.satelliteVegetation,detail:'Green strength: NDVI 0.2 → 0.8. Vegetation signal, not percentage cover.'});
    if(s.useTrails&&d.trails&&context.trails?.features.some(f=>f.properties?.kind!=='road'))entries.push({label:'Mapped trails · routing input',color:EVIDENCE_COLORS.trails});
    if(s.useTrails&&s.includeRoads&&d.trails&&context.trails?.features.some(f=>f.properties?.kind==='road'))entries.push({label:'Mapped roads · routing input',color:EVIDENCE_COLORS.roads});
    const needsSatellite=(s.useCopernicusWater&&d.satelliteWater)||(s.useCopernicusVegetation&&d.satelliteVegetation)||(s.useCopernicusSnow&&d.satelliteSnow);
    const hasRaster=Object.keys(flag).some(key=>visible(key)&&(!marginKey[key]||s[marginKey[key]]>0));
    const margins=(s.useWater&&d.water&&s.waterBufferMeters>0)||(s.useIntermittentWater&&d.intermittentWater&&s.intermittentWaterBufferMeters>0)||(s.useCopernicusWater&&d.satelliteWater&&s.satelliteWaterBufferMeters>0);
    const message=error&&hasRaster?`Evidence overlay unavailable: ${error}`:needsSatellite&&!context.copernicus?'Satellite routing inputs are loading or unavailable.':waiting&&hasRaster?'Routing inputs ready · drawing overlays…':hasRaster&&result?`Routing evidence${margins?' · lighter blue shows margins':''}${result.downsampled?` · display sampled at ${Math.round(result.sampleSpacingMeters)} m`:''}. Uncoloured: low signal, cloud/shadow, missing data or masked snow/ice.`:'';
    onStatus({entries,message});
  }
  function sync() {
    if(disposed)return;
    const before=map.getLayer('boundary')?'boundary':undefined,s=context?.settings,d=context?.display,show=d?.all!==false;
    for(const id of ['water-fill','water-shore'])if(map.getLayer(id)) {
      setVisibility(id,show&&s?.useWater&&d.water?'visible':'none');
    }
    const vegetationId=prefix+'vegetation';
    if(context?.vegetation&&!map.getSource(vegetationId)){map.addSource(vegetationId,{type:'geojson',data:context.vegetation});map.addLayer({id:vegetationId,type:'fill',source:vegetationId,paint:{'fill-color':EVIDENCE_COLORS.vegetation,'fill-opacity':.32,'fill-outline-color':'#52621b'}},before);}
    if(map.getLayer(vegetationId))setVisibility(vegetationId,show&&s?.useVegetation&&d.vegetation?'visible':'none');
    const iceId=prefix+'glaciers';
    if(context?.glaciers&&!map.getSource(iceId)){map.addSource(iceId,{type:'geojson',data:context.glaciers});map.addLayer({id:iceId,type:'fill',source:iceId,paint:{'fill-color':EVIDENCE_COLORS.glaciers,'fill-opacity':.35,'fill-outline-color':'#2894b6'}},before);}
    if(map.getLayer(iceId))setVisibility(iceId,show&&s?.useGlaciers&&d.glaciers?'visible':'none');
    const intermittentId=prefix+'intermittentWater';
    if(context?.intermittentWater&&!map.getSource(intermittentId))map.addSource(intermittentId,{type:'geojson',data:context.intermittentWater});
    if(map.getSource(intermittentId)) {
      if(!map.getLayer(intermittentId))map.addLayer({id:intermittentId,type:'fill',source:intermittentId,paint:{'fill-color':EVIDENCE_COLORS.intermittentWater,'fill-opacity':.32}},before);
      if(!map.getLayer(intermittentId+'-edge'))map.addLayer({id:intermittentId+'-edge',type:'line',source:intermittentId,paint:{'line-color':EVIDENCE_COLORS.intermittentWater,'line-width':1.3,'line-dasharray':[2,2]}},before);
      for(const id of [intermittentId,intermittentId+'-edge'])setVisibility(id,show&&s?.useIntermittentWater&&d.intermittentWater?'visible':'none');
    }
    // Vegetation below water, and all evidence below route geometry.
    for(const key of rasterOrder) {
      const id=prefix+key,url=images.get(key);
      if(url&&result&&!map.getSource(id)){map.addSource(id,{type:'image',url,coordinates:result.coordinates});map.addLayer({id,type:'raster',source:id,paint:{'raster-opacity':1,'raster-fade-duration':0,'raster-resampling':'nearest'}},before);}
      if(map.getLayer(id))setVisibility(id,visible(key)?'visible':'none');
    }
    const streamId=prefix+'streams';
    if(context?.streams&&!map.getSource(streamId)){map.addSource(streamId,{type:'geojson',data:context.streams});map.addLayer({id:streamId,type:'line',source:streamId,paint:{'line-color':EVIDENCE_COLORS.streams,'line-width':1.8,'line-opacity':.9}},before);}
    if(map.getLayer(streamId))setVisibility(streamId,show&&s?.useStreamCrossings&&d.streams?'visible':'none');
    const trailId=prefix+'trails',pathLayers=['trails-halo','trails','roads-halo','roads'].map(key=>prefix+key);
    if(context?.trails&&!map.getSource(trailId))map.addSource(trailId,{type:'geojson',data:context.trails});
    if(map.getSource(trailId))for(const kind of ['trails','roads']) {
      const id=prefix+kind,filter=[kind==='roads'?'==':'!=',['get','kind'],'road'];
      if(!map.getLayer(id+'-halo'))map.addLayer({id:id+'-halo',type:'line',source:trailId,filter,paint:{'line-color':'#ffffff','line-width':4,'line-opacity':.95}},before);
      if(!map.getLayer(id))map.addLayer({id,type:'line',source:trailId,filter,paint:{'line-color':EVIDENCE_COLORS[kind],'line-width':2.5,'line-opacity':1,'line-dasharray':[3,2]}},before);
      const visibility=show&&s?.useTrails&&d.trails&&(kind!=='roads'||s.includeRoads)?'visible':'none';
      setVisibility(id,visibility);setVisibility(id+'-halo',visibility);
    }
    // Repeated pan/status updates must leave the existing image layers in place.
    // Walk backwards so an already ordered group causes no style mutations.
    const order=map.getStyle?.()?.layers.map(layer=>layer.id);
    let anchor=before;
    for(const id of ['water-fill','water-shore',vegetationId,iceId,intermittentId,intermittentId+'-edge',...rasterOrder.map(key=>prefix+key),streamId,...pathLayers].reverse()) {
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
      if(context?.trails!==value?.trails)map.getSource(prefix+'trails')?.setData(value?.trails||empty);
      if(context?.streams!==value?.streams)map.getSource(prefix+'streams')?.setData(value?.streams||empty);
      if(context?.intermittentWater!==value?.intermittentWater)map.getSource(prefix+'intermittentWater')?.setData(value?.intermittentWater||empty);
      if(context?.vegetation!==value?.vegetation)map.getSource(prefix+'vegetation')?.setData(value?.vegetation||empty);
      context=value?{...value,display:evidenceDisplaySettings(value.display)}:null;
      // Routing switches and weights affect visibility/cost, not these pixels.
      // Prepare all channels from each available input once and retain them.
      const s=value?.settings||{},key=value?JSON.stringify([value.key,value.bounds,s.waterBufferMeters,s.intermittentWaterBufferMeters,s.satelliteWaterBufferMeters]):'';
      const marginInput=s.intermittentWaterBufferMeters>0?value?.intermittentWater:null;
      const changed=key!==buildKey||input!==value?.copernicus||intermittentInput!==marginInput;
      if(changed){cancel();removeRaster();error='';buildKey=key;input=value?.copernicus;intermittentInput=marginInput;
        const ice=map.getSource(prefix+'glaciers');ice?.setData(value?.glaciers||empty);
        if(value&&((s.waterBufferMeters>0&&value.water)||marginInput||value.copernicus)) {
          waiting=true;const current=generation;
          try{worker=makeWorker();worker.onmessage=({data})=>{if(disposed||current!==generation)return;worker?.terminate();worker=null;waiting=false;
            if(data.error)error=data.error;else{result=data;for(const [name,blob]of Object.entries(data.images))images.set(name,urls.createObjectURL(blob));}sync();};
            worker.onerror=()=>{if(current!==generation)return;cancel();error='Could not draw the routing data';sync();};
            worker.postMessage({bounds:value.bounds,water:value.water,intermittentWater:value.intermittentWater,copernicus:value.copernicus,settings:{...s,
              useWater:!!value.water,useIntermittentWater:!!value.intermittentWater,useCopernicusWater:!!value.copernicus,useCopernicusVegetation:!!value.copernicus,useCopernicusSnow:!!value.copernicus}});
          }catch(cause){cancel();error=cause.message;}
        }
      }
      sync();
    },
    sync,
    dispose(){disposed=true;cancel();removeRaster();for(const name of ['roads','roads-halo','trails-halo','trails','streams','intermittentWater-edge','intermittentWater','glaciers','vegetation']){const id=prefix+name;if(map.getLayer(id))map.removeLayer(id);if(map.getSource(id))map.removeSource(id);}},
  };
}
