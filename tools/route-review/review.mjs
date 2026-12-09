import {installBrowserRegionalImagery,supportsBrowserRegional} from './bc-imagery-browser.mjs';
import {createRouteCorridorControls} from './route-corridor-ui.mjs';
import {attachDEMCoverageBrowser} from './dem-coverage-browser.mjs';
import {showCopyValue} from './action-dialog.mjs';
import {createMapOverlays,isBasemap,hillshadeProfile,watchSatelliteSources,withRasterHillshade} from './map-overlays.mjs';
import {sha256Hex} from './asset-checksum.mjs';
import {attachOverlayControls,attachHeatmapControls,attachLayerOpacity} from './overlay-controls.mjs';
import {attachBackroadStatus,BACKROAD_SOURCE} from './backroad-status.mjs';
import {fetchBackroadRoads} from './backroad-routing.mjs';
import {copyIcon} from './copy-icon.mjs';
import {attachSiteTour} from './site-tour.mjs';
import {heatmapInputKey,heatmapProcessingForSource,overlaysFromParams,overlaysToParams} from './heatmap-options.mjs';
import * as maplibregl from './vendor/maplibre-gl.mjs';
import {fetchTrails,heatmapRoadBounds} from './trails.mjs';
import {fetchStreams} from './streams.mjs';
import {loadOptionalIntermittentWater,supportsTidalRouting} from './intermittent-water.mjs';
import {fetchMappedPolygons,supportsMappedPolygons} from './mapped-polygons.mjs';
import {fetchVegetation,supportsVegetationRouting} from './vegetation.mjs';
import {fetchHeatmap,HEATMAP_ZOOM} from './heatmap.mjs';
import {createProcessedHeatmapDisplay} from './processed-heatmap-display.mjs';
import {createAccountAutosave,createAccountProfileRefresh} from './account-autosave.mjs';
import {attachSavedPlaces} from './saved-places.mjs';
import {activateProjectForOpenedItem,attachAccountNavigation,listenRoutingProfilesChanged} from './account-nav.mjs';
import {createGuestProjectsStore,GUEST_TERRAIN_CACHE_BYTES} from './guest-projects.mjs';
import { reviewPath } from './urls.mjs';
import {createStudyCacheTracker,studyCacheFetch} from './study-cache.mjs';
import { attachMapSearch, createPlaceSearch } from './map-search.mjs';
import { createStateSelector, basemapOverlaySettings, basemapDisplayOverlays, basemapCopyLabel, basemapRasterExportURL, basemapRasterPreviewURL, liveBasemapId, isCopyOnlyBasemap, vectorHillshadeCopyProfile, glo30HillshadeCopyURL, mapterhornHillshadeCopyURL, regionalTileURL, attachRegionalTileRefresh, applyBasemapRegionView, basemapSourceLabel } from './preview.mjs';
import { rasterPreviewStyle,splitRasterLabels } from './raster-preview.mjs';
import { createStudyMap, composeDraftStyle, composeReviewStyle, syncStudyContours, PICK_CURSOR, studyMapProvider, studyBasemapProvider, downloadChunkLayers, studyEndpointFeatures } from './study-map.mjs';
import { reviewId, elevationSampler, routeStats, emptyReview, validateReview, routeGpx, fixedComparisonGpx, MAX_POINTS, recordingDistances, indexAtDistance, recordingParts, selectedGpx, restoreGeometryKeepingNotes, isEndpointCase, sourceResolution, contourIntervals, visibleContourInterval, sectionEndpoints, sectionLegs, straightLegModes, pruneStraightLegs, setStraightLeg, waypointName, normalizeWaypointNames } from './core.mjs';
import { routeSearchProgress } from './attempts.mjs';
import {createMultiAttemptQueue} from './multi-attempts.mjs';
import {createMultiRouteScoring} from './multi-route-scoring.mjs';
import {addRoute,setRoutePoint,insertRouteStop,breakRoutePointLink,validateRouteSet} from './multi-route.mjs';
import {synchronizeComparison,materializeComputedSection,writeComparisonToLegacy} from './study-comparison-state.mjs';
import {createStudyComparisonPanel} from './study-comparison-panel.mjs';
import {attachComparisonImport} from './comparison-import-ui.mjs';
import { createRecordedScoreQueue } from './recorded-score.mjs';
import { routeAttemptFeatures, routeProfileRanges, routeAnchorMessage, routeWarningMessages, blockedRouteRanges, ROUTE_COLORS, OVERRIDE_COLOR, PENDING_ROUTE_COLOR, ENDPOINT_COLOR, GPX_SECTION_COLOR } from './route-display.mjs';
import {createPendingRouteAnimation,createBlockedRouteAnimation} from './pending-route.mjs';
import { SLOPE_LIMIT, routingSettings, routeGridPlan } from './routing-config.mjs';
import {renderCostRows,createCostComparison,comparisonRouteResult} from './cost-breakdown.mjs';
import { ROUTING_MODES, routingMode, withRoutingMode, routingOverlaySettings, visibleRoutingHeatmap, routingPreferenceData, routingTrailRequest, routingEvidenceRequests } from './routing-mode.mjs';
import { PROFILE_STORAGE_KEY, PROFILE_EXPORT_TYPE, validateRoutingProfiles, saveRoutingProfile, mergeRoutingProfiles, routingProfileExport, readRoutingProfileExport } from './routing-profiles.mjs';
import { findRecordedSummits, applySummitWaypoints, removeRequiredWaypoint } from './summits.mjs';
import { recordedProfile, routeAttemptProfile, createElevationChart } from './profile.mjs';
import { alignProfiles, profileWithAnchors } from './profile-alignment.mjs';
import { createStudyEditor, confirmStudyAction, draftRoutingStudyGroups, initialRoutingStudy, parseStudyCoordinate, studyProgress, waitForStudyLoadingPaint } from './studies.mjs';
import { editableStudyArea } from './study-draft.mjs';
import { displayedStudyBounds, studyBoundsFeature } from './study-bounds.mjs';
import { caseAssetBase, caseDataKey, coverageRequest, coveragePlan, coverageMessage, createCoverageCoordinator } from './coverage.mjs';
import { snapWaypointToGpx, freeWaypoint, normalizeWaypointModes, waypointIsSnapped, smartWaypointIndex, waypointFeatures, previewWaypointMove, acceptWaypointDrop, waypointPositionChanged } from './waypoints.mjs';
import {createStudyContext,setStudyStyle} from './study-context.mjs';
import {attachSidebarTabs} from './sidebar.mjs';
import {createWaypointReorder,reorderWaypoints} from './waypoint-reorder.mjs';
import {attachMapShell,COMPACT_MAP_QUERY} from './map-shell.mjs';
import {collapsedAttributionControl} from './map-attribution.mjs';
import {attachMapToolbar} from './map-toolbar.mjs';
import {navigationCamera,attachMapNavigation,attachShiftScrollPan} from './map-navigation.mjs';
import {createFindMyLocationControl,createStartupMapLocation} from './startup-map-location.mjs';
import {attachMapCoordinates,setCoordinateReadout} from '../map-coordinates.mjs';
import {createSatelliteCursor} from '../satellite-environment.mjs';
import {installMapterhornSmoothing,attachMapTerrain} from '../map-terrain.mjs';
import {createGlobeControl} from '../map-globe.mjs';
import {attachRoutingLayout,attachRoutingFooter,routingFitPadding} from './routing-layout.mjs';
import {routingDisplaySettings} from './display-settings.mjs';
import {createRoutingEvidenceDisplay,evidenceDisplaySettings,renderRoutingEvidenceKey} from './routing-evidence-display.mjs';
import {createRoutingConsiderations,excludeUnavailableConsiderations} from './routing-considerations.mjs';
import {loadCopernicusInput,releaseCopernicusInput,satelliteRoutingEnabled,copernicusInputSettings} from './routing-input.mjs';

import {validStudyGpx} from './study-gpx.mjs';
import {createPortableStudy,portableStudyRequest,PORTABLE_STUDY_TYPE,MAX_PORTABLE_STUDY_BYTES,MAX_PORTABLE_REVIEW_BYTES} from './portable-study.mjs';

const $ = id => document.getElementById(id);
const costComparison=createCostComparison($('route-cost-chart'),{onChange:()=>renderAttempts()});
const sidebarTabs=attachSidebarTabs();
const empty = () => ({ type: 'FeatureCollection', features: [] });
const feature = (geometry, properties = {}) => ({ type: 'Feature', geometry, properties });
const line = (coordinates, properties) => feature({ type: 'LineString', coordinates }, properties);
const font = ['Open Sans Regular,Arial Unicode MS Regular'];
const state = { manifest: null, review: null, c: null, data: null, selected: 'recorded', drawing: false, picking: null, interval: 'auto', generation: 0, ready: false, histories: new Map() };
let contourPreferences=routingDisplaySettings().contours;
let considerationControls,routingEvidence;
let evidenceDisplay=evidenceDisplaySettings();
try{evidenceDisplay=evidenceDisplaySettings(JSON.parse(localStorage.getItem('qtopo-routing-evidence-display')));}catch{}
const waypointReorder=createWaypointReorder({container:$('waypoint-list'),scrollContainer:$('sidebar-content'),
  onReorder:reorderRequiredWaypoint,announce:message=>{$('waypoint-reorder-status').textContent=message;}});
const cache = new Map();
const deletedStudyIds=new Set();
const baseStyles=new Map();
let storageKey, map, noticeTimer, drag, exportUrl, suppressClick = false, coverageAssessment, attemptedCoverageKey,pendingRouteAnimation,blockedRouteAnimation,applicationNavigation,sharedMapExtras,studyCacheTracker;
let savedPlaces;
const guestLoadedDemos=new Set(),guestBaselines=new Map(),guestStudyState=new Map();
const isGuestRouting=()=>state.manifest?.application?.qtopo===true&&!accountUser;
function guestStudyVersion(){return JSON.stringify([currentEntry(),state.review.routing,state.selected]);}
function trackGuestStudy(force=false,rename){
  if(!isGuestRouting()||!state.ready||!state.c||state.applicationMode!=='routing'||studyEditor.previewing||!savedPlaces?.canSaveGuest())return false;
  const id=state.c.id,encoded=guestStudyVersion(),previous=guestStudyState.get(id),baseline=guestBaselines.get(id);
  if(!force&&(previous?.encoded||baseline)===encoded)return true;
  try{
    // Includes the stable snapshot, the editable route graph, and retained undo states.
    const history=[...state.histories.get(id)||[],...state.redoHistories?.get(id)||[]];
    const bytes=8*(encoded.length+(baseline?.length||0)+history.reduce((n,item)=>n+JSON.stringify(item).length,0));
    const name=rename||previous?.name||state.c.title;
    savedPlaces.updateGuestStudy(id,name,bytes);
    guestStudyState.set(id,{encoded,name});
    if(!previous)syncStudyRename();
    return true;
  }catch(error){
    const last=previous?.encoded||baseline;
    if(last){
      const [entry,routing,selected]=JSON.parse(last);
      state.review.cases[id]=entry;state.review.routing=routing;state.selected=selected;
      state.drawing=alternative()?.draft??false;state.histories.delete(id);state.redoHistories?.delete(id);
      queueMicrotask(()=>{if(state.ready&&state.c?.id===id){renderWeightControls();updateAttempts();renderRoutes();}});
    }
    notice(error.message,true,true);return false;
  }
}
async function openGuestStudy(id){
  if(!guestStudyState.has(id))throw new Error('This temporary study no longer exists.');
  await applicationNavigation.navigate('routing',{newStudy:false});
  if(studyEditor.previewing)await studyEditor.close({restore:false});
  if(!state.ready||state.c?.id!==id)await selectCase(id);
}
function clearGuestRouting(expired=false){
  const previous=state.c?.id;
  // Repainting controls can call save() while applying available settings.
  // Mark the route unready before it can re-register the discarded draft.
  state.ready=false;
  guestLoadedDemos.clear();guestBaselines.clear();guestStudyState.clear();
  state.histories.clear();state.redoHistories?.clear();
  pendingStudyExports.clear();state.review=emptyReview(state.manifest);
  renderRoutingProfiles();renderWeightControls();
  if(expired){
    for(const data of cache.values()){releaseCopernicusInput(data);URL.revokeObjectURL(data.shade);}
    cache.clear();
    if(overlayControls)processedHeatmap?.update(overlayControls.value,{});
    if(exportUrl){URL.revokeObjectURL(exportUrl);exportUrl=null;}
    $('export-content').value='';$('import-content').value='';
    if(studyEditor.previewing)void studyEditor.close({restore:false});
    if(previous||state.applicationMode==='routing')void showEmptyStudy();
  }else if(previous&&state.applicationMode==='routing')void selectCase(previous,{preserveCamera:true});
  else if(previous)void showEmptyStudy();
}
let overlays,backroads,overlayControls,routingHeatmapControls,overlayCatalog,overlayCatalogFailed=false,environmentSelectionKey,environmentDateFormKey,overlayGeneration=0,reliefUpdates,processedHeatmap,satelliteCatalogWatcher;
const layerOpacities={},originalOpacities=new Map();
let studyMap,studyContextView,demCoverageBrowser,draftCoverageProvider='',draftReturnReady=false,draftReturnId,draftReturnTab,stateSelector,routingLayout;
let manifestRefresh=Promise.resolve();
const modeHiddenLayers=new Map();
const routingModeSources=new Set(['water','boundary','recorded','gaps','sections','attempts','attempts-pending','attempts-provisional','route-corridor','corridor-downloads','overrides','waypoints','alternatives','vertices','ends']);
let layerSyncFrame;
const mapShell=attachMapShell({panel:'#map-panel',toggle:'#map-panel-toggle',fullscreen:'#map-fullscreen-toggle',
  storageKey:'qtopo-routing-panel',onResize:()=>map?.resize(),onChange:()=>routingLayout?.syncFullscreen()});
const mapToolbar=attachMapToolbar($('map-toolbar'));
routingLayout=attachRoutingLayout({shell:mapShell,panel:$('map-panel'),
  profile:$('elevation-panel'),profileToggle:$('elevation-panel-toggle'),media:matchMedia(COMPACT_MAP_QUERY),onResize:()=>map?.resize()});
const coverage=createCoverageCoordinator({
  prepare:request=>{if(state.c?.publicDemo)throw new Error('Save a private copy before expanding this demo’s terrain.');if(state.c?.id===foreignStudyCaseId)throw new Error('This is a preview. Prepare terrain from Administration.');return studyEditor.prepareCoverage(request);},retry:id=>studyEditor.retryCoverage(id),
  onReady:job=>refreshManifest(job),
  onChange:()=>{if(state.ready){updateAttempts();renderAttemptGeometry();renderAttempts();}},
});
const askStudyAction=options=>confirmStudyAction($('study-confirmation'),options);
const studyEditor=createStudyEditor({onReady:openPreparedStudy,
  confirmDelete:message=>askStudyAction({title:'Delete study?',message,action:'Delete study',danger:true}),
  confirmRefresh:message=>askStudyAction({title:'Refresh basemap tiles?',message,action:'Refresh tiles'}),
  onCoverageJobs:jobs=>{renderDisplayProgress(jobs);return coverage.observe(jobs);},onCoverageReady:job=>coverage.refresh(job),onLibraryChange:refreshLibrary,onDelete:removeStudyFromBrowser,onEditArea:editStudyArea,
  onDraftStart:beginStudyDraft,onPreparation:renderStudyPreparation,onDraftEnd:endStudyDraft,
  onDraftChange:(points,options)=>studyMap?.update(points,options),onTerrainCoverage:provider=>{draftCoverageProvider=provider||'';studyMap?.setCoverageAboveMask(!!draftCoverageProvider);demCoverageBrowser?.sync();},
});
function syncApplicationLayers() {
  studyCacheTracker?.sync();
  if(!map)return;
  const mapMode=state.applicationMode==='map',draft=studyEditor.previewing;
  // Use the live layer index instead of serializing all GeoJSON sources each
  // time the draft adds a layer or the canvas emits styledata.
  for(const id of map.getLayersOrder()) {
    const layer=map.getLayer(id);
    if(!layer)continue;
    const drafting=['study-draft','study-bounds','study-downloads'].includes(layer.source);
    const routing=routingModeSources.has(layer.source)||layer.id.startsWith('routing-evidence-');
    const terrain=['relief','contours','contour-labels'].includes(layer.id);
    if(!drafting&&!routing&&!terrain)continue;
    const areaPin=draft&&studyEditor.editingArea&&['waypoints','ends'].includes(layer.source);
    const hide=drafting?mapMode||!draft:mapMode||!areaPin&&(draft||!state.ready);
    const visibility=map.getLayoutProperty(layer.id,'visibility')||'visible';
    if(hide){if(!modeHiddenLayers.has(layer.id))modeHiddenLayers.set(layer.id,visibility);if(visibility!=='none')map.setLayoutProperty(layer.id,'visibility','none');}
    else if(modeHiddenLayers.has(layer.id)){const previous=modeHiddenLayers.get(layer.id);modeHiddenLayers.delete(layer.id);if(visibility!==previous)map.setLayoutProperty(layer.id,'visibility',previous);}
  }
}
function syncApplicationControls() {
  const mapMode=state.applicationMode==='map';
  document.body.classList.toggle('map-view',mapMode);
  if(mapMode){state.emptyStudyShown=false;document.body.classList.remove('creating-study','empty-study','preparing-study');}
  $('map-panel').setAttribute('aria-label',mapMode?'Map controls':'Terrain and route controls');
  if(mapMode){sidebarTabs.select('layers',{persist:false});document.title='QTopo · Maps';map?.doubleClickZoom.enable();}
  else {document.title=state.ready&&state.c?`${state.c.title} · Bushbash review`:'QTopo · Routing';map?.doubleClickZoom.disable();}
  if((mapMode||studyEditor.previewing||!state.ready)&&map?.getStyle()?.layers)syncStudyContours(map,false);
  syncStudyLoadingMap();
  overlayControls?.setStudyMode?.(!mapMode);
  sharedMapExtras?.setEnabled(mapMode);
  syncApplicationLayers();
  if(map)readout(map.getCenter());
  for(const button of $('map-view-modes').children)button.setAttribute('aria-pressed',String(button.dataset.value===(routingBasemapProvider().type==='raster'?'raster':state.mapView)));
}
async function setApplicationMode(mode,{newStudy=false}={}) {
  if(!['map','routing'].includes(mode))throw new Error('Unknown map view');
  const enteringRouting=mode==='routing'&&state.applicationMode!=='routing';
  if(mode==='map'&&state.applicationMode!=='map')state.routingTab=sidebarTabs.active;
  state.applicationMode=mode;
  document.body.classList.toggle('map-view',mode==='map');
  applyBasemapRegionView(map,mode==='map'?routingBasemapProvider():null);
  if(mode==='map') {
    state.newStudyFromMap=false;state.picking=null;state.drawing=false;map.getCanvas().style.cursor='';
    if(studyEditor.previewing)await studyEditor.close({restore:false});
    studyMap?.setOutside(null,false);studyContextView?.clear();
    for(const marker of profileMarkers)marker.remove();profileMarkers.length=0;
    pendingRouteAnimation?.setPending(false);
  } else if(newStudy||!state.ready) {
    state.newStudyFromMap=true;
    if(studyEditor.previewing)await studyEditor.close({restore:false});
    if(studyMap)studyEditor.open();
    const url=new URL(location.href);url.searchParams.delete('new');history.replaceState(history.state,'',url.pathname+url.search+url.hash);
  } else {
    if(state.routingTab)sidebarTabs.select(state.routingTab,{persist:false});
    applyLayers();renderRoutes();
  }
  syncApplicationControls();
  if(enteringRouting){routingLayout.openProfile();if(state.ready)updateAttempts();}
  void applyMapOverlays();
}
function adoptMapProfiles(profiles) {
  if(!overlayCatalog)return;
  const selected=$('routing-basemap').value,provider=routingBasemapProvider().id;
  const revision=profile=>JSON.stringify([['auto','nsw'].includes(provider)?profile?.contourRevision:null,
    profile?.raster,profile?.rasterNoHillshade,profile?.rasterNoHillshadeProvider,
    Object.entries(profile?.relief||{}).filter(([id])=>provider==='auto'||id===provider).map(([id,value])=>[id,value.revision])]);
  const previous=revision(overlayCatalog.profiles.find(profile=>profile.id===selected));
  overlayCatalog.profiles=profiles;
  $('routing-basemap').replaceChildren(...profiles.filter(profile=>isBasemap(profile)&&!isCopyOnlyBasemap(profile)&&(!profile.hidden||profile.id===selected)).map(profile=>new Option(profile.name,profile.id)));
  $('routing-basemap').value=profiles.some(profile=>profile.id===selected)?selected:'default';renderBasemapCopyButtons();
  if(state.applicationMode==='map'&&previous!==revision(profiles.find(profile=>profile.id===selected))) {
    baseStyles.delete(`${selected}/${provider}`);void $('routing-basemap').onchange();
  } else void applyMapOverlays();
}
function rememberMapDisplay() {
  const url=new URL(location.href);
  url.searchParams.set('provider',$('routing-map-source').value||'auto');url.searchParams.set('profile',$('routing-basemap').value||'default');
  url.searchParams.set('mode',state.mapView||'vector');overlaysToParams(url.searchParams,overlayControls.value);
  history.replaceState(history.state,'',url.pathname+url.search+url.hash);sharedMapExtras?.sync();
}
async function openPreparedStudy(id) {
    const generation=state.generation;
    await refreshManifest();
    if(generation!==state.generation||deletedStudyIds.has(id))return;
    state.newStudyFromMap=false;$('case-select').value=id;await selectCase(id);
    if(state.ready&&state.c?.id===id)queueStudySave(true);
}
async function beginStudyDraft({replacing=false}={}) {
    demCoverageBrowser?.sync();
    state.emptyStudyShown=false;
    if(!replacing){draftReturnReady=state.ready;draftReturnId=$('case-select').value;draftReturnTab=sidebarTabs.active;}
    routingLayout.openControls();
    studyContextView?.clear();renderStudyLoading();
    const generation=++state.generation;abort?.abort();state.assetRefresh=null;
    state.ready=false;state.drawing=false;state.picking=null;coverage.deactivate();attempts.reset();recordedScores.reset();
    processedHeatmap?.update(overlayControls.value,{});
    document.body.classList.add('creating-study');notice('');
    for(const marker of profileMarkers)marker.remove();profileMarkers.length=0;
    const integrated=!!state.manifest.application?.qtopo;
    await studyMap.begin(integrated,{preserveMap:integrated,replacing});
    if(generation===state.generation)syncApplicationLayers();
}
async function endStudyDraft({preparing=false,restore=true,cancelled=false,replacing=false}={}) {
    if(!replacing)demCoverageBrowser?.sync();
    if(replacing){
      document.body.classList.remove('preparing-study');
      await studyMap.end({restore:false});
      return;
    }
    if(cancelled&&state.newStudyFromMap){await studyMap.end({restore:false});await applicationNavigation.navigate('map');return;}
    if(preparing)state.newStudyFromMap=false;
    const generation=state.generation;
    document.body.classList.toggle('preparing-study',preparing);
    if(preparing){studyMap.freeze();sidebarTabs.select('layers',{persist:false});document.body.classList.remove('creating-study');$('empty-studies').hidden=true;$('readout').textContent='Preparing terrain for this route…';return;}
    await studyMap.end({restore,isCurrent:()=>generation===state.generation});
    if(generation!==state.generation)return;
    document.body.classList.remove('creating-study');state.ready=restore&&draftReturnReady;
    if(draftReturnTab)sidebarTabs.select(draftReturnTab,{persist:false});
    if(state.c&&visibleCases().some(c=>c.id===state.c.id)&&state.ready){applyLayers();updateAttempts();renderRoutes();}
    if(restore)await refreshLibrary({preferredId:!draftReturnReady?draftReturnId:undefined});
}
function renderStudyPreparation(job) {
    const previous=state.preparingStudy;
    state.preparingStudy=document.body.classList.contains('preparing-study')?job:null;
    if(previous?.id!==state.preparingStudy?.id||previous?.title!==state.preparingStudy?.title)renderCaseOptions();
    const overlay=$('study-preparation');overlay.hidden=!job;
    if(!job){studyMap?.progress({chunks:[]});return;}
    studyMap?.progress(job);
    const progress=studyProgress(job),failed=job.state==='error',ended=failed||job.state==='cancelled';
    const cancel=$('preparation-cancel'),edit=$('preparation-edit'),dismiss=$('preparation-dismiss'),message=$('preparation-action-error');
    cancel.hidden=!['queued','running'].includes(job.state)||['request','loading','display'].includes(job.phase)||job.routingReady===true;
    edit.hidden=!ended||job.routingReady===true||!state.preparingStudy;
    dismiss.hidden=!ended;
    $('preparation-chunk-key').hidden=ended||!job.chunks?.length;
    if(previous?.id!==job.id){message.hidden=true;message.textContent='';}
    const action=(button,run)=>{button.onclick=async()=>{
      button.disabled=true;message.hidden=true;
      try{await run();}
      catch(error){if(state.preparingStudy?.id===job.id){message.textContent=error.message;message.hidden=false;}}
      finally{button.disabled=false;}
    };};
    action(cancel,()=>studyEditor.cancelPreparation(job.id));
    action(edit,()=>studyEditor.editPreparation(job.id));
    action(dismiss,()=>studyEditor.close());
    if(ended)$('readout').textContent=failed?'Terrain preparation failed.':'Terrain preparation cancelled.';
    $('preparation-title').textContent=(job.title||'Study')+(failed?' · Preparation failed':'');
    $('preparation-stage').textContent=progress.label;
    $('preparation-detail').textContent=progress.detail;
    overlay.classList.toggle('failed',failed);
    $('preparation-spinner').hidden=ended;
    const bar=$('preparation-progress');bar.hidden=ended;
    if(progress.percent===null)bar.removeAttribute('value');else bar.value=progress.percent;
}
function forgetStudy(id) {
  costComparison.forget(id);
  if(state.review?.cases)delete state.review.cases[id];
  state.histories.delete(id);
  for(const [key,data]of cache)if(key.startsWith(`${id}@`)){cache.delete(key);releaseCopernicusInput(data);if(data.shade)URL.revokeObjectURL(data.shade);}
  try {
    localStorage.removeItem(`qtopo-study-context:${id}`);
    if(localStorage.getItem('qtopo-review-last-case')===id)localStorage.removeItem('qtopo-review-last-case');
  }catch{/* Optional browser context must not prevent deletion. */}
  if(draftReturnId===id){draftReturnId=undefined;draftReturnReady=false;}
  if(state.c?.id===id) {
    state.ready=false;state.generation++;state.assetRefresh=null;abort?.abort();coverage.deactivate();attempts.reset();recordedScores.reset();waypointReorder.cancel('');
    state.c=null;state.data=null;state.selected='recorded';state.drawing=false;state.picking=null;
    processedHeatmap?.update(overlayControls.value,{});
    studyContextView?.clear();$('route-status').hidden=true;
    for(const marker of profileMarkers)marker.remove();profileMarkers.length=0;
  }
}
function applyStudyDeletions(manifest) {
  for(const id of manifest.deletedCaseIds||[])if(!deletedStudyIds.has(id)){
    deletedStudyIds.add(id);forgetStudy(id);
    for(const [demo,item] of demoCopies)if(item.caseId===id)demoCopies.delete(demo);
  }
  const previousUnavailable=new Set(state.manifest?.unavailableCaseIds||[]);
  for(const id of manifest.unavailableCaseIds||[])if(!previousUnavailable.has(id)&&!deletedStudyIds.has(id))forgetStudy(id);
  return {...manifest,cases:manifest.cases.filter(c=>!deletedStudyIds.has(c.id)),deletedCaseIds:[...deletedStudyIds]};
}
function removeStudyFromBrowser(id) {
  const selected=state.c?.id===id;
  state.manifest=applyStudyDeletions({...state.manifest,deletedCaseIds:[...(state.manifest.deletedCaseIds||[]),id]});
  if(selected&&state.applicationMode==='routing'&&!studyEditor.previewing){
    // Clear the study while retaining the already loaded basemap.
    showEmptyStudy({retainBasemap:true,alreadyCleared:true});
  }else renderCaseOptions();
  saveDeletedReviewWhenIdle();
}
function saveDeletedReviewWhenIdle() {
  const key=storageKey;
  if(state.deletedReviewSave&&state.deletedReviewSave.key===key)return;
  const pending={key};state.deletedReviewSave=pending;
  const persist=()=>{
    if(state.deletedReviewSave!==pending)return;
    delete state.deletedReviewSave;
    if(storageKey===key)save();
  };
  if(typeof globalThis.requestIdleCallback==='function')globalThis.requestIdleCallback(persist,{timeout:350});
  else globalThis.setTimeout(persist,0);
}
function visibleCases() {return state.manifest.cases;}
function renderCaseOptions() {
  const cases=visibleCases(),preparing=state.preparingStudy;
  const current=!state.newStudyFromMap&&cases.some(c=>c.id===state.c?.id)?state.c.id:'';
  const option=(value,label,disabled=false)=>Object.assign(document.createElement('option'),{value,textContent:label,disabled});
  const options=()=>[option('','Choose an existing study',true),...cases.map(c=>option(c.id,studyDisplayName(c)))];
  const categories=state.manifest?.studyPicker;
  const groups=categories?draftRoutingStudyGroups(cases,categories,id=>accountStudies.get(id)?.name):null;
  const groupedOptions=groups=>[option('','Choose an existing study',true),...groups.map(({label,studies})=>{
    const group=document.createElement('optgroup');
    group.label=label;group.append(...studies.map(c=>option(c.id,c.title)));return group;
  })];
  const picker=$('case-select');
  if(groups){
    const readyIds=new Set(cases.map(c=>c.id));
    const readyGroups=groups.map(group=>({...group,studies:group.studies.filter(study=>readyIds.has(study.id))}))
      .filter(group=>group.studies.length);
    const readyOptions=groupedOptions(readyGroups);
    if(current&&!readyGroups.some(group=>group.studies.some(study=>study.id===current)))readyOptions.push(option(current,studyDisplayName(state.c)));
    picker.replaceChildren(...readyOptions);
  }else picker.replaceChildren(...options());
  if(preparing)picker.append(option(`preparing:${preparing.id}`,preparing.title||'New study',true));
  picker.value=preparing?`preparing:${preparing.id}`:current;
  if(current&&!preparing&&picker.selectedOptions?.[0])picker.selectedOptions[0].textContent=studyDisplayName(state.c);
  const draft=$('draft-case-select');
  draft.replaceChildren(...(groups?groupedOptions(groups):options()));
  draft.value='';$('draft-study-picker').hidden=!(groups?groups.length:cases.length);
  syncStudyRename();
  picker.disabled=!cases.length;$('delete-study').disabled=!current||!!preparing||current===foreignStudyCaseId||!!state.c?.publicDemo;$('edit-study-area').disabled=!current||!!preparing||current===foreignStudyCaseId||!!state.c?.publicDemo;
}
async function switchStudy(id) {
  accountAutosave.flush();
  if(!visibleCases().some(c=>c.id===id)){
    const released=state.manifest?.studyPicker?.releasedStudies?.find(c=>c.id===id);
    if(!released||!accountUser)return;
    $('draft-case-select').value='';
    const title=accountStudies.get(id)?.name||released.title;
    if(!await askStudyAction({title:'Prepare terrain?',message:`Download terrain for “${title}” and open the study.`,action:'Prepare terrain'}))return;
    await studyEditor.resume(async()=>{const {study}=await accountWrite('study-storage/rebuild',{caseId:id});return study;});
    return;
  }
  state.newStudyFromMap=false;
  await studyEditor.close({restore:false});
  $('case-select').value=id;
  await selectCase(id);
}
async function editStudyArea(id=$('case-select').value) {
  if(state.manifest.cases.some(c=>c.id===id&&c.publicDemo))return notice('Save a private copy before editing this demo’s terrain.',true);
  if(id===foreignStudyCaseId)return notice('This is a preview. Manage terrain from Administration.',true);
  if(studyEditor.active)return notice('Finish or cancel the current draft before editing another terrain area.',true);
  if(studyEditor.previewing)await studyEditor.close();
  if(!state.ready||state.c?.id!==id)await selectCase(id);
  if(!state.ready||state.c?.id!==id)return notice('Wait for this study to load before editing its terrain area.',true);
  await studyEditor.openArea(editableStudyArea(state.c,currentEntry().segments,state.data.recording,section()?.id,
    (sectionId,edits,endpoints)=>applyAreaPointEdits(id,sectionId,edits,endpoints)));
}
function applyAreaPointEdits(caseId,sectionId,edits,endpoints) {
  if(!state.ready||state.c?.id!==caseId||state.applicationMode!=='routing')return;
  const target=currentEntry().segments.find(s=>s.id===sectionId);
  if(!target||!endpoints&&!target.waypoints.some(w=>waypointPositionChanged(w,edits.get(w.id))))return;
  checkpoint();
  if(endpoints)target.endpoints=endpoints;
  target.waypoints=target.waypoints.map(w=>edits.has(w.id)?{...edits.get(w.id),name:w.name}:w);
  changed();
}
async function finishWaypointDrag(movement) {
  if(state.applicationMode!=='routing'||!state.ready||state.generation!==movement.generation||state.c?.id!==movement.caseId)return;
  const target=section(),original=target?.waypoints.find(w=>w.id===movement.waypointId);
  if(target?.id!==movement.sectionId||!original)return;
  const accepted=await acceptWaypointDrop(original,movement.next,displayedStudyBounds(state.c),()=>approveTerrainExpansion('waypoint'));
  if(state.generation!==movement.generation||state.c?.id!==movement.caseId||state.applicationMode!=='routing'||!state.ready||section()?.id!==target.id)return;
  const current=section();
  const waypoint=current.waypoints.find(w=>w.id===movement.waypointId);
  if(!accepted||!waypoint||waypointPositionChanged(original,waypoint)){renderGeometry();return;}
  checkpoint();
  current.waypoints=current.waypoints.map(w=>w.id===original.id?{...movement.next,name:w.name}:w);
  changed();
}
function showEmptyStudy({initialMap,retainBasemap=false,alreadyCleared=false}={}) {
  routeCorridor.clear();
  if(!alreadyCleared){
    studyContextView?.clear();
    state.generation++;abort?.abort();coverage.deactivate();attempts.reset();recordedScores.reset();
    state.ready=false;state.c=null;state.data=null;state.drawing=false;state.picking=null;
    for(const marker of profileMarkers)marker.remove();profileMarkers.length=0;
  }
  renderStudyLoading();$('route-status').hidden=true;
  studyMap?.setOutside(null,false);
  state.emptyStudyShown=state.applicationMode!=='map';
  document.body.classList.toggle('empty-study',state.emptyStudyShown);$('empty-studies').hidden=false;
  renderCaseOptions();renderEmptyStudyMessage();
  $('case-detail').textContent='';
  if(retainBasemap){
    document.title='QTopo · Routing';
    syncApplicationLayers();
    syncStudyContours(map,false);
    return;
  }
  if(initialMap){readout(map.getCenter());if(initialMap.error)notice(initialMap.error,true);return;}
  const generation=state.generation,selection=overlayGeneration;
  map.setStyle(composeDraftStyle(null,map.getStyle()),{diff:true});notice('');
  const center=map.getCenter();
  return loadBasemap([center.lng,center.lat]).then(base=>{if(generation===state.generation&&selection===overlayGeneration&&!studyEditor.previewing)map.setStyle(composeDraftStyle(base,map.getStyle()),{diff:true});}).catch(error=>{if(generation===state.generation&&selection===overlayGeneration)notice(error.message,true);});
}
async function refreshLibrary({preferredId}={}) {
  try{await refreshManifest();}
  finally {
    if(!studyEditor.previewing&&!state.newStudyFromMap&&state.applicationMode!=='map') {
      const cases=visibleCases();
      if(preferredId&&cases.some(c=>c.id===preferredId)){$('case-select').value=preferredId;await selectCase(preferredId);}
      else if(!cases.some(c=>c.id===state.c?.id)){
        // The integrated map never opens a study without an explicit choice.
        if(cases.length&&!state.manifest?.application?.qtopo){$('case-select').value=cases[0].id;await selectCase(cases[0].id);}
        else if(state.emptyStudyShown&&!state.c)renderEmptyStudyMessage();
        else await showEmptyStudy({retainBasemap:!!state.manifest?.application?.qtopo});
      }
    }
  }
}
function renderEmptyStudyMessage() {
  const hasStudies=visibleCases().length>0;
  $('empty-studies').textContent=hasStudies?'Choose a study or create a new route.':'No studies yet. Create a new route to begin.';
  $('readout').textContent=hasStudies?'Choose an existing study, or create a route.':'Find a place, then create a route.';
}
const attemptStats = new WeakMap();
const profileMarkers=[];
const elevationChart=createElevationChart({svg:$('profile'),legend:$('profile-legend'),note:$('profile-note'),readout:$('profile-readout'),onHover:values=>{
  for(const marker of profileMarkers)marker.remove();profileMarkers.length=0;
  if(!state.ready||!map)return;
  for(const value of values){const element=document.createElement('div');element.className='profile-map-marker';element.style.background=value.color;profileMarkers.push(new maplibregl.Marker({element}).setLngLat(value.point.coordinate.slice(0,2)).addTo(map));}
}});
const recordedScores=createRecordedScoreQueue({
  makeWorker:()=>new Worker(new URL('./recorded-score-worker.mjs',import.meta.url),{type:'module'}),
  onUpdate:()=>{if(state.ready)renderAttempts();},
});
const fixedScores=createMultiRouteScoring({
  makeWorker:()=>new Worker(new URL('./multi-route-scoring.mjs',import.meta.url),{type:'module'}),
  onUpdate:()=>{if(state.ready)renderStudyComparison();},
});
const attempts = createMultiAttemptQueue({
  makeWorker: () => new Worker(new URL('./routing-worker.mjs', import.meta.url), {type:'module'}),
  onUpdate: () => { if(state.ready) {
    if(!drag&&currentEntry().segments.some(s=>attempts.result(s.id)?.status==='outside-coverage'))updateAttempts();
    queueComparisonScores();renderAttemptGeometry();renderAttempts();
    if(captureStudyExport())queueStudySave();
  } else renderAttemptGeometry(); },
});

