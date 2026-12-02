import {HEATMAP_ACTIVITIES,HEATMAP_GROUPS,HEATMAP_COLORS,overlaySettings,overlayTileURL,isHeatmapSource} from './heatmap-options.mjs';
import {copyIcon} from './copy-icon.mjs';

export function attachHeatmapPalette(element,{value='bluered',onChange=()=>{}}={}) {
  element.classList.add('overlay-segments','palette-options');
  element.setAttribute('role','group');element.setAttribute('aria-label','Strava colour');
  element.replaceChildren(...HEATMAP_COLORS.map(item=>{
    const button=element.ownerDocument.createElement('button'),swatch=element.ownerDocument.createElement('i');
    button.type='button';button.dataset.value=item.id;button.textContent=item.label;
    swatch.className='palette-swatch';swatch.style.background=item.swatch;swatch.setAttribute('aria-hidden','true');button.prepend(swatch);
    button.onclick=()=>{sync(item.id);onChange(item.id);};return button;
  }));
  function sync(color){for(const button of element.children)button.setAttribute('aria-pressed',String(button.dataset.value===color));}
  sync(value);return {set:sync};
}

export function attachOverlayControls(element,{value={},onChange=()=>{},heatmapSources=[],hillshadeModes=[{id:'off',label:'Off'},{id:'global-vector',label:'Vector'},{id:'light',label:'Raster'},{id:'mapterhorn',label:'Mapterhorn'},{id:'compute',label:'Compute'}],study=false}={}) {
  const doc=element.ownerDocument;let settings=overlaySettings(value),hillshadeIncluded=false,sources=[];
  const node=(tag,className,text)=>{const el=doc.createElement(tag);if(className)el.className=className;if(text)el.textContent=text;return el;};
  element.classList.add('map-overlay-controls');
  function segments(label,items,key,onSelect) {
    const group=node('div','overlay-segments');group.setAttribute('role','group');group.setAttribute('aria-label',label);
    for(const item of items){const button=node('button','',item.label);button.type='button';button.dataset.value=item.id;
      if(item.swatch){const swatch=node('i','palette-swatch');swatch.style.background=item.swatch;swatch.setAttribute('aria-hidden','true');button.prepend(swatch);}
      button.onclick=()=>{if(button.disabled)return;if(onSelect)onSelect(item.id);else settings[key]=item.id;changed();};group.append(button);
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
      const url=overlayTileURL(kind,settings,doc.defaultView.location.origin);if(!url)return;
      fallback.hidden=true;status.textContent='';
      try{await doc.defaultView.navigator.clipboard.writeText(url);status.textContent='Copied';}
      catch{fallback.value=url;fallback.hidden=false;fallback.focus();fallback.select();status.textContent='Select and copy';}
    };
    row.append(button,status,fallback);return {row,reset(){status.textContent='';fallback.hidden=true;}};
  }
  const shadeTitle=node('div','overlay-heading','Hillshade'),shade=segments('Hillshade',hillshadeModes,'hillshade');
  const shadeDescriptions={off:'No hillshade','global-vector':'Esri vector hillshade',light:'Esri World Hillshade',mapterhorn:'Mapterhorn elevation · live hillshade',compute:study?'Study DEM hillshade':'Regional elevation data · raster fallback elsewhere'};
  for(const button of shade.children)button.title=shadeDescriptions[button.dataset.value]||button.textContent;
  const shadeOpacity=opacity('Hillshade opacity','hillshadeOpacity');
  const shadeCopy=copyURL('hillshade','Copy hillshade overlay URL');shadeTitle.append(shadeCopy.row);
  const heatLabel=node('div','overlay-heading','Strava heatmap');
  const heatOptions=node('div','heatmap-options');
  const sourceLabel=node('label','heatmap-source','Map source'),source=node('select');source.setAttribute('aria-label','Map Strava source');sourceLabel.append(source);
  source.onchange=()=>{const selected=sources.find(s=>s.id===source.value);if(!selected)return;settings.heatmapSource=selected.id;settings.heatmapRevision=selected.revision||'';changed();};
  const groups=segments('Strava activity group',[{id:'off',label:'Off'},...HEATMAP_GROUPS],null,id=>{
    settings.heatmap=id!=='off';if(settings.heatmap)settings.heatmapActivity=id;
  });
  const activity=node('select');activity.setAttribute('aria-label','Strava activity');
  const aggregate=node('optgroup');aggregate.label='Activity groups';
  for(const a of HEATMAP_ACTIVITIES.filter(a=>!a.id.startsWith('sport_'))){const o=node('option','',a.label);o.value=a.id;aggregate.append(o);}activity.append(aggregate);
  for(const g of [...HEATMAP_GROUPS.filter(g=>g.id!=='all'),{id:'all',label:'Other'}]){
    const optgroup=node('optgroup');optgroup.label=g.label;
    for(const a of HEATMAP_ACTIVITIES.filter(a=>a.id.startsWith('sport_')&&a.group===g.id)){const o=node('option','',a.label);o.value=a.id;optgroup.append(o);}activity.append(optgroup);
  }
  activity.onchange=()=>{settings.heatmapActivity=activity.value;changed();};
  const colorTitle=node('div','overlay-subtitle','Colour'),colors=node('div');
  const palette=attachHeatmapPalette(colors,{value:settings.heatmapColor,onChange:color=>{settings.heatmapColor=color;changed();}});
  const heatOpacity=opacity('Strava opacity','heatmapOpacity');
  const heatCopy=copyURL('strava','Copy Strava overlay URL');heatLabel.append(heatCopy.row);
  const heatView=segments('Strava display',[{id:'original',label:'Original'},{id:'processed',label:'Processed'}],'heatmapView');
  const heatStatus=node('small','overlay-subtitle');heatStatus.setAttribute('role','status');
  heatOptions.append(sourceLabel,activity);if(study)heatOptions.append(heatView,heatStatus);heatOptions.append(colorTitle,colors,heatOpacity.row);
  const shadeNote=node('small','overlay-subtitle');
  element.replaceChildren(shadeTitle,shade,shadeOpacity.row,shadeNote,heatLabel,groups,heatOptions);
  function sync() {
    const selected=sources.find(s=>s.id===settings.heatmapSource);
    if(selected)settings.heatmapRevision=selected.revision||'';
    const choices=selected?sources:[...sources,{id:settings.heatmapSource,name:`Unavailable source (${settings.heatmapSource})`}];
    source.replaceChildren(...choices.map(s=>{const option=node('option','',s.name||s.id);option.value=s.id;return option;}));
    source.value=settings.heatmapSource;sourceLabel.hidden=sources.length<=1&&!!selected;
    const activityGroup=settings.heatmap?HEATMAP_ACTIVITIES.find(a=>a.id===settings.heatmapActivity)?.group:'off';
    for(const [group,value]of [[shade,settings.hillshade],[groups,activityGroup]])for(const button of group.children)button.setAttribute('aria-pressed',String(button.dataset.value===value));
    palette.set(settings.heatmapColor);
    for(const button of heatView.children)button.setAttribute('aria-pressed',String(button.dataset.value===settings.heatmapView));
    heatStatus.hidden=!study||settings.heatmapView!=='processed';
    heatOptions.hidden=!settings.heatmap;activity.value=settings.heatmapActivity;
    shade.hidden=hillshadeIncluded;
    for(const button of shade.children)button.disabled=hillshadeIncluded;
    shadeOpacity.input.disabled=hillshadeIncluded;
    shadeOpacity.row.hidden=hillshadeIncluded||settings.hillshade==='off';
    shadeCopy.row.hidden=hillshadeIncluded||settings.hillshade==='off'||settings.hillshade==='mapterhorn'||(study&&settings.hillshade==='compute');heatCopy.row.hidden=!settings.heatmap||(study&&settings.heatmapView==='processed');shadeCopy.reset();heatCopy.reset();
    shadeNote.hidden=!hillshadeIncluded;
    shadeNote.textContent=hillshadeIncluded?'Hillshade included in basemap':'';
    for(const [control,key]of [[shadeOpacity,'hillshadeOpacity'],[heatOpacity,'heatmapOpacity']]){control.input.value=Math.round(settings[key]*100);control.output.value=`${control.input.value}%`;}
  }
  function changed(){sync();onChange({...settings});}
  function setHeatmapSources(value) {
    sources=(value||[]).filter(s=>isHeatmapSource(s.id));
    if(!sources.some(s=>s.id==='global'))sources=[{id:'global',name:'Global heatmap',revision:''},...sources];
    sync();
  }
  setHeatmapSources(heatmapSources);return {get value(){return {...settings};},set(value){settings=overlaySettings(value);sync();},setHeatmapSources,setHillshadeIncluded(value){const next=!!value;if(next===hillshadeIncluded)return;hillshadeIncluded=next;sync();},setHeatmapStatus(text){heatStatus.textContent=text;}};
}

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
