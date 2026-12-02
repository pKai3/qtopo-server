# British Columbia and Alberta: vector topography and elevation sources

Research checked **2026-12-02**. The source comparison below records the initial metadata/style investigation; dates distinguish catalogue/item edits from survey acquisition dates.

Implementation update: the first baseline now includes the explicit Canada Topographic (CBMT) provider, bounded native MRDEM 30 m DTM acquisition, CBMT trail and inland-water polygon extraction. Actual BC and Alberta map tiles and small terrain windows have been validated, including a complete Banff study with contours and hillshade. See [Canadian terrain acquisition](canada-dem-acquisition.md). Water acquisition uses the shared basemap across the BC–Alberta boundary. HRDEM/LidarBC automatic selection remains follow-up work; 30 m terrain is not advertised as LiDAR detail. The research-only statements in the original comparison refer to that initial investigation.

## Recommendation

**Use NRCan Canada Basemap – Transportation (CBMT) vector as the initial topographic map for both provinces.** Despite its transportation name, the current style contains real contour lines and labels, trails, glaciers, landforms, woodland, water and place names. It gives a consistent map across the BC–Alberta border and clear Open Government Licence – Canada terms. Keep the provincial maps as optional alternatives: BC has useful provincial detail and genuine vector hillshade, but its basemap has access-only terms; Alberta Basemap C has detailed hydrography but no contours in the inspected style.

**For terrain routing, use bare-earth DTM from the finest valid local coverage:** BC LidarBC and federal HRDEM at 1–2 m, with municipal open DTM where it is better; fall back to current national MRDEM at 30 m. Alberta's open provincial 25 m DEM is an optional intermediate source after acquisition/quality verification. Do not use DSM, shaded-relief images, contour intervals, or advertised map scale as DEM resolution. CDEM is now unsupported and has been replaced by MRDEM.

These are integration recommendations from the checks, not a rendered map comparison or a terrain accuracy assessment.

## Map comparison

