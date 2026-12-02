# Official topo access: Tasmania, Victoria and ACT

Checked 2 December 2026. This access inventory supports the explicit Victoria vector and Tasmania raster previews. Automatic coverage remains QLD, NSW and World; ACT entries remain preparation notes. Checks used public metadata, official documentation and seven individual map tiles; no statewide downloads or credentials were used. A successful anonymous response establishes technical access, not a separate service entitlement.

| Area | Best verified candidate | Format / projection | Access and integration position |
| --- | --- | --- | --- |
| Tasmania | LIST Topographic | Cached PNG, 256 px, EPSG:3857 | Public; service declares CC BY 3.0 AU. Straightforward raster provider, with baked-in contours and labels. |
| Victoria | Vicmap Colour Web Mercator | Vector PBF, 512 px, EPSG:3857 | Metadata, style and sample tile public. Official product pages require a subscription, while the public item declares CC BY 4.0 for its data. Resolve service entitlement before making it an automatic provider. |
| Victoria alternative | Vicmap cartographic WMTS | Cached PNG, 256 px, EPSG:3857 option | Public capability document and sample tile. The same Basemaps licensing page covers this product; raster is not a demonstrated licence-free workaround. |
| ACT | ACTGOV 2 m contours, **AGOL Compatible** | Vector PBF, 512 px, EPSG:3857 | Public, explicit CC BY 4.0. Suitable contour overlay over a compatible contextual basemap. Standard ACT basemap candidates checked use EPSG:7855 and cannot be used as ordinary Web Mercator XYZ tiles. |

## Tasmania: LIST Topographic

The exact service supplied by the user is a populated, public tiled basemap:

