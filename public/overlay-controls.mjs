import {HEATMAP_ACTIVITIES,HEATMAP_GROUPS,HEATMAP_COLORS,overlaySettings,overlayTileURL,isHeatmapSource,copernicusDateError,satelliteTileURLs,satelliteSettings} from './heatmap-options.mjs';
import {copyIcon} from './copy-icon.mjs';
import {SCENE_CLASSES,isSceneClassificationLayer} from './scene-classification-legend.mjs';
import {satelliteAcquisitionText} from './satellite-acquisition.mjs';

export function attachHeatmapPalette(element,{value='bluered',onChange=()=>{}}={}) {
  element.classList.add('overlay-segments','palette-options');
  element.setAttribute('role','group');element.setAttribute('aria-label','Strava colour');
  element.replaceChildren(...HEATMAP_COLORS.map(item=>{
    const button=element.ownerDocument.createElement('button'),swatch=element.ownerDocument.createElement('i');
    button.type='button';button.dataset.value=item.id;button.title=item.label;button.setAttribute('aria-label',item.label);
    swatch.className='palette-swatch';swatch.style.background=item.swatch;swatch.setAttribute('aria-hidden','true');button.prepend(swatch);
    button.onclick=()=>{sync(item.id);onChange(item.id);};return button;
  }));
  function sync(color){for(const button of element.children)button.setAttribute('aria-pressed',String(button.dataset.value===color));}
  sync(value);return {set:sync};
}

