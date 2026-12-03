# Mapterhorn terrain — 3 December 2026

Map and Routing automatically use Mapterhorn elevation when the camera tilts,
including a tilted view restored from a URL. The 3D button is a shortcut for
tilting or returning to flat; the surface remains during that animation and is
released at zero pitch. The preference survives style changes and is shareable
as `terrain=mapterhorn`. Hillshade is a separate option:
MapLibre shades the numeric elevation on the client. Both display sources load
through zoom 16 and overzoom those tiles above that. The hillshade slider is
calibrated so 70% applies the previous 40% strength (`opacity * 4/7`).

Display tiles use `/terrain/mapterhorn/{z}/{x}/{y}.webp`. This same-origin endpoint
retains lossless 512px WebP bytes without image conversion. The existing bounded
download queue and storage budget apply; only confirmed 404s become cached
missing coverage, allowing MapLibre to fall back to parent tiles. The standalone
routing viewer has a separate 256 MiB display cache. Attribution links to
Mapterhorn's contributing datasets.

The route-study editor also offers Mapterhorn as an explicit **numeric DEM**
source. Downloads, checksums, byte budgets, decoded Float32 grids and provenance
are retained. Sparse coverage falls back to the finest complete common tile
grid, currently capped at zoom 15 and 256 tiles for acquisition. Source changes
require terrain preparation and survive area edits/retries. Automatic selection
keeps Canada's MRDEM and configured QLD/NSW regional acquisition, then uses
Mapterhorn where no configured regional source covers the area. This choice is
made before downloading: failed or invalid regional responses do not silently
switch datasets. Available regional prepared terrain remains preferred for
reuse. Auto-fallback cases retain `demSource: "auto"` and identify the actual
dataset separately as `source.id: "mapterhorn"`.

The study editor previews Automatic's planned dataset for the entire selected
area and links to the available official datasets. It updates locally as the
area or source changes; Australian survey selection still happens during
preparation.
The chooser also compares documented horizontal source resolutions before any
selection: MRDEM30 at 30 m, the connected public QLD 1 m surveys, NSW's nominal
5 m service, and Mapterhorn's variable source detail. Coverage remains
unconfirmed until preparation. Mapterhorn's official coverage and attribution
links help inspect contributed sources; an existing download's tile-grid
spacing is labelled separately and never presented as native source detail.

For an existing study, choose **Terrain area & source**, select its **Elevation
dataset**, and choose **Apply terrain changes**. The study keeps its identity,
waypoints, route settings and original GPX while rebuilding terrain and
recalculating routes. Switching back can reuse retained terrain for that source.

Routing preparation still checks mapped-water coverage in QLD, NSW, BC and
Alberta. Elsewhere, Mapterhorn studies record
`waterCoverage: {state: "unavailable", reason: "no-provider", coverageBounds: …}`.
They have no invented empty water asset or claim of dry ground: water barriers
are unavailable, and the UI exposes that limitation. A service failure inside a
supported water region still fails preparation. Canadian glacier outlines are
retained separately from water using the same CBMT tile downloads.

Tile spacing is reported as a resampled grid, not native survey resolution.
Mapterhorn mixes coarse global and finer contributed DEMs. A high tile zoom does
not establish fine underlying terrain detail. Its source-specific vertical
datums and surface/bare-earth content can differ.

## Validation

- Node 24 application suite: 970 passed, 8 conditional native-runtime skips,
  no failures (978 tests) at the final integration checkpoint. Native Docker
  checks: 121 passed with no skips. Follow-up acquisition/control checks: 86
  passed after making centre-date lookup independent of unrelated tiles.
- Python DEM and study checks: 107 passed. Missing fine tiles fall back;
  server errors do not silently substitute coarse data.
- Global Auto-selection fixtures cover numeric Mapterhorn acquisition and byte
  accounting, explicit choice, regional preference, no fallback after service
  failure, donor reuse, and recovery with explicitly unavailable water data.
- Download progress includes each tile's geographic bounds and queued,
  downloading, ready, unavailable or error state. Sparse-zoom fallback replaces
  the grid with the selected lower zoom; cached tiles retain ready footprints.
  The same progress reaches new studies and existing-study source changes.
- Real Ape Lake sample: zoom 12, 11.725371 m tile spacing at its latitude,
  13×20 prepared routing cells, all valid, 52 generated 5 m contour features.
- Real Mount Barney sample: zoom 14, 4.207107 m tile spacing, 48×54 prepared
  routing cells, all valid, 85 generated 5 m contour features.
- Browser checks: actual 3D relief in Map and Routing, independent flat-map
  hillshade, 3D toggle, initial routing load, draft cancellation/restoration and
  elevation-source selection, dataset-resolution comparison, and independent
  routing basemap selection.

No province-wide contour archive was generated. The sample proves the existing
contour pipeline accepts this data, not that 5 m terrain features are resolved
everywhere. As checked on 3 December, the global zoom 0–12 archive is
355,579,263,191 bytes (331.16 GiB); finer regional archives are additional.

Sources: [data access](https://mapterhorn.com/data-access/),
[archive manifest](https://download.mapterhorn.com/download_urls.json),
[attribution](https://mapterhorn.com/attribution/).
