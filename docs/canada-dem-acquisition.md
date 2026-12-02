# Canadian terrain acquisition

The built-in `canada-mrdem-30` adapter supplies new British Columbia and Alberta studies with NRCan's MRDEM30 **DTM**. Existing finer prepared terrain remains eligible for reuse. The adapter does not currently select HRDEM or LidarBC automatically: 30 m cells are the available baseline, including where finer source surveys may exist.

The source is a Float32 Cloud Optimized GeoTIFF in EPSG:3979 (NAD83(CSRS) / Canada Atlas Lambert), with 30 × 30 metre source cells, NoData −32767 and CGVD2013 (EPSG:6647) orthometric elevations in metres. MRDEM blends downsampled lidar and modelled Copernicus terrain. Grid spacing does not establish survey accuracy or imply lidar detail everywhere. See the [NRCan catalogue](https://open.canada.ca/data/en/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da) and [product specifications](https://download-telecharger.services.geo.ca/pub/elevation/dem_mne/MRDEM_MNEMR/CanElevation-MRDEM-Product-Specifications.pdf).

## Bounded acquisition and retained evidence

`scripts/dem_canada.py` resolves the DTM identity through [NRCan STAC](https://datacube.services.geo.ca/stac/api/search?collections=mrdem-30&limit=1). It verifies the expected product and source CRS, then pins the object size and strong ETag. The national file is about 83.85 GB; it is **never downloaded in full**.

GDAL reads through a loopback-only range gateway. Every upstream raster request has an explicit byte range and `If-Match`; the gateway requires an exact HTTP 206 response, Content-Range, Content-Length and the pinned ETag before reading any body. A server returning HTTP 200, a changed version or compressed transfer framing fails the study without a full-file fallback. Each request is limited to 10 MiB, HTTP reads are time bounded, and each GDAL subprocess has a five-minute limit. The existing job process-group cancellation and two-hour job limit also apply.

The normal per-study download budget charges successful and failed response bodies. Reservations survive interrupted jobs conservatively. Native cell and retained-storage limits apply before extraction. Water coverage is prepared first from the same federal CBMT vector basemap, including padding for the later review grid. A complete bounded tile plan replaces the former province-boundary gate, so studies can span the BC–Alberta border.

CBMT water uses its permanent inland-water polygons, liquid-waste ponds, water hole-fill polygons and adjoining US inland-water layer. It excludes intermittent water, wetland styling, stream lines and the full-tile ocean background. This is the published basemap's mapped inland water, not complete hydrological coverage or current water levels. Every requested zoom-16 cell must resolve through the retained sparse index to a successfully decoded native tile. Native parent zoom is a complexity optimization, not an assumed water resolution. Original polygon rings are validated and clipped to their own tile footprints before the final union, preserving islands and preventing buffered geometry from neighbouring tiles from leaking across those footprints.

The adapter extracts the required original pixels with `-ovr NONE`, retaining:

- `terrain/elevation.tif`: native EPSG:3979 pixels without resampling;
- `terrain/metadata.json`: source URL/version, original grid/window, NoData, valid-cell counts, elevation range, SHA-256, licensing and attribution;
- `terrain/ranges/`: checksummed, version-separated HTTP ranges reusable on retry or study expansion;
- `terrain/download-budget.json` and `download-report.json`: cumulative charged bytes and request evidence, including failed acquisition attempts.

The common study pipeline then reprojects to EPSG:3857 at approximately 30 ground metres per cell with bilinear interpolation. Its routing grid retains missing cells as NoData −9999, checks required route points and preserves native spacing, source CRS, vertical datum, source version and original crop checksum in the published study. The default contour interval is 20 m. Neither reprojection nor contour generation adds terrain detail.

## Verification

Isolated native validation on 2026-12-02 used actual small windows, not synthetic elevation values:

| Window | Native crop | Valid cells | Elevation range | Network bodies on initial crop |
|---|---:|---:|---:|---:|
| Squamish BC, `[-123.13,49.68,-123.11,49.70]` | 78 × 91 | 100% | 10.152–1090.754 m | about 1.45 MB |
| Banff AB, `[-115.58,51.17,-115.56,51.19]` | 70 × 88 | 100% | 1372.271–1680.964 m | about 1.32 MB |

Both crops passed the common numeric reprojection. Complete studies using shared CBMT water also passed:

- Banff, `[-115.58,51.16,-115.55,51.19]`: 71 × 112 routing grid; 15 checked native water tiles, assembled into a MultiPolygon with 252 vertices.
- Continental Divide across BC–Alberta, `[-116.35,51.435,-116.26,51.465]`: 209 × 113 routing grid; six checked native water tiles, assembled into a MultiPolygon with 450 vertices.

Both studies retained native 30 m elevation crops and finished hillshade and contours. Separate real island-centred clips in Garibaldi and the divide area preserved an island hole through GEOS assembly; the routing barrier left each island centre passable and blocked its shoreline. These checks establish working acquisition and integration at those locations, not province-wide accuracy or complete hydrological coverage.

Run `python3 test/dem-canada.test.py` with GDAL installed for offline HTTP-range fixtures, exact framing/version enforcement, partial-download accounting, checksum reuse, cancellation, native NoData and reprojection provenance. `python3 test/test_route_study.py` covers Canadian preflight/budget integration and existing Australian acquisition and donor reuse. No downloaded source rasters belong in the repository.

`node --test test/canada-water-tiles.test.js` checks the shared basemap-water tile plan, exact retained coverage proof, bounded gzip/geometry decoding, real BC/Alberta polygons, island holes and successful empty-water tiles. Separate live CBMT audits decoded Garibaldi's 104 requested cells from seven native tiles (19 polygons, one island hole), Banff's 60 cells from 15 tiles (15 polygons), and a Continental Divide box's 170 cells from six tiles (12 polygons, one island hole). The combined tile bodies were about 419 kB, plus a retained 10.7 MB source index. These checks do not infer complete hydrological coverage from an empty tile.

## Finer terrain follow-up

HRDEM and LidarBC remain the next adapters, using the primary interfaces recorded in [the source comparison](western-canada-topo-dem-sources.md). Their project bounding boxes alone cannot establish valid coverage. Automatic selection must verify detailed footprints and decoded DTM cells, spacing, CRS, vertical datum, survey identity and shared budgets before preferring a finer source. It must preserve gaps honestly, avoid mixing inconsistent vertical references, and retain MRDEM as an explicit coarser fallback. The current implementation makes no 1–2 m coverage claim for either province.
