import {COMPARISON_GPX_MAX_BYTES, comparisonImportFeatures, parseComparisonGpx, planComparisonImport} from './comparison-gpx.mjs';
import {GPX_IMPORT_SIZE_ERROR} from './study-gpx.mjs';

const sourceId = 'qtopo-comparison-import-preview';
const layers = [
  {id:sourceId+'-extra',type:'fill',filter:['==',['get','kind'],'proposed'],paint:{'fill-color':'#e6a146','fill-opacity':0.19}},
  {id:sourceId+'-current-fill',type:'fill',filter:['==',['get','kind'],'current'],paint:{'fill-color':'#6ca6c7','fill-opacity':0.19}},
  {id:sourceId+'-proposed',type:'line',filter:['==',['get','kind'],'proposed'],paint:{'line-color':'#bf7117','line-width':3,'line-dasharray':[3,2]}},
  {id:sourceId+'-current',type:'line',filter:['==',['get','kind'],'current'],paint:{'line-color':'#226393','line-width':2}},
  {id:sourceId+'-track',type:'line',filter:['all',['==',['get','kind'],'route'],['==',['geometry-type'],'LineString']],paint:{'line-color':'#9b195b','line-width':4}},
  {id:sourceId+'-point',type:'circle',filter:['all',['==',['get','kind'],'route'],['==',['geometry-type'],'Point']],paint:{'circle-color':'#9b195b','circle-radius':4,'circle-stroke-color':'white','circle-stroke-width':1}},
];

function element(tag, text) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
}

const sameBounds = (a, b) => a?.length === 4 && b?.length === 4 && a.every((v,i) => v === b[i]);
const largerBox = (a, b) => [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[2],b[2]),Math.max(a[3],b[3])];
const boxLabel = bounds => (bounds[1].toFixed(6)+', '+bounds[0].toFixed(6)+' to '+bounds[3].toFixed(6)+', '+bounds[2].toFixed(6));

/**
 * Attach one non-modal preview dialog. getStudy() returns current prepared
 * bounds as {id,bounds,title?,sourceName?,nativeSpacingMetres?,marginMetres?,
 * preparationNote?}. prepareBounds(bounds,snapshot) must await publication of
 * a usable replacement revision; reject if preparation fails. addImported()
 * persists the imported geometry only after the applicable approval.
 */