function setLiveSearchPreview() {
  attempts.setSearchPreview(true);
}

function updateAttempts(retry = false) {
  if (!state.ready||drag) return;
  if(enforceRoutingAvailability())renderWeightControls();
  if(state.assetRefresh){attempts.reset();recordedScores.reset();fixedScores.reset();return;}
  const key=`${caseDataKey(state.c)}:${JSON.stringify([displayedStudyBounds(state.c),coverageRequest(state.c,currentEntry().segments)])}`;
  if(coverageAssessment?.cacheKey!==key)coverageAssessment={...coveragePlan(state.c,currentEntry().segments,state.data),cacheKey:key};
  if(attemptedCoverageKey===key&&currentEntry().segments.some(s=>attempts.result(s.id)?.status==='outside-coverage')) {
    coverageAssessment.outsideAttempt=true;coverageAssessment.needs=true;
  }
  state.coverage=coverage.update(coverageAssessment,{retry});
  if(state.coverage){attempts.reset();recordedScores.reset();fixedScores.reset();attemptedCoverageKey=null;renderAttemptGeometry();return;}
  attemptedCoverageKey=key;
  const selectedReady=loadRoutePreferences();
  const inputs={caseId:state.c.id,dataKey:routingDataIdentity(state.c),water:state.data.water,grid:state.c.grid,buffer:state.data.buffer,settings:state.review.routing};
  if(state.data.recording&&selectedReady)recordedScores.update({...inputs,...profileInputs(state.review.routing),recording:state.data.recording,sections:currentEntry().segments},retry);
  queueComparisonScores();
  const combined=[recordedScores.memoryReservation(),fixedScores.memoryReservation()].filter(r=>r?.active);
  const memoryReservation=combined.length?{id:combined.map(x=>x.id).join('+'),bytes:combined.reduce((n,x)=>n+x.bytes,0),until:Promise.all(combined.map(x=>x.until)),active:true}:null;
  attempts.update({...inputs,allowConstraintFallback:true,inputsForSettings:profileInputs,prioritySectionId:section()?.id,memoryReservation,sections:currentEntry().segments.map(s=>({
    id:s.id,settings:comparisonModel()?.routes.find(r=>r.id===s.id)?.settings,...sectionEndpoints(state.c,s,state.data.recording),
    waypoints:s.waypoints.map(w=>w.point),straightLegs:straightLegModes(s),
  }))}, retry);

}

function notice(message, error = false) {
  const box=$('notice'),label=$('notice-message'),copy=$('notice-copy');
  if(message&&!box.hidden&&label.textContent===message&&noticeTimer)return;
  clearTimeout(noticeTimer);noticeTimer=undefined;
  label.textContent=message;copy.title='Copy message';copy.setAttribute('aria-label','Copy message');
  box.classList.toggle('error',error);box.hidden=!message;positionNotice();
  if(message)noticeTimer=setTimeout(()=>notice(''),5000);
}
$('notice-close').onclick=()=>notice('');
$('notice-copy').onclick=async()=>{
  const label=$('notice-message'),text=label.textContent,button=$('notice-copy');
  if(!text)return;
  try{
    await navigator.clipboard.writeText(text);
    if(label.textContent===text){button.title='Copied';button.setAttribute('aria-label','Message copied');}
  }catch{
    if(label.textContent===text){button.title='Could not copy';button.setAttribute('aria-label','Could not copy message');}
  }
};
function positionNotice() {
  const element=$('notice');if(element.hidden)return;
  const parent=element.offsetParent;if(!parent)return;
  const top=parent.getBoundingClientRect().top;
  const boxes=['route-hud','study-loading-card','study-preparation'].map(id=>$(id)?.getBoundingClientRect()).filter(box=>box?.width&&box.height);
  if(boxes.length)element.style.top=`${Math.max(...boxes.map(box=>box.bottom))-top+8}px`;
  else element.style.removeProperty('top');
}
function save() {
  if(foreignStudyCaseId)return; // A preview never persists another account’s private snapshot locally.
  if(isGuestRouting()){
    const active=savedPlaces?.canSaveGuest()!==false;
    if(active)trackGuestStudy();
    $('save-state').textContent=active?'Temporary Default · sign in to keep your work':'Temporary project expired';
    $('save-state').classList.remove('error');
    return;
  }
  try {
    localStorage.setItem(storageKey, JSON.stringify(state.review));
    if(!accountUser){$('save-state').textContent = state.c?.publicDemo?'Public demo · sign in to save your own copy':'Saved in this browser';$('save-state').classList.remove('error');}
  } catch {
    $('save-state').textContent = 'Save failed — export a backup';
    $('save-state').classList.add('error');
  }
  queueStudySave();
}
function profileNotice(message, error=false) {
  $('routing-profile-status').textContent=message;
  $('routing-profile-status').classList.toggle('error',error);
}
function renderRoutingProfiles(selected) {
  const profiles=state.review.routingProfiles;
  if(selected===undefined)selected=$('routing-profile').value||profiles.find(p=>JSON.stringify(p.settings)===JSON.stringify(state.review.routing))?.id||'';
  $('routing-profile').replaceChildren(new Option('Choose a profile…',''),...profiles.map(p=>new Option(p.name,p.id)));
  $('routing-profile').value=profiles.some(p=>p.id===selected)?selected:'';
  const profile=profiles.find(p=>p.id===$('routing-profile').value);
  for(const id of ['load-routing-profile','update-routing-profile','delete-routing-profile'])$(id).disabled=!profile;
  $('export-routing-profiles').disabled=!profiles.length;
  if(profile)$('routing-profile-name').value=profile.name;
}
function saveProfileLibrary(message) {
  save();
  if(accountUser){accountAutosave.schedule('profiles',JSON.stringify(state.review.routingProfiles));return;}
  if(isGuestRouting()){profileNotice(message+' This profile is temporary.');return;}
  try {localStorage.setItem(PROFILE_STORAGE_KEY,JSON.stringify(state.review.routingProfiles));profileNotice(message);}
  catch {profileNotice('Profiles could not be saved in this browser. Export profiles to keep a copy.',true);}
}
function applyRoutingSettings(value) {
  const previous=state.review.routing;
  const available=excludeUnavailableConsiderations(routingSettings(value),routingConsiderationAvailability());
  state.review.routing=available.settings;
  const selected=comparisonModel()?.routes.find(r=>r.id===selectedComparisonId());
  if(selected)selected.settings=structuredClone(available.settings);
  for(const [flag,key]of [['useWater','water'],['useIntermittentWater','intermittentWater'],['useGlaciers','glaciers'],['useVegetation','vegetation'],['useTrails','trails'],['useStreamCrossings','streams'],['useCopernicusWater','satelliteWater'],['useCopernicusVegetation','satelliteVegetation'],['useCopernicusSnow','satelliteSnow']])if(state.review.routing[flag]&&!previous?.[flag])evidenceDisplay[key]=true;
  if(state.review.routing.includeRoads&&!previous?.includeRoads)evidenceDisplay.trails=true;
  try{localStorage.setItem('qtopo-routing-evidence-display',JSON.stringify(evidenceDisplay));}catch{}
  showRoutingHeatmap(value===undefined?false:previous?.useHeatmap!==state.review.routing.useHeatmap?state.review.routing.useHeatmap:overlayControls.value.heatmap);
  renderWeightControls();save();updateAttempts();renderAttempts();
  if(available.warnings.length)notice(available.warnings.join(' '),false,true);
}
$('routing-profile').onchange=()=>{
  renderRoutingProfiles($('routing-profile').value);
  profileNotice($('routing-profile').value?'Load to apply these settings, or Update to replace them with the current settings.':'Save the current settings with a name for a person or region.');
};
$('load-routing-profile').onclick=()=>{
  const profile=state.review.routingProfiles.find(p=>p.id===$('routing-profile').value);if(!profile)return;
  applyRoutingSettings(profile.settings);
  profileNotice(`Loaded “${profile.name}”. Slider changes leave the saved profile unchanged until you Update.`);
};
function saveNamedProfile(update) {
  try {
    const id=update?$('routing-profile').value:reviewId();if(!id)return;
    state.review.routingProfiles=saveRoutingProfile(state.review.routingProfiles,{id,name:$('routing-profile-name').value,settings:state.review.routing});
    renderRoutingProfiles(id);saveProfileLibrary(`${update?'Updated':'Saved'} “${$('routing-profile-name').value}” for use across studies.`);
  } catch(error){profileNotice(error.message,true);}
}
$('save-routing-profile').onclick=()=>saveNamedProfile(false);
$('update-routing-profile').onclick=()=>saveNamedProfile(true);
$('delete-routing-profile').onclick=()=>{
  const id=$('routing-profile').value,profile=state.review.routingProfiles.find(p=>p.id===id);if(!profile)return;
  state.review.routingProfiles=state.review.routingProfiles.filter(p=>p.id!==id);
  $('routing-profile-name').value='';renderRoutingProfiles('');saveProfileLibrary(`Deleted “${profile.name}”. Current routing settings are unchanged.`);
};
$('export-routing-profiles').onclick=()=>showExport('qtopo-routing-profiles.json',JSON.stringify(routingProfileExport(state.review.routingProfiles),null,2),'application/json');
window.addEventListener('storage',event=>{
  if(accountUser||isGuestRouting()||event.key!==PROFILE_STORAGE_KEY||!state.review)return;
  try {state.review.routingProfiles=validateRoutingProfiles(event.newValue?JSON.parse(event.newValue):[]);renderRoutingProfiles();save();profileNotice('Saved profiles updated from another tab.');}
  catch {profileNotice('Could not read profiles changed in another tab. Export a backup of this review.',true);}
});
function currentEntry() { return state.review.cases[state.c.id]; }
function alternative() { return currentEntry().routes.find(r => r.id === state.selected); }
function section() { return currentEntry().segments.find(s => `section:${s.id}` === state.selected); }
function defaultSelection() { return isEndpointCase(state.c)||(state.c.userStudy&&currentEntry().segments.length)?`section:${currentEntry().segments[0].id}`:'recorded'; }
function selectedRange() { const s=section();return s?[s.start,s.end]:[0,(state.data.recording?.points.length??0)-1]; }
function selectedPoints() { const r=alternative();if(r)return r.points;if(!state.data.recording)return [];const [a,b]=selectedRange();return state.data.recording.points.slice(a,b+1); }
function checkpoint() {
  const history = state.histories.get(state.c.id) || [];
  history.push({ entry: structuredClone(currentEntry()), selected: state.selected });
  if (history.length > (isGuestRouting()?8:30)) history.shift();
  state.histories.set(state.c.id, history);
  (state.redoHistories??=new Map()).delete(state.c.id);
}
function syncSummits() {
  const recording=state.data?.recording;
  currentEntry().segments=currentEntry().segments.map(s=>{
    const updated=recording?applySummitWaypoints(s,state.data.summits,recording.points,state.data.distances):s;
    return normalizeWaypointNames(pruneStraightLegs(normalizeWaypointModes(updated,recording,state.data?.distances)));
  });
}
function syncComparison(removeMissingLegacy=false,confirmShared,entry=currentEntry()) {
  try{
    synchronizeComparison(entry,state.c,state.data.recording,state.review.routing,{
      selectedId:state.selected,removeMissingLegacy,confirmShared,
      onInvalid:error=>notice(error.message,true,true),
    });
    return true;
  }catch(error){notice('Route comparison: '+error.message,true,true);return false;}
}
function changed() {
  syncSummits();
  const entry=currentEntry(),generation=state.generation,selection=state.selected;
  let proposal;
  const shared=[];
  const sync=syncComparison(true,change=>{
    proposal??=structuredClone(entry);
    shared.push(change);
    return false;
  });
  // Keep the committed geometry while confirmation is open. Background saves
  // and recalculations must never pick up unconfirmed shared coordinates.
  save();updateAttempts();renderRoutes();
  if(!sync||!shared.length)return;
  const committed=JSON.stringify(entry),key=change=>JSON.stringify([change.routeId,change.refId,change.point]);
  const approved=new Set(shared.map(key)),names=[...new Set(shared.flatMap(item=>item.affectedRouteNames))];
  void (async()=>{
    const single=shared.length===1;
    const confirmed=await askStudyAction({title:single?'Move linked point?':'Move linked points?',
      message:'This will move '+(single?'the shared point':'the shared points')+' in '+names.join(', ')+'.',action:single?'Move point':'Move points'});
    if(!confirmed||!state.ready||state.generation!==generation||state.selected!==selection||
      currentEntry()!==entry||JSON.stringify(entry)!==committed)return;
    if(!syncComparison(true,change=>approved.has(key(change)),proposal))return;
    state.review.cases[state.c.id]=proposal;
    save();updateAttempts();renderRoutes();
  })();
}
function selectRoute(id) {
  state.selected = id;
  state.drawing = alternative()?.draft ?? false;
  state.picking = null;
  const route=comparisonModel()?.routes.find(r=>r.id===selectedComparisonId());
  if(route){state.review.routing=structuredClone(route.settings);renderWeightControls();}
  updateAttempts();
  renderRoutes();
}
function comparisonModel(){return state.c&&state.review?.cases[state.c.id]?.comparison;}
function selectedComparisonId(){return state.selected?.replace(/^section:/,'');}
function routeShown(id){return comparisonModel()?.routes.find(r=>r.id===id)?.visible!==false;}
let comparisonImporter;
const comparisonPanel=createStudyComparisonPanel({
  panel:$('study-comparison'),getModel:()=>state.ready?comparisonModel():null,selected:selectedComparisonId,
  profiles:()=>state.review?.routingProfiles||[],parseCoordinate:parseStudyCoordinate,
  onCreate:(options,baseId)=>{
    const entry=currentEntry(),base=entry.segments.find(s=>s.id===baseId)||section()||entry.segments[0];
    if(entry.segments.length>=50)throw new Error('This study has 50 computed routes.');
    if(!isEndpointCase(state.c)&&!base)throw new Error('Select a recording section first to anchor this route.');
    const id=reviewId(),next=addRoute(entry.comparison,{...options,id,sourceSectionId:id,kind:'computed',
      settings:comparisonModel().routes.find(r=>r.id===baseId)?.settings||state.review.routing});
    checkpoint();
    const prior=entry.comparison;entry.comparison=next;
    try{materializeComputedSection(entry,state.c,state.data.recording,id,base);}
    catch(error){entry.comparison=prior;throw error;}
    save();selectRoute('section:'+id);fitSection();
  },
  onLink:(id,ref,spec)=>{
    const entry=currentEntry(),next=ref?setRoutePoint(entry.comparison,id,ref,spec):insertRouteStop(entry.comparison,id,spec);
    checkpoint();entry.comparison=next;writeComparisonToLegacy(entry,state.c,state.data.recording,[id]);changed();
  },
  onBreak:(id,ref)=>{
    const entry=currentEntry(),next=breakRoutePointLink(entry.comparison,id,ref);
    checkpoint();entry.comparison=next;writeComparisonToLegacy(entry,state.c,state.data.recording,[id]);changed();
  },
  onShow:(id,value)=>{
    const r=comparisonModel()?.routes.find(r=>r.id===id);if(!r)return;
    r.visible=value;save();renderRoutes();
  },
  onSelect:id=>{
    const route=comparisonModel()?.routes.find(r=>r.id===id);if(!route)return;
    selectRoute(route.kind==='computed'?'section:'+id:id);
    if(route.kind==='computed')fitSection();
    else {
      const points=route.geometry?.flat()||[];
      if(points.length>1){const b=new maplibregl.LngLatBounds();for(const p of points)b.extend(p.slice(0,2));map.fitBounds(b,{padding:60,maxZoom:17});}
    }
  },
  onRemove:async id=>{
    const generation=state.generation,route=comparisonModel()?.routes.find(item=>item.id===id&&item.kind==='imported');
    if(!route||!await askStudyAction({title:'Remove imported alternative?',message:'“'+route.name+'” will be removed from the study comparison.',action:'Remove',danger:true})||
      !state.ready||state.generation!==generation||!comparisonModel()?.routes.some(item=>item.id===id&&item.kind==='imported'))return;
    const entry=currentEntry();checkpoint();entry.comparison=validateRouteSet({...entry.comparison,routes:entry.comparison.routes.filter(r=>r.id!==id)});
    if(state.selected===id)state.selected=defaultSelection();
    changed();
  },
  onImport:()=>comparisonImporter?.open(),
  onChange:()=>{if(state.ready){updateAttempts();renderStudyComparison();}},
});
function comparisonJobList(){
  const cfg=comparisonPanel.config();
  if(!state.ready||!cfg.open)return [];
  const common=cfg.profile?.settings||state.review.routing;
  const jobs=[];
  for(const route of comparisonModel()?.routes||[]){
    if(!comparisonPanel.selectedFor(route))continue;
    if(route.kind==='computed'){
      const result=attempts.result(route.id);
      if(cfg.mode==='common'&&result?.status==='ok'&&result.points?.length>=2)jobs.push({id:'common:'+route.id,settings:common,points:result.points,overrides:result.overrides,waypointIndices:result.waypointIndices});
    }else if(!route.draft&&route.geometry?.some(s=>s.length>=2)){
      jobs.push({id:cfg.mode+':'+route.id,settings:cfg.mode==='common'?common:route.settings,segments:route.geometry});
    }
  }
  return jobs;
}
function queueComparisonScores(){
  if(!state.ready||state.assetRefresh||state.coverage){fixedScores.reset();return;}
  fixedScores.update({caseId:state.c.id,dataKey:routingDataIdentity(state.c),grid:state.c.grid,buffer:state.data.buffer,water:state.data.water,
    inputsForSettings:settings=>{try{return profileInputs(settings);}catch{return null;}},
    jobs:comparisonJobList(),settings:state.review.routing});
}
const fixedStatsCache=new WeakMap();
function fixedGeometryStats(segments){
  if(segments&&fixedStatsCache.get(segments)?.data===state.data)return fixedStatsCache.get(segments).stats;
  const parts=segments?.filter(s=>s.length>=2)||[];
  if(!parts.length)return null;
  try{
    const stats=parts.map(p=>routeStats(p,state.data.sample));
    const complete=stats.every(p=>p.complete);
    const result={length:stats.reduce((sum,p)=>sum+p.length,0),
      ascent:complete?stats.reduce((sum,p)=>sum+p.ascent,0):null,descent:complete?stats.reduce((sum,p)=>sum+p.descent,0):null};
    fixedStatsCache.set(segments,{data:state.data,stats:result});return result;
  }catch{return null;}
}
function renderStudyComparison(){
  const cfg=comparisonPanel.config();
  if(!cfg.open){comparisonPanel.render([]);return;}
  comparisonPanel.render((comparisonModel()?.routes||[]).map(r=>{
    const result=r.kind==='computed'?attempts.result(r.id):null;
    const own=r.kind==='computed'?result?.status==='ok'?{...result,partial:!!result.overrides?.length,feasible:true}:result:fixedScores.result('own:'+r.id);
    const common=fixedScores.result('common:'+r.id);
    const stats=result?.status==='ok'?calculatedStats(result):r.kind==='computed'?null:fixedGeometryStats(r.geometry);
    return {id:r.id,label:r.name,kind:r.kind,score:own,commonScore:common,stats,
      settingsLabel:state.review.routingProfiles.find(p=>JSON.stringify(p.settings)===JSON.stringify(r.settings))?.name||routingMode(r.settings).label};
  }));
}
function addImportedComparison(parsed,snapshot){
  if(!state.ready||state.c.id!==snapshot.id)throw new Error('Return to the study you previewed before importing.');
  const entry=currentEntry(),id=reviewId();
  const next=addRoute(entry.comparison,{id,kind:'imported',name:(parsed.name||'Imported GPX').slice(0,160),geometry:parsed.segments,settings:state.review.routing});
  checkpoint();entry.comparison=next;save();selectRoute(id);notice('Imported as a comparison route. Your original recording and routes are unchanged.',false,4500);
}
async function prepareComparisonBounds(bounds,snapshot){
  if(!state.ready||state.c.id!==snapshot.id)throw new Error('The active study changed.');
  if(state.c.publicDemo)throw new Error('Save a private copy before expanding this demo’s terrain.');
  if(state.c.id===foreignStudyCaseId)throw new Error('This is a preview. Prepare terrain from Administration.');
  const draft=studyAreaDraft(state.c,currentEntry().segments,state.data.recording);
  const requested=await studyEditor.prepareCoverage({...draft.request,bounds,demSource:state.c.demSource||draft.request.demSource||'auto'});
  const started=Date.now();
  let job=requested;
  if(job.state==='error'&&job.id&&job.requestMatched!==false)job=await studyEditor.retryCoverage(job.id);
  while(Date.now()-started<45*60000){
    if(state.c?.id!==snapshot.id)throw new Error('The active study changed. The import has not been saved.');
    if(job.state==='error')throw new Error(job.error||job.message||'Terrain preparation failed.');
    if(job.requestMatched===false)throw new Error('Another terrain preparation is already active. Wait for it to finish, then retry this import.');
    if(job.state==='ready'||job.routingReady){
      await refreshManifest(job);
      const actual=state.c?.bounds;
      if(actual&&actual[0]<=bounds[0]+1e-9&&actual[1]<=bounds[1]+1e-9&&actual[2]>=bounds[2]-1e-9&&actual[3]>=bounds[3]-1e-9)return;
      throw new Error('The finished terrain does not cover the previewed area. Your route has not been imported.');
    }
    await new Promise(resolve=>setTimeout(resolve,1500));
    const response=await fetch(reviewPath('/api/studies'),{cache:'no-store'});
    if(!response.ok)throw new Error('Could not check terrain preparation.');
    const {jobs=[]}=await response.json();
    job=jobs.find(item=>item.id===requested.id)||job;
  }
  throw new Error('Terrain preparation is taking too long. The route was not imported; check the preparation list.');
}
function showExport(name, content, type) {
  if (exportUrl) URL.revokeObjectURL(exportUrl);
  exportUrl = URL.createObjectURL(new Blob([content], { type }));
  $('download-file').href = exportUrl; $('download-file').download = name;
  $('export-title').textContent = name;
  const large=content.length>1024*1024;
  $('export-content').hidden=large;$('copy-export').hidden=large;
  $('export-content').value=large?'':content;$('export-status').textContent=large?'Download this backup as a file.':'';
  $('export-dialog').showModal();
}

