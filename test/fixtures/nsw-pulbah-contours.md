# Pulbah Island zero-contour regression

The official Lake Macquarie 2 m contour archive contains zero-metre closed lines
with long straight segments across Lake Macquarie near Pulbah Island. One such
segment is approximately 877.92 m long in the source, and 877.91 m in the prepared
tile. The geometry was not introduced by numeric conversion or tile generation.

- Source: https://portal.spatial.nsw.gov.au/download/contours/56/LakeMacquarie-CONT-AHD_56_2m.zip
- Retained archive SHA-256: `8ad3a769854431007b61c7995078845ca63aee61b7cb15ee011b8657bca54b42`.
- `nsw-pulbah-official-zero.geojson`: one original `Elevation=0` feature, read
  from the retained archive on 2 December 2026, transformed to EPSG:4326/XY.
- `nsw-pulbah-prepared-z14.pbf`: z14/x15090/y9790 from publication
  `9064035a33954fea18c3d4cbd1adde6493e909c446924f0805787c744bfbffbf`, recipe 2.
  Contains 32 zero-metre features and four 10/20 m features.
- `nsw-pulbah-basemap-z14.pbf`: the original NSW basemap tile at the same XYZ,
  used only for its water polygon in the native before/after comparison.

The display filter intentionally omits all zero-metre contour lines and labels,
while retaining negative and nonzero elevations. Source archives, preparation,
immutable publication bytes and missing-elevation validation remain unchanged.

Attribution: © State of New South Wales (Spatial Services), CC BY 3.0 AU.
