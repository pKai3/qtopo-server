# NSW low-zoom water extent regression

`nsw-z5-30-19-large-extent.pbf` is the unmodified 372-byte public NSW base-map
tile cached on 2 December 2026. It contains eight water polygons and no private
study or activity data.

- [Official vector service](https://portal.spatial.nsw.gov.au/vectortileservices/rest/services/Hosted/NSW_BaseMap_VectorTile/VectorTileServer)
- [Tile, ArcGIS z/row/column order](https://portal.spatial.nsw.gov.au/vectortileservices/rest/services/Hosted/NSW_BaseMap_VectorTile/VectorTileServer/tile/5/19/30.pbf)
- Local XYZ request: `/vector/nsw/5/30/19.pbf`
- Attribution: © State of New South Wales (Spatial Services).
- SHA-256: `f4d8594f71be93c5a7a5d57986a9e9df925d04f679d3c85df693ae7f18042857`

The sole layer, `FuzzyExtentWaterArea`, declares extent `67,108,864` (`2^26`).
All eight features are polygons with `_symbol: 2`, each with four vertices and
a closing point. Coordinates range from `-1,048,576` to `42,934,900`, within the
existing `2^30` coordinate ceiling. The former unrelated `2^24` extent cap
rejected this valid tile and caused a 502 before regional clipping.

Extent is an integer coordinate scale, not an allocation size. The
[MVT schema](https://github.com/mapbox/vector-tile-spec/blob/master/2.1/vector_tile.proto)
defines it as a uint32. Our supported upper bound remains narrower (`2^30`) to
match coordinate checks and retain safe integer scale arithmetic through z22.