async function fetchAsset(c, name, signal) {
  const response = await fetch(reviewPath(`${caseAssetBase(c)}/${name}`), { signal });
  if (!response.ok) throw new Error(`Could not load ${name}`);
  const buffer = await response.arrayBuffer();
  signal?.throwIfAborted();
  const digest = await sha256Hex(buffer, {signal});
  signal?.throwIfAborted();
  if (buffer.byteLength !== c.files[name].bytes || digest !== c.files[name].sha256) throw new Error(`Terrain pack checksum mismatch: ${name}`);
  return buffer;
}
async function loadData(c, signal, {onRecording=()=>{},basemapPromise}={}) {
  signal?.throwIfAborted();
  const key=caseDataKey(c);
  const basePromise=(basemapPromise||loadBasemap([(c.bounds[0]+c.bounds[2])/2,(c.bounds[1]+c.bounds[3])/2])).then(basemap=>({basemap})).catch(error=>({basemapError:error.message}));
  if(isGuestRouting()&&!cache.has(key)){
    const bytes=(c.files?.['elevation.f32']?.bytes||0)+4*['full-route.json','water.geojson','glaciers.geojson'].reduce((sum,name)=>sum+(c.files?.[name]?.bytes||0),0);
    if(bytes>GUEST_TERRAIN_CACHE_BYTES)throw new Error('This study exceeds the temporary terrain cache. Sign in to open it.');
  }
  if (cache.has(key)) {const data=cache.get(key),base=await basePromise;signal?.throwIfAborted();cache.delete(key);cache.set(key,data);onRecording(data.recording);Object.assign(data,base);return data;}
  const recordingPromise=isEndpointCase(c)?Promise.resolve(null):fetchAsset(c,'full-route.json',signal).then(full=>{
    const recording=JSON.parse(new TextDecoder().decode(full));
    if(recording.points.length!==c.fullPointCount)throw new Error('Full recording does not match its manifest');
    onRecording(recording);return {recording,bytes:full.byteLength};
  });
  const [grid,shade,full,water,glaciers]=await Promise.all([
    fetchAsset(c,'elevation.f32',signal).then(buffer=>{
      signal?.throwIfAborted();
      if(!globalThis.crossOriginIsolated||typeof SharedArrayBuffer!=='function')return buffer;
      const shared=new SharedArrayBuffer(buffer.byteLength);new Uint8Array(shared).set(new Uint8Array(buffer));return shared;
    }),Promise.resolve(null),recordingPromise,
    c.water?fetchAsset(c,'water.geojson',signal).then(bytes=>JSON.parse(new TextDecoder().decode(bytes))):null,
    c.glaciers?fetchAsset(c,'glaciers.geojson',signal).then(bytes=>JSON.parse(new TextDecoder().decode(bytes))):null,
  ]);
  signal?.throwIfAborted();
  const recording=full?.recording||null;
  const data = { buffer:grid, sample: elevationSampler(c.grid, grid), recording, distances:recording?recordingDistances(recording.points):null,
    shade:null,shadeBytes:0,contourKey:c.files?.['contours.mbtiles']?.sha256,recordedProfiles:new Map(),
    cacheBytes:grid.byteLength+(full?.bytes||0)*4+(c.files?.['water.geojson']?.bytes||0)*4+(c.files?.['glaciers.geojson']?.bytes||0)*4,water,glaciers };
  const base=await basePromise;signal?.throwIfAborted();Object.assign(data,base);
  data.preferenceRevision=0;
  data.summits=recording?findRecordedSummits(recording,data.sample,{includeRidgeCrossings:true,mappedPeaks:c.mappedPeaks||[]}):[];
  cache.set(key, data);
  return data;
}
function trimDataCache() {
  let bytes=[...cache.values()].reduce((n,d)=>n+d.cacheBytes,0);
  for(const [id,data]of cache) {
    if(bytes<=GUEST_TERRAIN_CACHE_BYTES)break;
    if(id===caseDataKey(state.c))continue;
    cache.delete(id);bytes-=data.cacheBytes;releaseCopernicusInput(data);URL.revokeObjectURL(data.shade);
  }
}
function discardOldRevisions(c) {
  for(const [key,data]of cache)if(key.startsWith(`${c.id}@`)&&key!==caseDataKey(c)) {
    cache.delete(key);releaseCopernicusInput(data);URL.revokeObjectURL(data.shade);
  }
}
function routingDataIdentity(c) {
  const g=c.grid,proof=name=>{const p=c.files?.[name];return p?[p.sha256,p.bytes]:null;};
  return JSON.stringify([c.kind,c.bounds,c.endpoints,c.fullPointCount,
    g&&[g.crs,g.encoding,g.width,g.height,g.transform,g.nodata],
    proof('elevation.f32'),proof('water.geojson'),proof('glaciers.geojson'),proof('full-route.json')]);
}
function retainNumericData(c) {
  if(!state.data||state.c?.id!==c.id||routingDataIdentity(state.c)!==routingDataIdentity(c))return false;
  const previousKey=caseDataKey(state.c),nextKey=caseDataKey(c);
  if(previousKey!==nextKey){cache.delete(previousKey);cache.set(nextKey,state.data);}
  state.c=c;coverageAssessment=null;
  return true;
}
function preserveValidatedEntries(review,validated) {
  for(const [id,entry]of Object.entries(validated.cases))if(review.cases[id]&&JSON.stringify(entry)===JSON.stringify(review.cases[id]))validated.cases[id]=review.cases[id];
  return validated;
}
function preparationStatus() {
  return state.assetRefresh?{state:'refreshing',message:'Loading prepared terrain and basemap data…'}:state.coverage;
}
function refreshManifest(job) {
  const refresh=async()=>{
    let manifest=state.manifest;
    if(!job||!manifest.cases.some(c=>c.id===job.caseId&&c.assetRevision===job.assetRevision&&c.displayRevision===job.displayRevision)) {
      const response=await fetch(reviewPath('/data/manifest.json'),{cache:'no-store'});
      if(!response.ok)throw new Error('Could not refresh the terrain manifest');
      manifest=await response.json();
      if(manifest.datasetId!==state.manifest.datasetId)throw new Error('The base terrain pack changed. Reload the viewer to continue.');
      manifest=applyStudyDeletions(manifest);
      // The server's acknowledgement often repeats the exact case list
      // already updated by deletion. Don't walk and save every route again.
      const sameCases=JSON.stringify(manifest.cases)===JSON.stringify(state.manifest.cases);
      if(!sameCases)state.review=preserveValidatedEntries(state.review,validateReview(state.review,manifest));
      state.manifest=manifest;renderCaseOptions();
      if(!sameCases)save();
      else if(state.emptyStudyShown&&!state.c)return;
    }
    const c=manifest.cases.find(c=>c.id===state.c?.id);
    if(c&&state.ready){
      if(c.assetRevision!==state.c.assetRevision&&!retainNumericData(c))await refreshCaseAssets(c);
      else {state.c=c;renderCaseDetails(c,state.data);updateAttempts();void refreshDisplay(c);}
    }
  };
  manifestRefresh=manifestRefresh.catch(()=>{}).then(refresh);
  return manifestRefresh;
}
async function refreshCaseAssets(c) {
  const token={generation:state.generation,caseId:c.id};state.assetRefresh=token;
  attempts.reset();recordedScores.reset();fixedScores.reset();attemptedCoverageKey=null;renderAttemptGeometry();renderAttempts();
  abort?.abort();const controller=new AbortController();abort=controller;
  try {
    const data=await loadData(c,controller.signal);
    if(token.generation!==state.generation||state.c?.id!==c.id)return;
    // setStyle retains the camera. Keep the selection, notes, waypoint IDs,
    // drawing mode and undo history exactly where they were.
    state.ready=false;state.c=c;state.data=data;
    renderContourIntervals(c);
    await setCurrentStudyStyle(c,data,controller.signal);
    if(token.generation!==state.generation)return;
    state.ready=true;state.assetRefresh=null;coverageAssessment=null;
    discardOldRevisions(c);trimDataCache();renderCaseDetails(c,data);
    applyLayers();updateAttempts();renderRoutes();readout(map.getCenter());void refreshDisplay(c);
  }catch(error){if(error.name!=='AbortError')throw error;}
  finally{if(state.assetRefresh===token)state.assetRefresh=null;}
}
function recordingStats(start,end) {
  const cache=state.data.recordedProfiles,key=`${start}:${end}`;
  if(!cache.has(key)) {
    cache.set(key,recordedProfile(state.data.recording,state.data.sample,start,end,state.data.distances));
    while(cache.size>16)cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}
const profileEvidence=new WeakMap();
function profileInputs(settings){
  if(!state.ready)return null;
  const primary=state.data;
  const resourceKey=s=>JSON.stringify([routingTrailRequest(s).enabled?routingTrailRequest(s).key:null,s.useHeatmap?heatmapInputKey(s):null,!!s.useVegetation,!!s.useStreamCrossings,!!s.useIntermittentWater,satelliteRoutingEnabled(s)?[s.useCopernicusWater,s.useCopernicusVegetation,s.useCopernicusSnow]:null]);
  const key=resourceKey(settings),mainKey=resourceKey(state.review.routing);
  let data=primary;
  if(key!==mainKey){
    if(!profileEvidence.has(primary))profileEvidence.set(primary,new Map());
    const variants=profileEvidence.get(primary);
    if(!variants.has(key)){
      if(variants.size>=8)throw new Error('This study has too many different routing data combinations.');
      variants.set(key,{water:primary.water,glaciers:primary.glaciers,preferenceRevision:0});
    }
    data=variants.get(key);
    if(!loadRoutePreferences(settings,data)) {
      const failure=requestedRoutingSources(settings).find(([k])=>sourceData(data,k)[k+'Status']==='error')?.[0];
      if(failure)throw new Error(sourceData(data,failure)[failure+'Error']||'Required routing evidence is unavailable.');
      return null;
    }
  }else if(preferenceMessage(settings,data)){
    return null;
  }
  const preferences=routingPreferenceData({...data,backroadRoads:backroads?.selected()?primary.backroadRoads:null},settings);
  return {...preferences,water:primary.water,glaciers:settings.useGlaciers||settings.useCopernicusWater?primary.glaciers:null,grid:state.c.grid,buffer:primary.buffer,
    dataKey:JSON.stringify([routingDataIdentity(state.c),settings.useWater!==false?primary.waterKey:null,settings.useGlaciers||settings.useCopernicusWater?primary.glaciersKey:null,preferences.trails?data.trailsKey:null,backroads?.selected()&&settings.useTrails!==false?primary.backroadRoadsStatus:null,preferences.streams?data.streamsKey:null,preferences.intermittentWater?data.intermittentWaterKey:null,preferences.heatmap?data.heatmapKey:null,preferences.copernicus?data.copernicusKey:null,settings.useCopernicusVegetation?'shadow-area-v2':null])};
}
function sourceData(data,key){
  return key==='water'||key==='glaciers'?state.data:data;
}
function requestedRoutingSources(settings){
  return [...(settings.useWater!==false?[['water',true,'Mapped water']]:[]),
    ...(settings.useGlaciers?[['glaciers',true,'Mapped glaciers']]:[]),
    ...routingEvidenceRequests(settings,satelliteRoutingEnabled(settings))];
}
function routingEvidenceProvider(c,primary,fetchImpl){
  if(!state.manifest.application?.qtopo)return Promise.resolve(null);
  return primary.routingProviderPromise ||= fetchImpl('/api/routing/region?bounds='+encodeURIComponent(c.bounds.join(',')),{signal:AbortSignal.timeout(15000)})
    .then(async response=>{
      if(!response.ok)throw new Error('Could not identify the basemap for this study. Retry to load routing evidence.');
      const {provider}=await response.json();
      if(!['qld','nsw','vic','canada','world'].includes(provider))throw new Error('Invalid routing basemap source.');
      primary.routingProvider=provider;primary.routingProviderKnown=true;
      return provider;
    }).catch(error=>{primary.routingProviderPromise=null;throw error;});
}
function loadMappedPolygon(kind,enabled,c,primary,fetchImpl){
  if(!enabled||c[kind]||['loading','ready','error','unsupported'].includes(primary[kind+'Status']))return;
  primary[kind+'Status']='loading';
  routingEvidenceProvider(c,primary,fetchImpl).then(provider=>{
    if(!supportsMappedPolygons(provider,kind))return null;
    return fetchMappedPolygons(c.bounds,provider,{kind,fetchImpl,onProgress:(done,total)=>{
      primary[kind+'Progress']=`${done}/${total} tiles`;
      if(state.data===primary&&state.ready)renderAttempts();
    }});
  }).then(collection=>{
    primary[kind+'Status']=collection?'ready':'unsupported';
    if(!collection)return;
    if(isGuestRouting()&&primary.cacheBytes+(collection.cacheBytes||0)>GUEST_TERRAIN_CACHE_BYTES)
      throw new Error('Temporary terrain cache is full. Sign in to use this routing overlay.');
    primary[kind]=collection;
    primary[kind+'Key']=`${primary.routingProvider}:${kind}:mapped-routing-polygons-v1`;
    primary.cacheBytes=(primary.cacheBytes||0)+collection.cacheBytes;
    if(state.data===primary&&kind==='water')map?.getSource('water')?.setData(collection);
  }).catch(error=>{
    primary[kind+'Status']='error';primary[kind+'Error']=error.message;
  }).finally(()=>{
    if(state.data===primary&&state.ready){trimDataCache();renderWeightControls();updateAttempts();renderAttempts();}
  });
}
function renderBackroadRoutingNote(){
  const note=$('routing-backroad-note');
  if(!note)return;
  const stateText=state.data?.backroadRoadsStatus;
  const limited=state.ready&&state.c&&state.review&&section()&&attempts.result(section().id)?.assumptions?.trails?.backroadStatusLimited;
  note.textContent=!backroads?.selected()?'Shared with Map. Used in Trails and Both modes.'
    :state.review?.routing?.useTrails===false?'Shown on Map. Select Trails or Both to use these roads.'
    :stateText==='loading'?'Loading Backroad Status roads…'
    :stateText==='unavailable'?'Backroad Status roads unavailable. Using mapped routes without them.'
    :stateText==='outside'?'Available for Canadian studies.'
    :stateText==='empty'?'No usable Backroad Status roads in this study.'
    :stateText==='ready'?(limited?'Some Backroad Status roads were omitted to keep this study within routing limits.':'Backroad roads bypass mapped water and slope limits only along the road. Satellite water still applies.')
    :'Shared with Map. Used in Trails and Both modes.';
  note.parentElement.title=note.textContent;
}
function loadBackroadStudyRoads(settings,c,primary,fetchImpl){
  if(!backroads?.selected()||settings.useTrails===false||primary.backroadRoadsStatus)return;
  const controller=new AbortController();
  primary.backroadRoadsController=controller;primary.backroadRoadsStatus='loading';
  routingEvidenceProvider(c,primary,fetchImpl).then(async provider=>{
    if(provider!=='canada')return {status:'outside'};
    const collection=await fetchBackroadRoads(c.bounds,{signal:controller.signal,fetchImpl});
    if(!collection.features.length)return {status:'empty'};
    const bytes=JSON.stringify(collection).length*2;
    if(isGuestRouting()&&(primary.cacheBytes||0)+bytes>GUEST_TERRAIN_CACHE_BYTES)return {status:'unavailable'};
    return {status:'ready',collection,bytes};
  }).catch(()=>({status:'unavailable'})).then(result=>{
    if(controller.signal.aborted||primary.backroadRoadsController!==controller)return;
    primary.backroadRoadsStatus=result.status;primary.backroadRoads=result.collection;
    primary.cacheBytes=(primary.cacheBytes||0)+(result.bytes||0);
    if(state.data===primary&&state.ready){trimDataCache();renderBackroadRoutingNote();updateAttempts();renderAttempts();}
  });
}
function backroadSelectionChanged(selected){
  const data=state.data;
  if(data&&!selected){
    data.backroadRoadsController?.abort();
    data.backroadRoadsController=null;
    if(data.backroadRoadsStatus==='loading'||data.backroadRoadsStatus==='unavailable')data.backroadRoadsStatus=undefined;
  }
  renderBackroadRoutingNote();
  if(state.ready&&state.applicationMode==='routing'){updateAttempts();renderAttempts();}
}
function loadRoutePreferences(settings=state.review.routing,data=state.data) {
  const c=state.c,primary=state.data;
  const fetchImpl=studyCacheFetch(isGuestRouting()?null:c.id),trailRequest=routingTrailRequest(settings);
  if(!primary.routingProviderKnown&&state.manifest.application?.qtopo&&!primary.routingProviderPromise){
    routingEvidenceProvider(c,primary,fetchImpl).then(()=>{
      if(state.data===primary&&state.ready&&state.c?.id===c.id)renderWeightControls();
    }).catch(()=>{});
  }
  if(state.applicationMode==='routing')loadBackroadStudyRoads(settings,c,primary,fetchImpl);
  if(data===primary)renderBackroadRoutingNote();
  loadMappedPolygon('water',settings.useWater!==false,c,primary,fetchImpl);
  loadMappedPolygon('glaciers',settings.useGlaciers,c,primary,fetchImpl);
  for(const [kind,enabled]of [['trails',routingTrailRequest(settings).enabled],['streams',settings.useStreamCrossings],['intermittentWater',settings.useIntermittentWater],['vegetation',settings.useVegetation],['heatmap',settings.useHeatmap]]) {
    const key=kind==='heatmap'?heatmapInputKey(settings):kind==='trails'?trailRequest.key:kind==='intermittentWater'?'mapped-intermittent-water-v3':kind;
    if(data[kind+'Key']!==key){data[kind+'Key']=key;data[kind+'Status']=undefined;}
    if(!enabled||['ready','error','unsupported'].includes(data[kind+'Status']))continue;
    if(data[kind+'Status']==='loading')continue;
    data[kind+'Status']='loading';
    const onProgress=(done,total)=>{if(data[kind+'Key']!==key)return;data[kind+'Progress']=`${done}/${total} tiles`;if(state.data===primary&&state.ready)renderAttempts();};
    const load=kind!=='heatmap'?routingEvidenceProvider(c,primary,fetchImpl).then(provider=>{
      if(kind==='intermittentWater')return loadOptionalIntermittentWater(c.bounds,provider,{onProgress,fetchImpl});
      if(kind==='vegetation'&&!supportsVegetationRouting(provider))return null;
      if(!['qld','nsw','canada','vic','world'].includes(provider))throw new Error(kind==='trails'&&trailRequest.roadExclusion?'Mapped roads are unavailable for this basemap. Turn off Strava road exclusion to route.':`Mapped ${kind} is unavailable for this basemap.`);
      return (kind==='vegetation'?fetchVegetation:kind==='streams'?fetchStreams:fetchTrails)(kind==='trails'&&trailRequest.roadExclusion?heatmapRoadBounds(c.bounds,HEATMAP_ZOOM):c.bounds,provider,{onProgress,includeRoads:trailRequest.includeRoads,roadExclusion:trailRequest.roadExclusion,fetchImpl});
    }):processedHeatmap?.heatmapFor(caseDataKey(c),settings.heatmapActivity,settings.heatmapSource,settings.heatmapRevision)
      ||fetchHeatmap(c.bounds,{onProgress,activity:settings.heatmapActivity,source:settings.heatmapSource,revision:settings.heatmapRevision,fetchImpl});
    data[kind+'Promise']=load;
    load.then(value=>{
      if(data[kind+'Key']!==key)return;
      if(isGuestRouting()&&value?.cacheBytes&&data.cacheBytes+value.cacheBytes>GUEST_TERRAIN_CACHE_BYTES)
        throw new Error('Temporary terrain cache is full. Sign in to use this routing overlay.');
      data[kind]=value;data[kind+'Status']=value===null&&['intermittentWater','vegetation'].includes(kind)?'unsupported':'ready';delete data[kind+'Error'];data.preferenceRevision++;if(value&&['vegetation','intermittentWater'].includes(kind)){data.cacheBytes=(data.cacheBytes||0)+(value.cacheBytes||0);if(state.c)trimDataCache();}}).catch(error=>{if(data[kind+'Key']!==key)return;data[kind+'Status']='error';data[kind+'Error']=error.message;})
      .finally(()=>{if(state.data===primary&&state.ready){renderWeightControls();updateAttempts();renderAttempts();if(data===primary&&(kind==='trails'||kind==='heatmap'))void applyMapOverlays();}});
  }
  loadCopernicusInput(data,{bounds:c.bounds,settings,selection:copernicusInputSettings(overlayControls?.value),fetchImpl,
    source:overlayCatalog?.satelliteSources?.find(source=>source.id==='copernicus'),
    pending:(!overlayCatalog&&!overlayCatalogFailed)||overlayCatalog?.satelliteSources?.some(source=>source.id==='copernicus'&&source.pending),
    onChange:complete=>{
      if(complete&&isGuestRouting()&&data.cacheBytes>GUEST_TERRAIN_CACHE_BYTES){
        releaseCopernicusInput(data);data.copernicusStatus='error';data.copernicusError='Temporary terrain cache is full. Sign in to use this routing overlay.';
      }
      if(complete&&state.c)trimDataCache();if(state.data===primary&&state.ready){if(complete)updateAttempts();renderAttempts();}}});
  const waiting=preferenceMessage(settings,data);
  if(waiting){if(data===primary)renderAttempts();return false;}
  return true;
}
function preferenceMessage(settings=state.review?.routing,data=state.data) {
  if(!data||!settings)return '';
  if(settings.useGlaciers&&!state.data.glaciers&&state.data.glaciersStatus==='unsupported')return 'Glacier data is unavailable. Prepare this study again or turn off the glacier consideration.';
  return requestedRoutingSources(settings).map(([key,,label])=>{
    const input=sourceData(data,key);
    return input[key+'Status']==='error'?input[key+'Error']:input[key+'Status']==='loading'?`Loading ${label.toLowerCase()} · ${input[key+'Progress']||'starting…'}`:'';
  }).filter(Boolean).join(' · ');
}
function renderWaterDetails() {
  const c=state.c;if(!c)return;
  const enabled=state.review.routing.useWater!==false;
  const dynamic=state.data?.waterKey&&(state.data.routingProvider==='vic'?'Vicmap, CC BY 4.0':'Esri World Topographic');
  $('water-source').textContent=c.water||dynamic?`${c.water?`${c.water.title}. ${c.water.licence}`:dynamic}. ${enabled?'Mapped water avoidance is on.':'Mapped water avoidance is off.'} Satellite water is separate.`:'';
  $('water-source-link').hidden=!c.water;
  if(c.water)$('water-source-link').href=c.water.metadataUrl;
}
function syncRoutingOverlayVisibility() {
  const required=state.applicationMode!=='map'&&state.review?.routing?.useHeatmap===true;
  for(const id of ['strava-heatmap','strava-processed'])if(map?.getLayer(id)){const visibility=state.applicationMode==='map'||required||evidenceDisplay.all!==false?'visible':'none';if(map.getLayoutProperty(id,'visibility')!==visibility)map.setLayoutProperty(id,'visibility',visibility);}
}
function syncRoutingEvidence() {
  if(state.applicationMode==='map'||studyEditor.previewing)return;
  routingEvidence?.update(state.ready&&state.c&&state.data?{key:caseDataKey(state.c),bounds:state.c.bounds,
    water:state.data.water,intermittentWater:state.data.intermittentWaterStatus==='ready'?state.data.intermittentWater:null,glaciers:state.data.glaciers,trails:state.data.trailsStatus==='ready'?state.data.trails:null,streams:state.data.streamsStatus==='ready'?state.data.streams:null,vegetation:state.data.vegetationStatus==='ready'?state.data.vegetation:null,copernicus:state.data.copernicusStatus==='ready'?state.data.copernicus:null,
    settings:state.review.routing,display:evidenceDisplay}:null);
}
function renderEvidenceKey(status) {
  renderRoutingEvidenceKey($('routing-evidence-key'),status);
}
function renderRoutingEnvironmentStatus() {
  syncRoutingEvidence();
  const box=$('routing-environment-status'),settings=state.review?.routing;
  const enabled=satelliteRoutingEnabled(settings),data=state.data;
  $('routing-environment-dates').hidden=!enabled;
  box.hidden=!enabled;
  if(!enabled)return;
  const selection=copernicusInputSettings(overlayControls?.value);
  const formKey=JSON.stringify(selection);
  if(environmentDateFormKey!==formKey){
    environmentDateFormKey=formKey;
    $('routing-environment-from').value=selection.from;$('routing-environment-to').value=selection.to;
    $('routing-environment-cloud').value=selection.cloudCover;
  }
  box.classList.toggle('error',data?.copernicusStatus==='error');
  const p=data?.copernicusStatus==='ready'&&data.copernicus?.provenance;
  box.textContent=p?`Sentinel-2 L2A · ${p.from} to ${p.to} · cloud limit ${p.cloudCover}%. Clear indices cover ${Math.round(p.validFraction*100)}% of this study${p.snowFraction?`; snow/ice ${Math.round(p.snowFraction*100)}%`:''}. Sample spacing about ${Math.round(p.sampleSpacingMeters)} m; classification 20 m. Different parts can use different capture dates. Unknown/cloudy areas receive a bounded uncertainty cost.`:data?.copernicusStatus==='error'?data.copernicusError:`Loading satellite routing inputs · ${data?.copernicusProgress||'starting…'}`;
}
function routingOverlayChanged(value,{heatmapGroup}={}) {
  if(state.applicationMode)rememberMapDisplay();
  try{localStorage.setItem('qtopo-review-overlays',JSON.stringify(value));}catch{}
  const routing=state.review?.routing,heatmapProcessing=heatmapProcessingForSource(value.heatmapSource,value.heatmapView??routing?.heatmapProcessing);
  const heatChanged=routing&&(heatmapInputKey(routing)!==heatmapInputKey(value)||routing.heatmapProcessing!==heatmapProcessing);
  const heatDisabled=routing?.useHeatmap===true&&heatmapGroup==='off';
  if(heatChanged||heatDisabled){
    state.review.routing=routingSettings({...routing,heatmapSource:value.heatmapSource,heatmapRevision:value.heatmapRevision,heatmapActivity:value.heatmapActivity,heatmapProcessing,...(heatDisabled?{useHeatmap:false}:{})});
    const selected=comparisonModel()?.routes.find(r=>r.id===selectedComparisonId());
    if(selected)selected.settings=structuredClone(state.review.routing);
    save();
  }
  if(state.review)renderWeightControls();
  void applyMapOverlays();
  const key=JSON.stringify(copernicusInputSettings(value)),changed=environmentSelectionKey!==key;
  environmentSelectionKey=key;
  if(state.review)renderRoutingEnvironmentStatus();
  if(state.ready&&((changed&&satelliteRoutingEnabled(state.review.routing))||(heatChanged&&state.review.routing.useHeatmap)||heatDisabled)){updateAttempts();renderAttempts();}
}
function setRoutingSatelliteSources(sources) {
  overlayCatalog.satelliteSources=sources;overlayControls.setSatelliteSources(sources);
  satelliteCatalogWatcher?.stop();
  satelliteCatalogWatcher=watchSatelliteSources(sources,{onSources:setRoutingSatelliteSources});
  void applyMapOverlays();
  if(state.review){renderWeightControls();updateAttempts();}
}
async function refreshRoutingSatelliteSources() {
  const response=await fetch('/api/providers?refreshSatellite=1',{cache:'no-store',signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('Could not refresh Copernicus layers. Try again.');
  const catalog=await response.json(),source=catalog.satelliteSources?.find(source=>source.id==='copernicus');
  if(source?.refreshFailed)throw new Error(source.setupHint||'Could not refresh Copernicus layers. Try again.');
  overlayCatalog??=catalog;
  // Shared controls install these after the callback, preserving typed dates.
  overlayCatalog.satelliteSources=catalog.satelliteSources;
  satelliteCatalogWatcher?.stop();
  satelliteCatalogWatcher=watchSatelliteSources(catalog.satelliteSources,{onSources:setRoutingSatelliteSources});
  if(state.review){renderWeightControls();updateAttempts();}
  return catalog.satelliteSources;
}
function applyEnvironmentDates(latest=false) {
  if(!overlayControls)return;
  const from=latest?'':$('routing-environment-from').value,to=latest?'':$('routing-environment-to').value;
  const cloudRaw=$('routing-environment-cloud').value,cloudCover=cloudRaw.trim()===''?NaN:Number(cloudRaw);
  const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
  const message=!!from!==!!to||(from&&(!validDate(from)||!validDate(to)||from>to))?'Choose both dates, with the start before the end.':!Number.isFinite(cloudCover)||cloudCover<0||cloudCover>100?'Cloud limit must be between 0 and 100.':'';
  $('routing-environment-date-error').textContent=message;
  if(message)return;
  overlayControls.set({...overlayControls.value,copernicusFrom:from,copernicusTo:to,copernicusCloudCover:cloudCover});
  routingOverlayChanged(overlayControls.value);
}
$('routing-environment-apply').onclick=()=>applyEnvironmentDates();
$('routing-environment-latest').onclick=()=>applyEnvironmentDates(true);
function calculatedStats(result) {
  if(!attemptStats.has(result)) {
    const travelSegments=routeProfileRanges(result),anchors=travelSegments.flatMap(s=>[s.startPointIndex,s.endPointIndex]);
    const distances=recordingDistances(result.points);
    const stats=profileWithAnchors(routeStats(result.points,state.data.sample),[...new Set(anchors)].map(i=>({distance:distances[i],coordinate:result.points[i],elevation:state.data.sample(result.points[i])})));
    attemptStats.set(result,{...stats,travelSegments});
  }
  return attemptStats.get(result);
}

function caseStyle(c, data) {
  const [w, s, e, n] = c.bounds;
  const interval=state.interval==='auto'?(c.contourIntervalMetres??1):state.interval;
  const localFont=data.basemap?.glyphs?.includes('/resources/auto/fonts/')?['local__Open Sans Regular','local__Arial Unicode MS Regular']:font;
  const style=composeReviewStyle(data.basemap,{
    version: 8, glyphs: `${location.origin}${reviewPath('/fonts/{fontstack}/{range}.pbf')}`,
    sources: {
      relief: { type: 'image', url: data.shade, coordinates: [[w,n],[e,n],[e,s],[w,s]] },
      water: {type:'geojson',data:data.water||empty(),attribution:c.water?.copyright||''},
      contours: { type: 'vector', tiles:[`${location.origin}${reviewPath(`${caseAssetBase(c)}/contours/{z}/{x}/{y}.pbf`)}`], minzoom:c.contourMinZoom??12, maxzoom:c.contourMaxZoom??18, bounds:c.bounds, attribution:c.source.copyright||c.source.title },
      boundary: { type: 'geojson', data: studyBoundsFeature(displayedStudyBounds(c)) },
      recorded: { type: 'geojson', data: data.recording?feature({type:'MultiLineString',coordinates:recordingParts(data.recording.points,data.recording.gaps)}):empty(),attribution:c.routeEvidence?.copyright||c.sectionEvidence?.copyright||'' },
      gaps: {type:'geojson',data:{type:'FeatureCollection',features:data.recording?.gaps.map(g=>line([data.recording.points[g.afterIndex].slice(0,2),data.recording.points[g.afterIndex+1].slice(0,2)]))||[]}},
      sections: {type:'geojson',data:empty()},
      'study-downloads': {type:'geojson',data:empty()},
      attempts: {type:'geojson',data:empty()},
      'attempts-pending': {type:'geojson',data:empty()},
      'attempts-provisional': {type:'geojson',data:empty()},
      'route-corridor': {type:'geojson',data:empty()},
      'corridor-downloads': {type:'geojson',data:empty()},
      overrides: {type:'geojson',data:empty()},
      waypoints: {type:'geojson',data:empty()},
      alternatives: { type: 'geojson', data: empty() },
      vertices: { type: 'geojson', data: empty() },
      ends: { type: 'geojson', data: empty() },
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#e5e9dc' } },
      { id: 'relief', type: 'raster', source: 'relief', layout:{visibility:'none'},paint: { 'raster-opacity': 0.82, 'raster-fade-duration': 0 } },
      { id:'water-fill',type:'fill',source:'water',paint:{'fill-color':'#9dcddd','fill-opacity':0.8}},
      { id:'water-shore',type:'line',source:'water',paint:{'line-color':'#568fa3','line-width':1}},
      { id: 'contours', type: 'line', source: 'contours', 'source-layer':'contours', filter: ['==', ['%', ['get','elevation'], interval], 0],
        paint: { 'line-color': '#827953', 'line-width': ['case', ['==',['%',['get','elevation'],50],0],1.1,0.55], 'line-opacity': 0.68 } },
      { id: 'contour-labels', type: 'symbol', source: 'contours', 'source-layer':'contours', filter: ['==',['%',['get','elevation'],50],0],
        layout: { 'symbol-placement':'line', 'symbol-spacing':160, 'text-field':['to-string',['get','elevation']], 'text-font':localFont, 'text-size':10 },
        paint: { 'text-color':'#6b6647', 'text-halo-color':'#f7f7ee', 'text-halo-width':1.3 } },
      { id:'boundary', type:'line', source:'boundary', paint:{'line-color':'#70815c','line-width':1.2,'line-dasharray':[4,3]} },
      ...downloadChunkLayers(),
      ...downloadChunkLayers('corridor-downloads','corridor-download',{outlineOnly:true}),
      {id:'route-corridor-draft-offset',type:'line',source:'route-corridor',filter:['==',['get','kind'],'draft-offset'],
        layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'#147cce','line-width':2.2,'line-dasharray':[2,1],
          'line-gap-width':['interpolate',['exponential',2],['zoom'],0,['get','widthAtZoomZero'],24,['*',['get','widthAtZoomZero'],16777216]]}},
      {id:'route-corridor-offset',type:'line',source:'route-corridor',filter:['==',['get','kind'],'offset'],paint:{'line-color':'#147cce','line-width':2.2,'line-dasharray':[2,1]}},
      { id:'recorded-halo', type:'line', source:'recorded', layout:{'line-join':'round','line-cap':'round'}, paint:{'line-color':'white','line-width':4,'line-opacity':0.8} },
      { id:'recorded', type:'line', source:'recorded', layout:{'line-join':'round','line-cap':'round'}, paint:{'line-color':'#77857d','line-width':2} },
      { id:'gaps',type:'line',source:'gaps',paint:{'line-color':'#9a668d','line-width':2,'line-dasharray':[2,3]}},
      { id:'sections-halo',type:'line',source:'sections',layout:{'line-join':'round','line-cap':'round'},paint:{'line-color':'#fff9e9','line-width':6,'line-opacity':0.9}},
      { id:'sections',type:'line',source:'sections',layout:{'line-join':'round','line-cap':'round'},paint:{'line-color':GPX_SECTION_COLOR,'line-width':['case',['get','selected'],3.5,2.5]}},
      { id:'attempts-pending-halo',type:'line',source:'attempts-pending',paint:{'line-color':'white','line-width':7,'line-opacity':.95,'line-dasharray':[1.5,1.5],'line-dasharray-transition':{duration:0}}},
      { id:'attempts-pending',type:'line',source:'attempts-pending',paint:{'line-color':PENDING_ROUTE_COLOR,'line-width':3.5,'line-opacity':['case',['get','selected'],1,.85],'line-dasharray':[3,3],'line-dasharray-transition':{duration:0}}},
      { id:'attempts-provisional-halo',type:'line',source:'attempts-provisional',paint:{'line-color':'white','line-width':7,'line-opacity':.95,'line-dasharray':[1.5,1.5],'line-dasharray-transition':{duration:0}}},
      { id:'attempts-provisional',type:'line',source:'attempts-provisional',paint:{'line-color':PENDING_ROUTE_COLOR,'line-width':3.5,'line-opacity':['case',['get','selected'],1,.85],'line-dasharray':[3,3],'line-dasharray-transition':{duration:0}}},
      { id:'attempts-halo',type:'line',source:'attempts',filter:['!',['in',['get','travelMode'],['literal',['anchor-escape','blocked']]]],layout:{'line-join':'round','line-cap':'round'},paint:{'line-color':'#fff','line-width':5,'line-opacity':0.8}},
      { id:'attempts',type:'line',source:'attempts',filter:['!',['in',['get','travelMode'],['literal',['anchor-escape','blocked']]]],layout:{'line-join':'round','line-cap':'round'},paint:{'line-color':['match',['get','travelMode'],'trail',ROUTE_COLORS.trail,'heatmap',ROUTE_COLORS.heatmap,ROUTE_COLORS.bushbash],'line-width':['case',['get','selected'],3,2],'line-opacity':['case',['get','selected'],1,0.7]}},
      { id:'blocked-route',type:'line',source:'attempts',filter:['==',['get','travelMode'],'blocked'],layout:{'line-join':'round','line-cap':'round'},paint:{'line-color':ROUTE_COLORS.blocked,'line-width':4.25,'line-width-transition':{duration:0}}},
      { id:'blocked-route-stripe',type:'line',source:'attempts',filter:['==',['get','travelMode'],'blocked'],layout:{'line-join':'round','line-cap':'butt'},paint:{'line-color':'#fff','line-width':1.2,'line-dasharray':[5.4,5.4,0,0],'line-dasharray-transition':{duration:0}}},
      {id:'route-corridor-flags',type:'line',source:'route-corridor',filter:['==',['get','kind'],'flagged'],paint:{'line-color':'#e3233a','line-width':6}},
      {id:'route-corridor-gaps',type:'line',source:'route-corridor',filter:['==',['get','kind'],'missing'],paint:{'line-color':'#d29012','line-width':4,'line-dasharray':[1,2]}},
      {id:'route-corridor-refined',type:'line',source:'route-corridor',filter:['==',['get','kind'],'refined'],paint:{'line-color':'#1fe0cd','line-width':4,'line-dasharray':[2,1]}},
      { id:'anchor-escapes-halo',type:'line',source:'attempts',filter:['==',['get','travelMode'],'anchor-escape'],paint:{'line-color':'white','line-width':6}},
      { id:'anchor-escapes',type:'line',source:'attempts',filter:['==',['get','travelMode'],'anchor-escape'],paint:{'line-color':ROUTE_COLORS['anchor-escape'],'line-width':3,'line-dasharray':[2,2]}},
      { id:'overrides-halo',type:'line',source:'overrides',paint:{'line-color':'white','line-width':6}},
      { id:'overrides',type:'line',source:'overrides',paint:{'line-color':OVERRIDE_COLOR,'line-width':3,'line-dasharray':[3,2]}},
      { id:'alternatives-halo', type:'line', source:'alternatives', layout:{'line-join':'round','line-cap':'round'}, paint:{'line-color':'white','line-width':['case',['get','selected'],6,4],'line-opacity':0.8} },
      { id:'alternatives', type:'line', source:'alternatives', layout:{'line-join':'round','line-cap':'round'}, paint:{'line-color':'#007f84','line-width':['case',['get','selected'],3.3,2],'line-opacity':['case',['get','selected'],1,0.45]} },
      { id:'vertices', type:'circle', source:'vertices', paint:{'circle-radius':5,'circle-color':'white','circle-stroke-color':'#007f84','circle-stroke-width':2} },
      { id:'ends', type:'circle', source:'ends', paint:{'circle-radius':10,'circle-color':['get','color'],'circle-stroke-color':'white','circle-stroke-width':2} },
      { id:'end-labels', type:'symbol', source:'ends', layout:{'text-field':['get','label'],'text-font':localFont,'text-size':11,'text-allow-overlap':true}, paint:{'text-color':'white'} },
      { id:'waypoints',type:'circle',source:'waypoints',paint:{'circle-radius':11,'circle-color':'#7550b3','circle-stroke-color':'white','circle-stroke-width':2}},
      { id:'waypoint-labels',type:'symbol',source:'waypoints',layout:{'text-field':['get','label'],'text-font':localFont,'text-size':11,'text-allow-overlap':true},paint:{'text-color':'white'}},
    ],
  },{contourBounds:c.bounds});
  for(const [source,ready]of [['relief',!!data.shade],['contours',!!c.files?.['contours.mbtiles']]])if(!ready){delete style.sources[source];style.layers=style.layers.filter(l=>l.source!==source);}
  return style;
}
function applyLayers() {
  studyMap?.setOutside(displayedStudyBounds(state.c),state.applicationMode!=='map'&&$('grey-outside').checked);
  if (!state.ready) {contourDetail();return;}
  updateQldContext();
  void applyMapOverlays();
  for (const [control, layers] of [['show-contours',['contours','contour-labels']], ['show-recorded',['recorded','recorded-halo','gaps','sections','sections-halo']], ['show-attempts',['anchor-escapes','anchor-escapes-halo','attempts','attempts-halo','blocked-route','blocked-route-stripe','attempts-pending','attempts-pending-halo','attempts-provisional','attempts-provisional-halo','overrides','overrides-halo']]]) {
    for (const layer of layers) {if(!map.getLayer(layer))continue;map.setLayoutProperty(layer, 'visibility', $(control).checked ? 'visible' : 'none');setLayerOpacity(layer,layerOpacities[control]?.value??1);}
  }
  renderGeometry();
  contourDetail();syncApplicationLayers();
}
async function applyMapOverlays() {
  if(!map?.getStyle()||!overlays||!overlayControls)return;
  const settings=basemapDisplayOverlays(routingBasemapProvider(),visibleRoutingHeatmap(overlayControls.value,state.review?.routing,state.applicationMode));
  const local=settings.hillshade==='compute'&&state.applicationMode!=='map';
  if(map.getLayer('relief')){map.setLayoutProperty('relief','visibility',local?'visible':'none');map.setPaintProperty('relief','raster-opacity',settings.hillshadeOpacity*.7);}
  const processed=settings.heatmapView==='processed',routing=state.review?.routing;
  const roadFilter=state.ready&&state.c&&routing?.useHeatmap&&routing.heatmapExcludeRoads?{bufferMetres:routing.heatmapRoadBufferMetres,roads:state.data?.trailsStatus==='ready'&&state.data.trailsKey===routingTrailRequest(routing).key?state.data.trails:null}:null;
  const heat=state.data&&state.data.heatmapKey===heatmapInputKey(settings)?(state.data.heatmapStatus==='ready'?state.data.heatmap:state.data.heatmapStatus==='loading'?state.data.heatmapPromise:null):null;
  processedHeatmap?.update(settings,state.ready&&state.c?{key:caseDataKey(state.c),bounds:state.c.bounds,heat,roadFilter,strengthCurve:routing?.heatmapStrengthCurve??'linear'}:{});
  // Keep the saved Study DEM choice while its image is preparing. A global
  // hillshade supplies context until refreshDisplay installs the local image.
  try{await overlays.update({...settings,provider:routingBasemapProvider().id,profiles:overlayCatalog?.profiles,heatmapSources:overlayCatalog?.heatmapSources,satelliteSources:overlayCatalog?.satelliteSources,heatmap:settings.heatmap&&!processed&&!roadFilter,hillshade:local?(map.getLayer('relief')?'off':'light'):settings.hillshade,heatmapBeforeId:map.getLayer('boundary')?'boundary':undefined});}
  catch(error){notice(error.message,true);}
  syncRoutingEvidence();syncRoutingOverlayVisibility();syncApplicationLayers();
}
function renderDisplayProgress(jobs=[]) {
  if(!state.c)return;
  const job=jobs.find(j=>j.caseId===state.c.id&&j.assetRevision===state.c.assetRevision),display=job?.display||state.c.display;
  const details=['contours','hillshade'].map(kind=>{
    const item=display?.[kind],name=kind==='contours'?'DEM contours':'DEM hillshade';
    if(!item)return `${name}: ${state.c.files?.[kind==='contours'?'contours.mbtiles':'hillshade.png']?'ready':'unavailable'}`;
    return `${name}: ${item.stage||item.state}${item.state==='building'?` · ${item.workers||0} workers${item.total?` · ${item.completed}/${item.total} chunks`:''}`:''}`;
  });
  $('routing-relief-status').hidden=false;
  $('routing-relief-status').textContent=details.join(' · ')+(display?.workerLimit?` · worker limit ${display.workerLimit}`:'');
}
async function refreshDisplay(c) {
  if(!state.ready||state.c?.id!==c.id)return;
  const data=state.data,generation=state.generation,proof=c.files?.['hillshade.png'];
  renderDisplayProgress();
  // Contours may finish before the image. Install either as soon as available.
  const install=()=>{
    if(generation!==state.generation||state.data!==data||!state.ready)return;
    const style=caseStyle(state.c,data);
    const previousImage=map.getSource('relief');
    for(const id of ['relief','contours'])if(style.sources[id]&&!map.getSource(id))map.addSource(id,style.sources[id]);
    if(style.sources.relief&&data.installedShade!==data.shade){if(previousImage)previousImage.updateImage({url:data.shade,coordinates:style.sources.relief.coordinates});data.installedShade=data.shade;}
    const contourProof=state.c.files?.['contours.mbtiles'];
    if(style.sources.contours&&contourProof?.sha256!==data.contourKey){map.getSource('contours').setTiles(style.sources.contours.tiles);data.contourKey=contourProof.sha256;}
    for(const layer of style.layers.filter(l=>['relief','contours','contour-labels'].includes(l.id)))if(!map.getLayer(layer.id)) {
      const before=style.layers.slice(style.layers.indexOf(layer)+1).find(l=>map.getLayer(l.id))?.id;
      map.addLayer(layer,before);
    }
    applyLayers();
  };
  install();
  if(proof&&data.shadeKey!==proof.sha256&&!data.shadeLoading){
    data.shadeLoading=true;let newer;const signal=abort?.signal;
    try{
      const bytes=await fetchAsset(c,'hillshade.png',signal);
      if(signal?.aborted||(state.data!==data&&cache.get(caseDataKey(c))!==data))return;
      if(state.data===data&&state.c.files?.['hillshade.png']?.sha256!==proof.sha256){newer=state.c;return;}
      const nextBytes=data.cacheBytes+bytes.byteLength-(data.shadeBytes||0);
      if(isGuestRouting()&&nextBytes>GUEST_TERRAIN_CACHE_BYTES)return;
      const previous=data.shade;
      data.shade=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));data.shadeKey=proof.sha256;
      data.cacheBytes=nextBytes;data.shadeBytes=bytes.byteLength;
      try{install();}finally{if(previous)URL.revokeObjectURL(previous);trimDataCache();}
    }catch(error){if(error.name!=='AbortError'&&generation===state.generation)$('routing-relief-status').textContent='DEM hillshade could not load. Switch studies or reload to retry.';}
    finally{data.shadeLoading=false;if(newer)void refreshDisplay(newer);}
  }
}