- [Service metadata](https://services.thelist.tas.gov.au/arcgis/rest/services/Basemaps/Topographic/MapServer?f=pjson).
- Tile template: `https://services.thelist.tas.gov.au/arcgis/rest/services/Basemaps/Topographic/MapServer/tile/{z}/{y}/{x}`.
- `singleFusedMapCache: true`; PNG, 256 × 256; WKID 102100 / latestWKID 3857; global Web Mercator origin. URL order is **z/y/x**, not z/x/y.
- Declared LODs 0–18. The service scale range corresponds approximately to z4–18. Hobart z16 and z18 and Cradle Mountain z14 returned populated PNGs. We have not checked every scale or island.
- Service attribution: **Creative Commons BY 3.0 AU © State of Tasmania**. [LIST service terms](https://listdata.thelist.tas.gov.au/public/LISTWebServicesTermsConditions.pdf) point to each service/layer's copyright text for its licence and permit service changes or suspension. The [official service guide](https://www.thelist.tas.gov.au/app/content/the-list/news_and_information/resources/list_spatial_web_services_user_guide.pdf) documents the tiled access pattern.

Proposed integration: add a cached raster provider below our own route/waypoint/contour overlays, capped at native z18. Use an actual Tasmania boundary and retain World context outside it. Its advertised full extent is broader than Tasmania and is unsuitable as the jurisdiction mask. Labels and base contours are already painted into the image; their fonts, colours and interval cannot be changed independently. Do not expose a vector-style editor for this source. There is no root MapLibre style, glyph or sprite endpoint for this raster service.

### Separate contour data and the 1 m question

The [Public/TopographyAndRelief service](https://services.thelist.tas.gov.au/arcgis/rest/services/Public/TopographyAndRelief/MapServer) exposes feature queries, not ready-made vector tiles:

| Layer | Interval / coverage | Relevant limitation |
| --- | --- | --- |
| [12: Contours 10m](https://services.thelist.tas.gov.au/arcgis/rest/services/Public/TopographyAndRelief/MapServer/12) | Seamless Tasmania and offshore islands, excluding Macquarie Island, according to the official contour description | Existing 1:25,000 mapping; not 1 m contours. |
| [13: Contours 5m](https://services.thelist.tas.gov.au/arcgis/rest/services/Public/TopographyAndRelief/MapServer/13) | Generally urban areas and towns, from former 1:5,000 orthophoto/cadastral mapping | Not statewide. Not being revised; incomplete edge matching and possible gaps under dense vegetation. Its wide bounding box does not mean continuous coverage. CC BY 3.0 AU. |
| [61: Contours 0.25m](https://services.thelist.tas.gov.au/arcgis/rest/services/Public/TopographyAndRelief/MapServer/61) and [64: coverage](https://services.thelist.tas.gov.au/arcgis/rest/services/Public/TopographyAndRelief/MapServer/64) | Limited northeast coastal extent, approximately 147.06–148.20°E, 41.03–40.82°S | Not statewide and not evidence of a general 1 m layer. The layer's own copyright field is blank; establish the dataset's licence/provenance before republishing it. |

The 5 m layer has an `ELEVATION` attribute and 2,000-record query limit. A small Cradle-area query returned zero features, consistent with its stated coverage limitation. A feature-to-tile path would require bounded spatial queries, pagination/complete-result checks and caching. Raw elevation for routing still needs its own DEM source; neither these lines nor the raster basemap are a numeric DEM.

## Victoria: current official endpoints

The [current Vicmap Basemaps page](https://www.land.vic.gov.au/maps-and-spatial/data-services/vicmap-basemaps) links the Vicmap-hosted catalogue and describes weekly vector updates. Use the current `Vicmap_Prod` / `vicmap-data` items rather than obsolete `vicmap.land.vic.gov.au/hosting` endpoints.

### Colour vector basemap

- [Official item, owner Vicmap_Prod](https://vicmap-data.maps.arcgis.com/home/item.html?id=5cc06db5055b40be8f3082e850f2c535).
- [VectorTileServer](https://tiles-ap1.arcgis.com/P744lA0wf4LlBZ84/arcgis/rest/services/Vicmap_Vector_Tile_Basemap_Colour_WM/VectorTileServer).
- [MapLibre/Mapbox v8 style JSON](https://tiles-ap1.arcgis.com/P744lA0wf4LlBZ84/arcgis/rest/services/Vicmap_Vector_Tile_Basemap_Colour_WM/VectorTileServer/resources/styles/root.json).
- Tile template: `https://tiles-ap1.arcgis.com/P744lA0wf4LlBZ84/arcgis/rest/services/Vicmap_Vector_Tile_Basemap_Colour_WM/VectorTileServer/tile/{z}/{y}/{x}.pbf`.
- EPSG:3857, 512 px vector tile scheme; style/source advertise z0–23. The application can retain its z18 viewing ceiling. A successful z14 tile is not proof of populated native tiles at every advertised level; retain sparse-parent lookup/overzoom handling.
- Root style has 399 layers and relative source URL `../../`, glyph URL `../fonts/{fontstack}/{range}.pbf`, and sprite URL `../sprites/sprite`. Resolve them relative to the style document before proxying. Preserve provider-specific attribution and sprite/glyph namespacing.
- Includes roads, tracks, water, parks, property and named mountains. The inspected style has **no contour source layer**; do not assume the word “topographic” means it includes elevation contours.

**Licence versus authentication:** metadata, style and the Falls Creek sample PBF returned HTTP 200 without a token, cookies or login. The [item's licence metadata](https://vicmap-data.maps.arcgis.com/sharing/rest/content/items/5cc06db5055b40be8f3082e850f2c535?f=json) says CC BY 4.0 for Vicmap data, excluding specified branding/images and third-party content. Separately, the [official Basemaps licensing page](https://www.land.vic.gov.au/maps-and-spatial/data-services/vicmap-basemaps/licensing-and-copyright) requires a subscription and offers an evaluation licence. Do not interpret either public access or the data licence as resolving the separate hosted-service terms. The concrete next step is to confirm applicability with the listed Vicmap contact before enabling this hosted basemap by default. No authentication workaround is needed or proposed.

### Raster WMTS alternative

- [Live WMTS capabilities](https://base.maps.vic.gov.au/service?service=wmts&request=getCapabilities).
- Advertised Web Mercator layers: `CARTO_WM_256`, `AERIAL_WM_256`, `CARTO_OVERLAY_WM_256`; matrix set `EPSG:3857:256`; 256 px PNG.
- Matching matrix identifiers are zero-padded `00`–`20`. The tested identifier `14` is the usual XYZ z14; matrix origin and dimensions match global Web Mercator. Choose this matrix set, not the separate EPSG:7899 Vicgrid2020 sets.
- KVP template: `https://base.maps.vic.gov.au/service?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=CARTO_WM_256&STYLE=default&FORMAT=image%2Fpng&TILEMATRIXSET=EPSG%3A3857%3A256&TILEMATRIX={z:02d}&TILEROW={y}&TILECOL={x}`.
- A Falls Creek z14 cartographic tile returned a valid populated PNG. This capability document did not advertise a separate `TOPO` layer. The [product technical page](https://www.land.vic.gov.au/maps-and-spatial/data-services/vicmap-basemaps/technical-information) describes raster themes and coverage extending across the state boundary.

Raster is technically easy to proxy but falls under the same hosted Basemaps product licensing question. It also bakes in labels and symbols. It should not be presented as a confirmed free alternative to the vector subscription.

### Public elevation features as an independent building block

[Vicmap as a Service](https://www.land.vic.gov.au/maps-and-spatial/data-services/vicmap-as-a-service) links current official public feature services. Their items state CC BY 4.0; these are separate products from the pre-styled Basemaps subscription:

- [Statewide 10–20 m contours, item](https://vicmap-data.maps.arcgis.com/home/item.html?id=56736cdab4f34c4b868af6299a6e8ec7), [contour FeatureServer layer 6](https://services-ap1.arcgis.com/P744lA0wf4LlBZ84/arcgis/rest/services/Vicmap_Elevation_STATEWIDE_10_to_20_metre/FeatureServer/6).
- [Metro 1–5 m contours, item](https://vicmap-data.maps.arcgis.com/home/item.html?id=a3c02d312753428586fdca2e3046f3d2), [contour FeatureServer layer 1](https://services-ap1.arcgis.com/P744lA0wf4LlBZ84/arcgis/rest/services/Vicmap_Elevation_METRO_1_to_5_metre/FeatureServer/1). The advertised extent is Melbourne metro, approximately 144.45–145.75°E and 38.48–37.43°S, not statewide 1 m coverage.

Both FeatureServer metadata requests and a single statewide contour feature lookup succeeded anonymously; the feature has numeric `altitude` (50 m in the sample). The bounded Falls Creek spatial feature query timed out at 20 seconds, so responsive runtime feature fetching is not yet established; use pre-tiled local data or further bounded query tests before promising this as a responsive overlay. Rendering these openly licensed feature datasets over the existing World fallback is an alternative worth preparing if the hosted Basemaps terms are unsuitable.

The official item labelled “10m DEM” currently resolves to [Vicmap_10m_DEM_Shaded_Relief/MapServer](https://tiles-ap1.arcgis.com/P744lA0wf4LlBZ84/arcgis/rest/services/Vicmap_10m_DEM_Shaded_Relief/MapServer). That URL delivers a shaded image, not raw numeric elevation; it must not be used as routing heights.

## ACT: useful 2 m contours, projection trap in the basemap

### Directly compatible contour source

- [Official ACTmapi item](https://www.arcgis.com/home/item.html?id=f2d7438b0ded4d1ca5a9b741d60efa7c).
- [ACTGOV_Contours_2m_AGOL_Compatible/VectorTileServer](https://tiles.arcgis.com/tiles/E5n4f1VY84i0xSjy/arcgis/rest/services/ACTGOV_Contours_2m_AGOL_Compatible/VectorTileServer).
- [Style JSON](https://tiles.arcgis.com/tiles/E5n4f1VY84i0xSjy/arcgis/rest/services/ACTGOV_Contours_2m_AGOL_Compatible/VectorTileServer/resources/styles/root.json).
- Tile template: `https://tiles.arcgis.com/tiles/E5n4f1VY84i0xSjy/arcgis/rest/services/ACTGOV_Contours_2m_AGOL_Compatible/VectorTileServer/tile/{z}/{y}/{x}.pbf`.
- EPSG:3857, 512 px; style/source z13–21, labels from z15. Metadata also contains `maxLOD: 16`, which conflicts with the zoom range: populated z18 data was directly verified. Do not cap this source solely on that field.
- Approximate source extent 148.734–149.438°E, 35.934–35.111°S. Clip actual ACT geometry and use an actual coverage test rather than assuming this bounding rectangle is fully populated.
- Style has two layers: `ACTGOV Contours 2m AGOL Compatible` and its `/label` source layer. It uses the same relative source/glyph/sprite URL convention as the Victoria source.
- The item describes derivation from 2020 LiDAR, 1 m AHD DEM, with resampling/smoothing before 2 m contours. This is a genuine detailed contour product, not an indication of raw DEM bytes in the vector tile.
- Item explicitly states **Creative Commons Attribution 4.0 (Australian Capital Territory)** and links [ACTmapi data terms](https://www.actmapi.act.gov.au/terms-and-conditions). Attribute the named dataset and Australian Capital Territory and indicate modifications. Metadata/style and Namadgi z15/z18 samples succeeded anonymously.

Proposed integration: add this contour vector source above an existing compatible basemap, suppress duplicate base contours inside the ACT where appropriate, and keep its source and label layer IDs separate. The default style is bright yellow; apply our contour palette instead of adopting that colour blindly. Sample geometry is batched without per-contour elevation properties, while labels carry `_name` heights. Do not assume it can be filtered into arbitrary contour intervals from the PBF alone. It is a much smaller initial task than reprojection of the ACT basemap.

### Basemap candidates that need reprojection or a replacement source

The public official services checked include:

- [ACTmapi_Basemap](https://tiles.arcgis.com/tiles/E5n4f1VY84i0xSjy/arcgis/rest/services/ACTmapi_Basemap/VectorTileServer).
- [ACTmapi_Basemap_Plus](https://tiles.arcgis.com/tiles/E5n4f1VY84i0xSjy/arcgis/rest/services/ACTmapi_Basemap_Plus/VectorTileServer).
- [ACTmapi_Basemap_Package_35](https://tiles.arcgis.com/tiles/E5n4f1VY84i0xSjy/arcgis/rest/services/ACTmapi_Basemap_Package_35/VectorTileServer), `ACTmapi_Basemap_Package`, and `ACTmapi_APAC_Master_Basemap` under the same official service host.

All of these report **EPSG:7855, GDA2020 / MGA zone 55**, with a local projected tile origin. Merely replacing the URL or declaring them EPSG:3857 would misplace their geometry. The “Plus” style inspected has contextual land, water, roads and labels, but no contours; its item licence field is empty. The ACT terms apply licences to selected datasets, so do not assume that all similarly named basemap items inherit the contour item's explicit CC BY licence.

The [official access page](https://www.actmapi.act.gov.au/access-to-data) directs users to the ACT Geospatial Data Catalogue. The old `data4.actmapi.act.gov.au` directory no longer exposed the historical base-map folder in this check; avoid building a provider around those stale links. [ACT imagery/elevation access](https://www.actmapi.act.gov.au/access-imagery-and-elevation) separately directs raw LiDAR/elevation downloads through ELVIS. No raw elevation acquisition was attempted here.

## Bounded probe evidence

All tile URLs below were requested without credentials on 2 December 2026. Transfer sizes describe these particular responses, not typical tiles or whole-state estimates.

| Source | z / y / x | Result |
| --- | --- | --- |
| LIST Topographic, Hobart | 16 / 41425 / 59586 | HTTP 200; 41,083-byte 256 px RGB PNG |
| LIST Topographic, Cradle Mountain | 14 / 10282 / 14833 | HTTP 200; 38,266-byte 256 px RGB PNG |
| LIST Topographic, Hobart | 18 / 165700 / 238347 | HTTP 200; 8,794-byte PNG |
| Vicmap Colour vector, Falls Creek | 14 / 9999 / 14894 | HTTP 200; 12,588 transferred bytes; decoded 20 nonempty vector layers |
| Vicmap CARTO_WM_256, Falls Creek | 14 / 9999 / 14894 | HTTP 200; 22,898-byte 256 px indexed PNG |
| ACT 2 m compatible contours, Namadgi | 15 / 19858 / 29939 | HTTP 200; 37,157 transferred bytes; contour geometry plus 168 label features |
| ACT 2 m compatible contours, Namadgi | 18 / 158871 / 239519 | HTTP 200; 8,114 bytes; contour geometry plus 28 label features |

PBF samples were decoded with the project's vector-tile reader, not accepted solely on HTTP status. The first three z14/z16 raster samples were checked for PNG dimensions, CRCs, decompression and nonuniform image bytes. Metadata and temporary probe files are retained outside the repository at `/private/tmp/qtopo-east-source-audit`; no downloaded tiles are bundled with this document.

## Implementation order

1. Tasmania raster Topographic provider, correct boundary mask and attribution; it has the clearest ready-to-use endpoint and published licence.
2. ACT compatible 2 m contour overlay over existing context. Check tile sparsity, contour replacement and labels at z13–18 before publishing.
3. Prepare a Victoria vector adapter and contour-overlay path, but resolve hosted Basemaps subscription applicability before switching the default provider. The public FeatureServer contours remain a separate candidate.

Keep browser and server-rendered PNG output on the same clipping, source-zoom and attribution rules. Handle confirmed missing tiles separately from transient failures, preserve the existing map during errors, and avoid expanding this access check into automatic whole-state downloads.
