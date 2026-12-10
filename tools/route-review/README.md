# Terrain route review

A terrain-routing workspace with a public shared study library when embedded in QTopo. The standalone development harness remains local-only. Recording cases show the full original GPX and editable sections; endpoint cases use supplied coordinates with draggable start/end anchors. Both support required waypoints, manually drawn alternatives and provisional automated terrain attempts. Source resolution, credits and contour intervals are shown per case; the Queensland examples use verified **1 m LiDAR**, while the British Columbia endpoint example uses **30 m MRDEM** terrain.

The viewer is included in QTopo at `/routing/`, using its existing Queensland tile endpoint, normalization and cache. Personal GPXs, DEMs and reviews stay outside Git and the image. A fresh install starts with an empty library and offers **New route study** immediately. Routing is public and does not require management-network settings. Those settings protect raw server logs only. Visitors share prepared studies and can create or permanently delete them; route edits and reviews remain in each browser. Existing installations can continue setting `REVIEW_DATA_DIR` to a prepared pack. Without that override, the persistent library identity is initialized in `/data/routing/base`, and studies are stored in `/data/routing/studies`. `REVIEW_ENABLED=0` disables routing. The local development runner below extends the published `pkai3/qtopo-server:latest` image.

Hold **Shift** and swipe with two fingers to pan the map in any direction without zooming. Native trackpad momentum continues the pan after you release Shift. A new swipe without Shift immediately resumes zooming in browsers that expose `WheelEvent.momentum`; older browsers use a 200 ms idle boundary. Pinch zoom is unchanged.

Shift panning shares the native drag processing and render loop, keeping the movement active until the swipe and its momentum finish. Terrain resolution and overlays update at the gesture boundaries rather than once per wheel event.

## Prepare the Queensland recording pack