function setLayerOpacity(id,opacity) {
  const layer=map.getLayer(id);if(!layer)return;
  const keys=layer.type==='symbol'?['text-opacity','icon-opacity']:[`${layer.type}-opacity`];
  for(const prop of keys){const key=`${id}:${prop}`;if(!originalOpacities.has(key))originalOpacities.set(key,map.getPaintProperty(id,prop)??1);
    const base=originalOpacities.get(key);map.setPaintProperty(id,prop,typeof base==='number'?base*opacity:['*',base,opacity]);}
}
function updateQldContext() {
  $('context-detail').hidden=!state.data?.basemapError;
  $('retry-context').hidden=!state.data?.basemapError;
  $('context-detail').textContent=state.data?.basemapError||'';
}

async function providerFor(point) {
  const region=studyMapProvider(point);
  if(!region||region==='canada')return region;
  stateSelector ||= fetch('/assets/basemap-regions.geojson',{signal:AbortSignal.timeout(15000)}).then(async response=>{
    if(!response.ok)throw new Error('Could not load the state boundary.');
    return createStateSelector(await response.json());
  }).catch(error=>{stateSelector=null;throw error;});
  return (await stateSelector)({lng:point[0],lat:point[1]});
}
function routingBasemapProvider(point) {
  const center=map?.getCenter();
  const id=studyBasemapProvider($('routing-map-source').value||'auto',point||[center?.lng||0,center?.lat||0]);
  return overlayCatalog?.providers?.find(provider=>provider.id===id)||{id,type:'vector'};
}
function renderRoutingMapSources(catalog) {
  const control=$('routing-map-source');let source=control.value;
  try{source=new URLSearchParams(globalThis.location?.search).get('provider')||localStorage.getItem('qtopo-review-map-source')||source;}catch{/* Optional display preference. */}
  const available=catalog.providers.filter(provider=>state.applicationMode!=='map'||state.mapView==='raster'||provider.type!=='raster');
  control.replaceChildren(new Option('Automatic','auto'),...available.map(provider=>new Option(basemapSourceLabel(provider),provider.id)));
  control.value=available.some(provider=>provider.id===source)?source:'auto';
  control.disabled=false;
}
async function loadBasemap(point,{profile=$('routing-basemap').value||'default',provider=routingBasemapProvider(point).id}={}) {
  if(!state.manifest.application?.qtopo)return null;
  const selected=overlayCatalog?.providers?.find(item=>item.id===provider),selectedProfile=overlayCatalog?.profiles?.find(item=>item.id===profile),key=`${profile}/${provider}`;
  if(selected?.type==='raster')return {...rasterPreviewStyle({url:selected.raster,glyphs:location.origin+'/fonts/{fontstack}/{range}.pbf',
    tileSize:selected.tileSize,bounds:selected.bounds,maxzoom:selected.maxzoom,attribution:selected.attribution}),metadata:{'qtopo:raster-basemap':true}};
  if(state.mapView==='raster'&&selectedProfile) {
    const target=selected||{id:provider,type:'vector'},url=basemapRasterPreviewURL(selectedProfile,target,location.origin);
    return {...rasterPreviewStyle({url,tileSize:selectedProfile.tileSize||256,maxzoom:selectedProfile.maxzoom||18,glyphs:location.origin+'/fonts/{fontstack}/{range}.pbf',
      splitLabels:splitRasterLabels(target,overlayControls.value)}),metadata:{'qtopo:raster-basemap':true}};
  }
  if(!baseStyles.has(key))baseStyles.set(key,fetch(`/styles/${profile}/${provider}.json`,{signal:AbortSignal.timeout(15000)}).then(async response=>{
    if(response.status===404) {
      const fallback=provider==='auto'?await providerFor(point):provider;
      if(fallback)response=await fetch(`/styles/${profile==='default'?'readable':profile}/${fallback}.json`,{signal:AbortSignal.timeout(15000)});
    }
    if(!response.ok)throw new Error('Could not load the QTopo basemap.');
    return response.json();
  }).catch(error=>{baseStyles.delete(key);throw error;}));
  return baseStyles.get(key);
}
function fitBounds(bounds) {
  const [w,s,e,n] = bounds;
  map.fitBounds([[w,s],[e,n]], { padding:routingFitPadding($('map')), duration:0, maxZoom:18 });
}
async function setCurrentStudyStyle(c,data,signal) {
  // A display choice can change while the native DEM or the style is loading.
  // Publish the completed study with the latest basemap selection.
  while(true) {
    const selection=overlayGeneration;
    const base=await loadBasemap([(c.bounds[0]+c.bounds[2])/2,(c.bounds[1]+c.bounds[3])/2])
      .then(basemap=>({basemap})).catch(error=>({basemapError:error.message}));
    signal?.throwIfAborted();
    if(selection!==overlayGeneration)continue;
    Object.assign(data,base);
    await setStudyStyle(map,caseStyle(c,data),signal);
    if(selection===overlayGeneration)return;
  }
}
function fit() { fitBounds(displayedStudyBounds(state.c)); }
function fitSection() {
  const s=section(),attempt=s&&attempts.result(s.id);
  const anchors=s?Object.values(sectionEndpoints(state.c,s,state.data.recording)):[];
  const imported=comparisonModel()?.routes.find(r=>r.id===state.selected&&r.kind==='imported');
  const points=imported?imported.geometry.flat():[...selectedPoints(),...anchors,...(s?.waypoints.map(w=>w.point)||[]),...(attempt?.status==='ok'?attempt.points:[])];
  if(!points.length)return false;
  fitBounds(points.reduce((b,p)=>[Math.min(b[0],p[0]),Math.min(b[1],p[1]),Math.max(b[2],p[0]),Math.max(b[3],p[1])],[Infinity,Infinity,-Infinity,-Infinity]));
  return true;
}
function recenterTerrain() {
  if(state.applicationMode!=='routing'||!state.ready||!state.c||studyEditor.previewing)return;
  // Keep the current drawers open; fit() measures their occupied map area.
  fit();
}
function createRouteRecenterControl() {
  const group=document.createElement('div');
  group.id='route-recenter-control';group.className='maplibregl-ctrl maplibregl-ctrl-group route-recenter-control';group.hidden=true;
  const button=document.createElement('button');
  button.type='button';button.title='Recenter terrain';button.setAttribute('aria-label',button.title);
  button.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/><circle cx="12" cy="12" r="3"/></svg>';
  button.onclick=recenterTerrain;group.append(button);
  return {onAdd:()=>group,onRemove:()=>group.remove()};
}
function renderContourIntervals(c) {
  const intervals=contourIntervals(c),saved=Object.hasOwn(contourPreferences.intervals,c.id)?contourPreferences.intervals[c.id]:'auto';
  state.interval=intervals.includes(saved)?saved:'auto';
  document.querySelectorAll('[data-interval]:not([data-interval="auto"])').forEach((button,i)=>{
    button.dataset.interval=String(intervals[i]);button.textContent=`${intervals[i]} m`;
  });
  for(const button of document.querySelectorAll('[data-interval]'))button.setAttribute('aria-pressed',String(button.dataset.interval===String(state.interval)));
}
function saveContourPreferences() {
  try{localStorage.setItem('qtopo-review-contours',JSON.stringify(contourPreferences));}catch{}
}
function contourDetail() {
  if(state.applicationMode==='map')return;
  const computed=$('show-contours').checked;
  $('contour-controls').hidden=!computed;
  if(!state.ready||state.basemapLoading){$('contour-detail').textContent='';$('contour-detail').hidden=true;return;}
  const interval=visibleContourInterval(state.c,map.getZoom(),state.interval);
  const ready=computed&&!!map.getLayer('contours')&&interval!==null;
  if(state.applicationMode!=='map')syncStudyContours(map,ready);
  for(const id of ['contours','contour-labels'])if(map.getLayer(id))map.setLayoutProperty(id,'visibility',ready?'visible':'none');
  if(ready){
    map.setFilter('contours',['==',['%',['get','elevation'],interval],0]);
    if(map.getLayer('contour-labels'))map.setFilter('contour-labels',['==',['%',['get','elevation'],Math.max(interval,interval===1?10:50)],0]);
  }
  const raster=!!state.data?.basemap?.metadata?.['qtopo:raster-basemap'];
  const basemap=state.data?.basemap?.layers?.some(l=>/contour/i.test(l['source-layer']||l.id)&&l.layout?.visibility!=='none');
  $('contour-detail').hidden=!computed&&basemap&&!raster;
  if(!computed){$('contour-detail').textContent=raster?'Contours are part of this map image and cannot be hidden. Study DEM adds a contour overlay when ready.':basemap?'':'This basemap has no contour layers. Select Study DEM; contours must finish computing before they can be displayed.';return;}
  if(!map.getLayer('contours')){
    const item=state.c.display?.contours,failed=item?.state==='error';
    $('contour-detail').textContent=(failed?'DEM contour preparation failed. Retry display layers in Study preparation.':item?'DEM contours are preparing in the background.':'DEM contours are unavailable for this study.')
      +(raster?' Map-image contours remain visible.':basemap?' Basemap contour layers remain enabled.':' This basemap has no contour layers.')+' Routing remains available.';return;
  }
  const finest=state.interval==='auto'?(state.c.contourIntervalMetres??1):state.interval;
  $('contour-detail').textContent=(interval===null?'Zoom in for contours.':`Showing ${interval} m lines at this zoom${interval>finest?' · zoom in for finer contours':''}.`)+(raster?' Map-image contours cannot be hidden.':'');
}

function renderCaseDetails(c,data) {
  const endpoint=isEndpointCase(c);
  document.title=`${studyDisplayName(c)} · Bushbash review`;
  syncStudyRename();
  $('case-detail').textContent = endpoint?(c.userStudy?'Editable start, end and required stops':'Fixed start and end · editable required stops'):`${(data.distances.at(-1)/1000).toFixed(2)} km full recording · ${c.fullPointCount.toLocaleString()} points`;
  $('source-title').textContent = c.source.title;
  $('source-resolution').textContent=c.source.resolutionKind==='tile-grid'?c.source.resolutionNote:`${c.source.nativeSpacingMetres} m is the source grid resolution. The contour buttons choose the vertical interval; contours are unsmoothed. ${c.source.resolutionNote||''}`;
  $('source-processing').textContent = [c.source.description,c.source.processing].filter(Boolean).join(' ');
  $('source-licence').textContent = [c.source.copyright,c.source.licence,c.routeEvidence?.copyright||c.sectionEvidence?.copyright].filter(Boolean).join('. ');
  $('source-link').href = c.source.metadataUrl;
  renderWeightControls();
  renderWaterDetails();
  $('selection-note').textContent = endpoint?'This case starts with the supplied coordinates. Required stops are editable. Terrain is available inside the shaded boundary.':'Suggested sections are editable. The full recording stays available, including approaches and creek travel. Dashed lines mark gaps between recorded points; they are not known paths. Terrain is available inside the shaded boundary.';
  $('section-list').setAttribute('aria-label',endpoint?'Endpoint route variants':'Selected recording sections');
  for(const element of document.querySelectorAll('[data-recording-only]'))element.hidden=endpoint;
  layerOpacities['show-recorded']?.sync();
  for(const id of ['fit-recording','add-section','restore-summits','export-sections'])$(id).hidden=endpoint;
  for(const id of ['pick-start','pick-end'])$(id).hidden=endpoint&&!c.userStudy;
  $('endpoint-help').hidden=!endpoint;
  if(endpoint)$('endpoint-help').textContent='Drag A or B to move the anchors; add required stops to guide the route between them.';
  for (const control of ['new-route','fit','fit-recording','add-section','route-notes']) $(control).disabled = false;
}

function syncStudyLoadingMap() {
  const busy=!!state.studyLoading&&state.applicationMode!=='map';
  const surface=$('map');
  surface.inert=busy;surface.setAttribute('aria-busy',String(busy));
  const recenter=$('route-recenter-control');
  if(recenter)recenter.hidden=busy||!state.ready||!state.c||state.applicationMode!=='routing';
  for(const id of ['map-search-shell','map-fullscreen-toggle','elevation-panel-toggle'])$(id).inert=busy;
}
function renderStudyLoading(message='',failed=false) {
  const box=$('study-loading');box.hidden=!message;
  state.studyLoading=!!message&&!failed;
  box.classList.toggle('loading',state.studyLoading);
  syncStudyLoadingMap();
  $('study-loading-title').textContent=failed?(state.c?.title||'Study could not load'):'Loading study…';
  $('study-loading-detail').textContent=message;
  $('study-loading-spinner').hidden=failed;
  $('study-loading-retry').hidden=!failed;
  box.classList.toggle('failed',failed);
}
$('study-loading-retry').onclick=()=>selectCase(state.c.id);
let abort;
function activateOpenedStudyProject(id,item=accountStudies.get(id)) {
  // Prepared terrain is not a saved library row. The first save must commit
  // the study's project membership before activate-item can look it up.
  const account=accountUser,generation=state.generation;
  if(!account||item?.caseId!==id||!item.id||id===foreignStudyCaseId)return Promise.resolve(false);
  const current=()=>state.ready&&generation===state.generation&&state.c?.id===id&&
    account===accountUser&&state.applicationMode==='routing';
  return activateProjectForOpenedItem({kind:'study',caseId:id},{account,current}).catch(error=>{
    if(current())notice(error.message,true,true);
    return false;
  });
}
async function selectCase(id,{preserveCamera=false}={}) {
  state.emptyStudyShown=false;
  $('route-status').hidden=true;
  document.body.classList.remove('empty-study');$('empty-studies').hidden=true;
  if(isGuestRouting()&&state.c?.id!==id&&!guestStudyState.has(state.c?.id))guestBaselines.delete(state.c?.id);
  const generation = ++state.generation;
  coverage.deactivate();state.coverage=null;state.assetRefresh=null;coverageAssessment=null;attemptedCoverageKey=null;attempts.reset();recordedScores.reset();
  abort?.abort(); abort = new AbortController();
  state.ready = false; state.drawing = false; state.picking=null; state.selected = 'recorded';
  processedHeatmap?.update(overlayControls.value,{});
  for (const control of ['new-route','fit','fit-recording','add-section','route-notes','export-gpx','export-sections','retry-attempts','export-attempt']) $(control).disabled = true;
  $('attempt-summary').textContent='Loading terrain…';$('attempt-comparison').hidden=true;
  elevationChart.update([],'Loading terrain…');
  $('route-list').replaceChildren(); $('edit-controls').hidden = true;
  $('section-list').replaceChildren();$('section-controls').hidden=true;
  const c = state.manifest.cases.find(item => item.id === id);
  if(!c)return showEmptyStudy();
  state.c=c;state.data=null;renderCaseOptions();
  notice('');renderStudyPreparation(null);
  renderStudyLoading(c.title);
  // Give the browser a chance to show the scrim before decoding terrain or
  // validating account state. Starting another study invalidates this wait.
  await waitForStudyLoadingPaint();
  if(generation!==state.generation)return;
  const saved=accountStudies.get(id);
  let demoView=null;
  if(c.portableImport&&!saved&&!accountAutosave.has(id)&&!state.review.cases[id]?.portableImported){
    try{
      const response=await fetch(reviewPath('/api/studies/'+encodeURIComponent(id)+'/portable-review'),{cache:'no-store',signal:abort.signal});
      if(!response.ok)throw new Error('Could not restore the imported study. Retry to load its edits.');
      const snapshot=await response.json();
      if(generation!==state.generation)return;
      state.review=validateReview({...state.review,routing:snapshot.routing,cases:{...state.review.cases,[id]:{...snapshot.entry,portableImported:true}}},state.manifest);
    }catch(error){if(error.name!=='AbortError'&&generation===state.generation)renderStudyLoading(error.message,true);return;}
  }
  if(c.publicDemo&&!saved&&!guestLoadedDemos.has(id)){
    try{
      const response=await fetch(reviewPath(`${caseAssetBase(c)}/demo-study.json`),{cache:'no-store',signal:abort.signal});
      if(!response.ok)throw new Error('Could not load this public demo study. Try again.');
      const snapshot=await response.json();
      if(generation!==state.generation)return;
      state.review=validateReview({...state.review,routing:snapshot.routing,cases:{...state.review.cases,[id]:snapshot.entry}},state.manifest);
      demoView=snapshot.view;
      if(isGuestRouting())guestLoadedDemos.add(id);
    }catch(error){if(error.name!=='AbortError'&&generation===state.generation)renderStudyLoading(error.message,true);return;}
  }
  if(saved&&openedAccountStudy?.caseId!==id&&!accountAutosave.has(id)){
    try{
      const response=await fetch('/api/account/studies/'+encodeURIComponent(saved.id),{cache:'no-store',signal:abort.signal});
      if(!response.ok)throw new Error('Could not open the saved study. Try again.');
      const {item}=await response.json();
      if(generation!==state.generation)return;
      state.review=validateReview({...state.review,routing:item.snapshot.routing,cases:{...state.review.cases,[id]:item.snapshot.entry}},state.manifest);
      openedAccountStudy=item;accountStudies.set(id,item);
    }catch(error){if(error.name!=='AbortError'&&generation===state.generation)renderStudyLoading(error.message,true);return;}
  }
  renderContourIntervals(c);contourDetail();
  studyMap?.setOutside(displayedStudyBounds(c),$('grey-outside').checked);
  document.title=`${c.title} · Bushbash review`;
  $('case-detail').textContent='Loading elevation data…';
  $('readout').textContent='Route points shown · loading elevation data…';
  for(const marker of profileMarkers)marker.remove();profileMarkers.length=0;
  const context=studyContextView.start(c,currentEntry(),cache.get(caseDataKey(c))?.recording);
  if(!preserveCamera)fitBounds(isEndpointCase(c)?displayedStudyBounds(c):c.fullBounds);
  // Base tiles and route anchors are independent of the large native DEM.
  // The context handle ignores late completions after a different study opens.
  const selection=overlayGeneration,basePromise=loadBasemap([(c.bounds[0]+c.bounds[2])/2,(c.bounds[1]+c.bounds[3])/2]);
  basePromise.then(base=>{if(selection===overlayGeneration)context.basemap(base);}).catch(error=>{if(generation===state.generation&&selection===overlayGeneration)notice(error.message,true);});
  try {
    const data = await loadData(c, abort.signal,{basemapPromise:basePromise,onRecording:recording=>context.recording(recording)});
    if (generation !== state.generation) return;
    if(state.manifest.cases.find(item=>item.id===id)?.assetRevision!==c.assetRevision)return selectCase(id,{preserveCamera});
    state.c = c; state.data = data; state.selected=defaultSelection();
    const guestState=guestStudyState.get(id)?.encoded;
    const guestView=guestState?JSON.parse(guestState):null;
    const choice=guestView?.[2]||demoView?.selected||(openedAccountStudy?.caseId===c.id&&openedAccountStudy.snapshot?.view?.selected);
    if(choice){
      if(choice==='recorded'||currentEntry().routes.some(r=>r.id===choice)||currentEntry().segments.some(s=>'section:'+s.id===choice)
        ||currentEntry().comparison?.routes.some(r=>r.id===choice))state.selected=choice;
    }
    const endpoint=isEndpointCase(c);renderContourIntervals(c);
    syncSummits();syncComparison();
    const initialSettings=currentEntry().comparison?.routes.find(r=>r.id===selectedComparisonId())?.settings;
    if(initialSettings)state.review.routing=structuredClone(initialSettings);
    if(guestView)state.review.routing=guestView[1];
    save();
    await setCurrentStudyStyle(c,data,abort.signal);
    if (generation !== state.generation) return;
    state.ready = true;
    void activateOpenedStudyProject(id);
    if(isGuestRouting()&&!guestBaselines.has(id))guestBaselines.set(id,guestStudyVersion());
    trimDataCache();
    notice('');renderCaseDetails(c,data);
    const initial=currentStudySnapshot();if(initial)studyBaselines.set(c.id,studyFingerprint(initial.snapshot));
    applyLayers(); updateAttempts(); renderRoutes();void refreshDisplay(c);context.end();renderStudyLoading();
    if(accountUser&&c.portableImport&&!saved){
      if(!accountAutosave.has(c.id))queueStudySave(true);
      accountAutosave.flush();
    }
    if(accountUser&&!accountAutosave.has(c.id)){$('save-state').textContent=c.id===foreignStudyCaseId?'Viewing another account’s saved study. Edits are not saved.':accountStudies.has(c.id)?'Saved to your account':isPublicDemoStudy(c.id)?'Public demo · save your own copy to keep edits':'Edits save automatically';$('save-state').classList.remove('error');}
    if(!isGuestRouting())try { localStorage.setItem('qtopo-review-last-case'+(accountUser?':'+accountUser:''), c.id); } catch { /* Optional preference. */ }
  } catch (error) {
    if (error.name !== 'AbortError' && generation === state.generation) renderStudyLoading(error.message,true);
  }
}