| Source | Actual delivery and useful detail | Coverage / currency | Access, attribution and limits |
|---|---|---|---|
| **NRCan CBMT vector — recommended common default** | EPSG:3857 vector PBF; style JSON, sprites, glyphs. Style includes `Contours/(9-11)`, index/other contour lines and labels at z11+, trails, glacier/landform/wooded-area layers. Service advertises z0–23. | Full Canadian data; only partial context elsewhere. Publisher says monthly updates. Sample tile Last-Modified: 2026-11-12. | Anonymous metadata/style/PBF HEAD succeeded. OGL-Canada; retain NRCan and OSM attribution. Service has `exportTilesAllowed:false`: the ArcGIS bulk tile-export operation is unavailable even though underlying data has open terms. [Catalogue](https://open.canada.ca/data/en/dataset/7dd22445-fa7f-49f4-ae9a-2cf70af8f875). |
| **BC Basemap standard / no hillshade** | Genuine PBF vector geography. Standard style adds a **second vector PBF hillshade source**; no raster source in either inspected style. No contour layer found. | BC provincial detail plus surrounding context. Main service advertises maxLOD16 although styles allow higher overzoom. Catalogue edited 2026-09-29; live sample tile edited 2026-11-17. | Anonymous reads succeeded. Catalogue: **Access Only**, not OGL. Item credits GeoBC/NR Sector Data Services, OSM, US Census, CGIAR-CSI, USGS, Canada. `exportTilesAllowed:false`. Catalogue warns of Fall 2026 item/style URL changes and a minimum three-month overlap; re-resolve its resources before integration. [Catalogue](https://catalogue.data.gov.bc.ca/dataset/bc-basemap). |
| **Alberta Provincial Basemap C, Web Mercator** | EPSG:3857 PBF with roads, detailed hydrography, parks and administrative areas; 199 style layers. No contour or elevation-background layer in inspected style. Style source z4–17. | Detailed AB features; item says outside-AB detail disappears beyond 1:1,150,000. Portal item modified 2025-08-22; this is not a survey date. Description calls it a first vector-tile test. | Anonymous metadata/style/PBF HEAD succeeded. Portal item explicitly supplies OGL-Alberta and OGL-Canada terms; retain its source credits. `exportTilesAllowed:false`. [Portal item](https://geospatial.alberta.ca/portal/home/item.html?id=dbec23a7d467482da75c8ee7ee8ce19b). |
| **CanVec downloadable topography / elevation** | Actual vector SHP or FGDB, including contours and spot elevations; suitable for building our own vector tiles. Separate WMS renders images and is not vector delivery. | Canadian coverage, multiple map scales. Catalogue says completed, maintenance not planned; temporal coverage 1944–2019. Catalogue modified 2025-12-22 is not a data refresh. | OGL-Canada. Anonymous catalogue and directory access. Useful for local retention/control and contour overlays. [Topography](https://open.canada.ca/data/en/dataset/8ba2aa2a-7bb9-4448-b4d7-f164409fe056), [elevation](https://open.canada.ca/data/en/dataset/64aad38d-f692-4ab6-bf2c-f938586c1249). |
| **BC TRIM contours** | Vector source data exists at 1:20,000; published catalogue endpoint is **WMS**, and the KML resource is explicitly a ground overlay. Neither is a ready vector tile service. | 7,027 sheets cover BC. Catalogue now explicitly says legacy, not actively maintained since 2008; many sheets older. | Access Only. Custom-download resource is listed without a URL; no open anonymous vector-download path was verified. Not the first choice over CanVec/DTM-derived contours. [Catalogue](https://catalogue.data.gov.bc.ca/dataset/trim-contour-lines). |

No fixed contour interval was verified for CBMT/CanVec across both provinces. A displayed 20 m contour interval, if present in an area, means a vertical difference between lines; it does not mean 20 m DEM cells. Similarly 1:20,000 is map scale, and LidarBC's 1:2,500/1:20,000 index names are tile-grid scales.

### Exact vector endpoints

CBMT:

- [Style JSON](https://arcgis.com/sharing/rest/content/items/800d755712e8415aab301b9d55bc2800/resources/styles/root.json)
- [VectorTileServer](https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer)
- PBF template: `https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer/tile/{z}/{y}/{x}.pbf`

BC, the live catalogue-linked items at time of checking:

- [Standard style](https://www.arcgis.com/sharing/rest/content/items/bbe05270d3a642f5b62203d6c454f457/resources/styles/root.json)
- [No-hillshade style](https://www.arcgis.com/sharing/rest/content/items/b1624fea73bd46c681fab55be53d96ae/resources/styles/root.json)
- [Geography VectorTileServer](https://tiles.arcgis.com/tiles/ubm4tcTYICKBpist/arcgis/rest/services/BC_BASEMAP_20240307/VectorTileServer)
- [Vector hillshade VectorTileServer](https://tiles.arcgis.com/tiles/ubm4tcTYICKBpist/arcgis/rest/services/BC_Basemap_Vector_Hillshade/VectorTileServer)
- Each server uses `/tile/{z}/{y}/{x}.pbf`. The standard style must retain both sources in their existing layer order. The date in the service name is not its latest update date.

Alberta:

- [Basemap C style](https://geospatial.alberta.ca/arcgis/rest/services/Hosted/provincial_basemap_c_webmercator_vtpk/VectorTileServer/resources/styles/root.json)
- [Basemap C VectorTileServer](https://geospatial.alberta.ca/arcgis/rest/services/Hosted/provincial_basemap_c_webmercator_vtpk/VectorTileServer)
- PBF template: `https://geospatial.alberta.ca/arcgis/rest/services/Hosted/provincial_basemap_c_webmercator_vtpk/VectorTileServer/tile/{z}/{y}/{x}.pbf`
- Its style has relative source, sprite and font URLs; resolve these against the style URL when proxying. Avoid the province's custom 10TM variants for a normal Web Mercator viewer.
- Basemap A [v1](https://geospatial.alberta.ca/arcgis/rest/services/Hosted/provincial_basemap_a_webmercator_vtpk_v1/VectorTileServer) and [v2 style](https://geospatial.alberta.ca/arcgis/rest/services/Hosted/provincial_basemap_a_webmercator_vtpk_v2/VectorTileServer/resources/styles/root.json) also exist but styles are coarser (source z3–13) and contain no contours. A v2 metadata call returned HTTP 500 once, although its style worked.

For locally hosted vector contours, use [CanVec elevation SHP directory](https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/canvec/shp/Elevation/), [FGDB directory](https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/canvec/fgdb/Elevation/) or the [official extraction tool](https://maps.canada.ca/czs/index-en.html). Preserve original attributes/units and source-sheet provenance; do not assume a uniform interval. No vector dataset was downloaded in this research.

## Elevation comparison

| Source | Resolution and content | Coverage and freshness | Access / licence |
|---|---|---|---|
| **BC LidarBC** | Usually 1–2 m bare-earth DEM and separate DSM GeoTIFF; LAZ point clouds. Verified sample DEM is 1 m, with a corresponding 8 points/m² LAZ record. | Project coverage, not a guarantee of complete BC coverage. Index includes acquisition year, spacing, projection, contract and download URLs; point-cloud records include vertical datum and accuracy-report link. Verified example acquired 2023, file uploaded July 2026. | Anonymous FeatureServer queries and direct object-store HEAD succeeded. Underlying LiDAR data explicitly OGL-BC. The portal itself has an Access Only catalogue label; do not confuse the portal licence with its explicitly open data. [Data record](https://catalogue.data.gov.bc.ca/dataset/d08b2795-d192-4377-8056-eccef50296e6), [portal](https://lidar.gov.bc.ca). |
| **NRCan HRDEM / HRDEM Mosaic** | Airborne-LiDAR DTM and DSM, generally 1 or 2 m in southern Canada. Original project GeoTIFF downloads; STAC exposes COG and VRT assets. Mosaic selects newest overlapping sources. CGVD2013 vertical datum. | Partial project coverage in both BC and AB. AB query returned Jasper 2025/2024, Edmonton, Calgary, river corridors and many other projects; no province-wide 1 m claim. HRDEM catalogue modified 2026-10-26; Mosaic record 2026-11-12. | Anonymous STAC and COG HEAD succeeded. OGL-Canada. Prefer DTM. Original product is UTM NAD83(CSRS); inspected Data Cube COGs and mosaic use EPSG:3979—read each asset rather than imposing the source CRS. [HRDEM](https://open.canada.ca/data/en/dataset/957782bf-847c-4644-a757-e383c0057995), [Mosaic](https://open.canada.ca/data/en/dataset/0fe65119-e96e-4a57-8bfe-9d9245fba06b). |
| **NRCan MRDEM — current national fallback** | 30 m DTM/DSM; COG/VRT, with per-cell source asset. Combines HRDEM and Copernicus GLO-30. CGVD2013; inspected assets EPSG:3979. | Complete Canada coverage plus selected US watershed extensions. Replaces unsupported CDEM. Catalogue modified 2026-07-16; inspected STAC item datetime 2026-06-22. | OGL-Canada with the published Copernicus acknowledgement. Designed for streaming/window extraction. DTM HEAD reports **83.85 GB**, so do not download the entire national file. HTTP byte ranges advertised. [Catalogue](https://open.canada.ca/data/en/dataset/18752265-bda3-498c-a4ba-9dfe68cb98da). |
| **Alberta Provincial DEM** | Open 25 m and 100 m raster DEM; terrain/mass-points/breakline products. Photogrammetric source from 1:60,000 photography, not equivalent to LiDAR accuracy. | Seamless Alberta coverage. Acquisition dates vary/not established here. Provincial 20K terrain record modified 2026-05-13 does not establish survey recency. | OGL-Alberta through official distributor Altalis. Exact unattended object URL and whether download requires a free account were not verified. Optional intermediate fallback after obtaining/validating it. [Product](https://www.altalisdata.com/products/alberta-provincial-dem), [government record](https://open.canada.ca/data/en/dataset/649f3856-1957-41aa-bb21-9c0183ff2c2d). |
| **Calgary open LiDAR DEM** | 2 m bare-earth DEM: citywide GeoTIFF/ArcGrid ASCII ZIP; section-tiled XYZ/ASCII ZIP. | City coverage; acquisition May 2022 and June 2024 update areas. Catalogue last updated 2026-08-12. EPSG:3776. | Open Calgary terms. Public catalogue/API; files are about 1.2/1.5 GB, not downloaded. **1 m and 20 cm are sold separately**, so do not advertise these as open. [Dataset](https://data.calgary.ca/Base-Maps/Digital-Elevation-Model-DEM-ASCII-2m/eink-tu9p). |
| **BC TRIM-derived CDED** | Legacy regular elevation grid, **0.75 arc-second north–south spacing**, distributed as zipped CDED. Not a verified uniform 25 m grid. | Broad BC backup. Catalogue says modified 1:250,000-scale data derived from 1:20,000 source; metadata modified 2022-04-06. | OGL-BC. [Catalogue](https://catalogue.data.gov.bc.ca/dataset/digital-elevation-model-for-british-columbia-cded-1-250-000), [download directory](https://pub.data.gov.bc.ca/datasets/175624/). Prefer current MRDEM unless a local quality comparison supports this legacy source. |

**Excluded from an open-data plan:** Altalis [LiDAR15](https://www.altalisdata.com/products/lidar15-dem) is 15 m grid-spacing bare-earth XYZ/ASCII **sold by township**, derived from 1 m LiDAR. A 7.5 m product is also listed, but no public open provincial 7.5/15 m entitlement was established. Municipal or institution-licensed copies do not establish redistribution rights for qtopo-server.

### Exact elevation interfaces

LidarBC index:

- [FeatureServer root](https://services6.arcgis.com/ubm4tcTYICKBpist/arcgis/rest/services/LiDAR_BC_S3_Public/FeatureServer)
- Layer `0`: project extents; `4`: LAZ point clouds; `5`: DEM indexed on 1:2,500 grid; `6`: DEM indexed on 1:20,000 grid. Layers `1–3` are DSM, not routing DTM.
- Query `/5/query` and `/6/query` with `f=json`, `geometry=<west,south,east,north>`, `geometryType=esriGeometryEnvelope`, `inSR=4326`, `spatialRel=esriSpatialRelIntersects`, `outFields=filename,year,spacing,projection,contract,s3Url`, `returnGeometry=false`; use pagination. Grid scale is not resolution. Read metadata/GeoTIFF spacing before ingest.
- Verified [1 m DEM example](https://nrs.objectstore.gov.bc.ca/gdwuts/092/092b/2023/dem/bc_092b051_1_3_1_xli1m_utm10_20230930_20230930.tif), 7,946,798 bytes by HEAD. Associated LAZ is approximately 983 MB: use supplied DEM for routing before contemplating raw points.

NRCan:

- [STAC API](https://datacube.services.geo.ca/stac/api/); its links currently resolve to `/pgstac/api/`.
- [HRDEM project search](https://datacube.services.geo.ca/stac/api/search?collections=hrdem-lidar&limit=1). Add WGS84 `bbox` and follow returned pagination links. Assets include `dtm`, `dsm`, `extent` GeoJSON, detailed `coverage` GeoPackage, and VRTs.
- [HRDEM Mosaic collection, 1 m](https://datacube.services.geo.ca/stac/api/collections/hrdem-mosaic-1m); also `hrdem-mosaic-2m`. [WCS capabilities](https://datacube.services.geo.ca/ows/elevation?service=wcs&request=GetCapabilities) provide numerical elevation access; WMS is visualization only.
- [Original project DTM directory](https://download-telecharger.services.geo.ca/pub/elevation/dem_mne/highresolution_hauteresolution/dtm_mnt/).
- Verified AB example: [Jasper 2025 1 m DTM COG](https://canelevation-dem.s3.ca-central-1.amazonaws.com/hrdem-lidar/PC-Jasper_2025-1m-dtm.tif), 86,506,314 bytes by HEAD, `Accept-Ranges: bytes`, STAC datetime 2025-10-16, updated 2026-11-26. [Actual project extent](https://canelevation-dem.s3.ca-central-1.amazonaws.com/hrdem-lidar/PC-Jasper_2025-1m-extent.geojson).
- [MRDEM STAC](https://datacube.services.geo.ca/stac/api/search?collections=mrdem-30&limit=1), [DTM VRT](https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.vrt), [DTM COG](https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.tif), [source VRT](https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-source.vrt).

## Practical integration and retention plan

1. Keep map and elevation selection independent. CBMT vector can span both provinces. Optional provincial styles should be restricted by actual jurisdiction polygons, not their broad advertised bounding boxes; retain a shared vector fallback at the border. Raster WMS/MapServer renderings belong only in raster mode.
2. For each route corridor, intersect actual DTM coverage before choosing a provider. A Banff-box HRDEM search returned a BC East Kootenay project's broad bounding box; that alone **does not prove Banff has data**. Inspect detailed coverage and valid pixels; preserve NoData fallbacks across project seams.
3. Choose the finest supported bare-earth cells inside valid coverage, then consider survey age, accuracy, CRS and vertical datum. BC: compare LidarBC and HRDEM; AB: HRDEM/local open municipal DTM, then validated provincial 25 m, then MRDEM 30 m. Project duplicates should not cause needless downloads.
4. Fetch only necessary COG windows or small source tiles. Retain local elevation tiles and manifests (source URL, project/survey date, spacing, vertical datum, licence, checksum/version). This fits the existing preference to retain downloaded DEM locally. Do not resample a 30 m source to 1 m and present it as new detail.
5. For external raster clients, render a permitted vector style server-side. Do not substitute PNG imagery into vector mode. BC basemap republication/caching is unresolved: its catalogue says Access Only, its item carries Crown copyright, and its [Map Hub terms](https://www2.gov.bc.ca/gov/content/data/geographic-data-services/web-based-mapping/agol/terms-of-use) limit reproduction/distribution absent permission or a specific applicable licence. Its description permits basemap use in applications, but that is insufficient evidence here to claim unrestricted rehosting. CBMT/CanVec and OGL DEMs are the clearer first implementation choices.

Use the applicable attribution statements and links: [OGL-Canada](https://open.canada.ca/en/open-government-licence-canada), [OGL-BC](https://www2.gov.bc.ca/gov/content/data/open-data/open-government-licence-bc), [OGL-Alberta](https://open.alberta.ca/license), and [Calgary terms](https://data.calgary.ca/d/Open-Data-Terms/u45n-7awa). CBMT uses OSM data, so retain [OSM attribution](https://www.openstreetmap.org/copyright). MRDEM also requires retaining its published Copernicus source acknowledgement.

## What the checks establish—and what remains open

Anonymous HTTP 200 HEAD responses were received for BC geography PBF, BC vector hillshade PBF, AB Basemap C PBF, federal CBMT PBF, a BC DEM/LAZ, Jasper HRDEM DTM and MRDEM DTM. No account/API key was sent. National COGs advertise byte-range access. Raw HEAD responses did not include CORS headers; browser-origin behavior was not tested. Successful HEAD is not a rendering or decoding test.

Remaining implementation checks: MapLibre/server renderer compatibility, fonts/sprites and label collision performance; actual contour interval/units by area; coverage holes and DEM seams; range-window behavior/NoData; exact limits/availability of web services; BC basemap reuse terms and migration; Altalis open DEM download workflow, survey age and quality. Neither 1 m nor 2 m coverage was claimed for an entire province. No numeric province-coverage percentage was inferred from bounding boxes or number of projects.
