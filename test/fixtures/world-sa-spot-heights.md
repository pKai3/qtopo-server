# World spot-height zoom regression

`world-sa-spot-heights.pbf` is the small, gzip-compressed public World Basemap
tile covering the reported South Australia view near 140.2781°E, 35.0696°S.

- Downloaded 2026-12-02 from
  <https://basemaps.arcgis.com/arcgis/rest/services/World_Basemap_v2/VectorTileServer/tile/10/618/911.pbf>
- Selected official style:
  <https://cdn.arcgis.com/sharing/rest/content/items/d38e980fc20141a49231b9fcea1c9bc0/resources/styles/root.json>
- Its 328 `Spot elevation` points have `_minzoom` values 110 (4 points),
  120 (19), 130 (79) and 140 (226). A client ignoring the ArcGIS fields shows
  all of them at zoom 10; the intended thresholds are zooms 11, 12, 13 and 14.
- Esri documents this interoperability issue:
  <https://support.esri.com/en-us/knowledge-base/vector-tile-package-increases-in-size-when-upgrading-fr-000038039>

Source attribution: Esri, TomTom, Garmin, FAO, NOAA, USGS, OpenStreetMap
contributors and the GIS User Community. The fixture is retained only to
exercise the published feature zoom hierarchy without test network access.
