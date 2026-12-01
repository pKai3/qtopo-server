import {HEATMAP_ACTIVITIES,HEATMAP_GROUPS,HEATMAP_COLORS,overlaySettings} from './heatmap-options.mjs';

export function attachOverlayControls(element,{value={},onChange=()=>{}}={}) {
  const doc=element.ownerDocument;let settings=overlaySettings(value);
  const node=(tag,className,text)=>{const el=doc.createElement(tag);if(className)el.className=className;if(text)el.textContent=text;return el;};
  element.classList.add('map-overlay-controls');
  function segments(label,items,key) {
    const group=node('div','overlay-segments');group.setAttribute('role','group');group.setAttribute('aria-label',label);
    for(const item of items){const button=node('button','',item.label);button.type='button';button.dataset.value=item.id;
      if(item.swatch){const swatch=node('i','palette-swatch');swatch.style.background=item.swatch;swatch.setAttribute('aria-hidden','true');button.prepend(swatch);}
      button.onclick=()=>{settings[key]=item.id;changed();};group.append(button);
    }return group;
  }
  function opacity(label,key) {
    const row=node('label','overlay-opacity'),caption=node('span','',label),input=node('input'),output=node('output');
    input.type='range';input.min=0;input.max=100;input.step=1;input.setAttribute('aria-label',label);
    input.oninput=()=>{settings[key]=Number(input.value)/100;changed();};row.append(caption,input,output);return {row,input,output};
  }
  const shadeTitle=node('div','overlay-heading','Hillshade'),shade=segments('Hillshade',[{id:'off',label:'Off'},{id:'light',label:'Light'},{id:'compute',label:'Compute'},{id:'mosaic',label:'Mosaic'}],'hillshade');
  const shadeOpacity=opacity('Hillshade opacity','hillshadeOpacity');
  const heatLabel=node('label','overlay-heading'),heatCheck=node('input');heatCheck.type='checkbox';heatLabel.append(heatCheck,'Strava heatmap');
  heatCheck.onchange=()=>{settings.heatmap=heatCheck.checked;changed();};
  const heatOptions=node('div','heatmap-options'),activityTitle=node('div','overlay-subtitle','Activities');
  const groups=segments('Strava activity group',HEATMAP_GROUPS,'heatmapActivity');
  const activity=node('select');activity.setAttribute('aria-label','Strava activity');
  const aggregate=node('optgroup');aggregate.label='Activity groups';
  for(const a of HEATMAP_ACTIVITIES.filter(a=>!a.id.startsWith('sport_'))){const o=node('option','',a.label);o.value=a.id;aggregate.append(o);}activity.append(aggregate);
  for(const g of [...HEATMAP_GROUPS.filter(g=>g.id!=='all'),{id:'all',label:'Other'}]){
    const optgroup=node('optgroup');optgroup.label=g.label;
    for(const a of HEATMAP_ACTIVITIES.filter(a=>a.id.startsWith('sport_')&&a.group===g.id)){const o=node('option','',a.label);o.value=a.id;optgroup.append(o);}activity.append(optgroup);
  }
  activity.onchange=()=>{settings.heatmapActivity=activity.value;changed();};
  const colorTitle=node('div','overlay-subtitle','Colour'),colors=segments('Strava colour',HEATMAP_COLORS,'heatmapColor');colors.classList.add('palette-options');
  const heatOpacity=opacity('Strava opacity','heatmapOpacity');
  heatOptions.append(activityTitle,groups,activity,colorTitle,colors,heatOpacity.row);
  const shadeNote=node('small','overlay-subtitle');
  element.replaceChildren(shadeTitle,shade,shadeOpacity.row,shadeNote,heatLabel,heatOptions);
  function sync() {
    const activityGroup=HEATMAP_ACTIVITIES.find(a=>a.id===settings.heatmapActivity)?.group;
    for(const [group,value]of [[shade,settings.hillshade],[groups,activityGroup],[colors,settings.heatmapColor]])for(const button of group.children)button.setAttribute('aria-pressed',String(button.dataset.value===value));
    heatCheck.checked=settings.heatmap;heatOptions.hidden=!settings.heatmap;activity.value=settings.heatmapActivity;
    shadeOpacity.row.hidden=settings.hillshade==='off';
    shadeNote.hidden=settings.hillshade!=='light';shadeNote.textContent='Esri World Hillshade · ready-made tiles, coarser at close zoom.';
    for(const [control,key]of [[shadeOpacity,'hillshadeOpacity'],[heatOpacity,'heatmapOpacity']]){control.input.value=Math.round(settings[key]*100);control.output.value=`${control.input.value}%`;}
  }
  function changed(){sync();onChange({...settings});}
  sync();return {get value(){return {...settings};},set(value){settings=overlaySettings(value);sync();}};
}

// Additional local layers use the same compact opacity control.
export function attachLayerOpacity(input,{value=1,onChange=()=>{}}={}) {
  const doc=input.ownerDocument,row=doc.createElement('label'),slider=doc.createElement('input'),output=doc.createElement('output');
  row.className='overlay-opacity local-opacity';slider.type='range';slider.min=0;slider.max=100;slider.step=1;slider.value=Math.round(value*100);
  slider.setAttribute('aria-label',`${input.id==='show-attempts'?'Calculated route':input.parentElement.textContent.trim()} opacity`);row.append(slider,output);input.parentElement.after(row);
  if(input.parentElement.hasAttribute('data-recording-only'))row.setAttribute('data-recording-only','');
  const sync=()=>{output.value=`${slider.value}%`;row.hidden=!input.checked||input.parentElement.hidden;};
  input.addEventListener('change',sync);slider.oninput=()=>{sync();onChange(Number(slider.value)/100);};sync();
  return {get value(){return Number(slider.value)/100;},sync};
}