export function attachOverlayControls(element,{value={},onChange=()=>{},onRefreshSatelliteSources,heatmapSources=[],satelliteSources=[],browserRegionalAvailable=false,hillshadeModes=[{id:'off',label:'Off'},{id:'global-vector',label:'Vector'},{id:'light',label:'ESRI'},{id:'mapterhorn',label:'Mapterhorn'},{id:'compute',label:'Study DEM'}],study=false,heatmapOnly=false}={}) {
  const doc=element.ownerDocument;let settings=overlaySettings(value),hillshadeIncluded=false,sources=[],imagerySources=satelliteSources,acquisitionInfo=null,acquisitionRecipe='',refreshingLayers=false;
  const displaySettings=()=>!study&&!heatmapOnly&&settings.hillshade==='compute'?{...settings,hillshade:'mapterhorn'}:settings;
  const node=(tag,className,text)=>{const el=doc.createElement(tag);if(className)el.className=className;if(text)el.textContent=text;return el;};
  element.classList.add('map-overlay-controls');
  function segments(label,items,key,onSelect) {
    const group=node('div','overlay-segments');group.setAttribute('role','group');group.setAttribute('aria-label',label);
    for(const item of items){const button=node('button','',item.label);button.type='button';button.dataset.value=item.id;
      if(item.swatch){const swatch=node('i','palette-swatch');swatch.style.background=item.swatch;swatch.setAttribute('aria-hidden','true');button.prepend(swatch);}
      button.onclick=()=>{if(button.disabled)return;const intent=onSelect?onSelect(item.id):(settings[key]=item.id,undefined);changed(intent);};group.append(button);
    }return group;
  }
  function opacity(label,key) {
    const row=node('label','overlay-opacity'),caption=node('span','',label),input=node('input'),output=node('output');
    input.type='range';input.min=0;input.max=100;input.step=1;input.setAttribute('aria-label',label);
    input.oninput=()=>{if(input.disabled)return;settings[key]=Number(input.value)/100;changed();};row.append(caption,input,output);return {row,input,output};
  }
  function copyURL(kind,label) {
    const row=node('div','overlay-copy'),button=copyIcon(node('button'),label),status=node('span'),fallback=node('input');
    button.type='button';status.setAttribute('role','status');fallback.type='text';fallback.readOnly=true;fallback.hidden=true;fallback.setAttribute('aria-label',`${label} value`);
    button.onclick=async()=>{
      const url=overlayTileURL(kind,displaySettings(),doc.defaultView.location.origin);if(!url)return;
      fallback.hidden=true;status.textContent='';
      try{await doc.defaultView.navigator.clipboard.writeText(url);status.textContent='Copied';}
      catch{fallback.value=url;fallback.hidden=false;fallback.focus();fallback.select();status.textContent='Select and copy';}
    };
    row.append(button,status,fallback);return {row,reset(){status.textContent='';fallback.hidden=true;}};
  }
  const satelliteTitle=node('div','overlay-heading','Satellite imagery');
  const satellite=segments('Satellite imagery',[{id:'off',label:'Off'},{id:'world-imagery',label:'World Imagery'},{id:'best-regional',label:'Regional'},{id:'copernicus',label:'Copernicus'}],'satellite');
  const satelliteView=segments('Satellite display',[{id:'map',label:'With map detail'},{id:'imagery',label:'Imagery only'}],'satelliteView');
  satelliteView.children[1].title='Show the photo at full opacity without map layers or route markers.';
  const worldFallbackRow=node('label','overlay-world-fallback overlay-fallback'),worldFallbackInput=node('input');
  worldFallbackInput.type='checkbox';worldFallbackRow.append(worldFallbackInput,node('span','','Use World Imagery fallback'));
  worldFallbackRow.title='Fill gaps inside regional tiles. Off shows untrimmed regional photos; missing tiles still use World Imagery.';
  worldFallbackInput.onchange=()=>{settings.worldFallback=worldFallbackInput.checked;changed();};
  const browserRow=node('label','overlay-browser-compute overlay-fallback'),browserInput=node('input');
  browserInput.type='checkbox';browserRow.append(browserInput,node('span','','Process imagery in browser'));
  browserRow.title='Use this browser’s CPU for supported BC tiles. Other tiles still come from the server.';
  browserInput.onchange=()=>{settings.regionalCompute=browserInput.checked;changed();};
  const fallbackRow=node('label','overlay-fallback'),fallbackInput=node('input');
  fallbackInput.type='checkbox';fallbackRow.append(fallbackInput,node('span','','Label fallback imagery'));
  fallbackRow.title='Label where Regional uses World Imagery instead.';
  fallbackInput.onchange=()=>{settings.fallbackLabels=fallbackInput.checked;changed();};
  const satelliteOpacity=opacity('Satellite opacity','satelliteOpacity'),satelliteNote=node('small','satellite-status overlay-subtitle');satelliteNote.setAttribute('role','status');
  const acquisitionNote=node('small','satellite-acquisition overlay-subtitle');acquisitionNote.setAttribute('role','status');
  acquisitionNote.title='Acquisition date at the map centre. Different scenes may be used elsewhere in the mosaic.';
  const copernicusOptions=node('div','copernicus-options'),layerLabel=node('label','satellite-field','Layer'),layerSelect=node('select'),layerRow=node('div','satellite-layer-row'),refreshLayers=node('button','satellite-refresh copy-icon'),refreshError=node('small','satellite-refresh-error overlay-subtitle');
  const sceneKey=node('details','scene-classification-key'),sceneSummary=node('summary','','Scene classification colour key'),sceneItems=node('div','scene-classification-items');
  sceneKey.append(sceneSummary,sceneItems);
  for(const [value,label,color] of SCENE_CLASSES){const item=node('span'),swatch=node('i');swatch.style.background=color;swatch.setAttribute('aria-hidden','true');item.append(swatch,node('span','',`${value} · ${label}`));sceneItems.append(item);}
  const sceneSource=node('a','','Sentinel Hub colour reference ↗');sceneSource.href='https://custom-scripts.sentinel-hub.com/custom-scripts/sentinel-2/scene-classification/';sceneSource.target='_blank';sceneSource.rel='noopener noreferrer';sceneKey.append(sceneSource);
  layerSelect.setAttribute('aria-label','Copernicus layer');layerLabel.append(layerSelect);
  refreshLayers.type='button';refreshLayers.title='Refresh Copernicus layers';refreshLayers.setAttribute('aria-label','Refresh Copernicus layers');refreshLayers.hidden=typeof onRefreshSatelliteSources!=='function';
  refreshLayers.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5M5.5 8a7 7 0 0 1 11.6-3L20 8M4 16l2.9 3a7 7 0 0 0 11.6-3"/></svg>';
  refreshError.hidden=true;refreshError.setAttribute('role','status');layerRow.append(layerLabel,refreshLayers);
  refreshLayers.onclick=async()=>{
    if(refreshLayers.disabled||typeof onRefreshSatelliteSources!=='function')return;
    refreshingLayers=true;syncRefresh();refreshError.hidden=true;
    try {
      const sources=await onRefreshSatelliteSources();
      if(!Array.isArray(sources))throw new Error('Invalid satellite catalog');
      imagerySources=sources;sync({preserveDraft:true});onChange({...settings});
    }catch(error){refreshError.textContent=`${error?.message||'Could not refresh layers.'} Try again.`;refreshError.hidden=false;}
    finally{refreshingLayers=false;syncRefresh();}
  };
  layerSelect.onchange=()=>{const source=imagerySources.find(s=>s.id==='copernicus');if(!source?.layers?.some(layer=>layer.id===layerSelect.value))return;settings.copernicusLayer=layerSelect.value;changed();};
  const dates=node('div','satellite-dates'),fromLabel=node('label','satellite-field','From'),toLabel=node('label','satellite-field','To'),from=node('input'),to=node('input'),latest=node('button','','Clear dates');
  from.type=to.type='date';from.setAttribute('aria-label','Copernicus from date');to.setAttribute('aria-label','Copernicus to date');
  fromLabel.append(from);toLabel.append(to);latest.type='button';latest.title='Clear the date restriction and use the newest imagery meeting the current cloud limit';dates.append(fromLabel,toLabel,latest);
  const dateError=node('small','satellite-validation overlay-subtitle');dateError.setAttribute('role','alert');
  from.onchange=to.onchange=()=>{
    const error=copernicusDateError(from.value,to.value);dateError.textContent=error;dateError.hidden=!error;
    if(error)return;settings.copernicusFrom=from.value;settings.copernicusTo=to.value;changed();
  };
  latest.onclick=()=>{settings.copernicusFrom='';settings.copernicusTo='';settings.copernicusCloudCover=Number(cloud.value);changed();};
  const cloudLabel=node('label','satellite-cloud'),cloudCaption=node('span','','Max cloud'),cloud=node('input'),cloudOutput=node('output');
  cloud.type='range';cloud.min=0;cloud.max=100;cloud.step=1;cloud.setAttribute('aria-label','Copernicus maximum cloud cover');cloud.title='Maximum cloud coverage of each source scene';
  cloud.oninput=()=>{cloudOutput.value=`${cloud.value}%`;};cloud.onchange=()=>{settings.copernicusCloudCover=Number(cloud.value);changed();};
  cloudLabel.append(cloudCaption,cloud,cloudOutput);copernicusOptions.append(layerRow,refreshError,dates,dateError,cloudLabel);
  const shadeTitle=node('div','overlay-heading','Hillshade'),shade=segments('Hillshade',hillshadeModes,'hillshade');
  const shadeDescriptions={off:'No hillshade','global-vector':'Esri vector hillshade',light:'Esri World Hillshade',mapterhorn:'Mapterhorn elevation · live hillshade',compute:'Study DEM hillshade'};
  for(const button of shade.children)button.title=shadeDescriptions[button.dataset.value]||button.textContent;
  const shadeButtons=[...shade.children];
  const syncShadeModes=()=>shade.replaceChildren(...shadeButtons.filter(button=>study||button.dataset.value!=='compute'));
  syncShadeModes();
  const shadeOpacity=opacity('Hillshade opacity','hillshadeOpacity');
  const shadeCopy=copyURL('hillshade','Copy hillshade overlay URL');shadeTitle.append(shadeCopy.row);
  const heatLabel=node('div','overlay-heading','Strava heatmap');
  const heatOptions=node('div','heatmap-options');
  const sourceLabel=node('label','heatmap-source','Map source'),source=node('select');source.setAttribute('aria-label','Map Strava source');sourceLabel.append(source);
  source.onchange=()=>{const selected=sources.find(s=>s.id===source.value);if(!selected)return;settings.heatmapSource=selected.id;settings.heatmapRevision=selected.revision||'';changed();};
  const groups=segments('Strava activity group',[{id:'off',label:'Off'},...HEATMAP_GROUPS],null,id=>{
    settings.heatmap=id!=='off';if(settings.heatmap)settings.heatmapActivity=id;return {heatmapGroup:id};
  });
  const activity=node('select');activity.setAttribute('aria-label','Strava activity');
  const aggregate=node('optgroup');aggregate.label='Activity groups';
  for(const a of HEATMAP_ACTIVITIES.filter(a=>!a.id.startsWith('sport_'))){const o=node('option','',a.label);o.value=a.id;aggregate.append(o);}activity.append(aggregate);
  for(const g of [...HEATMAP_GROUPS.filter(g=>g.id!=='all'),{id:'all',label:'Other'}]){
    const optgroup=node('optgroup');optgroup.label=g.label;
    for(const a of HEATMAP_ACTIVITIES.filter(a=>a.id.startsWith('sport_')&&a.group===g.id)){const o=node('option','',a.label);o.value=a.id;optgroup.append(o);}activity.append(optgroup);
  }
  activity.onchange=()=>{settings.heatmapActivity=activity.value;changed();};
  const colors=node('div');
  const palette=attachHeatmapPalette(colors,{value:settings.heatmapColor,onChange:color=>{settings.heatmapColor=color;changed();}});
  const heatOpacity=opacity('Strava opacity','heatmapOpacity');
  const heatCopy=copyURL('strava','Copy Strava overlay URL');heatLabel.append(heatCopy.row);
  const heatView=segments('Strava display',[{id:'original',label:'Original'},{id:'processed',label:'Processed'}],'heatmapView');
  const heatStatus=node('small','overlay-subtitle');heatStatus.setAttribute('role','status');
  heatOptions.append(sourceLabel,activity);if(study)heatOptions.append(heatView,heatStatus);heatOptions.append(colors,heatOpacity.row);
  const heatControls=[heatLabel,groups,heatOptions];
  const shadeNote=node('small','overlay-subtitle');
  element.replaceChildren(...(heatmapOnly?heatControls:[satelliteTitle,satellite,copernicusOptions,satelliteView,satelliteOpacity.row,worldFallbackRow,browserRow,fallbackRow,acquisitionNote,satelliteNote,sceneKey,shadeTitle,shade,shadeOpacity.row,shadeNote,...heatControls]));
  function syncRefresh(){const pending=refreshingLayers||!!imagerySources.find(source=>source.id==='copernicus')?.pending;refreshLayers.disabled=pending;refreshLayers.setAttribute('aria-busy',String(pending));}
  function syncAcquisition(){acquisitionNote.hidden=settings.satellite!=='copernicus'||!acquisitionInfo;acquisitionNote.textContent=acquisitionNote.hidden?'':satelliteAcquisitionText(acquisitionInfo);}
  function sync({preserveDraft=false}={}) {
    settings=overlaySettings(settings);
    const draftDates=preserveDraft&&(from.value!==(settings.copernicusFrom||'')||to.value!==(settings.copernicusTo||''));
    const draftCloud=preserveDraft&&Number(cloud.value)!==(settings.copernicusCloudCover??5);
    const imagery=imagerySources.find(s=>s.id===settings.satellite),copernicus=imagerySources.find(s=>s.id==='copernicus');
    syncRefresh();
    if(copernicus?.refreshFailed){refreshError.textContent=copernicus.setupHint||'Could not refresh layers. Try again.';refreshError.hidden=false;}
    else if(!copernicus?.pending&&!refreshingLayers)refreshError.hidden=true;
    if(copernicus?.available)settings=satelliteSettings(settings,copernicus);
    const imageryAvailable=satelliteTileURLs(imagery,settings).length>0;
    const recipe=settings.satellite==='copernicus'?satelliteTileURLs(imagery,settings).join('\n'):'';
    if(recipe!==acquisitionRecipe){acquisitionRecipe=recipe;acquisitionInfo=null;}syncAcquisition();
    for(const button of satellite.children) {
      const item=imagerySources.find(s=>s.id===button.dataset.value),off=button.dataset.value==='off';
      button.disabled=!off&&!(item?.available&&item.tiles?.length);
      button.title=off?'No satellite imagery':item?.setupHint||item?.description||(button.disabled?'Satellite imagery is unavailable':item.label||button.textContent);
      button.setAttribute('aria-pressed',String(button.dataset.value===settings.satellite));
    }
    satelliteView.hidden=!imageryAvailable;
    worldFallbackRow.hidden=!imageryAvailable||imagery?.id!=='best-regional';
    worldFallbackInput.checked=settings.worldFallback;
    browserRow.hidden=!browserRegionalAvailable||!imageryAvailable||!imagery?.browserProcessing||!settings.worldFallback||study;
    browserInput.checked=settings.regionalCompute;
    fallbackRow.hidden=!imageryAvailable||!imagery?.fallbackLabels||!settings.worldFallback;fallbackInput.checked=settings.fallbackLabels;
    for(const button of satelliteView.children)button.setAttribute('aria-pressed',String(button.dataset.value===settings.satelliteView));
    satelliteOpacity.row.hidden=!imageryAvailable||settings.satelliteView==='imagery';
    satelliteOpacity.input.disabled=satelliteOpacity.row.hidden;
    satelliteNote.hidden=settings.satellite==='off'||!!imageryAvailable;
    satelliteNote.textContent=satelliteNote.hidden?'':imagery?.pending?'Copernicus layers loading…':settings.satellite==='copernicus'?'Copernicus unavailable':'Satellite imagery unavailable';
    satelliteNote.title=imagery?.setupHint||'';
    copernicusOptions.hidden=settings.satellite!=='copernicus'||!copernicus?.available;
    const selectedLayer=copernicus?.layers?.find(layer=>layer.id===settings.copernicusLayer),layers=copernicus?.layers||[];
    sceneKey.hidden=settings.satellite!=='copernicus'||!imageryAvailable||!isSceneClassificationLayer(selectedLayer);
    const layerChoices=selectedLayer||!settings.copernicusLayer?layers:[...layers,{id:settings.copernicusLayer,label:`Unavailable layer (${settings.copernicusLayer})`}];
    layerSelect.replaceChildren(...layerChoices.map(layer=>{const option=node('option','',layer.label||layer.id);option.value=layer.id;return option;}));layerSelect.value=settings.copernicusLayer;
    if(!draftDates){from.value=settings.copernicusFrom||'';to.value=settings.copernicusTo||'';}
    dateError.textContent=copernicusDateError(from.value,to.value);dateError.hidden=!dateError.textContent;
    if(copernicus?.available&&!imageryAvailable&&settings.satellite==='copernicus')satelliteNote.textContent=dateError.textContent?'Choose a valid imagery date range':'Choose an available Copernicus layer';
    if(!draftCloud)cloud.value=settings.copernicusCloudCover??5;cloudOutput.value=`${cloud.value}%`;
    const selected=sources.find(s=>s.id===settings.heatmapSource);
    if(selected)settings.heatmapRevision=selected.revision||'';
    const choices=selected?sources:[...sources,{id:settings.heatmapSource,name:`Unavailable source (${settings.heatmapSource})`}];
    source.replaceChildren(...choices.map(s=>{
      const name=s.name||s.id;
      const label=s.id==='global'?'Global heatmap (v19)':s.id==='global-v20'?'Global heatmap (v20)':
        s.id==='combined'&&!(/\bv19\b/i.test(name))?`${name} (v19)`:name;
      const option=node('option','',label);option.value=s.id;return option;
    }));
    source.value=settings.heatmapSource;sourceLabel.hidden=sources.length<=1&&!!selected;
    const activityGroup=settings.heatmap?HEATMAP_ACTIVITIES.find(a=>a.id===settings.heatmapActivity)?.group:'off';
    const hillshade=displaySettings().hillshade;
    for(const [group,value]of [[shade,hillshade],[groups,activityGroup]])for(const button of group.children)button.setAttribute('aria-pressed',String(button.dataset.value===value));
    palette.set(settings.heatmapColor);
    for(const button of heatView.children){button.setAttribute('aria-pressed',String(button.dataset.value===settings.heatmapView));button.disabled=false;button.title=button.dataset.value==='processed'?'Effective heat with the selected strength curve applied.':'Original heatmap tiles.';}
    heatStatus.hidden=!study||!heatStatus.textContent;
    heatOptions.hidden=!settings.heatmap;activity.value=settings.heatmapActivity;
    shade.hidden=hillshadeIncluded;
    for(const button of shade.children)button.disabled=hillshadeIncluded;
    shadeOpacity.input.disabled=hillshadeIncluded;
    shadeOpacity.row.hidden=hillshadeIncluded||hillshade==='off';
    shadeCopy.row.hidden=hillshadeIncluded||hillshade==='off'||hillshade==='mapterhorn'||hillshade==='mapterhorn-smooth'||hillshade==='compute';heatCopy.row.hidden=!settings.heatmap||(study&&settings.heatmapView==='processed');shadeCopy.reset();heatCopy.reset();
    shadeNote.hidden=!hillshadeIncluded;
    shadeNote.textContent=hillshadeIncluded?'Hillshade included in basemap':'';
    for(const [control,key]of [[satelliteOpacity,'satelliteOpacity'],[shadeOpacity,'hillshadeOpacity'],[heatOpacity,'heatmapOpacity']]){control.input.value=Math.round(settings[key]*100);control.output.value=`${control.input.value}%`;}
  }
  function changed(intent){sync();onChange({...displaySettings()},intent);}
  function setHeatmapSources(value) {
    sources=(value||[]).filter(s=>isHeatmapSource(s.id));
    if(!sources.some(s=>s.id==='global'))sources=[{id:'global',name:'Global heatmap',revision:''},...sources];
    sync();
  }
  function setStudyMode(value) {
    const next=!!value;if(next===study)return;study=next;
    syncShadeModes();
    sync({preserveDraft:true});
  }
  setHeatmapSources(heatmapSources);return {setStudyMode,get value(){return {...displaySettings()};},set(value){settings=overlaySettings(value);sync();},setHeatmapSources,setSatelliteSources(value){imagerySources=value||[];sync({preserveDraft:true});},setSatelliteAcquisition(info){acquisitionInfo=info;syncAcquisition();},setHillshadeIncluded(value){const next=!!value;if(next===hillshadeIncluded)return;hillshadeIncluded=next;sync();},setHeatmapStatus(text){heatStatus.textContent=text;heatStatus.hidden=!study||!text;}};
}

// Routing and Map layers mount exactly the same Strava controls and behavior.
export function attachHeatmapControls(element,options={}) {return attachOverlayControls(element,{...options,heatmapOnly:true});}

// Additional local layers use the same compact opacity control.
export function attachLayerOpacity(input,{value=1,onChange=()=>{}}={}) {
  const doc=input.ownerDocument,row=doc.createElement('label'),slider=doc.createElement('input'),output=doc.createElement('output');
  row.className='overlay-opacity local-opacity';slider.type='range';slider.min=0;slider.max=100;slider.step=1;slider.value=Math.round(value*100);
  slider.setAttribute('aria-label',`${input.id==='show-attempts'?'Proposed Route':input.parentElement.textContent.trim()} opacity`);row.append(slider,output);input.parentElement.after(row);
  if(input.parentElement.hasAttribute('data-recording-only'))row.setAttribute('data-recording-only','');
  const sync=()=>{output.value=`${slider.value}%`;row.hidden=!input.checked||input.parentElement.hidden;};
  input.addEventListener('change',sync);slider.oninput=()=>{sync();onChange(Number(slider.value)/100);};sync();
  return {get value(){return Number(slider.value)/100;},sync};
}