function renderGeometry() {
  if (!state.ready) return;
  map.getSource('alternatives').setData({ type:'FeatureCollection', features:[...currentEntry().routes.filter(r=>r.points.length>=2&&routeShown(r.id)).map(r=>line(r.points,{id:r.id,selected:r.id===state.selected})),
    ...(comparisonModel()?.routes||[]).filter(r=>r.kind==='imported'&&r.visible).flatMap(r=>r.geometry.filter(p=>p.length>=2).map(p=>line(p,{id:r.id,selected:r.id===state.selected})))] });
  map.getSource('sections').setData({type:'FeatureCollection',features:state.data.recording?currentEntry().segments.filter(s=>routeShown(s.id)).map(s=>feature({type:'MultiLineString',coordinates:recordingParts(state.data.recording.points,state.data.recording.gaps,s.start,s.end)},{id:s.id,selected:`section:${s.id}`===state.selected})):[]});
  const route = alternative();
  map.getSource('vertices').setData({ type:'FeatureCollection', features:route ? route.points.map((p,i) => feature({ type:'Point', coordinates:p }, { index:i })) : [] });
  const points = section()?Object.values(sectionEndpoints(state.c,section(),state.data.recording)):selectedPoints();
  const showEnds = route || section() || $('show-recorded').checked;
  const color=ENDPOINT_COLOR;
  map.getSource('ends').setData({ type:'FeatureCollection', features:showEnds && points.length ? [feature({ type:'Point', coordinates:points[0].slice(0,2) }, { label:'A',boundary:'start',color }), ...(points.length > 1 ? [feature({type:'Point',coordinates:points.at(-1).slice(0,2)},{label:'B',boundary:'end',color})] : [])] : [] });
  map.getSource('waypoints').setData(waypointFeatures(section()?.waypoints));
  renderAttemptGeometry();
  map.getCanvas().style.cursor = state.drawing || state.picking ? PICK_CURSOR : '';
}
let attemptGeometrySnapshot;
function renderAttemptGeometry() {
  if (!state.ready) {
    pendingRouteAnimation?.setPending(false);
    for(const id of ['attempts','overrides','attempts-pending','attempts-provisional'])map?.getSource(id)?.setData({type:'FeatureCollection',features:[]});
    attemptGeometrySnapshot=undefined;syncRouteLegend();return;
  }
  const entries=currentEntry().segments.filter(s=>routeShown(s.id)).map(s=>{
    const endpoints=sectionEndpoints(state.c,s,state.data.recording);
    return {s,result:attempts.result(s.id),edited:!!attemptBeingEdited(s.id),anchors:[endpoints.start,...s.waypoints.map(w=>w.point),endpoints.end]};
  });
  const sources=['attempts','overrides','attempts-pending','attempts-provisional'].map(id=>map.getSource(id));
  const signature=JSON.stringify([state.selected,entries.map(e=>[e.s.id,e.edited,!!e.result,e.anchors])]);
  const refs=entries.map(e=>e.result?.status==='ok'?e.result:e.result?.completedLegs);
  const provisionalRefs=entries.map(e=>e.result?.status==='running'?e.result.provisionalLegs:undefined);
  const sameBase=attemptGeometrySnapshot?.signature===signature;
  const completedChanged=!sameBase||!refs.every((ref,i)=>ref===attemptGeometrySnapshot.refs[i])
    ||sources.slice(0,2).some((source,i)=>source!==attemptGeometrySnapshot.sources[i]);
  const pendingChanged=completedChanged||!provisionalRefs.every((ref,i)=>ref===attemptGeometrySnapshot.provisionalRefs[i])
    ||sources.slice(2).some((source,i)=>source!==attemptGeometrySnapshot.sources[i+2]);
  if(!pendingChanged){pendingRouteAnimation?.setPending(attemptGeometrySnapshot.pending&&entries.some(e=>['queued','running'].includes(e.result?.status)));syncRouteLegend();return;}
  const features={completed:[],overrides:[],pending:[],provisional:[]};
  for(const {s,result,edited,anchors}of entries)if(!edited) {
    const value=routeAttemptFeatures(result,anchors,{id:s.id,selected:`section:${s.id}`===state.selected},completedChanged);
    for(const key of Object.keys(features))features[key].push(...value[key]);
  }
  for(const [i,key]of ['completed','overrides','pending','provisional'].entries())if(i>=2||completedChanged)sources[i]?.setData({type:'FeatureCollection',features:features[key]});
  pendingRouteAnimation?.setPending((features.pending.length>0||features.provisional.length>0)&&entries.some(e=>['queued','running'].includes(e.result?.status)));
  attemptGeometrySnapshot={signature,sources,refs,provisionalRefs,modes:completedChanged?new Set([...features.completed,...features.overrides].map(f=>f.properties.travelMode)):attemptGeometrySnapshot.modes,pending:features.pending.length>0||features.provisional.length>0};
  syncRouteLegend();
}
function syncRouteLegend() {
  const showRecorded=state.ready&&$('show-recorded').checked&&(layerOpacities['show-recorded']?.value??1)>0;
  const showAttempts=state.ready&&$('show-attempts').checked&&(layerOpacities['show-attempts']?.value??1)>0;
  const modes=showAttempts?attemptGeometrySnapshot?.modes:new Set();
  blockedRouteAnimation?.setActive(modes?.has('blocked')===true);
  const visible={full:showRecorded&&!!state.data?.recording?.points.length,section:showRecorded&&!!currentEntry().segments.length,
    gaps:showRecorded&&!!state.data?.recording?.gaps.length,drawn:state.ready&&currentEntry().routes.some(r=>r.points.length>=2),
    pending:showAttempts&&attemptGeometrySnapshot?.pending};
  for(const mode of ['trail','heatmap','bushbash','override','anchor-escape','blocked'])visible[mode]=modes?.has(mode)===true;
  for(const item of document.querySelectorAll('[data-route-key]'))item.hidden=!visible[item.dataset.routeKey];
}
function attemptBeingEdited(id) { return drag&&(drag.boundary||drag.waypointId)&&section()?.id===id; }
function renderRouteStatus(result,preparing) {
  const box=$('route-status'),pending=preferenceMessage(),failed=!!result&&!['ok','queued','running'].includes(result.status);
  box.hidden=!state.ready||studyEditor.previewing||!!preparing;
  const prefError=requestedRoutingSources(state.review.routing).some(([k])=>state.data[k+'Status']==='error')||(state.review.routing.useGlaciers&&state.data.glaciersStatus==='unsupported');
  box.classList.toggle('error',failed||prefError);
  const selectedMode=routingMode(state.review.routing).label;
  const completedMode=result?.assumptions?routingMode({useTrails:result.assumptions.trails?.enabled===true,useHeatmap:result.assumptions.heatmap?.enabled===true}).label:selectedMode;
  const used=result?.assumptions?.environment;
  const evidence=[used?.copernicus?.waterEnabled?'satellite water':null,result?.assumptions?.intermittentWater?.enabled&&result.assumptions.intermittentWater.available?'wetlands / tidal areas':null,used?.copernicus?.vegetationEnabled?'vegetation':null,used?.glaciers?.enabled?'glaciers':null,used?.vegetation?.enabled?'mapped vegetation':null,used?.copernicus?.snowEnabled?'snow/ice':null,result?.assumptions?.streamCrossings?.enabled?'stream crossings':null].filter(Boolean);
  const modeWithEvidence=evidence.length?`${completedMode==='Terrain only'?'Terrain':completedMode} + ${evidence.join(' + ')}`:completedMode;
  const costPerKm=Number.isFinite(result?.metrics?.cost)&&result.metrics.length>0?Math.round(result.metrics.cost*1000/result.metrics.length).toLocaleString():'—';
  $('route-status-message').textContent=section()&&attemptBeingEdited(section().id)?'Release the marker to recalculate this section.':pending|| (failed?routeAnchorMessage(result,section()?.waypoints.length??0):result?.status==='ok'?`${result.constraintFallback?'Fallback route':'Route ready'} · ${modeWithEvidence} · ${(result.metrics.length/1000).toFixed(2)} km`:result?.status==='running'?`Calculating route · ${selectedMode}…`:result?.status==='queued'&&result.message?result.message:section()?`Queued for routing · ${selectedMode}…`:'Select a section to route.');
  $('route-status-message').title=result?.status==='ok'?`Cost ${Number.isFinite(result.metrics.cost)?Math.round(result.metrics.cost).toLocaleString():'partial (overrides)'} · ${costPerKm} cost/km`:'';
  if(result&&result.status!=='ok'&&section()&&!attemptBeingEdited(section().id)&&!pending) {
    const complete=result.completedLegs?.filter(leg=>leg?.status==='ok').length||0,total=section().waypoints.length+1;
    $('route-status-message').textContent+=` · ${complete}/${total} legs complete`;
  }
  const warning=routeWarningMessages(result,section()?.waypoints.length??0).join(' ');
  const warningBox=$('route-status-warning');warningBox.textContent=warning;warningBox.hidden=!warning;box.classList.toggle('warning',!!warning&&!failed);
  const warningKey=JSON.stringify([state.c?.id,state.selected,warning]);
  if(warning&&!pending&&renderRouteStatus.warningKey!==warningKey){renderRouteStatus.warningKey=warningKey;notice(warning,true,true);}
  $('route-status-retry').hidden=!failed&&!prefError;
  $('route-status-spinner').hidden=!!failed||prefError||(!pending&&!['queued','running'].includes(result?.status));
  $('export-attempt').setAttribute('aria-busy',String(!$('route-status-spinner').hidden));
  $('export-attempt').title=$('route-status-message').textContent;
  const progress=routeSearchProgress(result),row=$('route-search-progress'),bar=$('route-search-bar');
  row.hidden=!progress||!!pending||!!preparing;
  if(progress){$('route-search-detail').textContent=progress.label;
    if(progress.budget){bar.max=progress.budget;bar.value=progress.count;}
    else bar.removeAttribute('value');
  }
}
$('route-status-retry').onclick=()=>{
  for(const key of ['water','glaciers','trails','streams','intermittentWater','vegetation','heatmap','copernicus'])if(state.data?.[key+'Status']==='error')state.data[key+'Status']=undefined;
  updateAttempts(true);renderAttempts();
};
function renderCostBreakdown(id,metrics) {
  const body=$(id),breakdown=metrics?.breakdown||{};
  body.closest('table').hidden=!Object.keys(breakdown).length;
  renderCostRows(body,metrics);
}
function renderRouteComparison(s,result,waiting) {
  const rows=[],hasRecording=!!(s&&state.data.recording),proposed=!waiting&&result?.status==='ok'?result:null;
  const recordedScore=hasRecording&&!waiting?recordedScores.result(s.id):null;
  const comparable=proposed?comparisonRouteResult(proposed,calculatedStats(proposed)):null;
  costComparison.update({studyKey:state.c.id,sectionKey:s?.id,sectionLabel:s?.name,result:proposed,settings:state.review.routing,
    proposed:comparable,
    recorded:recordedScore?.metrics?{metrics:recordedScore.metrics,feasible:recordedScore.feasible}:null});
  $('recorded-cost-panel').hidden=!hasRecording;
  if(hasRecording) {
    const score=waiting?null:recordedScores.result(s.id),recorded={...recordingStats(s.start,s.end)};
    if(state.data.recording.gaps.some(g=>g.afterIndex>=s.start&&g.afterIndex<s.end))recorded.ascent=recorded.descent=null;
    const pending=!!waiting||!score||['queued','running'].includes(score.status);
    rows.push(['Recorded',{...recorded,cost:score?.metrics?.cost},pending]);
    renderCostBreakdown('recorded-cost-breakdown',score?.metrics);
    $('recorded-cost-note').textContent=waiting||score?.message||'Scoring the plotted GPX with the current routing settings…';
    $('recorded-cost-note').classList.toggle('error',!!score&&(!['ok','queued','running'].includes(score.status)||score.feasible===false));
  }
  if(s)rows.push([comparable?.fallback?'Fallback route':'Proposed Route',comparable?{...comparable.stats,cost:comparable.fallback?null:proposed.metrics?.cost}:null,
    !!waiting||!result||['queued','running'].includes(result.status)]);
  for(const held of costComparison.heldFor(state.c.id,s?.id))rows.push([held.label+(held.fallback?' (outside limits)':held.partial?' (partial)':''),
    {...held.stats,cost:held.metrics?.cost},false]);
  $('attempt-comparison').hidden=!rows.length;
  $('attempt-comparison').querySelector('tbody').replaceChildren(...rows.map(([label,stats,pending])=>{
    const row=document.createElement('tr');
    const texts=[label,Number.isFinite(stats?.length)?(stats.length/1000).toFixed(2):'—',
      Number.isFinite(stats?.ascent)?Math.round(stats.ascent).toLocaleString():'—',Number.isFinite(stats?.descent)?Math.round(stats.descent).toLocaleString():'—',
      Number.isFinite(stats?.cost)?Math.round(stats.cost).toLocaleString():pending?'…':'—'];
    for(const text of texts){const cell=document.createElement('td');cell.textContent=text;row.append(cell);}
    return row;
  }));
  renderCostBreakdown('cost-breakdown',comparable?.metrics);
  const trailLength=proposed?.metrics.trailLength||proposed?.verifiedTerrainMetrics?.trailLength||0;
  const environment=proposed?.verifiedTerrainMetrics||proposed?.metrics;
  const satelliteNote=satelliteRoutingEnabled(state.review.routing)&&Number.isFinite(environment?.copernicusCoveragePercent)?` Satellite coverage along route: ${Math.round(environment.copernicusCoveragePercent)}%; ${(environment.copernicusUnknownLength/1000).toFixed(2)} km unknown/cloudy.`:'';
  $('cost-note').textContent=comparable?.fallback?'This fallback crosses routing exclusions. Its score is not comparable to routes within the limits.':proposed?`Relative score under the current settings; lower is preferred. ${proposed.overrides?.length?'Only verified legs have a cost; straight overrides are excluded. ':''}${(trailLength/1000).toFixed(2)} km follows mapped ${state.review.routing.includeRoads?'trails and roads':'trails'}.${satelliteNote}`:'Full-route cost is unavailable until all legs finish.';
}
let corridorCoveragePrevious=null;
const routeCorridor=createRouteCorridorControls({
  context(){
    const s=state.ready&&state.applicationMode==='routing'&&!studyEditor.previewing&&section(),r=s&&attempts.result(s.id);
    if(r?.status!=='ok'||state.c.publicDemo||state.c.id===foreignStudyCaseId)return null;
    const canadian=r.points.every(([x,y])=>x>=-141&&x<=-52&&y>=41&&y<=83),
      nsw=r.points.every(([x,y])=>x>=140.9&&x<=154&&y>=-37.6&&y<=-28.15),
      queensland=r.points.every(([x,y])=>x>=138&&x<=155&&y>=-29.5&&y<=-9);
    if(!canadian&&!nsw&&!queensland)return null;
    const settings=comparisonModel()?.routes.find(x=>x.id===s.id)?.settings||state.review.routing;
    return {caseId:state.c.id,generation:state.generation,sectionId:s.id,name:s.name,points:r.points,
      settings,anchors:s.waypoints.map(w=>w.point),overrides:r.overrides||[],bounds:state.c.bounds,
      canadian,nsw,mapterhorn:state.c.source?.id==='mapterhorn',spacing:state.c.source?.nativeSpacingMetres};
  },
  previewTerrain(){
    const buffer=state.data.buffer;
    return {grid:state.c.grid,buffer,source:{id:'cahrdem2',spacingMetres:2}};
  },
  preferences(settings){
    const input=profileInputs(settings);if(!input)return null;
    const {grid,buffer,dataKey,...rest}=input;return rest;
  },
  setGeometry(features){map?.getSource('route-corridor')?.setData({type:'FeatureCollection',features});},
  setDownloadGeometry(data){map?.getSource('corridor-downloads')?.setData(data);},
  setCoverageProvider(provider){
    const picker=$('dem-coverage-provider');
    if(provider!==null){
      if(corridorCoveragePrevious===null)corridorCoveragePrevious={value:picker.value,disabled:picker.disabled};
      picker.value=provider;picker.disabled=true;
    }else if(corridorCoveragePrevious!==null){
      picker.value=corridorCoveragePrevious.value;picker.disabled=corridorCoveragePrevious.disabled;
      corridorCoveragePrevious=null;
    }else return;
    demCoverageBrowser?.sync();
  },
  keep(ctx,points){
    const entry=currentEntry(),id=reviewId();
    const next=addRoute(entry.comparison,{id,kind:'imported',name:(ctx.name+' · Refined').slice(0,160),geometry:[points],settings:ctx.settings});
    checkpoint();entry.comparison=next;save();selectRoute(id);
  },
});

