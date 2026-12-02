# Mount Warning locality label zoom transition

Fetched from the official NSW BaseMap VectorTile service on 3 December 2026:

`https://portal.spatial.nsw.gov.au/vectortileservices/rest/services/Hosted/NSW_BaseMap_VectorTile/VectorTileServer`

| Fixture | Official tile path | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| `nsw-mount-warning-suburb-z14.pbf` | `/tile/14/9540/15168.pbf` | 9801 | `f7c2e4d9f674cbbb52b22d325cc4c252f4850bfac10c7360b3c60743a9a0e9a6` |
| `nsw-mount-warning-suburb-z15.pbf` | `/tile/15/19080/30336.pbf` | 12747 | `d6c7e1a316d1012a79c3cbe3fc4e3f086115e6cf3e7c081a07b3aaf1110cf7bd` |
| `nsw-mount-warning-place-z15.pbf` | `/tile/15/19081/30335.pbf` | 8816 | `6a0dfd5ee4629d76b5915c123f0b7a444d5e621c91fb7d687973a2c0523d0b69` |

The first two retain `Suburb/label` → `_name: Mount Warning` at effectively
the same position: 153.282484°E, 28.389462°S. The third contains the separate
`PlacePoint` locality with `_label_class11: 11` and `_name11: Mount Warning`,
the publisher's close-zoom label class, at 153.271747°E, 28.398031°S.

Official `/resources/styles/root.json` keeps `Suburb/label/Polygon`,
`FuzzyExtentLine/label/GeneralLocality`, and the five `PlacePoint/label/* L16
L17 L18 L19` locality/town/city layers without an upper zoom cutoff. Retained
QTopo readability profiles incorrectly gave all these `maxzoom: 15` (the five
PlacePoint layers also have `minzoom: 15`, leaving an empty interval).

Runtime repair removes only that exact legacy cutoff. The preceding L15
PlacePoint layers keep their real z15 transition, avoiding duplicate labels.
Text styling, filters, explicit visibility and other zoom limits are preserved.

Attribution: © State of New South Wales (Spatial Services), CC BY 3.0 AU.
