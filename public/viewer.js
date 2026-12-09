import {installBrowserRegionalImagery,supportsBrowserRegional} from './bc-imagery-browser.mjs';
import {showCopyValue} from './action-dialog.mjs';
import {createMapOverlays,isBasemap,hillshadeProfile,watchSatelliteSources,withRasterHillshade} from './map-overlays.mjs';
import {attachOverlayControls} from './overlay-controls.mjs';
import {attachBackroadStatus,BACKROAD_SOURCE} from './backroad-status.mjs';
import {overlaysFromParams,overlaysToParams} from './heatmap-options.mjs';
import * as maplibregl from '/vendor/maplibre/maplibre-gl.mjs';
import { createStateSelector, selectPreview, previewProviders, providerForPreviewMode, regionalTileURL, attachRegionalTileRefresh, basemapRasterPreviewURL, basemapRasterExportURL, basemapOverlaySettings, basemapDisplayOverlays, basemapCopyLabel, liveBasemapId, isCopyOnlyBasemap, vectorHillshadeCopyProfile, glo30HillshadeCopyURL, mapterhornHillshadeCopyURL } from './preview.mjs';
import { attachMapSearch, createPlaceSearch } from './map-search.mjs';
import { attachContourStatus, addAvailableProfiles } from './contour-status.mjs';
import { attachReliefUpdates, reliefKey, reliefAttribution } from './relief-status.mjs';
import { reliefTileURL, refreshReliefTiles, refreshRasterTiles } from './relief-refresh.mjs';
import { attachMapCoordinates } from './map-coordinates.mjs';
import { createSatelliteCursor } from './satellite-environment.mjs';
import { updateNavigation } from './navigation.mjs';
import {navigationCamera,attachMapNavigation,attachShiftScrollPan} from './map-navigation.mjs';
import {createFindMyLocationControl,createStartupMapLocation} from './startup-map-location.mjs';
import { rasterPreviewStyle, splitRasterLabels } from './raster-preview.mjs';
import {copyIcon} from './copy-icon.mjs';
import {attachMapShell} from './map-shell.mjs';
import {attachMapToolbar} from './map-toolbar.mjs';
import {collapsedAttributionControl} from './map-attribution.mjs';
import {attachSiteTour} from './site-tour.mjs';
import {installMapterhornSmoothing,attachMapTerrain} from './map-terrain.mjs';
import {createGlobeControl} from './map-globe.mjs';
import {automaticPreviewProvider,applyBasemapRegionView,basemapSourceLabel} from './preview.mjs';
(async () => {
  const $ = id => document.getElementById(id);
  let activeMap;
  attachMapToolbar($('map-toolbar'));
  const shell=attachMapShell({panel:'#map-panel',toggle:'#map-panel-toggle',fullscreen:'#map-fullscreen-toggle',storageKey:'qtopo-viewer-panel',onResize:()=>activeMap?.resize()});
  const params = new URLSearchParams(location.search);
  const startupLocation=createStartupMapLocation();
  for(const [id,label]of [['copy-basemap-menu','Copy basemap URL'],['copy-live-url','Copy live hillshade URL']])copyIcon($(id),label);
  const groups = {
    Contours: /contour/i, Roads: /road|busway/i, Trails: /trail|path|aggregatedway/i,
    Reserves: /national.park|state.forest|nature.refuge|conservation|NPWSReserve/i,
    Places: /mountain|placepoint|populated.place|spotheight/i,
  };
  try {
    const response = await fetch('/api/providers');
    if (!response.ok) throw new Error('Could not load the map list.');
    const catalog = await response.json();
    updateNavigation(catalog);
    const initial = catalog.providers.find(p => p.id === catalog.defaultProvider);
    catalog.providers.unshift({ ...catalog.automatic, id: 'auto', name: 'Automatic', type: 'vector', center: initial.center, zoom: initial.zoom });
    let provider = catalog.providers.find(p => p.id === params.get('provider')) || catalog.providers[0];
    const findProfile = id => catalog.profiles.find(p => p.id === liveBasemapId(id) || p.aliases?.includes(liveBasemapId(id)));
    let profile = findProfile(params.get('profile')==='classic'?'readable':params.get('profile')) || findProfile(catalog.defaultProfile);
    if(!isBasemap(profile))profile=findProfile('readable');
    for (const p of catalog.profiles.filter(p => isBasemap(p)&&!isCopyOnlyBasemap(p)&&(!p.hidden || p === profile))) $('profile').add(new Option(p.name, p.id));
    $('profile').value = profile.id;
    let overlays;
    const initialOverlays=basemapOverlaySettings(profile,overlaysFromParams(params),{initial:true,mode:params.get('mode'),params});
    let satelliteWatcher;
    const overlayControls=attachOverlayControls($('map-overlays'),{value:initialOverlays,browserRegionalAvailable:supportsBrowserRegional(),heatmapSources:catalog.heatmapSources,satelliteSources:catalog.satelliteSources,onChange:()=>{if(selection)void switchStyle();},onRefreshSatelliteSources:async()=>{
      const response=await fetch('/api/providers?refreshSatellite=1',{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw new Error('Could not refresh Copernicus layers.');
      const fresh=await response.json(),failed=fresh.satelliteSources?.find(source=>source.id==='copernicus'&&source.refreshFailed);
      if(failed)throw new Error(failed.setupHint||'Could not refresh Copernicus layers.');
      if(!Array.isArray(fresh.satelliteSources))throw new Error('Could not read the refreshed layer list.');
      catalog.satelliteSources=fresh.satelliteSources;watchImagerySources();return fresh.satelliteSources;
    }});
    let selection, currentStyle, currentBase, shownRelief, reliefChanged=false, revision = 0, stateSelector;
    function watchImagerySources(){
      satelliteWatcher?.stop();satelliteWatcher=watchSatelliteSources(catalog.satelliteSources,{onSources:sources=>{
        catalog.satelliteSources=sources;overlayControls.setSatelliteSources(sources);if(selection)void switchStyle();
      }});
    }
    watchImagerySources();
    const requestedRasterTiles=new Map();
    $('mode').value = params.get('mode') === 'raster' ? 'raster' : 'vector';
    provider = providerForPreviewMode(catalog.providers, provider, $('mode').value);
    function syncProviderChoices() {
      $('provider').replaceChildren(...previewProviders(catalog.providers, $('mode').value).map(p => new Option(basemapSourceLabel(p), p.id)));
      $('provider').value = provider.id;
    }
    syncProviderChoices();
    function previewStyle({ provider: selected, mode }) {
      if (mode === 'vector') return `/styles/${profile.id}/${selected.id}.json`;
      let rasterURL = basemapRasterPreviewURL(profile,selected,location.origin);
      if (profile.contourRevision && ['auto', 'nsw'].includes(selected.id)) rasterURL += `${rasterURL.includes('?')?'&':'?'}contours=${profile.contourRevision}`;
      const relief = reliefKey(profile, selected.id);
      if (relief) rasterURL += `${rasterURL.includes('?') ? '&' : '?'}relief=${encodeURIComponent(relief)}`;
      const attribution = [selected.attribution, reliefAttribution(profile, selected.id)].filter(Boolean).join('; ');
      return withRasterHillshade(rasterPreviewStyle({url:rasterURL,glyphs:location.origin+'/fonts/{fontstack}/{range}.pbf',
        tileSize:selected.type==='raster'?selected.tileSize:512,bounds:selected.bounds,maxzoom:selected.maxzoom,attribution,
        splitLabels:splitRasterLabels(selected,overlayControls.value)}),basemapDisplayOverlays(selected,overlayControls.value));
    }
    // Resolve the actual camera after MapLibre restores the shared URL hash.
    // Start empty so automatic vector mode never briefly requests PNG tiles.
    installMapterhornSmoothing(maplibregl);
    const map = new maplibregl.Map({ container: 'map', style: { version: 8, sources: {}, layers: [] }, center: provider.center, zoom: provider.zoom, ...navigationCamera(), hash: !startupLocation.enabled, maxZoom:24,minZoom:0, attributionControl:false,
      transformRequest(url,type) {
        if(type!=='Tile')return {url};
        const regional=regionalTileURL(url,map.getZoom());
        const updated=overlays?.transform(regional)||regional;
        if(updated!==url)return {url:updated};
        // The browser's PNG preview also keeps its old pixels until replacements
        // arrive. Gaia still receives normal versioned server tile responses.
        if(selection?.mode==='raster'&&profile.relief&&url.startsWith(location.origin+'/')) {
          const target=new URL(url);
          if(target.searchParams.has('relief')) {
            target.searchParams.set('relief',reliefKey(profile,selection.provider.id));
            const match=/\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(target.pathname);
            if(match){const [z,x,y]=match.slice(1).map(Number),key=`${z}/${x}/${y}`;
              requestedRasterTiles.delete(key);requestedRasterTiles.set(key,{z,x,y});
              if(requestedRasterTiles.size>512)requestedRasterTiles.delete(requestedRasterTiles.keys().next().value);}
          }
          return {url:target.href};
        }
        return {url};
      } });
    activeMap=map;
    attachShiftScrollPan(map);
    map.addControl(createGlobeControl(),'bottom-right');
    const backroads=attachBackroadStatus(map,{container:$('backroad-status'),Popup:maplibregl.Popup,enabled:catalog.backroadStatus?.enabled});
    map.on('click',event=>backroads.click(event));
    attachMapNavigation(map,{writeMapAddress:startupLocation.enabled,mayWriteCamera:startupLocation.mayWriteCamera});
    startupLocation.attach(map);
    map.on('remove',()=>satelliteWatcher?.stop());
    attachRegionalTileRefresh(map);
    let heatmapNotice='';
    const browserRegional=installBrowserRegionalImagery(maplibregl,{
      onProcessed:()=>{map.getContainer().dataset.regionalCompute='browser';}
    });
    overlays=createMapOverlays(map,{browserRegional,onSatelliteAcquisition:info=>overlayControls.setSatelliteAcquisition(info),onHeatmapStatus:message=>{
      if(message){$('status').textContent=message;$('status').className='error';}
      else if($('status').textContent===heatmapNotice){$('status').textContent='';$('status').className='';}
      heatmapNotice=message;
    }});
    const applyOverlays=async()=>{if(!selection)return;const selected=selection,value=basemapDisplayOverlays(selected.provider,overlayControls.value);try{
      return await overlays.update({provider:selected.provider.id,...value,profiles:catalog.profiles,heatmapSources:catalog.heatmapSources,satelliteSources:catalog.satelliteSources});
    }catch(error){$('status').textContent=error.message;$('status').className='error';}};
    function loadStateSelector(){return stateSelector ||= fetch('/assets/basemap-regions.geojson').then(async response=>{
      if(!response.ok)throw new Error('Could not load the state boundary.');return createStateSelector(await response.json());
    }).catch(error=>{stateSelector=null;throw error;});}
    map.addControl(new maplibregl.NavigationControl(), 'top-right');
    const mapTerrain=attachMapTerrain(map);
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
    const siteTour=attachSiteTour({dialog:$('routing-help')});
    map.addControl(collapsedAttributionControl(maplibregl.AttributionControl,{onTour:siteTour.open}), 'bottom-left');
    map.addControl(createFindMyLocationControl(maplibregl.GeolocateControl), 'top-right');
    attachMapSearch({ map, Marker: maplibregl.Marker,lookup:createPlaceSearch({countryCode:null}),onChoose:()=>{startupLocation.cameraInput();if(shell.isPhone)shell.close();} });
    const visibility = Object.fromEntries(Object.keys(groups).map(k => [k, true]));
    for (const name of Object.keys(groups)) {
      const label = document.createElement('label'); label.className = 'check';
      const input = document.createElement('input'); input.type = 'checkbox'; input.checked = true;
      input.addEventListener('change', () => { visibility[name] = input.checked; applyLayers(); });
      label.append(input, name); $('layers').append(label);
    }
    function applyLayers() {
      for (const layer of map.getStyle()?.layers || []) {
        const names = [layer.id, layer['source-layer'] || ''].join(' ');
        const group = Object.keys(groups).find(k => groups[k].test(names));
        if (group && map.getLayer(layer.id)) map.setLayoutProperty(layer.id, 'visibility', visibility[group] ? 'visible' : 'none');
      }
    }
    function syncUI() {
      const raster = selection.mode === 'raster', selected = selection.provider;
      $('mode').value = selection.mode;
      $('mode').disabled = false;
      for(const button of $('map-view-modes').children){button.setAttribute('aria-pressed',String(button.dataset.value===selection.mode));button.disabled=false;}
      $('profile').disabled = provider.type === 'raster';
      overlayControls.setHillshadeIncluded(selected.bakedHillshade);
      $('provider-note').hidden=!selected.note;$('provider-note').textContent=selected.note||'';
      $('relief-status').hidden = selected.bakedHillshade || !hillshadeProfile(overlayControls.value.hillshade);
      $('copy-unshaded-url').hidden=provider.type==='raster'||!profile.rasterNoHillshade;
      $('copy-vector-shade-url').hidden=provider.type==='raster'||!vectorHillshadeCopyProfile(catalog.profiles,profile);
      $('copy-glo30-shade-url').hidden=!glo30HillshadeCopyURL(profile,selection?.provider||provider,overlayControls.value.hillshadeOpacity);
      $('copy-mapterhorn-shade-url').hidden=!mapterhornHillshadeCopyURL(profile,selection?.provider||provider,overlayControls.value.hillshadeOpacity);
      $('copy-url').textContent=provider.type==='raster'?'Copy basemap URL':basemapCopyLabel(profile);
      $('hillshade-delivery').hidden=provider.type==='raster'||!profile.rasterReady;
      $('hillshade-delivery').textContent=profile.overlay
        ? 'Hillshade only. Add the Gaia link above your normal map; it waits for available regional terrain and uses raster hillshade elsewhere.'
        : 'The browser updates as terrain arrives. The Gaia link waits for available regional terrain and uses raster hillshade elsewhere.';
      $('copy-live-url').hidden=provider.type==='raster'||!profile.rasterReady;
      $('layers').disabled = raster || profile.overlay;
      $('layers').style.opacity = raster || profile.overlay ? '0.45' : '1';
      $('status').textContent = ''; $('status').className = '';
      const currentParams=new URLSearchParams(location.search);
      overlaysToParams(currentParams,overlayControls.value);
      currentParams.set('profile', profile.id); currentParams.set('provider', provider.id); currentParams.set('mode', $('mode').value);
      history.replaceState(history.state, '', '/?' + currentParams.toString() + location.hash);
    }
    async function showRegions() {
      if (!selection || !map.isStyleLoaded()) return;
      if ($('regions').checked && !map.getSource('regions')) {
        map.addSource('regions', { type: 'geojson', data: '/regions.geojson' });
        map.addLayer({ id: 'regions-outline', type: 'line', source: 'regions', paint: { 'line-color': '#aa4938', 'line-width': 2 } });
        map.addLayer({ id: 'regions-label', type: 'symbol', source: 'regions', layout: { 'text-field': ['get', 'name'], 'text-size': 12, 'text-font': selection.provider.id === 'nsw' && selection.mode === 'vector' ? ['Public Sans Regular'] : ['Open Sans Regular', 'Arial Unicode MS Regular'] }, paint: { 'text-color': '#aa4938', 'text-halo-color': '#ffffff', 'text-halo-width': 1 } });
      }
      for (const id of ['regions-outline', 'regions-label']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', $('regions').checked ? 'visible' : 'none');
    }
    async function switchStyle() {
      const request = ++revision, selected = provider, mode = $('mode').value;
      try {
        // A hot-mounted preview or a cached catalog may still be served by the
        // preceding backend. Do not request a combined endpoint it lacks.
        const regional=automaticPreviewProvider(selected,catalog.providers,map.getCenter());
        const legacyState=regional.id==='auto'&&mode==='vector'&&!catalog.automatic.style?await loadStateSelector():null;
        const compatible=legacyState
          ? catalog.providers.find(p=>p.id===legacyState(map.getCenter()))||catalog.providers.find(p=>p.id==='qld')
          : regional;
        if (request !== revision) return;
        selection = selectPreview(compatible, mode);
        const contours = ['auto', 'nsw'].includes(selection.provider.id) ? profile.contourRevision || '' : '';
        const split=selection.mode==='raster'&&splitRasterLabels(selection.provider,overlayControls.value);
        const base = `${selection.provider.id}/${selection.mode}/${profile.id}/${contours}/${split?'split':'full'}`;
        const key = `${base}/${reliefKey(profile, selection.provider.id)}`;
        if (key === currentStyle) { syncUI();await applyOverlays();return; }
        syncUI();
        const dataset=selection.mode==='raster'?profile.relief:profile.relief?.[selection.provider.id];
        if(base===currentBase && profile.rasterReady && (selection.mode==='raster'||map.getSource('qtopo-relief'))) {
          currentStyle=key;const before=shownRelief;reliefChanged=true;
          if(selection.mode==='raster') await refreshRasterTiles({map,provider:selection.provider.id,before,after:dataset,
            requested:[...requestedRasterTiles.values()],grid:catalog.automatic.renderGrid,isCurrent:()=>currentStyle===key});
          else await refreshReliefTiles({map,provider:selection.provider.id,before,after:dataset,isCurrent:()=>currentStyle===key});
          if(currentStyle===key)shownRelief=dataset;
          return;
        }
        // Keep the camera and layer preferences when the selected state changes.
        requestedRasterTiles.clear();
        map.setStyle(previewStyle(selection));
        currentStyle = key;
        currentBase=base;shownRelief=dataset;reliefChanged=false;
      } catch (error) {
        if (request !== revision) return;
        $('status').textContent = error.message; $('status').className = 'error';
      }
    }
    map.on('style.load', () => { applyLayers(); showRegions();applyOverlays(); });
    map.on('error', e => {if(mapTerrain.isRetryingTile(e)||e.sourceId==='strava-heatmap'||e.sourceId===BACKROAD_SOURCE)return;console.error(e.error); $('status').textContent = 'Some map data could not load. Please try again shortly.'; $('status').className = 'error'; });
    const satelliteCursor=createSatelliteCursor(map,()=>({settings:overlayControls.value,source:catalog.satelliteSources?.find(s=>s.id==='copernicus')}));
    const stopCoordinates=attachMapCoordinates({map,element:$('coordinates'),overlayReadout:satelliteCursor.read});
    map.once('remove',()=>{stopCoordinates();satelliteCursor.dispose();});
    map.on('moveend', () => {
      // Selective refresh only touches visible tiles. On the next pan, discard
      // stale out-of-view relief cache while keeping visible textures in place.
      overlays.moved();
      const source=selection?.mode==='raster'?'topo':'qtopo-relief';
      if(reliefChanged&&map.getSource(source)){map.refreshTiles(source);reliefChanged=false;}
      if(provider.id==='auto')void switchStyle();else void applyOverlays();
    });
    $('provider').addEventListener('change', () => {
      startupLocation.cameraInput();
      provider = catalog.providers.find(p => p.id === $('provider').value);
      applyBasemapRegionView(map,provider,{recenter:true});void switchStyle();
    });
    for(const button of $('map-view-modes').children)button.onclick=()=>{
      $('mode').value=button.dataset.value;
      provider=providerForPreviewMode(catalog.providers,provider,$('mode').value);syncProviderChoices();applyBasemapRegionView(map,provider);void switchStyle();
    };
    $('profile').addEventListener('change', () => {
      profile = catalog.profiles.find(p => p.id === $('profile').value);
      overlayControls.set(basemapOverlaySettings(profile,overlayControls.value));
      switchStyle();
    });
    $('regions').addEventListener('change', showRegions);
    $('copy-url').addEventListener('click', async () => {
      $('copy-url').closest('details').open=false;
      const url=basemapRasterExportURL(profile,selection?.provider||provider,location.origin);
      try { await navigator.clipboard.writeText(url); $('status').textContent = provider.type==='raster'?`${provider.name} basemap URL copied.`:profile.rasterReady?'Finished hillshade URL copied.':`${profile.name} basemap URL copied.`; }
      catch { void showCopyValue('Copy basemap URL',url); }
    });
    $('copy-live-url').addEventListener('click',async()=>{
      try{await navigator.clipboard.writeText(profile.raster);$('status').textContent=profile.overlay?'Live overlay URL copied. Tiles stay transparent while terrain prepares.':'Live Hillshade URL copied. Early tiles may contain the base map while terrain prepares.';}
      catch{void showCopyValue('Copy this live preview URL',profile.raster);}
    });
    $('copy-unshaded-url').onclick=async()=>{
      $('copy-unshaded-url').closest('details').open=false;
      const url=basemapRasterExportURL(profile,selection?.provider||provider,location.origin,{unshaded:true});
      try{await navigator.clipboard.writeText(url);$('status').textContent='Basemap URL without hillshade copied.';}
      catch{void showCopyValue('Copy basemap URL without hillshade',url);}
    };
    $('copy-vector-shade-url').onclick=async()=>{
      $('copy-vector-shade-url').closest('details').open=false;
      const copied=vectorHillshadeCopyProfile(catalog.profiles,profile);
      if(!copied||provider.type==='raster')return;
      const url=basemapRasterExportURL(copied,selection?.provider||provider,location.origin);
      try{await navigator.clipboard.writeText(url);$('status').textContent='Basemap URL with vector hillshade copied.';}
      catch{void showCopyValue('Copy basemap URL with vector hillshade',url);}
    };
    $('copy-glo30-shade-url').onclick=async()=>{
      $('copy-glo30-shade-url').closest('details').open=false;
      const url=glo30HillshadeCopyURL(profile,selection?.provider||provider,overlayControls.value.hillshadeOpacity);if(!url)return;
      try{await navigator.clipboard.writeText(url);$('status').textContent='Basemap URL with GLO-30 hillshade copied.';}
      catch{void showCopyValue('Copy basemap URL with GLO-30 hillshade',url);}
    };
    $('copy-mapterhorn-shade-url').onclick=async()=>{
      $('copy-mapterhorn-shade-url').closest('details').open=false;
      const url=mapterhornHillshadeCopyURL(profile,selection?.provider||provider,overlayControls.value.hillshadeOpacity);if(!url)return;
      try{await navigator.clipboard.writeText(url);$('status').textContent='Basemap URL with Mapterhorn hillshade copied.';}
      catch{void showCopyValue('Copy basemap URL with Mapterhorn hillshade',url);}
    };
    applyBasemapRegionView(map,provider);
    map.on('resize',()=>applyBasemapRegionView(map,provider));
    const styleReady=switchStyle();
    siteTour.enter();
    await styleReady;
    if (innerWidth < 600) $('map-controls').open = false;
    const updateProfiles = available => {
      const merged=addAvailableProfiles($('profile'),catalog.profiles.filter(isBasemap),available.filter(isBasemap).map(p=>isCopyOnlyBasemap(p)?{...p,hidden:true}:p));
      catalog.profiles=[...merged,...available.filter(p=>!isBasemap(p))];
      profile = catalog.profiles.find(p => p.id === profile.id);
      switchStyle();
    };
    attachReliefUpdates({ onProfiles: updateProfiles, element: $('relief-status'), getView: () => {const value=basemapDisplayOverlays(selection?.provider,overlayControls.value);return {provider:selection?.provider.id,zoom:map.getZoom(),profile:hillshadeProfile(value.hillshade)||profile.id,overlay:value.hillshade!=='off'};} });
    attachContourStatus({ panel: $('map-controls'),
      available: catalog.profiles.some(p => p.id === 'nsw-2m'),
      revision: catalog.profiles.find(p => p.id === 'nsw-2m')?.contourRevision,
      onProfiles: updateProfiles,
    });
  } catch (err) { $('status').textContent = err.message; $('status').className = 'error'; }
})();