export function attachComparisonImport({map,getStudy,prepareBounds,addImported,onNotice=()=>{}}) {
  const dialog = element('dialog');
  dialog.className = 'comparison-import-dialog';
  dialog.setAttribute('aria-label','Import a GPX comparison route');
  Object.assign(dialog.style,{
    position:'fixed',inset:'auto 0.75rem 0.75rem auto',margin:'0',zIndex:'50',
    width:'min(390px, calc(100vw - 1.5rem))',maxHeight:'min(47dvh, 560px)',overflow:'auto',
    padding:'0.9rem',boxSizing:'border-box',
  });
  const heading = element('h2','Import GPX comparison route');
  const instructions = element('p','Choose a GPX file to preview its track against the current study. This keeps the original recording separate.');
  const fileLabel = element('label','GPX file');
  const input = element('input');
  input.type = 'file';
  input.accept = '.gpx,application/gpx+xml,application/xml,text/xml';
  input.style.display = 'block';
  fileLabel.append(input);
  const summary = element('div');
  const status = element('p');
  status.setAttribute('role','status');
  status.setAttribute('aria-live','polite');
  status.tabIndex = -1;
  const actions = element('div');
  actions.className = 'dialog-actions';
  const approve = element('button','Import route');
  approve.className = 'primary';
  approve.disabled = true;
  const cancel = element('button','Cancel');
  approve.type = cancel.type = 'button';
  actions.append(approve,cancel);
  dialog.append(heading,instructions,fileLabel,summary,status,actions);
  document.body.append(dialog);

  let snapshot = null, draft = null, plan = null, preparing = false, adding = false, readRevision = 0;
  const isBusy = () => preparing || adding;

  function forgetPreview() {
    if (!map?.getStyle?.()) return;
    for (const layer of [...layers].reverse()) if (map.getLayer(layer.id)) map.removeLayer(layer.id);
    if (map.getSource(sourceId)) map.removeSource(sourceId);
  }

  function paintPreview() {
    if (!draft || !plan || !map?.getStyle?.()) return;
    const data = comparisonImportFeatures(draft.segments,plan);
    const source = map.getSource(sourceId);
    if (source) source.setData(data);
    else {
      map.addSource(sourceId,{type:'geojson',data});
      for (const layer of layers) map.addLayer({...layer,source:sourceId});
    }
  }

  function showOverlay(fit=false) {
    if (!map) return;
    try {
      paintPreview();
      if (!fit || !plan) return;
      const b = largerBox(plan.bounds,plan.routeBounds);
      map.fitBounds([[b[0],b[1]],[b[2],b[3]]],{padding:42,maxZoom:15,duration:350});
    } catch {
      // A new basemap can finish loading after an upload is parsed. Its
      // style.load handler below restores the preview without touching data.
    }
  }

  function selectStudy() {
    const current = getStudy();
    if (!current?.id || !Array.isArray(current.bounds)) throw new Error('Open a prepared study before importing a comparison route.');
    return {...current,bounds:[...current.bounds]};
  }

  function message(text) {status.textContent = text;}

  function setBusy(value) {
    input.disabled = cancel.disabled = value;
    dialog.setAttribute('aria-busy',String(value));
    if (value) approve.disabled = true;
    else approve.disabled = !draft || !plan || plan.status === 'outside';
  }

  function render() {
    summary.replaceChildren();
    approve.disabled = isBusy() || !draft || !plan || plan.status === 'outside';
    approve.textContent = plan?.status === 'partial' ? 'Approve area and import' : 'Import route';
    if (!draft || !plan) return;
    const vertices = draft.segments.reduce((n,x)=>n+x.length,0);
    summary.append(element('h3',draft.name), element('p',vertices.toLocaleString()+' points · '+draft.segments.length+' track segment'+(draft.segments.length===1?'':'s')));
    const source = snapshot.sourceName || 'Current elevation source';
    summary.append(element('p',source+(snapshot.nativeSpacingMetres>0 ? ' · '+snapshot.nativeSpacingMetres+' m native spacing' : '')));
    const legend = element('p','Blue: current area. Purple: imported GPX.');
    if (plan.status === 'partial') legend.textContent += ' Orange dashed: proposed expanded area.';
    summary.append(legend);
    if (plan.status === 'partial') {
      summary.append(element('p','Current area: '+boxLabel(plan.bounds)+'.'),element('p','Proposed area: '+boxLabel(plan.proposedBounds)+'.'));
      const margin = snapshot.marginMetres ?? 1;
      summary.append(element('p','Preparation adds the GPX extent'+(margin>0?' with a '+margin+' m margin':'')+'. Existing terrain remains in place until replacement coverage is ready.'));
      summary.append(element('p',snapshot.preparationNote || 'Available elevation source or resolution may change for the expanded area. Missing terrain will remain unscored.'));
    }
  }

  function updatePlan(next, {fit=false}={}) {
    snapshot = next;
    plan = planComparisonImport(draft.segments,snapshot.bounds,{marginMetres:snapshot.marginMetres ?? 1});
    render();
    showOverlay(fit);
  }

  function clearDraft() {
    readRevision++;
    draft = plan = null;
    input.value = '';
    message('');
    render();
    forgetPreview();
  }

  function close() {
    if (isBusy()) return false;
    clearDraft();
    if (dialog.open) dialog.close();
    snapshot = null;
    return true;
  }

  function open() {
    if (isBusy()) return false;
    try {snapshot = selectStudy();}
    catch (error) {onNotice(error.message,true,true);return false;}
    if (!dialog.open) dialog.show();
    clearDraft();
    input.focus();
    return true;
  }

  input.addEventListener('change',async()=>{
    const file = input.files[0], revision = ++readRevision;
    draft = plan = null;
    render();
    forgetPreview();
    if (!file) {message('');return;}
    try {
      if (file.size > COMPARISON_GPX_MAX_BYTES) throw new Error(GPX_IMPORT_SIZE_ERROR);
      message('Reading GPX…');
      const parsed = parseComparisonGpx(await file.text());
      if (!dialog.open || revision !== readRevision) return;
      const current = selectStudy();
      if (current.id !== snapshot.id) throw new Error('The selected study changed. Close the preview and open Import GPX again.');
      draft = {...parsed,name:parsed.name || file.name.replace(/\.gpx$/i,'').replaceAll('_',' ').slice(0,120) || 'Imported comparison route'};
      updatePlan(current,{fit:true});
      if (plan.status === 'outside') message('This GPX does not intersect the current study. Nothing was imported.');
      else if (plan.status === 'partial') message('Part of this route is outside the study. Review the proposed area before approving.');
      else message('The full route fits within the current study. Review it on the map, then import.');
    } catch(error) {
      if (!dialog.open || revision !== readRevision) return;
      draft = plan = null;
      render();
      forgetPreview();
      message(error.message);
    }
  });

  approve.addEventListener('click',async()=>{
    if (isBusy() || !draft || !plan || plan.status === 'outside') return;
    let phase = 'preview';
    try {
      let current = selectStudy();
      if (current.id !== snapshot.id) throw new Error('The selected study changed. Close the preview and open Import GPX again.');
      if (!sameBounds(current.bounds,snapshot.bounds)) {
        updatePlan(current,{fit:true});
        message(plan.status==='outside' ? 'The GPX no longer intersects the current study.' : 'The study area changed. Check the revised preview and confirm it.');
        return;
      }

      if (plan.status === 'partial') {
        const approvedBounds = [...plan.proposedBounds];
        preparing = true;
        phase = 'preparation';
        setBusy(true);
        message('Preparing the approved area. Existing terrain remains available meanwhile…');
        await prepareBounds(approvedBounds,snapshot);
        current = selectStudy();
        if (current.id !== snapshot.id) throw new Error('Study selection changed while preparing. The route was not added.');
        updatePlan(current);
        if (plan.status !== 'inside') throw new Error('The replacement area does not yet cover the GPX. The route was not added.');
        preparing = false;
      }

      phase = 'import';
      adding = true;
      setBusy(true);
      message('Saving comparison route…');
      await addImported(draft,snapshot);
      adding = false;
      close();
      onNotice('GPX added as a comparison route.',false,true);
    } catch (error) {
      message(error.message || 'Could not finish importing the GPX.');
      if (phase === 'preparation' && plan?.status === 'partial') approve.textContent = 'Retry area preparation';
      if (phase === 'import' && plan?.status === 'inside') approve.textContent = 'Retry import';
    } finally {
      preparing = adding = false;
      setBusy(false);
      if (dialog.open) status.focus();
    }
  });

  cancel.addEventListener('click',close);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  dialog.addEventListener('keydown',event=>{
    if (event.key!=='Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  map?.on?.('style.load',()=>showOverlay());
  return {open,close,dialog};
}
