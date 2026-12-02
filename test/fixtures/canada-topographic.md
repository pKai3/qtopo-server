# Canada Topographic fixtures

Official Natural Resources Canada CBMT tiles retrieved 2 December 2026.
Original response bytes are retained for offline provider/style tests:

- `canada-garibaldi-z13.pbf`: Garibaldi, British Columbia, z13/x1296/y2780.
  https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer/tile/13/2780/1296.pbf
- `canada-banff-z14.pbf`: Banff, Alberta, z14/x2932/y5471.
  https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer/tile/14/5471/2932.pbf

The live tile index resolves the Garibaldi z14/x2592/y5560 request to its
z13 parent; sparse coverage must be respected by browser and native rendering.

Attribution: Map data © OpenStreetMap contributors and © His Majesty the King
in Right of Canada, as represented by the Minister of Natural Resources Canada.
The official style item declares the Open Government Licence – Canada:
https://open.canada.ca/en/open-government-licence-canada

Source style, catalogue, licence and retrieval checksum are also recorded in
`styles/canada.style.json` under `metadata.qtopo:provenance`.

## Inland-water extraction fixtures

Additional small native tiles retrieved 2 December 2026 for water ring, island and empty-tile tests. The divide study box is `[-116.35,51.435,-116.26,51.465]`, around the BC–Alberta Continental Divide; it resolves to six native z13 tiles. Native parent extent is retained, not treated as a source-resolution claim.

- `canada-garibaldi-islands-z13.pbf` (25,953 bytes), SHA-256 `01dd39af6595fdaca38a3edcf9ca5087a22f0915ac23c6be0ece63b2041e3f73`.
  https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer/tile/13/2780/1297.pbf
- `canada-divide-z13.pbf` (14,878 bytes), SHA-256 `873473089e3a0b0435cb7a5f93f0fd6a6bb5015e927c1a642b6caacc11519839`.
  https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer/tile/13/2725/1450.pbf
- `canada-divide-dry-z13.pbf` (15,342 bytes), SHA-256 `1c1c6c9d8a1e71a09b6dc63f72a23fc00f8a90b15677c4ee7795d174657d2017`.
  https://tiles.arcgis.com/tiles/HsjBaDykC1mjhXz9/arcgis/rest/services/CBMT_CBCT_3857_V_OSM/VectorTileServer/tile/13/2725/1449.pbf

Garibaldi islands and the eastern divide tile each contain one genuine inner water ring. The central divide tile has normal basemap layers but no selected permanent inland-water polygons; this is distinct from an unavailable or undecodable tile. Full-tile ocean backing is excluded in every case.
