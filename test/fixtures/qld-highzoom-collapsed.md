`qld-highzoom-collapsed.pbf` is the unchanged public QLD upstream tile that
reproduced the high-zoom routing-view 502 on 2026-12-02:

https://spatial.information.qld.gov.au/arcgis/rest/services/Hosted/Basemaps_QldBase_Topographic/VectorTileServer/tile/17/76271/121128.pbf

Source: © State of Queensland. SHA-256:
`d63d3b1afc07cf0d123793bb5137ca4437a78021fbd0d33d4a798bdd5f4368d1`.

The 70,775-byte tile contains eight layers and 303 features. Two untyped
contour features include a zero-length LineTo: a collapsed label path and the
first part of a large multipart contour. Tests preserve every original
geometry byte and feature, including the other high-resolution contour parts.
