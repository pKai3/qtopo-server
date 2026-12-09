# Satellite imagery

The **Satellite imagery** controls in Map and Routing offer **Off**, **World
Imagery**, and **Copernicus**, with opacity. These controls change the display.
Separate routing consideration controls can use Copernicus water and vegetation
indices, with the same selected dates and cloud limit. They do not replace the
routing DEM or mapped water and glacier boundaries.

World Imagery works without configuration. It uses the public Esri
[World Imagery item](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9)
and its [MapServer](https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer),
with 256-pixel JPEG tiles at levels 0–23. Local imagery detail varies. QTopo
retains attribution and fetches viewed tiles on demand; this is not an offline
imagery export feature.

## Enable Copernicus

1. Register or sign in to the [Copernicus Data Space Ecosystem](https://dataspace.copernicus.eu/).
2. Open the [Sentinel Hub Dashboard Configuration Utility](https://shapps.dataspace.copernicus.eu/dashboard/#/configurations).
   Create a configuration, or use the existing Simple WMS Instance.
3. Add the imagery layers you want. Start with **Sentinel-2 L2A / True Color**;
   add configured layers for false colour, NDVI, NDWI, NDSI, moisture, SWIR or
   scene classification as desired. Each must have its own layer ID and script
   in that configuration. Custom configured layers are supported too. QTopo
   lists the actual layers from the instance, so it does not claim unsupported
   presets are available.
4. Copy the **Instance ID** into the server's `COPERNICUS_INSTANCE_ID` environment
   variable. Set `COPERNICUS_LAYER` to the preferred default layer ID if it is
   not `TRUE-COLOR` (the Simple Sentinel-2 L2A template uses `TRUE_COLOR`).
   Recreate/restart the container with those settings.

**An OAuth client or client secret is not needed for this OGC integration.**
The configuration instance ID authenticates these requests, according to the
[CDSE OGC documentation](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/OGC.html#configuration-instance-and-authentication).
Keep the instance ID in server configuration. The browser sees same-origin
QTopo URLs, not the CDSE instance URL; no separate browser CORS setup is needed
for this proxy. The configured account's OGC usage limits still apply.

The minimum value needed from the account owner is the **Instance ID**. The
optional default **layer ID** helps select True Color initially. QTopo discovers
layer IDs and titles through `GetCapabilities`, caching the catalog for one
minute. Reload after that interval, or use the refresh icon beside the layer
selector to discover dashboard changes immediately. Refreshes share an active
request and are limited to one request per five seconds. A slow discovery
returns a pending catalog within two seconds while the lookup continues, so it
cannot delay the rest of the map. Known layers remain usable during refresh or
an upstream failure. If initial discovery fails, Copernicus remains unavailable
while World Imagery and the rest of the map remain usable.

## Server settings

```env
COPERNICUS_INSTANCE_ID=your-configuration-instance-uuid
COPERNICUS_LAYER=TRUE-COLOR
COPERNICUS_MAX_CLOUD=5
# Optional default date range; blank selects newest qualifying imagery across the full archive.
COPERNICUS_TIME=
# Optional explicit list instead of automatic capabilities discovery.
# COPERNICUS_LAYERS=[{"id":"TRUE-COLOR","label":"True colour"},{"id":"NDVI","label":"Vegetation"}]
```

`COPERNICUS_LAYERS` accepts a JSON array of unique layer IDs or `{id,label}`
objects. Use it only for layers configured in the instance. Without it, all
named imagery layers in the capabilities response are available. When the
preferred default is absent, a True Color layer is preferred, then the first
available layer.

The map controls select a layer, date range and maximum cloud cover. Supply
both dates, or use **Clear dates** (both blank) for the newest imagery meeting the
cloud limit across the **full available archive**, through today. Clear dates sends
an explicit range from 2015-01-01 (before Sentinel-2 acquisitions began) through
the current UTC day, overriding any narrow absolute dates saved in the layer's
dashboard configuration. Older eligible scenes remain available when recent
ones do not meet the requested cloud limit; the limit is never relaxed. The
default maximum scene cloud cover is **5%**. Explicit dates and saved cloud
limits remain unchanged.
The installed imagery URL fixes a shared UTC-hour cutoff. Automatic selection is resolved
against that cutoff, so adjacent tiles and capture-date checks use the same
archive cutoff; refreshing the map catalog makes newer acquisitions eligible.
For example,
`COPERNICUS_TIME=2026-06-01/2026-08-31` sets a default summer range; individual
map selections can override it. The service chooses the newest qualifying
scenes in the range. The cloud percentage is a **scene average**, not a promise
that the current viewport is cloud-free. For a stable cloudless view, configure
a supported cloudless mosaic collection as an additional layer.

The [WMS documentation](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/OGC/WMS.html)
defines date-range behavior, and the
[additional parameters documentation](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/OGC/AdditionalRequestParameters.html)
defines `MAXCC` and scene priority. No arbitrary evalscript or upstream URL can
be supplied through the browser; custom visualizations belong in the trusted
CDSE configuration.

## Routing inputs

Copernicus routing requires a configured **Sentinel-2 L2A** layer with scene
classification (SCL), normally `TRUE_COLOR`. It does not require separate NDWI
or NDVI dashboard layers. QTopo uses a fixed server-side evalscript to compute
NDWI from B03/B08 and NDVI from B08/B04. It never derives routing values from
the colours of the displayed imagery. NDVI is a greenness measure, not a direct
measurement of vegetation density or walkability; NDWI is a potential-water
indicator, not a replacement for mapped water boundaries.

The numeric request uses the imagery controls' date range, cloud limit and
shared UTC-hour cutoff. These dates describe the selected mosaic window, not
the acquisition date of every pixel. Turning the display overlay off or choosing
a different visualisation does not disable an enabled routing consideration.
Changing the dates or cloud limit changes the routing input identity.

The server's fixed RGBA recipe, `s2l2a-indices-v4`, encodes NDWI and NDVI in red
and green (`index = channel / 127.5 - 1`), SCL in blue, and validity in alpha.
Opaque SCL 4/5/6 pixels provide numeric indices. Opaque SCL 11 pixels represent
observed snow/ice only; their red and green channels are not indices. Transparent
pixels represent invalid or missing data. Opaque SCL 2/3/8/9/10 distinguish
terrain (cast) shadow, cloud shadow and medium/high cloud or cirrus without
carrying indices. Older imagery may label SCL 2 as dark features; estimates
remain bounded by clear-land support and do not imply the surface type. Small
gaps use one estimate from an outward area sample, expanded in whole pixel
rings until the sampled area is at least the size of the gap (at least 12 pixel
positions for tiny gaps). At least six samples and one third of this area must
be observed clear land. The mean uses raw NDVI from both SCL 4 and 5, without
applying either class label as a vegetation threshold. Water, snow, missing
data and other gaps never donate. Cloud or mixed gaps beyond 112 pixels or
1.8 km on either axis remain unknown. Terrain-shadow-only components can
extend to 288 pixels and 4 km, provided their masked area is at most
112² pixels and 1.8² km². Insufficient clear-land support still leaves the
whole gap unknown.
Estimated vegetation is marked with diagonal shading that strengthens with
the estimated signal. Gaps whose surrounding mean NDVI is at or below 0.2
are left uncoloured. Estimated vegetation does not
infer water, snow, or dry ground, and does not count as observed coverage. Observed SCL snow/ice does not become a water penalty. Historical mapped
glacier outlines never suppress detected water or its margin, so newly exposed
meltwater lakes remain part of water avoidance.

The study is covered completely using 256-pixel Mercator tiles at zoom 13, or
zoom 12 when necessary to stay within 64 tiles. Larger areas require a smaller
study; missing requests fail explicitly. Coverage counts include only the study
area. A study with no clear or snow/ice observations asks for different dates or
cloud settings instead of silently omitting the enabled input. Partial unknown
coverage is retained for the routing engine to handle explicitly.

B03/B04/B08 are 10 m source bands; SCL is 20 m. The output grid spacing also
depends on latitude and chosen tile zoom. Resampling uses nearest neighbours;
the output's channel precision does not imply finer satellite resolution. See
the official [Sentinel-2 L2A bands and classification](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/Data/S2L2A.html)
and [evalscript request parameters](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/OGC/AdditionalRequestParameters.html).

## Delivery and caching

`GET /api/providers` publishes a `satelliteSources` array. The Copernicus entry
includes `layers`, `defaultLayer` and `defaults: {from,to,cloudCover}`, plus a
setup hint when unavailable. Tiles are served from:

- `/satellite/world-imagery/{z}/{x}/{y}.jpg`
- `/satellite/copernicus/{z}/{x}/{y}.png?layer=NDVI&from=2026-06-01&to=2026-08-31&cloudCover=20`

`GET /api/providers?refreshSatellite=1` requests fresh layer discovery with the
same bounded response time. The source reports `pending` while fetching or
`refreshFailed` with a setup hint after failure. Explicit `COPERNICUS_LAYERS`
configuration remains authoritative and does not perform discovery.

The Copernicus catalog's `routingEnvironment` descriptor gives the numeric
tile template, recipe, layer and tile limits. Numeric tiles use
`/satellite/copernicus-environment/{z}/{x}/{y}.png`, with the descriptor's
revision/cutoff and validated dates/cloud filter. `X-QTopo-Environment` contains
the recipe, clear/snow/observed pixel counts, time selection and actual PNG hash.
The browser checks these before supplying tiles to the routing engine. Numeric
tiles have a separate cache namespace from display imagery; requests never
accept a browser-supplied evalscript or arbitrary upstream URL.

Copernicus uses fixed-origin WMS 1.3.0 requests in EPSG:3857, 256-pixel PNGs,
zoom 6–16, and the instance's configured processing. Higher map zooms enlarge
the final source zoom; this does not imply finer satellite measurements. Layer,
dates (including UTC day rollover for automatic selection), cloud filter and instance each
contribute to the cache identity. Requests
are bounded and validated; upstream errors and XML error documents are not
saved as imagery. The instance ID is omitted from request logging.

The capture-date label describes the point at the **map centre**, not the whole
mosaic. The matching `.json` endpoint retains the image URL's complete query
and adds `i` and `j` (pixel coordinates 0–255). It queries WMS `GetFeatureInfo`,
then verifies the reported date by rendering that day with the same layer,
cloud filter, tile geometry and cutoff. The date is shown only when that image
matches the cached PNG or its queried pixel. Verification images are cached,
and metadata identity includes the cached PNG's hash. Temporal composites,
missing cached pixels, unsupported metadata and mismatches return
`status: "unavailable"`; confirmed transparent pixels return `"no-data"`.
Upstream errors remain HTTP errors. A mosaic may show a different date at
another point. See the official
[WMS feature-info documentation](https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/OGC/WMS.html).

Viewed World Imagery tiles are cached for 72 hours and Copernicus tiles for 24
hours in the existing disposable resource cache. Browser retention is at most
one hour. These files share the normal cache-size and free-space limits.


## Best Regional display imagery

This is a display-only basemap choice; it does not change routing inputs or DEMs.
QTopo uses fixed, attributable tile services and chooses by the requested tile
footprint, not by browser location permission or the active routing study.
Continental views, unavailable tiles, and regions without a configured feed use
Esri World Imagery. Regional tiles are requested at their native grid; at
borders transparent or masked areas use the global fallback.

- [Queensland public basemap](https://www.data.qld.gov.au/dataset/queensland-imagery-latest-state-program-public-basemap-service):
  the public AllUsers ImageServer, not the restricted SISP service. The
  catalogue lists CC BY 4.0; the service credits the State of Queensland and
  includes imagery © Planet Labs Netherlands B.V. under licence.
- [NSW Imagery Basemap](https://data.nsw.gov.au/data/dataset/1-c04ce33be7a04a7884f786f5beb20b19):
  public Web Mercator tiles, including third-party Airbus/SPOT imagery. The
  catalogue does not specify a reuse licence. The integration is opt-in with
  NSW_REGIONAL_IMAGERY_ENABLED=1 for approved use; by default NSW uses World
  Imagery. Confirm permission before enabling it in a public proxy/cache.
- [Vicmap Aerial](https://www.land.vic.gov.au/maps-and-spatial/data-services/vicmap-basemaps):
  Victoria's aerial and satellite mosaic, using the 256 px Web Mercator WMTS
  layer `AERIAL_WM_256`. Off by default. Enable with
  `VIC_REGIONAL_IMAGERY_ENABLED=1` where permitted; review Victoria's applicable
  licence before serving or caching it for other users.
- [British Columbia Imagery WMS](https://openmaps.gov.bc.ca/): opt-in
  `BC_REGIONAL_IMAGERY_ENABLED=1`. At zoom 12 and up, Best Regional selects
  from 52 catalogue orthophoto layers, including the Lower Mainland,
  Vancouver Island, Haida Gwaii, Okanagan and the Kootenays. The snapshot
  excludes hillshade, scanned maps, old satellite layers and geophysics.
  Finer or newer-at-equal-spacing mosaics draw over coarser or older ones.
  World Imagery still covers transparent gaps and places with no BC photo
  coverage. These are mostly archival photos, not a seamless current survey.
  Confirm reuse and caching rights before enabling on a shared site.

World Imagery and Best Regional use QTopo's shared tile prefetch queue: one
ring around requested tiles, plus adjacent zooms when zoom prefetch is on.
The global prefetch switch also controls satellite prefetch. The download
queue gives visible requests priority; Copernicus and its routing rasters
stay on demand to avoid spending processing quota.

Satellite starts at full opacity so basemap land colours do not show through.
**With map detail** keeps the current map linework and labels; the opacity
slider still allows deliberate blending. **Imagery only** hides map overlays
without changing their saved settings. For BC, QTopo masks large neutral
near-white areas matching the older orthophotos’ baked stitching matte and
uses World Imagery there. A three-pixel edge marks where BC photos meet
fallback pixels. **Label fallback imagery** optionally marks any
Best Regional fallback area with “World Imagery Fallback.” The labels are a
separate vector overlay; toggling them does not reload the imagery. Turn off
**Use World Imagery fallback** to show regional tiles untrimmed, without
filling holes inside them or drawing fallback labels and outlines. If no
regional tile is available at all, Regional still shows World Imagery. At high
zooms, Best Regional enlarges the closest available NSW aerial tile before
using World Imagery for places without regional coverage.

### BC background removal

Regional imagery uses the same BC matte detector in server workers and browser
workers. The default Map view and the published raster endpoint use the server's
bounded worker pool. In Map, choose Regional, leave World Imagery fallback on,
then tick **Process imagery in browser** (share parameter `regionalCompute=browser`).
The browser can compose supported interior BC tiles at native zooms 12–17; other
tiles and any failed client-side requests use the finished server tile. Fallback
labels are still served separately. For eligible BC imagery at native zooms
12–17, both paths classify padding at native resolution, then simplify one
coverage boundary across an overlapping 512×512 window centered on each output
tile, then return just the middle 256×256 pixels. When the source metatile is unavailable,
the server uses its existing per-tile path. Flat black and white scan padding can join
the same gap, including a thin neutral fringe between confirmed padding colors.
The gold outline follows the same
fitted cut used to composite the imagery.

The prototype stitch path separates padding recognition from geometry: native
passes identify the combined white/black gap without fitting it. In the common
window, a separable majority removes short teeth, then contour simplification
rejects pixel stairs and small-area excursions while retaining supported corners.
That mask is rasterized once and drives both the cut and the three-pixel gold
stroke on the retained-photo side. Provider transparency is never filled by the
stitcher. Unsupported/border tiles retain the existing per-tile processing path.

Native classification is reused for 30 seconds in each worker, keyed by source
identity (server PNG SHA-256, or a browser raw-cache generation). Each worker
retains at most 64 native alpha masks (4 MiB); neighbor-dependent processing uses
private copies. Server raw/final metatile caches each retain at most 64 entries
(16 MiB raw RGBA plus up to 32 MiB finalized pixels/strokes). The browser keeps
its 18 raw tiles per worker and at most 64 completed output tiles / 8 MiB for
30 seconds. Completed buffers are copied before transfer, and cancelled work
cannot publish a late result. Queued requests check for a completed tile again
before starting a worker. No extra neighbor ring or delayed redraw is added.

This branch is an evaluation prototype. Simplification proposes the boundary;
the classified gap remains authoritative. Final coverage includes every detected
padding pixel, and extra photo loss is limited to a four-pixel band beside it.
Small retained photo fragments are absorbed into that band instead of each
receiving a separate outline.

White padding attached to snow gets a second check using only its nearly solid
white core (RGB channels at least 254). That check still requires the existing
shape tests and an internal straight edge at least 24% of the tile width. It
keeps textured or irregular snow from hiding an otherwise clear scan margin,
without treating bright snow alone as missing coverage. Both server and browser
workers use the same check; the imagery recipe is revised to invalidate old tiles.

Where a long segment would cross a curved boundary, the measured boundary wins.
This intentionally favors a slightly rougher cut on the photo side over visible
black wedges. The same final mask still drives the gold stroke and raster cut.

The earlier unconstrained prototype is retained at the local tag
`codex/bc-stitching-restore-20261209`. Reuse and geometry quality should be judged
separately on the real-image comparisons before considering a release.


Each requested BC tile is checked independently. If it is wholly transparent,
the server skips its neighbour window and serves World Imagery directly. A
completely dark tile can use the same path only after the existing classification
pass (before line fitting) confirms that no photo remains. A neighbouring
partially covered tile still receives its complete stitching window. This also
applies to fallback-label requests. It avoids fetching eight neighbours merely
to rediscover an empty tile; the first regional source lookup is still necessary.
Confirmed empty checks are reused for 30 seconds, keyed by the source PNG hash
and capped at 64 entries. Fallback off continues to return opaque regional tiles
untrimmed, including an all-black source tile.
