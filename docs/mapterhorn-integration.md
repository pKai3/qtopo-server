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
continues to use the existing regional sources. Routing preparation still
requires the supported mapped-water coverage in QLD, NSW, BC or Alberta.

Tile spacing is reported as a resampled grid, not native survey resolution.
Mapterhorn mixes coarse global and finer contributed DEMs. A high tile zoom does
not establish fine underlying terrain detail. Its source-specific vertical
datums and surface/bare-earth content can differ.

## Validation

- Node 24 application suite: 857 passed, 8 conditional environment skips,
  no failures (865 tests). Subsequent opacity/control checks: 21 passed; source
  switching and coverage checks: 28 passed.
- GDAL decoder/planning/fallback tests: 3 passed; existing route-study Python
  checks: 39 passed. Missing fine tiles fall back; server errors do not silently
  substitute coarse data.
- Real Ape Lake sample: zoom 12, 11.725371 m tile spacing at its latitude,
  13×20 prepared routing cells, all valid, 52 generated 5 m contour features.
- Real Mount Barney sample: zoom 14, 4.207107 m tile spacing, 48×54 prepared
  routing cells, all valid, 85 generated 5 m contour features.
- Browser checks: actual 3D relief in Map and Routing, independent flat-map
  hillshade, 3D toggle, initial routing load, draft cancellation/restoration and
  elevation-source selection. Personal Strava was unavailable during this check;
  it does not participate in terrain acquisition.

No province-wide contour archive was generated. The sample proves the existing
contour pipeline accepts this data, not that 5 m terrain features are resolved
everywhere. As checked on 3 December, the global zoom 0–12 archive is
355,579,263,191 bytes (331.16 GiB); finer regional archives are additional.

Sources: [data access](https://mapterhorn.com/data-access/),
[archive manifest](https://download.mapterhorn.com/download_urls.json),
[attribution](https://mapterhorn.com/attribution/).
