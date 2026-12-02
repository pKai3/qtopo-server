# Official hillshade neutrality fixtures

Retrieved 2 December 2026 using small anonymous tile requests. Attribution: Esri and the GIS User Community (vector); Esri, Vantor, Airbus DS, USGS, NGA, NASA, CGIAR and contributing agencies (raster).

`hillshade-neutral.jpg` and `hillshade-neutral.pbf` cover a flat part of Lake Eyre at z13/x7218/y4766. All 65,536 raster pixels are RGB(248,247,245). The vector tile contains overlapping categories 6,5,4, each spanning the entire tile. The official style paints these as an opaque base and two lighter illumination categories; interpreting them as separate black transparent polygons incorrectly accumulates a uniform veil.

- Raster: https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer/tile/13/4766/7218
- Vector: https://basemaps.arcgis.com/arcgis/rest/services/World_Hillshade_v2/VectorTileServer/tile/13/4766/7218.pbf
- Official category names/style: https://basemaps.arcgis.com/arcgis/rest/services/World_Hillshade_v2/VectorTileServer/resources/styles/root.json

`hillshade-mountain.jpg` and `hillshade-mountain.pbf` cover the Mount Barney area at z13/x7570/y4767. The vector includes every category, including terrain shadows 0–3. They check that removing background/illumination polygons does not remove genuine terrain shadows or change their existing opacity scale.

- Raster: https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer/tile/13/4767/7570
- Vector: https://basemaps.arcgis.com/arcgis/rest/services/World_Hillshade_v2/VectorTileServer/tile/13/4767/7570.pbf

Two further bounded samples at Brisbane coastal flats and adjacent coastal water confirmed the same dominant raster neutral colour. Per-tile percentile normalization is deliberately avoided, because it would shift contrast between neighboring tiles and treat mountainous tiles inconsistently.