function renderAttempts() {
  if (!state.ready) return;
  renderStudyComparison();renderProfile();renderRoutingEnvironmentStatus();renderWaterDetails();
  const s=section(),result=s&&attempts.result(s.id),preparing=preparationStatus();
  if(!studyEditor.previewing)renderStudyPreparation(preparing);
  renderRouteStatus(result,preparing);routeCorridor.refresh();
  renderBackroadRoutingNote();
  const waiting=s&&attemptBeingEdited(s.id)?'Release the marker to update route costs.':preferenceMessage()||(preparing?'Waiting for prepared terrain…':'');
  renderRouteComparison(s,result,waiting);
  const lattice=result?.assumptions?.lattice?.approximateGroundMetres;
  const spacing=lattice?.length===2?`The search grid is approximately ${lattice.map(n=>n.toFixed(1)).join(' × ')} m on the ground.`:'The search grid is no finer than the supplied elevation pixels.';
  const mappedWaterNote=!state.c.water&&!state.data?.water?'No water polygons are available for this case.':state.review.routing.useWater===false?'Mapped water avoidance is turned off.':state.review.routing.weights.water===100?'Mapped water and its margin block crossing at 100%.':'Mapped water cost = metres inside water or its margin × 100 × p / (100 − p), where p is the avoidance percentage; crossing remains possible.';
  $('attempt-terrain-assumptions').textContent=`Uses the ${sourceResolution(state.c)}. ${spacing} Maximum ground slope is ${state.review.routing.maxSlopeDegrees}°; route slope is ${state.review.routing.maxRouteSlopeDegrees}°. Mapped trail${state.review.routing.includeRoads?' and road':''} edges and strong enabled heat can override slope limits. Every touched DEM cell is checked, including waypoint connections and smoothing. ${mappedWaterNote} Blocked anchors use marked local exit connectors; normal restrictions resume outside the exclusion. Explicit straight-line overrides bypass checks only between selected stops. Interpolating or sampling more closely does not add finer terrain detail.`;
  const labels={ok:'Ready',queued:'Queued',running:'Calculating…','outside-coverage':'Needs terrain','blocked-water':'Anchor in water','blocked-slope':'Anchor too steep','no-route':'No route','budget-exceeded':'Search limit',error:'Failed'};
  for (const tag of document.querySelectorAll('.attempt-status')) tag.textContent=attemptBeingEdited(tag.dataset.section)?'Editing…':preparing?(preparing.state==='error'?'Preparation failed':'Preparing terrain…'):labels[attempts.result(tag.dataset.section)?.status]||'Queued';
  if(s&&attemptBeingEdited(s.id)) {
    $('export-attempt').disabled=true;
    $('attempt-summary').textContent='Release the marker to recalculate this section.';
    $('attempt-summary').classList.remove('error');return;
  }
  $('retry-attempts').textContent=preparing?'Retry preparation':'Recalculate';
  $('retry-attempts').disabled=!currentEntry().segments.length||(!!preparing&&preparing.state!=='error');
  $('export-attempt').disabled=result?.status!=='ok';
  $('attempt-summary').classList.toggle('error',preparing?preparing.state==='error':!!result&&!['ok','queued','running'].includes(result.status));
  if(preferenceMessage()) {
    $('attempt-summary').textContent=preferenceMessage();$('export-attempt').disabled=true;
  } else if(preparing) {
    $('export-attempt').disabled=true;
    $('attempt-summary').textContent=coverageMessage(preparing)+(preparing.state==='error'?' Use Retry preparation to try again.':' Routing resumes when elevation and mapped water are ready.');
  } else if (!s) {
    const entries=currentEntry().segments.map(s=>attempts.result(s.id));
    const done=entries.filter(r=>r?.status==='ok').length;
    $('attempt-summary').textContent=entries.length?`${done}/${entries.length} attempts ready. Each selected ${isEndpointCase(state.c)?'variant':'section'} is routed separately. Select one to see its statistics or add required waypoints.`:'Add a section of the full recording to calculate an attempt.';
  } else if (result?.status==='ok') {
    let gap=false;
    if(state.data.recording) {
      gap=state.data.recording.gaps.some(g=>g.afterIndex>=s.start&&g.afterIndex<s.end);
    }
    $('attempt-summary').textContent=`A → ${s.waypoints.length?s.waypoints.map((_,i)=>i+1).join(' → ')+' → ':''}B · ${s.waypoints.length} required stop${s.waypoints.length===1?'':'s'}. Gain/loss samples the ${sourceResolution(state.c)} every 5 m; costs use the native terrain model.${gap?' Recorded gain/loss omitted because the GPX has a gap.':''}`;
    const trailLength=result.metrics.trailLength||result.verifiedTerrainMetrics?.trailLength||0;
    if(state.review.routing.useTrails)$('attempt-summary').textContent+=` ${(trailLength/1000).toFixed(2)} km on mapped ${state.review.routing.includeRoads?'trails and roads':'trails'}.`;
    if(result.constraintFallback)$('attempt-summary').textContent+=' Fallback route: red sections are outside your routing limits.';
    if(result.overrides?.length)$('attempt-summary').textContent+=` ${result.overrides.length} straight-line override${result.overrides.length===1?'':'s'} (dashed): water and terrain checks bypassed on those legs.`;
  } else {
    const progress=result?.progress;
    const count=progress?.expandedNodes??progress?.expanded;
    const anchorName=result&&Number.isInteger(result.anchorIndex)?(result.anchorIndex===0?'Start A':result.anchorIndex===s.waypoints.length+1?'End B':`Waypoint ${result.anchorIndex} (${s.waypoints[result.anchorIndex-1]?.name||'unnamed'})`):null;
    const missing=result?.status==='outside-coverage'&&anchorName?`${anchorName} is outside the prepared ${sourceResolution(state.c)} or needs missing cells.`
      :result?.status==='blocked-water'&&anchorName?`${anchorName} is in mapped water or on its shoreline. Move it onto land; it has not been snapped automatically.`
      :result?.status==='blocked-slope'&&anchorName?`${anchorName} touches ground above the ${result.maxSlopeDegrees}° slope limit. Move it or change the limit; it has not been snapped automatically.`:null;
    $('attempt-summary').textContent=missing||routeAnchorMessage(result,s.waypoints.length) || (result?.status==='running'?`Calculating “${s.name}”…${Number.isFinite(count)?` ${count.toLocaleString()} search steps.`:''}`:'Queued for terrain routing…');
    const complete=result?.completedLegs?.filter(leg=>leg?.status==='ok').length||0;
    $('attempt-summary').textContent+=` ${complete}/${s.waypoints.length+1} legs complete. Purple dashed joins have not been routed; export is available when the whole route is ready.`;
  }
  const w=state.review.routing.weights;
  $('attempt-weights').textContent=`Current cost starts with ${w.distance} × distance + ${w.ascent} × ascent + ${w.descent} × descent. Off-track weights: sidehilling ${w.crossSlope}, spur preference ${w.spur}, gullies ${w.gully}, steep grades ${w.steepGrade}. Spur shape looks 12, 32 and 64 m to each side of a point. ${state.review.routing.smoothing&&state.review.routing.smoothingStrength>0?`Smoothing strength s = ${state.review.routing.smoothingStrength} / 100; displacement is capped at 4 × s metres, while preserving required stops and mapped trail and road edges.`:'Smoothing is off.'} Each section has one shared 10,000,000-node search budget across all terrain legs. Up to four workers calculate waypoint legs concurrently, bounded by available memory; straight overrides need no search budget. Progress shows active workers, completed legs and budget use, not an estimated completion percentage. These starting weights have not been fitted to your hikes.`;
}
function routingConsiderationAvailability() {
  const c=state.c,data=state.data,satellite=overlayCatalog?.satelliteSources?.find(source=>source.id==='copernicus');
  const supported=data?.routingProviderKnown?['qld','nsw','canada','vic','world'].includes(data.routingProvider):state.manifest?.application?.qtopo===false?false:undefined;
  const polygonsAvailable=kind=>c?.[kind]?true:!c?undefined:
    data?.routingProviderKnown?supportsMappedPolygons(data.routingProvider,kind):state.manifest?.application?.qtopo===false?false:undefined;
  // A configured service whose discovery is pending or failed is not an
  // absent layer. Preserve its selections so a retry can recover them.
  const satellitePending=!overlayCatalog||satellite?.pending||satellite?.refreshFailed||satellite?.available===false&&!!satellite.acquisitionUrl;
  return {
    water:{available:polygonsAvailable('water'),hint:'Mapped water data is not available for this study.'},
    intermittentWater:{available:data?.routingProviderKnown?supportsTidalRouting(data.routingProvider)
      :state.manifest?.application?.qtopo===false?false:undefined,hint:'Mapped wetlands and tidal areas are unavailable for this study.'},
    vegetation:{available:data?.routingProviderKnown?supportsVegetationRouting(data.routingProvider):state.manifest?.application?.qtopo===false?false:undefined,hint:'Mapped vegetation is not supported by this study’s basemap.'},
    trails:{available:supported,hint:'Mapped trails are not supported by this study’s basemap.'},
    streams:{available:supported,hint:'Mapped streams are not supported by this study’s basemap.'},
    glaciers:{available:polygonsAvailable('glaciers'),hint:c?'Mapped glacier outlines are not available for this study.':'Choose a prepared study to use glacier data.'},
    heatmap:{available:overlayCatalog?(overlayCatalog.heatmapSources||[{id:'global'}]).some(source=>source.id===state.review.routing.heatmapSource):undefined,hint:'The selected Strava routing source is not configured.'},
    satellite:{available:satellitePending?undefined:!!(satellite?.available&&satellite?.routingEnvironment?.available),hint:satellite?.setupHint||'Configure Copernicus imagery to use satellite routing data.'},
  };
}
function enforceRoutingAvailability() {
  if(!state.review)return false;
  const result=excludeUnavailableConsiderations(state.review.routing,routingConsiderationAvailability());
  if(!result.warnings.length)return false;
  state.review.routing=result.settings;save();notice(result.warnings.join(' '),false,true);return true;
}
function renderHeatmapIntegrationControls() {
  const settings=state.review.routing;
  $('routing-heatmap-integration').checked=settings.heatmapAreaIntegration;
  $('routing-heatmap-integration').disabled=!settings.useHeatmap;
  for(const id of ['routing-heatmap-integration-width','routing-heatmap-integration-width-slider']) {
    $(id).value=settings.heatmapIntegrationWidthMetres;$(id).disabled=!settings.useHeatmap||!settings.heatmapAreaIntegration;
  }
  const input=heatmapProcessingForSource(settings.heatmapSource,settings.heatmapProcessing)==='processed'?'Processed':'Original';
  $('routing-heatmap-integration-help').textContent=`${input} heat · ${settings.heatmapIntegrationWidthMetres/2} m each side · costs only`;
}
function renderWeightControls() {
  enforceRoutingAvailability();
  renderRoutingHeatmapSources();
  for(const button of $('routing-mode').children)button.setAttribute('aria-pressed',String(button.dataset.mode===routingMode(state.review.routing).id));
  $('routing-heatmap-options').hidden=!state.review.routing.useHeatmap;
  renderHeatmapIntegrationControls();
  for(const [id,key]of [['max-route-slope','maxRouteSlopeDegrees'],['max-slope','maxSlopeDegrees']]) {
    const limit=$(id),slider=$(id+'-slider');
    for(const input of [limit,slider]) {
      input.min=SLOPE_LIMIT.min;input.max=SLOPE_LIMIT.max;input.step=SLOPE_LIMIT.step;
      input.value=state.review.routing[key];
    }
    const apply=input=>{
      try {
        const value=input.value===''?NaN:Number(input.value);
        state.review.routing=routingSettings({...state.review.routing,[key]:value});
        limit.value=slider.value=value;limit.setCustomValidity('');save();updateAttempts();renderAttempts();
      }catch(error){limit.setCustomValidity(error.message);notice(error.message,true,true);}
    };
    limit.onchange=()=>apply(limit);slider.oninput=()=>apply(slider);
  }
  $('consider-show-all').checked=evidenceDisplay.all!==false;
  considerationControls??=createRoutingConsiderations($('weight-controls'),{heatmapIntegration:$('routing-heatmap-integration').closest('.consideration-card'),smoothing:$('smooth-attempt').closest('.smoothing-settings'),sections:{activity:[$('routing-activity-controls')],terrain:[$('routing-slope-controls')]},afterSections:{vegetation:[$('routing-environment-dates')]},onChange:value=>applyRoutingSettings(value),onError:message=>notice(message,true,true),onUnavailable:message=>notice(message,false,true),onDisplayChange:(key,value)=>{
    if(key==='heatmap'){showRoutingHeatmap(value);renderWeightControls();return;}
    evidenceDisplay=evidenceDisplaySettings({...evidenceDisplay,[key]:value});
    try{localStorage.setItem('qtopo-routing-evidence-display',JSON.stringify(evidenceDisplay));}catch{}
    renderWeightControls();syncRoutingEvidence();
  }});
  considerationControls.update(state.review.routing,routingConsiderationAvailability(),{...evidenceDisplay,
    heatmap:overlayControls?.value.heatmap===true,heatmapRequired:state.applicationMode!=='map'&&state.review.routing.useHeatmap});
  const requested=state.review.routing.latticeSpacingMetres;
  $('search-grid').value=requested??'';
  $('search-grid-auto').disabled=requested===null;
  const grid=state.c?.grid?routeGridPlan(state.c.grid,state.review.routing):null;
  const gridSize=values=>{const rounded=values.map(n=>Number(n.toFixed(1)));return `${rounded[0]===rounded[1]?rounded[0]:rounded.join(' × ')} m`;};
  $('search-grid').placeholder=grid?`Auto · ${gridSize(grid.approximateGroundMetres)}`:'Auto';
  $('search-grid-actual').textContent=grid?`Using ${gridSize(grid.approximateGroundMetres)}${grid.coarsened?' · Auto area limit':''} · Prepared grid: ${gridSize(grid.nativeGroundMetres)}`:'';
  $('smooth-attempt').checked=state.review.routing.smoothing;
  for(const id of ['smooth-strength','smooth-strength-slider']){$(id).value=state.review.routing.smoothingStrength;$(id).disabled=!state.review.routing.smoothing;}
  renderRoutingEnvironmentStatus();
}
function renderRoutingHeatmapSources() {
  if(!state.review)return;
  const settings=state.review.routing,sources=overlayCatalog?.heatmapSources||[{id:'global',name:'Global heatmap',revision:''}];
  const selected=sources.find(source=>source.id===settings.heatmapSource);
  if(selected)settings.heatmapRevision=selected.revision||'';
  const current=overlayControls.value;
  const linked=visibleRoutingHeatmap(current,settings,state.applicationMode);
  if(linked!==current&&['heatmap','heatmapOpacity','heatmapSource','heatmapRevision','heatmapActivity','heatmapView'].some(key=>linked[key]!==current[key])){
    overlayControls.set(linked);
    try{localStorage.setItem('qtopo-review-overlays',JSON.stringify(overlayControls.value));}catch{}
    void applyMapOverlays();
  }
  const value={...routingOverlaySettings(overlayControls.value,settings),heatmap:overlayControls.value.heatmap};
  routingHeatmapControls??=attachHeatmapControls($('routing-heatmap-display'),{value,heatmapSources:sources,study:true,onChange:routingHeatmapChanged});
  routingHeatmapControls.setHeatmapSources(sources);routingHeatmapControls.set(value);
}
function reorderRequiredWaypoint({id,beforeId}) {
  if(!state.ready)return;
  const s=section();if(!s)return;
  const next=reorderWaypoints(s,id,beforeId);if(next===s)return;
  checkpoint();currentEntry().segments=currentEntry().segments.map(item=>item===s?next:item);changed();
}
function renderWaypoints() {
  const s=section();
  waypointReorder.cancel('');
  $('waypoint-list').replaceChildren();
  if(!s)return;
  $('add-waypoint').disabled=s.waypoints.length>=20;
  const hasRecording=!!state.data.recording;
  $('new-waypoint-mode').disabled=!hasRecording;
  if(!hasRecording)$('new-waypoint-mode').value='free';
  $('new-waypoint-mode').title=hasRecording?'Choose how a new waypoint is placed':'This study has no GPX to snap to';
  $('restore-summits').disabled=!(s.ignoredSummits?.length);
  s.waypoints.forEach((w,i)=>{
    const row=document.createElement('li'),number=document.createElement('span'),input=document.createElement('input'),label=document.createElement('div');
    row.dataset.waypointId=w.id;label.className='waypoint-label';
    number.className='waypoint-number';number.textContent=i+1;
    input.placeholder=`Stop ${i+1}`;input.value=waypointName(w,i)===input.placeholder?'':waypointName(w,i);input.maxLength=160;input.setAttribute('aria-label',`Waypoint ${i+1} name`);
    const automaticLabel=w.autoSummit?.kind==='ridge'?'Auto ridge crossing':'Auto summit';
    input.oninput=()=>{w.name=waypointName({name:input.value},i);if(w.autoSummit){w.autoSummit.edited=true;label.querySelector('.summit-tag').textContent=automaticLabel+' · edited';}save();renderProfile();};
    input.onchange=()=>{input.value=waypointName(w,i)===input.placeholder?'':waypointName(w,i);};
    label.append(input);
    const position=document.createElement('select');position.className='waypoint-position';position.setAttribute('aria-label',`Waypoint ${i+1} position mode`);
    for(const [value,text]of [['free','Free'],['gpx','Snap to GPX']]){
      const option=document.createElement('option');option.value=value;option.textContent=text;option.disabled=value==='gpx'&&!hasRecording;position.append(option);
    }
    position.value=waypointIsSnapped(w)?'gpx':'free';position.disabled=!hasRecording;
    position.title=hasRecording?'Free stays where you place it; Snap follows the selected GPX section':'Free waypoint; this study has no GPX to snap to';
    position.onchange=()=>{
      const next=position.value==='gpx'?snapWaypointToGpx(w,w.point,state.data.recording,s):freeWaypoint(w);
      if(!next){position.value=waypointIsSnapped(w)?'gpx':'free';return notice('This section has no continuous GPX segment to snap to. Choose Free or another section.',true,true);}
      checkpoint();s.waypoints=s.waypoints.map(item=>item.id===w.id?next:item);changed();
    };
    label.append(position);
    if(w.autoSummit){const tag=document.createElement('small');tag.className='summit-tag';tag.textContent=automaticLabel+(w.autoSummit.edited?' · edited':'');label.append(tag);}
    const handle=document.createElement('button');handle.type='button';handle.className='waypoint-reorder';handle.dataset.waypointReorder='';
    handle.setAttribute('aria-label',`Reorder waypoint ${i+1}`);handle.title='Drag to reorder; Space and arrow keys also work';handle.disabled=s.waypoints.length<2;
    const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label',`Remove waypoint ${i+1}`);
    remove.onclick=()=>removeWaypoint(w.id);
    row.append(number,label,handle,remove);
    $('waypoint-list').append(row);
  });
  waypointReorder.refresh();
  $('override-legs').replaceChildren(...sectionLegs(s).map(leg=>{
    const label=document.createElement('label'),input=document.createElement('input'),text=document.createElement('span');
    input.type='checkbox';input.checked=leg.straight;input.dataset.from=leg.from;input.dataset.to=leg.to;
    const a=leg.index===0?'A':String(leg.index),b=leg.index===s.waypoints.length?'B':String(leg.index+1);
    input.setAttribute('aria-label',`Straight line ${a} to ${b}`);
    text.textContent=`${a} → ${b}`;text.title=`${leg.fromLabel} → ${leg.toLabel}`;
    label.append(input,text);
    input.onchange=()=>{checkpoint();currentEntry().segments=currentEntry().segments.map(item=>item===s?setStraightLeg(s,leg.from,leg.to,input.checked):item);changed();};
    return label;
  }));
  const count=sectionLegs(s).filter(leg=>leg.straight).length;
  $('override-count').textContent=count?` · ${count} active`:'';
}
function renderStats() {
  const hidden=isEndpointCase(state.c)&&!alternative();
  for(const id of ['route-stats','stats-note'])$(id).hidden=hidden;
  if(hidden)return;
  const route=alternative(),[start,end]=selectedRange();
  const stats=route?routeStats(route.points,state.data.sample):recordingStats(start,end);
  $('stats-note').textContent=`Heights use the ${sourceResolution(state.c)} sampled every 5 m. ${stats.gaps?`${stats.gaps} recording gap(s) stay blank; distance includes straight gaps. `:''}${stats.coverage<1?`DEM coverage: ${Math.round(stats.coverage*100)}%; missing terrain stays blank. `:''}${!stats.complete?'Ascent/descent is unavailable for this range.':'Gain and loss are estimates.'}`;
  $('stat-length').textContent = stats.length >= 1000 ? `${(stats.length/1000).toFixed(2)} km` : `${Math.round(stats.length)} m`;
  $('stat-up').textContent = stats.ascent === null ? '—' : `${Math.round(stats.ascent)} m`;
  $('stat-down').textContent = stats.descent === null ? '—' : `${Math.round(stats.descent)} m`;
}
let profileKey,profileSnapshot;
function renderLoadingProfile({markers}) {
  if(state.ready)return;
  const distances=recordingDistances(markers.map(marker=>marker.point));
  const guides=markers.map((marker,i)=>({number:marker.label,
    name:marker.label==='A'?'Start':marker.label==='B'?'End':`Waypoint ${marker.label}`,
    distance:distances[i],partial:true}));
  elevationChart.update([],'Route elevations appear as legs are calculated.',guides,{provisional:true},'Loading elevation data…');
}
function renderProfile() {
  if(!state.ready)return;
  const series=[],s=section(),route=alternative();
  const result=s&&attempts.result(s.id),key=`${state.c.id}:${s?.id||'recording'}:${route?.id||''}`;
  const editing=s&&attemptBeingEdited(s.id),preparing=preparationStatus(),waiting=preferenceMessage();
  // Progress counters reuse their geometry arrays. Resample and align only
  // when a leg/preview changes, or the selected route/terrain/controls change.
  const snapshot=route?null:[state.data,state.data.sample,key,JSON.stringify(s),result?.status,
    result?.status==='ok'?result:null,result?.completedLegs,result?.status==='running'?result.provisionalLegs:null,
    !!editing,waiting,JSON.stringify(preparing),$('align-profile').checked,$('scale-profile').checked];
  if(snapshot&&profileSnapshot&&snapshot.every((value,i)=>value===profileSnapshot[i]))return;
  profileSnapshot=snapshot;
  if(editing&&profileKey===key){elevationChart.pending('Editing route…');return;}
  profileKey=key;
  let guides=[],axis={},note=`Heights use the ${sourceResolution(state.c)}. Missing terrain and GPX gaps stay blank.`;
  $('profile-align-control').hidden=!s||!state.data.recording||!!route;
  $('scale-profile').disabled=!$('align-profile').checked;
  if(route) {
    series.push({id:'drawn',label:'Drawn route',color:'#007f84',stats:routeStats(route.points,state.data.sample)});
  } else {
    let recorded=null;
    if(state.data.recording) {
      const [start,end]=selectedRange();recorded=recordingStats(start,end);
    }
    const current=s&&!editing&&!preparing&&!waiting?result:null;
    const endpoints=s&&sectionEndpoints(state.c,s,state.data.recording);
    const live=s&&routeAttemptProfile(current,[endpoints.start,...s.waypoints.map(w=>w.point),endpoints.end],calculatedStats);
    const profileResult=current?.status==='ok'?current:live?.result;
    if(profileResult) {
      let calculated=live?.stats||calculatedStats(profileResult);
      if(recorded) {
        const comparison=alignProfiles({recorded,calculated,recording:state.data.recording,section:s,result:profileResult,sample:state.data.sample,distances:state.data.distances,scaleByLength:$('scale-profile').checked});
        if($('align-profile').checked&&comparison.aligned) {
          recorded=comparison.recorded;calculated=comparison.calculated;guides=comparison.guides;
          axis={aligned:true,anchors:comparison.anchors};
          note='Both paths use the same DEM. The horizontal axis aligns shared waypoints; hover for each path’s actual distance. Gaps stay blank.';
          note+=$('scale-profile').checked?' Section widths follow proposed route lengths.':' Each shared section has equal width.';
        } else {recorded=comparison.rawRecorded;calculated=comparison.rawCalculated;guides=comparison.rawGuides;note+=' Horizontal distance is measured separately along each path.';}
        if(comparison.unmatchedNumbers.length)note+=` Stops ${comparison.unmatchedNumbers.join(', ')} are not matched as shared GPX anchors.`;
      } else {
        const distances=recordingDistances(profileResult.points);
        guides=s.waypoints.map((w,i)=>({number:i+1,name:w.name,distance:distances[profileResult.waypointIndices[i+1]]}));
        if(!live)calculated=profileWithAnchors(calculated,s.waypoints.map((w,i)=>({distance:guides[i].distance,coordinate:w.point,elevation:state.data.sample(w.point)})));
      }
      if(recorded)series.push({id:'gpx',label:'GPX section',color:GPX_SECTION_COLOR,stats:recorded});
      series.push({id:'attempt',label:'Proposed Route',color:'#7550b3',stats:calculated});
      if(live) {
        axis.provisional=true;
        note='Completed legs and live search paths use the same DEM. Dashed previews may change; uncalculated stretches stay blank. Distances and section widths are provisional until the route finishes.';
      } else if(current.overrides?.length)note+=' Includes your straight-line overrides.';
    } else {
      if(recorded)series.push({id:'gpx',label:s?'GPX section':'Full GPX',color:s?GPX_SECTION_COLOR:'#77857d',stats:recorded});
      note+=preparationStatus()?` ${coverageMessage(preparationStatus())}`:s?` ${attemptBeingEdited(s.id)?'Release the marker to recalculate.':result?.status==='queued'||result?.status==='running'?'Calculating route…':'No proposed route available.'}`:' Select a section to compare with its proposed route.';
    }
  }
  const guideRoute=series.find(item=>item.id==='attempt')||series[0];
  if(guideRoute)guides=[{number:'A',name:'Start',distance:0,travelDistance:0},...guides,
    {number:'B',name:'End',distance:guideRoute.stats.length,travelDistance:guideRoute.stats.actualLength??guideRoute.stats.length}];
  if(guideRoute?.stats.partial)guides=guides.map(guide=>({...guide,partial:true}));
  const status=s&&!route&&!editing&&(waiting||preparing||!result||['queued','running'].includes(result.status))?'Calculating route…':'';
  elevationChart.update(series,note,guides,axis,status);
}
$('align-profile').onchange=renderProfile;
$('scale-profile').onchange=renderProfile;

function renderRouteChoices() {
  const endpoint=isEndpointCase(state.c),single=endpoint&&currentEntry().segments.length===1;
  $('sections-title').textContent=single?'Route points':endpoint?'Route variants':'Selected sections';
  $('section-list').hidden=single;$('section-name').hidden=single;
  $('fit-section').textContent=endpoint?'Fit route':'Fit section';
  $('remove-section').hidden=single;
  $('show-route-points').hidden=!single||!!section();
}
function renderRoutes() {
  if (!state.ready) return;
  const route = alternative(), selectedSection=section(),endpoint=isEndpointCase(state.c);
  renderRouteChoices();
  const buttonFor = (id,label,tagText,kind,onClick) => {
    const button=document.createElement('button');button.className='route-row';button.setAttribute('aria-pressed',String(id===state.selected));
    const swatch=document.createElement('i');swatch.className=`swatch ${kind}`;
    const name=document.createElement('span');name.className='route-label';name.textContent=label;
    const tag=document.createElement('span');tag.className='route-tag';tag.textContent=tagText;
    if(id.startsWith('section:')){const status=document.createElement('span');status.className='attempt-status';status.dataset.section=id.slice(8);tag.append(status);}
    button.append(swatch,name,tag);button.onclick=onClick;return button;
  };
  $('section-list').replaceChildren(
    ...(!endpoint?[buttonFor('recorded','Full GPX',`${(state.data.distances.at(-1)/1000).toFixed(1)} km`,'context',()=>{selectRoute('recorded');fitBounds(state.c.fullBounds);})]:[]),
    ...currentEntry().segments.map(s=>buttonFor(`section:${s.id}`,s.name||'Untitled section',endpoint?'A → B':`${(state.data.distances[s.start]/1000).toFixed(2)}–${(state.data.distances[s.end]/1000).toFixed(2)}`,endpoint?'attempt':'recorded',()=>{selectRoute(`section:${s.id}`);fitSection();}))
  );
  $('section-controls').hidden=!selectedSection;
  for(const element of document.querySelectorAll('[data-study-endpoint-coordinate]'))element.hidden=!selectedSection;
  if(selectedSection){
    $('section-name').value=selectedSection.name;
    for(const [key,point]of Object.entries(sectionEndpoints(state.c,selectedSection,state.data.recording)))$(`edit-study-${key}`).value=`${point[1].toFixed(6)}, ${point[0].toFixed(6)}`;
    if(!endpoint){
      $('section-start').value=(state.data.distances[selectedSection.start]/1000).toFixed(3);
      $('section-end').value=(state.data.distances[selectedSection.end]/1000).toFixed(3);
      for(const id of ['section-start','section-end'])$(id).max=(state.data.distances.at(-1)/1000).toFixed(3);
    }
  }
  $('undo-all').disabled=!(state.histories.get(state.c.id)?.length);
  $('redo-all').disabled=!(state.redoHistories?.get(state.c.id)?.length);
  $('export-sections').disabled=endpoint||!currentEntry().segments.length;
  $('route-list').replaceChildren(...currentEntry().routes.map(r => {
    const button = document.createElement('button'); button.className='route-row'; button.setAttribute('aria-pressed', String(r.id===state.selected));
    const swatch = document.createElement('i'); swatch.className=`swatch ${r.id==='recorded'?'recorded':'alternative'}`;
    const name = document.createElement('span'); name.className='route-label'; name.textContent=r.name || 'Untitled alternative';
    const tag = document.createElement('span'); tag.className='route-tag'; tag.textContent=r.id==='recorded'?'GPX':r.draft?'DRAWING':'DRAWN';
    button.append(swatch,name,tag); button.onclick=()=>selectRoute(r.id); return button;
  }));
  $('edit-controls').hidden = !route;
  $('route-name').value = route?.name || '';
  $('route-notes').value = route?.notes ?? selectedSection?.notes ?? currentEntry().recordedNotes;
  $('finish').textContent = state.drawing ? 'Finish drawing' : 'Add more points';
  $('finish').disabled = state.drawing && (route?.points.length ?? 0) < 2;
  $('undo').disabled = !(state.histories.get(state.c.id)?.length);
  $('reverse').disabled = !route || route.points.length < 2;
  $('export-gpx').disabled = !route || route.points.length < 2;
  $('save-drawn-gpx').hidden=(!accountUser&&!savedPlaces?.canSaveGuest())||!route||route.points.length<2||state.c?.id===foreignStudyCaseId;
  $('draw-help').textContent = route ? (state.drawing ? 'Click to add points inside the terrain boundary. Drag points to adjust. Finish when ready.' : 'Drag a point to adjust the route. Add more points to extend it; reverse to compare the other direction.') : selectedSection ? `Reviewing “${selectedSection.name}”. Notes below belong to this section.` : 'The whole recording is visible. Select a section above to review it, or add a new section.';
  renderWaypoints(); renderGeometry(); renderStats(); renderAttempts();
}

