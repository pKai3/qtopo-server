# qtopo-server

One XYZ tile source for Gaia GPS and other mapping apps, covering Queensland and NSW automatically. Queensland uses your editable vector style; NSW uses the official NSW vector basemap. Both are rendered into PNG tiles for the GPS client. The browser supports interactive vectors and a preview of the GPS raster tile source.

In Map and Routing, hold **Shift** while swiping with two fingers on a trackpad to pan freely at a fixed zoom. The map follows both scroll axes and the trackpad’s native momentum, including after Shift is released. A new swipe without Shift immediately zooms, even while the preceding pan is coasting. This uses `WheelEvent.momentum` where supported; older browsers fall back to a 200 ms idle boundary between gestures. Each swipe uses the native drag processing and render loop as one continuous movement, keeping terrain resolution and overlay updates from restarting every frame. Pinch zoom keeps its usual behavior.

**Canada Topographic (CBMT)** is available in **Map source**, with federal contours, trails, glaciers, water and place names in both vector and raster modes. Copy its raster URL from the viewer for Gaia. Canada is an explicit source; Automatic regional maps continues to combine Queensland, NSW and World. New route studies default to Mapterhorn. In Canada, the regional-first option uses federal 30 m bare-earth MRDEM where configured. Inland-water polygons come from the Canada Topographic basemap. See [Canadian terrain acquisition](docs/canada-dem-acquisition.md) for coverage, retained provenance and limits.

## Performance benchmarks

The reusable [benchmark toolkit](scripts/benchmark/README.md) includes sequential server comparisons, saved pan patterns, live tile-request visualization, box plots and offline replay. It captures and restores the selected container’s current settings. See the guide for the read-only preflight and one-command remote launcher.

## Terrain route review

The [bushbash routing viewer](tools/route-review/README.md) runs inside QTopo at `/routing/` for all visitors. Create studies by clicking the map, searching for places/coordinates or importing a GPX. It fetches supported terrain and mapped water, with editable sections, required waypoints, elevation profiles and provisional terrain routing. Personal recordings and studies stay in persistent storage outside the image. See the [DEM source list](docs/dem-sources.md) for coverage and access.

## Release channels

- `docker.io/pkai3/qtopo-server:latest` — tested QLD + NSW release.
- `docker.io/pkai3/qtopo-server:stable` — an explicitly approved, tested release, promoted from an existing commit image without rebuilding.
- `docker.io/pkai3/qtopo-server:fallback` — original pre-chat, pre-NSW image, preserved by digest without rebuilding it.
- `:sha-30852c2` — previous Stable image, retained for rollback after promotion of `cb6060f`.
- `:stable-before-15a5c79` — previous stable release through PR #12, retained for rollback.
- `:pre-nsw` — another permanent reference to that same pre-NSW image.
- `:stable-before-nsw` — the older stable image.
- `:sha-<commit>` — individual new releases.

The pre-NSW source is tagged `pre-nsw` in GitHub. New builds publish **latest only**, after unit tests and native Linux rendering checks. Latest publication verifies that Stable stays unchanged and that Fallback retains its pinned digest. The manual **Promote approved stable image** workflow takes the full tested commit SHA, verifies the image revision, and promotes its exact digest without moving Latest or Fallback.

## Unraid

For a fresh install, use the [Unraid template](unraid/qtopo-server.xml). Save it as `/boot/config/plugins/dockerMan/templates-user/my-qtopo-server.xml`, then choose `qtopo-server` from the template menu under **Docker → Add Container**. It defaults to the approved Stable image, a 4 GiB RAM limit, eight render workers, a **10 GiB maximum cache**, and **5 GiB minimum free disk space**. The two storage settings appear in the normal settings view. Change the host port or data folder if another QTopo instance already uses them. This template is stored in this repository; it is not an automatic Community Applications listing.

Keep the existing container port **8080**, host port (for example 9878), and host folder mounted at **/data**. Map delivery does not require a template change. The status page is public and read-only. Tests and cache clearing run only through the container CLI. Raw application logs remain private unless the configured networks and hostnames permit access. No second network port or extra login is required.

| Setting | Value |
|---|---|
| Repository | `pkai3/qtopo-server:stable` for the approved release; `:latest` for testing |
| Container port | `8080` |
| Host port | Your current port, e.g. `9878` |
| Container data path | `/data` |
| Host data path | Your existing appdata folder |
| Optional timezone | `Australia/Brisbane` |
| Optional ownership | `PUID=99`, `PGID=100` (Unraid nobody:users) |
| Maximum cache size | `CACHE_MAX_GIB=10` |
| Minimum free disk space | `CACHE_MIN_FREE_GIB=5` |
| Prepare statewide NSW 2 m contours at boot | `NSW_CONTOURS_ENABLED=1` |
| Retained NSW contour packages | `NSW_CONTOURS_DIR=/data/contours/nsw` |

Existing `/data/styles/style.json` edits are retained. NSW's style is seeded into `/data/styles/nsw.style.json` on first boot. New caches live in `vector/v2`, `raster/v2`, and `resources/v2`; older cache files are left in place for rollback.

If switching an existing root-owned installation to PUID/PGID, set `FIX_PERMISSIONS=1` for the first start to change ownership of the configured data directories, then remove it. Without PUID/PGID, the container retains the previous root behavior. Stop the old container before starting a replacement against the same data directory.

Keep using `http://<unraid-host>:<host-port>/raster/{z}/{x}/{y}.png` in Gaia or your existing mapping app. No provider selection is required. Open the browser preview and use the **Copy basemap URL** menu when setting up a new app. To roll back, change the Unraid repository to `pkai3/qtopo-server:stable` and update the container; the same mount and port still work.

### Status and private logs

The map includes a compact, independently collapsible **Server activity** panel with Rendering and Waiting queues, using the same requested/nearby/zoom colours as the full activity page. It remembers whether you leave it open and polls only while expanded and the page is visible.

**Map / Routing / Status** buttons stay above the collapsible map controls. Map, routing and status are public; routing is hidden only when `REVIEW_ENABLED=0`.