Requirements: Python 3, GDAL command-line tools and [Tippecanoe](https://github.com/felt/tippecanoe). The source folder must contain `{lizard-point,middle-ridge,barney-gwayala}-terrain/{elevation.tif,metadata.json}` and `trimmed/{id}-example.{gpx,json}`. Full originals are supplied separately or in `SOURCE/originals`. Inputs are deliberately not distributed with this repository.

```sh
python3 scripts/prepare-qld-review.py \
  --source /absolute/path/to/review-inputs \
  --originals /absolute/path/to/originals \
  --selections /absolute/path/to/selections.json \
  --output /absolute/path/to/qld-review-v2
```

The optional selections file maps each case ID to an array of `{ "id": "ridge", "name": "Ridge section", "start": 160, "end": 988 }`. Indices are inclusive, zero-based original GPX point indices. Without it, the earlier trim supplies the initial selection. To preserve reviews when expanding the same terrain crops, pass `--previous-pack /absolute/path/to/prior-pack`; preparation verifies original GPX identity and that the new bounds contain the old bounds before allowing migration. It retains prior suggestions so a complete, untouched default set can be replaced by expanded suggestions. If any prior default was edited or removed, that case's selections are preserved.

Preparation verifies SHA-256, dimensions, affine transform, numeric export, survey lock and native 1 m source spacing. It rejects coarse/non-QLD data, missing/non-finite cells and mismatched full GPXs. Single exports and adjacent, aligned export mosaics are supported. It does not download terrain, modify inputs or overwrite an existing pack. All three cases must succeed before the output is published.

The pack contains numeric Float32 elevations, relief PNGs, full recorded coordinates/elevations, initial section ranges and 1 m interval contour tiles in MBTiles. Original segment breaks and gaps over 50 m are retained. GPX timestamps and local paths are excluded from served files. Source credits, licence, survey identity and checksums are retained. The EPSG:3857 exports have approximately 1.14 projected-metre cells, corresponding to about 1 ground metre in these areas; they are service exports rather than original survey grids.

Contours use `gdal_contour`. Tippecanoe simplifies only below maximum zoom; contours are not smoothed. Tiles progressively show 50 m at z12–13, 10 m at z14 and all 1 m lines from z15 through z18. The 5 m and 10 m buttons can reduce line density. Rebuild older packs to enable the finer lines at z15–16. Zoom is capped at 18. Relief uses [GDAL hillshade](https://gdal.org/en/stable/programs/gdaldem.html#hillshade) with local Mercator scale compensation; elevation values stay unchanged. Browser loading verifies asset sizes/checksums (plain-HTTP fallback hashing yields through scheduler/message tasks to avoid background timer throttling; this does not bypass browser page freezing), and the server verifies the MBTiles checksum before opening it read-only.

### NSW routing terrain

Pick **NSW 5 m DEM** in the terrain-source menu to use the NSW elevation service directly. Automatic and Mapterhorn retain their previous behavior. Grid spacing is horizontal (XY), not the vertical contour interval or accuracy.

See [DEM sources](../../docs/dem-sources.md) for provider coverage and manual sources. In the study editor, **Show coverage on map** is off by default and can be enabled before placing any route points. It follows the viewport and stays independent of the baseline selected for the study.

## Endpoint cases

`scripts/add-endpoint-review.py` appends an endpoint study to an existing pack using a previously downloaded numeric DEM and provenance. It preserves the old cases and assets. Run the script with `--help` for its input contract. Endpoint entries declare `kind: "endpoints"`, `endpoints: {start: [longitude, latitude], end: [longitude, latitude]}`, normal grid/bounds/files/source metadata, and `source.nativeSpacingMetres`. They contain no fabricated GPX or recording assets. `contourIntervalMetres`, `contourMinZoom`, `contourMaxZoom` and `contourLevels: [{minZoom, intervalMetres}]` describe the actual tiles; omitted fields retain Queensland defaults.

The initial `endpoint-route` section keeps the supplied anchors exact and allows ordered required stops and notes. Recording range controls, automatic summit stops, the full-recording profile and recorded-track comparisons are absent. The statistics table shows the calculated attempt only. Drawn alternatives retain their own profiles and export controls. Imported conflicting endpoint choices are kept as separate variants with the same saved anchors.

Compatible packs declare `previousCaseIds`, mapping each prior dataset ID to its complete case-ID list. A missing case is initialized only when that list proves it was newly added; missing old case data remains an error. Importing an old review does not add blank defaults to a new case already being edited. Existing saved reviews remain unchanged.

Routing initially selects Study DEM contours and hillshade. The Automatic contour interval follows the manifest's available zoom tiers, reaching the study's finest generated interval as soon as those tiles support it; it does not generate finer contours or imply greater DEM accuracy. Manual contour intervals are remembered per study, and the contour source and existing hillshade preferences remain saved. While display assets prepare, basemap contours and global hillshade provide context, then the selected study layers take over when ready. Contours baked into raster map images cannot be removed when adding the Study DEM overlay.

## Add another recorded hike

`scripts/add-recording-review.py` appends a full original GPX with an explicitly sourced DEM. It shares the endpoint builder's terrain preparation and pack migration, so recordings can use a different source resolution without changing the Queensland cases.

```sh
python3 scripts/add-recording-review.py \
  --previous-pack /absolute/path/to/existing-pack \
  --terrain /absolute/path/to/native-terrain \
  --gpx /absolute/path/to/original.gpx \
  --case /absolute/path/to/case.json \
  --output /absolute/path/to/new-pack
```

The private case JSON declares `id`, `title`, geographic `bounds`, original GPX `sourceSha256`, `contourIntervalMetres` and `suggestedSegments` (`id`, `name`, inclusive `start`/`end` point indices). By default, bounds and valid DEM interpolation support must cover every recorded point. For a long approach outside the prepared crop, explicitly set `terrainScope` to `selected-sections`; all selected points must still have complete interpolation support, and the full original stays visible. Native review grids may contain up to 250 million cells; GPX and calculated routes may be up to 500 km. Study downloads have a 4 GiB transfer budget. Browser terrain caching keeps only the active case when it exceeds the normal 256 MiB cache target. Failed endpoint preparations can reopen their points and margin, retaining verified native downloads when retried. All original points, direction, heights and segment/distance gaps are retained; timestamps and local paths are excluded from served assets. Use known departures from and returns to established trails to suggest broad off-track sections. Climbs, descents, ridge crossings and DEM boundaries do not create section breaks. Mapped informal or invisible scrambling lines are not proof of an established trail. Automatic summit/ridge stops retain important visits inside a broad selection. Every suggested section remains editable in the viewer. Terrain source metadata and the full original are retained separately from the served pack.

The Garibaldi study retains its complete recording and uses one broad Mount Price Trail → Panorama Ridge Trail comparison with automatic summit/ridge stops. A 30 m MRDEM crop covers the loop with margin, displayed with 10 m contours. Official BC Freshwater Atlas lake, river and manmade-waterbody polygons exclude mapped water from terrain routing. Vegetation observations remain contextual evidence; the model does not infer vegetation from the DEM.

New BC and Alberta studies can acquire the same **30 m bare-earth MRDEM** baseline directly, with the Canada Topographic basemap and its mapped trails. Only the requested native terrain window is fetched, using checked byte ranges against a pinned source version. Inland-water polygons come from the same Canada Topographic basemap, including its island holes. Studies can span the BC–Alberta boundary within the supported western Canadian area. Missing tiles or invalid geometry fail explicitly. These are mapped permanent inland waters, not a complete hydrology inventory: ocean backing, seasonal water and small unmapped streams are not represented as barriers. HRDEM/LidarBC selection is not implemented in this baseline. See [Canadian acquisition details](../../docs/canada-dem-acquisition.md).

Additional private studies retain the full O’Reilly’s–Running Creek and Mount Barney 10 Peaks GPXs with native 1 m QLD LiDAR for their broad selected portions, and Blue Mountains 3 Peaks with verified 5 m NSW elevation data. Ape Lake reuses the BC 30 m crop; the original endpoint-only comparison remains available. Sparse GPX exports are not continuous surveyed walking tracks.

## Run locally

With Docker running, from a routing checkout containing the currently published QTopo revision:

```sh
bash scripts/run-route-review.sh /absolute/path/to/qld-review-v2
```

Open **http://127.0.0.1:8789/routing/**, or use **Routing** above the main map controls at **http://127.0.0.1:8789/**. Reopen collapsed controls with the edge tab to reach page navigation. The routing page also keeps navigation in its desktop header. Keeping the existing host and port preserves browser reviews when moving from the standalone root page. The **`qtopo-route-review`** container binds only to loopback, mounts the pack read-only and restarts with Docker. Re-running the script replaces only this labelled container. Stop with `docker stop qtopo-route-review`.

On phones in portrait or landscape, the map fills the viewport and the controls slide completely offscreen. Use the small edge tab to open the drawer for **New study**, search, page navigation and route controls. Picking a point or drawing a route closes the drawer so the map is accessible; reopen it to continue editing. The elevation profile starts collapsed. **Enter fullscreen** hides the header, status and profile, while keeping the edge tab, exit button and attribution available. **Exit fullscreen** restores the previous drawer state. Desktop controls can also collapse to give the map more space.

The runner pulls `:latest`, pins its digest and checks that its source revision has been merged into this checkout before overlaying integration files. It never copies or mounts another checkout's in-progress DEM fetchers: `dem_arcgis.py`, `fetch-relief.py` and the relief handlers come from the released base image. Set `REVIEW_BASE_IMAGE` to a specific released digest for a repeatable build. `REVIEW_BUILD_ONLY=1` leaves the running viewer alone. The local image keeps QTopo's standard entrypoint and DEM handlers; it disables the bulk NSW contour importer for this local test instance.

QTopo's disposable map cache lives in `REVIEW_QTOPO_DATA_DIR` (default `route-qtopo-data` beside the pack), shared by the main map and routing page in this instance. Pack, studies and cache must be separate directories. Never share a live cache directory between independent containers. The local runner grants raw-log access to loopback and Docker Desktop's local gateway, with exact localhost hostnames. Routing in QTopo is public regardless of those management settings. Override `REVIEW_DATA_DIR` or `REVIEW_STUDIES_DIR` to use retained data from another installation. Prepared studies are shared with visitors; study writes require same-origin requests.

For a standalone terrain-only development harness, run `REVIEW_DATA_DIR=/absolute/path/to/qld-review-v2 node scripts/route-review-server.js` with Node 24 and the installed MapLibre dependency. It has no QTopo context overlays. Both deployments expose an explicit asset list, excluding originals, private logs, research folders and full MBTiles files. Set `REVIEW_STUDIES_DIR` and `REVIEW_DEM_FETCHER_DIR` to enable study jobs in the standalone harness; Python/GDAL/Tippecanoe must be installed.

## Queensland map context

Queensland cases can show **Water** and **Vegetation** from QTopo's existing readable style and `/vector/qld/{z}/{x}/{y}.pbf?values=2` endpoint. Creek lines, named watercourses, mapped water areas and vegetation categories use the same tile cache and Esri-value fixes as the main map. These overlays are restricted to QLD-sourced cases. Independent visibility switches preserve the camera, selections, waypoints and routing results; preferences persist in the browser. Failed style loading offers **Retry map layers** without blocking terrain routing.

The collapsible key distinguishes general vegetation, rainforest, forest plantation and mangrove. These broad categories do not describe undergrowth density or traversability. Mangroves belong to Tidal areas for routing; other mapped vegetation uses a separate penalty where supported. Creek lines are not automatic barriers; the optional Stream crossings factor can penalize crossings separately. Routing uses the water polygons retained for the study extent, independently of the Water display checkbox. Canadian studies use the detailed inland-water layers from CBMT vector tiles; those map geometries do not establish safe crossings or the absence of unmapped water.

## Create a study in the viewer

**Existing study** lists public demo routes separately from your saved studies, which are grouped by project folder. Studies whose terrain was released stay in their project and can be prepared again from the picker.

**Routing settings → Saved routing profiles** remembers complete sets of weights, slope limits, mapped-trail and Strava preferences, and smoothing. Name a profile for a person, region or method, then **Save new**. **Load** applies it to the current review and recalculates routes; subsequent edits leave the saved profile unchanged until **Update**. Profiles are shared across studies in this browser, and deleting a profile leaves the current settings unchanged. They do not switch automatically by location.

Review exports include the profiles. **Export profiles** produces a smaller file that can be imported through the header's **Import** button in any terrain library or another browser. Importing this file adds profiles without changing the current route; conflicting profiles are retained separately. Profiles are browser preferences, not public server accounts or shared edits.

**New study** opens beside the map. Click start **A**, any required intermediate stops, then end **B**; each further click extends B and makes the previous point a stop. Drag markers, select a point to replace it, remove points or use **Undo point**. QTopo's normal map remains available outside the prepared terrain, using the main app's state boundary to switch between QLD and NSW. Choose the terrain margin, then **Create and preview route**. Initial DEM and water requests include every clicked stop.

**Find a place or coordinates** uses the same search module as the main app, with worldwide place lookup for the Canadian studies too. Choose a result to centre the map, then click a route point or use **Add search result as next point**. Decimal and hemisphere/DMS coordinates are parsed locally; place names use the hosted Photon service, without a local database. An optional **Enter coordinates** panel accepts A/B in decimal latitude, longitude order.

Alternatively, choose **A GPX recording**. The entire uploaded GPX is preserved privately; served recording geometry omits timestamps. Only explicit GPX segment boundaries become gaps, so sparse exports are not cut into artificial sections. New recordings begin as one editable section with automatic terrain stops. Endpoint studies let you move A/B, add Free stops, and inspect the calculated route and elevation profile. Moving beyond the prepared extent requests more terrain automatically.

**Delete study** permanently removes the study from the shared picker, disables its asset URLs and stops its queued or active preparation. There is no restore bin. App-created studies lose their private originals, prepared terrain and all owned revision directories. Verified source downloads are retained in the shared source pool: deleting a study releases its hardlink references, allowing normal cache cleanup after the last study releases them. Recognized, hash-verified legacy sources are adopted before their study directories are removed. Shared map cache tiles within the study footprint are likewise unpinned, not immediately deleted. Immutable base-pack assets and source files outside owned directories are retained. Deleting a base-pack case removes it from the viewer and deletes its owned expansion revisions; it does not rewrite the base pack. This is separate from deleting a drawn alternative or a selected GPX section.

If another preparation is still reading the study as a terrain source, the study disappears immediately and file cleanup finishes after that reader stops. **Study preparation** reports pending cleanup and offers **Retry file cleanup** if removal fails. A durable record of deleted IDs prevents studies reappearing after restart or from stale requests. Browsers discard the deleted study's saved edits, undo history and cached assets when they receive that record; unrelated work stays intact. Older installations' soft-deleted studies remain hidden and cannot be restored through the viewer, but upgrading does not automatically purge their retained files.

Study jobs reuse a verified prepared crop when it covers the requested area and points. Otherwise `prepare-route-study.py` calls the **shared** `dem_arcgis.py` acquisition module supplied through `REVIEW_DEM_FETCHER_DIR`; it shares the low-level transport and native-grid planning. Routing still owns its study scheduler and selection. Verified immutable source chunks share a cache pool across studies. Routing does not yet consume the live hillshade block cache or share its admission queue. The current connected module supports public QLD ground surveys at 1 m and the NSW 5 m service. Existing BC crops can be reused, but fetching a new BC area requires a BC provider in that shared interface. Elevation pixels, provenance and resumable chunks stay on disk. Native exports are validated before contouring, including rejection of the known QLD extreme-value checkerboard response. Missing terrain is not replaced with coarse or fabricated values.

QLD chunk requests round to exact 512-cell source windows, avoiding the service's spurious zero-filled 513th row. Failed quality checks can retry the same survey's [single-raster image resource](https://developers.arcgis.com/rest/services-reference/enterprise/raster-image/) through the shared client's existing bounded transport. Actual resource URLs and parameters are retained in provenance. Every returned grid is still checked; small probes also reject repeated survey-wide extrema. There are at most twenty attempts per chunk and a cumulative 4 GiB download limit, including failures. No source is silently coarsened or switched, and exhausted retries retain checked chunks.

Editing section ranges or required stops checks every selected original GPX point and required anchor. Missing coverage automatically queues a terrain expansion with a 500 m margin, retaining the previous extent. Opening a previously saved expanded selection performs the same check. The server derives the selected coordinates from its checksummed full recording; original point indices, case IDs, notes, overrides and GPX bytes stay unchanged. New terrain and water publish as one immutable revision. The viewer refreshes assets in place, preserving the selection and map view. Older revision URLs remain valid for another open browser. Repeated edits share an active preparation job, then recheck the latest selection; failed requests require **Retry** rather than looping downloads.

Every new or expanded region also acquires mapped water polygons for its entire DEM extent: Queensland water areas, NSW HydroArea or Canada Topographic inland water. Australian feature-service queries verify object-ID lists and counts; Canadian acquisition verifies coverage of every requested detailed tile through the published sparse tile index. Feature services may include an extra elevation coordinate despite requesting 2D. At import, valid GeoJSON longitude/latitude/altitude positions are reduced to 2D, and those polygons are checked against the requested area. Unexpected coordinate order is not guessed or silently corrected. Saved and uploaded water polygons still require 2D. Both acquisition paths preserve rings and island holes, and retain source hashes and provenance. An empty result is accepted only after complete acquisition; missing or invalid source data blocks the refreshed route. Verified existing water data can be reused. Mapped water coverage does not imply that small streams or other unmapped water are absent.

**Study preparation** shows active or failed terrain and display jobs, completed chunks and transferred bytes. Ready studies are selected from the study picker. Failed or interrupted jobs can be retried; successful source chunks are retained. Ready studies and coverage revisions reappear after a container restart without replacing existing browser review edits. Job inputs and generated terrain live in `REVIEW_STUDIES_DIR` (by default `route-studies` beside the immutable pack); GPX originals and worker logs are never HTTP assets. Default storage limits are 20 GiB retained study data and 5 GiB free disk, with up to 50 studies including the prepared cases. Coverage revisions do not consume additional study slots. Active study preparation is serial, with parallel source requests following `RELIEF_DOWNLOAD_CONCURRENCY` (32 by default, 1–64) and a 250-million-cell study limit. The limit applies to the assembled native-resolution grid.

Example with a separate private study directory:

```sh
REVIEW_STUDIES_DIR=/absolute/path/to/private/route-studies \
bash scripts/run-route-review.sh /absolute/path/to/review-pack
```

The image uses its bundled shared acquisition module. Route studies retain their own validated native source chunks; they do not yet reuse the main map's higher-level DEM block cache. The container has 4 CPUs and 3 GiB RAM for study preparation; prepared source data remains separate from browser routing workers. Review JSON contains editing choices, not the server's terrain or original GPX files, so back up the private study directory as well when moving installations.

## Select sections and required stops

The legend labels the grey recording **Full GPX** and rose selected recording **GPX section**. Proposed routes use deep plum for mapped trails and included roads, orange for Strava-guided travel and purple for bushbash; drawn alternatives are teal. Separate reference overlays use brown–white dashes for trails and yellow–white dashes for roads. These colours also distinguish the elevation profiles. A/B markers are orange and numbered required stops are purple on the map, in the editor and on the profile. Dashed recording-gap connectors are not known paths. Terrain coverage is limited to the prepared crop even though the full GPX is visible.

Select a section to edit its start/end distances, pick new endpoints on the recording or drag A/B. **Add section** takes two clicks on the full recording; multiple sections can overlap and are routed separately. Distance fields disambiguate overlapping out-and-back lines. **Remove** and **Undo last edit** allow revision. The supplied selections are suggestions, not definitive classifications of off-trail travel.

Within a section, choose **Free** or **Snap to GPX**, then **Add waypoint** and click the map. Free stops stay at the chosen coordinate. Snapped stops project onto the nearest real segment of the selected GPX section and remain snapped while dragging. Each existing waypoint has the same mode selector; changing it preserves its identity and any adjoining straight-line override. Recording gaps are never snap targets. Endpoint-only studies use Free stops. Untouched automatic stops start snapped; explicit Free choices persist. Drag A or B to move either anchor; Ctrl/Cmd-Z undoes route edits and Ctrl/Cmd-Shift-Z redoes them. Name a waypoint, drag its numbered marker, reorder it with its three-bar handle or remove it. The proposed route must visit A, each numbered stop in order, then B. A stop outside the available terrain is retained and triggers preparation; the route waits for verified terrain and mapped water. Editing endpoints or stops cancels obsolete work and recalculates; changing names/notes does not.

Obvious summit visits in the original recording are automatically added as **Auto summit** stops. Detection uses a 5 m DEM profile with a five-sample median and at least 25 m of profile drop on both sides, looking up to 2 km each way. At recording/coverage boundaries the available side is used. Every candidate must also be a local terrain high point: complete samples on 30 m and 60 m rings, none more than 4 m higher, and at least 12 of 16 samples on the outer ring at least 5 m lower. Stops use actual recorded coordinates, never an interpolated gap or GPX elevation spike. This conservative heuristic can miss broad or subtle summits. Prominent ridge crossings are also eligible when profile drop is at least 75 m and opposing flanks descend at least 2 m at 30 m and 5 m at 60 m; these are labelled separately from summits. Optional sourced `mappedPeaks` can identify rounded named summits: the original recording must visit within 40 m, and both sampled heights must exist and agree within 15 m. The actual GPX point is retained.

Stops already within 40 m of a peak, including section endpoints, avoid redundant automatic stops. New summits are inserted in recording order without reordering existing manual stops. Move, rename, reorder or remove them normally. Removed summits stay suppressed after reload; **Restore removed automatic stops** adds them back. Untouched automatic stops outside an edited section are pruned, while user-edited stops remain explicit requirements. Review exports retain these choices.

**Draw alternative** adds a manual route: click for vertices, drag to adjust and finish when ready. Reverse changes its travel direction. Explain each selected section, full recording or alternative under **Why this route?**

## Preliminary routing model

This is a configurable terrain baseline for discussion, not a model trained on the recorded hikes. It receives only endpoints and required waypoints; the recorded line does not attract the search. Each waypoint leg uses A* on an eight-neighbour lattice, with 24 additional headings near blocked edges for switchbacks, targeting approximately 4 ground metres, never finer than the supplied DEM pixels. The viewer reports the actual lattice spacing. Large crops increase search-lattice stride to keep at most two million lattice nodes, while all edge checks continue to sample the native elevation data. This bounds search memory without presenting a coarser elevation raster as native detail. Every edge and endpoint connector is checked at at most half the supplied pixel spacing, including interpolation support around nodata. Reprojection, interpolation and closer sampling do not create finer source terrain detail. Exact anchors remain in the returned geometry. There is no straight-line fallback or coarse elevation fill.

**Maximum ground slope (°)** is a hard limit, default 45°, adjustable from 1° to 89°. It measures the steepest ground in any direction, so contouring or zigzagging cannot evade a steep face. Every native bilinear interpolation cell touched by an edge must stay within the limit: its maximum gradient is evaluated at the four corners using ground metres. This conservative cell test catches narrow cliffs even between coarse search nodes, includes cells touched at boundaries, and never averages a steep patch over a whole route segment. The same rule covers exact anchors, connectors, search edges, smoothing and final output. An over-limit anchor is retained exactly and gets a marked shortest local exit to allowed terrain, bounded to 1 km and 100,000 nodes. Missing DEM is never bypassed by this exit. When those restrictions disconnect the search graph, QTopo can show a fallback route; see below. It still cannot invent a join across missing terrain. Enabled mapped trail edges and strong Strava heat can bypass slope limits; explicit straight-line overrides additionally bypass water and nodata checks on their selected legs. The test depends on the supplied DEM resolution and does not identify terrain missing from that data.

**Maximum route slope (°)** defaults to 30° and measures rise/run along the path at native sampling intervals. Switchbacks can satisfy this while the separate ground-slope limit continues to reject steep hillsides. Both limits apply to off-trail connectors and final geometry.

Expand **Routing settings**, then **Routing weights**, to adjust distance, ascent, descent, sidehilling, spur preference, gully avoidance and steep-grade penalties. Sliders and numeric inputs use the same values. Settings apply to every case, recalculate automatically, autosave and are included in review JSON and attempt GPX descriptions. **Reset routing settings** restores the defaults, including the slope limit. Older saved reviews gain the 45° limit while preserving their existing weights and edits. Changing a setting cancels obsolete calculations and uses a separate cache key, so a path computed with old settings cannot be labelled as a new result.

Defaults are distance 1, ascent 14, descent 3, sidehilling 12, spur preference 8, gullies 8 and steep grades 16. The last term penalises grades above 35%. Cross-slope comes from the terrain gradient perpendicular to travel. Gully strength measures a depression relative to opposing banks over an 8 m radius; it is a local shape proxy, not mapped hydrology. Precise weights and assumptions are returned with every calculation in `routing.mjs`. These relative costs do not imply walking speeds; DEM noise can inflate the native-sampled ascent cost.

The **Routing considerations** menu groups water/ice, vegetation, trails/activity and terrain. In Water & glaciers, mapped water, wetlands, streams and glaciers appear first; satellite water and snow/ice follow under a separate divider. The info control opens the source table. Hover a control for its numeric cost formula. The eye in each card changes display only; enabling a source shows it by default. Satellite dates sit in a collapsed menu immediately below vegetation. Numeric inputs finish loading before route search begins; the coloured evidence overlays render separately.

Vicmap supplies mapped water, swamps, stream centrelines, mapped paths and included roads/vehicle tracks. Outside the supported regional basemaps, World Topo supplies water bodies, swamps/marshes, intermittent water, stream centrelines, ice-mass polygons, mapped paths, and included local/service/4WD roads. World Topo’s overview vegetation and indistinct park/open-space polygons are not treated as mapped vegetation, and Vicmap has no routing-grade vegetation or glacier source in its current basemap. These sources follow the study area, not the basemap selected for display. Existing prepared water and glacier inputs still take precedence. Unavailable data does not indicate safe access or dry ground.

Mapped and satellite water share a 0–100% avoidance scale. Below 100%, added cost is `ground metres × water signal × 100 × p / (100 − p)`, with `p` the percentage. Mapped water has binary signal; satellite water has graded signal. At 100%, any positive water signal blocks ordinary off-road routing edges, including strong heat. Mapped trail and included road edges, including continuous enabled Backroad Status roads, bypass mapped water only. They do not bypass satellite water. Mapped and satellite margins are independently adjustable from 0 to 200 ground metres, defaulting to zero. Each margin follows its source's soft/hard setting. Mapped boundaries use exact polygon intersections and latitude-corrected distance; satellite margins expand the nearest classified water signal on the retained pixel grid using a bounded Euclidean distance transform. Current SCL snow/ice classifications are excluded from satellite water; historical mapped glacier outlines do not suppress water detections. Missing/cloudy pixels do not seed margins but may carry a nearby-water margin and their separate uncertainty cost. Marked local anchor escapes and explicit straight-line overrides remain the only exceptions to hard satellite water.

Mapped glaciers and satellite SCL 11 snow/ice retain separate toggles, weights and displays. Their combined cost is `distance × max(mapped weight × mapped ice, satellite weight × satellite ice)`: enabled detections are binary, and overlap pays the higher weight once. Satellite snow includes seasonal snow. Mapped vegetation adds its weight per metre inside the polygon union; satellite vegetation is graded by NDVI. On mapped trails and optional included roads, both vegetation costs are multiplied by `trailVegetationPercent / 100` (0–100%, default 0 for existing behaviour). Strava additionally multiplies vegetation cost by one minus the selected, curved travel strength described below, reaching zero at full strength; water and ice costs are unaffected.

Copernicus routing uses dated Sentinel-2 L2A classifications and indices, with their acquisition parameters retained in route assumptions. SCL water class 6 has full water strength; other clear pixels use `clamp((NDWI - 0.1) / 0.4, 0, 1)`. Vegetation uses `clamp((NDVI - 0.2) / 0.6, 0, 1)`. Mapped glacier outlines never suppress the current satellite water signal, including newly exposed meltwater lakes. SCL 11 is recognized snow/ice rather than water, vegetation or missing imagery. Supported cloud, cloud-shadow or terrain-shadow patches are filled through the centre, shown as green shading with diagonal hatching. Cloud or mixed gaps have a 112-pixel and 1.8 km span limit. Pure terrain shadows can extend up to 288 pixels and 4 km if their masked area fits within 112² pixels and 1.8² km². Each gap receives one estimate from an outward sample area roughly the size of the gap, making the combined footprint about twice as large. At least a third of that area must be observed clear land. The mean uses measured NDVI from all clear land regardless of its bare or vegetated label; means at or below 0.2 stay uncoloured. The hatching strengthens with vegetation signal. Estimates replace only the vegetation share of uncertainty; they do not count as observed coverage. Other cloud, shadow and missing pixels remain unknown and add `min(2, 0.5 × enabled satellite weights)` per metre, with the vegetation share reduced by the same trail/Strava factor; they are not interpreted as clear ground. Route metrics separately retain observed, unknown and snow/ice lengths, plus observed coverage percentage. Exact polygon intersections and nearest-pixel intervals are evaluated consistently for search, connectors, smoothing and recorded-route scoring. These proxies do not establish glacier safety, water depth or vegetation passability.

Spur preference adds a nonnegative flank penalty, reduced where the centre is higher than both sides across the terrain gradient. It examines 12, 32 and 64 m radii, using an 8 m gradient to reduce sensitivity to single-cell bumps. If `c` is the largest positive minimum flank drop divided by radius and `s` is the gradient magnitude, the penalty per metre is `min(1, s / 0.15) / (1 + c / 0.08)`. Flat terrain is neutral; unknown gradient uses an undiscounted penalty instead of pretending it is flat. This is a local crest proxy, not a connected ridge network. Increasing the weight can justify extra distance or climbing to stay on a crest. All terms remain nonnegative; the A* lower bound uses distance and unavoidable net-elevation costs scaled by the lowest enabled trail/heat multiplier.

**Fallback routes:** QTopo tries the route with all selected limits first. If the limits disconnect the graph, it can search again within the available elevation and search budget. It favours less restricted distance before normal edge cost, keeps exact required stops, and marks the offending edges red rather than smoothing them. Red is not a safe-crossing assessment. Missing elevation is still a barrier. Fallback GPX export requires confirmation and embeds warnings because other apps may not show the red sections.

**Smooth route bends** refines short runs of lattice steps into arbitrary headings, then rounds remaining corners in six passes. Strength sets a maximum displacement of `4 × percentage / 100` ground metres. Changed segments obey DEM coverage, water and selected slope limits, and retain the local/whole-run 0.5% weighted-cost ceiling. Grade and gully preferences are already included in cost; smoothing adds no hidden limit relative to the original grid directions. Exact anchors, mapped trail/road edges and marked anchor exits stay fixed. The displayed, measured and exported route use the same refined geometry. Disable smoothing to inspect the raw search grid. The original recording is never smoothed.

**Search grid (m)** chooses 1–200 m spacing, rounded to native terrain cells. Manual choices are never coarsened for terrain area. **Auto** starts at 4 m and coarsens to keep the grid within two million nodes. The control shows the dataset minimum and actual search spacing. Large manual grids allocate search state in pages as cells are visited instead of allocating the whole grid; exhausted memory produces an explicit error without changing resolution. Expansion and worker-memory budgets still apply. This setting is saved with reviews and routing profiles. It does not change the source DEM resolution.

Search runs in up to four browser workers, solving independent legs concurrently when shared memory is available. Each section has a shared expansion budget of ten million nodes across all terrain-routed legs, including a single long leg. Straight overrides need no search budget; explicit programmatic limits remain strict shared totals. A coarse lattice may miss narrow passages, and the best path within this crop may differ from one using a wider region. Missing coverage, disconnected paths and exhausted budgets are explicit failures. Completed legs remain visible, but unresolved joins stay dashed and the incomplete route cannot be exported. The hard DEM slope cutoff does not model vegetation, water flow, land access or climbability. A plotted attempt is an experiment, not a validated hiking route.

The comparison table and collapsible elevation chart sample both paths every 5 m using bilinear DEM interpolation and spherical ground distances. Select a section to compare the rose GPX profile with the proposed route, whose colours follow its travel modes; endpoint cases display only the proposed route. Both use the same DEM elevation source. By default their horizontal axes align at shared required waypoints, with exact common anchor samples included on both profiles; each path’s true distance is shown on hover and in the legend. Disable **Align shared waypoints** for separate actual distances from A. A shared anchor must be a valid **Snap to GPX** position on a real segment, or coincide with a saved GPX vertex within 1 cm, in visit order. This is not a general off-track classification. Unmatched waypoints are not forced onto the GPX profile. **Scale sections by route length** is enabled by default and keeps section widths proportional to the calculated route; turn it off for equal section widths. Numbered dashed vertical guides show required waypoints along the calculated route; shared stops align with the original GPX. Hover or use the arrow keys over the chart to locate corresponding heights on the map. Full-recording view shows the full GPX, and a selected drawing shows its own profile. These displayed gain/loss estimates differ from the finer samples used by the routing cost. No vertical-noise correction is applied. For a recorded section with gaps or missing DEM coverage, gain/loss is withheld and the profile leaves those spans blank. GPX sensor heights do not replace the shared DEM source.

## Map overlays and trail preferences

The full QTopo basemap stays beneath the study, including trails, place labels,
and areas outside the prepared DEM. **Map layers** contains the basemap selector,
**Off / Vector / Raster / Study DEM** hillshade choices, Strava display filters
and opacity sliders. Raster uses Esri World Hillshade raster tiles. Vector
uses World Hillshade v2 polygons, capped at 40% shadow strength when its slider is
at 100%; its copied PNG URL is `/overlays/hillshade/global-vector-v2/{z}/{x}/{y}.png`.
Study DEM reuses prepared study shade where available. Its 0–100% slider scales
the image opacity from 0–70%: 50% on the slider applies 35% opacity. These shading
choices do not stack. Colour, opacity and visibility do not affect route
calculation. Strava's Original / Processed choice is shared with routing input.
Routing status and failures remain above the map; detailed settings and costs
are collapsible. The elevation profile stays visible during recalculation.

**Mapped trails** routing is enabled by default and decodes walking paths from
QTopo's existing cached QLD/NSW vector tiles (QLD Paths/QPWS Trails; NSW walking
path class). Published lines become explicit graph edges, with a default **0.2**
multiplier on distance, ascent, descent and terrain costs. Only the actual line
and connections within 0.25 m inherit its slope exception; adjacent terrain does
not. Water and missing elevation remain barriers even on trails.

**Strava** routing uses heat instead of mapped trails; **Both** enables both
sources, and **Off** uses terrain alone. Routing always samples the Purple
palette from the configured proxy: Blue–red can omit faint traces before the
tile reaches the app. Display colour and opacity cannot alter the cost surface.
The selected routing activity filter does affect it.

When personal heatmaps are configured, **Map source** chooses the displayed
heatmap and **Routing source** chooses the heat used for route calculation.
Source, activity and Original / Processed choices are shared between routing and Map layers; changing either control updates both. The card eye uses the same visibility setting as Map layers. Hiding the heatmap does not disable its routing costs. Each route uses one heatmap source.
Saved routing profiles retain this choice; older profiles use the global heatmap.
Choose **Global + personal heatmaps** in either picker to include global heat
and every enabled personal heatmap, including accounts added later. The combined
source accumulates overlapping heat with `1 − ∏(1 − source opacity)`, capped at
full strength: repeated traces become stronger while disjoint traces retain
their original strength. **Processed** display and saved routing profiles
support the same combined choice.

**Strava Global Heatmap v20** selects the alternative native grayscale input.
QTopo keeps its brightness unchanged as alpha for the existing routing sampler;
black becomes transparent and low positive values are retained. The default
Global source and Global + personal combination keep their v19 inputs. v20's
brightness scale differs from v19's displayed opacity, so identical weights and
trace thresholds need not yield the same routes. Switching source or revision
invalidates the corresponding routing inputs; display colour never changes
strength. Original scalar downloads remain separate from coloured output and
the Processed view, with no per-tile contrast normalization.

**Routing input → Original / Processed** selects the strength field used for
route calculation and the displayed Strava layer. **Original** uses the source
tile's alpha directly, without width or longitudinal boosts, inferred shoulders,
or gap filling. Trace centre and direction can still be measured from those
original pixels for centre and departure preferences. **Processed** keeps the
trace strengthening and continuity processing described below. Both modes retain
original pixel strength for slope exceptions. The choice is saved in reviews and
routing profiles; older settings retain Processed. Switching modes recalculates
routes and recorded scores, while reusing the same downloaded source tiles.
The v20 source always uses **Original** intensity as its routing input: the legacy
trace processor is calibrated for v19. Its **Processed** display applies the selected
strength curve to that original intensity without enabling the legacy processor.

The **Strava heatmap** routing card keeps its checkbox and weight visible.
Its **Advanced** dropdown starts collapsed and groups the strength curve,
averaging, road filter and strength-drop controls. Turning Strava routing off
disables these options while retaining their values. Source and display controls
remain shared with Map layers above the card.
**Water & glaciers**, **Vegetation**, **Trails & activity**, and **Terrain** each
collapse independently. They start open and remember their open/closed state in
this browser; collapsing a group does not change its settings or recalculate.

**Average heat across path** is an opt-in alternative for travel costs. The
**Integration width (m)** slider sets the total band width from 1–30 m; its
initial 10 m covers 5 m on each side of the route. It averages the selected
Original or Processed strength (always Original for v20)
with triangular sideways weights (highest at the centre, zero at the band edges),
then averages along each route segment. The map display and existing
centre/departure controls keep their selected input; slope exceptions still use
raw evidence. Both the toggle and width are saved in reviews and profiles and
recalculate routes when changed. New and older settings leave averaging off.

**Ignore heat near roads** is an optional routing and display filter, off by default.
**Road buffer (m)** sets the ground distance from mapped road lines, from 0–100 m
with an initial value of 30 m on either side. All heat inside that buffer is
treated as absent for routing, including traces crossing roads. The filter acts
on native heat pixels before processing, band averaging, recognition, and
Strava slope exceptions; it does not grant new slope exceptions or fill terrain
coverage. The raster boundary is conservative by at most one native heat pixel diagonal.
The same checkbox hides excluded heat in v19 **Original** and **Processed**, and
v20 **Original** and **Processed**. Original keeps the selected source palette and opacity
outside the excluded pixels. Filtering covers the loaded study heatmap footprint;
Original display outside that footprint continues normally. Disabling the filter
restores the source heat without changing its palette or opacity.
Road data is fetched independently of **Mapped trails** and **Include roads**;
neither setting must be enabled. If required road data cannot be loaded, routing
reports the problem instead of silently using unfiltered heat. Both settings
are saved in reviews and profiles and recalculate the route when changed;
switching the filter off retains its buffer distance.

**Strength curve** offers **Linear**, **Square root**, and **Fourth root** for
travel and vegetation discounts. The curve is applied to the selected Original
or Processed strength after band averaging, when averaging is enabled:
`f(s) = s`, `sqrt(s)`, or `sqrt(sqrt(s))`, with `s` between 0 and 1. The root
curves give weaker signals more influence; zero remains zero and one remains
one. Linear is the default for new and older settings. This choice does not
change the displayed heat, trace recognition, centre/departure history, water,
or raw evidence used for slope exceptions.

**Penalize strength drops** is a separate, opt-in routing cost. Its weight ranges
from 0–2000 (default 200 when enabled). Each descending run of transformed
travel strength pays `weight × max(0, fall − 0.10)`. A drop from 0.8 to 0.3
therefore adds 80 at the default weight; moving toward stronger heat adds no
drop cost. Flat samples preserve the allowance, and rises reset it. Changing
heading at a vertex does not add a separate fee. It is independent of the
committed-trace exit penalty and does not change which segments are passable.
The curve, drop toggle, and weight are saved in reviews and routing profiles,
and edits recalculate the route. Disabling drops retains the selected weight.

Processed travel strength starts at linear `alpha / 255`. A broad, faint trace can receive
additional strength from its width: a bounded transverse section sums linear
opacity above its local background and divides by a four-pixel reference width
(about 8 m at Queensland latitudes in the zoom-15 routing tiles). That result is
attenuated towards the trace edges, capped at 1, and never reduces the original
per-pixel strength. Nearby valleys separate adjacent switchback arms; uniform
heat has no inferred centre or width boost. The reference width is a weighting
heuristic, not a measurement of the physical trail.

Short gaps and intensity dips receive a bounded continuity pass. It requires
raw trace support on both sides, continuation beyond each end and aligned local
tangents. The anchor search spans at most eight native-pixel steps, about 17 m
in QLD and below 24 ground metres including pixel rounding. It uses the weaker
endpoint's effective strength and never uses inferred pixels as new anchors.
This preserves faint corridors and mild bends without repeatedly extending a
bridge. Unsupported ends, long gaps, round speckles and transverse jumps between
parallel switchback arms are not connected. This is a local image heuristic,
not evidence that a crossing is passable.

Terrain travel components are multiplied by
`1 - (1 - heatmapCost) * f(strength)`, defaulting to **0.35** at full strength,
where `f` is the selected strength curve (Linear by default).
Centre preference is a separate penalty based on a contrast-weighted transverse
centre. The exit penalty is armed only after roughly **24 m of longitudinal
progress within 4 m of an inferred trace centre**. Trace eligibility uses at least
**10%** of selected intensity for v19 and **any positive intensity** for v20.
These are numeric signal thresholds, not probabilities that a trail exists.
The same source-specific rule labels the route and protects continuous supported
spans during smoothing. Empty signal remains off-trail. Travel discounts follow
the selected strength curve; lowering recognition does not boost raw heat or grant
new slope exceptions. Centre-cost eligibility is kept separately at its existing
0.464 boundary to avoid adding new shoulder penalties to faint traces.

Perpendicular and ordinary oblique crossings do not spend enough distance near
the centre to arm the exit penalty; near-parallel travel can count as following.
Initial commitment uses fixed **4 m spatial bins** to retain progress across
short edges and connectors. The default **fixed exit penalty** retains the
existing behavior: roughly 8 m aligned gaps are tolerated, while a transverse
exit charges the full weight.

Two optional checkboxes allow comparisons:

- **Gradual exit penalty:** charge `weight × min(off-trace metres / 50, 1)`.
  Distance accumulates along the route in every direction. Rejoining starts a
  fresh ramp, retaining the partial charge for the previous excursion. Reaching
  50 m completes one departure; remaining off-trace adds no more exit cost.
- **Refund on rejoining:** with gradual charging enabled, rejoining before 50 m
  cancels that excursion's charge. Ending a leg off-trace still pays its partial
  charge. Search defers refundable costs until departure or the leg endpoint,
  avoiding negative edge costs while giving the same final total.

Both options default off. A completed departure must earn roughly 24 m of new
following before another charge. In gradual mode partial following resets after
8 actual off-trace metres, so tiny zigzags cannot preserve stale commitment.
Every start, required waypoint and mapped-trail edge resets following history.
The local tangent and trace classification remain approximations.
`heatmapDepartures` counts completed departures; partial ramp charges appear in
`breakdown.leaveHeatmap`. Smoothing checks the complete downstream exit cost,
including an unfinished endpoint ramp, and cannot increase it.

Exact distance histories use bounded typed-array frontiers. At one location,
arrivals are discarded only when another arrival is no more expensive and cannot
owe more future exit cost under the selected mode. Parent records remain intact.
The allowance is 64 histories per graph node, capped at 4,194,304 per leg; this is
a memory budget, not distance quantization. Worker admission includes the storage
and reduces concurrency or the allowance when needed.
Recorded scoring finishes first when it cannot fit alongside a search. The actual
state limit is reported in the result; exhaustion reports a budget failure rather
than merging incompatible histories. The separate ten-million search-step limit
still applies across all legs.
Slope exceptions still require raw pixel opacity of at least **0.9473**
(alpha 242/255), preserving the numeric strong-heat cutoff. Width and inferred
gap pixels never grant a slope exception. These are relative visual heuristics,
not activity counts or a verified trail inventory. Mapped water and nodata still block heat-guided
routes. Both sources fetch at most eight tiles concurrently and use the same
server resource cache as maps.

In routing mode, **Strava display → Original / Processed** selects the supplied
heatmap or effective heat. Processed applies the selected Linear, Square root or
Fourth root strength curve to each native zoom-15 pixel. v19 retains its width-aware
and continuity processing, including neighbouring tile context; v20 uses original
intensity before the curve. The display is clipped to the prepared terrain area. At
lower zooms each display pixel retains its strongest native signal, so averaging
does not erase narrow faint traces. Palette colour and alpha both increase with
effective strength; native alpha is exactly strength × 255, before the display
opacity slider. This shows each pixel's strength potential; direction-dependent band
averaging remains a routing calculation, where the curve is applied after averaging.
It does not show terrain cost, slope exceptions or the separate centre/departure penalties.
Palette and opacity remain display settings. For v19, Original / Processed remains
linked to the routing input and recalculates routes; for v20 it changes only the display.
Changing the strength curve redraws Processed pixels without downloading the heat again.
Four small browser workers process requested tiles, sharing existing
routing input when available. Off-screen requests and hidden views cancel their
pixel work, and completed tiles use a bounded cache. The original tile URL remains
available in Original view; processed diagnostics are local to the study.

**Routing settings → Route comparison** shows the recorded GPX and proposed route
with separate expandable component/cost tables. The recorded score follows every
original vertex, using the same weights, native terrain and enabled trail/Strava
data as the router; it never reroutes or smooths the recording. One background
worker evaluates it independently of route search, so its cost can appear before
the proposed route finishes or when no proposed route is found. Verified shared
waypoints reset departure history; off-GPX stops do not move the recording.
Weights, selected sections, activities and terrain changes invalidate old scores.
Recording gaps or missing DEM data leave the total unavailable. Water and slope
violations retain a model cost with an explicit constraint warning.

Cost is a relative optimisation score, not a walking time. Gain/loss in the
comparison samples the DEM every 5 m; cost uses native terrain evaluation.
Straight overrides have no verified cost and are excluded from subtotals.

## Mapped water and explicit crossings

**Wetlands & tidal areas** shares one routing control, at 100% by default where supported. Existing tidal/intermittent classes stay distinct: QLD's z14 mangroves; NSW's z12 intertidal flats and mangroves; Canada's z12 intermittent water. Ordinary wetlands are QLD swamps, NSW wet/dry swamps, Canada's mapped bogs/wetlands, and Vicmap swamp polygons. Reefs, flood-prone zones and tundra ponds are not treated as swamps; permanent water and stream crossings remain separate. At 100%, tidal/intermittent polygons and their optional margin block crossings except on mapped trails or included roads, marked local exits or straight overrides. Below 100%, tidal cost is metres × 100 × p/(100−p). Ordinary wetlands are never hard barriers and cost metres × p/100, without that margin and without double-charging overlaps with tidal areas. Enabled mapped trails and roads bypass both; Strava does not. The eye only controls display. The classes do not indicate current conditions. QLD, NSW and Canada reuse existing native basemap tile downloads; Victoria can reuse a native parent from z11 to z14 (smaller-aerial-detail swamps depend on native availability). Missing supported data requires retry rather than assuming dry ground.

**Stream crossings** is an optional soft cost: `cost = weight × mapped stream crossings`, with a 0–2000 weight and a default of 100 when enabled. It is off in existing profiles. The detailed QLD watercourse, NSW HydroLine centreline, and Canadian 50K watercourse classes are extracted from the same cached basemap tiles as trails. Generalized duplicate river layers, labels, polygon boundaries and NSW connector lines are excluded. A line does not establish flow, depth or bridge clearance; trails and Strava do not discount this factor. Water-area barriers still apply independently.

Final route and recorded totals count changes of bank, including following a stream before leaving on the opposite side. Same-bank touches, simply starting/ending at a stream and duplicate geometry add no crossing. Search uses an edge-local estimate with half-cost contacts at edge endpoints so it does not need unbounded incoming-direction states; final totals reprice the complete line, including joins between independently calculated legs. Thus search can avoid a same-bank touch more strongly than its final cost indicates. Smoothing cannot add a crossing. Stream geometry is bounded before it enters browser workers, and its private index memory is included in worker admission.

`scripts/add-review-water.py --previous-pack /path/to/pack --inputs /path/to/water-inputs --output /path/to/new-pack` adds private per-case `water.geojson` and provenance. Inputs must cover the whole prepared DEM, have matching hashes/counts, and valid Polygon/MultiPolygon geometry. Preparation clips polygons while retaining island holes. The browser verifies each asset hash; routing checks exact projected polygons on every edge, connector and smoothing step. At 100% avoidance, shoreline contact is blocked unless the router follows a mapped trail or a road with Include roads enabled. Those mapped lines also bypass the below-100% cost of mapped water and tidal areas. The exception does not apply to satellite water, Strava traces, or approaches off the mapped line, and is not proof that a bridge exists or a crossing is safe. In-water anchors remain exact and receive a marked shortest local exit; normal constraints resume beyond it. Displaying or hiding the blue water layer does not affect routing. Cases without polygon data explicitly report unavailable water exclusion; absence of mapped features is not evidence that no water exists.

For a deliberate crossing, put required stops on either side, expand **Straight-line overrides**, and enable their numbered leg. Only that leg bypasses search, terrain and water checks; it appears as a dashed rose line. Other legs retain all checks. Overrides attach to the two stop IDs and are cleared if editing or reordering makes those stops nonadjacent. Save/import/undo retains the choices; exports label the direct edges. Outside-DEM anchors are only allowed when every adjoining leg is explicitly straight. Wet anchors can instead use the bounded local escape described above. Direct-leg cost and gain/loss are not presented as verified routing metrics; the chart/table can still sample available DEM elevations along them.

## Save and export

Sections, ordered waypoints, names, notes, drawings and routing settings autosave in this browser's local storage. Use the same browser and address. **Export review** gives JSON for backup or sharing. Import merges data, retaining conflicting edits separately; importing identical data again does not duplicate it. Explicit imported routing settings are applied to all sections; legacy reviews without settings keep the current settings. Known earlier packs migrate without changing their old saved reviews. Unrelated packs are rejected. Automatic attempts are recalculated, not stored as authoritative tracks in the review JSON.

**Export sections GPX** retains original coordinates/elevations, separate tracks for each selected section and track segments at recording gaps. Required stops are separate GPX waypoints; they do not alter the original recording. **Export route GPX** beside the route status exports the selected complete calculated path with a provisional-model description and required stops. It stays disabled while any leg is unfinished. **Export GPX** under alternatives exports the chosen drawing. Exports offer download and copy options.

Browser edits are not written to the server or automatically sent to an agent. Share the review JSON when ready to discuss your choices, and keep a backup before clearing browser data or changing machines.

## Validation

```sh
node --test test/route-review.test.js test/route-endpoints.test.js test/terrain-routing.test.js test/route-smoothing.test.js test/route-summits.test.js test/route-water.test.js test/route-overrides.test.js test/route-profile.test.js
python3 -m unittest discover -s test -p 'test_*review.py'
```

Tests cover terrain registration/nodata, ground distance and profile sampling, original sections/gaps, review migration and merging, ordered waypoint persistence, exports, worker cancellation/cache behaviour, routing constraints and the server asset boundary. Private crops are verified during preparation and loading; real case routing and browser interactions are also checked during development.

### Terrain area and background map products

Before creating a study, review the proposed download rectangle. Drag any edge or corner, enter exact bounds, or reset to the automatic route margin. The rectangle must contain every required route point. The optional grayscale exterior highlights the selected area. **Edit terrain area** opens the same boundary shown in normal routing. Drag A, B or an intermediate stop and the proposed area expands with its existing edge clearances. Apply commits the changes after preparation; Cancel leaves the route and area as they were. In normal routing, a drop outside the boundary asks before expanding or saving the move. Existing downloaded terrain is retained when a smaller selection is saved; expanding an area reuses checked source chunks.

Routing always uses the vector basemap, including both states at a border and the global fallback elsewhere. **Map layers** chooses Basemap or Study DEM contours and Off, Vector, Raster or Study DEM hillshade, with independent opacity. Study DEM uses the prepared terrain image with a 70% opacity ceiling. Until a computed product is ready, basemap contours stay visible. The numeric routing grid and verified water publish first; contours and hillshade build concurrently in the background. `ROUTING_DISPLAY_WORKERS` controls their shared budget (8 by default: 6 contour and 2 hillshade workers). Progress and worker counts appear under Map layers. Failed display work can be retried without downloading the DEM again or invalidating a ready route.

Completed routing legs appear as soon as each worker finishes. Unfinished legs remain connected by purple dashed lines, including after a failed search; these joins are visual guides, not calculated routes. Their dashes animate while visible, stop when the route or page is hidden, and remain static when reduced motion is requested. Progress reports completed legs and active workers. Verified completed legs remain visible if another leg fails, while whole-route totals and GPX export stay unavailable. Editing route geometry discards obsolete partial results.

Live search progress is always shown: the advancing path for each active leg and its unfinished connector use prominent animated purple dashes with a white outline on the map. Animation stops when routing finishes or fails and respects reduced-motion preferences. The elevation profile shows provisional search paths separately from verified completed legs. Search paths may jump between branches; they never contribute to statistics or GPX exports. The elevation profile shows A, numbered stops and B with vertical guides before the first leg arrives, including while inputs load. Unsolved spans reserve approximate horizontal space without inventing elevations or a route curve. Snapshots are limited to at most four per second per worker and require at least 1,024 further search steps; oversized paths are skipped rather than shortened into misleading straight links.

The Waypoints panel groups **Start A** and **End B** together above **Required waypoints**, for both endpoint and GPX studies. Route visit order remains **A → required stops → B**. Drag a stop's three-bar handle to reorder it, or press Space/Enter and use the arrow keys; Escape cancels. Automatic `Stop N` names appear as grey placeholders and follow their current positions after inserting, removing or reordering. Entered names appear in black and remain unchanged; clearing a name restores the automatic label. New studies use a **Map points / GPX recording** toggle.

The study picker and **Proposed Route** controls stay above the Map layers / Waypoints / Routing settings tabs. Only the selected tab scrolls at ordinary desktop heights. Recording studies also have a **Show GPX** checkbox beside the proposed route's visibility control. Search stays at the upper left; the vertical legend folds into a right-edge drawer and lists only visible, active items. Zoom/compass/3D controls sit above the bottom-right scale; fullscreen stays at the top right. Export is grey with a spinner while busy and enabled only for a finished route; errors retain a visible Retry action. Single-route endpoint studies open directly to their route points; the section picker remains available for studies with multiple sections.

## Future work

See [routing future work](../../docs/routing-future-work.md), including bidirectional search with identical-result requirements.

Mapped routing can optionally include detailed road lines from the same QLD, NSW and Canadian basemap tiles. `includeRoads` defaults to false; enabling it applies the trail multiplier, slope exceptions and departure cost to those road edges. It excludes ferries, railways, sports tracks and Canadian winter-road lines, and does not establish legal pedestrian access. Routing input overlays draw trails with brown–white dashes and included roads with yellow–white dashes; the underlying basemap remains unchanged. Planned trail/road route segments use solid plum lines.

Refinement checks downstream Strava following history for each proposed change until it matches the accepted route again. A change that would add a departure stays in place, while valid refinement elsewhere survives. Continuously guided spans retain their trace classification. Native coverage, water, selected slope limits and weighted costs still govern each changed segment.

Start and End share two columns on wider screens and stack on narrow phones. The existing **Add waypoint** action inserts where it adds the least straight-line distance between consecutive anchors. In Routing mode, double-clicking covered terrain performs the same action, using the selected Free / Snap to GPX setting. Double-clicking outside coverage or on an existing anchor does not add a stop; Map mode retains double-click zoom. Right-click a numbered map waypoint to remove it; Start and End are excluded. Undo restores additions and removals.

### Cost explanations

Every routing weight has a top-right **ⓘ** button. Click or tap to open its
current function, setting, labelled plot and assumptions; Escape, the close
button or a click outside closes it. These explanations do not change settings
or trigger routing. Plots update with settings and use model cost units, not
walking time. Strava strength, integration, road masking and smoothing also have
plots. Conditional graphs state what is held fixed rather than implying they
measure the terrain under the cursor.

**Sidehilling** now integrates `weight × grade² / 0.15` over ground distance,
where grade is rise/run perpendicular to travel. This replaces the linear
absolute-grade cost and matches it at **15% grade**, about 8.5 degrees. At 30%
grade it costs twice the former amount; at 7.5% it costs half. The same native
samples and formula apply to search, route scoring and smoothing. Existing
weights remain unchanged; recalculation uses the new curve. Mapped trails still
remove this penalty, and Strava still discounts it.

The **Spur preference** explanation exposes both crest relief and the resulting
flank score: `min(1, slope / 0.15) / (1 + crest / 0.08)`. Crest relief takes the
maximum of the positive height above the higher flank divided by radius,
sampled across the local gradient at 12, 32 and 64 m. Flat ground scores zero;
on sloping ground this formula reduces but never completely removes the fee at
finite crest relief. The **Gully avoidance** explanation shows strength as
positive depth below the lower of two banks divided by the 8 m radius, taking
the maximum across four axes. Both intermediate scores are then multiplied by
weight and distance, with the usual trail/Strava handling.

**Strength drops** allows the first **10 percentage points** of each descending
run for free, measured after the selected curve and integration. A 30-point
fall costs `weight × 0.20`; a 10-point fall costs zero. Flat samples preserve
the run; a rise starts a new run without refunding prior charges. Context on
the same origin-anchored native profile carries the allowance across straight
edge subdivisions, including gradual falls. Turning the integration band still
defines a new profile, with no separate heading-change fee. Context is bounded
by the loaded heat footprint; it cannot grant terrain or slope exceptions.

**Strava centre preference** has a **5 m ground-distance free zone** around the
detected transverse centre. Beyond it, the score is excess offset divided by
local trace width, capped at 2. Raw-peak offsets are evaluated at the actual
sample position, so interpolation cannot leak penalties inside the free zone.
Thin under-resolved traces keep their existing zero centre penalty. A fixed
256 KiB geometry cache supports this calculation without per-pixel allocation.
Centre eligibility, travel intensity and raw slope evidence remain separate.

Recorded and proposed cost tables group components under Travel, Terrain,
Trails & Strava, Water & glaciers, Vegetation and Data coverage, with category
subtotals. Each component appears once. Subtotals are summed before display
rounding; the final total remains the router's reported total.


**Route comparison** includes component bars with a shared scale alongside the
cost tables. **Keep for comparison** holds up to five results per study with
their original scoring settings. **Kept routes** lets you inspect or remove one
result; **Clear kept routes** removes them all. Cost comparisons are scoped to
the same section. Kept routes last for the page session. The legend distinguishes proposed, kept
and recorded routes. Completed fallbacks with red sections can be kept for
distance and elevation comparison; their routing cost is excluded. Partial
and infeasible scores remain labelled. Changed
settings are called out because the held costs retain their original weights.
Zero-only components are omitted from the graph, but remain in the tables;
unknown costs are never replaced with zero.

See [the implementation plan](IMPLEMENTATION_PLAN.md) for persistent multiple
routes, linked/copied anchors and waypoints, drawn-route scoring, and GPS import
with approved study-boundary expansion. Those are planned follow-up features.

### Experimental v20 ridge preprocessor (offline only)

`createV20HeatmapSampler` in `heatmap-v20.mjs` accepts the normal zoom-15,
512 px grayscale heat buffer. It keeps raw evidence separate from geometric
membership and a monotone travel score. Road-masked pixels contribute neither.
Crossings do not force a tangent; nearby parallel arms do not boost their
intervening saddle. Each sampler uses a fixed memo of about 576 KiB.
The module is not used by the live routing worker or the Processed overlay.

Use `test/heatmap-v20.test.js` in the Node 24 test container for synthetic
crossings, shoulders, gaps, blobs, seams and exclusion masks. To reproduce
a saved-study ablation, use the same cached heat buffer, elevation grid,
endpoints and review settings. Sample the fine-grid reference at roughly
0.25 m ground spacing for recognized length and mean utility. In the
coarse ablation swap the sampler without changing the rest of the solver.
The local Whistler fixture used v20 Run, with lattice requests of 1.5 m
reference and 4 m coarse, Strava multiplier 0.05, departure 400 and centre 6.

Coverage increased from 246.2 m to 436.8 m of a 460.6 m reference. This is
one reference trace, not a general precision or recall estimate. The coarse
solve still cut the switchback: 166.1 m with this sampler, 163.6 m with the
raw-strength control, and 184.7 m with the legacy width filter applied to
v20 experimentally. Median of three local timings: 0.665 s, 0.459 s and
1.212 s, respectively. Leave live behavior unchanged. Do not commit the
private study inputs or provider data.

### Moving a study between servers

In Routing, open the source study and choose **Export study**. On the other server, sign in and choose **New → Import study backup**, then confirm an existing or new destination project. After confirmation the map opens the imported study’s area and shows terrain preparation progress, then opens its route editor automatically. The file contains the editable routes, stops, alternatives, notes and routing settings, plus the source track with its segment gaps if present. It does not contain downloaded terrain, saved route results, or other studies. The destination prepares terrain under a new study ID. Legacy review files are not accepted. Routing profile JSONs can be loaded from **Saved routing profiles → Import profiles**.


### Preview terrain coverage

New studies default to Mapterhorn. Choose **Automatic · regional first** to prefer a regional dataset in **Terrain area & source**. Saved studies retain their source. Choose an elevation dataset to draw the provider's
published coverage inside the proposed area, before downloading a DEM. **Coverage
layer** switches the preview independently of the selected acquisition dataset.
Mapterhorn source footprints, Queensland and NSW survey coverage, and Canada's
MRDEM and HRDEM can be inspected where applicable. MRDEM shows a coarse catalogue
extent; the Canadian HRDEM preview is for **Validate**, not a switch to HRDEM for
whole-study preparation. Footprints can overlap or have holes. The preview is not
a guarantee about a specific output pixel, and an unavailable provider catalogue
does not block preparation.

### Validate and refine a Mapterhorn route

Prepare a study with **Mapterhorn**, then calculate a route. **Validate** downloads
high-resolution elevation only around that route. In Canada, Automatic reuses
the prepared grid when the published 2 m footprint covers the corridor and the
actual grid is fine enough, otherwise it checks direct NRCan HRDEM. Use **Direct
Canadian LiDAR** to request the original survey explicitly. Footprints describe
likely coverage, not pixel provenance. The corridor width is
per side; widening it requires a new check. Validate uses the study downloader’s
configured concurrency (32 by default) and 4 GiB download budget. It streams
only the intersecting terrain blocks into a sparse browser index, with no
separate corridor block limit. A check leaves the route intact.
Red means a sampled slope exceeds the selected terrain limits; amber means
unavailable elevation. Straight-line overrides are not checked. The check is
about elevations and slopes, not approval, access, or on-the-ground safety.

**Refine** reruns local searches around flagged sections on that high-resolution
terrain while retaining required stops and enabled routing evidence. It previews
only accepted replacements; it does not overwrite the original. **Keep for
comparison** stores the refined geometry as a fixed comparison route. A failed
local search does not rule out a route beyond the corridor. Checks and refinement
previews are temporary; a change to the preview line invalidates them.

### Preview and confirm refinement terrain

Open **Validate & Refine** on a completed route, select the corridor half-width and
terrain source, and inspect the map before selecting **Download & validate**.
**Validate & Refine** first opens the corridor setup at ±150 m and draws a
dashed blue width preview. **Preview tiles** then checks the catalogue and shows the
download plan. After a one-second guard, the same action area offers **Download
& validate**, or **Validate** when the existing grid can be reused. **Refine**
is offered after validation flags slope; **Cancel** stays available throughout.

The dashed blue line shows the ground-distance offsets. Outlined squares
show planned terrain tiles. The regular coverage map switches to the intended
DEM during preview, and turns off when the download starts. Closing the panel
restores the previous coverage choice.
Published survey footprints are not a guarantee of usable elevation cells.
Validation identifies missing readings and reports the dataset and native grid
spacing actually used. Changing the width or source invalidates the previous
check. Refine works only on the checked grid and leaves the original route intact.
