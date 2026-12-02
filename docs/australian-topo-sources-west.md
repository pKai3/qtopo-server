# SA, WA and NT topographic access

Verified 2 December 2026. Checks used anonymous metadata reads, a few 256 px images and bounded feature queries; no DEM or statewide package was downloaded. The South Australia PNG service is now available as an explicit raster-mode preview (`sa-topo`); automatic QLD/NSW/World ownership is unchanged. WA and NT entries below remain an access inventory.

| Area | Verified access | Integration position |
| --- | --- | --- |
| South Australia | Official PNG topo cache **and** queryable vector contour features | Raster is directly usable; a custom vector style would need feature extraction/tiling. Clarify basemap reuse terms before publication. |
| Western Australia | Public DPIRD 2 m / 10 m contour vectors over part of the southwest | Suitable regional contour overlay. Landgate's complete basemap is a subscription product. |
| Northern Territory | Public natural-resource WMS/features; no open, complete state topo tile service established | Use the official national basemap as a candidate fallback; keep NT detailed topo access unresolved. |

## South Australia

The [Location SA viewer](https://location.sa.gov.au/viewer/) loads its topo from the current GeoHub host below. Its [basemap directory](https://basemap.geohub.sa.gov.au/server/rest/services/BaseMaps) lists MapServer services, including `Topographic_wmas` and `TopographicNoFill_wmas`; no VectorTileServer is listed there. The current service is a cached PNG map, not a MapLibre style/PBF vector-tile service. ([Current service metadata](https://basemap.geohub.sa.gov.au/server/rest/services/BaseMaps/Topographic_wmas/MapServer?f=pjson))

```text
Current raster service:
https://basemap.geohub.sa.gov.au/server/rest/services/BaseMaps/Topographic_wmas/MapServer

XYZ template (ArcGIS URL order is z/y/x):
https://basemap.geohub.sa.gov.au/server/rest/services/BaseMaps/Topographic_wmas/MapServer/tile/{z}/{y}/{x}

Query-capable vector service:
https://location.sa.gov.au/arcgis/rest/services/BaseMaps/Topographic_wmas/MapServer

Detailed contour layer:
https://location.sa.gov.au/arcgis/rest/services/BaseMaps/Topographic_wmas/MapServer/93

Feature query:
https://location.sa.gov.au/arcgis/rest/services/BaseMaps/Topographic_wmas/MapServer/93/query
```

The older Location SA host exposes `Map,Query,Data`. Layer **93** is a polyline feature layer with `ELEVATION` and `SOURCE`; **151** and **210** are other contour layers under the service's level-16 and level-15 groups. Layer 93 belongs to level 17. A one-feature GeoJSON query near Mount Lofty returned elevation **398 m**, source **TOPO 2500**, and real line coordinates. Raster delivery does not imply that the underlying data is raster. These feature endpoints need pagination and local tiling for a reusable vector basemap; `query` is not an MVT tile endpoint. ([Layer 93](https://location.sa.gov.au/arcgis/rest/services/BaseMaps/Topographic_wmas/MapServer/93), [layer 151](https://location.sa.gov.au/arcgis/rest/services/BaseMaps/Topographic_wmas/MapServer/151), [layer 210](https://location.sa.gov.au/arcgis/rest/services/BaseMaps/Topographic_wmas/MapServer/210))

- **Tiles/projection:** 256 × 256 PNG, EPSG:3857, standard Web Mercator origin. Cache metadata advertises levels 0–20. Current-host scale limits are 1:64,000,000–1:125; the older host instead reports approximately z4–17. Those settings do not prove that every tile exists at every level. Verified nonblank samples near Mount Lofty at z14, z17 and z18; preserve the app's z18 ceiling.
- **Extent:** advertised full extent converts approximately to `[110.20821,-44.62899,154.50991,-8.66167]`. This includes contextual mapping beyond SA; it is not a claim of statewide detail at that resolution. Regional selection should use the SA boundary, not this broad envelope.
- **Authentication:** metadata, tested tiles and the older-host vector query succeeded without credentials. The current host advertises `Map` only and its query returned ArcGIS error 400, unsupported capability; do not substitute it for the proven query host.

Those technical fields come from the [current raster metadata](https://basemap.geohub.sa.gov.au/server/rest/services/BaseMaps/Topographic_wmas/MapServer?f=pjson) and [query-host metadata](https://location.sa.gov.au/arcgis/rest/services/BaseMaps/Topographic_wmas/MapServer?f=pjson).

**Reuse/attribution:** the viewer's [copyright notice](https://location.sa.gov.au/viewer/copyright.html) applies CC BY 4.0 to website content with image/trademark/third-party exceptions and requests government, work title, retrieval date and source URL in attribution. Its [attribution page](https://location.sa.gov.au/viewer/attribution.html) says basemaps combine multiple providers. Both tested MapServers have blank `copyrightText`. Therefore the website footer alone is insufficient evidence for unrestricted redistribution of the complete cached basemap. Provisional attribution: `Government of South Australia — Location SA Topographic, sourced 2026-12-02` plus source and applicable licence links; confirm product terms with Location SA before public caching/republication.

## Western Australia

The public [SLIP Terrain service](https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Terrain/MapServer) provides DPIRD contours as features and dynamically rendered maps. Its descriptive text says “Demonstration map for the City of Perth”; the layer metadata/catalogue, rather than that generic service description, identifies the actual datasets.

```text
Terrain service:
https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Terrain/MapServer

2 m contour features:
https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Terrain/MapServer/0

10 m contour features:
https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Terrain/MapServer/1

Feature requests: append /query to the selected layer.
Rendered image requests: append /export to the service.
```

The [DPIRD-072 catalogue](https://catalogue.data.wa.gov.au/dataset/dpird-2-metre-contours) and [DPIRD-073 catalogue](https://catalogue.data.wa.gov.au/dataset/dpird-10-metre-contours) describe contours derived from the Land Monitor 1998–2000 **10 m grid DEM**. A 2 m contour interval is not a 2 m DEM resolution. Both products cover only part of the southwest, with gaps; their approximate envelope is `[114.1104,-35.1350,123.0370,-27.6286]` in GDA2020 (EPSG:7844).

- **Format:** polyline features, field `elevation_m`; query JSON, GeoJSON and ArcGIS feature PBF. The PBF option is not evidence of an XYZ vector-tile endpoint or a MapLibre style.
- **Zoom/scale:** no cached tile matrix/native zoom. Layer 0 display scale is 1:50,000–1:1,000; layer 1 is 1:100,000–1:1,000. Any tiled version needs our own zoom policy and clipping.
- **Access:** anonymous layer metadata and a one-feature GeoJSON query succeeded. The test returned `elevation_m:16`; the line was about 90 KB, so bound extraction and simplify/clip for display rather than assuming one feature is tiny.
- **Licence:** both catalogue records specify CC BY 4.0. Attribution: `State of Western Australia, Department of Primary Industries and Regional Development`, with dataset title and licence link. Bulk downloadable snapshots on the catalogue require login; the tested query API does not.

Scale/field details: [2 m layer](https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Terrain/MapServer/0), [10 m layer](https://public-services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Terrain/MapServer/1).

Landgate's complete [basemap](https://www.landgate.wa.gov.au/location-data-and-services/discovering-landgate-data/basemap/) is described as a **SLIP subscription** service using Esri cached maps/WMTS. Its [topographic dataset](https://www.landgate.wa.gov.au/location-data-and-services/discovering-landgate-data/topographic-data/) has statewide medium-scale vectors and detailed urban coverage supplied under commercial access arrangements. No anonymous, licensed complete topo tile/style endpoint was verified. The public service named [Locate](https://services.slip.wa.gov.au/public/rest/services/SLIP_Public_Services/Locate/MapServer) is **aerial imagery**, not the missing topo basemap. Do not present it as such.

## Northern Territory

The official [NR Maps access page](https://environment.nt.gov.au/natural-resource-management/info-systems/natural-resource-maps/spatial-data-requests) points to this anonymous WMS:

```text
https://nrmaps.nt.gov.au/wms?SERVICE=WMS&REQUEST=GetCapabilities

Queryable backing service:
https://gis-d.nt.gov.au/arcgis/rest/services/NR_Maps_WMS/MapServer
```

Capabilities returned WMS 1.3.0 with **219 named layers**. The backing [MapServer](https://gis-d.nt.gov.au/arcgis/rest/services/NR_Maps_WMS/MapServer?f=pjson) offers `Map,Query,Data`, EPSG:4283, no fused cache and no zoom matrix; its broad data envelope is `[122.0065,-26.1252,145.0158,-10.7179]`. These are natural-resource themes, not a complete topo basemap. No ground contour/topographic layer was identified; the similarly named groundwater elevation layer is not terrain.

The public [ArcGIS directory](https://gis-d.nt.gov.au/arcgis/rest/services?f=pjson) lists `Elevation_and_Depth` and `DIPL`, but both folders returned ArcGIS **499 Token Required** to anonymous metadata requests. Do not treat listed folder names as usable public data or bypass that access requirement.

The [NT topographic metadata record](https://www.ntlis.nt.gov.au/metadata/export_data?metadata_id=2DBCB7711FD306B6E040CD9B0F274EFE&type=html), updated July 2026, describes complete 1:250,000 / 1:1,000,000 coverage and partial finer-scale datasets, approximately `[129.0012,-25.9986,138.0012,-10.9986]`. It still records restrictions on inherited AUSLIG/Army data and purchase arrangements for other topo data. This differs from the broad open-data statement for DLPE natural-resource products; a public detailed topo product licence/endpoint remains unverified.

For eligible DLPE geospatial products, the [published terms](https://environment.nt.gov.au/natural-resource-management/info-systems/natural-resource-maps/spatial-data-requests) are CC BY 4.0 with attribution: **“Supplied by the Department of Lands, Planning and Environment © Northern Territory Government”**. Do not apply that automatically to every external basemap displayed by NR Maps. The [viewer release notes](https://environment.nt.gov.au/natural-resource-management/info-systems/natural-resource-maps/nr-maps-information/nr-maps-whats-new) explicitly mention external Google and OSM basemaps.

## Verified national fallback for WA / NT

[Geoscience Australia's national basemap](https://services.ga.gov.au/gis/rest/services/NationalBaseMap/MapServer) is an anonymous 256 px PNG cache in EPSG:3857:

```text
https://services.ga.gov.au/gis/rest/services/NationalBaseMap/MapServer/tile/{z}/{y}/{x}
```

Metadata advertises z0–23, but its scale range ends at roughly z19; neither implies new high-resolution terrain detail. The service uses national topo mapping at smaller scales and OSM detail closer than 1:100,000, with SRTM relief. It is a practical general basemap candidate, not a substitute for LiDAR contours. A z14 Alice Springs tile succeeded (64,522 bytes). Attribution includes `© Commonwealth of Australia (Geoscience Australia) 2020`, CC BY 4.0 and `© OpenStreetMap contributors`, with additional providers retained as given in [service metadata](https://services.ga.gov.au/gis/rest/services/NationalBaseMap/MapServer?f=pjson).

The newer [AUSTopo 1:250,000 basemap](https://services.ga.gov.au/gis/rest/services/AUSTopo_Topographic_Basemap/MapServer) is another official option, but uses an **EPSG:7844 geographic tile matrix**, not the Web Mercator XYZ matrix. Its 13 advertised levels cannot be copied into a standard XYZ source unchanged. The [official maps page](https://www.ga.gov.au/scientific-topics/national-location-information/topographic-maps) links both products.

## Small probe evidence and next work

| Probe | Observed result |
| --- | --- |
| SA current raster `/tile/14/9892/14504` | 200 PNG, 38,926 bytes; visible Mount Lofty topo |
| SA older raster z17 / z18 at Mount Lofty | 200 PNG, 8,765 / 5,832 bytes; visible contours |
| SA layer 93 bounded GeoJSON query, one feature | 200, 3,891 bytes; polyline, `ELEVATION:398`, `SOURCE:TOPO 2500` |
| WA layer 0 bounded GeoJSON query, one feature | 200, 90,068 bytes; polyline, `elevation_m:16` |
| NT NR Maps WMS capabilities | 200 XML, 604,024 bytes; 219 named layers |
| NT protected service folders | HTTP 200 carrying ArcGIS error 499, not usable metadata |
| GA Alice Springs `/tile/14/9302/14285` | 200 PNG, 64,522 bytes |

Raw probe responses are temporary evidence in `/private/tmp/qtopo-aus-topo-access`, not required runtime assets. Follow-up implementation should first settle SA product reuse terms; create a bounded, paginated contour extraction experiment for SA/WA; and keep national fallback distinct from unavailable detailed state mapping. WA, NT and the national fallback candidates are not enabled; SA is available as an explicit raster preview.