**Find a place or coordinates** centres the map and adds a removable pin. Enter a place name and press **Find** or Enter, then choose a result. Names are looked up directly from the browser using the hosted [Photon service](https://github.com/komoot/photon#demo-server), international; no local place database is installed. Only submitted searches are sent, and the last 32 distinct searches are cached in memory for that page session. Photon permits modest use but does not guarantee availability. Coordinate pairs are parsed entirely in the browser, without a lookup: use latitude then longitude, such as `-28.28, 152.70`, or hemisphere notation such as `28°16′48″S 152°42′00″E`. The search pin keeps the same appearance in **With map detail** and **Imagery only**. Search keeps the current appearance and map mode; automatic state selection continues to follow the map centre.

Open `/status` on the normal server URL for public, read-only activity charts. `/readyz` returns aggregate counters, settings and readiness; it omits individual tile locations, test coordinates and local maintenance details. It returns HTTP 503 with an explanation when storage checks fail, disk limits cannot be met, memory admission cannot read its limit, requested work stalls, or three consecutive renders or required provider downloads fail. Optional regional imagery failures appear as warnings on Status and in `health.warnings`; World Imagery remains the fallback, and its own failures still affect readiness. The dashboard continues showing live figures and the reason while degraded. Actual successful renders/downloads clear their corresponding failure state. An idle server starts ready; no extra map downloads or renders are scheduled just to check health. `/healthz` remains the lightweight process liveness check used by Docker, so an upstream outage does not itself cause restart loops. Readiness transitions are also logged. Enabling ZeroTier is not required to view status. The former `/api/actions/*` web endpoints return 404 for every client, including localhost and trusted proxies.

Raw logs contain requested tile locations and remain restricted. The log panel is shown only to allowed clients:

- `ADMIN_ALLOWED_NETWORKS`: verified client addresses/CIDRs for private logs; empty disables raw logs for web clients.
- `ADMIN_ALLOWED_HOSTS`: exact names/IPs used for private logs, without schemes or ports.
- `TRUSTED_PROXIES`: only the proxy's actual source address as seen by QTopo. This also allows correctly forwarded HTTPS URLs. Never trust an entire Docker/LAN network as a proxy.

A public DNS name still uses its public route when ZeroTier is enabled. That affects private logs; map, routing and status pages are public. For raw logs, allow the actual client address seen by the trusted proxy or open QTopo through an allowed LAN/VPN address. Existing Unraid containers need log access variables added to their saved template; updating the image alone does not add new template fields. Read full container logs from Unraid or `docker logs` when needed. Forwarded private addresses from untrusted peers cannot enable log access.

The public status page's **Tile flyby** switch shows a sample of freshly rendered
tiles drifting up the right edge. It is off by default and remembers the browser's
choice. The preview feed is public and contains map images, zoom, style and render
priority, without client identifiers or tile coordinates. Raw logs remain private.
Hidden pages stop watching, and reduced-motion
settings use still cards. The existing renderer creates a 160px JPEG after saving
the requested PNG, sampling at most four jobs per second across all viewers. There are
no extra map renders or tile downloads. Sampling stops within three seconds of the
last viewer disconnecting; history is bounded to 32 small images for 15 seconds.

## Maps and tile URLs

Use **`/raster/{z}/{x}/{y}.png`** for the automatic regional map, with a global fallback, at zooms 0–18. Set the GPS source’s maximum zoom to 18; the browser uses the same limit. The server selects the QLD or NSW vector service by location, renders the selected vector data to PNG, and combines both renders within tiles that cross the state boundary. Output is always TILE_PX (1024 by default), with the same XYZ grid as before. Keep the tile-size setting that already works for QLD in your GPS app. The 1024px output is rendered directly from vectors at double pixel density, preserving the same geographic extent and label scale. If your container explicitly sets `TILE_PX=512`, change it to `1024` to use the higher resolution.

NSW’s published tile index selects the available vector parent at high zooms, avoiding requests for nonexistent child tiles. The renderer draws those vectors at the requested zoom. Both states render directly at the configured output resolution; the automatic route does not use scanned map sheets. Automatic raster tiles use the same combined cartography throughout the world, with an opaque ground layer, consistent ocean colours and one layer order across regional boundaries. Their cache is separate from standalone provider tiles. Labels-only and hillshade-only exports remain transparent. Previously downloaded tiles in a GPS app may need refreshing.

### Appearance profiles

The unqualified `/{z}/{x}/{y}.png` and `/raster/{z}/{x}/{y}.png` URLs follow `DEFAULT_PROFILE`, initially `readable`. Choose a **Basemap** in the viewer and use the adjacent copy icon to add it as a separate Gaia source. Hover or focus a copy icon for its action.

| URL path | Appearance |
|---|---|
| `/default/{z}/{x}/{y}.png` | Default cartography with Light global hillshade at 70%, below labels; prepared NSW contours when available |
| `/default-no-hillshade/{z}/{x}/{y}.png` | The same cartography without any hillshade |
| `/default-vector-hillshade/{z}/{x}/{y}.png` | Default cartography with Global vector hillshade at 70% of its 40% scale (28% strength), below labels |
| `/readable/{z}/{x}/{y}.png` | Compatibility alias for Default |
| `/hillshade/{z}/{x}/{y}.png` | Readable with subtle DEM terrain shading where prepared; ordinary Readable elsewhere |
| `/ready/hillshade/{z}/{x}/{y}.png` | Same appearance; waits for completed terrain before delivering a PNG to Gaia or another external client |
| `/ready/hillshade-overlay/{z}/{x}/{y}.png` | Transparent survey hillshade only, for layering over another map |
| `/mobile/{z}/{x}/{y}.png` | Mobile sizing (formerly Mobile 3×) |
| `/nsw-2m/{z}/{x}/{y}.png` | Readable with official NSW 2 m derived contours; available after preparation |

`/mobile-3x/{z}/{x}/{y}.png` remains an alias to Mobile, using the same live style and rendered cache. Mobile 2× and the original enlarged variants are retired from the viewer choices; existing URLs remain compatible. Classic has been retired; old Classic and Readable links now resolve to Default. Stored profile IDs and `DEFAULT_PROFILE=readable` remain compatible. The vector style is unshaded; default external raster tiles include exactly one Light overlay at 70%.

These names always select the current recipe; no version suffix is required. QLD/NSW selection remains automatic. The PNG dimensions and XYZ geography stay the same. Readable, Mobile, Mobile 2×, Readable Light, Hiking Light, and the explicit NSW 2 m profile use the independent prepared contour source once available. Source data, fonts and sprites are shared; prepared styles, rendered tiles and prefetch groups are isolated by profile. Saved style files are never overwritten. Recipe changes get fresh server cache revisions without clearing any existing cache; Gaia's own saved/offline tiles still require a refresh or download to see changes.

Readable and Mobile use softer land/contour colours and stronger text halos. Walking trails have dark green strokes and light outlines in both bundled and installed profiles. Maintained Readable and Mobile styles ship with the app, so fresh installs and local previews use the same defaults as the live map. Power lines are thin grey dashes at every display scale. In QLD, opaque water polygons cover waterway skeleton lines inside permanent water bodies while keeping external creek segments and drawing shorelines, roads and bridges above them. QLD point symbols that previously centred icon and text together let their label choose a clear side; the icon remains at its actual location. Existing custom label offsets are respected. NSW uses its own published ordering and collision rules, with larger features and revised water/contour colours. Pre-rendered NSW map sheets cannot be restyled.

In the browser, Automatic keeps the same World Topographic vector source across z6. Below z6 its native overview tiles are unmasked; at z6 and above the server clips them to locations outside the regional maps. Regional layers start at z6. The Globe control flattens gradually before that handoff. The server caches native vector tiles on demand rather than preloading entire zoom levels.

Advanced clients can request `/raster/{profile}/{provider}/{z}/{x}/{y}.png` or `/styles/{profile}/{provider}.json`. `/styles/default/auto.json` combines QLD, NSW and the global fallback in one vector style. Geometry is clipped at regional boundaries; labels from all sources sit above Strava. The global fallback uses Esri World Basemap v2 and World Contours v2, with its built-in hillshade removed. Selected shading is applied once. Legacy provider-specific routes follow the configured default. `/api/providers` lists profiles, aliases, retired-choice visibility and absolute tile templates; `/?profile=mobile&mode=raster` opens the Mobile preview.

### Optional DEM hillshade

**Compute** uses the Hillshade overlay, containing only translucent
black terrain shadows, with no background, contours, labels, roads or water
fills. Choose Compute under Hillshade and copy its finished Gaia URL to add above
your existing map. Missing elevation is fully transparent. It shares the same
prepared DEMs, downloads and limits as the full-map Hillshade appearance;
no extra elevation copy or download is needed. It also uses the usual PNG size,
automatic QLD/NSW boundary and z18 display limit.

The finished URL is `/ready/hillshade-overlay/{z}/{x}/{y}.png`.
Omit `/ready` for live tiles that return immediately and stay transparent while terrain prepares. It has
provider-specific variants, such as
`/ready/hillshade-overlay/nsw/{z}/{x}/{y}.png`. These overlay tiles
show shading alone and update as tiles arrive. They do not request vector tiles,
glyphs, sprites or the NSW vector coverage index.

The web viewer separates **Basemap** from independent overlays. Hillshade is
**Off** by default, with **Vector / Raster / Compute** segmented choices and an
opacity slider. Internal vector and raster previews apply only the selected overlay; they request unshaded basemap pixels to avoid double hillshade. External Default raster tiles include Light at 70%. Mobile remains unshaded.
Compute uses `/?profile=readable&hillshade=compute`; external clients can still
use `/ready/hillshade/{z}/{x}/{y}.png`. `DEFAULT_PROFILE` remains `readable`.
Older installations must remove `RELIEF_QLD_SOURCE=mosaic` before starting;
that source option has been retired. Existing source and cache files are retained.

**Raster** uses Esri's [World Hillshade](https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer)
as ready-made tiles, without downloading DEMs or preparing terrain shading.
QTopo converts their brightness into transparent black shadows, preserving
basemap colours in both vector and raster views. The opacity slider controls
shadow strength. Source images and converted PNGs share the disposable resource
cache; concurrent requests reuse the same download and conversion.
It requests native tiles through zoom 15, falling back to a parent down to zoom 13 only when the service confirms no coverage. Timeouts and service errors are not mistaken for absent data.
Source attribution is retained; these tiles are not stored as offline DEM data.
Each active overlay has a **copy icon** with a tooltip. Hillshade URLs contain only
transparent shading; Strava URLs retain the selected activity and palette.
Set overlay opacity in the receiving map app. Raster accepts zooms through 18
by enlarging its best available source, matching the browser view. The light-v3 URL removes the source's warm neutral tint; older URLs remain compatible.

**Vector** uses Esri World Hillshade v2 polygons as transparent black
shadows. Its maximum strength is 40%: setting the slider to 100% applies 40%
opacity, and lower settings scale proportionally. Vector viewers use the polygon
tiles directly; its copy URL is `/overlays/hillshade/global-vector-v3/{z}/{x}/{y}.png`,
with the same 40% cap. Vector, Raster and Compute are alternatives and never
stack. Labels stay above the selected shading. Raster and vector hillshade leave
neutral ground transparent: raster conversion removes Esri's warm background
tint, and vector shading excludes the full-tile base and highlight polygons.

**Satellite imagery** offers World Imagery, Best Regional, and configured Copernicus layers in
Map and Routing, with opacity. Best Regional selects imagery by tile location:
Queensland's public aerial/satellite mosaic in Queensland, and World Imagery
elsewhere or when a regional tile is unavailable. NSW imagery is provisioned
through NSW_REGIONAL_IMAGERY_ENABLED=1; leave it disabled on public deployments
unless the mixed-source imagery reuse terms have been cleared. Victoria's Vicmap
Aerial feed is opt-in through VIC_REGIONAL_IMAGERY_ENABLED=1 for permitted use. British
Columbia catalogue orthophoto mosaics are opt-in through BC_REGIONAL_IMAGERY_ENABLED=1. See
[imagery sources and attribution](docs/satellite-imagery.md). Copernicus supports layer selection, date ranges
and cloud-cover filtering. See [satellite setup](docs/satellite-imagery.md) for
the instance ID configuration; an OAuth client secret is not required.

After three regional imagery download failures, QTopo pauses that provider for
60 seconds. Fresh cached imagery remains usable; other tiles immediately use
World Imagery during the pause. The next uncached request after the pause is a
single recovery probe, with other requests still falling back while it runs.
A successful response resumes normal downloads; failure starts another pause.
The same limit covers map tiles, browser processing, labels and prefetching.
Missing tiles (HTTP 204/404) are normal coverage gaps and do not trigger it.
When a configured regional source cannot supply a tile, its World fallback is
cached by browsers for at most one minute so a recovered source can become
visible again. No background recovery polling is scheduled.

**Strava heatmap** has **Off / All / Foot / Cycle / Water / Winter** controls,
opacity, a specific activity filter and a colour palette. All 47 activity/group choices and six palettes from the
[heatmap guide](https://tjasz.github.io/heatmap/) are available. Tiles use the
default `strava.csinger.com` upstream through QTopo's normal resource cache,
with independent cache keys per activity and colour; zoom 15 tiles enlarge at
closer zooms. Empty tiles stay transparent. Main-map URLs retain overlay
settings. These display controls do not change routing weights or routing's
separate activity selection.

**Strava Global Heatmap v20** is an opt-in source in both selectors. The existing
Global source remains the precoloured v19 default, with the same URLs and cache
identity. v20 requests `/{activity}/grayscale/{z}/{x}/{y}.png?v=20` from the same
proxy. QTopo retains that original scalar PNG once per activity/tile, then makes
separately cached colour tiles. Grayscale brightness becomes alpha exactly:
black is empty, and even intensity 1 remains nonzero. All six fixed QTopo
palettes preserve the same alpha; there is no per-tile contrast adjustment.

v20 brightness and v19 displayed opacity are different strength scales. Routing
and the Processed view use the selected source's values without recalibration;
the same routing weights can therefore produce different results. Keep v19 for
existing comparisons, and select v20 explicitly when evaluating native scalar
evidence. Switching source/revision separates cached routing inputs. The
existing **Global + personal heatmaps** choice continues to use v19 and does not
double-count the alternative v20 source. See the
[Strava URL history](https://wiki.openstreetmap.org/wiki/Strava#URL_history).

Additional personal Strava proxies can be added with `STRAVA_HEATMAP_SOURCES`,
a JSON array. No personal source is enabled by default. Each enabled entry is
a named source available in the map and routing selectors; selecting it for
display does not change the independently selected routing source. The automatic
**Global + personal heatmaps** choice combines Global with every enabled personal
source, including additional owners added later. Overlap reinforces strength as
`1 - product(1 - alpha)`: two traces at alpha 156/255 become 217/255; a trace seen
in only one source is unchanged. Strength stays capped at 1, with alpha-weighted
colour. Both display and routing use the combined result. For example, with a personal proxy already configured for
its owner's heatmap target, the environment value can be:

```json
[
  {
    "id": "my-tracks",
    "name": "My Strava tracks",
    "urlTemplate": "http://strava-personal:8080/{color}/{z}/{x}/{y}.png?missing=empty&filter_type={activity}&include_everyone=true&include_followers_only=true&include_only_me=true&respect_privacy_zones=true&include_commutes=false",
    "tileSize": 512,
    "ttlHours": 1
  }
]
```

Add another entry for each separately configured owner/proxy. The existing
`global` source is unchanged; `global`, `global-v20` and `combined` are reserved IDs. IDs use lowercase letters, digits
and hyphens, beginning with a letter. Templates require `{z}`, `{x}` and `{y}`;
`{activity}` and `{color}` are optional substitutions. Use the exact tile path
and query supported by that proxy; fixed query values remain fixed when the
activity selector changes. `tileSize` is 256 or 512 (default 512); routing
normalizes either to its 512-pixel grid. Routing requests the purple palette
independently of the display colour, so that palette must be available in a
template containing `{color}`. `ttlHours` defaults to 1 for personal sources
and must be greater than zero and at most 168. `enabled: false` removes an
entry from the catalog without requiring an upstream template.

Restart QTopo after configuration changes. Cache identities include source,
template and settings; an optional `revision` string can force fresh content.
The combined revision includes every enabled source and the combination recipe.
Its cache expires with the earliest component; a failed component makes the
combined request fail so it cannot silently show or route with a partial set.
The catalog publishes only names, IDs, dimensions and opaque revisions, never
upstream URLs. Personal upstream URLs are omitted from download logs. The
proxy retains its own Strava session; QTopo does not discover or import browser
cookies. Source selection, filtering and revisions survive saved map URLs and
routing settings. Configured sources use the existing QTopo application access;
this configuration does not add per-person access controls.

Browser vectors and server PNGs use the same transparent raster overlay. It is
placed above initial land fills and below all strokes, contours and labels;
later water/urban fills keep their existing masking. It follows the live
Readable base unless `/data/styles/hillshade.json` supplies an explicit editable
base. Profile export/sync works as usual; generated relief is never saved in
style files. Prepared NSW contours are also used when available.

Shading uses **numeric raster elevations**, not the retained NSW 2 m contour
catalogue. With `RELIEF_AUTO_ENABLED=1` (the default), browsing Hillshade queues
missing DEM tiles in the background. Nothing is downloaded at startup. There
are two delivery modes for the same appearance:

| Mode | Automatic QLD + NSW PNG URL | Behaviour |
| --- | --- | --- |
| Live browser preview | `/hillshade/{z}/{x}/{y}.png` | Immediately renders available shading and the normal map elsewhere. The viewer checks for completed tiles every second and refreshes changed tiles. |
| Finished tiles for Gaia and other clients | `/ready/hillshade/{z}/{x}/{y}.png` | Waits for terrain preparation across the requested tile before rendering its PNG. Confirmed missing coverage uses the normal map. |

Both vector and raster browser previews use live delivery, preserving the camera
and appearance. **Advanced previews → Copy live Hillshade tile URL** exposes that
URL separately. A provider-specific finished URL is also available at
`/ready/hillshade/{provider}/{z}/{x}/{y}.png` (`qld` or `nsw`). All URLs retain the
z18 display limit.

Finished requests share background preparation without occupying PNG render
workers. They protect their terrain from cache eviction until delivery ends and
take priority over live-view preparation and speculative areas in both DEM pools.
Each footprint is queued in one transaction; waiting polls do not keep rewriting
the queue or its neighbours. They capture the completed source revision before rendering. A source failure returns
an uncached `503`; exceeding `REQUEST_TIMEOUT_SECONDS` (120 seconds by default,
including PNG rendering) returns an uncached `504`. Both include `Retry-After: 3`.
They never send a temporary unshaded placeholder as a successful finished tile.
Clients and reverse proxies may impose shorter timeouts, and retry behaviour
depends on the client; a failed offline download may need retrying. Previously
saved Gaia tiles do not update themselves. With automatic DEM acquisition disabled,
finished delivery uses only configured manual publications and the normal base
outside their coverage.

Automatic QLD coverage uses the configured regions in `public/regions.json`
(including the Queensland overview extent), with numeric exports from the
[QLD elevation time-series service](https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer).
Discovery selects public ground DEM surveys at 5 m or finer, preferring finer
then newer surveys, and explicitly locks each export to its survey ID. NSW uses
the separate [NSW 5 m elevation ImageServer](https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer).
Neither service guarantees usable elevation at every location. Survey masks,
nonfinite samples and nodata remain transparent; no heights are invented.

Automatic preparation groups demand into **fixed geographic blocks**, rather
than downloading each display tile separately. Nearby requests share one block
job, including requests at different zooms. At fine scales, one QLD block covers
a z15 tile (about 1.16 km² near latitude 28°) and supplies sixteen z17 tiles,
four z16 tiles and their z15 parent. NSW uses a z13 block with z13–15 outputs.
QLD requests below z15 and NSW requests below z13 use bounded display-resolution
blocks; zooming out never starts a large native-resolution regional download.
The map display limit remains z18.

Fine-scale QLD survey blocks retain **Float32 elevations on the published service's
native grid**, with nearest-neighbour sampling, an explicit QLD survey ID and
lossless TIFF compression. The original survey CRS can differ from the service
CRS; these are numeric service exports, not a claim of unchanged original survey
files. The Scenic Rim 1 m survey has approximately 1.14 projected-metre cells.
Web Mercator spacing and ground resolution are recorded separately. Coarse-scale
blocks remain explicitly labelled display resamples, never native 1 m data.

NSW detail blocks retain lossless Float32 exports on the service's aligned
5 projected-metre grid, using bilinear interpolation. That Web Mercator grid
differs from the original elevation grid; nearest-neighbour exports produced
repeated rows/columns and visible hillshade grid artefacts. NSW exports are
therefore labelled as resampled service data, not original survey pixels.
Upgrading regenerates automatic NSW hillshade on demand with fresh cache
revisions. Existing source files and old snapshots remain available; QLD and
ordinary map caches are unaffected. Gaia's already saved tiles need refreshing.

Each native block is capped at eight million source samples per survey and split
into service-grid windows no larger than 1280 × 1280, also respecting the
publisher's export limits. A typical Scenic Rim block needs one approximately
1091 × 1091 export. Wider/finer surveys can require several windows, within the
same job byte budget. Validated source TIFFs, masks, grid information, survey
metadata, checksums and publisher credits remain available in
`relief/automatic/blocks/{provider}/{z}/{x}/{y}`. All three output zooms are derived
locally from those files, with a halo and conservative nodata masks. Small atomic
publications supply completed tiles while processing continues; existing in-flight snapshots stay valid.
Already retained legacy per-tile sources and prepared tiles remain intact.

Identical QLD survey requests sometimes return correct elevations and sometimes
grids collapsed to the survey-wide minimum and maximum. A quality guard rejects
this collapse and permits at most sixteen fresh exports within each job's byte
and time limits. Rejected-value retries vary the request URL to bypass intermediary
response caches; the exact request remains recorded in source provenance. Invalid responses are retained for diagnosis but never promoted
to reusable DEMs. CRS, grid, nodata and units are validated. NSW declares metre
heights; QLD uses an explicit metre-height source contract recorded in provenance.
Set `RELIEF_AUTO_ENABLED=0` to use only the offline publications below.

Acquisition and shading use independent pools: **32 download slots**
(`RELIEF_DOWNLOAD_CONCURRENCY`, independent of vector-tile concurrency) and
**four processing slots** (`RELIEF_CONCURRENCY=1..4`). Acquisition includes
numeric validation but performs no hillshade generation. Completed validated
Float32 blocks wait on disk for a processing slot; shading never holds a download
slot or makes upstream requests. Each acquisition process makes one service
request at a time, so the slot count is an upper bound on simultaneous HTTP
transfers. QLD and NSW use the same scheduler and concurrency limits.

These are concurrency ceilings. Memory admission also reserves room for active
workers to grow, so “Waiting for memory” can appear before Docker's measured
usage reaches the container limit. Terrain can release idle PNG workers, keeping
one warm and leaving active/queued map work alone. Concurrent downloads reserve
room for a shading worker so completed blocks can make progress. The terrain
details show measured usage at the last admission check, worker growth reserves,
shading capacity and safety headroom separately; active downloads and processing
remain visible while further work waits.

Processing prioritizes explicitly requested tiles within each block, publishing
small completed batches before the remaining tiles and other zoom levels finish.
During foreground PNG rendering, one requested terrain processor can continue.
Additional processing and speculative
terrain wait for map traffic to settle; memory admission still applies.
The browser refreshes only the changed relief tiles using MapLibre's supported
`refreshTiles` API, preserving the base style, labels, contours and existing
textures while replacements load. A bounded change history falls back to
refreshing the relief source after long absences/restarts. The next pan refreshes
relief's off-screen cache. The PNG browser preview refreshes only requested map
tiles whose render footprint intersects changed terrain, including metatile
buffers and overzoom. It retains old pixels while replacements arrive.
Server PNG cache keys depend on local terrain content; distant publications keep
cached maps and neighbourhood prefetch history. Style edits, local coverage
changes and manual DEM replacements still select fresh derived tiles without
deleting earlier snapshots. This does not change Gaia's offline behaviour.

`RELIEF_PREFETCH_RADIUS=1` adds the eight neighbouring geographic blocks around
actual requests (0 disables it, 2 allows a larger ring). It never expands from
prefetched areas. Visible demand takes priority, can promote shared prefetch work,
and displaces queued speculative areas first. Prefetch leaves one slot in each pool
available when multiple slots are configured. The combined queue is bounded
at 64 blocks; demand expires after ten minutes.

There is **no daily download quota**. Automatic elevations and their shaded tiles
share the normal **10 GiB map cache** (`CACHE_MAX_GIB`) with vector, raster and
resource tiles. Old unused terrain areas are evicted together with their index
entries when space is needed, and can be downloaded again. Periodic expiry uses
the vector lifetime; cleanup does not wipe all coverage every hour. Active workers
and terrain held by finished-tile requests are protected. Cache accounting includes the physical SQLite index (freed pages
are reused), source TIFFs, rejected responses and preparation files. Concurrent
writes can temporarily exceed the target before the shared cleaner reclaims space,
as with ordinary map tiles. The existing free-space floor still applies.

Manual relief publications, deliberately saved routing inputs, NSW contour
archives and user styles remain outside this disposable cache. Copy any automatic
raw DEM needed permanently for routing to a retained dataset first. The former
`RELIEF_DAILY_MAX_MIB` and `RELIEF_MAX_GIB` settings no longer impose independent
terrain limits.

Workers run at low CPU priority and respect storage pressure and memory headroom.
DEM downloads can continue alongside PNG rendering. Foreground PNG work limits
shading to one requested processor; speculative PNG prefetch does not pause the terrain pools.
Each acquisition remains bounded at 32 MiB; each stage has a 120-second deadline
(`RELIEF_JOB_TIMEOUT_SECONDS`) to prevent a broken export from retrying forever.
A failed stage gets at most three attempts. Rejected values retry after 5 then 15
seconds; network failures back off for 60 then 120 seconds. Confirmed missing
coverage is cached for seven days. A later visit can request deferred work again.

`/api/relief` and the viewer show active/queued areas, retained coverage at each
map scale, cumulative transferred bytes, and the last block's area, size and
duration. Timings distinguish service/transfer, local preparation, shared metadata waits,
retry delays and worker overhead. Service time includes upstream export generation, not just network
transfer; local preparation includes validation, disk access, resampling and
hillshade generation. Total block time includes the processing queue; queue/startup
overhead is reported separately. These timings exclude browser drawing. Coverage is grouped by zoom to avoid counting overlapping zoom levels
multiple times. After fixing a persistent source error, run
`node scripts/relief.js retry-failed [qld|nsw]` and reload the map to allow new
demand. This command does not start a bulk download.

Tiles publish atomically into a SQLite index. Each provider has its own versioned
snapshot; publication never overwrites existing tile bytes. Eviction advances only
the affected provider revision. Already acquired PNG buffers stay valid; a later
request for evicted shading receives a transparent, non-immutable cache miss. Only the
affected Hillshade render footprints get new cache identities. Unrelated style revisions and manual publications are preserved. A missing or failed optional DEM
never produces a blank base-map PNG or an unbounded upstream retry.

`RELIEF_DIR` defaults to `/data/relief`. Only its `automatic`
subtree is managed as disposable cache; manual publications
remain retained. To prepare
a bounded local DEM publication, supply an input JSON like this (paths relative
to that JSON, or absolute container paths):

```json
{
  "provider": "qld",
  "attribution": "Publisher, survey title and applicable licence",
  "sources": [{
    "file": "elevation.tif",
    "sha256": "<verified 64-character SHA-256>",
    "verticalUnits": "metres",
    "provenance": "metadata.json"
  }]
}
```

```sh
# Run in a separate, resource-limited container from the same built image.
# Input is read-only; retained sources, staging and publications use /data/relief.
docker run --rm --cpus=1 --memory=768m --entrypoint python3 \
  -v /absolute/dem-input:/input:ro -v /absolute/qtopo-data:/data \
  qtopo:local scripts/prepare-relief.py --input /input/relief.json
```

The initial importer accepts unrotated EPSG:3857 numeric DEMs with explicitly
verified metre elevations, a checksum and source provenance. Other CRSs must
first be explicitly reprojected with their provenance retained. It validates
units and nodata, preserves original DEMs and metadata, normalizes invalid
samples, and shades globally aligned tiles with neighbour pixels. GDAL
multidirectional hillshade uses explicit `scale=1` and
`zFactor=1/cos(midlatitude)` to compensate Web Mercator horizontal scale. Each
publication is limited to two degrees in each direction so that this local
scale approximation remains reasonable. Shadow opacity is capped at 90/255;
flat terrain and unlit coverage gaps do not acquire an opaque grey/white sheet.
See the [GDAL hillshade documentation](https://gdal.org/en/stable/programs/gdaldem.html)
and [MapLibre raster specification](https://maplibre.org/maplibre-style-spec/layers/#raster).

Preparation is serial, runs at low CPU priority, caps GDAL cache at 64 MiB,
and checks free space before large writes and during tiling. It defaults to
50 million source pixels, 20,000 candidate tiles, and the configured
`CACHE_MIN_FREE_GIB` floor (5 GiB). `--min-zoom`, `--max-zoom` (at most 18),
`--max-pixels`, `--max-tiles`, and `--min-free-bytes` set explicit bounds. A
pressure failure or interruption exits without automatic retries or changing
the current map. Source data is retained for a subsequent run. Use a bounded
regional mosaic, not a statewide job alongside foreground rendering.

Each input lists **all DEMs for that provider's new publication** (up to 32).
Later entries take precedence in overlaps; an invocation replaces the provider's
published coverage, rather than appending to it. Adjacent exports should use the
same aligned grid/survey. Build all desired regions together to retain them.
The completed MBTiles and manifest are published under immutable revisions;
only then is `qld/current.json` or `nsw/current.json` switched atomically. Earlier
publications remain for in-flight requests and rollback. New requests refresh
within a second, and the visible viewer checks for revisions every second.
Only the affected Hillshade provider's style/PNG cache identity changes; existing
base-map caches and live style files are preserved. Gaia's saved/offline tiles
still need refreshing. To roll back, atomically replace `current.json` with an
older `published/<revision>.json`; retain the corresponding MBTiles.

No DEMs or private crops are bundled in the repository or image. Retained service
data inherits publisher/survey terms; verify those terms before redistributing
a dataset. The verified
local QLD examples use Scenic Rim 2023 LGA, nominal 1 m, from the
[QLD elevation service](https://spatial-img.information.qld.gov.au/arcgis/rest/services/Elevation/DEM_TimeSeries_AllUsers/ImageServer).
That service contains mixed surveys/resolutions: selecting survey 503 does not
establish 1 m coverage elsewhere. Its retained metadata records CC BY-NC 4.0
and potentially different individual source terms; preserve those records and
verify publisher/survey terms before distributing new data. NSW numeric DEMs
are separate inputs; this implementation does not fetch or claim statewide NSW
1 m/2 m raster coverage.

Validation: `npm test`; inside the image,
`python3 test/relief-preparation.test.py` verifies synthetic nodata, seams,
checksums, budgets and atomic replacement. For native checks in an isolated
test container, first run `python3 test/fixtures/prepare-relief.py /data/relief`,
start the server with `NSW_CONTOURS_ENABLED=0 PREFETCH_RADIUS=0`, then run
`node scripts/smoke-relief.js`. Comparison images go to `/tmp/smoke/relief`.

### Retained NSW 2 m contours

Release images prepare the **complete statewide NSW 2 m contour catalogue** by default: **343 sheets and 29.2 GB (27.2 GiB)** of compressed source archives, plus prepared tiles and temporary processing space. The default catalogue is `assets/nsw-contours-catalog.json`. The normal map remains usable during preparation, with native NSW contours outside the prepared area. Set `NSW_CONTOURS_ENABLED=0` to disable this feature, including its download.

The local development preview is deliberately limited to **Mount Lindesay** (**167.6 MB / 159.8 MiB** of source data) using a read-only mounted one-sheet catalogue that overrides the image catalogue. This local restriction does not change the release default. For another limited preview, mount a selected catalogue and set `NSW_CONTOURS_CATALOG` to its container path, or mount it over the default catalogue path. Removing the override restores statewide selection. `assets/nsw-contours-statewide-catalog.json` remains an equivalent full-catalogue alias for existing configurations. Each start queues only the selected catalogue; old progress records do not requeue other sheets. Previously downloaded archives, prepared sheets and publication revisions remain retained when the selection changes.

A completed statewide dataset can retain **roughly 100 GB (93 GiB)**: about 29 GB of source ZIPs, 35 GB of prepared per-sheet tiles and 35 GB of merged tiles used by the map. These are separate products, not three references to the same files. Allow additional temporary working space during preparation. `CACHE_MAX_GIB` limits only the disposable cache; it is **not a cap on the entire persistent data folder**. Routing studies have their own retained-data limit. Saved studies protect the cache tiles used within their terrain bounds and their verified source downloads. Those protected bytes can exceed `CACHE_MAX_GIB`; the ordinary cache pool retains its separate budget. Deleting the last study using a tile releases its protection without immediately deleting the tile, making it eligible for normal cache cleanup. The physical free-space floor still applies. Changing catalogues or processing recipes can also retain older contour versions.

All source packages and prepared tiles remain under `NSW_CONTOURS_DIR`, normally `/data/contours/nsw` on the persistent data mount. This is retained map data, separate from the disposable **10 GiB cache**. It is never removed by cache expiry, the cache-clearing command or a container restart. Keep this directory outside `vector`, `raster` and `resources`; a separate disk can be mounted here if desired. The importer respects `CACHE_MIN_FREE_GIB` (5 GiB by default) on its own filesystem, reserves working space before preparing a sheet, and waits when space is insufficient. It does not delete source packages to free space.

Interrupted downloads resume with checked byte ranges and pinned source versions. Complete archives receive CRC and SHA-256 checks. Each prepared sheet is saved before moving to the next; a restart reuses completed work. Preparation runs one sheet at a time with eight processing threads by default and reduced CPU priority. Temporary network failures or insufficient space retry automatically after 60 seconds. Container logs report stage changes and a `[CONTOURS]` progress line every 30 seconds while preparation is running, including downloaded GB, prepared sheets, the current sheet and time since startup. `/api/contours` and the compact line beneath **Appearance** also report public progress.

Final assembly reports input databases checked, input tiles processed, recent processing speed, output GB and separate validation/checksum/publication stages. After 30 seconds of measured progress, logs estimate the remaining time for the current merge or checksum stage using the recent two-minute window; later stages are not included. Estimates disappear if processing stalls. The map's compact status line shows assembly progress instead of repeating that all source sheets are prepared. A small opt-in patch to the pinned `tile-join` adds these counters without changing generated map data or invalidating retained sheets.

Once every sheet is prepared, one complete tile set is published atomically. Readable, Mobile, Mobile 2×, Readable Light, and Hiking Light automatically use this dataset in the browser and on GPS tile URLs. While the dataset is preparing or preparation is disabled, these appearances use the original NSW contours. Mobile and Hiking Light keep larger contour labels and use the same fine contour strokes as Readable. The viewer refreshes the selected appearance in place when publication is detected; its camera and layer choices are preserved. New server-rendered tiles receive a new cache identity, while QLD's rendered cache is reused. Later updates continue serving the previous complete dataset until the replacement is ready.

**NSW · 2 m contours** also appears in Appearance as an explicit choice, with `/nsw-2m/{z}/{x}/{y}.png` retained for existing clients and separate style customization. Explicit requests for that profile return a retryable 503 while unavailable. If configured as `DEFAULT_PROFILE`, unqualified URLs use Readable until preparation finishes.

The profile follows the current Readable base, including live edits, and replaces NSW's original contour strokes and labels while retaining other map detail. QLD retains Readable's appearance. An explicit `nsw-2m` profile file takes precedence over that inherited base. At lower zooms, NSW follows QLD's contour progression: 80 m at zoom 10, 40 m at zoom 11, 20 m at zoom 12, and 10 m from zoom 13. Every fifth contour is drawn as an index line. Labels follow the displayed intervals; 2 m lines appear from zoom 15. Prepared vector tiles extend through zoom 16 and retain their detail when zoomed further in, independently of the older NSW basemap's coverage. Both the browser map and native PNG renderer use these same tiles. No source conversion or contour generation runs in a map request.

The updated interval recipe rebuilds prepared tiles from retained source archives at startup without downloading those archives again. Until the replacement is completely published, the previous dataset keeps its original 50/10/2 m display rules. The new publication switches styles and rendered cache revisions together; saved GPS/offline tiles need refreshing to show the change.

These are the official **2 m vertical-interval contours**, derived from a 5 m elevation grid with mixed LiDAR and photogrammetric inputs; the interval does not imply a 2 m terrain grid or uniform vertical accuracy. Pinned bounds, sizes, source versions and attribution are retained in the default and statewide catalogue files. The importer CLI requires an explicit `--catalog` path and does not discover or expand the selection; use `--catalog assets/nsw-contours-catalog.json` for statewide preparation or pass a selected preview catalogue explicitly. Retained publication manifests record source checksums and the preparation recipe. The Docker image includes GDAL and the checksum-pinned Tippecanoe 2.78.0 toolchain; native development needs `python3`, `ogr2ogr`, `tippecanoe` and `tile-join` on PATH. Changes to the preparation algorithm or pinned tiler must also advance the importer's recipe version.

### Live profile updates

After installing the server release that supports live profiles, styles can be updated through SSH without another image build or container restart. Export a complete profile, edit its QLD and NSW style JSON, then sync it back:

```sh
ssh root@your-server 'docker exec qtopo-server-latest node scripts/profiles.js export mobile-3x -' > mobile-3x.json
# Edit mobile-3x.json, then validate and install it atomically:
ssh root@your-server 'docker exec -i qtopo-server-latest node scripts/profiles.js sync -' < mobile-3x.json
```

Use `docker exec -u <PUID>:<PGID>` when the container runs as a configured Unraid user. The CLI also accepts ordinary file paths and has `list` and `validate` commands. The JSON's `id` determines the URL: keeping `mobile-3x` updates that existing source; changing it to a new name creates another source. Retired Classic URLs remain aliases to Readable, and syncing does not change `DEFAULT_PROFILE`.

One file contains both state styles. Sync validates it before installation and keeps the previous file under `/data/styles/history`. Sync a history file to roll back. New requests detect changes within 250 ms; in-flight requests finish with their captured style. Only changed styles get new raster cache identities, and old tiles remain available for rollback. Live profiles use immediate HTTP revalidation, but Gaia's downloaded/offline tiles may still need refreshing in the app. Invalid file edits keep the last valid in-memory profile; always use the CLI to avoid leaving invalid data on disk across a restart.

Exporting `readable` or `nsw-2m` saves its editable base styles, without generated contour sources or fixed dataset URLs. Keep that profile ID when syncing: the server adds the current completed contour dataset at render time. Export and editing also work before the download finishes.

Live files in `/data/styles` override committed defaults in the image's `styles/` directory. The original provider styles and named profiles share this folder. Upgrading automatically moves files and history from the former `/data/profiles` default, preserving newer files already in `styles/` and archiving conflicting older copies. Explicit custom `PROFILE_DIR` settings are honoured. To include an approved profile in a later release, export it, validate it and commit it as `styles/<id>.json`. Image updates never overwrite live files. To resume following the bundled profile, move the corresponding live JSON out of `/data/styles` after saving a copy.

Style exports, syncing and generation use indented JSON with one layer per row and aligned short columns. Run `node scripts/format-styles.js` to apply the same layout to existing files. Live cartography is versioned on `codex/live-styles`, whose pushes do not publish Docker images.

Profile files contain complete MapLibre styles, including layer filters and zoom thresholds. Provider tile URLs are normalized to the server's existing proxies. QLD uses the bundled symbols by default; setting `styles.qld.sprite` to `/resources/qld/sprites/sprite` selects official QTopo symbols and fonts through the existing resource proxy. Match `icon-image` names and font stacks to that resource set. NSW retains its official symbols. There is no HTTP upload or editing endpoint.

All client tile URLs use XYZ order: zoom, column, row. ArcGIS row/column ordering is handled internally. The provider-specific routes below remain available for advanced use:

| Map | Provider | Raster URL |
|---|---|---|
| Queensland Topographic | `qld` | `/raster/qld/{z}/{x}/{y}.png` |
| NSW Topographic vector basemap | `nsw` | `/raster/nsw/{z}/{x}/{y}.png` |
| NSW Topographic map sheets | `nsw-topo` | `/raster/nsw-topo/{z}/{x}/{y}.png` |

NSW map sheets preserve the published cartography and always output 256px PNGs (upstream JPEG tiles are converted). The vector maps allow editable styles and label sizing. The map-sheet provider caps requests at zoom 16; the viewer can overzoom those tiles.

NSW's published vector style is an overlay, so the viewer and raster output add a light background for standalone GPS use. An explicit background in your edited NSW style takes precedence. QLD retains its previous transparent-background behavior. Genuinely empty QLD raster tiles remain transparent and expire after EMPTY_TILE_TTL_MINUTES.

The existing `/raster/{z}/{x}/{y}.png` URL now provides automatic QLD + NSW coverage. `/vector/{z}/{x}/{y}.pbf` and `/style.json` remain QLD-only interfaces; use the PNG URL for the combined GPS map.

The shorter `/{z}/{x}/{y}.png` URL is an alias for the same automatic raster source and shares its cache. For example, an HTTPS proxy can expose `https://topo.example.com/{z}/{x}/{y}.png`.

Public map endpoints send CORS headers so Gaia and other browser clients can fetch tiles directly without a CORS proxy. Raw application logs require explicitly allowed client networks and hostnames. Web maintenance actions do not exist; CORS restrictions alone are not access control. Gaia's HTTPS website may still block an HTTP tile URL as mixed content: keep its **Route Through CORS Proxy** option enabled for that URL, or use an HTTPS reverse proxy for direct access. Leave **Reversed Y Coordinate** off; this server uses XYZ coordinates.

In the browser, **Automatic + Vector** uses all regional sources together. Panning across the Queensland/NSW border keeps the same style and camera. Areas outside the declared regional footprints use the Esri global basemap and contours. In the Canadian map region, Automatic selects Canada Topographic in both browser preview modes; copying its basemap URL uses that Canadian source. Explicit provider previews remain available under Advanced previews.

Additional endpoints:

- `/vector/{provider}/{z}/{x}/{y}.pbf` — QLD/NSW vector tiles.
- `/styles/{provider}.json` — MapLibre style, including sprites/fonts and attribution.
- `/api/providers` — map names, bounds, tile sizes, and URLs.
- `/?provider=nsw&mode=raster` — shareable raster preview; the URL hash preserves position.
- `/raster` and `/index_raster.html` — redirects to raster preview.
- `/healthz` — lightweight container health.
- `/readyz` — public read-only status: provider list and aggregate cache/renderer counters.
- `/status` — public read-only activity page; raw logs are shown only for allowed private clients.
- `/api/logs` — restricted management log: the most recent 500 entries, with incremental cursors; memory only, reset on restart.
- `/tiles_raster/…`, `/tiles_vector/…` — legacy 308 redirects.

## QTopo accounts

Accounts are optional. Enable with ACCOUNTS_ENABLED=1 and set PUBLIC_URL
to the exact HTTPS origin, or a loopback HTTP URL for local Docker only.
Map and routing access are unchanged. Sign-in and invitation acceptance
are under /account/. Set up the owner once from inside the app container:

    node scripts/accounts.js owner-invite your-username

Open the resulting private, single-use link within 30 minutes and set your
password. After signing in, select **Manage accounts** to see earlier signup requests,
copy member invitations, cancel outstanding invitations, and disable or reset
member accounts. Member invitations are single-use and expire in 48 hours.
Signed-in users can change their password on /account/. A successful change
signs out all other sessions and cancels outstanding reset links.
In **Administration → Invite by email**, enter the recipient’s address to
send a private invite using the same SMTP setup as self-signup. They choose
their own username and password. Email invites expire after 48 hours, work
once, and can be cancelled until accepted. A manual username link remains
available when you need to share an invite yourself.

Only the owner sees the dashboard. To recover the owner account, use the same
command with the existing owner username; ordinary invites cannot reset it.
Once you are signed in as the administrator, open **Account → Recovery email**.
Enter your current password and open the link while signed in as the
administrator to verify the address automatically. Only that verified address can reset the owner password;
the SMTP sender or owner notification address never configures recovery.

On Unraid, run the CLI with the same UID/GID as the running app
(docker exec --user UID:GID CONTAINER ...). Copy invitation links privately.
Keep DATA_DIR persisted; its private accounts folder contains the database
and must not be shared.

To enable self-signup, configure ACCOUNT_SMTP_HOST, ACCOUNT_SMTP_PORT,
ACCOUNT_SMTP_USER, ACCOUNT_SMTP_PASS and ACCOUNT_SMTP_FROM in the container
environment. The relay must support TLS. Use a send-only credential and verified
sender. No inbound mail port is required. On **Account → Create an account**,
users confirm their email address, open the one-hour verification link, then choose their
username and password. Opening the link alone does not consume it; the form
creates the account without administrator approval. Links are single-use and
the same address cannot receive a second link for five minutes. Without a relay, new accounts can
still be created via owner-issued invitations.
ACCOUNT_NOTIFICATION_EMAIL is optional and is only used to send owner
notifications for the legacy signup-request flow.

The same SMTP relay enables **Account → Sign in → Forgot password?** for
active accounts with a verified email address. The reset link expires after
an hour and works only once. Opening an email link doesn't change a password.
Submitting a new password signs the recovered account out everywhere and
leaves its saved data untouched. Manual invites and owner accounts without a
verified email address still use administrator or owner-CLI recovery. Email
addresses entered on the old signup-request form or in the server's notification
settings do not verify ownership of any account.

Signed-in users can open **Saved** on the map to place named waypoints, edit
their notes, and show them as pins. In Routing, saved pins can be copied into
the selected section as independent required stops; edits do not propagate back
to the pin. Save a drawn, imported or completed proposed route as an account GPX
snapshot, including any attached required stops; show it on the map or download it
later. A snapshot does not overwrite a study or change a routing calculation,
and browser-local study drafts are not migrated. Other members cannot access
someone’s saved places. The site administrator can inspect and edit them,
duplicate them to their own Saved list, or publish a separate geometry-only
demo route without the owner’s private notes. Existing study demos remain
separate. Password changes do not remove saved places.


### Account storage allowance
Browsing the map does not count against the account allowance. A regular
account has 5 GiB for protected study cache, saved study files, and saved project
items including imports. Imported files can be up to 25 MB each
(25,000,000 bytes); the allowance counts the data retained by QTopo.
The administrator has no personal cap and can change the limit for any regular
account in **Account → Administration**. Physical free-space and global study
storage guards still apply. The same files used by multiple studies on one
account are charged once to that account; separate accounts have separate
allowances. Existing data above a reduced limit is kept, but new retention is
limited. Unretained map tiles can still be fetched using the ordinary cache.

**Account → Saved studies** shows total and per-study use. **Release cache**
keeps the saved waypoints, settings and last stored completed GPX, but releases
protected map tiles and removes that study’s prepared terrain. Retained files,
including an original study GPX, continue to count toward storage. **Prepare
terrain** rebuilds the same study; already shared source files can be reused
when available. A study needs a saved account copy before its cache can be
released. Existing studies without a stored GPX need one completed calculation
on this version to save an export. **Delete** instead removes the saved study,
its route export and its owned files permanently.


### Canadian study hydrography
New Canadian terrain preparations use zoom-12 source tiles for mapped water
and glaciers. The separate stream and intermittent-water overlays used in
routing also request zoom 12. Previously verified zoom-16 study revisions
remain readable. Expansions reuse overlapping pinned source tiles when they
match the requested source. **Terrain area & source → Refresh tiles** fetches
fresh source data for that saved area without changing the study's bounds or
elevation. None of this changes the browsing map zoom or the DEM resolution. Queensland
routing downloads basemap vector inputs (trails, roads, vegetation, and
streams) at zoom 14. Queensland browsing basemaps, elevation, and separate
mapped water-area sources are unchanged.

## Backroad conditions

Map and Routing can show an optional **Backroad conditions** layer from
[Service Road Atlas](https://backroadstatus.com/developer/docs/tiles.html).
The layer is on by default in Canada and can be turned off in Map Layers or disabled server-wide with `BACKROAD_STATUS_ENABLED=0`. QTopo fetches raw
vector tiles on demand and caches them for an hour alongside its other map
resources. The browser draws and styles the tiles from QTopo's own URL;
there is no browser CORS dependency, bulk download, or PNG conversion.
Gate, bridge, and other road feature symbols use the [Service Road Atlas sprite atlas](https://tiles.backroadstatus.com/sprite/backroadstatus@2x.json), with dot markers as a fallback if it is unavailable.
The request bounds cover Canada; current upstream map coverage is BC, Alberta, and Yukon.
Commercial use requires provider permission.

Separate optional layers show Wildlife Act and Land Act vehicle closure
zones, logging cutblocks, and BC Wildfire Service incidents/perimeters/area
restrictions. They fetch only the visible area, never change routing costs,
and retain source links. Use the official rules and bulletins for current
dates, exceptions, and restrictions. The road popup links to the full bulletin
and photo history and displays the road tile's notice count when available.
Backroad weekly imagery requires an eligible signed-in contributor; use the
separate QTopo satellite controls. Full in-app road bulletins require a
registered OAuth client and read consent, and are not yet fetched.

Once an operator enables it, Backroad Status starts off for a new browser.
Open **Map layers → Canada · Backroad conditions** or **Routing settings → Trails & activity → Backroad Status roads (Canada)**. Both controls share one saved switch.
In Trails and Both modes, Canadian studies can add the provider's road lines as
supplemental routing input. Fetches are limited to one study area. Explicitly
impassable or closed Backroad segments are not added; this does not close an
overlapping line from another source, replace the separate closure overlay, or
verify access. Routing can follow continuous Backroad road edges through mapped
water, tidal areas and wetlands, or beyond the slope limits, but not across a
gap or onto nearby terrain. Satellite water and missing elevation still
block ordinary routing. A mapped road is not proof of a safe crossing.
If supplemental roads are unavailable, QTopo keeps routing with the basemap.
Zoom in on Canada (road lines from zoom 8, gate/bridge/impasse markers from
zoom 11). Click for the source's last report
update and a link to the road, or to the atlas when a feature has no visible
parent road. Unknown roads are dashed; unknown or unmarked does not mean
passable. Tiles can lag the source site by up to 24 hours, and individual
observations may be older. The display overlay does not change raster tiles or Gaia exports.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| PORT | 8080 | HTTP port |
| ADMIN_ALLOWED_NETWORKS | empty (web logs inaccessible) | Comma-separated client IP addresses/CIDRs allowed to read raw logs; map, routing and status are public |
| ADMIN_ALLOWED_HOSTS | localhost,127.0.0.1,[::1] | Exact hostnames/IPs allowed for private logs, without schemes or ports; also prevents DNS rebinding for log access |
| REVIEW_ENABLED | 1 | Enable public routing and its shared study library; 0 disables its mount and navigation link |
| BACKROAD_STATUS_ENABLED | 1 | Offer cached Backroad Status on Map and Routing (set to 0 to disable) |
| STRAVA_HEATMAP_SOURCES | empty (v19/v20 global sources only) | JSON array of named personal heatmap proxies; see the Strava section for template, tile size, cache and revision options |
| COPERNICUS_INSTANCE_ID | empty (disabled) | CDSE configuration instance UUID for satellite imagery; kept server-side |
| COPERNICUS_LAYER | TRUE-COLOR | Preferred default configured layer ID; also recognizes TRUE_COLOR, then falls back to the first available layer |
| COPERNICUS_LAYERS | empty (discover) | Optional JSON array of layer IDs or `{id,label}` objects instead of automatic GetCapabilities discovery |
| COPERNICUS_TIME | empty (full archive) | Optional default date range `YYYY-MM-DD/YYYY-MM-DD`; blank selects newest qualifying imagery without a recent-date cutoff |
| COPERNICUS_MAX_CLOUD | 5 | Default maximum scene cloud coverage, 0–100%; adjustable in map controls |
| REVIEW_DATA_DIR | empty | Optional existing terrain pack to serve; otherwise initialize an empty library in `/data/routing/base` |
| REVIEW_STUDIES_DIR | /data/routing/studies | Retained GPX originals, prepared terrain, mapped water, job progress and deletion index; originals are not HTTP assets |
| REVIEW_STUDIES_MAX_BYTES | 21474836480 | Stop new preparation at 20 GiB retained routing data; does not delete originals |
| QTOPO_STUDY_CACHE_DIR | /data/routing/study-cache | Shared verified source downloads; must share a filesystem with studies for hardlink retention, and remain outside the study directories |
| REVIEW_STUDIES_MIN_FREE_BYTES | 5368709120 | Keep 5 GiB free when preparing studies |
| TRUSTED_PROXIES | empty (none trusted) | Exact reverse-proxy IPs/CIDRs allowed to supply client addresses and HTTPS forwarding headers; never use the whole Docker or LAN subnet |
| DATA_DIR | /data | Data root |
| VECTOR_DIR / RASTER_DIR / STYLE_DIR | Under DATA_DIR | Optional directory overrides |
| STYLE_PATH | /data/styles/style.json | Editable QLD style |
| PROFILE_DIR | STYLE_DIR (/data/styles) | Validated live profile JSON files; persistent overrides of bundled profiles |
| FONT_DIR | Bundled fonts | Local QLD glyph directory |
| NSW_CONTOURS_ENABLED | 1 | Prepare the statewide NSW 2 m catalogue at boot (343 sheets / 29.2 GB of source archives); 0 disables it and its profile |
| NSW_CONTOURS_CATALOG | /usr/src/app/assets/nsw-contours-catalog.json | Optional trusted local catalogue path; the default is statewide. Point to a mounted subset catalogue for a limited local preview |
| NSW_CONTOURS_DIR | /data/contours/nsw | Persistent source archives and prepared contour tiles, outside the disposable cache directories |
| NSW_CONTOURS_THREADS | 8 | Background processing threads, 1–8; map sheets are prepared sequentially |
| NSW_CONTOURS_RETRY_SECONDS | 60 | Retry interval after preparation failure or insufficient free disk space, 5–3600 seconds |
| DEFAULT_PROFILE | readable | Appearance for unqualified raster/style URLs; a built-in or installed profile name. Named URLs remain independent of this choice. |
| DEFAULT_PROVIDER | qld | Initial viewer location: qld, nsw, nsw-topo; automatic GPS coverage is always enabled |
| PUBLIC_URL | Request origin | External origin, e.g. https://maps.example.com, when using an HTTPS reverse proxy |
| TILE_PX | 1024 | 256, 512 or 1024 output pixels for vector-to-raster maps |
| METATILE_SIZE | 2 | Render a fixed 2×2 vector grid together; set 1 for single-tile rendering. PNG dimensions and URLs stay the same. |
| RENDER_BUFFER_PX | 64 | Border around the render area, in logical pixels at 512px per tile (128 output pixels at TILE_PX=1024). Even values 0–256; cropped before saving. Set 0 with METATILE_SIZE=1 to use the previous unpadded renderer. |
| PNG_COMPRESSION_LEVEL | 3 | Lossless PNG compression, 0–9. Try 6 for slightly smaller files at the cost of more encoding CPU; resolution and colours are unchanged. Applies to newly rendered tiles only. |
| LABEL_SCALE | 1 | Legacy extra raster text/icon multiplier, 0.5–3, applied on top of every profile; keep 1 when comparing named profiles. |
| VECTOR_UPSTREAM | QLD service | Optional QLD template containing {z}, {x}, {y} |
| RENDER_CONCURRENCY | 8 | Maximum simultaneous reusable native workers, 1–24. With a Docker memory cap, actual concurrency adapts to available memory. |
| RENDER_MEMORY_GUARD | 1 | Adapt concurrency and release speculative work when approaching the Docker RAM cap. Set 0 for unguarded admission; Docker still enforces its hard memory limit and worker recycling remains enabled. |
| RENDER_MEMORY_HEADROOM_MB | 512 | Minimum memory headroom in MiB (0–65536). The guard reserves the larger of this value and the percentage below. |
| RENDER_MEMORY_HEADROOM_PERCENT | 12.5 | Proportional memory headroom, 0–50 percent of the Docker RAM cap. Applies while the guard is enabled. |
| RENDER_MEMORY_INITIAL_WORKER_MB | 512 | Initial reservation for an unmeasured worker workload, 128–4096 MiB. Measured peaks refine it after enough renders. |
| RENDER_WORKER_MAX_RSS_MB | 384 | Replace a worker after its completed render if resident memory reaches this many MiB (64–4096). The old process exits before its slot is reused. This bounds retention between jobs, not peak memory during a single render; keep a Docker RAM limit as well. |
| LP_NUM_THREADS | 1 (Docker) | Mesa software-rendering threads per worker. Independent of `RENDER_CONCURRENCY`; avoids multiplying each worker by the host CPU count. |
| MALLOC_ARENA_MAX | 2 (Docker) | Limit glibc allocator arenas per process to reduce retained native memory. |
| MALLOC_MMAP_THRESHOLD_ | 131072 (Docker) | Allocate large native buffers separately so freeing them can return their memory to the OS. Bytes; explicit setting prevents the threshold growing with repeated renders. |
| MALLOC_TRIM_THRESHOLD_ | 131072 (Docker) | Keep glibc's heap-trimming threshold fixed so releasable heap memory is returned between renders. Bytes. |
| RENDER_QUEUE_LIMIT | 64 | Maximum queued distinct renders |
| REQUEST_PAN_THRESHOLD | 8 | Tile distance from the current area anchor before a pan moves queued requests to a new area; positive integer, measured in either axis at the requested zoom |
| REQUEST_REPRIORITIZE | 1 | Prefer each client IP's current area and zoom within a priority tier. Set 0 to keep requested jobs in arrival order across pans/zooms, including for devices sharing an IP. Requested tiles still take priority over prefetch. |
| PREFETCH_PREEMPT | 1 | Allow requested tiles to interrupt active speculative renders when capacity is unavailable. Set 0 to let them finish; the enabled memory guard can still release speculative work under memory pressure. |
| PREFETCH_RADIUS | 1 | Nearby tile radius, 0–10; 0 disables prefetch. Radius 1 considers 8 neighbours, 2 considers 24, and 10 considers 440. The queue limit bounds retained work, favouring the nearest tiles around recent requests |
| VECTOR_PREFETCH_RADIUS | raster radius + 1 (max 10) | Nearby raw vector tiles to cache, 0–10. Uses the same bounded queue; 0 disables vector prefetch. PREFETCH_RADIUS=0 disables both modes |
| PREFETCH_ZOOM | 1 | Prefetch one parent at z−1 and four children at z+1, after same-zoom neighbours; 0 disables zoom prefetch |
| PREFETCH_CONCURRENCY | RENDER_CONCURRENCY − 1 | Maximum simultaneous prefetch groups, at least 1; QLD vector siblings share a grid group, while other tile types count individually. The render queue also caps background jobs to leave a slot for requests when possible. |
| PREFETCH_QUEUE_LIMIT | 64 | Maximum pending neighbouring tiles; older queued tiles are dropped when full |
| RENDER_TIMEOUT_SECONDS | 60 | Worker deadline, maximum 300 |
| REQUEST_TIMEOUT_SECONDS | 120 | Total tile-request deadline, including discovery, queue/memory waiting and delivery; 1–900 seconds. A timeout returns an uncached, retryable 504 if delivery has not started. |
| UPSTREAM_TIMEOUT_SECONDS | 20 | Download deadline, maximum 120 |
| CACHE_MAX_GIB | 10 | Maximum ordinary unpinned cache size across vector/v2, raster/v2, resources/v2, automatic terrain and shared study source downloads. Study-protected tiles are outside this budget; unreferenced tiles return to normal cleanup. Oldest unused files are removed when exceeded. 0 disables this limit. |
| CACHE_MIN_FREE_GIB | 5 | Minimum free space on each filesystem containing a managed cache. Cleanup can run even below the maximum cache size. 0 disables this limit. |
| CACHE_CHECK_INTERVAL_SECONDS | 30 | Free-space check interval; 1–3600 seconds. Completed writes also trigger a cache-size check when needed. |
| UPSTREAM_CONCURRENCY | 16 | Maximum concurrent upstream downloads, 1–64; prefetch may use up to half, leaving capacity for requested resources when possible |
| RASTER_TTL_HOURS | 72 | Raster cache lifetime; 0 keeps successful tiles indefinitely |
| VECTOR_TTL_HOURS | 168 | Vector cache lifetime; 0 keeps successful tiles indefinitely |
| RESOURCE_TTL_HOURS | 168 | Resource cache lifetime, including glyphs, sprites, imagery and generated imagery metadata |
| EMPTY_TILE_TTL_MINUTES | 30 | Retry genuinely missing upstream tiles after this delay |
| CLEANUP_INTERVAL_MINUTES | 15 | Scheduled cache-expiry interval; 0 disables scheduled expiry, while cache-budget and free-space cleanup continue |
| CLEANER_INTERVAL_HOURS | — | Legacy cleanup setting, used if the minutes setting is absent |
| CLEAR_RASTER_ON_BOOT | unset | Set 1 to clear only the new v2 raster cache |
| PUID / PGID | unset | Optional runtime user/group |
| FIX_PERMISSIONS | unset | Set 1 with PUID/PGID for a one-time recursive ownership correction |
| MESA_SHADER_CACHE_DIR | /data/resources/mesa | Compiled graphics cache shared by rendering workers; must be writable by the runtime user |

Invalid configuration fails at startup. Cache expiry is checked on access, not just by the cleanup job. Style changes and render-setting changes automatically use a new raster cache revision. HTTP responses advertise up to one hour of freshness; Gaia's saved/offline maps can retain old tiles until explicitly refreshed or downloaded again.

Storage cleanup removes expired files first, then the oldest unused managed cache files when either limit is exceeded. It aims for 90% of the cache-size limit and 110% of the minimum free-space threshold, stopping only when both constraints are satisfied or no eligible files remain. Each cache filesystem is checked separately. The dashboard shows estimated cache size, free space, reclaimed bytes and the last full scan. Writes update the estimate; full scans reconcile it. These are cleanup thresholds, so concurrent writes can temporarily exceed them.

Cached files being read, sent or written are protected, including sibling outputs and source images of active renders. A request arriving during eviction waits for deletion to finish and then follows the ordinary cache-miss path. PNGs and their empty markers are managed together. Cleanup stays within the three managed `v2` cache trees; it preserves styles, profile history, legacy rollback caches, shader data, unrelated files and symlink targets. If other data or active files prevent enough space being reclaimed, readiness reports the unresolved pressure. The normal expiry interval remains independent; setting it to zero does not disable disk limits.

Each live HTTP tile request owns a separate subscription to shared render work. One disconnect or deadline does not cancel another request for the same tile or a sibling in its metatile, even when they share an IP address. Only a queued job with no remaining subscribers and no prefetch commitment is removed; already running renders finish under their existing worker deadline. An immediate retry starts or joins valid work rather than a cancelled job. Panning changes priority, not whether an open request is still wanted. If a request deadline expires after streaming has begun, the connection closes rather than presenting a partial PNG as a complete tile.

Parsed styles and their cache revisions are reused in memory. File metadata is checked on every access so local style edits still take effect immediately. NSW zoom variants are cached separately without altering the base style. The metatile renderer uses a new vector raster revision so old clipped images are regenerated; vector downloads and other resource caches are reused. Successful cached delivery avoids a second PNG/empty-marker lookup. Expired tiles still refresh before delivery; stale tiles are not served while refreshing in the background. Changing PNG compression does not invalidate existing tiles because their pixels are unchanged.

Vector rendering places labels across a fixed 2×2 grid plus a border before cropping four normal tiles. This keeps labels consistent across the grid's internal seams and reduces clipping at its outer edges; independently rendered grids can still make different collision decisions. The temporary larger image stays in memory. Only the usual PNG tiles are saved, with requested tiles encoded and released first. Requests for the same grid/style share one job and can promote an active prefetch job. Each worker uses more memory and the first uncached tile can take longer, while neighbouring tiles share the work. One job produces up to four tiles even when optional prefetch is disabled. NSW tiles with different source zoom limits use separate style jobs to preserve their detail. Raster map sheets and state-border compositing remain individual-tile operations.

A failed download or render returns an uncached 502/504 response. A full render queue returns 503 with Retry-After. Failures are never saved as successful blank tiles. Concurrent requests for the same resource are combined; providers remain isolated.

The container starts its own virtual display (Xvfb), choosing a free display number and verifying a real connection before starting the HTTP server. `DISPLAY` is managed internally. A dead display stops the container immediately with a nonzero exit code. A running display must fail three consecutive connection checks before shutdown, allowing a brief stall to recover. Checks run after a two-second pause, time out after three seconds, and force termination of a stuck probe after one additional second. Startup still requires a successful first check. A configured Docker restart policy can recover the service after shutdown; existing tile caches are retained. Display messages use `[DISPLAY]` in the Unraid container log and distinguish process exits, probe errors, timeouts and recovery, including exit status and available error output.

Container logs include tile requests (`REQ`), automatic state selection (`AUTO`), vector downloads and cache saves (`PBF-GET`/`PBF`), rendering and cache hits (`RDR`), and response status with elapsed time (`RES`). Transparent tiles are explicitly logged as empty. These messages appear in the Unraid container log without any extra configuration. Native renderer stdout/stderr is forwarded as `NATIVE` with the worker PID, so crash details also appear in the status-page application log. Xvfb and other container-level output remains available in Unraid.

Rendering workers are reused between tiles, including their loaded map style and resources. Idle workers are released after two minutes and busy workers are periodically recycled. PNG compression remains lossless. `/readyz` reports configured concurrency, current and peak active renders, active renders by priority, worker starts, active upstream downloads and prefetch progress. `TIMING` logs show queue delay, worker elapsed time, time with resource requests outstanding, PNG encoding time and process CPU time. Resource waiting includes local cache reads through the server and upstream downloads; CPU time can overlap resource waiting and may include multiple native threads, so these values are not additive.

When a finite Linux cgroup memory limit is present, render admission reads the whole container's working memory (including the server and idle workers, excluding reclaimable inactive file cache). It leaves 12.5% of the cap, at least 512 MiB, as headroom. Each new style/zoom/size class initially reserves at least 512 MiB (or a larger recent observed peak); after four completed renders in that class it uses the largest of its last 32 anonymous resident peaks, with a 128 MiB minimum. Dense zoom-prefetch peaks therefore do not set every foreground reservation. The shared headroom covers growth beyond those observations, without adding a second percentage margin to every worker. Shared file/library pages are counted by the container working set, rather than reserved repeatedly for each worker. Per-render peaks reset for each job; a process lifetime high-water mark is not reused for later smaller jobs. Reservations include jobs admitted before their processes start and expected growth in running workers. Pending jobs credit distinct warm idle workers whose retained allocations are already included in the container usage. Memory is sampled every 100ms and reread before admission. A failed reading pauses new renders until it recovers. Prefetch reserves room for an incoming requested render against both CPU slots and the effective memory budget; cached tiles bypass the gate. A blocked request can interrupt speculative renders, starting with zoom prefetch, and waits for their processes to exit before reusing the memory. Renders serving a real client are never interrupted. Under memory pressure, speculative work can also be released without waiting for a new request. Spare idle native maps are released one at a time when necessary, preserving warm reuse where possible. No configured CPU, RAM or worker setting is rewritten.

`/readyz` exposes `renderer.memory` with current/peak working usage, current/peak total cgroup charges, worker reservation size, pause count, parent/worker/idle RSS, worker anonymous resident memory, and released idle workers. The status page shows **Memory limited** while queued work waits for room. Per-process RSS can double-count shared pages; the cgroup working set drives admission. This is a measured admission estimate, not a hard per-job memory guarantee: unusually large single renders can exceed previous peaks. Keep Docker's hard limit. Repeated pan tests exercise 24 configured workers with a 4 GiB cap, multiple styles/zooms and prefetch, record a memory history, and check that all work drains without an OOM or restart.

Prefetch starts after a 500ms delay at the beginning of a new burst, then prepares same-zoom neighbours using spare rendering capacity even while other raster requests remain outstanding. Continuing requests do not keep resetting that initial delay. The render queue always selects waiting requested tiles first and reserves a foreground slot when possible. It never expands from prefetched tiles. Priority is: requested tiles, same-zoom neighbours, then zoom-out/zoom-in tiles. Within each prefetch tier, the newest requested location comes first, with nearer neighbours first within that location. Overlapping queued neighbours move to the newer request; an older request finishing late cannot jump ahead. When the queue fills, zoom tiles are discarded before same-zoom neighbours, then older/farther entries are discarded.

Queued work follows each client IP's latest requested zoom and area. Within each priority tier, tiles near that area's anchor at the latest zoom come first, followed by other tiles at that zoom, then older zooms. A zoom change updates the anchor immediately; a pan moves it when a request is more than `REQUEST_PAN_THRESHOLD` tiles away horizontally or vertically. Already queued tiles are re-evaluated when a worker becomes available, including when zooming back to an earlier level. Equally relevant requested jobs keep arrival order. Older jobs remain queued subject to the existing queue limits, and running requested jobs finish normally. Shared renders retain the best priority among the clients requesting their tiles. Focus follows request arrival even on cache hits, so an old render finishing late cannot move it back.

Focus tracking uses the client address supplied by Express's existing exact proxy trust configuration. It retains at most 256 client entries in memory and expires them after one minute without requests; IPs and focus coordinates are not added to public status. Clients sharing an IP share one inferred focus, and interleaved zoom requests can move it back and forth because standard XYZ requests do not describe the client's viewport. Normal interrupted downloads remain counted as client disconnects; confirmed closed-connection errors do not produce duplicate HTTP error stacks.

The website’s Vector mode warms the existing raw vector cache without rendering PNGs. By default it prefetches one tile farther out than Raster mode, with the same zoom setting and shared, bounded queue. Internal PNG renderer requests and coverage overlays do not trigger vector prefetch.

Zoom prefetch adds only the requested tile’s parent and four children, within the map’s zoom limits and never above zoom 18. Same-zoom neighbour prefetch obeys the same limit, including when a legacy client explicitly requests a higher tile. Queued requests and same-zoom neighbours take priority; zoom work can use spare background capacity while those earlier jobs are still running. Requesting an already queued or running prefetch render reclassifies it as requested, sharing the existing work. The status charts count render jobs (up to four vector tiles each), not HTTP requests: cached PNG responses bypass the workers and appear in the session and cache counters. With `RENDER_CONCURRENCY=8`, prefetch can use up to seven workers by default, reserving one for incoming requests. The reserved slot also reserves memory, so background work cannot silently consume it when RAM limits usable concurrency. Requested tiles can interrupt running speculative work if necessary; running requested jobs remain protected. A new neighbour may still wait for running zoom work. `PREFETCH_CONCURRENCY` can lower background usage, and `PREFETCH_RADIUS=0` disables all prefetch. Prefetch uses the same state selection, resolution and cache as requested tiles and is logged as `PREFETCH` or `PREFETCH-Z`. Increasing concurrency uses more CPU and RAM; low CPU with active downloads can indicate workers waiting for data. 1024px tiles also require more rendering work, storage and bandwidth than 512px tiles.

QLD vector prefetch groups sibling tiles by their metatile grid, including automatic tiles wholly inside QLD. Automatic and standalone QLD requests use separate groups because they render different styles. Waiting for several outputs from one provider's grid no longer consumes several prefetch group slots. Each tile still checks its own output; group membership never assumes another tile was saved. NSW style variants, border composites and raster providers remain individually counted. `/readyz` reports both active prefetch tiles and `activeGroups`; the render queue remains the final limit on simultaneous native jobs.

The `/status` page updates every 250ms while visible, waiting for each response before scheduling the next refresh so requests never overlap. It shows effective settings and the image commit, worker/download activity, queue age, successful raster cache hits, bytes sent, disconnects, and median/95th-percentile timings over the most recent 256 samples. Cached ready time ends before streaming the PNG; response time includes server-side transfer, not display in Gaia. Requested render queue timing starts when a real client asks for a tile and excludes earlier prefetch waiting; joining an active prefetch has zero queue wait. All render queue and other worker timings include foreground and background jobs. First tile ready measures worker start to its first saved PNG, while worker elapsed includes the full grid. PNG data sent counts successful response sizes handed to the operating system, not confirmed reception in Gaia. Counters reset on restart. Prefetch reuse tracking is bounded to the most recent 1,024 newly prefetched files, so it is not a complete lifetime hit ratio. Two animated stacked bars split Rendering and Waiting into requested tiles, nearby prefetch and zoom prefetch. Rendering uses a fixed scale of worker capacity; Waiting uses the combined renderer and enabled prefetch queue limits, with unused space in grey. The Waiting figures combine pending prefetch checks and jobs waiting for a render worker; Rendering counts work already running. Bars transition over 200ms, respect reduced-motion preferences, and include exact counts alongside colours. The optional **Split by client** view adds anonymous per-client Rendering and Waiting bars with the same requested/nearby/zoom colours. Shared jobs count once in a separate row; work without a current client is grouped as Other work. Client labels follow the existing source-address grouping and expire after inactivity or restart; devices sharing an address may appear together. The opt-in `/readyz?clients=1` response contains only anonymous labels and counts, never addresses, tile keys or coordinates. The browser remembers the view preference and retains idle rows briefly to avoid flicker. Polling pauses when the page is hidden. Render queue timing only measures time waiting for a worker, so its median may be zero while prefetch work remains. The expandable application log fetches new entries every 250ms only while open and visible; Pause freezes the view for reading. It keeps at most 500 recent entries in memory (up to 8 KiB per entry), with full container output still available in Unraid. Status polling does not request map tiles.

The viewer serves its JavaScript locally. Map data and uncached NSW glyphs/sprites still require internet access. Upstream resources are fetched from fixed provider URLs; this is not a general-purpose proxy.

## Development and verification

Shift trackpad panning registers a handler with the pinned MapLibre 6.19 gesture manager in `public/map-navigation.mjs`. MapLibre has no public registration API for this. When upgrading it, verify handler ordering, render-frame deltas, idle completion, cancellation and disposal in the browser, as well as `test/map-scroll-pan.test.js`. A swipe must emit one `movestart`/`moveend` pair and resize the terrain canvas only at those boundaries.

The [bushbash routing viewer](tools/route-review/README.md) runs within QTopo at `/routing/`, using the main map's cached context tiles, place search and bundled DEM acquisition modules. A fresh install starts with an empty library; `REVIEW_DATA_DIR` can instead point to an existing prepared pack to serve. QLD 1 m, NSW 5 m and BC/Alberta 30 m terrain acquisition is connected; existing prepared terrain packs can also be reused. Routing is public and uses a shared study library. Visitors can view prepared recordings and terrain, create studies, and delete or restore studies. Waypoints, selected sections and review edits remain in each browser. Raw original GPX files and worker logs are never HTTP assets. Study changes require same-origin requests; management-network settings apply only to raw server logs. Set `REVIEW_ENABLED=0` to disable it. Browser review exports remain the backup for edits; original GPXs and prepared studies persist under `REVIEW_STUDIES_DIR` and are never bundled into the image.


Routing preparation keeps the map and route visible with a progress overlay and
colour-coded DEM chunk footprints. Terrain downloads follow
`RELIEF_DOWNLOAD_CONCURRENCY` (32 by default, 1–64), share
exact-query metadata during each study, and skip unavailable surveys without
repeating the same failed catalogue query. Water layers download in parallel
(up to five). Progress percentages count checked terrain chunks or water layers;
transferred bytes and active requests update while responses arrive. Contour and
geometry processing are separate stages, not part of the download percentage.
The 250-million-cell limit counts the assembled grid, retaining source resolution;
recorded routes may be up to 500 km. Failed endpoint studies can reopen their
points and margin for editing, then retry with verified downloaded chunks retained.
Study selection shows the basemap and saved route anchors before the elevation
file loads. Full edge requests extend
beyond the requested bounds without overlapping neighbouring chunks; assembly
crops the extra cells back to the requested native lattice extent.
Survey selection considers route anchors before optional margin coverage.
Missing margin cells remain explicit nodata; every endpoint and required waypoint
must have valid elevation support before the study is published. Invalid upstream
rasters remain errors, with completed chunks retained for retry.

This work is based on published Stable revision `30852c21d80c8327fde06db851f5bfd1b7668112`, retaining its separate prefetch scheduler. The unified requested/prefetch queue experiment at `5c91fc4` was unsuccessful for the intended speed improvement and is preserved on branch `codex/archive-unsuccessful-unified-queue` and annotated tag `unsuccessful-unified-queue-2026-11-25`. The historical Git branch named `stable` is older than the published Stable image. The benchmark toolkit is retained for optional manual tests; `npm run test:benchmark` is not part of the normal application or image-release tests.

Run these commands in the **Unraid terminal** (replace the container name for stable):

```sh
docker exec -it qtopo-server-latest node scripts/admin.js test --width 8 --height 8 --concurrency 8
docker exec qtopo-server-latest node scripts/admin.js stop-test
docker exec qtopo-server-latest node scripts/admin.js clear-cache --confirm
docker exec qtopo-server-latest node scripts/admin.js status
```

Signed-in site administrators can also use **Account → Administration → Purge cache** for the ordinary server browsing tile cache. This action is separate from the terminal command below: it skips pinned and in-use files and does not touch prepared studies, retained sources, styles, accounts or device caches. The page shows progress and the number and size of cache files removed.

These commands use a Unix socket inside the container, in a directory accessible only to the server user and root (0700 directory, 0600 socket). It has no TCP port, proxy route, or browser API. Tests always target the same container. Ctrl+C during a test stops scheduling new requests; accepted requests finish normally. One local test can run at a time. A test continues if the terminal disconnects; `stop-test` stops it and `status` shows progress.

Cache clearing pauses prefetch and new raster requests, drains accepted requests and complete metatiles, then removes rendered PNGs and sidecars only from `RASTER_DIR/v2`. Downloads, styles, user files and symlink targets are preserved. New raster requests receive temporary 503 responses with Retry-After. If workers cannot drain within five minutes, clearing fails without deleting files and normal serving resumes. Stop any local test before clearing. `--confirm` is mandatory. Gaia's saved tiles are unaffected.

For a standalone HTTP client test, the existing script remains available:

```sh
node scripts/load-tiles.js --url http://tower.local:9877 --width 8 --height 8 --concurrency 8
```

This requests 64 distinct tiles with at most eight HTTP requests in flight. It requests one tile from each 2×2 grid before the siblings, so shared metatile work does not artificially restrict the initial worker load. It reports response times, failures, cache counters and observed peak busy render jobs. Watch `/status` or Unraid's process monitor during the burst. `--url http://tower.local:9877` targets Unraid when running the script from another machine with Node; no local Docker is needed. `--help` lists the options.

The script's concurrency is client request concurrency; the container's `RENDER_CONCURRENCY` still limits render workers. Choose a new area to exercise rendering, or repeat the same area to measure cached delivery. It never deletes caches or changes settings. Server statistics include other traffic and prefetch, and busy workers can be waiting for data rather than consuming CPU. Prefetch may continue after the batch finishes. Compare worker limits only with the same tile size and similar cache/upstream conditions.

Use Node 24 LTS, matching `.nvmrc`, CI and the container. Image builds pull the current Node 24 and Ubuntu 24.04 base images so they receive maintenance updates. Node 26 is also LTS, but MapLibre Native 6.4.1 only publishes binaries for Node 20, 22 and 24; moving to 26 requires an upstream binary or a separately maintained source build of the renderer.

Direct dependencies are pinned, and `package-lock.json` records the tested dependency tree. Canvas 3.2.3 still depends on the deprecated `prebuild-install` helper; the container builds Canvas from source to avoid incompatible bundled graphics libraries. Remove that indirect dependency when Canvas provides a supported replacement.

MapLibre Native 6.4.1's indirect `minimatch` dependency is overridden to 11.0.9 to address [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249). The override applies only to that native package version and can be removed when its upstream dependency range includes a fixed release.

```sh
npm ci
npm test
npm run build:sprites
NSW_CONTOURS_ENABLED=0 DATA_DIR=/tmp/qtopo node server.js
```

Native raster rendering needs the platform's graphics libraries; Linux headless operation uses Xvfb. GitHub Actions builds the amd64 Unraid image, runs native rendering checks against QLD and both NSW services at 256, 512 and 1024 pixels, verifies neighbouring-tile prefetch, and saves sample tiles as the `map-render-checks` artifact. Contour checks use a tiny offline package to verify boot preparation, native output and restart reuse; ordinary smoke containers explicitly disable the statewide download. PRs never publish latest or stable.

The live rendering checks depend on public government services. If an upstream service is down, publishing stops until the checks pass.

## Sources and credits

- [Queensland vector service](https://spatial.information.qld.gov.au/arcgis/rest/services/Hosted/Basemaps_QldBase_Topographic/VectorTileServer), © State of Queensland.
- [NSW vector basemap](https://portal.spatial.nsw.gov.au/vectortileservices/rest/services/Hosted/NSW_BaseMap_VectorTile/VectorTileServer), © State of New South Wales (Spatial Services).
- [NSW topographic map sheets](https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Topo_Map/MapServer), © State of New South Wales (Spatial Services).
- [NSW 2 m derived contour packages](https://portal.spatial.nsw.gov.au/portal/home/item.html?id=437c0697e6524d8ebf10ad0d915bc219), © State of New South Wales, Department of Finance, Services and Innovation; [CC BY 3.0 Australia](https://creativecommons.org/licenses/by/3.0/au/). Geometry is reprojected and tiled for display; source ZIPs are retained unchanged.
- QLD point symbols use [Maki](https://github.com/mapbox/maki); its license is included with the generated sprites. NSW uses its published symbol atlas and Public Sans glyphs.
- The complete bundled default QLD glyph stack comes from [MapLibre demotiles](https://github.com/maplibre/demotiles); its source revision and license are included under `assets/fonts`. The original Latin glyph range is retained unchanged, with the remaining Unicode ranges included for expanded render areas.

The bundled NSW style is a snapshot of its published service style, with its source URL recorded in metadata. Existing local styles are never overwritten by an update.

Automatic vector and default raster coverage preserves Queensland and NSW land borders from the [ABS ASGS 2021 State and Territory boundary](https://geo.abs.gov.au/arcgis/rest/services/ASGS2021/STE/MapServer/0), including QLD's western step, NSW's southern border and ACT coverage. © Australian Bureau of Statistics, CC BY 4.0. Queensland's offshore coverage follows the existing QTopo `Seas` polygon, keeping its reef coverage and native northern outline below Papua New Guinea. NSW uses a rough 100 km offshore collar within its source footprint. Other states and foreign land remain on the world basemap. These are display masks, not surveyed maritime boundaries. Bundled land, sea and exclusion inputs record their source URLs and checksums; `assets/basemap-regions.geojson` is the combined result. The older shared-border file remains for regional DEM work and legacy relief composition.

Canada’s Automatic coverage uses the [Statistics Canada 2021 digital boundary](https://www150.statcan.gc.ca/n1/pub/92-160-g/92-160-g2021002-eng.htm): the digital province and territory polygons are dissolved, projected to WGS84 and trimmed at the Web Mercator poles. Coastal waters inside this boundary let CBMT draw its own shoreline. Automatic uses one World international border stroke while retaining CBMT province and territory boundaries. This is display coverage only.

World spot heights respect Esri's per-feature `_minzoom` and `_maxzoom` thresholds, including at zooms 9–11. This preserves the publisher's scale hierarchy without changing named peaks or QLD/NSW labels.

Victoria uses the existing Vicmap Colour vectors inside the ABS ASGS 2021 Victorian land boundary, including islands, from z6. Existing offshore ownership and World fallback outside the boundary are unchanged. Explicit Victoria and Automatic Victoria both use Esri World contour lines and contour elevations only; the terrain and routing evidence provider selections do not change. The Victoria land outline comes from the existing ABS exclusions input and is built with GDAL/GEOS in Docker, leaving the editable Queensland/NSW/Canada coverage file untouched.

The normalized clipping masks are prebuilt in `assets/basemap-region-masks.json.gz` to keep first-request work small. Shared arcs provide overview detail through zooms 5, 8 and 11, with exact source geometry from zoom 12. Every provider uses the same display-zoom tier, including overzoomed NSW tiles, so the simplifications do not open seams. After changing the land or offshore inputs, run `python3 scripts/build-offshore-regions.py` (requires GDAL/GEOS), then `node scripts/build-region-masks.js`, and commit the source and derived assets; the latter script's `--check` verifies the derived mask. `scripts/extract-qld-seas.js` reproduces the native sea input from nine cached zoom-5 QTopo tiles without network access. Runtime loading checks its schema and source checksum and reports an explicit rebuild instruction if they disagree.

Queensland uses NSW's overview feature hierarchy through zoom 6 and its settlement font/size hierarchy, preserving Queensland's colours and high-zoom detail. Below zoom 3 the world overview remains visible beneath available regional features, rather than leaving the map empty when a state source lacks overview data.

Routing renders mapped trail/road travel in blue, Strava-guided travel in amber, and bushbashing in purple. Explicit straight-line overrides remain dashed. The **Leaving a trail** weight adds a one-off departure cost (default 100; 0 disables it), in addition to the cheaper distance/climb/descent cost on mapped trails. Route progress reports search steps and budget use, not a guessed completion percentage. Terrain expansion reuses verified matching source chunks on their original grid and downloads only missing windows.

**Routing settings → Routing considerations** offers checkboxes and strength sliders for glacier travel, Copernicus potential water and vegetation, alongside terrain, trail and heatmap preferences. Satellite inputs are opt-in and use numeric Sentinel-2 L2A indices with classification masks. Water defaults to a strong finite avoidance penalty (100), glaciers to a moderate penalty (1). Snow/ice is distinguished from water; mapped-water exclusions remain independent. Clouds and missing observations are reported and receive a bounded uncertainty cost. Satellite dates and cloud limits are shared with the display controls; changing visualisation or opacity does not change the route. See [satellite routing inputs](docs/satellite-imagery.md).

Routing defaults to Study DEM contours and hillshade. Automatic contour intervals show the finest prepared tier as soon as its zoom threshold is reached; explicit saved display choices still win. The elevation chooser compares documented source resolution and links to dataset coverage, while keeping downloaded grid spacing separate from source detail.

**Routing settings → Saved routing profiles** saves named sets of weights, slope limits, trail/Strava preferences and smoothing for a person or region. Profiles persist across studies in the same browser. Load to apply, Update to replace a saved snapshot, or export/import profiles independently of terrain data to share them with another browser. Review exports include the profile library as well.

Routing display preparation uses `ROUTING_DISPLAY_WORKERS` (default 8, range 2–32), split between contours and hillshade. The default split is 6 contour workers and 2 hillshade workers. Routing becomes available after the numeric grid and verified water are published; optional display products finish in the background. Map layers reports their progress and worker counts.

Mapterhorn study acquisition uses `MAPTERHORN_DOWNLOAD_WORKERS` (default 8, range 1–32), sharing one byte budget across simultaneous downloads and lower-zoom retries. Once a complete zoom is acquired, `MAPTERHORN_DECODE_WORKERS` (default 4, range 1–4) processes independently validate and decode the Terrarium tiles. Each process has a 32 MiB GDAL cache and one GDAL thread; fewer tiles use fewer processes. Final mosaic assembly and cropping remain sequential. Preparation reports separate download and decoding progress. These pools are separate from the later contour and hillshade workers.

Study storage checks account for requested write allowances between full size scans, refresh at least every five seconds when checked, and rescan before rejecting work near the retained-data limit. Free disk space is checked on every call. This avoids repeatedly walking every retained study for each basemap or terrain tile.

Calculated hillshade is only selectable as **Study DEM** in Routing. The browsing map uses Mapterhorn instead for old links that selected Compute. The Study DEM hillshade slider remains 0–100%, scaled to a maximum image opacity of 70% (50% on the slider applies 35%).

Combined vector tiles are clipped in a bounded worker-thread pool, separate from HTTP handling and PNG render workers. `VECTOR_TRANSFORM_WORKERS` defaults to the lesser of 4 and available CPUs (range 1–16). The queue is limited to 128 requests and 64 MiB of inputs, with duplicate requests shared and a 32 MiB result cache. Equivalent display zooms share work and cached results. Each worker also has a 32 MiB budget for clipping geometry, preventing long pans from retaining an unbounded set of detailed coastlines. Status shows active and queued vector processing workers. Invalid geometry fails the tile request; it is never silently rendered across a regional boundary.

The basemap **copy menu** offers Default with raster hillshade at 70%, vector hillshade at 70% of the overlay's 40% scale (28% strength), computed hillshade at 70%, Mapterhorn hillshade at the current slider setting, or no hillshade. These external recipes preserve Default cartography. They are not extra live basemap choices; the viewer's Hillshade controls remain independent. The existing Default URL continues to use Light at 70%.

The computed copy uses `/ready/default-computed-hillshade/{z}/{x}/{y}.png` (or `/ready/default-computed-hillshade/{provider}/{z}/{x}/{y}.png` for a selected provider). It waits for obtainable regional terrain and uses the global Raster hillshade wherever no prepared DEM tile/package covers the area. The export doubles only the prepared DEM shadow alpha, capped at 255, then applies the copy recipe's 70% opacity once. Coverage comes from package bounds and tile presence, so transparent, well-lit DEM pixels do not receive a second shade layer. Existing internal nodata holes remain unchanged because legacy PNGs do not distinguish them from unshaded terrain. Versioned source URLs invalidate older renderings without rebuilding retained DEMs or changing Study DEM shading.

The Mapterhorn copy uses `/export/mapterhorn/v1/{opacity}/{profile}/{z}/{x}/{y}.png`, including the selected provider before `{z}` for a fixed map source. It bakes [Mapterhorn terrain](https://mapterhorn.com/attribution) into the PNG beneath the labels, using the same DEM cache and opacity scale as the interactive map. At 70% the shadow, highlight and accent alpha is 40%; a new copy is needed after changing the slider. Automatic retains the same regional mix as the ordinary export. Maps with baked-in shading (raster sheets) do not offer this copy.

Routing controls use **Map layers / Waypoints / Routing settings** tabs. Map layers lists Basemap, Contours, Hillshade and Strava, with Strava initially All/Orange and saved choices preserved. Grey outside terrain area is available while routing as well as while editing the download rectangle. Strava colour is set only in Map layers; routing preferences choose which data influences route costs.

Route search shares a 10-million-node budget across each section's waypoint legs. Up to four browser workers solve independent legs concurrently, limited by available memory; their numeric DEM and slope memo are shared. Routing pages enable cross-origin isolation for shared memory. The non-isolated fallback runs sequentially with the same total budget. Progress reports active workers, completed legs and budget use. Completed legs remain visible during calculation or failure, but full-route totals and GPX export require every leg to finish.

NSW contour preparation overlaps archive downloads and verification with sheet conversion. `NSW_CONTOURS_DOWNLOAD_WORKERS` defaults to 2 (range 1–4), while one conversion uses eight native tool threads. Status reports configured and active workers. The previous complete contour publication remains available while its replacement prepares; native NSW contours remain outside the prepared extent.

NSW parcel/property boundary lines are hidden in both vector and raster output; roads, state and park boundaries remain. Native NSW contours remain visible outside prepared 2 m coverage.

Route legs render progressively, with animated purple dashed connectors for unfinished legs. **Live search preview** in Routing settings optionally displays provisional search paths; completed legs stream regardless of that switch. Provisional geometry never enters totals, elevation profiles or GPX exports. **Export route GPX** is beside the route status and becomes available when the complete route is ready. Start A and End B controls are together above the required stops; automatic stop names follow their positions while custom names are preserved.

The **Map source** selector adds a Victoria vector preview. Tasmania and South Australia topo previews appear only in raster mode. These are explicit previews; automatic coverage still uses QLD, NSW and the world fallback. Victoria's vector basemap does not include contours. Source details and further access preparation are documented in [Tasmania, Victoria and ACT](docs/australian-topo-sources-east.md) and [SA, WA and NT](docs/australian-topo-sources-west.md), including verified endpoints, projections, coverage and access terms.

**GLO-30 hillshade** uses only the public Copernicus GLO-30 surface model. The
server reads the necessary portions of the source GeoTIFFs and caches the
rendered tiles. It displays from zoom 8 and overzooms the z12 shade at higher
zooms. Areas outside the public product are transparent, not filled from
another DEM. It is not offered in the Hillshade selector; existing map URLs
and the vector basemap copy option still work.
The layer does not change the DEM used by routing or 3D terrain.

The experimental 30 m Mapterhorn smoothing pipeline is retained in code but
not enabled for live maps. Saved settings and old smoothing links open
standard Mapterhorn instead.