$('case-select').onchange = $('draft-case-select').onchange = e => switchStudy(e.target.value).catch(error=>notice(error.message,true));
$('edit-study-area').onclick=()=>editStudyArea().catch(error=>notice(error.message,true));
function canRenameStudy(){
  if(!state.c||!state.ready||state.c.id===foreignStudyCaseId||state.applicationMode!=='routing'||state.preparingStudy||state.assetRefresh||studyEditor.previewing)return false;
  return accountUser?!state.c.publicDemo&&!!(accountStudies.has(state.c.id)||state.c.userStudy):guestStudyState.has(state.c.id)&&!!savedPlaces?.canSaveGuest();
}
function applyAccountStudyRename(item,expectedUpdated){
  if(accountUser){
    const current=accountStudies.get(item.caseId);
    if(current&&(current.id!==item.id||current.updated!==expectedUpdated))return false;
    for(const [id,record] of accountStudies)if(record.id===item.id&&record.updated===expectedUpdated)
      accountStudies.set(id,{...record,...item});
    accountStudies.set(item.caseId,{...current,...item});
    if(openedAccountStudy?.id===item.id&&openedAccountStudy.updated===expectedUpdated)
      openedAccountStudy={...openedAccountStudy,...item};
  }else{
    const current=guestStudyState.get(item.caseId);
    if(!current)return false;
    guestStudyState.set(item.caseId,{...current,name:item.name});
  }
  renderCaseOptions();
  if(state.c?.id===item.caseId&&state.applicationMode==='routing')document.title=`${item.name} · Bushbash review`;
  return true;
}
function studyDisplayName(c){
  return accountStudies.get(c.id)?.name||guestStudyState.get(c.id)?.name||c.title;
}
let renamingStudyId=null;
function isPublicDemoStudy(id){
  return !!id&&(state.manifest?.studyPicker?.demoCaseIds?.includes(id)||state.manifest?.cases.find(c=>c.id===id)?.publicDemo===true);
}
function syncDemoCopy(){
  const id=state.c?.id, show=!!state.manifest?.application?.qtopo&&state.applicationMode==='routing'&&isPublicDemoStudy(id)&&!studyEditor.previewing;
  $('demo-study-actions').hidden=!show;
  const button=$('save-demo-copy');
  button.disabled=!state.ready||accountAutosave.pending(id);
  const error=demoCopyErrors.get(id);
  button.textContent=!accountUser?'Sign in to save a copy':demoCopies.has(id)?'Open my copy':error?'Copy not saved':button.disabled&&state.ready?'Saving private copy…':'Save private copy';
  $('demo-copy-note').textContent=error||'Public demo · your edits don’t change the original.';
}
$('save-demo-copy').onclick=async()=>{
  if(!state.ready||!isPublicDemoStudy(state.c?.id)||studyEditor.previewing)return;
  if(!accountUser){document.querySelector('[data-account-trigger]')?.click();return;}
  const id=state.c.id,existing=demoCopies.get(id);
  if(existing){
    try{await refreshManifest();if(state.c?.id===id)await switchStudy(existing.caseId);}
    catch(error){notice(error.message,true,true);}
    return;
  }
  if(queueStudySave(true))accountAutosave.flush();
  syncDemoCopy();
};
function syncStudyRename(){
  syncDemoCopy();
  const enabled=canRenameStudy();
  $('rename-study').disabled=!enabled;
  if(!enabled||renamingStudyId!==state.c?.id){$('rename-study-form').hidden=true;renamingStudyId=null;}
}
function closeStudyRename(){
  $('rename-study-form').hidden=true;renamingStudyId=null;$('rename-study').focus();
}
$('rename-study').onclick=()=>{
  if(!canRenameStudy())return;
  renamingStudyId=state.c.id;
  const input=$('rename-study-name');input.value=pendingStudyNames.get(renamingStudyId)||studyDisplayName(state.c);input.setCustomValidity('');
  $('rename-study-form').hidden=false;input.focus();input.select();
};
$('cancel-study-rename').onclick=closeStudyRename;
$('rename-study-form').onkeydown=e=>{
  if(e.key==='Escape'){e.stopPropagation();closeStudyRename();}
};
$('rename-study-name').oninput=e=>e.currentTarget.setCustomValidity('');
$('rename-study-form').onsubmit=e=>{
  e.preventDefault();
  if(!canRenameStudy()||renamingStudyId!==state.c.id)return;
  const input=$('rename-study-name'),name=input.value.trim();
  if(!name||/[\x00-\x1f\x7f]/.test(name)){input.setCustomValidity('Enter a study name.');input.reportValidity();return;}
  if(name===studyDisplayName(state.c)&&!pendingStudyNames.has(state.c.id)){closeStudyRename();return;}
  if(accountUser){
    const value=currentStudySnapshot();
    if(!value)return;
    pendingStudyNames.set(value.caseId,name);
    value.name=name;
    const gpx=pendingStudyExports.get(value.caseId);if(gpx)value.gpx=gpx;
    accountAutosave.schedule(value.caseId,JSON.stringify(value));accountAutosave.flush();
  }else {
    if(!trackGuestStudy(true,name))return;
    $('case-select').selectedOptions[0].textContent=name;
    document.title=`${name} · Bushbash review`;
  }
  closeStudyRename();
};
$('delete-study').onclick=async()=>{
  const id=$('case-select').value;if(!id||state.c?.id!==id||id===foreignStudyCaseId||state.c.publicDemo)return;
  $('delete-study').disabled=true;
  try{const result=await studyEditor.deleteCase(id,studyDisplayName(state.c));if(!result.cancelled)notice(result.pending?'Study removed. File cleanup will finish after current preparation.':'Study deleted.',false,true);}
  catch(error){notice(error.message,true);}
  finally{$('delete-study').disabled=!state.c||!!state.preparingStudy||state.c.id===foreignStudyCaseId||!!state.c.publicDemo;}
};
$('fit').onclick = ()=>{if(mapShell.isPhone)routingLayout.beginMapInteraction();fit();};
$('fit-recording').onclick=()=>{if(isEndpointCase(state.c))return;if(mapShell.isPhone)routingLayout.beginMapInteraction();selectRoute('recorded');fitBounds(state.c.fullBounds);};
$('fit-section').onclick=()=>{if(mapShell.isPhone)routingLayout.beginMapInteraction();fitSection();};
$('show-route-points').onclick=()=>{const s=currentEntry().segments[0];if(s)selectRoute(`section:${s.id}`);};
$('add-section').onclick=()=>{
  if(!state.ready||isEndpointCase(state.c))return;
  if(currentEntry().segments.length>=50)return notice('Up to 50 sections can be selected.',true,true);
  state.drawing=false;state.picking={type:'new',start:null};
  routingLayout.beginMapInteraction();
  $('show-recorded').checked=true;applyLayers();
  notice('Click the START of a new section on the full recording. Escape cancels.');
};
for(const boundary of ['start','end']) {
  $(`pick-${boundary}`).onclick=()=>{
    if(!section())return;
    state.drawing=false;state.picking={type:boundary};$('show-recorded').checked=true;applyLayers();
    routingLayout.beginMapInteraction();
    notice(`Click the new ${boundary.toUpperCase()} on the map. Moves outside the terrain area need confirmation. Escape cancels.`);
  };
  $(`edit-study-${boundary}`).onchange=async e=>{
    const s=section();if(!s)return;
    try{if(!await commitStudyEndpoint(s,boundary,parseStudyCoordinate(e.target.value)))renderRoutes();}
    catch(error){notice(error.message,true,true);renderRoutes();}
  };
  $(`section-${boundary}`).onchange=e=>{
    const s=section(),value=Number(e.target.value);if(!s||isEndpointCase(state.c))return;
    if(!Number.isFinite(value)||value<0||value*1000>state.data.distances.at(-1)+1){renderRoutes();return notice('Use a distance within the full recording.',true,true);}
    const index=indexAtDistance(state.data.distances,value*1000);
    if((boundary==='start'&&index>=s.end)||(boundary==='end'&&index<=s.start)){renderRoutes();return notice('Start must come before end along the recording.',true,true);}
    checkpoint();s[boundary]=index;if(s.endpoints)s.endpoints[boundary]=state.data.recording.points[index].slice(0,2);changed();
  };
}
$('section-name').oninput=e=>{const s=section();if(!s)return;s.name=e.target.value;const model=comparisonModel()?.routes.find(r=>r.id===s.id);if(model)model.name=s.name;save();renderStudyComparison();const row=$('section-list').querySelector('[aria-pressed="true"] .route-label');if(row)row.textContent=s.name||'Untitled section';};
function waypointPlacementNotice() {
  notice(state.picking?.positionMode==='gpx'?'Click near the GPX to place a waypoint. Esc cancels.':'Click the map to place a waypoint. Esc cancels.');
}
$('new-waypoint-mode').onchange=()=>{
  if(state.picking?.type!=='waypoint')return;
  state.picking.positionMode=state.data.recording?$('new-waypoint-mode').value:'free';waypointPlacementNotice();
};
$('add-waypoint').onclick=()=>{
  if(!section()||section().waypoints.length>=20)return;
  state.drawing=false;state.picking={type:'waypoint',positionMode:state.data.recording?$('new-waypoint-mode').value:'free'};renderGeometry();
  routingLayout.beginMapInteraction();
  waypointPlacementNotice();
};
$('restore-summits').onclick=()=>{const s=section();if(!s||isEndpointCase(state.c))return;checkpoint();s.ignoredSummits=[];changed();};
$('retry-attempts').onclick=()=>updateAttempts(true);
function routingHeatmapChanged(value,intent) {
  overlayControls.set(value);routingOverlayChanged(overlayControls.value,intent);
}
function showRoutingHeatmap(visible=overlayControls.value.heatmap) {
  const display={...routingOverlaySettings(overlayControls.value,state.review.routing),heatmap:visible};
  overlayControls.set(visibleRoutingHeatmap(display,state.review.routing,state.applicationMode));
  routingHeatmapControls?.set(overlayControls.value);
  try{localStorage.setItem('qtopo-review-overlays',JSON.stringify(overlayControls.value));}catch{}
  void applyMapOverlays();
}
$('routing-heatmap-integration').onchange=e=>applyRoutingSettings({...state.review.routing,heatmapAreaIntegration:e.target.checked});
for(const id of ['routing-heatmap-integration-width','routing-heatmap-integration-width-slider'])$(id)[id.endsWith('slider')?'oninput':'onchange']=e=>{
  try{const value=e.target.value===''?NaN:Number(e.target.value);applyRoutingSettings({...state.review.routing,heatmapIntegrationWidthMetres:value});e.target.setCustomValidity('');}
  catch(error){e.target.setCustomValidity(error.message);notice(error.message,true,true);}
};
$('consider-show-all').onclick=event=>event.stopPropagation();
$('consider-show-all').onchange=event=>{
  evidenceDisplay=evidenceDisplaySettings({...evidenceDisplay,all:event.target.checked});
  try{localStorage.setItem('qtopo-routing-evidence-display',JSON.stringify(evidenceDisplay));}catch{}
  syncRoutingEvidence();syncRoutingOverlayVisibility();
};
$('smooth-attempt').onchange=e=>applyRoutingSettings({...state.review.routing,smoothing:e.target.checked});
for(const id of ['smooth-strength','smooth-strength-slider'])$(id)[id.endsWith('slider')?'oninput':'onchange']=e=>{
  try{const value=e.target.value===''?NaN:Number(e.target.value);applyRoutingSettings({...state.review.routing,smoothingStrength:value});e.target.setCustomValidity('');}
  catch(error){e.target.setCustomValidity(error.message);notice(error.message,true,true);}
};
$('search-grid').onchange=event=>{
  try{applyRoutingSettings({...state.review.routing,latticeSpacingMetres:event.target.value===''?null:Number(event.target.value)});event.target.setCustomValidity('');}
  catch(error){event.target.setCustomValidity(error.message);notice(error.message,true,2200);}
};
$('search-grid-auto').onclick=()=>{ $('search-grid').setCustomValidity('');applyRoutingSettings({...state.review.routing,latticeSpacingMetres:null}); };
$('reset-weights').onclick=()=>applyRoutingSettings();
function proposedRouteSnapshot(){
  const s=section();
  return completedRouteSnapshot(s,s&&attempts.result(s.id));
}
function completedRouteSnapshot(s,result){
  if(result?.status!=='ok')return null;

    const route={name:`${s.name} — Proposed Route`,notes:[s.notes,`Required stops: ${s.waypoints.map(w=>w.name).join(' → ')||'none'}. Provisional terrain routing with optional mapped trails and heatmap preferences; optional satellite vegetation and water indications are not passability validation.`,...routeWarningMessages(result,s.waypoints.length),`Routing settings: ${JSON.stringify(state.review.routing)}`,satelliteRoutingEnabled(state.review.routing)&&state.data.copernicus?`Satellite inputs: ${JSON.stringify(state.data.copernicus.provenance)}`:''].filter(Boolean).join('\n'),points:result.points};
  const blockedSegments=blockedRouteRanges(result);
  return {name:route.name,...(blockedSegments.length?{blocked:true}:{}),gpx:routeGpx(route,state.data.sample,`Proposed route from ${state.c.source.title} (${sourceResolution(state.c)}). Not a surveyed walking track.`,{overrides:result.overrides||[],anchorEscapes:result.anchorEscapes||[],blockedSegments,routeStops:s.waypoints})};
}
$('export-attempt').onclick=async()=>{
  try {
    const snapshot=proposedRouteSnapshot(),caseId=state.c?.id,generation=state.generation;
    if(!snapshot)return;
    if(snapshot.blocked&&!await askStudyAction({title:'Export fallback route?',message:'The red sections exceed your routing limits and may not appear red in another app.',action:'Export GPX'}))return;
    if(state.generation!==generation)return;
    showExport(`${caseId}-${snapshot.blocked?'fallback-route':'proposed-route'}.gpx`,snapshot.gpx,'application/gpx+xml');
  }
  catch(error){notice(error.message,true,true);}
};
let openedAccountStudy=null,foreignStudyCaseId=null,accountUser=null,profileRevision=null;
const demoCopies=new Map(),demoCopyErrors=new Map();
const accountStudies=new Map(),studyBaselines=new Map(),pendingStudyExports=new Map(),pendingStudyNames=new Map(),seenStudyExports=new WeakMap();
function captureStudyExport(allowNew=false){
  const id=state.c?.id;
  if(!accountUser||!id||id===foreignStudyCaseId||!state.ready||state.applicationMode!=='routing'||studyEditor.previewing||
    state.assetRefresh||drag||preparationStatus()||preferenceMessage()||
    (!allowNew&&!accountStudies.has(id)&&!accountAutosave.has(id)))return false;
  const current=section(),segments=currentEntry().segments;
  const candidates=current?[current,...segments.filter(s=>s!==current)]:segments;
  for(const s of candidates){
    const result=attempts.result(s.id);
    // A fallback has an explicit export confirmation instead of quietly
    // replacing the last GPX shown by Account.
    if(result?.status!=='ok'||blockedRouteRanges(result).length)continue;
    const key=id+':'+s.id;
    let seen=seenStudyExports.get(result);
    if(seen?.has(key))continue;
    if(!seen){seen=new Set();seenStudyExports.set(result,seen);}
    seen.add(key);
    try{
      const exported=completedRouteSnapshot(s,result);
      // An oversize or invalid generated export must not block waypoint saves.
      if(exported&&validStudyGpx(exported.gpx)){
        pendingStudyExports.set(id,exported.gpx);
        return true;
      }
    }catch{/* Leave the last successful export intact. */}
  }
  return false;
}
const studyFingerprint=snapshot=>JSON.stringify([snapshot.entry,snapshot.routing]);
async function accountWrite(path,value){
  const response=await fetch('/api/account/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-QTopo-Account':accountUser},body:JSON.stringify(value)});
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw Object.assign(new Error(result.error||'Server unavailable.'),{status:response.status});
  return result;
}
async function readAccountRoutingProfiles(username){
  const response=await fetch('/api/account/routing-profiles',{cache:'no-store',headers:{'X-QTopo-Account':username}});
  if(!response.ok)throw new Error('Could not load account profiles. Reload to try again.');
  const result=await response.json();
  if(!Number.isSafeInteger(result.revision)||result.revision<0)throw new Error('Invalid account profile revision.');
  return {profiles:validateRoutingProfiles(result.profiles),revision:result.revision};
}
const accountProfileRefresh=createAccountProfileRefresh({
  current:()=>accountUser&&state.review?{username:accountUser,revision:profileRevision}:null,
  busy:()=>accountAutosave.pending('profiles'),read:readAccountRoutingProfiles,
  apply(result){
    state.review.routingProfiles=result.profiles;profileRevision=result.revision;
    accountAutosave.markSaved('profiles',JSON.stringify(result.profiles));
    renderRoutingProfiles();
    profileNotice('Saved profiles updated. Current routing settings are unchanged.');
  },
});
const accountAutosave=createAccountAutosave({async write(key,value){
  if(key==='profiles'){
    if(profileRevision===null)throw new Error('Could not load account profiles. Reload to try again.');
    const result=await accountWrite('routing-profiles',{revision:profileRevision,profiles:value});profileRevision=result.revision;return;
  }
  const previous=accountStudies.get(key);
  const rename=pendingStudyNames.get(key);
  const {item}=await accountWrite('studies/save',{id:previous?.id,caseId:previous?.caseId||key,expectedUpdated:previous?.updated,name:rename||previous?.name||value.name,snapshot:value.snapshot,...(value.gpx?{gpx:value.gpx}:{})});
  if(rename&&pendingStudyNames.get(key)===rename)pendingStudyNames.delete(key);
  if(value.gpx&&pendingStudyExports.get(key)===value.gpx)pendingStudyExports.delete(key);
  accountStudies.set(key,item);accountStudies.set(item.caseId,item);
  if(!previous&&state.c?.id===key)void activateOpenedStudyProject(key,item);
  if(item.caseId!==key&&isPublicDemoStudy(key)){
    demoCopies.set(key,item);
    if(state.c?.id===key){window.setTimeout(syncDemoCopy,0);notice('Private copy saved. Open my copy to keep editing it.',false,true);}
  }
  studyBaselines.set(key,studyFingerprint(value.snapshot));
  if(rename){
    renderCaseOptions();
    if(state.c?.id===key&&state.applicationMode==='routing')document.title=`${item.name} · Bushbash review`;
  }
},status(key,message,error){
  if(key==='profiles'){profileNotice(message,error);if(!error)queueMicrotask(()=>void accountProfileRefresh.resume());}
  else if(state.c?.id===key){
    $('save-state').textContent=message;$('save-state').classList.toggle('error',error);
    if(isPublicDemoStudy(key)){
      if(error)demoCopyErrors.set(key,message);else demoCopyErrors.delete(key);
      window.setTimeout(syncDemoCopy,0);
    }
  }
}});
function queueStudySave(force=false){
  if(!accountUser)return false;
  // Demo edits are a sandbox until explicitly saved. Never overwrite an
  // existing private copy from a separate visit to the public seed.
  const demo=isPublicDemoStudy(state.c?.id);
  if(demo&&(!force||demoCopies.has(state.c.id)||accountAutosave.pending(state.c.id)))return false;
  const value=currentStudySnapshot();
  if(value&&force)captureStudyExport(true);
  const gpx=value&&pendingStudyExports.get(value.caseId);
  if(gpx)value.gpx=gpx;
  if(value&&(gpx||force||accountAutosave.has(value.caseId)||studyBaselines.get(value.caseId)!==studyFingerprint(value.snapshot)))accountAutosave.schedule(value.caseId,JSON.stringify(value));
  return !!value;
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')accountAutosave.flush();});
window.addEventListener('online',()=>accountAutosave.flush());
window.addEventListener('beforeunload',event=>{if(accountAutosave.pending()){event.preventDefault();event.returnValue='';}});
function currentStudySnapshot(){
  if(!state.ready||state.c?.id===foreignStudyCaseId||state.applicationMode!=='routing'||studyEditor.previewing||state.assetRefresh)return null;
  const center=map.getCenter(),saved=openedAccountStudy?.caseId===state.c.id?openedAccountStudy:null;
  return {id:saved?.id,updated:saved?.updated,caseId:state.c.id,name:pendingStudyNames.get(state.c.id)||studyDisplayName(state.c),
    snapshot:{entry:structuredClone(currentEntry()),routing:structuredClone(state.review.routing),
      view:{selected:state.selected,camera:[center.lng,center.lat,map.getZoom(),map.getBearing(),map.getPitch()]}}};
}
$('remove-section').onclick=()=>{const s=section();if(!s||(isEndpointCase(state.c)&&currentEntry().segments.length===1))return;checkpoint();currentEntry().segments=currentEntry().segments.filter(item=>item.id!==s.id);state.selected=defaultSelection();state.picking=null;changed();};
$('export-sections').onclick=()=>{try{showExport(`${state.c.id}-selected-sections.gpx`,selectedGpx(currentEntry(),state.data.recording),'application/gpx+xml');}catch(error){notice(error.message,true,true);}};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&state.picking){state.picking=null;notice('');renderGeometry();}});
for (const id of ['show-contours','show-recorded','show-attempts']) $(id).onchange = ()=>applyLayers();;
$('routing-basemap').onchange=async()=>{
  const profile=overlayCatalog?.profiles.find(p=>p.id===$('routing-basemap').value);
  if(overlayControls){
    overlayControls.set(basemapOverlaySettings(profile,overlayControls.value));
    try{localStorage.setItem('qtopo-review-overlays',JSON.stringify(overlayControls.value));}catch{}
  }
  renderBasemapCopyButtons();
  state.mapProvider=routingBasemapProvider().id;
  if(state.applicationMode)rememberMapDisplay();
  if(!map)return;const generation=state.generation,selection=++overlayGeneration;
  state.basemapLoading=selection;$('contour-detail').hidden=true;$('contour-detail').textContent='';
  try{
    if(studyEditor.previewing){await studyMap.refreshBasemap();return;}
    const center=map.getCenter(),base=await loadBasemap([center.lng,center.lat]);
    if(generation!==state.generation||selection!==overlayGeneration)return;
    if(state.ready){state.data.basemap=base;const loaded=new Promise(resolve=>map.once('style.load',resolve));map.setStyle(withRasterHillshade(caseStyle(state.c,state.data),basemapDisplayOverlays(routingBasemapProvider(),overlayControls.value)));await loaded;if(generation===state.generation&&selection===overlayGeneration)applyLayers();}
    else map.setStyle(withRasterHillshade(composeReviewStyle(base,map.getStyle()),basemapDisplayOverlays(routingBasemapProvider(),overlayControls.value)));
  }catch(error){if(generation===state.generation&&selection===overlayGeneration)notice(error.message,true);}
  finally{if(selection===overlayGeneration){state.basemapLoading=false;contourDetail();}}
};
$('routing-map-source').onchange=()=>{
  try{localStorage.setItem('qtopo-review-map-source',$('routing-map-source').value);}catch{/* Optional display preference. */}
  const provider=routingBasemapProvider();
  state.mapProvider=provider.id;
  if(state.applicationMode==='map')applyBasemapRegionView(map,provider,{recenter:true});
  return $('routing-basemap').onchange();
};
function renderBasemapCopyButtons() {
  const profile=overlayCatalog?.profiles.find(p=>p.id===$('routing-basemap').value),provider=routingBasemapProvider(),raster=provider.type==='raster';
  $('routing-basemap').disabled=!state.manifest.application?.qtopo||raster;
  $('routing-copy-basemap').disabled=!(raster?provider.raster:profile?.raster);
  $('routing-copy-unshaded').hidden=raster||!profile?.rasterNoHillshade;
  $('routing-copy-vector-shade').hidden=raster||!vectorHillshadeCopyProfile(overlayCatalog?.profiles,profile);
  $('routing-copy-glo30-shade').hidden=!glo30HillshadeCopyURL(profile,provider,overlayControls?.value.hillshadeOpacity);
  $('routing-copy-mapterhorn-shade').hidden=!mapterhornHillshadeCopyURL(profile,provider,overlayControls?.value.hillshadeOpacity);
  $('routing-copy-basemap').textContent=raster?'Copy basemap URL':basemapCopyLabel(profile);
}
copyIcon($('routing-copy-menu'),'Copy basemap URL');
for(const [id,variant,label]of [['routing-copy-basemap','raster','Copy basemap URL'],['routing-copy-vector-shade','vector','Copy basemap URL with vector hillshade'],['routing-copy-glo30-shade','glo30','Copy basemap URL with GLO-30 hillshade'],['routing-copy-mapterhorn-shade','mapterhorn','Copy basemap URL with Mapterhorn hillshade'],['routing-copy-unshaded','none','Copy basemap URL without hillshade']]) {
  $(id).onclick=async()=>{
    $(id).closest('details').open=false;
    const selected=overlayCatalog?.profiles.find(p=>p.id===$('routing-basemap').value);
    const profile=variant==='vector'?vectorHillshadeCopyProfile(overlayCatalog?.profiles,selected):selected;
    const provider=routingBasemapProvider();
    const url=variant==='glo30'?glo30HillshadeCopyURL(selected,provider,overlayControls?.value.hillshadeOpacity)
      :variant==='mapterhorn'?mapterhornHillshadeCopyURL(selected,provider,overlayControls?.value.hillshadeOpacity)
      :profile&&basemapRasterExportURL(profile,provider,location.origin,{unshaded:variant==='none'});
    if(!url)return;
    try{await navigator.clipboard.writeText(url);notice(`${label.replace(/^Copy /,'')} copied.`,false,true);}
    catch{void showCopyValue(label,url);}
  };
}
$('retry-context').onclick=async()=>{
  if(!state.c)return;
  const previous=state.data,key=caseDataKey(state.c);cache.delete(key);
  try{await refreshCaseAssets(state.c);}finally{
    if(state.data!==previous){releaseCopernicusInput(previous);if(previous.shade)URL.revokeObjectURL(previous.shade);}
    else cache.set(key,previous);
  }
};
for (const button of document.querySelectorAll('[data-interval]')) button.onclick = () => {
  state.interval = button.dataset.interval==='auto'?'auto':Number(button.dataset.interval);
  if(state.c){if(state.interval==='auto')delete contourPreferences.intervals[state.c.id];else contourPreferences.intervals[state.c.id]=state.interval;saveContourPreferences();}
  for (const item of document.querySelectorAll('[data-interval]')) item.setAttribute('aria-pressed',String(item===button));
  applyLayers();
};
$('new-route').onclick = () => {
  if (!state.ready) return;
  if (currentEntry().routes.length >= 50) return notice('This case already has 50 alternatives. Export a backup before removing any.',true,true);
  checkpoint();
  const route = { id:reviewId(),name:`Alternative ${currentEntry().routes.length+1}`,notes:'',draft:true,points:[] };
  currentEntry().routes.push(route); state.selected=route.id; state.drawing=true; state.picking=null;changed();
  routingLayout.beginMapInteraction();
};
$('finish').onclick = () => { const route=alternative(); if(!route)return; checkpoint(); route.draft=!route.draft; state.drawing=route.draft; changed(); if(state.drawing)routingLayout.beginMapInteraction(); };
function restoreRouteEdit(redo=false) {
  if(!state.ready||drag)return false;
  const past=state.histories,future=state.redoHistories??=new Map(),from=redo?future:past,to=redo?past:future;
  const previous=from.get(state.c.id)?.pop();if(!previous)return false;
  const destination=to.get(state.c.id)||[];
  destination.push({entry:structuredClone(currentEntry()),selected:state.selected});
  if(destination.length>30)destination.shift();to.set(state.c.id,destination);
  // Keep names and explanations typed since the geometry edit.
  state.review.cases[state.c.id]=restoreGeometryKeepingNotes(previous.entry,currentEntry());
  state.selected=previous.selected;state.drawing=alternative()?.draft??false;state.picking=null;changed();return true;
}
$('undo').onclick = $('undo-all').onclick = ()=>restoreRouteEdit();
$('redo-all').onclick=()=>restoreRouteEdit(true);
document.addEventListener('keydown',event=>{
  if(!(event.ctrlKey||event.metaKey)||event.altKey||document.querySelector('dialog[open]')||event.key.toLowerCase()!=='z'||event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')||studyEditor.previewing)return;
  if(restoreRouteEdit(event.shiftKey))event.preventDefault();
});
$('reverse').onclick = () => { const route=alternative(); if(!route)return;checkpoint();route.points.reverse();changed(); };
$('delete').onclick = () => { const route=alternative();if(!route)return;checkpoint();currentEntry().routes=currentEntry().routes.filter(r=>r.id!==route.id);state.selected=defaultSelection();state.drawing=false;changed(); };
$('route-name').oninput = e => { const route=alternative();if(!route)return;route.name=e.target.value;const model=comparisonModel()?.routes.find(r=>r.id===route.id);if(model)model.name=route.name;save();renderStudyComparison();const row=$('route-list').querySelector('[aria-pressed="true"] .route-label');if(row)row.textContent=route.name||'Untitled alternative'; };
$('route-notes').oninput = e => { if(!state.ready)return;const route=alternative()||section();if(route){route.notes=e.target.value;const model=comparisonModel()?.routes.find(r=>r.id===route.id);if(model)model.notes=route.notes;}else currentEntry().recordedNotes=e.target.value;save(); };
$('export-review').onclick=()=>{
  try {
    if(!state.ready||!state.c)return showExport('terrain-route-review.json',JSON.stringify(state.review,null,2),'application/json');
    if(state.c.id===foreignStudyCaseId)throw new Error('Open your own study to export a portable backup.');
    const title=studyDisplayName(state.c),file=title.replace(/[^a-z0-9]+/gi,'-').replace(/^-|-$/g,'').slice(0,100)||'route';
    const backup=createPortableStudy(state.c,state.data.recording,currentEntry(),state.review.routing,title);
    showExport(file+'.qtopo.json',JSON.stringify(backup),'application/json');
  }catch(error){notice(error.message,true);}
};
$('save-drawn-gpx').onclick=async()=>{
  const button=$('save-drawn-gpx'),route=alternative();
  if(button.disabled||(!accountUser&&!savedPlaces?.canSaveGuest())||!route||route.points.length<2||state.c?.id===foreignStudyCaseId)return;
  button.disabled=true;
  try{
    const gpx=routeGpx(route,state.data.sample,'Drawn in QTopo; not a validated walking track.');
    const body={kind:'route',name:route.name||'Drawn route',notes:route.notes||'',gpx};
    if(accountUser)await accountWrite('library/save',body);
    else savedPlaces.saveGuestItem(body);
    notice('Drawing saved as a GPX snapshot. Find it in Account → Projects.',false,true);
  }catch(error){notice(error.message,true,true);}
  finally{button.disabled=false;}
};
$('export-gpx').onclick = () => { try { showExport(`${state.c.id}-alternative.gpx`,routeGpx(alternative(),state.data.sample,`Drawn alternative; elevations sampled from ${state.c.source.title} (${sourceResolution(state.c)}). Not a surveyed walking track.`),'application/gpx+xml'); } catch(error){notice(error.message,true,true);} };
const routingHelpDialog=$('routing-help');
const routingHelp=attachSiteTour({dialog:routingHelpDialog,button:$('routing-help-open')});
const routingLayerGuide=$('routing-layer-guide');
$('routing-layer-guide-open').onclick=event=>{
  event.preventDefault(); // The info button must not toggle its enclosing summary.
  if(!routingLayerGuide.open)routingLayerGuide.showModal();
};
routingLayerGuide.addEventListener('keydown',event=>{
  // Preserve the native dialog cancel action without dismissing map editing UI.
  if(event.key==='Escape')event.stopPropagation();
});
$('close-export').onclick = () => $('export-dialog').close();
$('copy-export').onclick = async () => {
  try { await navigator.clipboard.writeText($('export-content').value); $('export-status').textContent='Copied. Paste into a file or share it for review.'; }
  catch { $('export-content').focus(); $('export-content').select(); $('export-status').textContent='Text selected. Use your browser’s Copy command.'; }
};
let importFile=null,importingBackup=false,portableDestination=null,profileImport=false;
const backupImportDialog=$('import-dialog');
backupImportDialog.addEventListener('cancel',event=>{if(importingBackup)event.preventDefault();});
function resetPortableDestination(){
  portableDestination=null;$('import-study-destination').hidden=true;
}
$('import-study-project').onchange=()=>{
  const creating=$('import-study-project').value===':new';$('import-new-project-label').hidden=!creating;
  if(creating)$('import-new-project').focus();
};
async function choosePortableDestination(body){
  const account=accountUser;
  if(!account){
    if(!state.manifest.application?.qtopo)return false;
    const session=await fetch('/api/account/session',{cache:'no-store'}).then(r=>r.json());
    if(session.enabled)throw new Error('Sign in first to choose a destination project.');
    return false;
  }
  const response=await fetch('/api/account/projects',{cache:'no-store',headers:{'X-QTopo-Account':account}});
  const projects=await response.json();
  if(!response.ok||account!==accountUser)throw new Error(projects.error||'Could not load your projects.');
  const picker=$('import-study-project');
  picker.replaceChildren(...projects.projects.map(project=>new Option(project.name,project.id)),new Option('Create a new project…',':new'));
  picker.value=projects.activeId||projects.defaultId||':new';
  $('import-study-name').textContent='Create a new copy of “'+body.title+'”.';
  $('import-new-project').value='';$('import-new-project-label').hidden=picker.value!==':new';
  $('import-study-destination').hidden=false;portableDestination={body,account};
  $('merge-import').textContent='Import study';picker.focus();
  return true;
}
async function submitPortableBackup(body){
  $('import-status').textContent='Starting terrain preparation for the new study…';
  accountAutosave.flush();
  await studyEditor.importPortable(body);
  backupImportDialog.close();
}
function resetBackupImportAction(){
  resetPortableDestination();
  $('merge-import').textContent=profileImport?'Import profiles':'Import as new study';
}
function openBackupImport({profiles=false}={}){
  profileImport=profiles;
  $('import-title').textContent=profiles?'Import routing profiles':'Import study backup';
  $('import-help').textContent=profiles?'Add saved profiles without changing the current route.':'Open a separate copy and watch its terrain prepare.';
  $('import-content').placeholder=profiles?'Or paste exported routing profiles…':'Or paste a QTopo study backup…';
  importFile=null;$('import-content').value='';$('import-status').textContent='';resetBackupImportAction();
  backupImportDialog.showModal();
}
$('import-routing-profiles').onclick=()=>openBackupImport({profiles:true});
$('new-study-import').onclick=()=>openBackupImport();
$('import-content').oninput=()=>{importFile=null;$('import-status').textContent='';resetBackupImportAction();};
$('close-import').onclick=()=>backupImportDialog.close();
$('import-review').onchange=event=>{
  const file=event.target.files[0];event.target.value='';if(!file||!state.review)return;
  const limit=profileImport?MAX_PORTABLE_REVIEW_BYTES:MAX_PORTABLE_STUDY_BYTES;
  resetBackupImportAction();$('import-content').value='';
  importFile=file.size<=limit?file:null;
  $('import-status').textContent=importFile?`Selected ${file.name}`:'The selected file is too large.';
};
$('merge-import').onclick=async()=>{
  if(importingBackup)return;
  importingBackup=true;$('merge-import').disabled=$('close-import').disabled=true;
  try {
    if(portableDestination){
      const target=portableDestination;
      if(target.account!==accountUser)throw new Error('The signed-in account changed. Reopen the import dialog.');
      let targetProjectId=$('import-study-project').value;
      if(targetProjectId===':new'){
        const name=$('import-new-project').value.trim();
        if(!name){$('import-new-project').focus();throw new Error('Enter a name for the new project.');}
        const {project}=await accountWrite('projects/create',{name,makeActive:false});
        if(target!==portableDestination||target.account!==accountUser)return;
        const picker=$('import-study-project');picker.add(new Option(project.name,project.id),picker.options.length-1);picker.value=project.id;
        $('import-new-project-label').hidden=true;targetProjectId=project.id;
      }
      if(!targetProjectId)throw new Error('Choose a destination project.');
      await submitPortableBackup({...target.body,targetProjectId});
      return;
    }
    const text=importFile?await importFile.text():$('import-content').value;
    const bytes=new Blob([text]).size;
    const limit=profileImport?MAX_PORTABLE_REVIEW_BYTES:MAX_PORTABLE_STUDY_BYTES;
    if(bytes>limit)throw new Error('This file exceeds the import size limit.');
    const imported=JSON.parse(text);
    if(!profileImport){
      if(imported?.type!==PORTABLE_STUDY_TYPE)throw new Error('Choose a study JSON created with Export study. Older review files are no longer supported.');
      const body=portableStudyRequest(imported);
      if(!await choosePortableDestination(body))await submitPortableBackup(body);
      else $('import-status').textContent='Confirm the destination project to start the import.';
      return;
    }
    if(imported?.type!==PROFILE_EXPORT_TYPE)throw new Error('Choose a QTopo routing profile JSON.');
    state.review.routingProfiles=mergeRoutingProfiles(state.review.routingProfiles,readRoutingProfileExport(imported),()=>reviewId());
    renderRoutingProfiles();saveProfileLibrary('Profiles imported. Choose one and Load to use it.');
    notice('Routing profiles imported. Current route settings are unchanged.',false,true);
    backupImportDialog.close();
  } catch(error){$('import-status').textContent=`Import failed: ${error.message}`;}
  finally{importingBackup=false;$('merge-import').disabled=$('close-import').disabled=false;}
};

function readout(coordinate,layer='',overlay='') {
  if(!state.ready&&!studyEditor.active&&state.applicationMode!=='map')return;
  const z=state.data?.sample([coordinate.lng,coordinate.lat])??null;
  setCoordinateReadout($('readout'),coordinate,[z===null?(state.applicationMode==='map'?'':'outside terrain'):`${z.toFixed(1)} m`,
    `z${map.getZoom().toFixed(1)}`,layer].filter(Boolean).join(' · '),overlay);
}

function nearestRecordingIndex(coordinate, pixel) {
  if(!state.data.recording)return null;
  const scale=Math.cos(coordinate.lat*Math.PI/180);let best=-1,error=Infinity;
  state.data.recording.points.forEach((p,i)=>{
    const d=((p[0]-coordinate.lng)*scale)**2+(p[1]-coordinate.lat)**2;
    if(d<error){error=d;best=i;}
  });
  if(best<0)return null;
  const projected=map.project(state.data.recording.points[best].slice(0,2));
  return Math.hypot(projected.x-pixel.x,projected.y-pixel.y)<=20?best:null;
}

let lastWaypointPlacement=-Infinity;
function removeWaypoint(id) {
  const s=section(),index=s?.waypoints.findIndex(w=>w.id===id)??-1;
  if(index<0)return;
  checkpoint();
  if(state.data.recording)Object.assign(s,removeRequiredWaypoint(s,id,state.data.summits,state.data.recording.points,state.data.distances));
  else s.waypoints=s.waypoints.filter(w=>w.id!==id);
  changed();notice(`Waypoint ${index+1} removed`,false,2200);
}
function addSmartWaypoint(point,positionMode='free',savedName=null) {
    const s=section();if(!s||s.waypoints.length>=20)return;
    const base={id:reviewId(),name:`Stop ${s.waypoints.length+1}`,point};
    const waypoint=positionMode==='gpx'?snapWaypointToGpx(base,point,state.data.recording,s):freeWaypoint(base,point);
    if(!waypoint)return notice('This section has no continuous GPX segment to snap to. Choose Free or another section.',true);
    const index=smartWaypointIndex(waypoint.point,sectionEndpoints(state.c,s,state.data.recording),s.waypoints);
    waypoint.name=savedName||`Stop ${index+1}`;
    checkpoint();s.waypoints.splice(index,0,waypoint);
    lastWaypointPlacement=performance.now();
    state.picking=null;changed();notice(`Waypoint ${index+1} added`,false,2200);
}
async function pickSectionPoint(event) {
  if(state.picking.type==='waypoint')return addSmartWaypoint([event.lngLat.lng,event.lngLat.lat],state.picking.positionMode);
  if(['start','end'].includes(state.picking.type)) {
    if(!section())return;
    const s=section(),point=[event.lngLat.lng,event.lngLat.lat],boundary=state.picking.type;
    try{checkStudyEndpoint(s,boundary,point);state.picking=null;notice('');if(!await commitStudyEndpoint(s,boundary,point))renderRoutes();}
    catch(error){notice(error.message,true,true);}
    return;
  }
  const index=nearestRecordingIndex(event.lngLat,event.point);
  if(index===null)return notice('Click directly on the full recorded line. Escape cancels.',false);
  if(state.picking.type==='new') {
    if(state.picking.start===null){state.picking.start=index;return notice(`Start: ${(state.data.distances[index]/1000).toFixed(2)} km. Now click the END of this section.`);}
    if(index===state.picking.start)return notice('Choose a different point for the end.');
    checkpoint();
    const s={id:reviewId(),name:`Section ${currentEntry().segments.length+1}`,notes:'',waypoints:[],start:Math.min(index,state.picking.start),end:Math.max(index,state.picking.start)};
    currentEntry().segments.push(s);state.selected=`section:${s.id}`;
  } else {
    const s=section(),boundary=state.picking.type;
    if(!s)return;
    if((boundary==='start'&&index>=s.end)||(boundary==='end'&&index<=s.start))return notice('Start must come before end along the recording. Use the distance fields for overlapping out-and-back lines.');
    checkpoint();s[boundary]=index;
  }
  state.picking=null;notice('');changed();
}

function approveTerrainExpansion(kind) {
  return askStudyAction({title:'Expand the terrain area?',message:`This ${kind} is outside the terrain area. Move it and download any terrain that’s missing.`,action:'Expand & move'});
}

async function commitStudyEndpoint(s,boundary,point) {
  checkStudyEndpoint(s,boundary,point);
  const {generation,c}=state,ends=sectionEndpoints(c,s,state.data.recording);
  if(!await acceptWaypointDrop({point:ends[boundary]},{point},displayedStudyBounds(c),()=>approveTerrainExpansion('route point')))return false;
  if(state.generation!==generation||state.c?.id!==c.id||state.applicationMode!=='routing'||!state.ready)return false;
  const current=section();
  if(current?.id!==s.id)return false;
  const now=sectionEndpoints(state.c,current,state.data.recording);
  if(['start','end'].some(k=>now[k][0]!==ends[k][0]||now[k][1]!==ends[k][1]))return false;
  checkpoint();current.endpoints={...ends,[boundary]:point};changed();return true;
}

function checkStudyEndpoint(s,boundary,point) {
  if(!['start','end'].includes(boundary)||!point.every(Number.isFinite)||Math.abs(point[0])>180||Math.abs(point[1])>=85.051129)throw new Error('Choose an endpoint within the map coordinate limits');
  const other=sectionEndpoints(state.c,s,state.data.recording)[boundary==='start'?'end':'start'];
  if(Math.hypot(point[0]-other[0],point[1]-other[1])<1e-7)throw new Error('Choose different start and end points');
}

function preferredRoutingStudyId() {
  if(!state.manifest.application?.qtopo)try{return localStorage.getItem('qtopo-review-last-case'+(accountUser?':'+accountUser:''));}catch{}
  return undefined;
}

async function start() {
  const initialParams=new URLSearchParams(location.search);
  const startupLocation=createStartupMapLocation();
  state.applicationMode=location.pathname==='/'&&document.body.dataset.sharedMap==='true'?'map':'routing';
  state.mapView=initialParams.get('mode')==='raster'?'raster':'vector';
  state.newStudyFromMap=initialParams.get('new')==='1';
  for(const button of $('map-view-modes').children) {
    button.setAttribute('aria-pressed',String(button.dataset.value===new URLSearchParams(location.search).get('mode')||(button.dataset.value==='vector'&&new URLSearchParams(location.search).get('mode')!=='raster')));
    button.onclick=()=>{state.mapView=button.dataset.value;renderRoutingMapSources(overlayCatalog);if(state.applicationMode==='map')applyBasemapRegionView(map,routingBasemapProvider());for(const other of $('map-view-modes').children)other.setAttribute('aria-pressed',String(other===button));void $('routing-basemap').onchange();};
  }

  for(const id of ['align-profile','scale-profile'])$(id).checked=true;
  const response=await fetch(reviewPath('/data/manifest.json'));if(!response.ok)throw new Error('Could not load terrain manifest');
  state.manifest=applyStudyDeletions(await response.json());
  if(!state.manifest.application?.qtopo)state.applicationMode='routing';
  $('qtopo-navigation').hidden=!state.manifest.application?.qtopo;
  setLiveSearchPreview();
  let savedOverlays,savedContours;
  try{savedOverlays=JSON.parse(localStorage.getItem('qtopo-review-overlays'));}catch{}
  try{savedContours=JSON.parse(localStorage.getItem('qtopo-review-contours'));}catch{}
  const displaySettings=routingDisplaySettings({overlays:savedOverlays,contours:savedContours});
  savedOverlays=state.applicationMode==='map'?basemapOverlaySettings(null,overlaysFromParams(initialParams),{initial:true,params:initialParams}):displaySettings.overlays;contourPreferences=displaySettings.contours;
  $('show-contours').checked=contourPreferences.source==='dem';
  $('contour-controls').hidden=contourPreferences.source!=='dem';
  for(const button of $('contour-source').children)button.setAttribute('aria-pressed',String(button.dataset.value===contourPreferences.source));
  overlayControls=attachOverlayControls($('routing-map-overlays'),{value:savedOverlays,browserRegionalAvailable:supportsBrowserRegional(),study:state.applicationMode!=='map',onChange:routingOverlayChanged,onRefreshSatelliteSources:refreshRoutingSatelliteSources});
  try{const saved=localStorage.getItem('qtopo-review-grey-outside');if(saved!==null)$('grey-outside').checked=saved==='true';}catch{}
  $('grey-outside').onchange=()=>{try{localStorage.setItem('qtopo-review-grey-outside',String($('grey-outside').checked));}catch{}studyMap?.setOutside(displayedStudyBounds(state.c),$('grey-outside').checked);};
  $('routing-mode').replaceChildren(...ROUTING_MODES.map(mode=>{
    const button=document.createElement('button');button.type='button';button.dataset.mode=mode.id;button.textContent=mode.label;
    button.onclick=()=>applyRoutingSettings(withRoutingMode(state.review.routing,mode.id));return button;
  }));
  for(const id of ['show-recorded','show-attempts'])layerOpacities[id]=attachLayerOpacity($(id),{onChange:applyLayers});
  layerOpacities['show-contours']={get value(){return Number($('contour-opacity').value)/100;}};
  $('contour-opacity').oninput=()=>{$('contour-opacity-value').value=$('contour-opacity').value+'%';applyLayers();};
  for(const button of $('contour-source').children)button.onclick=()=>{for(const other of $('contour-source').children)other.setAttribute('aria-pressed',String(button===other));contourPreferences.source=button.dataset.value;saveContourPreferences();$('show-contours').checked=button.dataset.value==='dem';applyLayers();};
  $('routing-basemap').disabled=!state.manifest.application?.qtopo;
  const catalogReady=state.manifest.application?.qtopo?fetch('/api/providers',{signal:AbortSignal.timeout(10000)}).then(r=>r.json()).then(catalog=>{
    overlayCatalog=catalog;backroads?.setEnabled(catalog.backroadStatus?.enabled);const previous=liveBasemapId(initialParams.get('profile')||(state.applicationMode==='map'?catalog.defaultProfile:null)||$('routing-basemap').value);
    overlayControls.setHeatmapSources(catalog.heatmapSources);
    setRoutingSatelliteSources(catalog.satelliteSources);
    const heatmapKey=state.review&&heatmapInputKey(state.review.routing);
    renderRoutingHeatmapSources();
    if(state.review&&heatmapKey!==heatmapInputKey(state.review.routing)){save();updateAttempts();}
    void applyMapOverlays();
    $('routing-basemap').replaceChildren(...catalog.profiles.filter(p=>isBasemap(p)&&!isCopyOnlyBasemap(p)&&(!p.hidden||p.id===previous)).map(p=>new Option(p.name,p.id)));
    $('routing-basemap').value=catalog.profiles.some(p=>p.id===previous)?previous:'default';
    renderRoutingMapSources(catalog);
    if(state.review){renderWeightControls();updateAttempts();}
    renderBasemapCopyButtons();
    if($('routing-map-source').value!=='auto'&&map)void $('routing-basemap').onchange();
  }).catch(()=>{overlayCatalogFailed=true;if(state.ready){updateAttempts();renderAttempts();}}):Promise.resolve();
  if(state.manifest.version!==2)throw new Error('Prepare a version 2 terrain review pack.');
  const initialCamera=navigationCamera();
  // Start preparing the selected Map basemap while account and study data load.
  // Routing (including direct saved study links) still installs its own style.
  const defaultMapCenter=[153,-27.4];
  const initialMapStyle=state.applicationMode==='map'?catalogReady.then(async()=>{
    try{return {style:withRasterHillshade(composeDraftStyle(await loadBasemap(initialCamera?.center||defaultMapCenter)),basemapDisplayOverlays(routingBasemapProvider(),overlayControls.value))};}
    catch(error){return {style:composeDraftStyle(null),error:error.message};}
  }):null;
  const studySession=await fetch('/api/account/session',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null);
  accountUser=studySession?.username||null;
  if(accountUser){
    const catalog=await fetch('/api/account/studies',{cache:'no-store'}).then(r=>r.ok?r.json():null).catch(()=>null);
    for(const item of catalog?.items||[]){
      accountStudies.set(item.caseId,item);
      if(isPublicDemoStudy(item.sourceCaseId))demoCopies.set(item.sourceCaseId,item);
    }
  }
  const legacyStorageKey=`qtopo-route-review-v1:${state.manifest.datasetId}`;
  storageKey=legacyStorageKey+(studySession?.username?':'+studySession.username:'');
  let saved;
  if(!isGuestRouting())try {
    saved=localStorage.getItem(storageKey);
    if(!saved&&!accountUser)for(const previous of state.manifest.compatibleDatasetIds||[]) {
      saved=localStorage.getItem(`qtopo-route-review-v1:${previous}`);if(saved)break;
    }
  } catch { /* Storage error is shown by save(). */ }
  try {state.review=saved?validateReview(JSON.parse(saved),state.manifest):emptyReview(state.manifest);}
  catch(error) {
    $('export-review').disabled=false;
    $('export-review').onclick=()=>showExport('terrain-review-unreadable-backup.json',saved,'application/json');
    throw new Error('Saved review could not be read. Export a backup before clearing this site’s browser storage. Nothing has been overwritten.');
  }
  const savedStudyId=initialParams.get('savedStudy');
  if(savedStudyId&&state.applicationMode==='routing'){
    const owner=initialParams.get('studyOwner'), foreign=owner&&owner!==accountUser;
    const endpoint=foreign?'/api/account/admin/studies/'+encodeURIComponent(owner):'/api/account/studies';
    const response=await fetch(endpoint+'/'+encodeURIComponent(savedStudyId),{cache:'no-store'});
    const result=await response.json();
    const item=result.item,c=state.manifest.cases.find(c=>c.id===item?.caseId);
    if(!response.ok||!c)throw new Error(result.error||'Saved study could not be opened. Prepare its terrain from Account first.');
    const candidate={...state.review,routing:item.snapshot.routing,cases:{...state.review.cases,[c.id]:item.snapshot.entry}};
    state.review=validateReview(candidate,state.manifest);openedAccountStudy=item;state.newStudyFromMap=false;
    if(foreign)foreignStudyCaseId=c.id;
    else accountStudies.set(c.id,item);
  }
  $('export-review').disabled=false;
  if(accountUser){
    state.review.routingProfiles=[];
    try{
      const result=await readAccountRoutingProfiles(accountUser);
      state.review.routingProfiles=result.profiles;profileRevision=result.revision;
      accountAutosave.markSaved('profiles',JSON.stringify(result.profiles));
    }catch(error){profileNotice(error.message,true);}
  }else if(!isGuestRouting())try {
    // The shared browser library is authoritative: an older terrain pack must
    // not resurrect a profile that was deleted while viewing another pack.
    const profiles=localStorage.getItem(PROFILE_STORAGE_KEY);
    if(profiles!==null)state.review.routingProfiles=validateRoutingProfiles(JSON.parse(profiles));
    else if(state.review.routingProfiles.length)localStorage.setItem(PROFILE_STORAGE_KEY,JSON.stringify(state.review.routingProfiles));
  } catch {profileNotice('Saved profiles could not be loaded. Profiles in this review are still available to export.',true);}
  renderRoutingProfiles();
  renderWeightControls();
  showRoutingHeatmap();
  renderCaseOptions();
  const initialMap=await initialMapStyle;
  const linkedCase=initialParams.get('openCase');
  if(linkedCase&&studySession?.admin&&state.manifest.studyPicker&&!state.manifest.studyPicker.ownCaseIds.includes(linkedCase)&&!state.manifest.studyPicker.demoCaseIds.includes(linkedCase))foreignStudyCaseId=linkedCase;
  const initialStudy=(state.applicationMode==='routing'&&linkedCase?visibleCases().find(c=>c.id===linkedCase):null)||initialRoutingStudy(visibleCases(),{
    mode:state.applicationMode,newStudy:state.newStudyFromMap,integrated:!!state.manifest.application?.qtopo,savedCaseId:openedAccountStudy?.caseId,
    preferredId:preferredRoutingStudyId(),
  });
  const center=initialStudy?[(initialStudy.bounds[0]+initialStudy.bounds[2])/2,(initialStudy.bounds[1]+initialStudy.bounds[3])/2]:defaultMapCenter;
  state.initialCamera=initialCamera;
  const savedCamera=openedAccountStudy?.snapshot?.view?.camera;
  if(savedCamera)state.initialCamera={center:savedCamera.slice(0,2),zoom:savedCamera[2],bearing:savedCamera[3],pitch:savedCamera[4]};
  const activeCacheStudy=()=>!isGuestRouting()&&state.applicationMode==='routing'&&!studyEditor.previewing&&state.c?.id!==foreignStudyCaseId?state.c?.id:null;
  studyCacheTracker=createStudyCacheTracker({getStudy:()=>activeCacheStudy()?{id:activeCacheStudy(),bounds:state.c.bounds}:null});
  installMapterhornSmoothing(maplibregl);
  map=new maplibregl.Map({container:'map',transformRequest:(url,type)=>{const regional=type==='Tile'?regionalTileURL(url,map?.getZoom()):url;return studyCacheTracker.request(type==='Tile'?(overlays?.transform(regional)||regional):regional,type);},style:initialMap?.style||{version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#e5e9dc'}}]},center,zoom:initialStudy?15:10,...state.initialCamera,maxZoom:24,minZoom:0,attributionControl:false,renderWorldCopies:false,pitchWithRotate:true,dragRotate:false});
  map.on('remove',()=>studyCacheTracker.dispose());
  attachShiftScrollPan(map);
  demCoverageBrowser=attachDEMCoverageBrowser(map,{
    container:$('dem-coverage-browser'),providerSelect:$('dem-coverage-provider'),status:$('dem-coverage-status'),
    legend:$('dem-coverage-legend'),sourceLink:$('dem-coverage-source'),retry:$('dem-coverage-retry'),
    isSuspended:()=>studyEditor.previewing,draftProvider:()=>studyEditor.active?draftCoverageProvider:null,
    draftView:{container:$('study-viewport-coverage'),status:$('study-viewport-coverage-status'),retry:$('study-viewport-coverage-retry')},
  });
  backroads=attachBackroadStatus(map,{container:$('backroad-status'),routingControl:$('routing-backroad-control'),onSelectionChange:backroadSelectionChanged,Popup:maplibregl.Popup,enabled:overlayCatalog?.backroadStatus?.enabled,beforeLayer:()=>['boundary','study-draft'].find(id=>map.getLayer(id))});
  renderBackroadRoutingNote();
  const mapReady=new Promise(resolve=>map.once('load',resolve));
  applicationNavigation=attachMapNavigation(map,{mayWriteCamera:startupLocation.mayWriteCamera,onNavigate:({mode,newStudy})=>{
    if(mode!=='map')startupLocation.cancel();
    return setApplicationMode(mode,{newStudy});
  },onError:error=>notice(error.message,true)});
  if(state.applicationMode==='map'){
    startupLocation.attach(map,{isBrowsing:()=>state.applicationMode==='map'&&location.pathname==='/'});
    $('routing-map-source').addEventListener('change',startupLocation.cameraInput);
    map.once('remove',()=>$('routing-map-source').removeEventListener('change',startupLocation.cameraInput));
  }
  attachRegionalTileRefresh(map);
  const routeLayerVisible=()=>state.applicationMode!=='map'&&state.ready&&!studyEditor.previewing&&$('show-attempts').checked&&(layerOpacities['show-attempts']?.value??1)>0;
  pendingRouteAnimation=createPendingRouteAnimation({map,isVisible:routeLayerVisible});
  blockedRouteAnimation=createBlockedRouteAnimation({map,isVisible:routeLayerVisible});
  let heatmapNotice='';
  const browserRegional=state.applicationMode==='map'
    ?installBrowserRegionalImagery(maplibregl,{onProcessed:()=>{map.getContainer().dataset.regionalCompute='browser';}}):null;
  overlays=createMapOverlays(map,{browserRegional,onSatelliteAcquisition:info=>overlayControls.setSatelliteAcquisition(info),onHeatmapStatus:message=>{
    if(message)notice(message,true);
    else if($('notice-message').textContent===heatmapNotice)notice('');
    heatmapNotice=message;
  }});processedHeatmap=createProcessedHeatmapDisplay(map,maplibregl,{onLayerOrder:()=>{if(state.applicationMode!=='map'&&!studyEditor.previewing)routingEvidence?.sync();},fetchImpl:(url,options)=>studyCacheFetch(activeCacheStudy())(url,options),loadHeatmap:(bounds,options)=>fetchHeatmap(bounds,{...options,fetchImpl:studyCacheFetch(activeCacheStudy())}),onStatus:text=>{overlayControls.setHeatmapStatus(text);routingHeatmapControls?.setHeatmapStatus(text);syncRoutingOverlayVisibility();}});
  routingEvidence=createRoutingEvidenceDisplay(map,{onStatus:renderEvidenceKey});
  map.on('style.load',()=>{originalOpacities.clear();void applyMapOverlays();if(state.ready&&state.c)void refreshDisplay(state.c);});
  if(state.manifest.application?.qtopo){const {createSharedMapExtras}=await import('/shared-map-extras.mjs');
  sharedMapExtras=createSharedMapExtras({map,container:$('shared-map-extras'),showOnMapContent:$('geographic-map-overlays'),getView:()=>{
    const value=overlayControls.value,profile=overlayCatalog?.profiles.find(item=>item.id===$('routing-basemap').value),provider=routingBasemapProvider();
    return {mode:provider.type==='raster'?'raster':state.mapView,zoom:map.getZoom(),provider:provider.id,profile:hillshadeProfile(value.hillshade)||profile?.id,overlay:value.hillshade!=='off',liveURL:profile?.rasterReady};
  },onProfiles:adoptMapProfiles});$('dem-coverage-standalone').remove();}
  syncApplicationControls();
  map.on('styledata',()=>{
    if(layerSyncFrame!==undefined)return;
    layerSyncFrame=requestAnimationFrame(()=>{layerSyncFrame=undefined;syncApplicationLayers();});
  });
  map.on('remove',()=>{if(layerSyncFrame!==undefined)cancelAnimationFrame(layerSyncFrame);layerSyncFrame=undefined;});
  const noticeLayout=new ResizeObserver(positionNotice);
  for(const id of ['route-hud','study-loading-card','study-preparation'])noticeLayout.observe($(id));
  window.addEventListener('resize',positionNotice);
  map.on('remove',()=>{noticeLayout.disconnect();window.removeEventListener('resize',positionNotice);});
  map.on('remove',()=>{processedHeatmap.dispose();routingEvidence.dispose();});
  map.on('remove',()=>{routingLayout.destroy();mapToolbar.destroy();mapShell.destroy();});
  state.mapProvider=routingBasemapProvider().id;
  map.on('moveend',()=>{
    const provider=routingBasemapProvider().id;
    if(state.applicationMode==='map'&&provider!==state.mapProvider){state.mapProvider=provider;void $('routing-basemap').onchange();}
    else if(overlayControls.value.hillshade!=='off')void applyMapOverlays();
  });
  if(state.applicationMode==='map')applyBasemapRegionView(map,routingBasemapProvider());
  new ResizeObserver(()=>{map.resize();if(state.applicationMode==='map')applyBasemapRegionView(map,routingBasemapProvider());}).observe($('map'));
  // Bottom controls are prepended: add the scale first to keep it underneath.
  map.addControl(new maplibregl.ScaleControl({maxWidth:110,unit:'metric'}),'bottom-right');
  const mapTerrain=attachMapTerrain(map,{position:'bottom-right'});
  map.addControl(createGlobeControl(),'bottom-right');
  map.addControl(createRouteRecenterControl(),'bottom-right');
  syncStudyLoadingMap();
  map.addControl(new maplibregl.NavigationControl({visualizePitch:true}),'bottom-right');
  map.addControl(createFindMyLocationControl(maplibregl.GeolocateControl),'bottom-right');
  map.addControl(collapsedAttributionControl(maplibregl.AttributionControl,{onTour:routingHelp.open}),'bottom-left');
  map.doubleClickZoom.disable();map.touchZoomRotate.disableRotation();
  studyMap=createStudyMap({map,Marker:maplibregl.Marker,onMove:(index,point)=>studyEditor.move(index,point),onBoundsChange:(bounds,options)=>studyEditor.changeBounds(bounds,options),onError:message=>notice(message,true),
    providerFor,getProfile:()=>$('routing-basemap').value||'readable',getSource:()=>$('routing-map-source').value||'auto',loadBasemap,
  });
  studyContextView=createStudyContext({map,makeMarker:({label,point})=>{
    const element=document.createElement('div');element.className=`study-draft-marker study-context-marker${label==='A'||label==='B'?' endpoint-marker':''}`;element.textContent=label;element.setAttribute('aria-label',`Route point ${label}`);
    return new maplibregl.Marker({element}).setLngLat(point).addTo(map);
  },readPreview:id=>{if(isGuestRouting())return null;try{return JSON.parse(localStorage.getItem(`qtopo-study-context:${id}`));}catch{return null;}},
    savePreview:(id,value)=>{if(isGuestRouting())return;try{localStorage.setItem(`qtopo-study-context:${id}`,JSON.stringify(value));}catch{/* The context preview is optional. */}},
    onGeometry:renderLoadingProfile,
  });
  attachMapSearch({map,Marker:maplibregl.Marker,lookup:createPlaceSearch({countryCode:null}),onChoose:result=>{
    startupLocation.cameraInput();
    studyEditor.chooseSearch(result);
    // Drafts expose an explicit “Add search result” action in the editor.
    if(!studyEditor.active)routingLayout.beginMapInteraction();
  }});
  map.on('error',e=>{if(!mapTerrain.isRetryingTile(e)&&e.sourceId!=='strava-heatmap'&&e.sourceId!==BACKROAD_SOURCE)notice(`Map error: ${e.error?.message||'Could not render terrain'}`,true);});
  comparisonImporter=attachComparisonImport({map,getStudy:()=>state.ready&&state.applicationMode==='routing'?{
    id:state.c.id,title:state.c.title,bounds:state.c.bounds,sourceName:state.c.source?.title,marginMetres:1,
  }:null,prepareBounds:prepareComparisonBounds,addImported:addImportedComparison,onNotice:notice});
  window.addEventListener('qtopo-project-changed',()=>{if(accountUser)void refreshManifest().catch(()=>{});});
  if(accountUser)listenRoutingProfilesChanged(()=>void accountProfileRefresh.refresh());
  savedPlaces=attachSavedPlaces({map,confirmAction:askStudyAction,attachAccountNavigation,createGuestProjectsStore,openGuestStudy,
    clearGuestStudies:()=>clearGuestRouting(),expireGuestStudies:()=>clearGuestRouting(true),
    Popup:maplibregl.Popup,onNotice:notice,parseCoordinate:parseStudyCoordinate,saveStudyNow:()=>{
      if(isGuestRouting())return trackGuestStudy(true);
      const queued=queueStudySave(true);accountAutosave.flush();return queued;
    },initialUsername:studySession?.username,
    canPick:()=>!studyEditor.active&&!state.picking&&!state.drawing&&!drag&&!suppressClick,
    canSaveStudy:()=>state.applicationMode==='routing'&&state.ready&&!!section()&&!studyEditor.active&&!state.picking&&!state.drawing,
    openMap:()=>applicationNavigation.navigate('map'),onStudyRenamed:applyAccountStudyRename,onOpenProject:activateProjectForOpenedItem,
  });
  map.on('click',e=>{
    if(savedPlaces?.pick(e)||savedPlaces?.editAt(e))return;
    if(state.applicationMode==='map'){if(!backroads.click(e))savedPlaces?.openAt(e);return;}
    // The second click belongs to the double-click gesture, not another edit.
    if(e.originalEvent?.detail>1){e.preventDefault();return;}
    if(studyEditor.active||state.picking||state.drawing||drag||suppressClick)e.preventDefault();
    if(studyEditor.active){if(suppressClick){suppressClick=false;return;}studyEditor.pick([e.lngLat.lng,e.lngLat.lat]);return;}
    if(drag)return;
    if(!state.ready){backroads.click(e);return;}
    if(suppressClick){suppressClick=false;return;}
    if(state.picking)return pickSectionPoint(e);
    if(!state.drawing) {
      const hits=map.queryRenderedFeatures(e.point,{layers:['alternatives','sections','attempts','blocked-route']});
      if(hits[0])selectRoute(hits[0].layer.id==='alternatives'?hits[0].properties.id:`section:${hits[0].properties.id}`);
      else backroads.click(e);
      return;
    }
    const route=alternative(),point=[e.lngLat.lng,e.lngLat.lat];if(!route)return;
    if(state.data.sample(point)===null)return notice('Draw inside the prepared terrain boundary.',false,true);
    if(route.points.length>=MAX_POINTS)return notice(`An alternative can have up to ${MAX_POINTS} points.`,true,true);
    let proposed;
    try { proposed=routeStats([...route.points,point],state.data.sample); }
    catch(error){return notice(error.message,true,true);}
    if(!proposed.complete)return notice('This segment crosses missing elevation data.',true,true);
    checkpoint();route.points.push(point);changed();
  });
  map.on('dblclick',e=>{
    if(state.applicationMode!=='routing'||savedPlaces?.justPicked())return;
    e.preventDefault();
    if(!state.ready||studyEditor.active||state.picking||state.drawing||drag||suppressClick||performance.now()-lastWaypointPlacement<600)return;
    const point=[e.lngLat.lng,e.lngLat.lat];
    if(!section()||state.data.sample(point)===null)return;
    if(map.queryRenderedFeatures(e.point,{layers:['ends','waypoints']}).length)return;
    addSmartWaypoint(point,state.data.recording?$('new-waypoint-mode').value:'free');
  });
  map.on('mousedown','vertices',e=>{
    if(!state.ready||state.picking||!alternative()||e.originalEvent.button!==0)return;
    e.preventDefault();checkpoint();drag={index:Number(e.features[0].properties.index),original:[...alternative().points[Number(e.features[0].properties.index)]]};
    map.dragPan.disable();map.getCanvas().style.cursor='grabbing';suppressClick=true;
    const move=ev=>{
      if(!drag)return;
      const point=[ev.lngLat.lng,ev.lngLat.lat];if(state.data.sample(point)===null)return;
      const points=alternative().points.map((p,i)=>i===drag.index?point:p);
      try {if(!routeStats(points,state.data.sample).complete)return;}catch{return;}
      alternative().points=points;renderGeometry();renderStats();
    };
    const stop=()=>{if(!drag)return;drag=null;map.off('mousemove',move);map.off('mouseup',stop);window.removeEventListener('mouseup',stop);map.dragPan.enable();changed();setTimeout(()=>{suppressClick=false;},0);};
    map.on('mousemove',move);map.once('mouseup',stop);window.addEventListener('mouseup',stop,{once:true});
  });
  map.on('mousedown','ends',e=>{
    const area=studyEditor.active&&studyEditor.editingArea,s=section();
    if(!s||!area&&(!state.ready||studyEditor.previewing)||state.picking||drag||e.originalEvent.button!==0)return;
    const boundary=e.features[0].properties.boundary,ends=sectionEndpoints(state.c,s,state.data.recording);
    const movement={boundary,generation:state.generation,next:null};
    const current=()=>state.generation===movement.generation&&state.applicationMode==='routing'&&section()?.id===s.id;
    e.preventDefault();drag=movement;
    map.dragPan.disable();map.getCanvas().style.cursor='grabbing';suppressClick=true;
    const move=ev=>{
      if(drag!==movement||!current())return;
      const point=[ev.lngLat.lng,ev.lngLat.lat];
      if(area){studyEditor.moveAreaEndpoint(boundary,point);map.getCanvas().style.cursor='grabbing';return;}
      try{checkStudyEndpoint(s,boundary,point);}catch{return;}
      movement.next=point;
      const preview={...ends,[boundary]:point};
      map.getSource('ends')?.setData(studyEndpointFeatures([preview.start,preview.end]));
    };
    const stop=async()=>{
      if(drag!==movement)return;
      drag=null;
      map.off('mousemove',move);map.off('mouseup',stop);window.removeEventListener('mouseup',stop);map.dragPan.enable();map.getCanvas().style.cursor='';
      try{if(!area&&current()&&movement.next&&!await commitStudyEndpoint(section(),boundary,movement.next)&&current())renderRoutes();}
      catch(error){if(current()){renderGeometry();notice(error.message,true);}}
      finally{setTimeout(()=>{suppressClick=false;},0);}
    };
    map.on('mousemove',move);map.once('mouseup',stop);window.addEventListener('mouseup',stop,{once:true});
  });
  for(const layer of ['ends','waypoints']){
    map.on('mouseenter',layer,()=>{if((state.ready||studyEditor.active&&studyEditor.editingArea)&&section()&&!drag&&!state.picking)map.getCanvas().style.cursor='grab';});
    map.on('mouseleave',layer,()=>{if(!drag)map.getCanvas().style.cursor=state.picking?PICK_CURSOR:'';});
  }
  map.on('contextmenu','waypoints',e=>{
    if(state.applicationMode!=='routing'||!state.ready||studyEditor.active||state.picking||state.drawing||drag)return;
    e.preventDefault();e.originalEvent?.preventDefault();
    removeWaypoint(e.features[0].properties.id);
  });
  map.on('mousedown','waypoints',e=>{
    const area=studyEditor.active&&studyEditor.editingArea;
    if(state.applicationMode!=='routing'||!area&&(!state.ready||studyEditor.previewing)||state.picking||drag||e.originalEvent.button!==0)return;
    const selected=section(),waypointId=e.features[0].properties.id,waypoint=selected?.waypoints.find(w=>w.id===waypointId);
    if(!waypoint)return;
    const movement={waypointId,sectionId:selected.id,caseId:state.c.id,generation:state.generation,next:null};
    e.preventDefault();drag=movement;
    map.dragPan.disable();map.getCanvas().style.cursor='grabbing';suppressClick=true;
    const move=ev=>{
      if(drag!==movement||state.generation!==movement.generation||state.applicationMode!=='routing')return;
      const point=[ev.lngLat.lng,ev.lngLat.lat];
      if(area){studyEditor.moveAreaWaypoint(waypointId,point);map.getCanvas().style.cursor='grabbing';return;}
      const next=previewWaypointMove(waypoint,point,state.data.recording,selected);
      if(!next)return;
      movement.next=next;
      map.getSource('waypoints')?.setData(waypointFeatures(selected.waypoints.map(w=>w.id===waypointId?next:w)));
    };
    const stop=async()=>{
      if(drag!==movement)return;
      drag=null;
      map.off('mousemove',move);map.off('mouseup',stop);window.removeEventListener('mouseup',stop);map.dragPan.enable();map.getCanvas().style.cursor='';
      try{if(!area)await finishWaypointDrag(movement);}
      catch(error){notice(error.message,true);}
      finally{setTimeout(()=>{suppressClick=false;},0);}
    };
    map.on('mousemove',move);map.once('mouseup',stop);window.addEventListener('mouseup',stop,{once:true});
  });
  const satelliteCursor=createSatelliteCursor(map,()=>({settings:overlayControls?.value,source:overlayCatalog?.satelliteSources?.find(s=>s.id==='copernicus')}));
  const stopCoordinates=attachMapCoordinates({map,element:$('readout'),render:readout,
    overlayReadout:position=>[satelliteCursor.read(position),position&&state.applicationMode!=='map'&&routingEvidence?.hover(position)].filter(Boolean).join(' · '),
    canCopy:()=>!studyEditor.active&&!state.picking&&!state.drawing&&!drag&&!suppressClick});
  map.on('remove',()=>{stopCoordinates();satelliteCursor.dispose();});
  map.on('remove',attachRoutingFooter({map:$('map'),panel:$('map-panel'),readout:$('readout'),profile:$('elevation-panel'),toolbar:$('map-toolbar')}));
  map.on('zoom',contourDetail);
  // The Map constructor already has its final style. Set up the empty study
  // UI without tearing that style down or waiting for its tiles to load.
  const startupNotice=$('notice-message').textContent;
  if(initialMap&&!studyEditor.active)showEmptyStudy({initialMap});
  await mapReady;
  routingHelp.enter();
  if(initialMap&&!initialMap.error&&$('notice-message').textContent===startupNotice)notice('');
  const first=initialStudy;
  save();if(first)$('case-select').value=first.id;
  // Enter the draft before unrelated jobs/manifest and basemap requests
  // complete. Let the retained map fetch its actual style in the background.
  const jobs=studyEditor.start();
  const opensDraft=state.applicationMode!=='map'&&(state.newStudyFromMap||!state.manifest.cases.length)&&!first;
  let display;
  if(opensDraft){
    if(!studyEditor.active){
      showEmptyStudy({initialMap:initialMap||{}});
      studyEditor.open();
    }
    if(state.manifest.application?.qtopo&&studyEditor.active&&!initialMap)void studyMap.refreshBasemap();
    else if(!studyEditor.active)display=showEmptyStudy();
  }else display=first?selectCase(first.id,{preserveCamera:!!state.initialCamera}):initialMap?null:showEmptyStudy();
  await Promise.all([display,jobs]);
  if(state.applicationMode==='map'&&initialParams.has('viewRoute')){
    try{await savedPlaces.openRouteLink(initialParams.get('viewRoute'),initialParams.get('route'),initialParams.get('owner'));}
    catch(error){notice(error.message,true);}
  }
  syncApplicationControls();
  if(state.newStudyFromMap&&studyEditor.active){const url=new URL(location.href);url.searchParams.delete('new');history.replaceState(null,'',url.pathname+url.search+url.hash);}
}
start().catch(error=>notice(error.message,true));
